import {
  type ContainerBuilder,
  DiscordjsError,
  DiscordjsErrorCodes,
  type MessageComponentInteraction,
  MessageFlags,
  type ModalSubmitInteraction,
  PermissionFlagsBits as Permissions,
} from "discord.js";
import type { Logger } from "pino";

import { viewerAccessFromMember } from "@/features/moderation/proof-suggestions/application/viewerAccess";

import {
  type EditableRule,
  customRule,
  dirty,
  needsConfirmation,
  openRule,
  setAction,
  withRule,
} from "../../application/ScreeningRuleEditor";
import type { ScreeningSettingsLookup } from "../../application/ScreeningSettingsLookup";
import type { ScreeningClassifier } from "../../domain/ScreeningClassifier";
import { isTrivialMessage } from "../../domain/isTrivialMessage";
import { rulesFor } from "../../domain/rules";
import type { DrizzleScreeningGuildRepository } from "../../infrastructure/DrizzleScreeningGuildRepository";
import type { ScreeningPolicyStore } from "../../infrastructure/ScreeningPolicyStore";
import {
  RULES_PREFIX,
  type RulePanelState,
  matchExamples,
  ruleModal,
  rulesPanel,
  testModal,
} from "../views/ScreeningRulesPanel";

function mayEdit(i: MessageComponentInteraction | ModalSubmitInteraction) {
  return (
    i.inCachedGuild() &&
    i.member.permissions.has([
      Permissions.ManageGuild,
      Permissions.ManageMessages,
      Permissions.ModerateMembers,
    ])
  );
}
const denied =
  "Screening rules require Manage Server, Manage Messages and Timeout Members.";
export { RULES_PREFIX };
export interface RulesHost {
  readonly ended: boolean;
  resetIdle(): void;
  home(): ContainerBuilder;
  icons?: Parameters<typeof rulesPanel>[4];
  navigation?: Parameters<typeof rulesPanel>[3];
  back(
    i: MessageComponentInteraction | ModalSubmitInteraction,
    notice?: string,
  ): Promise<void>;
}
type LeaveEditor = (i: MessageComponentInteraction) => Promise<void>;
export interface RulesSession {
  readonly atHome: boolean;
  readonly revision: number;
  render(): ReturnType<typeof rulesPanel>;
  click(i: MessageComponentInteraction, leave?: LeaveEditor): Promise<void>;
}

export class ScreeningRulesController {
  constructor(
    private lookup: Pick<ScreeningSettingsLookup, "find">,
    private repo: Pick<DrizzleScreeningGuildRepository, "savePolicies">,
    private store: Pick<
      ScreeningPolicyStore,
      "reserveTest" | "preview" | "recentMatches"
    >,
    private classifier: ScreeningClassifier | null,
    private logger: Logger,
  ) {}

  async open(
    guildId: string,
    host: RulesHost,
  ): Promise<RulesSession | undefined> {
    const initial = await this.lookup.find(guildId);
    if (!initial || !this.classifier) {
      return;
    }
    const classifier = this.classifier;
    let saved = initial;
    let state: RulePanelState = {};
    let version = 0;
    let busy = false;
    const current = () =>
      state.editor ? withRule(saved, state.editor) : saved;
    const render = () =>
      rulesPanel(current(), state, host.home, host.navigation, host.icons);
    const edit = async (
      policy: EditableRule,
      original = state.editor?.original,
    ) => {
      const history = await this.store.preview(
        guildId,
        policy.id,
        policy.thresholds,
      );
      // The scores still apply when only thresholds changed.
      const test =
        state.editor?.policy.id === policy.id ? state.test : undefined;
      state = { editor: { original, policy, history }, test };
    };
    let pendingExit: LeaveEditor | undefined;
    const click: RulesSession["click"] = async (i, leave) => {
      let reply: MessageComponentInteraction | ModalSubmitInteraction = i;
      let locked = false;
      const revision = version;
      try {
        if (!mayEdit(i)) {
          await i.reply({ content: denied, flags: MessageFlags.Ephemeral });
          return;
        }
        const { editor, confirm } = state;
        const id = leave ? "close" : i.customId.slice(RULES_PREFIX.length);
        const value = i.isStringSelectMenu() ? i.values[0] : undefined;
        const [operation, action] = id.split(":");
        const modal =
          id === "test"
            ? testModal(state.test?.sample)
            : id === "add" || id === "retry" || id === "wording"
              ? ruleModal(editor, state.correction?.values)
              : null;
        if (modal) {
          await i.showModal(modal);
          const submit = await i.awaitModalSubmit({
            time: 180000,
            filter: (s) =>
              s.customId === modal.data.custom_id &&
              s.user.id === i.user.id &&
              s.guildId === guildId,
          });
          reply = submit;
          if (!host.ended) {
            host.resetIdle();
          }
          if (!mayEdit(submit)) {
            await submit.reply({
              content: denied,
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
        }
        if (busy || host.ended || revision !== version) {
          await reply.reply({
            content: "This panel changed. Try again.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        busy = locked = true;
        version++;
        if (reply.isModalSubmit() && !reply.isFromMessage()) {
          return;
        }

        const latest = await this.lookup.find(guildId);
        if (!latest) {
          await host.back(
            reply,
            "Screening is unavailable. Check the review channel.",
          );
          return;
        }
        if (
          id === "matches" &&
          i.inCachedGuild() &&
          editor &&
          !confirm &&
          !state.correction &&
          editor.history.review > 0
        ) {
          const viewer = viewerAccessFromMember(i.member);
          if (
            !viewer.canRead(latest.logChannelId) ||
            latest.logChannelId !== saved.logChannelId
          ) {
            await i.reply({
              content:
                "Reopen settings with access to the current review channel.",
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
          const rows = await this.store.recentMatches(
            guildId,
            editor.policy.id,
            editor.policy.thresholds,
          );
          const examples = rows
            .filter(
              (r) =>
                viewer.canRead(r.channelId) &&
                (!r.reviewChannelId || viewer.canRead(r.reviewChannelId)),
            )
            .slice(0, 5);
          await i.reply(matchExamples(current(), editor, examples));
          return;
        }
        state.note = undefined;
        if (leave && (confirm || state.correction || !editor)) {
          await i.reply({
            content: "Finish the current step first.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (leave && editor && !dirty(editor)) {
          await leave(i);
          return;
        }
        if (pendingExit && confirm === "discard" && id === "discard") {
          await pendingExit(i);
          return;
        }
        pendingExit = leave;
        if (id === "back" && state.correction) {
          state.confirm = confirm === "discard" ? undefined : "discard";
        } else if (id === "back") {
          state = {
            editor,
            test: state.test,
          };
        } else if (id === "close") {
          state =
            editor && dirty(editor)
              ? { editor, test: state.test, confirm: "discard" }
              : {};
        } else if (id === "discard" && confirm === "discard") {
          state = state.correction ? { editor } : {};
        } else if (id === "clearTest") {
          state.test = undefined;
        } else if (id === "scores" && state.test) {
          state.test.expanded = !state.test.expanded;
        } else if (id === "rule" && value && !editor) {
          const policy = openRule(saved, value);
          if (policy) {
            await edit(policy, policy);
          }
        } else if (
          id === "remove" &&
          editor?.original?.prompt &&
          !dirty(editor)
        ) {
          state = { editor, test: state.test, confirm: "remove" };
        } else if (
          editor &&
          !confirm &&
          !state.correction &&
          (operation === "enable" || operation === "disable") &&
          (action === "review" || action === "delete" || action === "timeout")
        ) {
          await edit(setAction(saved, editor, action, operation === "enable"));
        } else if (reply.isModalSubmit() && id === "test") {
          const sample = reply.fields.getTextInputValue("text");
          const issue = isTrivialMessage(sample)
            ? "Screening skips messages without letters or numbers."
            : !(await this.store.reserveTest(saved))
              ? "Wait 15 seconds between tests. Each server gets 20 per UTC day. Reopen if settings changed."
              : null;
          if (issue) {
            await reply.reply({
              content: issue,
              flags: MessageFlags.Ephemeral,
            });
            return;
          } else {
            // defer: OpenRouter may take longer than Discord’s response window.
            await reply.deferUpdate();
            const { scores } = await classifier.classifyText(
              { new_message: { text: sample } },
              rulesFor(current()),
            );
            state = { editor, test: { sample, scores, expanded: false } };
          }
        } else if (reply.isModalSubmit()) {
          const values = {
            name: reply.fields.getTextInputValue("name"),
            prompt: reply.fields.getTextInputValue("prompt"),
          };
          const policy = customRule(saved, editor, values.name, values.prompt);
          if (typeof policy === "string") {
            state = { editor, correction: { message: policy, values } };
          } else {
            await edit(policy);
          }
        } else if (
          editor &&
          id === "save" &&
          dirty(editor) &&
          needsConfirmation(editor)
        ) {
          state = { editor, test: state.test, confirm: "automation" };
        } else if (
          editor &&
          ((id === "save" && dirty(editor) && !needsConfirmation(editor)) ||
            (id === "commit" && confirm === "automation") ||
            (id === "removeNow" && confirm === "remove"))
        ) {
          const next = withRule(saved, editor, id === "removeNow");
          if (!(await this.repo.savePolicies(saved, next.policies ?? []))) {
            await host.back(
              reply,
              "Settings changed. The latest settings are shown.",
            );
            return;
          }
          this.logger.info(
            {
              guildId,
              by: i.user.id,
              rule: editor.policy.id,
              thresholds: editor.policy.thresholds,
              removed: id === "removeNow",
            },
            "Saved screening rules",
          );
          saved = next;
          state = {
            note:
              id === "removeNow"
                ? "Rule removed."
                : "Changes saved for future messages.",
          };
        }
        if (!host.ended) {
          if (reply.deferred) {
            await reply.editReply(render());
          } else {
            await reply.update(render());
          }
        }
      } catch (err) {
        if (
          err instanceof DiscordjsError &&
          err.code === DiscordjsErrorCodes.InteractionCollectorError
        ) {
          return;
        }
        this.logger.warn({ err, guildId }, "Screening panel failed");
        const error = {
          content:
            "Could not complete that request. Reopen the panel to check saved rules.",
          flags: MessageFlags.Ephemeral as const,
        };
        await (
          reply.deferred || reply.replied
            ? reply.followUp(error)
            : reply.reply(error)
        ).catch((err) =>
          this.logger.debug({ err }, "Rules panel response failed"),
        );
      } finally {
        if (locked) {
          busy = false;
        }
      }
    };
    return {
      click,
      render,
      get revision() {
        return version;
      },
      get atHome() {
        return !busy && !state.editor && !state.correction && !state.confirm;
      },
    };
  }
}
