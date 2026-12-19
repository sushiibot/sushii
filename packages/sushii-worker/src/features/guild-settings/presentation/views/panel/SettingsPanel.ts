import type { ButtonBuilder as ButtonBuilderType } from "discord.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
} from "discord.js";

import Color from "@/utils/colors";

import type { SettingsTab } from "../../session/settingsIds";
import { SETTINGS_TABS, settingsIds } from "../../session/settingsIds";
import { addAutomodPanel, availableFeatures } from "./AutomodPanel";
import { addLoggingPanel } from "./LoggingPanel";
import { addModerationPanel } from "./ModerationPanel";
import { addOverviewPanel } from "./OverviewPanel";
import { addWelcomePanel } from "./WelcomePanel";
import { divider, emojiOrEmpty, text } from "./panelParts";
import type { PanelInput } from "./panelTypes";

export { PANEL_EMOJI_NAMES } from "./panelParts";
export type { PanelEmojis } from "./panelParts";
export type { PanelInput } from "./panelTypes";
export type { MessagePreviewContext } from "./messagePreview";

const TAB_LABELS: Record<SettingsTab, string> = {
  overview: "Overview",
  logging: "Logging",
  moderation: "Moderation",
  automod: "AutoMod",
  welcome: "Welcome",
};

const FOOTER_TEXT = "-# Panel closes after 5 minutes idle";
const EXPIRED_FOOTER_TEXT =
  "-# Expired after 5 minutes idle. Run `/settings` again to make changes.";

function tabRow(input: PanelInput) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  for (const tab of SETTINGS_TABS) {
    const active = input.tab === tab;
    const button = new ButtonBuilder()
      .setCustomId(settingsIds.tab(tab))
      .setLabel(TAB_LABELS[tab])
      .setStyle(
        active && !input.expired ? ButtonStyle.Primary : ButtonStyle.Secondary,
      )
      .setDisabled(active || input.expired);
    if (tab !== "overview" && input.status.tabAttention[tab]) {
      button.setEmoji(emojiOrEmpty(input.emojis, "warning") || "⚠️");
    }
    row.addComponents(button);
  }
  return row;
}

function addPage(container: ContainerBuilder, input: PanelInput): void {
  switch (input.tab) {
    case "overview":
      addOverviewPanel(container, input);
      break;
    case "logging":
      addLoggingPanel(container, input);
      break;
    case "moderation":
      addModerationPanel(container, input);
      break;
    case "automod":
      addAutomodPanel(container, input);
      break;
    case "welcome":
      addWelcomePanel(container, input);
      break;
  }
}

export function buildSettingsPanel(
  input: PanelInput,
  footerAccessory?: ButtonBuilderType,
): {
  components: ContainerBuilder[];
  flags: MessageFlags.IsComponentsV2;
  allowedMentions: { parse: [] };
} {
  const container = new ContainerBuilder().setAccentColor(
    input.status.tabAttention[input.tab] ? Color.Warning : Color.Info,
  );

  const detail =
    input.tab === "automod" &&
    input.automodFeature &&
    availableFeatures(input).includes(input.automodFeature);
  if (detail) {
    const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(settingsIds.automod)
        .setLabel("← AutoMod")
        .setDisabled(input.expired)
        .setStyle(ButtonStyle.Secondary),
    );
    if (footerAccessory && !input.expired) {
      nav.addComponents(footerAccessory);
    }
    container.addActionRowComponents(nav);
  } else {
    container.addActionRowComponents(tabRow(input));
    container.addSeparatorComponents(divider());
  }

  addPage(container, input);

  const payload = {
    components: [container],
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] as [] },
  };
  if (input.tab === "automod" && !input.expired) {
    return payload;
  }
  container.addSeparatorComponents(divider());
  const footer = text(input.expired ? EXPIRED_FOOTER_TEXT : FOOTER_TEXT);
  if (footerAccessory) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(footer)
        .setButtonAccessory(footerAccessory),
    );
  } else {
    container.addTextDisplayComponents(footer);
  }

  return payload;
}
