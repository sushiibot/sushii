import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type * as schema from "@/infrastructure/database/schema";
import {
  guildFeatureFlagsInAppPublic as flags,
  screeningGuildsInAppPublic as guilds,
  screeningVerdictsInAppPublic as verdicts,
} from "@/infrastructure/database/schema";

import type {
  RuleThresholds,
  ScreeningGuildSettings,
  ScreeningRuleId,
} from "../domain/types";

function historyQuery(
  guildId: string,
  id: ScreeningRuleId,
  thresholds: RuleThresholds,
) {
  const active = Object.values(thresholds).filter(
    (n): n is number => n !== null,
  );
  return {
    score: sql<number>`(${verdicts.scores}->>${id}::text)::float8`,
    minimum: active.length ? Math.min(...active) : null,
    scope: and(
      eq(verdicts.guildId, BigInt(guildId)),
      eq(verdicts.kind, "text"),
      gte(verdicts.createdAt, sql`now()-interval '7 days'`),
    ),
  };
}

export function unchanged(settings: ScreeningGuildSettings) {
  return and(
    eq(guilds.guildId, BigInt(settings.guildId)),
    eq(guilds.enabled, true),
    eq(guilds.maxMessages, settings.maxMessages),
    eq(guilds.windowHours, settings.windowHours),
    eq(guilds.logChannelId, BigInt(settings.logChannelId ?? "0")),
    eq(guilds.reviewThreshold, settings.reviewThreshold),
    eq(guilds.policies, settings.policies ?? []),
    settings.rules ? eq(guilds.rules, settings.rules) : isNull(guilds.rules),
    sql`exists(select 1 from ${flags} where ${flags.guildId} = ${guilds.guildId} and ${flags.flag} = 'member_screening')`,
  );
}

export class ScreeningPolicyStore {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  async reserveTest(settings: ScreeningGuildSettings) {
    const today = sql`date_trunc('day', now(), 'UTC')`;
    const rows = await this.db
      .update(guilds)
      .set({
        lastTest: sql`now()`,
        testsToday: sql`case when ${guilds.lastTest} >= ${today} then ${guilds.testsToday}+1 else 1 end`,
      })
      .where(
        and(
          unchanged(settings),
          sql`(${guilds.lastTest} is null or ${guilds.lastTest} <= now()-interval '15 seconds') and (${guilds.lastTest} is null or ${guilds.lastTest}<${today} or ${guilds.testsToday}<20)`,
        ),
      )
      .returning({ id: guilds.guildId });
    return rows.length > 0;
  }

  async preview(
    guildId: string,
    id: ScreeningRuleId,
    thresholds: RuleThresholds,
  ) {
    const { score, minimum, scope } = historyQuery(guildId, id, thresholds);
    const hits = (threshold: number | null) =>
      sql<number>`count(*) filter(where ${score} >= ${threshold}::float8)::int`;
    const [row] = await this.db
      .select({
        checked: sql<number>`count(${score})::int`,
        // As in decide(), every automatic action also posts a review.
        review: hits(minimum),
        delete: hits(thresholds.delete),
        timeout: hits(thresholds.timeout),
      })
      .from(verdicts)
      .where(scope);
    return row;
  }

  async recentMatches(
    guildId: string,
    id: ScreeningRuleId,
    thresholds: RuleThresholds,
  ) {
    const { score, minimum, scope } = historyQuery(guildId, id, thresholds);
    if (minimum === null) {
      return [];
    }
    // Only the triggering message. Do not return context or other members' messages.
    return this.db
      .select({
        channelId: sql<string>`${verdicts.channelId}::text`,
        messageId: sql<string>`${verdicts.messageId}::text`,
        reviewChannelId: sql<string | null>`${verdicts.postChannelId}::text`,
        deleted: verdicts.messageDeleted,
        flagged: verdicts.flagged,
        excerpt: sql<
          string | null
        >`left(${verdicts.judged}->'target'->-1->>'text', 181)`,
        score,
      })
      .from(verdicts)
      .where(and(scope, gte(score, minimum)))
      .orderBy(desc(verdicts.createdAt), desc(verdicts.id))
      .limit(25);
  }

  async claim(
    settings: ScreeningGuildSettings,
    id: number,
    automation: string,
  ) {
    const result = await this.db
      .update(verdicts)
      .set({ automation })
      .where(
        and(
          eq(verdicts.id, id),
          eq(verdicts.guildId, BigInt(settings.guildId)),
          isNull(verdicts.automation),
          isNull(verdicts.outcome),
          eq(verdicts.messageDeleted, false),
          sql`exists(select 1 from ${guilds} where ${unchanged(settings)})`,
        ),
      )
      .returning({ id: verdicts.id });
    return result.length > 0;
  }

  async finish(
    id: number,
    automation: string,
    deleted: boolean,
    timedOutBy: string | null,
  ) {
    await this.db
      .update(verdicts)
      .set({
        automation,
        ...(deleted ? { messageDeleted: true } : {}),
        ...(timedOutBy
          ? {
              outcome: "actioned" as const,
              outcomeAction: "timed out",
              outcomeBy: BigInt(timedOutBy),
              outcomeAt: new Date(),
            }
          : {}),
      })
      .where(eq(verdicts.id, id));
  }
}
