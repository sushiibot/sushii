import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import type { Client } from "discord.js";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import pino from "pino";

import type { DeploymentService } from "@/features/deployment/application/DeploymentService";
import type { GiveawayData } from "@/features/giveaways/domain/entities/Giveaway";
import type { GiveawayMetrics } from "@/features/giveaways/infrastructure/metrics/GiveawayMetrics";
import { GiveawayTask } from "@/features/giveaways/infrastructure/tasks/GiveawayTask";
import { createGiveawayServices } from "@/features/giveaways/setup";
import type { UserLevelRepository } from "@/features/leveling/domain/repositories/UserLevelRepository";
import * as schema from "@/infrastructure/database/schema";
import type { SushiiNotificationService } from "@/shared/infrastructure/SushiiNotificationService";
import { PostgresTestDatabase } from "@/test/PostgresTestDatabase";

const SHARD_COUNT = 2;
const GUILD_SHARD_0 = (2n << 22n).toString();
const GUILD_SHARD_1 = (1n << 22n).toString();

const logger = pino({ level: "silent" });

let postgresTest: PostgresTestDatabase;
let db: NodePgDatabase<typeof schema>;

function giveawayData(overrides: Partial<GiveawayData> = {}): GiveawayData {
  return {
    id: "1000",
    channelId: "500",
    guildId: GUILD_SHARD_0,
    hostUserId: "400",
    numWinners: 1,
    prize: "Prize",
    startAt: new Date(Date.now() - 120_000),
    endAt: new Date(Date.now() - 1_000),
    isEnded: false,
    ...overrides,
  };
}

/**
 * One bot process with its own Discord client, services and task, sharing the
 * database with every other process.
 */
function makeProcess(shardList: number[], guildIds: string[], active = true) {
  const send = mock(async (_options: unknown) => undefined);
  const channel = {
    isTextBased: () => true,
    isDMBased: () => false,
    send,
    messages: { edit: mock(async () => undefined) },
  };

  const client = {
    options: { shardCount: SHARD_COUNT },
    cluster: { shardList },
    guilds: {
      cache: new Map(guildIds.map((id) => [id, { id, available: true }])),
    },
    channels: { fetch: async () => channel },
  } as unknown as Client;

  const services = createGiveawayServices({
    db,
    userLevelRepository: {} as UserLevelRepository,
    client,
    logger,
  });

  const deployment = { active };
  const task = new GiveawayTask(
    client,
    {
      isCurrentDeploymentActive: () => deployment.active,
      getCurrentDeployment: () => "blue",
    } as unknown as DeploymentService,
    services.giveawayService,
    services.giveawayEndService,
    {
      endedGiveawaysCounter: { add: () => undefined },
      activeGiveawaysGauge: { record: () => undefined },
    } as unknown as GiveawayMetrics,
    { notify: async () => false } as unknown as SushiiNotificationService,
  );

  return { services, task, send, deployment };
}

async function entriesOf(giveawayId: string) {
  return db
    .select()
    .from(schema.giveawayEntriesInAppPublic)
    .where(
      eq(schema.giveawayEntriesInAppPublic.giveawayId, BigInt(giveawayId)),
    );
}

async function pickedUserIds(giveawayId: string): Promise<string[]> {
  const entries = await entriesOf(giveawayId);
  return entries
    .filter((entry) => entry.isPicked)
    .map((entry) => entry.userId.toString())
    .sort();
}

async function isEnded(giveawayId: string): Promise<boolean | undefined> {
  const [row] = await db
    .select()
    .from(schema.giveawaysInAppPublic)
    .where(eq(schema.giveawaysInAppPublic.id, BigInt(giveawayId)));
  return row?.isEnded;
}

function userIds(count: number, start = 100): string[] {
  return Array.from({ length: count }, (_, i) => String(start + i));
}

describe("Giveaway consistency", () => {
  beforeAll(async () => {
    postgresTest = new PostgresTestDatabase();
    db = await postgresTest.initialize();
  });

  afterAll(async () => {
    await postgresTest.close();
  });

  beforeEach(async () => {
    await db.delete(schema.giveawayEntriesInAppPublic);
    await db.delete(schema.giveawaysInAppPublic);
  });

  describe("entries", () => {
    test("are saved immediately and only once", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayService, giveawayEntryService } = services;
      await giveawayService.createGiveaway(
        giveawayData({ endAt: new Date(Date.now() + 60_000) }),
      );

      expect(await giveawayEntryService.addEntry("1000", "11")).toBe("entered");
      expect(await entriesOf("1000")).toHaveLength(1);

      expect(await giveawayEntryService.addEntry("1000", "11")).toBe(
        "already_entered",
      );
      expect(await entriesOf("1000")).toHaveLength(1);
    });

    test("double clicks racing each other save one entry", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      await services.giveawayService.createGiveaway(giveawayData());

      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          services.giveawayEntryService.addEntry("1000", "11"),
        ),
      );

      expect(results.filter((r) => r === "entered")).toHaveLength(1);
      expect(results.filter((r) => r === "already_entered")).toHaveLength(7);
      expect(await entriesOf("1000")).toHaveLength(1);
    });

    test("are refused once the giveaway ended or was deleted", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayService, giveawayEntryService } = services;
      await giveawayService.createGiveaway(giveawayData({ id: "1000" }));
      await giveawayService.createGiveaway(giveawayData({ id: "2000" }));

      await giveawayService.claimGiveawayForEnding("1000");
      await giveawayService.deleteGiveaway(GUILD_SHARD_0, "2000");

      expect(await giveawayEntryService.addEntry("1000", "11")).toBe(
        "not_active",
      );
      expect(await giveawayEntryService.addEntry("2000", "11")).toBe(
        "not_active",
      );
      expect(await entriesOf("1000")).toHaveLength(0);
    });

    test("can be removed while active, but not after the giveaway ended", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayService, giveawayEntryService } = services;
      await giveawayService.createGiveaway(giveawayData());

      await giveawayEntryService.addEntry("1000", "11");
      await giveawayEntryService.addEntry("1000", "22");

      expect(await giveawayEntryService.removeEntry("1000", "11")).toBe(
        "removed",
      );
      expect(await giveawayEntryService.removeEntry("1000", "11")).toBe(
        "not_entered",
      );
      expect(await giveawayEntryService.addEntry("1000", "11")).toBe("entered");

      await services.giveawayDrawService.endAndDrawWinners("1000");

      expect(await giveawayEntryService.removeEntry("1000", "22")).toBe(
        "not_active",
      );
      expect(await entriesOf("1000")).toHaveLength(2);
    });

    test("of one giveaway are unaffected by deleting another", async () => {
      const { services, task } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayService, giveawayEntryService } = services;
      await giveawayService.createGiveaway(giveawayData({ id: "1000" }));
      await giveawayService.createGiveaway(giveawayData({ id: "2000" }));
      await giveawayEntryService.addEntry("1000", "11");
      await giveawayEntryService.addEntry("2000", "22");

      await giveawayService.deleteGiveaway(GUILD_SHARD_0, "1000");
      await task.onTick();

      expect(await entriesOf("1000")).toHaveLength(0);
      expect(await pickedUserIds("2000")).toEqual(["22"]);
    });
  });

  describe("ending across clusters and deployments", () => {
    test("each cluster ends only the giveaways of its own guilds", async () => {
      const cluster0 = makeProcess([0], [GUILD_SHARD_0]);
      const cluster1 = makeProcess([1], [GUILD_SHARD_1]);

      await cluster0.services.giveawayService.createGiveaway(
        giveawayData({ id: "1000", guildId: GUILD_SHARD_0 }),
      );
      await cluster0.services.giveawayService.createGiveaway(
        giveawayData({ id: "2000", guildId: GUILD_SHARD_1 }),
      );
      await cluster0.services.giveawayEntryService.addEntry("1000", "11");
      await cluster1.services.giveawayEntryService.addEntry("2000", "22");

      await cluster0.task.onTick();

      expect(await isEnded("1000")).toBe(true);
      expect(await isEnded("2000")).toBe(false);

      await cluster1.task.onTick();

      expect(await isEnded("2000")).toBe(true);
      expect(await pickedUserIds("1000")).toEqual(["11"]);
      expect(await pickedUserIds("2000")).toEqual(["22"]);
      expect(cluster0.send).toHaveBeenCalledTimes(1);
      expect(cluster1.send).toHaveBeenCalledTimes(1);
    });

    test("concurrent tasks and a manual end draw winners exactly once", async () => {
      for (let round = 0; round < 15; round++) {
        await db.delete(schema.giveawayEntriesInAppPublic);
        await db.delete(schema.giveawaysInAppPublic);

        const taskA = makeProcess([0], [GUILD_SHARD_0]);
        const taskB = makeProcess([0], [GUILD_SHARD_0]);
        const manual = makeProcess([0], [GUILD_SHARD_0]);

        const giveaway = await taskA.services.giveawayService.createGiveaway(
          giveawayData({ numWinners: 2 }),
        );
        for (const userId of userIds(10)) {
          await taskA.services.giveawayEntryService.addEntry("1000", userId);
        }

        await Promise.all([
          taskA.task.onTick(),
          taskB.task.onTick(),
          manual.services.giveawayEndService.endGiveaway(giveaway, {
            endIfChannelUnavailable: false,
          }),
        ]);

        expect(await pickedUserIds("1000")).toHaveLength(2);
        expect(
          taskA.send.mock.calls.length +
            taskB.send.mock.calls.length +
            manual.send.mock.calls.length,
        ).toBe(1);
      }
    });

    test("an entry accepted by the old deployment is drawn by the new one", async () => {
      const oldSlot = makeProcess([0], [GUILD_SHARD_0]);
      const newSlot = makeProcess([0], [GUILD_SHARD_0], false);

      await oldSlot.services.giveawayService.createGiveaway(giveawayData());
      await oldSlot.services.giveawayEntryService.addEntry("1000", "11");

      oldSlot.deployment.active = false;
      newSlot.deployment.active = true;

      await oldSlot.task.onTick();
      expect(await isEnded("1000")).toBe(false);

      await newSlot.task.onTick();

      expect(await pickedUserIds("1000")).toEqual(["11"]);
      expect(newSlot.send).toHaveBeenCalledTimes(1);
      expect(oldSlot.send).not.toHaveBeenCalled();
    });

    test("every entry accepted while the giveaway is ending is part of the draw", async () => {
      for (let round = 0; round < 10; round++) {
        await db.delete(schema.giveawayEntriesInAppPublic);
        await db.delete(schema.giveawaysInAppPublic);

        const entering = makeProcess([0], [GUILD_SHARD_0]);
        const ending = makeProcess([0], [GUILD_SHARD_0]);
        const users = userIds(30);

        // More winners than entries, so every entry in the draw is picked
        await entering.services.giveawayService.createGiveaway(
          giveawayData({ numWinners: 1000 }),
        );

        const [results] = await Promise.all([
          Promise.all(
            users.map((userId) =>
              entering.services.giveawayEntryService.addEntry("1000", userId),
            ),
          ),
          ending.task.onTick(),
        ]);

        const accepted = users
          .filter((_, i) => results[i] === "entered")
          .sort();
        const refused = results.filter((r) => r === "not_active");

        expect(accepted.length + refused.length).toBe(users.length);
        expect(await pickedUserIds("1000")).toEqual(accepted);
        expect(await entriesOf("1000")).toHaveLength(accepted.length);
      }
    });

    test("a failed draw leaves the giveaway active for the next run", async () => {
      const { services, task } = makeProcess([0], [GUILD_SHARD_0]);
      await services.giveawayService.createGiveaway(giveawayData());
      await services.giveawayEntryService.addEntry("1000", "11");

      const pick = services.giveawayEntryRepository.pickRandomWinners.bind(
        services.giveawayEntryRepository,
      );
      let failNext = true;
      services.giveawayEntryRepository.pickRandomWinners = async (...args) => {
        const picked = await pick(...args);
        if (failNext) {
          failNext = false;
          throw new Error("connection lost");
        }
        return picked;
      };

      await task.onTick();

      // Rolled back together, the entry is still unpicked
      expect(await isEnded("1000")).toBe(false);
      expect(await pickedUserIds("1000")).toEqual([]);

      await task.onTick();

      expect(await isEnded("1000")).toBe(true);
      expect(await pickedUserIds("1000")).toEqual(["11"]);
    });
  });

  describe("drawing", () => {
    test.each([0, -1, -50])(
      "a stored winner count of %p picks no one",
      async (numWinners) => {
        const { services, task, send } = makeProcess([0], [GUILD_SHARD_0]);
        await services.giveawayService.createGiveaway(
          giveawayData({ numWinners }),
        );
        for (const userId of userIds(5)) {
          await services.giveawayEntryService.addEntry("1000", userId);
        }

        await task.onTick();

        expect(await isEnded("1000")).toBe(true);
        expect(await pickedUserIds("1000")).toEqual([]);
        expect(send).not.toHaveBeenCalled();
      },
    );

    test("rerolls skip previous winners unless repeats are allowed", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayDrawService, giveawayEntryService } = services;
      await services.giveawayService.createGiveaway(
        giveawayData({ numWinners: 2 }),
      );
      for (const userId of userIds(3)) {
        await giveawayEntryService.addEntry("1000", userId);
      }

      const ended = await giveawayDrawService.endAndDrawWinners("1000");
      if (!ended) {
        throw new Error("Giveaway was not ended");
      }
      const firstWinners = ended.draw.winnerIds;
      expect(firstWinners).toHaveLength(2);

      const reroll = await giveawayDrawService.drawWinners(
        ended.giveaway,
        false,
        2,
      );
      expect(reroll.winnerIds).toHaveLength(1);
      expect(firstWinners).not.toContain(reroll.winnerIds[0]);
      expect(reroll.hasInsufficientWinners).toBe(true);

      const exhausted = await giveawayDrawService.drawWinners(
        ended.giveaway,
        false,
        1,
      );
      expect(exhausted.winnerIds).toEqual([]);

      const repeat = await giveawayDrawService.drawWinners(
        ended.giveaway,
        true,
        3,
      );
      expect([...repeat.winnerIds].sort()).toEqual(userIds(3));
    });

    test("concurrent rerolls never pick the same person", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayDrawService, giveawayEntryService } = services;
      await services.giveawayService.createGiveaway(
        giveawayData({ numWinners: 1 }),
      );
      for (const userId of userIds(40)) {
        await giveawayEntryService.addEntry("1000", userId);
      }

      const ended = await giveawayDrawService.endAndDrawWinners("1000");
      if (!ended) {
        throw new Error("Giveaway was not ended");
      }

      const rerolls = await Promise.all(
        Array.from({ length: 6 }, () =>
          giveawayDrawService.drawWinners(ended.giveaway, false, 5),
        ),
      );

      const winners = [
        ...ended.draw.winnerIds,
        ...rerolls.flatMap((reroll) => reroll.winnerIds),
      ];
      expect(new Set(winners).size).toBe(winners.length);
      expect((await pickedUserIds("1000")).length).toBe(winners.length);
    });
  });

  describe("storage", () => {
    test("times survive a round trip whatever the process time zone", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const endAt = new Date(Date.now() + 3_600_000);

      await services.giveawayService.createGiveaway(giveawayData({ endAt }));
      const giveaway = await services.giveawayService.getGiveaway(
        GUILD_SHARD_0,
        "1000",
      );

      expect(giveaway?.endAt.getTime()).toBe(endAt.getTime());
      expect(giveaway?.isExpired()).toBe(false);
    });

    test("completed giveaways list the most recently ended first", async () => {
      const { services } = makeProcess([0], [GUILD_SHARD_0]);
      const { giveawayService } = services;

      for (let i = 0; i < 30; i++) {
        await giveawayService.createGiveaway(
          giveawayData({
            id: String(1000 + i),
            endAt: new Date(Date.now() - (30 - i) * 60_000),
            isEnded: true,
          }),
        );
      }

      const completed =
        await giveawayService.getCompletedGiveaways(GUILD_SHARD_0);

      expect(completed).toHaveLength(25);
      expect(completed[0].id).toBe("1029");
      expect(completed[24].id).toBe("1005");
    });
  });
});
