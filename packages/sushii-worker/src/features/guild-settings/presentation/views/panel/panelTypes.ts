import type { SettingsStatus } from "@/features/guild-settings/application/SettingsStatus";
import type { IpGrabberSettingsState } from "@/features/ip-grabber-links/application/IpGrabberSettingsPort";
import type { ScreeningSettingsState } from "@/features/member-screening/application/ScreeningSettingsPort";
import type { GuildConfig } from "@/shared/domain/entities/GuildConfig";

import type { AutomodFeature, SettingsTab } from "../../session/settingsIds";
import type { MessagePreviewContext } from "./messagePreview";
import type { PanelEmojis } from "./panelParts";

export interface PanelInput {
  tab: SettingsTab;
  automodFeature?: AutomodFeature;
  config: GuildConfig;
  status: SettingsStatus;
  screening: ScreeningSettingsState | null;
  ipGrabbers: IpGrabberSettingsState | null;
  sushiiUpdatesAvailable: boolean;
  ignoredChannelIds: string[];
  emojis: PanelEmojis;
  expired: boolean;
  /** Fills the join/leave placeholders. */
  preview: MessagePreviewContext;
}
