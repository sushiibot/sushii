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
import { type PanelEmojis, divider, text } from "./panelParts";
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

const TAB_ICONS = {
  logging: "logs",
  moderation: "ban",
  automod: "shield",
  welcome: "member_join",
} as const;

export function tabRow(
  tab: SettingsTab,
  emojis: PanelEmojis,
  expired = false,
  detail = false,
) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  for (const key of SETTINGS_TABS) {
    const active = key === tab;
    const button = new ButtonBuilder()
      .setCustomId(settingsIds.tab(key))
      .setLabel(TAB_LABELS[key])
      .setStyle(
        active && !expired ? ButtonStyle.Primary : ButtonStyle.Secondary,
      )
      .setDisabled(expired || (active && !detail));
    const icon = key === "overview" ? null : emojis[TAB_ICONS[key]];
    if (icon) {
      button.setEmoji(icon);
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
  container.addActionRowComponents(
    tabRow(input.tab, input.emojis, input.expired, !!detail),
  );
  container.addSeparatorComponents(divider());

  addPage(container, input);

  const payload = {
    components: [container],
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] as [] },
  };
  if (
    input.tab === "automod" &&
    !input.expired &&
    (!detail || input.automodFeature === "screening" || !footerAccessory)
  ) {
    return payload;
  }
  container.addSeparatorComponents(divider());
  const footer = text(input.expired ? EXPIRED_FOOTER_TEXT : FOOTER_TEXT);
  if (footerAccessory && input.automodFeature !== "screening") {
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
