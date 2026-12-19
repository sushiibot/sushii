import opentelemetry from "@opentelemetry/api";
import { sleep } from "bun";
import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Guild,
  MessageComponentInteraction,
  ModalMessageModalSubmitInteraction,
} from "discord.js";
import {
  ApplicationIntegrationType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextDisplayBuilder,
} from "discord.js";
import type { Logger } from "pino";

import type { BotEmojiRepository } from "@/features/bot-emojis/domain";
import { buildFeedbackPanelButton } from "@/features/feedback/presentation/views/FeedbackButton";
import type {
  IpGrabberSettingsPort,
  IpGrabberSettingsState,
} from "@/features/ip-grabber-links/application/IpGrabberSettingsPort";
import type {
  ScreeningSettingsPort,
  ScreeningSettingsState,
} from "@/features/member-screening/application/ScreeningSettingsPort";
import {
  RULES_PREFIX,
  type RulesSession,
  type ScreeningRulesController,
} from "@/features/member-screening/presentation/handlers/ScreeningRulesController";
import { buildInternalErrorContainer } from "@/interactions/responses/error";
import type { GuildConfig } from "@/shared/domain/entities/GuildConfig";
import { SlashCommandHandler } from "@/shared/presentation/handlers";

import type { GuildSettingsService } from "../../application/GuildSettingsService";
import type { MessageLogBlockService } from "../../application/MessageLogBlockService";
import type {
  GuildSettingsPatch,
  SettingsPatch,
} from "../../application/SettingsPatch";
import { computeSettingsStatus } from "../../application/SettingsStatus";
import { resolveModalPrefills } from "../modals/modalFields";
import type { ModalContext } from "../modals/settingsModals";
import {
  buildSettingsModal,
  parseSettingsModal,
} from "../modals/settingsModals";
import { openSettingsModal } from "../session/openSettingsModal";
import type {
  AutomodFeature,
  SettingsEditTarget,
  SettingsTab,
  SettingsToggleTarget,
} from "../session/settingsIds";
import {
  AUTOMOD_FEATURES,
  isSettingsId,
  parseSettingsId,
  settingsIds,
} from "../session/settingsIds";
import { checkChannelHealth } from "../utils/ChannelHealth";
import {
  PANEL_EMOJI_NAMES,
  buildSettingsPanel,
  tabRow,
} from "../views/panel/SettingsPanel";
import { statusIcon } from "../views/panel/panelParts";

const PANEL_IDLE_MS = 5 * 60 * 1000;
const EMOJI_NAMES = [...PANEL_EMOJI_NAMES, "message"] as const;
const REJECTION_DELETE_MS = 2500;
// Other end reasons (message, channel or guild deleted) leave nothing to redraw.
const EXPIRY_END_REASONS = new Set(["idle", "time"]);

const REJECTION_CONTENT =
  "Only the person who ran the command can use these buttons. Run `/settings` yourself to change settings.";

type FlagSetting = Extract<GuildSettingsPatch, { kind: "flag" }>["setting"];

const TOGGLE_FLAGS: Record<
  SettingsToggleTarget,
  { setting: FlagSetting; current: (config: GuildConfig) => boolean }
> = {
  lookup: {
    setting: "lookupOptIn",
    current: (config) => config.moderationSettings.lookupDetailsOptIn,
  },
  scam: {
    setting: "automodScamImage",
    current: (config) => config.moderationSettings.automodScamImageEnabled,
  },
  spam: {
    setting: "automodSpam",
    current: (config) => config.moderationSettings.automodSpamEnabled,
  },
};

type CommandInteraction = ChatInputCommandInteraction<"cached">;

interface PanelSession {
  interaction: CommandInteraction;
  tab: SettingsTab;
  automodFeature?: AutomodFeature;
  rules?: RulesSession;
  openingRules?: boolean;
  savingForm?: boolean;
  collector: { readonly ended: boolean; resetTimer(): void };
  /** What the user last saw; Edit builds and parses modals from it so it can showModal without I/O. */
  ctx: ModalContext;
  togglesInFlight: Set<SettingsToggleTarget>;
}

type PanelPayload = ReturnType<typeof buildSettingsPanel>;

function configuredChannelIds(
  config: GuildConfig,
  screening: ScreeningSettingsState | null,
): string[] {
  const logs = config.loggingSettings;
  return [
    logs.modLogChannel,
    logs.memberLogChannel,
    logs.messageLogChannel,
    logs.reactionLogChannel,
    logs.sushiiNotificationsChannel,
    config.messageSettings.messageChannel,
    config.moderationSettings.automodAlertsChannelId,
    screening?.logChannelId,
  ].filter((id): id is string => !!id);
}

export default class SettingsCommand extends SlashCommandHandler {
  constructor(
    private readonly guildSettingsService: GuildSettingsService,
    private readonly messageLogBlockService: MessageLogBlockService,
    private readonly logger: Logger,
    private readonly emojiRepository: BotEmojiRepository,
    private readonly screeningSettings: ScreeningSettingsPort | null,
    private readonly ipGrabberSettings: IpGrabberSettingsPort | null,
    private readonly sushiiUpdatesAvailable: boolean,
    private readonly screeningRules: Pick<ScreeningRulesController, "open">,
    private readonly rejectionDeleteMs: number = REJECTION_DELETE_MS,
  ) {
    super();
  }

  command = new SlashCommandBuilder()
    .setName("settings")
    .setDescription("Configure sushii server settings.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .setContexts(InteractionContextType.Guild)
    .toJSON();

  async handler(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.inCachedGuild()) {
      throw new Error("Guild not cached.");
    }

    return this.showSettingsPanel(interaction);
  }

  private async getScreening(
    guildId: string,
  ): Promise<ScreeningSettingsState | null> {
    if (!this.screeningSettings) {
      return null;
    }

    try {
      return await this.screeningSettings.getForSettings(guildId);
    } catch (err) {
      // An optional section; a flag or DB outage shouldn't break the whole panel.
      this.logger.warn(
        { err, guildId },
        "Failed to load screening settings, hiding the section",
      );
      return null;
    }
  }

  private async getIpGrabbers(
    guild: Guild,
  ): Promise<IpGrabberSettingsState | null> {
    if (!this.ipGrabberSettings) {
      return null;
    }

    try {
      return await this.ipGrabberSettings.getForSettings(guild);
    } catch (err) {
      this.logger.warn(
        { err, guildId: guild.id },
        "Failed to load IP grabber settings, hiding the section",
      );
      return null;
    }
  }

  private async loadContext(guild: Guild): Promise<ModalContext> {
    const [config, blocks, screening, ipGrabbers] = await Promise.all([
      this.guildSettingsService.getGuildSettings(guild.id),
      this.messageLogBlockService.getIgnoredChannels(guild.id),
      this.getScreening(guild.id),
      this.getIpGrabbers(guild),
    ]);
    const channelHealth = checkChannelHealth(
      guild,
      configuredChannelIds(config, screening),
    );

    const ignoredChannelIds = blocks.map((block) => block.channelId);

    return {
      config,
      screening,
      ipGrabbers,
      sushiiUpdatesAvailable: this.sushiiUpdatesAvailable,
      ignoredChannelIds,
      ...resolveModalPrefills(
        guild,
        ignoredChannelIds,
        config.moderationSettings.automodExemptRoleIds,
      ),
      status: computeSettingsStatus({
        config,
        screening,
        ipGrabbers,
        channelHealth,
      }),
    };
  }

  private async renderPanel(
    interaction: CommandInteraction,
    tab: SettingsTab,
    expired: boolean,
    automodFeature?: AutomodFeature,
  ) {
    const [ctx, emojis] = await Promise.all([
      this.loadContext(interaction.guild),
      this.emojiRepository.getEmojis(EMOJI_NAMES),
    ]);

    const build = () =>
      buildSettingsPanel(
        {
          tab,
          automodFeature,
          ...ctx,
          emojis,
          expired,
          preview: {
            userId: interaction.user.id,
            username: interaction.user.username,
            guildName: interaction.guild.name,
            memberCount: interaction.guild.memberCount,
          },
        },
        // An unsynced app emoji is "", which ButtonBuilder rejects.
        buildFeedbackPanelButton(
          `settings.${tab}`,
          emojis.message || undefined,
        ),
      );

    return {
      build,
      ctx,
      icons: { on: statusIcon(emojis, "on"), off: statusIcon(emojis, "off") },
      navigation: () => tabRow(tab, emojis, expired, true),
    };
  }

  private async renderSession(
    session: PanelSession,
    expired: boolean,
  ): Promise<PanelPayload> {
    const { build, ctx, navigation, icons } = await this.renderPanel(
      session.interaction,
      session.tab,
      expired,
      session.automodFeature,
    );
    session.ctx = ctx;
    session.rules = undefined;
    if (
      expired ||
      session.automodFeature !== "screening" ||
      !ctx.screening?.enabled ||
      !ctx.screening.logChannelId
    ) {
      return build();
    }

    session.openingRules = true;
    try {
      session.rules = await this.screeningRules.open(
        session.interaction.guildId,
        {
          get ended() {
            return (
              session.collector.ended ||
              session.ctx !== ctx ||
              !!session.savingForm
            );
          },
          resetIdle: () => session.collector.resetTimer(),
          home: () => build().components[0],
          navigation,
          icons,
          back: async (reply, notice) => {
            if (reply.isModalSubmit() && !reply.isFromMessage()) {
              return;
            }
            const payload = await this.renderSession(session, false);
            if (notice) {
              payload.components[0].addTextDisplayComponents(
                new TextDisplayBuilder().setContent(notice),
              );
            }
            await reply.update(payload);
          },
        },
      );
      if (session.rules) {
        return {
          ...session.rules.render(),
          flags: MessageFlags.IsComponentsV2,
        };
      }
      const payload = build();
      payload.components[0].addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "Message rules are unavailable right now.",
        ),
      );
      return payload;
    } finally {
      session.openingRules = false;
    }
  }

  private async sendInternalError(
    i:
      | MessageComponentInteraction<"cached">
      | ModalMessageModalSubmitInteraction<"cached">,
  ): Promise<void> {
    const traceId = opentelemetry.trace.getActiveSpan()?.spanContext().traceId;
    const payload = {
      components: [buildInternalErrorContainer(i.user.id, traceId)],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    } as const;
    try {
      if (i.replied || i.deferred) {
        await i.followUp(payload);
      } else {
        await i.reply(payload);
      }
    } catch (err) {
      this.logger.warn(
        { err, guildId: i.guildId },
        "Failed to send settings error follow-up",
      );
    }
  }

  private async showSettingsPanel(
    interaction: CommandInteraction,
  ): Promise<void> {
    const initial = await this.renderPanel(interaction, "overview", false);
    const response = await interaction.reply({
      ...initial.build(),
      withResponse: true,
    });
    const msg = response.resource?.message;
    if (!msg) {
      throw new Error("Settings reply did not return a message");
    }

    const collector = msg.createMessageComponentCollector({
      idle: PANEL_IDLE_MS,
      // Other IDs on the panel (the feedback button) belong to the global router.
      filter: (i) => isSettingsId(i.customId),
    });
    const session: PanelSession = {
      interaction,
      tab: "overview",
      collector,
      ctx: initial.ctx,
      togglesInFlight: new Set(),
    };

    collector.on("collect", async (i) => {
      try {
        if (i.user.id !== interaction.user.id) {
          const rejection = await i.reply({
            content: REJECTION_CONTENT,
            flags: MessageFlags.Ephemeral,
          });
          await sleep(this.rejectionDeleteMs);
          await rejection.delete();
          return;
        }

        await this.handleClick(session, i);
      } catch (err) {
        this.logger.error(
          { err, customId: i.customId, guildId: interaction.guildId },
          "Failed to handle settings interaction",
        );
        // Replied means the edit modal opened; its submit reports its own failure.
        if (i.inCachedGuild() && !i.replied) {
          await this.sendInternalError(i);
        }
      }
    });

    collector.on("end", async (_collected, reason) => {
      if (!EXPIRY_END_REASONS.has(reason)) {
        return;
      }

      try {
        const payload = await this.renderSession(session, true);
        await this.redrawExpired(interaction, msg.id, payload);
      } catch (err) {
        this.logger.warn(
          { err, guildId: interaction.guildId },
          "Failed to redraw the expired settings panel",
        );
      }
    });
  }

  private async redrawExpired(
    interaction: CommandInteraction,
    messageId: string,
    payload: PanelPayload,
  ): Promise<void> {
    try {
      await interaction.editReply(payload);
      return;
    } catch (err) {
      // The interaction token expires after 15 minutes; the bot token still works.
      this.logger.debug(
        { err, guildId: interaction.guildId },
        "Editing the settings reply failed, editing the message directly",
      );
    }

    if (!interaction.channel) {
      throw new Error("Settings panel channel is not cached");
    }
    await interaction.channel.messages.edit(messageId, payload);
  }

  private async handleClick(
    session: PanelSession,
    i: MessageComponentInteraction,
  ): Promise<void> {
    if (session.openingRules || session.savingForm) {
      await i.reply({
        content: "Settings are updating. Try again in a moment.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (i.customId.startsWith(RULES_PREFIX)) {
      if (session.rules) {
        await session.rules.click(i);
      } else {
        await i.reply({
          content: "This panel changed. Open Member screening again.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }
    const parsed = parseSettingsId(i.customId);
    if (parsed?.kind === "tab" && i.isButton() && i.inCachedGuild()) {
      const switchTab = async (interaction: MessageComponentInteraction) => {
        session.tab = parsed.tab;
        session.automodFeature = undefined;
        await interaction.update(await this.renderSession(session, false));
      };
      if (session.rules && !session.rules.atHome) {
        await session.rules.click(i, switchTab);
      } else {
        await switchTab(i);
      }
      return;
    }
    if (session.rules && !session.rules.atHome) {
      await i.reply({
        content: "Return to Member screening before changing settings.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const feature = AUTOMOD_FEATURES.find(
      (key) => settingsIds.feature(key) === i.customId,
    );
    if (
      session.tab === "automod" &&
      (feature || i.customId === settingsIds.automod) &&
      i.isButton() &&
      i.inCachedGuild()
    ) {
      session.automodFeature = feature;
      await i.update(await this.renderSession(session, false));
      return;
    }
    if (!parsed || parsed.kind === "modal" || !i.inCachedGuild()) {
      throw new Error("Unexpected settings interaction", {
        cause: { customId: i.customId },
      });
    }
    if (!i.isButton() || parsed.kind === "tab") {
      throw new Error("Unexpected settings control", {
        cause: { customId: i.customId },
      });
    }

    switch (parsed.kind) {
      case "toggle":
        await this.handleToggle(session, i, parsed.target);
        return;
      case "edit":
        await this.handleEdit(session, i, parsed.target);
        return;
    }
  }

  private async handleToggle(
    session: PanelSession,
    i: ButtonInteraction<"cached">,
    target: SettingsToggleTarget,
  ): Promise<void> {
    // A double click would read the same value twice and flip it back.
    if (session.togglesInFlight.has(target)) {
      // defer: ack-only, the in-flight click renders the result; a render here could land after it with stale state
      await i.deferUpdate();
      return;
    }

    session.togglesInFlight.add(target);
    try {
      const flag = TOGGLE_FLAGS[target];
      const config = await this.guildSettingsService.getGuildSettings(
        i.guildId,
      );
      await this.guildSettingsService.apply(i.guildId, {
        kind: "flag",
        setting: flag.setting,
        enabled: !flag.current(config),
      });
    } finally {
      session.togglesInFlight.delete(target);
    }

    await i.update(await this.renderSession(session, false));
  }

  /**
   * The rule picker is useless without the guild's rules. A failure from the
   * last render is retried, since the permission may have been granted since.
   */
  private async refreshIpGrabberRules(
    session: PanelSession,
    guild: Guild,
  ): Promise<string | null> {
    if (session.ctx.ipGrabbers?.rulesError) {
      const fresh = await this.getIpGrabbers(guild);
      if (fresh) {
        session.ctx = { ...session.ctx, ipGrabbers: fresh };
      }
    }

    switch (session.ctx.ipGrabbers?.rulesError) {
      case "missing_permission":
        return "sushii needs the **Manage Server** permission to see and edit your AutoMod rules. Give it that permission, then try again.";
      case "unavailable":
        return "sushii couldn't load your AutoMod rules from Discord. Try again in a moment.";
      default:
        return null;
    }
  }

  private async handleEdit(
    session: PanelSession,
    i: ButtonInteraction<"cached">,
    target: SettingsEditTarget,
  ): Promise<void> {
    if (target === "ip-grabbers") {
      const unavailable = await this.refreshIpGrabberRules(session, i.guild);
      if (unavailable) {
        await i.reply({ content: unavailable, flags: MessageFlags.Ephemeral });
        return;
      }
    }

    const ctx = session.ctx;
    const revision = session.rules?.revision;
    const submission = await openSettingsModal(
      i,
      buildSettingsModal(target, ctx),
      { collector: session.collector },
    );
    // Dismissed or timed out: the user may have moved on, so leave the panel alone.
    if (!submission) {
      return;
    }

    // A form can be left open on another device while this message moves into Rules.
    if (
      session.ctx !== ctx ||
      session.openingRules ||
      session.rules?.revision !== revision ||
      (session.rules && !session.rules.atHome) ||
      session.savingForm
    ) {
      await submission.reply({
        content: "This panel changed. Reopen the form to make changes.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    session.savingForm = true;
    try {
      const patches = parseSettingsModal(target, submission, ctx);
      if (target === "ip-grabbers") {
        // defer: edits the server's AutoMod rules through Discord's API
        await submission.deferUpdate();
      }

      const notices: string[] = [];
      for (const patch of patches) {
        const notice = await this.applyPatch(i.guild, patch);
        if (notice) {
          notices.push(notice);
        }
      }

      // A submit that lands after the collector ended must not re-enable a dead panel.
      const payload = await this.renderSession(
        session,
        session.collector.ended,
      );
      if (submission.deferred) {
        await submission.editReply(payload);
      } else {
        await submission.update(payload);
      }

      for (const notice of notices) {
        await submission.followUp({
          content: notice,
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      }
    } catch (err) {
      await this.sendInternalError(submission);
      throw err;
    } finally {
      session.savingForm = false;
    }
  }

  /** Returns a note for the user when part of the patch couldn't be applied. */
  private async applyPatch(
    guild: Guild,
    patch: SettingsPatch,
  ): Promise<string | null> {
    const guildId = guild.id;
    switch (patch.kind) {
      case "messageLogIgnored":
        await this.messageLogBlockService.setIgnoredChannels(
          guildId,
          patch.channelIds,
        );
        return null;
      case "screening":
        if (!this.screeningSettings) {
          throw new Error("Screening patch without a screening port");
        }
        await this.screeningSettings.setLogChannel(guildId, patch.channelId);
        await this.screeningSettings.setCheckAvatars(
          guildId,
          patch.checkAvatars,
        );
        return null;
      case "ipGrabbers":
        if (!this.ipGrabberSettings) {
          throw new Error("IP grabber patch without an IP grabber port");
        }
        await this.ipGrabberSettings.configure(guildId, {
          ruleId: patch.ruleId,
          providers: patch.providers,
        });
        return null;
      default:
        await this.guildSettingsService.apply(guildId, patch);
        return null;
    }
  }
}
