import type { Logger } from "pino";

import type {
  CreateEntryResult,
  DeleteEntryResult,
  GiveawayEntryRepository,
} from "../domain/repositories/GiveawayEntryRepository";

export class GiveawayEntryService {
  constructor(
    private readonly giveawayEntryRepository: GiveawayEntryRepository,
    private readonly logger: Logger,
  ) {}

  /**
   * Saves the entry right away. Returns "not_active" if the giveaway has
   * ended or was deleted.
   */
  async addEntry(
    giveawayId: string,
    userId: string,
  ): Promise<CreateEntryResult> {
    const result = await this.giveawayEntryRepository.createIfActive(
      giveawayId,
      userId,
    );

    this.logger.debug({ giveawayId, userId, result }, "Giveaway entry added");

    return result;
  }

  /**
   * Returns "not_active" if the giveaway has ended, entries can't be removed
   * after winners are drawn.
   */
  async removeEntry(
    giveawayId: string,
    userId: string,
  ): Promise<DeleteEntryResult> {
    const result = await this.giveawayEntryRepository.deleteIfActive(
      giveawayId,
      userId,
    );

    this.logger.debug({ giveawayId, userId, result }, "Giveaway entry removed");

    return result;
  }

  async hasUserEntered(giveawayId: string, userId: string): Promise<boolean> {
    const entry = await this.giveawayEntryRepository.findByGiveawayAndUser(
      giveawayId,
      userId,
    );

    return entry !== null;
  }

  async getEntryCount(giveawayId: string): Promise<number> {
    return this.giveawayEntryRepository.countByGiveaway(giveawayId);
  }
}
