import { describe, expect, mock, test } from "bun:test";
import type { Message } from "discord.js";
import pino from "pino";

import { Giveaway } from "../domain/entities/Giveaway";
import type { GiveawayEntryRepository } from "../domain/repositories/GiveawayEntryRepository";
import type { GiveawayRepository } from "../domain/repositories/GiveawayRepository";
import { GiveawayEntryCountService } from "./GiveawayEntryCountService";

const GUILD_ID = "100";

function makeGiveaway(id: string, overrides: { isEnded?: boolean } = {}) {
  return new Giveaway({
    id,
    channelId: "500",
    guildId: GUILD_ID,
    hostUserId: "400",
    numWinners: 1,
    prize: "Prize",
    startAt: new Date(Date.now() - 60_000),
    endAt: new Date(Date.now() + 60_000),
    isEnded: overrides.isEnded ?? false,
  });
}

function makeMessage(): Message<true> {
  return { guildId: GUILD_ID } as unknown as Message<true>;
}

function setup(
  options: {
    findGiveaway?: (id: string) => Promise<Giveaway | null>;
    updateEntryCount?: (message: Message<true>, count: number) => Promise<void>;
    debounceMs?: number;
    maxWaitMs?: number;
  } = {},
) {
  const findByGuildAndId = mock(
    async (_guildId: string, id: string) =>
      options.findGiveaway?.(id) ?? makeGiveaway(id),
  );
  const countByGiveaway = mock(async () => 7);
  const updateEntryCount = mock(
    options.updateEntryCount ?? (async () => undefined),
  );

  const service = new GiveawayEntryCountService(
    { countByGiveaway } as unknown as GiveawayEntryRepository,
    { findByGuildAndId } as unknown as GiveawayRepository,
    updateEntryCount,
    pino({ level: "silent" }),
    {
      debounceMs: options.debounceMs ?? 60_000,
      maxWaitMs: options.maxWaitMs ?? 60_000,
    },
  );

  return { service, updateEntryCount, countByGiveaway };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("GiveawayEntryCountService", () => {
  test("edits a giveaway message once for many entry changes", async () => {
    const { service, updateEntryCount } = setup();
    const message = makeMessage();

    for (let i = 0; i < 50; i++) {
      service.requestUpdate("1", message);
    }
    await service.flush();

    expect(updateEntryCount).toHaveBeenCalledTimes(1);
    expect(updateEntryCount).toHaveBeenCalledWith(message, 7);
  });

  test("updates after the debounce delay without an explicit flush", async () => {
    const { service, updateEntryCount } = setup({ debounceMs: 10 });

    service.requestUpdate("1", makeMessage());
    expect(updateEntryCount).not.toHaveBeenCalled();

    await wait(40);

    expect(updateEntryCount).toHaveBeenCalledTimes(1);
  });

  test("a steady stream of entries can't postpone the update past the max wait", async () => {
    const { service, updateEntryCount } = setup({
      debounceMs: 30,
      maxWaitMs: 60,
    });
    const message = makeMessage();

    for (let i = 0; i < 12; i++) {
      service.requestUpdate("1", message);
      await wait(10);
    }

    expect(updateEntryCount.mock.calls.length).toBeGreaterThanOrEqual(1);
    await service.cancel("1");
  });

  test.each([
    ["ended", async (id: string) => makeGiveaway(id, { isEnded: true })],
    ["deleted", async () => null],
  ])(
    "doesn't edit the message of a %s giveaway",
    async (_name, findGiveaway) => {
      const { service, updateEntryCount } = setup({ findGiveaway });

      service.requestUpdate("1", makeMessage());
      await service.flush();

      expect(updateEntryCount).not.toHaveBeenCalled();
    },
  );

  test("a failed edit doesn't stop other giveaways from updating", async () => {
    const edited: Message<true>[] = [];
    const failing = makeMessage();
    const working = makeMessage();

    const { service } = setup({
      updateEntryCount: async (message) => {
        if (message === failing) {
          throw new Error("Unknown Message");
        }
        edited.push(message);
      },
    });

    service.requestUpdate("1", failing);
    service.requestUpdate("2", working);
    await service.flush();

    expect(edited).toEqual([working]);
  });

  test("cancel drops a pending update", async () => {
    const { service, updateEntryCount } = setup();

    service.requestUpdate("1", makeMessage());
    service.requestUpdate("2", makeMessage());
    await service.cancel("1");
    await service.flush();

    expect(updateEntryCount).toHaveBeenCalledTimes(1);
  });

  test("cancel waits for an edit that is already running", async () => {
    let finishEdit: () => void = () => undefined;
    let editFinished = false;

    const { service } = setup({
      updateEntryCount: () =>
        new Promise<void>((resolve) => {
          finishEdit = () => {
            editFinished = true;
            resolve();
          };
        }),
    });

    service.requestUpdate("1", makeMessage());
    const flushing = service.flush();
    await wait(5);

    const cancelling = service.cancel("1").then(() => editFinished);
    finishEdit();

    expect(await cancelling).toBe(true);
    await flushing;
  });
});
