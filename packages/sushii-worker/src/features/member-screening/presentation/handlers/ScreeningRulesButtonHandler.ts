import {
  type ButtonInteraction,
  DiscordjsError,
  DiscordjsErrorCodes,
  type MessageComponentInteraction,
  MessageFlags,
  type ModalSubmitInteraction,
  PermissionFlagsBits as Permissions,
  TextDisplayBuilder,
} from "discord.js";
import { match } from "path-to-regexp";
import type { Logger } from "pino";

import { ButtonHandler } from "@/shared/presentation/handlers";

import {
  type EditableRule,
  automated,
  changeThreshold,
  customRule,
  dirty,
  openRule,
  withRule,
} from "../../application/ScreeningRuleEditor";
import type { ScreeningSettingsLookup } from "../../application/ScreeningSettingsLookup";
import type { ScreeningClassifier } from "../../domain/ScreeningClassifier";
import { isTrivialMessage } from "../../domain/isTrivialMessage";
import { rulesFor } from "../../domain/rules";
import type { DrizzleScreeningGuildRepository } from "../../infrastructure/DrizzleScreeningGuildRepository";
import type { ScreeningPolicyStore } from "../../infrastructure/ScreeningPolicyStore";
import {
  type RulePanelState,
  exactModal,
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
const ownerOnly = {
  content:
    "Only the person who ran `/settings` can use this panel. Run `/settings` to open your own.",
  flags: MessageFlags.Ephemeral as const,
};
const stale =
  "Rules panel closed. Run `/settings` → AutoMod → Edit rules to reopen.";

export class ScreeningRulesButtonHandler extends ButtonHandler {
  readonly customIDMatch = match("/screening/rules");
  constructor(
    private lookup: Pick<ScreeningSettingsLookup, "find">,
    private repo: Pick<DrizzleScreeningGuildRepository, "savePolicies">,
    private store: Pick<ScreeningPolicyStore, "reserveTest" | "preview">,
    private classifier: ScreeningClassifier | null,
    private logger: Logger,
  ) {
    super();
  }

  async handleInteraction(start: ButtonInteraction) {
    if (!start.inCachedGuild() || !mayEdit(start)) {
      await start.reply({ content: denied, flags: MessageFlags.Ephemeral });
      return;
    }
    if (start.message.interactionMetadata?.user.id !== start.user.id) {
      await start.reply(ownerOnly);
      return;
    }
    const guildId = start.guildId;
    const initial = await this.lookup.find(guildId);
    if (!initial || !this.classifier) {
      await start.reply({
        content:
          "Enable screening with a review channel and a configured classifier first.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const classifier = this.classifier;
    let saved = initial;
    let state: RulePanelState = {};
    let version = 0;
    let busy = false;
    const current = () =>
      state.editor ? withRule(saved, state.editor) : saved;
    const render = () => rulesPanel(current(), state, start.user.id);
    const edit = async (
      policy: EditableRule,
      original = state.editor?.original,
    ) => {
      const history = await this.store.preview(
        guildId,
        policy.id,
        policy.thresholds,
      );
      state = { editor: { original, policy, history } };
    };
    const response = await start.reply({
      ...render(),
      flags: MessageFlags.IsComponentsV2,
      withResponse: true,
    });
    const msg = response.resource?.message;
    if (!msg) {
      return;
    }
    let latest: MessageComponentInteraction | ModalSubmitInteraction = start;
    const collector = msg.createMessageComponentCollector({
      idle: 10 * 60_000,
      filter: async (i) => {
        if (i.user.id === start.user.id) {
          return true;
        }
        await i
          .reply(ownerOnly)
          .catch((err) =>
            this.logger.debug(
              { err },
              "Could not reject screening interaction",
            ),
          );
        return false;
      },
    });
    collector.on("end", () => {
      void latest
        .editReply({ components: [new TextDisplayBuilder().setContent(stale)] })
        .catch((err) => this.logger.debug({ err }, "Rules panel expired"));
    });
    collector.on("collect", async (i) => {
      let reply: MessageComponentInteraction | ModalSubmitInteraction = i;
      let locked = false;
      const revision = version;
      try {
        if (!mayEdit(i)) {
          await i.reply({ content: denied, flags: MessageFlags.Ephemeral });
          return;
        }
        const { editor, confirm } = state;
        const id = i.customId;
        const value = i.isStringSelectMenu() ? i.values[0] : undefined;
        const modal =
          id === "test"
            ? testModal(state.test?.sample)
            : id === "add" || id === "retry" || id === "wording"
              ? ruleModal(editor, state.correction?.values)
              : id === "review" && value === "exact"
                ? exactModal(saved)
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
          if (!mayEdit(submit)) {
            await submit.reply({
              content: denied,
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
        }
        if (busy || collector.ended || revision !== version) {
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

        if (!(await this.lookup.find(guildId))) {
          await reply.reply({ content: stale, flags: MessageFlags.Ephemeral });
          collector.stop();
          return;
        }
        state.note = undefined;
        if (id === "back") {
          state = { editor };
        } else if (id === "close") {
          state = {};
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
          state = { editor, confirm: "remove" };
        } else if (
          editor &&
          (id === "review" || id === "delete" || id === "timeout")
        ) {
          const input = reply.isModalSubmit()
            ? reply.fields.getTextInputValue("percent")
            : value;
          if (input === undefined) {
            return;
          }
          const policy = changeThreshold(saved, editor.policy, id, input);
          if (typeof policy === "string") {
            state.note = policy;
          } else {
            await edit(policy);
          }
        } else if (reply.isModalSubmit() && id === "test") {
          state = { editor };
          const sample = reply.fields.getTextInputValue("text");
          if (isTrivialMessage(sample)) {
            state.note = "Screening skips messages without letters or numbers.";
          } else if (!(await this.store.reserveTest(saved))) {
            state.note =
              "Wait 15 seconds between tests. Each server gets 20 per UTC day. Reopen if settings changed.";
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
          automated(editor.policy.thresholds)
        ) {
          state = { editor, confirm: "automation" };
        } else if (
          editor &&
          ((id === "save" &&
            dirty(editor) &&
            !automated(editor.policy.thresholds)) ||
            (id === "commit" && confirm === "automation") ||
            (id === "removeNow" && confirm === "remove"))
        ) {
          const next = withRule(saved, editor, id === "removeNow");
          if (!(await this.repo.savePolicies(saved, next.policies ?? []))) {
            await reply.reply({
              content: stale,
              flags: MessageFlags.Ephemeral,
            });
            collector.stop();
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
        if (!collector.ended) {
          if (reply.deferred) {
            await reply.editReply(render());
          } else {
            await reply.update(render());
          }
          latest = reply;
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
    });
  }
}
