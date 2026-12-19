import type { ButtonBuilder as ButtonBuilderType } from "discord.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";

import Color from "@/utils/colors";

import type { SettingsTab } from "../../session/settingsIds";
import { SETTINGS_TABS, settingsIds } from "../../session/settingsIds";
import { addAutomodPanel, availableFeatures } from "./AutomodPanel";
import { addLoggingPanel } from "./LoggingPanel";
import { addModerationPanel } from "./ModerationPanel";
import { addOverviewPanel } from "./OverviewPanel";
import { addWelcomePanel } from "./WelcomePanel";
import type { PanelEmojis } from "./panelParts";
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

const TAB_EMOJIS: Record<SettingsTab, keyof PanelEmojis | null> = {
  overview: null,
  logging: "logs",
  moderation: "ban",
  automod: "shield",
  welcome: "member_join",
};

const FOOTER_TEXT =
  "-# Changes save automatically · expires after 5 minutes idle";
const EXPIRED_FOOTER_TEXT =
  "-# Expired after 5 minutes idle. Run `/settings` again to make changes.";

function tabRow(input: PanelInput) {
  const select = new StringSelectMenuBuilder()
    .setCustomId(settingsIds.navigation)
    .setPlaceholder("Choose settings")
    .setDisabled(input.expired);
  for (const tab of SETTINGS_TABS) {
    const option = new StringSelectMenuOptionBuilder()
      .setLabel(TAB_LABELS[tab])
      .setValue(settingsIds.tab(tab))
      .setDefault(tab === input.tab);
    const category = TAB_EMOJIS[tab];
    const warning = category && input.status.tabAttention[tab];
    const emojiName = warning ? "warning" : category;
    const emoji = emojiName ? emojiOrEmpty(input.emojis, emojiName) : "";
    if (emoji) {
      option.setEmoji(emoji);
    }
    if (warning) {
      option.setDescription("Needs attention");
    }
    select.addOptions(option);
  }
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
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
  if (!detail) {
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
    if (detail) {
      const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(settingsIds.automod)
          .setLabel("Back to AutoMod")
          .setStyle(ButtonStyle.Secondary),
      );
      if (footerAccessory) {
        nav.addComponents(footerAccessory);
      }
      container.addActionRowComponents(nav);
    }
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
