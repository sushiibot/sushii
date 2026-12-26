import { messageLink } from "discord.js";

import type { SushiiNotification } from "@/shared/infrastructure/SushiiNotificationService";

import type { Giveaway } from "../../domain/entities/Giveaway";
import { formatWinnerMentions } from "./GiveawayEmbedBuilder";

const MAX_PRIZE_LENGTH = 100;

function giveawayLabel(giveaway: Giveaway): string {
  const prize =
    giveaway.prize.length > MAX_PRIZE_LENGTH
      ? `${giveaway.prize.slice(0, MAX_PRIZE_LENGTH - 1)}…`
      : giveaway.prize;
  const url = messageLink(giveaway.channelId, giveaway.id, giveaway.guildId);

  return `[**${prize}**](${url}) in <#${giveaway.channelId}>, hosted by <@${giveaway.hostUserId}>`;
}

/**
 * Winners were drawn when the giveaway ended by itself, but couldn't be
 * posted in the giveaway channel.
 */
export function winnersNotAnnouncedNotification(
  giveaway: Giveaway,
  winnerIds: string[],
): SushiiNotification {
  return {
    title: "Giveaway winners couldn't be announced",
    body: `The giveaway ${giveawayLabel(giveaway)} ended, but I couldn't post the winners in its channel.\n\n**Winners:** ${formatWinnerMentions(winnerIds)}`,
    hint: "Check that I can view and send messages in the giveaway channel. The winners above are final, /giveaway reroll picks new ones.",
    severity: "warning",
  };
}

/**
 * The giveaway channel was gone or hidden when the giveaway ended, so no
 * winners were drawn.
 */
export function endedWithoutDrawNotification(
  giveaway: Giveaway,
): SushiiNotification {
  return {
    title: "Giveaway ended without winners",
    body: `The giveaway ${giveawayLabel(giveaway)} ended, but I couldn't access its channel, so no winners were picked.`,
    hint: "After restoring my access to the channel, /giveaway reroll picks winners from the existing entries.",
    severity: "warning",
  };
}
