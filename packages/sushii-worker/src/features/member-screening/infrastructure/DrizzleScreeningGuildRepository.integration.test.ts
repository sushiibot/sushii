import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import pino from "pino";

import * as schema from "@/infrastructure/database/schema";
import { PostgresTestDatabase } from "@/test/PostgresTestDatabase";

import type { ScreeningGuildSettings } from "../domain/types";
import { SCREENING_DEFAULTS, defaultScreeningSettings } from "../domain/types";
import { DrizzleScreeningGuildRepository } from "./DrizzleScreeningGuildRepository";
import { DrizzleScreeningVerdictRepository } from "./DrizzleScreeningVerdictRepository";
import { ScreeningPolicyStore } from "./ScreeningPolicyStore";

const GUILD = "100000000000000001";
const logger = pino({ level: "silent" });

function settings(
  overrides: Partial<ScreeningGuildSettings> = {},
): ScreeningGuildSettings {
  return {
    guildId: GUILD,
    logChannelId: "300000000000000001",
    ...SCREENING_DEFAULTS,
    rules: null,
    enabled: true,
    ...overrides,
  };
}

describe("DrizzleScreeningGuildRepository", () => {
  let testDb: PostgresTestDatabase;
  let db: NodePgDatabase<typeof schema>;
  let now: number;

  beforeAll(async () => {
    testDb = new PostgresTestDatabase();
    db = await testDb.initialize();
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await db.delete(schema.screeningGuildsInAppPublic);
    now = 1_000_000;
  });

  function newRepo(): DrizzleScreeningGuildRepository {
    return new DrizzleScreeningGuildRepository(db, logger, () => now);
  }

  test("policy edits, test reservations and enforcement are conditional on current settings", async () => {
    const repo = newRepo();
    const store = new ScreeningPolicyStore(db);
    const initial = await repo.upsert(settings());
    expect(await store.reserveTest(initial)).toBe(false);
    await db.insert(schema.guildFeatureFlagsInAppPublic).values({
      guildId: BigInt(GUILD),
      flag: "member_screening",
      enabledBy: 1n,
      enabledAt: new Date(),
    });
    expect(await store.reserveTest(initial)).toBe(true);
    expect(await store.reserveTest(initial)).toBe(false);
    expect(
      await repo.savePolicies(initial, [
        {
          id: "scam",
          thresholds: { review: 0.7, delete: 0.92, timeout: 0.95 },
        },
      ]),
    ).toBe(true);
    expect(await repo.savePolicies(initial, [])).toBe(false);
    const saved = await repo.findByGuildId(GUILD);
    if (!saved) throw new Error("missing settings");
    const verdicts = new DrizzleScreeningVerdictRepository(db);
    const row = await verdicts.insert({
      guildId: GUILD,
      channelId: "1",
      userId: "2",
      messageId: "3",
      kind: "text",
      flagged: true,
      scores: { scam: 0.93 },
      judged: {
        context: [{ author: "Other", text: "private context" }],
        target: [
          { author: "User", text: "previous" },
          { author: "User", text: "current" },
        ],
      },
      createdAt: new Date(),
    });
    expect(
      await store.preview(GUILD, "scam", {
        review: 0.7,
        delete: 0.92,
        timeout: 0.95,
      }),
    ).toEqual({
      checked: 1,
      review: 1,
      delete: 1,
      timeout: 0,
    });
    expect(
      await store.preview(GUILD, "scam", {
        review: null,
        delete: 0.9,
        timeout: null,
      }),
    ).toEqual({ checked: 1, review: 1, delete: 1, timeout: 0 });
    expect(
      await store.preview(GUILD, "c_new", {
        review: 0.7,
        delete: null,
        timeout: 0.95,
      }),
    ).toEqual({
      checked: 0,
      review: 0,
      delete: 0,
      timeout: 0,
    });
    const actions = { review: null, delete: 0.93, timeout: null };
    expect(await store.recentMatches(GUILD, "scam", actions)).toEqual([
      {
        channelId: "1",
        messageId: "3",
        score: 0.93,
        flagged: true,
        deleted: false,
        excerpt: "current",
        reviewChannelId: null,
      },
    ]);
    expect(await store.recentMatches("2", "scam", actions)).toEqual([]);
    expect(
      await store.recentMatches(GUILD, "scam", { ...actions, delete: 0.94 }),
    ).toEqual([]);
    expect(
      await store.recentMatches(GUILD, "scam", { ...actions, delete: null }),
    ).toEqual([]);
    expect(await store.claim(initial, row.id, "pending")).toBe(false);
    expect(await store.claim(saved, row.id, "pending")).toBe(true);
    expect(await store.claim(saved, row.id, "pending")).toBe(false);
    await store.finish(row.id, "deleted", true, null);
    expect(await verdicts.findById(row.id)).toMatchObject({
      automation: "deleted",
      messageDeleted: true,
    });
  });

  test("upsert inserts, replaces and round-trips settings", async () => {
    const repo = newRepo();

    const created = await repo.upsert(settings());
    expect(created).toEqual(settings());

    const updated = await repo.upsert(
      settings({
        logChannelId: null,
        rules: ["scam", "sale"],
        reviewThreshold: 0.55,
      }),
    );
    expect(updated.logChannelId).toBeNull();
    expect(updated.rules).toEqual(["scam", "sale"]);
    expect(updated.reviewThreshold).toBe(0.55);
    expect(await repo.list()).toEqual([updated]);
  });

  test("patch creates a missing row from defaults", async () => {
    const repo = newRepo();

    const created = await repo.patch(GUILD, { enabled: true });

    expect(created).toEqual({
      ...defaultScreeningSettings(GUILD),
      enabled: true,
    });
    expect(await repo.findByGuildId(GUILD)).toEqual(created);
  });

  test("patch changes only the given fields", async () => {
    const repo = newRepo();
    await repo.upsert(settings({ rules: ["scam"], maxMessages: 5 }));

    const updated = await repo.patch(GUILD, {
      logChannelId: null,
      checkAvatars: false,
      windowHours: undefined,
    });

    expect(updated).toEqual(
      settings({
        rules: ["scam"],
        maxMessages: 5,
        logChannelId: null,
        checkAvatars: false,
      }),
    );
    expect(await repo.findByGuildId(GUILD)).toEqual(updated);
    expect(await repo.list()).toEqual([updated]);
  });

  test("patch with no changes returns the existing row", async () => {
    const repo = newRepo();
    await repo.upsert(settings({ maxMessages: 9 }));

    expect(await repo.patch(GUILD, {})).toEqual(settings({ maxMessages: 9 }));
  });

  test("findByGuildId reflects upsert and delete right away", async () => {
    const repo = newRepo();
    expect(await repo.findByGuildId(GUILD)).toBeNull();

    await repo.upsert(settings());
    expect((await repo.findByGuildId(GUILD))?.maxMessages).toBe(20);

    await repo.upsert(settings({ maxMessages: 5 }));
    expect((await repo.findByGuildId(GUILD))?.maxMessages).toBe(5);

    expect(await repo.delete(GUILD)).toBe(true);
    expect(await repo.findByGuildId(GUILD)).toBeNull();
    expect(await repo.delete(GUILD)).toBe(false);
  });

  test("snapshot is reused for 60s, then refreshed", async () => {
    const repo = newRepo();
    expect(await repo.findByGuildId(GUILD)).toBeNull();

    // Written by another process: this repository's snapshot doesn't see it yet.
    await newRepo().upsert(settings());

    now += 59_000;
    expect(await repo.findByGuildId(GUILD)).toBeNull();

    now += 1_000;
    expect((await repo.findByGuildId(GUILD))?.guildId).toBe(GUILD);
  });

  test("concurrent lookups share one refresh", async () => {
    const repo = newRepo();
    await newRepo().upsert(settings());

    let listCalls = 0;
    const originalList = repo.list.bind(repo);
    repo.list = async () => {
      listCalls += 1;
      return originalList();
    };

    const results = await Promise.all([
      repo.findByGuildId(GUILD),
      repo.findByGuildId(GUILD),
      repo.findByGuildId("100000000000000002"),
    ]);

    expect(listCalls).toBe(1);
    expect(results.map((r) => r?.guildId ?? null)).toEqual([
      GUILD,
      GUILD,
      null,
    ]);
  });

  test("refresh failures serve the last snapshot and retry after 5s", async () => {
    const repo = newRepo();
    await repo.upsert(settings());

    let listCalls = 0;
    let failing = true;
    const originalList = repo.list.bind(repo);
    repo.list = async () => {
      listCalls += 1;
      if (failing) {
        throw new Error("db down");
      }
      return originalList();
    };

    now += 60_000;
    expect((await repo.findByGuildId(GUILD))?.guildId).toBe(GUILD);
    expect(listCalls).toBe(1);

    now += 4_000;
    expect((await repo.findByGuildId(GUILD))?.guildId).toBe(GUILD);
    expect(listCalls).toBe(1);

    now += 1_000;
    failing = false;
    await repo.findByGuildId(GUILD);
    expect(listCalls).toBe(2);
  });

  test("refresh failure with no snapshot throws", async () => {
    const repo = newRepo();
    repo.list = async () => {
      throw new Error("db down");
    };

    await expect(repo.findByGuildId(GUILD)).rejects.toThrow("db down");
    // A write still succeeds even though no snapshot could be loaded.
    expect((await repo.upsert(settings())).guildId).toBe(GUILD);
  });

  test("failed initial load is not retried for 5s", async () => {
    const repo = newRepo();
    await newRepo().upsert(settings());

    let listCalls = 0;
    let failing = true;
    const originalList = repo.list.bind(repo);
    repo.list = async () => {
      listCalls += 1;
      if (failing) {
        throw new Error("db down");
      }
      return originalList();
    };

    await expect(repo.findByGuildId(GUILD)).rejects.toThrow("db down");
    now += 4_000;
    failing = false;
    await expect(repo.findByGuildId(GUILD)).rejects.toThrow("db down");
    expect(listCalls).toBe(1);

    now += 1_000;
    expect((await repo.findByGuildId(GUILD))?.guildId).toBe(GUILD);
    expect(listCalls).toBe(2);
  });

  test("upsert and delete succeed and update the snapshot when the follow-up refresh fails", async () => {
    const repo = newRepo();
    await repo.upsert(settings());

    repo.list = async () => {
      throw new Error("db down");
    };

    const updated = await repo.upsert(settings({ maxMessages: 7 }));
    expect(updated.maxMessages).toBe(7);
    expect((await repo.findByGuildId(GUILD))?.maxMessages).toBe(7);

    expect(await repo.delete(GUILD)).toBe(true);
    expect(await repo.findByGuildId(GUILD)).toBeNull();
  });
});
