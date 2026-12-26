import type { Message } from "discord.js";
import type { Logger } from "pino";

import type { GiveawayEntryRepository } from "../domain/repositories/GiveawayEntryRepository";
import type { GiveawayRepository } from "../domain/repositories/GiveawayRepository";

/**
 * Updates the giveaway message to display the given entry count. Provided by
 * the composition root so the application layer doesn't depend on
 * presentation-layer component builders.
 */
export type GiveawayEntryCountUpdater = (
  giveawayMessage: Message<true>,
  entryCount: number,
) => Promise<void>;

export interface GiveawayEntryCountOptions {
  /** Update after this long without entry changes. */
  debounceMs: number;
  /** Update at most this long after the first pending change. */
  maxWaitMs: number;
}

const DEFAULT_OPTIONS: GiveawayEntryCountOptions = {
  debounceMs: 5000,
  maxWaitMs: 10000,
};

/**
 * Debounces edits of the entry count shown on giveaway messages, so a rush of
 * entries is one message edit instead of one per entry.
 *
 * Only the displayed count is delayed. Entries themselves are saved right
 * away, so nothing is lost if a pending update never runs.
 */
export class GiveawayEntryCountService {
  private pending = new Map<string, Message<true>>();

  private debounceTimer?: NodeJS.Timeout;
  private maxWaitTimer?: NodeJS.Timeout;
  private activeUpdate?: Promise<void>;

  private readonly options: GiveawayEntryCountOptions;

  constructor(
    private readonly giveawayEntryRepository: GiveawayEntryRepository,
    private readonly giveawayRepository: GiveawayRepository,
    private readonly updateEntryCount: GiveawayEntryCountUpdater,
    private readonly logger: Logger,
    options: Partial<GiveawayEntryCountOptions> = {},
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  /**
   * Ask for the entry count on the giveaway message to be refreshed soon.
   */
  requestUpdate(giveawayId: string, giveawayMessage: Message<true>): void {
    this.pending.set(giveawayId, giveawayMessage);
    this.schedule();
  }

  /**
   * Drop the pending update for a giveaway and wait for a running one, so a
   * late count edit can't overwrite the ended giveaway message.
   */
  async cancel(giveawayId: string): Promise<void> {
    this.pending.delete(giveawayId);

    if (this.activeUpdate) {
      await this.activeUpdate;
    }
  }

  /**
   * Run pending updates now. If updates are already running, waits for them
   * and then runs anything requested in the meantime.
   */
  async flush(): Promise<void> {
    this.clearTimers();

    while (this.activeUpdate) {
      await this.activeUpdate;
    }

    if (this.pending.size === 0) {
      return;
    }

    const batch = this.pending;
    this.pending = new Map();

    this.activeUpdate = this.updateMessages(batch).finally(() => {
      this.activeUpdate = undefined;
    });

    await this.activeUpdate;
  }

  private schedule(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      void this.flush();
    }, this.options.debounceMs);

    // Never restarted, so a steady stream of entries can't postpone the
    // update indefinitely
    if (!this.maxWaitTimer) {
      this.maxWaitTimer = setTimeout(() => {
        void this.flush();
      }, this.options.maxWaitMs);
    }
  }

  private clearTimers(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }

    if (this.maxWaitTimer) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = undefined;
    }
  }

  private async updateMessages(
    batch: Map<string, Message<true>>,
  ): Promise<void> {
    for (const [giveawayId, giveawayMessage] of batch) {
      // Best effort and isolated per giveaway, the entries are already saved
      try {
        await this.updateMessage(giveawayId, giveawayMessage);
      } catch (err) {
        this.logger.warn(
          { err, giveawayId },
          "Failed to update giveaway message entry count",
        );
      }
    }
  }

  private async updateMessage(
    giveawayId: string,
    giveawayMessage: Message<true>,
  ): Promise<void> {
    const giveaway = await this.giveawayRepository.findByGuildAndId(
      giveawayMessage.guildId,
      giveawayId,
    );

    // Ended giveaways show their final state, don't revert them to active
    if (!giveaway || giveaway.isEnded || giveaway.isExpired()) {
      return;
    }

    const entryCount =
      await this.giveawayEntryRepository.countByGiveaway(giveawayId);

    await this.updateEntryCount(giveawayMessage, entryCount);
  }
}
