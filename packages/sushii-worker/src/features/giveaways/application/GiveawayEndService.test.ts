import { describe, expect, mock, test } from "bun:test";
import type { Client } from "discord.js";
import { ChannelType, DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import pino from "pino";

import { Giveaway } from "../domain/entities/Giveaway";
import type {
  DrawResult,
  EndedDraw,
  GiveawayDrawService,
} from "./GiveawayDrawService";
import type { EndGiveawayOptions } from "./GiveawayEndService";
import { GiveawayEndService } from "./GiveawayEndService";
import type { GiveawayEntryCountService } from "./GiveawayEntryCountService";
import type { GiveawayEntryService } from "./GiveawayEntryService";
import type { GiveawayService } from "./GiveawayService";

const GUILD_ID = "100";
const CHANNEL_ID = "500";

function makeGiveaway(id = "1", numWinners = 3): Giveaway {
  return new Giveaway({
    id,
    channelId: CHANNEL_ID,
    guildId: GUILD_ID,
    hostUserId: "400",
    numWinners,
    prize: "Prize",
    startAt: new Date(Date.now() - 120_000),
    endAt: new Date(Date.now() - 1_000),
    isEnded: false,
  });
}

function makeChannel(type: ChannelType = ChannelType.GuildText) {
  return {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    type,
    isTextBased: () => true,
    isDMBased: () => false,
  };
}

function discordError(code: number, status: number): DiscordAPIError {
  return new DiscordAPIError(
    { code, message: "error" },
    code,
    status,
    "GET",
    `/channels/${CHANNEL_ID}`,
    {},
  );
}

function endedGiveaway(id: string): Giveaway {
  return Giveaway.fromData({ ...makeGiveaway(id).toData(), isEnded: true });
}

interface SetupOptions {
  channel?: unknown;
  fetchChannel?: (id: string) => Promise<unknown>;
  guilds?: [string, { available: boolean }][];
  claim?: (id: string) => Promise<Giveaway | null>;
  endAndDraw?: (id: string) => Promise<EndedDraw | null>;
  draw?: DrawResult;
}

function setup(options: SetupOptions = {}) {
  const calls: string[] = [];
  const channel = options.channel ?? makeChannel();

  const client = {
    guilds: {
      cache: new Map(options.guilds ?? [[GUILD_ID, { available: true }]]),
    },
    channels: {
      fetch: mock(
        options.fetchChannel ??
          (async () => {
            calls.push("fetchChannel");
            return channel;
          }),
      ),
    },
  } as unknown as Client;

  const claimGiveawayForEnding = mock(
    options.claim ??
      (async (id: string) => {
        calls.push(`claim:${id}`);
        return endedGiveaway(id);
      }),
  );
  const giveawayService = {
    claimGiveawayForEnding,
  } as unknown as GiveawayService;

  const endAndDrawWinners = mock(
    options.endAndDraw ??
      (async (id: string) => {
        calls.push(`endAndDraw:${id}`);
        return {
          giveaway: endedGiveaway(id),
          draw: options.draw ?? {
            winnerIds: ["u1", "u2"],
            hasInsufficientWinners: false,
          },
        };
      }),
  );
  const sendWinnersMessage = mock(async (_channel: unknown) => {
    calls.push("sendWinners");
  });
  const drawService = {
    endAndDrawWinners,
    sendWinnersMessage,
  } as unknown as GiveawayDrawService;

  const entryService = {
    getEntryCount: mock(async () => 5),
  } as unknown as GiveawayEntryService;

  const cancel = mock(async (id: string) => {
    calls.push(`cancelCountUpdate:${id}`);
  });
  const entryCountService = { cancel } as unknown as GiveawayEntryCountService;

  const updateEndedMessage = mock(
    async (
      _channel: unknown,
      _giveaway: Giveaway,
      _winnerIds: string[],
      _entryCount: number,
    ) => {
      calls.push("updateMessage");
    },
  );

  const service = new GiveawayEndService(
    client,
    giveawayService,
    drawService,
    entryService,
    entryCountService,
    updateEndedMessage,
    pino({ level: "silent" }),
  );

  return {
    service,
    calls,
    client,
    channel,
    claimGiveawayForEnding,
    endAndDrawWinners,
    sendWinnersMessage,
    updateEndedMessage,
  };
}

const END_IF_UNAVAILABLE: EndGiveawayOptions = {
  endIfChannelUnavailable: true,
};
const KEEP_IF_UNAVAILABLE: EndGiveawayOptions = {
  endIfChannelUnavailable: false,
};

describe("GiveawayEndService", () => {
  test("ends and draws, announces, then updates the message", async () => {
    const { service, calls, channel, updateEndedMessage } = setup();

    const result = await service.endGiveaway(
      makeGiveaway("1", 3),
      END_IF_UNAVAILABLE,
    );

    expect(result).toMatchObject({ status: "ended", announced: true });
    // A pending entry count edit is cancelled before the ended message edit
    expect(calls).toEqual([
      "fetchChannel",
      "endAndDraw:1",
      "sendWinners",
      "cancelCountUpdate:1",
      "updateMessage",
    ]);

    const [updatedChannel, updatedGiveaway, winnerIds, entryCount] =
      updateEndedMessage.mock.calls[0];
    expect(updatedChannel).toBe(channel);
    expect(updatedGiveaway.isEnded).toBe(true);
    expect(winnerIds).toEqual(["u1", "u2"]);
    expect(entryCount).toBe(5);
  });

  test.each([
    ["thread", ChannelType.PublicThread],
    ["announcement channel", ChannelType.GuildAnnouncement],
  ])("ends giveaways in a %s", async (_name, type) => {
    const { service, endAndDrawWinners, sendWinnersMessage } = setup({
      channel: makeChannel(type),
    });

    await service.endGiveaway(makeGiveaway(), END_IF_UNAVAILABLE);

    expect(endAndDrawWinners).toHaveBeenCalledTimes(1);
    expect(sendWinnersMessage).toHaveBeenCalledTimes(1);
  });

  test("does not draw when the giveaway was already ended elsewhere", async () => {
    const { service, sendWinnersMessage, updateEndedMessage } = setup({
      endAndDraw: async () => null,
    });

    const result = await service.endGiveaway(
      makeGiveaway(),
      END_IF_UNAVAILABLE,
    );

    expect(result.status).toBe("alreadyEnded");
    expect(sendWinnersMessage).not.toHaveBeenCalled();
    expect(updateEndedMessage).not.toHaveBeenCalled();
  });

  test("throws without announcing when ending and drawing fails", async () => {
    const { service, sendWinnersMessage, updateEndedMessage } = setup({
      endAndDraw: async () => {
        throw new Error("connection lost");
      },
    });

    await expect(
      service.endGiveaway(makeGiveaway(), END_IF_UNAVAILABLE),
    ).rejects.toThrow("connection lost");
    expect(sendWinnersMessage).not.toHaveBeenCalled();
    expect(updateEndedMessage).not.toHaveBeenCalled();
  });

  test("throws without claiming on a transient channel fetch error", async () => {
    const { service, claimGiveawayForEnding, endAndDrawWinners } = setup({
      fetchChannel: async () => {
        throw discordError(0, 500);
      },
    });

    await expect(
      service.endGiveaway(makeGiveaway(), END_IF_UNAVAILABLE),
    ).rejects.toThrow("Failed to fetch giveaway channel");
    expect(claimGiveawayForEnding).not.toHaveBeenCalled();
    expect(endAndDrawWinners).not.toHaveBeenCalled();
  });

  test.each([
    ["unknown channel", RESTJSONErrorCodes.UnknownChannel, 404],
    ["missing access", RESTJSONErrorCodes.MissingAccess, 403],
  ])(
    "ends without drawing when the channel is gone (%s)",
    async (_name, code, status) => {
      const { service, claimGiveawayForEnding, endAndDrawWinners } = setup({
        fetchChannel: async () => {
          throw discordError(code, status);
        },
      });

      const result = await service.endGiveaway(
        makeGiveaway(),
        END_IF_UNAVAILABLE,
      );

      expect(result.status).toBe("endedWithoutDraw");
      expect(claimGiveawayForEnding).toHaveBeenCalledTimes(1);
      expect(endAndDrawWinners).not.toHaveBeenCalled();
    },
  );

  test("leaves the giveaway active when the channel is gone if asked to", async () => {
    const { service, claimGiveawayForEnding } = setup({
      fetchChannel: async () => {
        throw discordError(RESTJSONErrorCodes.MissingAccess, 403);
      },
    });

    const result = await service.endGiveaway(
      makeGiveaway(),
      KEEP_IF_UNAVAILABLE,
    );

    expect(result.status).toBe("channelUnavailable");
    expect(claimGiveawayForEnding).not.toHaveBeenCalled();
  });

  test("ends without drawing when the bot is no longer in the guild", async () => {
    const { service, client, claimGiveawayForEnding, endAndDrawWinners } =
      setup({
        guilds: [],
      });

    const result = await service.endGiveaway(
      makeGiveaway(),
      END_IF_UNAVAILABLE,
    );

    expect(result.status).toBe("endedWithoutDraw");
    expect(client.channels.fetch).not.toHaveBeenCalled();
    expect(claimGiveawayForEnding).toHaveBeenCalledTimes(1);
    expect(endAndDrawWinners).not.toHaveBeenCalled();
  });

  test("retries later when the guild is unavailable", async () => {
    const { service, claimGiveawayForEnding, endAndDrawWinners } = setup({
      guilds: [[GUILD_ID, { available: false }]],
    });

    const result = await service.endGiveaway(
      makeGiveaway(),
      END_IF_UNAVAILABLE,
    );

    expect(result.status).toBe("retry");
    expect(claimGiveawayForEnding).not.toHaveBeenCalled();
    expect(endAndDrawWinners).not.toHaveBeenCalled();
  });

  test("still ends and updates the message when announcing winners fails", async () => {
    const { service, sendWinnersMessage, updateEndedMessage } = setup();
    sendWinnersMessage.mockImplementation(async () => {
      throw new Error("Missing Permissions");
    });

    const result = await service.endGiveaway(
      makeGiveaway(),
      END_IF_UNAVAILABLE,
    );

    expect(result).toMatchObject({
      status: "ended",
      winnerIds: ["u1", "u2"],
      announced: false,
    });
    expect(updateEndedMessage).toHaveBeenCalledTimes(1);
  });

  test("still updates the message when there are no entries", async () => {
    const { service, sendWinnersMessage, updateEndedMessage } = setup({
      draw: {
        winnerIds: [],
        hasInsufficientWinners: true,
        reason: "No eligible entries found",
      },
    });

    const result = await service.endGiveaway(
      makeGiveaway(),
      END_IF_UNAVAILABLE,
    );

    expect(result).toMatchObject({
      status: "ended",
      winnerIds: [],
      hasInsufficientWinners: true,
    });
    expect(sendWinnersMessage).not.toHaveBeenCalled();
    expect(updateEndedMessage).toHaveBeenCalledTimes(1);
  });

  test("still reports the giveaway ended when the message update fails", async () => {
    const { service, updateEndedMessage } = setup();
    updateEndedMessage.mockImplementation(async () => {
      throw new Error("Unknown Message");
    });

    const result = await service.endGiveaway(
      makeGiveaway(),
      END_IF_UNAVAILABLE,
    );

    expect(result.status).toBe("ended");
  });
});
