import type { Client } from "discord.js";
import { ShardClientUtil } from "discord.js";

import type { DeploymentService } from "@/features/deployment/application/DeploymentService";
import type {
  EndGiveawayResult,
  GiveawayEndService,
} from "@/features/giveaways/application/GiveawayEndService";
import type { GiveawayService } from "@/features/giveaways/application/GiveawayService";
import type { Giveaway } from "@/features/giveaways/domain/entities/Giveaway";
import type {
  SushiiNotification,
  SushiiNotificationService,
} from "@/shared/infrastructure/SushiiNotificationService";
import { newModuleLogger } from "@/shared/infrastructure/logger";
import { AbstractBackgroundTask } from "@/shared/infrastructure/tasks/AbstractBackgroundTask";

import {
  endedWithoutDrawNotification,
  winnersNotAnnouncedNotification,
} from "../../presentation/views/GiveawayNotificationView";
import type { GiveawayMetrics } from "../metrics/GiveawayMetrics";

/**
 * Ends expired giveaways: draws winners, announces them and disables the
 * giveaway message.
 *
 * Runs on every cluster, and each cluster only ends giveaways for guilds on its
 * own shards, so the Discord calls go through the cluster that has the guild
 * cached. GiveawayEndService marks a giveaway ended and draws its winners in
 * one transaction, so a giveaway is never drawn twice, even when racing
 * `/giveaway end` or another deployment.
 *
 * No host is waiting for a reply here, so a giveaway that ended without its
 * winners being posted is reported to the guild's sushii notifications channel.
 */
export class GiveawayTask extends AbstractBackgroundTask {
  readonly name = "Check for expired giveaways";
  readonly cronTime = "*/30 * * * * *"; // Every 30 seconds

  constructor(
    client: Client,
    deploymentService: DeploymentService,
    private readonly giveawayService: GiveawayService,
    private readonly giveawayEndService: GiveawayEndService,
    private readonly giveawayMetrics: GiveawayMetrics,
    private readonly notifications: SushiiNotificationService,
  ) {
    super(client, deploymentService, newModuleLogger("GiveawayTask"));
  }

  shouldRunOnCluster(): boolean {
    return true;
  }

  protected async execute(): Promise<void> {
    const expiredGiveaways = await this.giveawayService.getExpiredGiveaways();

    const ownedGiveaways = expiredGiveaways.filter((giveaway) =>
      this.isGuildOnThisCluster(giveaway.guildId),
    );

    let endedCount = 0;

    if (ownedGiveaways.length > 0) {
      this.logger.info(
        { expiredGiveaways: ownedGiveaways.length },
        "Ending expired giveaways",
      );

      for (const giveaway of ownedGiveaways) {
        try {
          const result = await this.giveawayEndService.endGiveaway(giveaway, {
            endIfChannelUnavailable: true,
          });
          if (
            result.status === "ended" ||
            result.status === "endedWithoutDraw"
          ) {
            endedCount++;
          }

          await this.notifyIfUnannounced(giveaway, result);
        } catch (err) {
          this.logger.error(
            { err, giveawayId: giveaway.id, guildId: giveaway.guildId },
            "Failed to end giveaway, retrying next run",
          );
        }
      }
    }

    this.giveawayMetrics.endedGiveawaysCounter.add(endedCount);

    // Active count is global, record it from one cluster only
    if (this.client.cluster.shardList.includes(0)) {
      const totalActive = await this.giveawayService.countActiveGiveaways();
      this.giveawayMetrics.activeGiveawaysGauge.record(totalActive);
    }
  }

  private async notifyIfUnannounced(
    giveaway: Giveaway,
    result: EndGiveawayResult,
  ): Promise<void> {
    let notification: SushiiNotification | undefined;
    if (result.status === "ended" && !result.announced) {
      notification = winnersNotAnnouncedNotification(
        result.giveaway,
        result.winnerIds,
      );
    } else if (result.status === "endedWithoutDraw") {
      notification = endedWithoutDrawNotification(giveaway);
    }

    if (!notification) {
      return;
    }

    // Best effort, the giveaway is already ended
    try {
      const sent = await this.notifications.notify(
        giveaway.guildId,
        notification,
      );
      if (!sent) {
        this.logger.warn(
          { giveawayId: giveaway.id, guildId: giveaway.guildId },
          "Giveaway ended unannounced and the guild has no usable notifications channel",
        );
      }
    } catch (err) {
      this.logger.warn(
        { err, giveawayId: giveaway.id, guildId: giveaway.guildId },
        "Failed to notify guild about unannounced giveaway",
      );
    }
  }

  private isGuildOnThisCluster(guildId: string): boolean {
    const shardCount = this.client.options.shardCount ?? 1;
    const shardId = ShardClientUtil.shardIdForGuildId(guildId, shardCount);

    return this.client.cluster.shardList.includes(shardId);
  }
}
