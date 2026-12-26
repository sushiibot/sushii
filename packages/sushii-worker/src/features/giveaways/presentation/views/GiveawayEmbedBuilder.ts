import { EmbedBuilder } from "discord.js";

import dayjs from "@/shared/domain/dayjs";
import Color from "@/utils/colors";
import toTimestamp from "@/utils/toTimestamp";

import type { Giveaway } from "../../domain/entities/Giveaway";

const MAX_TITLE_LENGTH = 256;
/** Leaves room in the 4096 character description for the other lines */
const MAX_WINNERS_LENGTH = 3000;

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/**
 * Winner mentions, cut off with "and N more" when they don't fit in an embed.
 */
export function formatWinnerMentions(
  winnerIds: string[],
  maxLength: number = MAX_WINNERS_LENGTH,
): string {
  const shown: string[] = [];
  let length = 0;

  for (const id of winnerIds) {
    const mention = `<@${id}>`;
    if (length + mention.length + 2 > maxLength) {
      break;
    }

    shown.push(mention);
    length += mention.length + 2;
  }

  const hidden = winnerIds.length - shown.length;

  return hidden > 0
    ? `${shown.join(", ")} and ${hidden} more`
    : shown.join(", ");
}

export function buildGiveawayEmbed(
  giveaway: Giveaway,
  winnerIds: string[],
): EmbedBuilder {
  const endTime = dayjs.utc(giveaway.endAt);

  let desc = "";
  if (giveaway.isEnded) {
    desc += "Ended ";
  } else {
    desc += "Ends ";
  }

  desc += `${toTimestamp(endTime, "R")} ~ ${toTimestamp(endTime, "f")}`;
  desc += "\n\n";

  desc += `**Host:** <@!${giveaway.hostUserId}>`;
  desc += "\n";
  desc += `**Prize:** ${giveaway.prize}`;
  desc += "\n";

  if (winnerIds.length > 0) {
    const winnersStr = formatWinnerMentions(winnerIds);

    desc += `**Winner${winnerIds.length > 1 ? "s" : ""}:** ${winnersStr}`;
  } else {
    desc += `**Winners:** ${giveaway.numWinners}`;
  }

  desc += "\n\n";

  let reqDesc = "";

  if (giveaway.requiredMinLevel) {
    reqDesc += `**Minimum Level:** ${giveaway.requiredMinLevel}\n`;
  }

  if (giveaway.requiredMaxLevel) {
    reqDesc += `**Maximum Level:** ${giveaway.requiredMaxLevel}\n`;
  }

  if (giveaway.requiredRoleId) {
    reqDesc += `**Role:** You need the <@&${giveaway.requiredRoleId}> role\n`;
  }

  if (giveaway.requiredBoosting === true) {
    reqDesc += "**Server Boosting:** You must be a server booster\n";
  } else if (giveaway.requiredBoosting === false) {
    reqDesc += "**Server Boosting:** You must not be a server booster\n";
  }

  if (giveaway.requiredNitroState === "nitro") {
    reqDesc += "**Nitro:** You must have Discord Nitro\n";
  } else if (giveaway.requiredNitroState === "none") {
    reqDesc += "**Nitro:** You must __not__ have Discord Nitro\n";
  }

  if (reqDesc.length === 0) {
    reqDesc = "There are no requirements to enter this giveaway!";
  }

  return new EmbedBuilder()
    .setTitle(truncate(`Giveaway - ${giveaway.prize}`, MAX_TITLE_LENGTH))
    .setDescription(desc)
    .addFields({
      name: "Requirements",
      value: reqDesc,
    })
    .setColor(Color.Info)
    .setTimestamp(giveaway.startAt);
}
