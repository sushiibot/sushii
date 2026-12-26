import { describe, expect, mock, test } from "bun:test";
import type { ChatInputCommandInteraction } from "discord.js";
import { ApplicationCommandOptionType, MessageFlags } from "discord.js";
import pino from "pino";

import type { GiveawayDrawService } from "../../application/GiveawayDrawService";
import type {
  EndGiveawayResult,
  GiveawayEndService,
} from "../../application/GiveawayEndService";
import type { GiveawayService } from "../../application/GiveawayService";
import { Giveaway } from "../../domain/entities/Giveaway";
import { GiveawayCommand } from "./GiveawayCommand";

const GUILD_ID = "100";
const GIVEAWAY_ID = "1";

function makeGiveaway(isEnded = false): Giveaway {
  return new Giveaway({
    id: GIVEAWAY_ID,
    channelId: "500",
    guildId: GUILD_ID,
    hostUserId: "400",
    numWinners: 3,
    prize: "Prize",
    startAt: new Date(Date.now() - 120_000),
    endAt: new Date(Date.now() + 60_000),
    isEnded,
  });
}

function makeInteraction(giveawayId: string = GIVEAWAY_ID) {
  return {
    reply: mock(async (_options: unknown) => undefined),
    deferReply: mock(async (_options: unknown) => undefined),
    editReply: mock(async (_options: unknown) => undefined),
    inCachedGuild: () => true,
    guildId: GUILD_ID,
    channelId: "500",
    options: {
      getSubcommand: () => "end",
      getString: () => giveawayId,
    },
  };
}

function setup(
  endResult: EndGiveawayResult | ((giveaway: Giveaway) => EndGiveawayResult),
  giveaway: Giveaway = makeGiveaway(),
  giveawayId: string = GIVEAWAY_ID,
) {
  const getGiveaway = mock(async () => giveaway);
  const giveawayService = { getGiveaway } as unknown as GiveawayService;

  const drawWinners = mock(async () => ({
    winnerIds: ["u1"],
    hasInsufficientWinners: false,
  }));
  const drawService = {
    drawWinners,
    sendWinnersMessage: mock(async () => undefined),
  } as unknown as GiveawayDrawService;

  const endGiveaway = mock(async (g: Giveaway, _options: unknown) =>
    typeof endResult === "function" ? endResult(g) : endResult,
  );
  const endService = { endGiveaway } as unknown as GiveawayEndService;

  const command = new GiveawayCommand(
    giveawayService,
    drawService,
    endService,
    pino({ level: "silent" }),
  );

  const interaction = makeInteraction(giveawayId);

  return {
    command,
    interaction,
    getGiveaway,
    endGiveaway,
    drawWinners,
    run: () =>
      command.handler(interaction as unknown as ChatInputCommandInteraction),
  };
}

function replyText(options: unknown): string {
  return JSON.stringify(options);
}

describe("GiveawayCommand /giveaway end", () => {
  test("ends the giveaway through the shared end routine", async () => {
    const { run, interaction, endGiveaway, drawWinners } = setup((g) => ({
      status: "ended",
      giveaway: g,
      winnerIds: ["u1", "u2", "u3"],
      hasInsufficientWinners: false,
      announced: true,
    }));

    await run();

    // Shared routine ends and draws atomically and updates the giveaway
    // message
    expect(endGiveaway).toHaveBeenCalledTimes(1);
    const [giveaway, options] = endGiveaway.mock.calls[0];
    expect(giveaway.id).toBe(GIVEAWAY_ID);
    expect(options).toEqual({ endIfChannelUnavailable: false });
    expect(drawWinners).not.toHaveBeenCalled();

    expect(interaction.deferReply).toHaveBeenCalledWith({
      flags: MessageFlags.Ephemeral,
    });
    expect(replyText(interaction.editReply.mock.calls[0]?.[0])).toContain(
      "Ended giveaway",
    );
  });

  test("tells the user when the giveaway was ended concurrently", async () => {
    const { run, interaction } = setup({ status: "alreadyEnded" });

    await run();

    expect(replyText(interaction.editReply.mock.calls[0]?.[0])).toContain(
      "Giveaway already ended",
    );
  });

  test("does not try to end a giveaway that is already ended", async () => {
    const { run, interaction, endGiveaway } = setup(
      { status: "alreadyEnded" },
      makeGiveaway(true),
    );

    await run();

    expect(endGiveaway).not.toHaveBeenCalled();
    expect(replyText(interaction.reply.mock.calls[0]?.[0])).toContain(
      "Giveaway already ended",
    );
  });

  test("reports when not enough winners were found", async () => {
    const { run, interaction } = setup((g) => ({
      status: "ended",
      giveaway: g,
      winnerIds: ["u1"],
      hasInsufficientWinners: true,
      reason: "Only 1 entries available, but 3 winners requested",
      announced: true,
    }));

    await run();

    const text = replyText(interaction.editReply.mock.calls[0]?.[0]);
    expect(text).toContain("Not enough winners found");
    expect(text).toContain("Only 1 entries available");
  });

  test("shows the host the winners when they couldn't be announced", async () => {
    const { run, interaction } = setup((g) => ({
      status: "ended",
      giveaway: g,
      winnerIds: ["111", "222"],
      hasInsufficientWinners: false,
      announced: false,
    }));

    await run();

    const text = replyText(interaction.editReply.mock.calls[0]?.[0]);
    expect(text).toContain("couldn't announce them");
    expect(text).toContain("<@111>, <@222>");
  });

  test.each(["abc", "1.5", "-1", "99999999999999999999"])(
    "treats the invalid ID %p as not found without querying",
    async (giveawayId) => {
      const { run, interaction, getGiveaway, endGiveaway } = setup(
        { status: "alreadyEnded" },
        makeGiveaway(),
        giveawayId,
      );

      await run();

      expect(getGiveaway).not.toHaveBeenCalled();
      expect(endGiveaway).not.toHaveBeenCalled();
      expect(replyText(interaction.reply.mock.calls[0]?.[0])).toContain(
        "Giveaway not found",
      );
    },
  );

  test.each([
    [
      { status: "channelUnavailable", reason: "Missing Access" },
      "Channel not found",
    ],
    [{ status: "retry", reason: "guild unavailable" }, "Please try again"],
  ] as [EndGiveawayResult, string][])(
    "reports a failure to end (%p)",
    async (result, expected) => {
      const { run, interaction } = setup(result);

      await run();

      expect(replyText(interaction.editReply.mock.calls[0]?.[0])).toContain(
        expected,
      );
    },
  );

  test("lets unexpected errors propagate to the interaction router", async () => {
    const { command, interaction, endGiveaway } = setup({
      status: "alreadyEnded",
    });
    endGiveaway.mockImplementation(async () => {
      throw new Error("connection lost");
    });

    await expect(
      command.handler(interaction as unknown as ChatInputCommandInteraction),
    ).rejects.toThrow("connection lost");
    expect(interaction.editReply).not.toHaveBeenCalled();
  });
});

describe("GiveawayCommand /giveaway create", () => {
  function setupCreate(
    createGiveaway: () => Promise<Giveaway>,
    overrides: {
      strings?: Record<string, string>;
      integers?: Record<string, number>;
    } = {},
  ) {
    const giveawayService = {
      createGiveaway: mock(createGiveaway),
    } as unknown as GiveawayService;

    const command = new GiveawayCommand(
      giveawayService,
      {} as GiveawayDrawService,
      {} as GiveawayEndService,
      pino({ level: "silent" }),
    );

    const giveawayMessage = {
      id: GIVEAWAY_ID,
      url: "https://discord.com/channels/100/500/1",
      delete: mock(async () => undefined),
    };

    const strings: Record<string, string> = {
      duration: "1d",
      prize: "Prize",
      ...overrides.strings,
    };
    const integers: Record<string, number> = {
      winners: 1,
      ...overrides.integers,
    };
    const interaction = {
      reply: mock(async (_options: unknown) => undefined),
      inCachedGuild: () => true,
      guildId: GUILD_ID,
      channelId: "500",
      user: { id: "400" },
      channel: { send: mock(async () => giveawayMessage) },
      options: {
        getSubcommand: () => "create",
        getString: (name: string) => strings[name] ?? null,
        getInteger: (name: string) => integers[name] ?? null,
        getRole: () => null,
        getBoolean: () => null,
      },
    };

    return {
      interaction,
      giveawayMessage,
      run: () =>
        command.handler(interaction as unknown as ChatInputCommandInteraction),
    };
  }

  test("replies with the giveaway link", async () => {
    const { run, interaction, giveawayMessage } = setupCreate(async () =>
      makeGiveaway(),
    );

    await run();

    expect(giveawayMessage.delete).not.toHaveBeenCalled();
    expect(replyText(interaction.reply.mock.calls[0]?.[0])).toContain(
      "Giveaway created!",
    );
  });

  test.each(["-1h", "0s", "999999999y"])(
    "rejects the duration %p without posting a giveaway",
    async (duration) => {
      const { run, interaction } = setupCreate(async () => makeGiveaway(), {
        strings: { duration },
      });

      await run();

      expect(interaction.channel.send).not.toHaveBeenCalled();
      expect(replyText(interaction.reply.mock.calls[0]?.[0])).toContain(
        "Invalid duration",
      );
    },
  );

  test("rejects a minimum level above the maximum level", async () => {
    const { run, interaction } = setupCreate(async () => makeGiveaway(), {
      integers: { min_level: 10, max_level: 5 },
    });

    await run();

    expect(interaction.channel.send).not.toHaveBeenCalled();
    expect(replyText(interaction.reply.mock.calls[0]?.[0])).toContain(
      "Invalid level requirement",
    );
  });

  test("only accepts whole winner counts and levels within limits", () => {
    const command = new GiveawayCommand(
      {} as GiveawayService,
      {} as GiveawayDrawService,
      {} as GiveawayEndService,
      pino({ level: "silent" }),
    ).command;

    interface OptionJson {
      name: string;
      type: ApplicationCommandOptionType;
      options?: OptionJson[];
    }
    const subcommands = (command.options ?? []) as OptionJson[];
    const options = subcommands.flatMap(
      (subcommand) => subcommand.options ?? [],
    );
    const numeric = options.filter((o) =>
      ["winners", "min_level", "max_level"].includes(o.name),
    );

    expect(numeric).toHaveLength(4);
    for (const option of numeric) {
      expect(option.type).toBe(ApplicationCommandOptionType.Integer);
      expect(option).toMatchObject({ min_value: expect.any(Number) });
    }
    for (const option of numeric.filter((o) => o.name === "winners")) {
      expect(option).toMatchObject({ min_value: 1, max_value: 100 });
    }
  });

  test("deletes the giveaway message and rethrows when saving fails", async () => {
    const { run, interaction, giveawayMessage } = setupCreate(async () => {
      throw new Error("connection lost");
    });

    await expect(run()).rejects.toThrow("connection lost");

    expect(giveawayMessage.delete).toHaveBeenCalledTimes(1);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  test("rethrows the save error when deleting the message also fails", async () => {
    const { run, giveawayMessage } = setupCreate(async () => {
      throw new Error("connection lost");
    });
    giveawayMessage.delete.mockImplementation(async () => {
      throw new Error("Unknown Message");
    });

    await expect(run()).rejects.toThrow("connection lost");
  });
});
