import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "@/infrastructure/database/schema";
import dayjs from "@/shared/domain/dayjs";

import type { GiveawayEntryData } from "../domain/entities/GiveawayEntry";
import { GiveawayEntry } from "../domain/entities/GiveawayEntry";
import type {
  CreateEntryResult,
  DeleteEntryResult,
  GiveawayEntryRepository,
  PickedWinners,
} from "../domain/repositories/GiveawayEntryRepository";

const entries = schema.giveawayEntriesInAppPublic;
const giveaways = schema.giveawaysInAppPublic;

export class DrizzleGiveawayEntryRepository implements GiveawayEntryRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  async createIfActive(
    giveawayId: string,
    userId: string,
  ): Promise<CreateEntryResult> {
    return this.db.transaction(async (tx) => {
      if (!(await this.lockActiveGiveaway(tx, giveawayId))) {
        return "not_active";
      }

      const inserted = await tx
        .insert(entries)
        .values({
          giveawayId: BigInt(giveawayId),
          userId: BigInt(userId),
          createdAt: new Date().toISOString(),
          isPicked: false,
        })
        .onConflictDoNothing({ target: [entries.giveawayId, entries.userId] })
        .returning({ userId: entries.userId });

      return inserted.length > 0 ? "entered" : "already_entered";
    });
  }

  async deleteIfActive(
    giveawayId: string,
    userId: string,
  ): Promise<DeleteEntryResult> {
    return this.db.transaction(async (tx) => {
      if (!(await this.lockActiveGiveaway(tx, giveawayId))) {
        return "not_active";
      }

      const deleted = await tx
        .delete(entries)
        .where(
          and(
            eq(entries.giveawayId, BigInt(giveawayId)),
            eq(entries.userId, BigInt(userId)),
          ),
        )
        .returning({ userId: entries.userId });

      return deleted.length > 0 ? "removed" : "not_entered";
    });
  }

  async findByGiveawayAndUser(
    giveawayId: string,
    userId: string,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<GiveawayEntry | null> {
    const database = tx ?? this.db;

    const [row] = await database
      .select()
      .from(entries)
      .where(
        and(
          eq(entries.giveawayId, BigInt(giveawayId)),
          eq(entries.userId, BigInt(userId)),
        ),
      )
      .limit(1);

    return row ? this.mapToEntity(row) : null;
  }

  async countByGiveaway(
    giveawayId: string,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<number> {
    const database = tx ?? this.db;

    const result = await database
      .select({ count: sql<number>`count(*)` })
      .from(entries)
      .where(eq(entries.giveawayId, BigInt(giveawayId)));

    // node-postgres returns bigint count(*) as a string
    return Number(result[0]?.count ?? 0);
  }

  async pickRandomWinners(
    giveawayId: string,
    count: number,
    allowRepeatWinners: boolean,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<PickedWinners> {
    if (!tx) {
      return this.db.transaction((innerTx) =>
        this.pickRandomWinners(giveawayId, count, allowRepeatWinners, innerTx),
      );
    }

    const ofGiveaway = eq(entries.giveawayId, BigInt(giveawayId));

    // Drizzle drops a negative limit, which would pick every entry
    const limit = Number.isFinite(count) ? Math.floor(count) : 0;
    let winnerIds: string[] = [];

    if (limit > 0) {
      // Row locks make concurrent draws skip each other's winners
      const candidates = tx
        .select({ userId: entries.userId })
        .from(entries)
        .where(
          allowRepeatWinners
            ? ofGiveaway
            : and(ofGiveaway, eq(entries.isPicked, false)),
        )
        .orderBy(sql`random()`)
        .limit(limit)
        .for("update");

      const picked = await tx
        .update(entries)
        .set({ isPicked: true })
        .where(and(ofGiveaway, inArray(entries.userId, candidates)))
        .returning({ userId: entries.userId });

      winnerIds = picked.map((row) => row.userId.toString());
    }

    const totalEntries = await this.countByGiveaway(giveawayId, tx);

    return { winnerIds, totalEntries };
  }

  /**
   * Share-locks the giveaway row while it is active. Ending the giveaway
   * updates that row, so it waits until this transaction commits.
   */
  private async lockActiveGiveaway(
    tx: NodePgDatabase<typeof schema>,
    giveawayId: string,
  ): Promise<boolean> {
    const [giveaway] = await tx
      .select({ id: giveaways.id })
      .from(giveaways)
      .where(
        and(eq(giveaways.id, BigInt(giveawayId)), eq(giveaways.isEnded, false)),
      )
      .for("share");

    return giveaway !== undefined;
  }

  private mapToEntity(row: typeof entries.$inferSelect): GiveawayEntry {
    const data: GiveawayEntryData = {
      giveawayId: row.giveawayId.toString(),
      userId: row.userId.toString(),
      // Stored without a time zone, always UTC
      createdAt: dayjs.utc(row.createdAt).toDate(),
      isPicked: row.isPicked,
    };

    return GiveawayEntry.fromData(data);
  }
}
