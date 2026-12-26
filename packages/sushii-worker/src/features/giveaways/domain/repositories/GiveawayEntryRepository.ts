import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type * as schema from "@/infrastructure/database/schema";

import type { GiveawayEntry } from "../entities/GiveawayEntry";

export type CreateEntryResult = "entered" | "already_entered" | "not_active";

export type DeleteEntryResult = "removed" | "not_entered" | "not_active";

export interface PickedWinners {
  winnerIds: string[];
  /** All entries of the giveaway, picked or not. */
  totalEntries: number;
}

export interface GiveawayEntryRepository {
  /**
   * Save an entry unless the giveaway has ended or was deleted. Ending waits
   * for entries being saved, so a saved entry is always part of the draw.
   */
  createIfActive(
    giveawayId: string,
    userId: string,
  ): Promise<CreateEntryResult>;

  /**
   * Delete an entry unless the giveaway has ended, so a drawn winner can't
   * remove themselves.
   */
  deleteIfActive(
    giveawayId: string,
    userId: string,
  ): Promise<DeleteEntryResult>;

  /**
   * Find a giveaway entry by giveaway and user ID
   */
  findByGiveawayAndUser(
    giveawayId: string,
    userId: string,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<GiveawayEntry | null>;

  /**
   * Count entries for a giveaway
   */
  countByGiveaway(
    giveawayId: string,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<number>;

  /**
   * Pick random entries and mark them as picked in one step. Returns fewer
   * than `count` when there aren't enough entries. Previously picked entries
   * are skipped unless `allowRepeatWinners` is set.
   */
  pickRandomWinners(
    giveawayId: string,
    count: number,
    allowRepeatWinners: boolean,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<PickedWinners>;
}
