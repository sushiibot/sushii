import type { InteractionReplyOptions } from "discord.js";
import {
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} from "discord.js";
import Color from "@/utils/colors";

export function createVerificationGuideMessage(
  installUrl: string,
): InteractionReplyOptions & {
  flags: number;
} {
  const container = new ContainerBuilder().setAccentColor(Color.Info);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        "## Verify a reported message",
        "Ask for one code per message. sushii gets the message text, author, and timestamp directly from Discord.",
        "",
        "If you need to see the rest of the conversation, ask for screenshots or a screen recording too.",
      ].join("\n"),
    ),
  );

  container.addSeparatorComponents(new SeparatorBuilder());

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        "### What to send the reporter",
        "```",
        "Could you send me a verification code for the message you reported?",
        "",
        `1. If the message is in a DM or group DM, add sushii to your account first. ${installUrl}`,
        "2. Right-click the message or press and hold it on mobile.",
        "3. Choose Apps → Submit to Mods.",
        "4. Send me the 8-character code in private.",
        "```",
      ].join("\n"),
    ),
  );

  container.addSeparatorComponents(new SeparatorBuilder());

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        "### Look up the code",
        "Run `/verify-message code:<code>` in a **private mod channel**. Everyone in the channel can see the message.",
        "",
        "Codes expire after 24 hours. Any moderator with the code can look it up, even in another server.",
      ].join("\n"),
    ),
  );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}
