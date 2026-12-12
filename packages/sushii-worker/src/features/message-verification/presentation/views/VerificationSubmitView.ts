import type { InteractionReplyOptions } from "discord.js";
import {
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
} from "discord.js";
import Color from "@/utils/colors";

export function createVerificationSubmitMessage(
  code: string,
  isRefresh: boolean,
  expiresAt: Date,
): InteractionReplyOptions & { flags: number } {
  const container = new ContainerBuilder().setAccentColor(Color.Info);
  const expiresTs = Math.floor(expiresAt.getTime() / 1000);

  const text = [
    isRefresh ? "## Saved copy updated" : "## Message saved",
    `**\`${code}\`** · Expires <t:${expiresTs}:R>`,
    "",
    "sushii does not notify moderators. Send the code privately to the moderator who requested it.",
    "",
    "-# Any moderator with the code can see your user ID, the message text, the author, the channel, and the timestamp.",
    "-# They can also see attached images and the names of other files.",
  ].join("\n");

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(text),
  );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  };
}

export function createVerificationSubmitErrorMessage(): InteractionReplyOptions & {
  flags: number;
} {
  const container = new ContainerBuilder().setAccentColor(Color.Error);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      "## Could not save the message\nTry **Apps → Submit to Mods** again in a few minutes.",
    ),
  );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  };
}
