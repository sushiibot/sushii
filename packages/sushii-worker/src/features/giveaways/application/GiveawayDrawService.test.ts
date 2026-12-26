import { describe, expect, mock, test } from "bun:test";
import type { GuildTextBasedChannel } from "discord.js";
import pino from "pino";

import { Giveaway } from "../domain/entities/Giveaway";
import type { GiveawayEntryRepository } from "../domain/repositories/GiveawayEntryRepository";
import type { GiveawayRepository } from "../domain/repositories/GiveawayRepository";
import {
  GiveawayDrawService,
  buildWinnerAnnouncements,
} from "./GiveawayDrawService";

function makeGiveaway(prize = "Prize"): Giveaway {
  return new Giveaway({
    id: "1",
    channelId: "500",
    guildId: "100",
    hostUserId: "400",
    numWinners: 3,
    prize,
    startAt: new Date(Date.now() - 120_000),
    endAt: new Date(Date.now() - 1_000),
    isEnded: true,
  });
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    (100000000000000000n + BigInt(i)).toString(),
  );
}

function setup(picked: { winnerIds: string[]; totalEntries: number }) {
  const service = new GiveawayDrawService(
    {
      pickRandomWinners: mock(async () => picked),
    } as unknown as GiveawayEntryRepository,
    {} as GiveawayRepository,
    pino({ level: "silent" }),
  );

  return { service };
}

describe("buildWinnerAnnouncements", () => {
  test("keeps a normal announcement as one message", () => {
    const messages = buildWinnerAnnouncements(["1", "2"], "Nitro");

    expect(messages).toEqual([
      {
        content: "Congratulations to <@1>, <@2>! You won: **Nitro**",
        winnerIds: ["1", "2"],
      },
    ]);
  });

  test("splits many winners within the length and mention limits", () => {
    const winnerIds = ids(250);
    const messages = buildWinnerAnnouncements(winnerIds, "p".repeat(256));

    expect(messages.length).toBeGreaterThan(1);
    expect(messages.flatMap((m) => m.winnerIds)).toEqual(winnerIds);
    for (const message of messages) {
      expect(message.content.length).toBeLessThanOrEqual(2000);
      expect(message.winnerIds.length).toBeLessThanOrEqual(100);
    }
  });

  test("announces nothing without winners", () => {
    expect(buildWinnerAnnouncements([], "Nitro")).toEqual([]);
  });
});

describe("GiveawayDrawService", () => {
  test("only pings the winners, and still posts if the giveaway message is gone", async () => {
    const { service } = setup({ winnerIds: [], totalEntries: 0 });
    const send = mock(async (_options: unknown) => undefined);

    await service.sendWinnersMessage(
      { send } as unknown as GuildTextBasedChannel,
      makeGiveaway("@everyone <@&123>"),
      ["11", "22"],
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      allowedMentions: { users: ["11", "22"], repliedUser: false },
      reply: { messageReference: "1", failIfNotExists: false },
    });
  });

  test.each([
    [
      "no entries",
      { winnerIds: [], totalEntries: 0 },
      "No eligible entries found",
    ],
    [
      "fewer entries than winners",
      { winnerIds: ["1"], totalEntries: 1 },
      "Only 1 entries available, but 3 winners requested",
    ],
    [
      "previous winners excluded",
      { winnerIds: ["1"], totalEntries: 5 },
      "Some users were excluded (previously picked). Enable repeat winners to include them.",
    ],
  ])("explains a short draw (%s)", async (_name, picked, reason) => {
    const { service } = setup(picked);

    const result = await service.drawWinners(makeGiveaway(), false, 3);

    expect(result).toEqual({
      winnerIds: picked.winnerIds,
      hasInsufficientWinners: true,
      reason,
    });
  });

  test("reports a full draw without a reason", async () => {
    const { service } = setup({ winnerIds: ["1", "2", "3"], totalEntries: 9 });

    const result = await service.drawWinners(makeGiveaway(), false, 3);

    expect(result).toEqual({
      winnerIds: ["1", "2", "3"],
      hasInsufficientWinners: false,
      reason: undefined,
    });
  });
});
