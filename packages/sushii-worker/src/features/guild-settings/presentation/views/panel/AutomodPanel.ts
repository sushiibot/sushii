import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ContainerBuilder,
  SectionBuilder,
} from "discord.js";

import type { RowState } from "@/features/guild-settings/application/SettingsStatus";

import { type AutomodFeature, settingsIds } from "../../session/settingsIds";
import {
  attentionDetail,
  channelMention,
  divider,
  editButton,
  rowSection,
  smallText,
  statusIcon,
  text,
  toggleButton,
} from "./panelParts";
import type { PanelInput } from "./panelTypes";

const features = {
  screening: ["Member screening", "Check new members’ posts and avatars."],
  scam: ["Scam images", "Detect known scam images."],
  spam: ["Cross-channel spam", "Catch repeats in 3+ channels."],
  "ip-grabbers": ["IP grabber links", "Detect IP tracking links."],
} satisfies Record<AutomodFeature, [string, string]>;

export function availableFeatures(input: PanelInput): AutomodFeature[] {
  const keys: AutomodFeature[] = [];
  if (input.screening && input.status.automod.screening) {
    keys.push("screening");
  }
  keys.push("scam", "spam");
  if (input.ipGrabbers && input.status.automod.ipGrabbers) {
    keys.push("ip-grabbers");
  }
  return keys;
}

function directory(container: ContainerBuilder, input: PanelInput) {
  const states = input.status.automod;
  for (const key of availableFeatures(input)) {
    const state = key === "ip-grabbers" ? states.ipGrabbers : states[key];
    const [label, description] = features[key];
    const status =
      state?.kind === "attention"
        ? "Needs attention"
        : state?.kind === "on"
          ? "On"
          : "Off";
    container.addSectionComponents(
      rowSection({
        name: label,
        icon: statusIcon(input.emojis, state?.kind ?? "off"),
        value: status,
        details: [description],
        accessory: new ButtonBuilder()
          .setCustomId(settingsIds.feature(key))
          .setLabel(state?.kind === "attention" ? "Fix" : "Open")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(input.expired),
      }),
    );
  }
  if (
    states.alerts.kind === "attention" &&
    (states.scam.kind === "on" || states.spam.kind === "on")
  ) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        editButton("alerts", input.expired).setLabel("Fix alerts channel"),
      ),
    );
  }
}

export function addAutomodPanel(
  container: ContainerBuilder,
  input: PanelInput,
): void {
  const { screening, ipGrabbers, expired, emojis } = input;
  const mod = input.config.moderationSettings;
  const states = input.status.automod;
  const warning = (state: RowState, channelId: string | null) =>
    state.kind === "attention"
      ? smallText(attentionDetail(state.problem, channelId))
      : null;

  const key = input.automodFeature;
  if (!key || !availableFeatures(input).includes(key)) {
    directory(container, input);
    return;
  }
  container.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(
        text(`-# Settings › AutoMod\n### ${features[key][0]}`),
      )
      .setButtonAccessory(
        new ButtonBuilder()
          .setCustomId(settingsIds.automod)
          .setLabel("← AutoMod")
          .setDisabled(expired)
          .setStyle(ButtonStyle.Secondary),
      ),
  );
  if (key === "screening" && screening && states.screening) {
    const state = states.screening;
    const broken = state.kind === "attention";
    const active = screening.enabled && !!screening.logChannelId;
    container.addSectionComponents(
      rowSection({
        icon: statusIcon(emojis, state.kind),
        name: broken ? "Needs attention" : active ? "On" : "Off",
        details: [
          broken && state.problem.kind === "missing_channel"
            ? null
            : active && screening.logChannelId
              ? `Reviews in ${channelMention(screening.logChannelId)} · Avatars ${screening.checkAvatars ? "on" : "off"}`
              : "Choose a review channel to enable rules.",
          warning(state, null),
        ],
        accessory: editButton("screening", expired)
          .setLabel(broken ? "Fix channel" : active ? "Edit setup" : "Set up")
          .setStyle(
            active && !broken ? ButtonStyle.Secondary : ButtonStyle.Primary,
          ),
      }),
    );
    return;
  }

  if (key === "ip-grabbers" && ipGrabbers && states.ipGrabbers) {
    const state = states.ipGrabbers;
    const count = ipGrabbers.keywordCount;

    container.addSectionComponents(
      rowSection({
        icon: statusIcon(emojis, state.kind),
        name:
          state.kind === "on"
            ? `${count} ${count === 1 ? "domain" : "domains"}`
            : state.kind === "off"
              ? "Off"
              : "Needs attention",
        details: [
          warning(state, null) ?? smallText("Managed in Discord AutoMod"),
        ],
        accessory: editButton("ip-grabbers", expired),
      }),
    );
    return;
  }

  if (key !== "scam" && key !== "spam") {
    return;
  }
  const state = states[key];
  const on = state.kind === "on";
  container.addSectionComponents(
    rowSection({
      icon: statusIcon(emojis, state.kind),
      name: on ? "On" : "Off",
      accessory: toggleButton(key, on, expired),
    }),
  );
  container.addTextDisplayComponents(
    text(
      key === "scam"
        ? "Delete known scam images and time out the sender for 10 minutes."
        : "When someone posts the same message in 3 or more channels within a minute, delete the copies and time them out for 10 minutes.",
    ),
  );
  container.addSeparatorComponents(divider());
  const roles = mod.automodExemptRoleIds;
  const alerts = mod.automodAlertsChannelId;
  const deleted =
    states.alerts.kind === "attention" &&
    states.alerts.problem.kind === "missing_channel";
  const log = input.status.logging.modlog;
  const logWarning =
    log.kind === "attention"
      ? "Fix the mod log to record actions."
      : log.kind === "off" &&
          (states.scam.kind === "on" || states.spam.kind === "on")
        ? "Mod log off · Actions aren’t recorded."
        : null;
  container.addTextDisplayComponents(
    text(
      [
        "**Shared by scam images and spam**",
        `**Exempt roles** · ${roles.length || "None"}`,
        `**Alerts** · ${deleted ? "Channel deleted" : alerts ? channelMention(alerts) : "Off"}`,
        deleted
          ? smallText("Pick a new alerts channel.")
          : warning(states.alerts, alerts),
        logWarning ? smallText(logWarning) : null,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      editButton("exempt", expired).setLabel("Exempt roles"),
      editButton("alerts", expired).setLabel("Alerts channel"),
    ),
  );
}
