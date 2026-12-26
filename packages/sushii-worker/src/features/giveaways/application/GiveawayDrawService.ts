import type { GuildTextBasedChannel } from "discord.js";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Logger } from "pino";

import type * as schema from "@/infrastructure/database/schema";

import type { Giveaway } from "../domain/entities/Giveaway";
import type { GiveawayEntryRepository } from "../domain/repositories/GiveawayEntryRepository";
import type { GiveawayRepository } from "../domain/repositories/GiveawayRepository";

export interface DrawResult {
  winnerIds: string[];
  hasInsufficientWinners: boolean;
  reason?: string;
}

export interface EndedDraw {
  /** The giveaway, now marked as ended */
  giveaway: Giveaway;
  draw: DrawResult;
}

const MAX_MESSAGE_LENGTH = 2000;
/** Discord allows at most 100 user IDs in allowed_mentions */
const MAX_MENTIONS_PER_MESSAGE = 100;
const MAX_ANNOUNCED_PRIZE_LENGTH = 256;

function winnersMessage(mentions: string[], prize: string): string {
  return `Congratulations to ${mentions.join(", ")}! You won: **${prize}**`;
}

/**
 * Splits winners over as many announcement messages as needed to stay within
 * Discord's message length and mention limits.
 */
export function buildWinnerAnnouncements(
  winnerIds: string[],
  prize: string,
): { content: string; winnerIds: string[] }[] {
  const shownPrize =
    prize.length > MAX_ANNOUNCED_PRIZE_LENGTH
      ? `${prize.slice(0, MAX_ANNOUNCED_PRIZE_LENGTH - 1)}…`
      : prize;

  const messages: { content: string; winnerIds: string[] }[] = [];
  let chunk: string[] = [];

  const flushChunk = (): void => {
    if (chunk.length === 0) {
      return;
    }

    messages.push({
      content: winnersMessage(
        chunk.map((id) => `<@${id}>`),
        shownPrize,
      ),
      winnerIds: chunk,
    });
    chunk = [];
  };

  for (const winnerId of winnerIds) {
    const next = [...chunk, winnerId];
    const tooLong =
      winnersMessage(
        next.map((id) => `<@${id}>`),
        shownPrize,
      ).length > MAX_MESSAGE_LENGTH;

    if (tooLong || next.length > MAX_MENTIONS_PER_MESSAGE) {
      flushChunk();
    }

    chunk.push(winnerId);
  }

  flushChunk();

  return messages;
}

export class GiveawayDrawService {
  constructor(
    private readonly giveawayEntryRepository: GiveawayEntryRepository,
    private readonly giveawayRepository: GiveawayRepository,
    private readonly logger: Logger,
  ) {}

  /**
   * Marks the giveaway as ended and draws its winners in one transaction, so
   * a giveaway is never left ended without its winners drawn. Returns null if
   * it was already ended (or deleted), so winners are only drawn once.
   */
  async endAndDrawWinners(giveawayId: string): Promise<EndedDraw | null> {
    return this.giveawayRepository.transaction(async (tx) => {
      const giveaway = await this.giveawayRepository.claimForEnding(
        giveawayId,
        tx,
      );
      if (!giveaway) {
        return null;
      }

      // Ending ignores previously picked entries, there are none yet
      const draw = await this.draw(giveaway, false, giveaway.numWinners, tx);

      return { giveaway, draw };
    });
  }

  /**
   * Draws more winners for an ended giveaway.
   */
  async drawWinners(
    giveaway: Giveaway,
    allowRepeatWinners: boolean,
    winnerCount?: number,
  ): Promise<DrawResult> {
    return this.draw(
      giveaway,
      allowRepeatWinners,
      winnerCount ?? giveaway.numWinners,
    );
  }

  private async draw(
    giveaway: Giveaway,
    allowRepeatWinners: boolean,
    wantWinnerCount: number,
    tx?: NodePgDatabase<typeof schema>,
  ): Promise<DrawResult> {
    const { winnerIds, totalEntries } =
      await this.giveawayEntryRepository.pickRandomWinners(
        giveaway.id,
        wantWinnerCount,
        allowRepeatWinners,
        tx,
      );

    const hasInsufficientWinners = winnerIds.length < wantWinnerCount;
    let reason: string | undefined;

    if (winnerIds.length === 0) {
      reason = "No eligible entries found";
    } else if (hasInsufficientWinners) {
      if (totalEntries < wantWinnerCount) {
        reason = `Only ${totalEntries} entries available, but ${wantWinnerCount} winners requested`;
      } else {
        reason = `Some users were excluded (previously picked). Enable repeat winners to include them.`;
      }
    }

    this.logger.info(
      {
        giveawayId: giveaway.id,
        winnerCount: winnerIds.length,
        requestedCount: wantWinnerCount,
        totalEntries,
        allowRepeatWinners,
      },
      "Giveaway winners drawn",
    );

    return {
      winnerIds,
      // No winners at all always needs explaining, even if none were wanted
      hasInsufficientWinners: hasInsufficientWinners || winnerIds.length === 0,
      reason,
    };
  }

  async sendWinnersMessage(
    channel: GuildTextBasedChannel,
    giveaway: Giveaway,
    winnerIds: string[],
  ): Promise<void> {
    const announcements = buildWinnerAnnouncements(winnerIds, giveaway.prize);

    for (const announcement of announcements) {
      await channel.send({
        content: announcement.content,
        // Only ping the winners, the prize text is written by the host
        allowedMentions: { users: announcement.winnerIds, repliedUser: false },
        reply: {
          messageReference: giveaway.id,
          // Still announce if the giveaway message was deleted
          failIfNotExists: false,
        },
      });
    }

    this.logger.info(
      {
        giveawayId: giveaway.id,
        winnerCount: winnerIds.length,
        messageCount: announcements.length,
      },
      "Sent winners announcement message",
    );
  }
}
