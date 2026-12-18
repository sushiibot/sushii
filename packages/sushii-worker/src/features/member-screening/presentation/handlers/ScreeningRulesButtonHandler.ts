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

import type { ScreeningSettingsLookup } from "../../application/ScreeningSettingsLookup";
import type { ScreeningClassifier } from "../../domain/ScreeningClassifier";
import { isTrivialMessage } from "../../domain/isTrivialMessage";
import {
  ACTION_MIN,
  MAX_CUSTOM_RULES,
  SCREENING_RULES,
  decide,
  rulesFor,
  thresholdsFor,
} from "../../domain/rules";
import type {
  ActiveScreeningSettings,
  RuleThresholds,
  ScreeningPolicy,
  ScreeningRule,
} from "../../domain/types";
import type { DrizzleScreeningGuildRepository } from "../../infrastructure/DrizzleScreeningGuildRepository";
import type { ScreeningPolicyStore } from "../../infrastructure/ScreeningPolicyStore";
import {
  ACTIONS,
  describeChange,
  percent,
  ruleModal,
  rulesPanel,
  testModal,
} from "../views/ScreeningRulesPanel";

type Fields = Pick<ModalSubmitInteraction["fields"], "getTextInputValue">;
export function editPolicy(
  settings: ActiveScreeningSettings,
  rule: ScreeningRule | undefined,
  fields: Fields,
): ScreeningPolicy | string {
  const thresholds: RuleThresholds = {
    review: null,
    delete: null,
    timeout: null,
  };
  for (const action of ["review", "delete", "timeout"] as const) {
    const input = fields.getTextInputValue(action).trim().toLowerCase();
    if (input === "off") continue;
    const min = Math.max(
      ACTION_MIN[action],
      Math.ceil(settings.reviewThreshold * 100),
    );
    if (!/^\d{1,3}$/.test(input) || Number(input) < min || Number(input) > 100)
      return `For ${action}, enter ${min} to 100 or off.`;
    thresholds[action] = Number(input) / 100;
  }
  if (rule && !rule.id.startsWith("c_")) return { id: rule.id, thresholds };
  const name = fields.getTextInputValue("name").trim();
  const prompt = fields.getTextInputValue("prompt").trim();
  if (
    !/^[\p{L}\p{N}][\p{L}\p{N} ]{0,23}$/u.test(name) ||
    !prompt ||
    prompt.length > 400
  )
    return "Enter a short name with letters, numbers or spaces and a description.";
  const others = (settings.policies ?? []).filter((p) => p.id !== rule?.id);
  if (others.filter((p) => p.prompt).length >= MAX_CUSTOM_RULES)
    return "You can have up to five custom rules.";
  if (
    [
      ...SCREENING_RULES.flatMap((r) => [r.id, r.title]),
      ...others.map((p) => p.name ?? p.id),
      "constructor",
    ].some((n) => n.toLowerCase() === name.toLowerCase())
  )
    return "Choose a unique rule name.";
  const old = rule && settings.policies?.find((p) => p.id === rule.id);
  // Scores from a previous definition must never appear in the new rule's preview.
  const id =
    old?.prompt === prompt
      ? old.id
      : (`c_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}` as const);
  return { id, name, prompt, thresholds };
}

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
const stale = "Screening settings changed or expired. Reopen Screening rules.";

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
    let draft: ActiveScreeningSettings | undefined;
    let editing: ScreeningPolicy | undefined;
    let note = "";
    let preview = "";
    let version = 0;
    let busy = false;
    const render = () =>
      rulesPanel(
        draft ?? saved,
        !!draft,
        [preview, note].filter(Boolean).join("\n"),
        !!editing,
      );
    const response = await start.reply({
      ...render(),
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
      withResponse: true,
    });
    const msg = response.resource?.message;
    if (!msg) return;
    const collector = msg.createMessageComponentCollector({
      time: 10 * 60_000,
      filter: (i) => i.user.id === start.user.id,
    });
    collector.on("end", () => {
      void start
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
        const current = draft ?? saved;
        const test = i.customId === "test";
        const remove =
          i.isStringSelectMenu() && i.values[0].startsWith("remove:c_")
            ? current.policies?.find((p) => "remove:" + p.id === i.values[0])
            : undefined;
        const selected =
          i.customId === "refine"
            ? rulesFor(current).find((r) => r.id === editing?.id)
            : i.isStringSelectMenu()
              ? rulesFor(current).find((r) => r.id === i.values[0])
              : undefined;
        if (test || i.customId === "add" || selected) {
          const modal = test ? testModal() : ruleModal(current, selected);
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
        if (reply.isModalSubmit() && !reply.isFromMessage()) return;

        if (!(await this.lookup.find(guildId))) {
          await reply.reply({ content: stale, flags: MessageFlags.Ephemeral });
          collector.stop();
          return;
        }
        if (reply.isModalSubmit()) {
          if (test) {
            const text = reply.fields.getTextInputValue("text");
            if (isTrivialMessage(text))
              note =
                "Live screening skips messages without letters or numbers.";
            else if (!(await this.store.reserveTest(saved)))
              note =
                "Wait 15 seconds between tests. Each server gets 20 per UTC day. Reopen if settings changed.";
            else {
              const rules = rulesFor(current);
              // defer: OpenRouter may take longer than Discord’s response window.
              await reply.deferUpdate();
              const { scores } = await classifier.classifyText(
                { new_message: { text } },
                rules,
              );
              const { actions, flagged, matches, reviewed } = decide(
                current,
                scores,
              );
              const result =
                actions.map((p) => ACTIONS[p.action]).join(" + ") ||
                (flagged ? "Review only" : "No match");
              note =
                `**Test · ${result}** — no action taken\n` +
                rules
                  .map((r) => {
                    const label =
                      matches
                        .filter((p) => p.id === r.id)
                        .map((p) => ACTIONS[p.action])
                        .join(" + ") ||
                      (reviewed.some((m) => m.id === r.id)
                        ? "Review only"
                        : null);
                    const score = `${r.title} ${percent(scores[r.id] ?? 0)}`;
                    return label ? `**${score} → ${label}**` : score;
                  })
                  .join(" · ");
            }
          } else {
            const policy = editPolicy(current, selected, reply.fields);
            if (typeof policy === "string") {
              note = policy;
            } else {
              const policies = (current.policies ?? []).filter(
                (p) => p.id !== selected?.id,
              );
              policies.push(policy);
              editing = policy;
              draft = { ...saved, policies };
              note = "";
              preview = describeChange(
                policy,
                await this.store.preview(
                  guildId,
                  policy.id,
                  thresholdsFor(saved, policy),
                ),
              );
            }
          }
        } else if (remove && !draft) {
          editing = undefined;
          draft = {
            ...saved,
            policies: saved.policies?.filter((p) => p.id !== remove.id),
          };
          preview = `Remove **${remove.name}**?`;
          note = "";
        } else if (i.customId === "discard") {
          editing = undefined;
          preview = "";
          draft = undefined;
          note = "";
        } else if (i.customId === "save" && draft) {
          if (!(await this.repo.savePolicies(saved, draft.policies ?? []))) {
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
              rules: draft.policies?.map((p) => ({
                id: p.id,
                thresholds: thresholdsFor(saved, p),
              })),
            },
            "Saved screening rules",
          );
          saved = draft;
          editing = undefined;
          preview = "";
          draft = undefined;
          note = "Saved. Changes apply to future messages.";
        }
        if (!collector.ended) {
          if (reply.deferred) await start.editReply(render());
          else await reply.update(render());
        }
      } catch (err) {
        if (
          err instanceof DiscordjsError &&
          err.code === DiscordjsErrorCodes.InteractionCollectorError
        )
          return;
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
        if (locked) busy = false;
      }
    });
  }
}
