import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
} from "discord.js";

import { MAX_CUSTOM_RULES, rulesFor, thresholdsFor } from "../../domain/rules";
import type {
  ScreeningGuildSettings,
  ScreeningPolicy,
  ScreeningRule,
} from "../../domain/types";

export const ACTIONS = {
  review: "Review only",
  delete: "Delete message",
  timeout: "Time out for 10 minutes",
};
export const percent = (n: number) => `${Number((n * 100).toFixed(2))}%`;

function button(id: string, label: string, style = ButtonStyle.Secondary) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}
export function rulesPanel(
  settings: ScreeningGuildSettings,
  draft: boolean,
  note: string,
  canRefine = false,
) {
  const rules = rulesFor(settings);
  const options = rules.map((r) => {
    const p = settings.policies?.find((p) => p.id === r.id);
    const t = thresholdsFor(settings, p);
    const value = (n: number | null) => (n === null ? "off" : percent(n));
    return {
      value: r.id,
      label: r.title,
      description: `Review ${value(t.review)} · Delete ${value(t.delete)} · Timeout ${value(t.timeout)}`,
    };
  });
  const lines = options.map((o) => `**${o.label}** · ${o.description}`);
  const panel = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      [
        "## Member screening · Text rules",
        `Server minimum ${percent(settings.reviewThreshold)}. Delete and timeout can both run. Automatic actions always post a review. Bans stay manual.`,
        ...lines,
        draft ? "**Unsaved changes** · Try a sample before saving." : null,
        note || null,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  );
  if (!draft && options.length)
    panel.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("rule")
          .setPlaceholder("Edit a rule or change its action")
          .addOptions([
            ...options,
            ...rules
              .filter((r) => r.id.startsWith("c_"))
              .map((r) => ({
                value: "remove:" + r.id,
                label: "Remove " + r.title,
                description: "Preview removal before saving",
              })),
          ]),
      ),
    );
  const buttons = new ActionRowBuilder<ButtonBuilder>();
  if (draft)
    buttons.addComponents(
      button("save", "Save changes", ButtonStyle.Primary),
      button("discard", "Discard"),
    );
  else if (rules.filter((r) => r.id.startsWith("c_")).length < MAX_CUSTOM_RULES)
    buttons.addComponents(
      button("add", "New custom rule", ButtonStyle.Primary),
    );
  if (canRefine) buttons.addComponents(button("refine", "Edit draft"));
  buttons.addComponents(button("test", "Test message"));
  panel.addActionRowComponents(buttons);
  return { components: [panel], allowedMentions: { parse: [] as [] } };
}

function field(
  id: string,
  label: string,
  max: number,
  value?: string,
  placeholder?: string,
) {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setStyle(max > 40 ? TextInputStyle.Paragraph : TextInputStyle.Short)
    .setMaxLength(max);
  if (value) input.setValue(value);
  if (placeholder) input.setPlaceholder(placeholder);
  return new LabelBuilder().setLabel(label).setTextInputComponent(input);
}

export function testModal() {
  return new ModalBuilder()
    .setCustomId(crypto.randomUUID())
    .setTitle("Test without taking action")
    .addLabelComponents(
      field(
        "text",
        "Sample message · no conversation history",
        500,
        undefined,
        "One test per 15 seconds, 20 per server per UTC day",
      ),
    );
}

export function ruleModal(
  settings: ScreeningGuildSettings,
  rule?: ScreeningRule,
) {
  const p = rule && settings.policies?.find((p) => p.id === rule.id);
  const custom = !rule || rule.id.startsWith("c_");
  const modal = new ModalBuilder()
    .setCustomId(crypto.randomUUID())
    .setTitle(rule?.title ?? "New custom rule");
  if (custom)
    modal.addLabelComponents(
      field("name", "Name · letters, numbers and spaces", 24, p?.name),
      field(
        "prompt",
        "Describe what should match and what to allow",
        400,
        p?.prompt,
        "Match sexist insults comparing women to horses. Allow neutral talk about riding horses.",
      ),
    );
  const t = thresholdsFor(settings, p);
  const threshold = (id: keyof typeof t, label: string) => {
    const n = t[id];
    return field(
      id,
      label,
      3,
      n === null ? "off" : String(Math.round(n * 100)),
    ).setDescription("Enter a whole percentage or type off to disable.");
  };
  return modal.addLabelComponents(
    threshold("review", "Flag for review (%)"),
    threshold("delete", "Delete message (%) · minimum 90"),
    threshold("timeout", "Timeout for 10 minutes (%) · minimum 95"),
  );
}
export function describeChange(
  p: ScreeningPolicy,
  history: { checked: number; review: number; delete: number; timeout: number },
) {
  return [
    p.prompt
      ? `> ${escapeMarkdown(p.prompt.replace(/\s+/g, " "), { maskedLink: true })}`
      : null,
    history.checked
      ? `Last 7 days · ${history.checked} checks\nAt threshold · ${history.review} review · ${history.delete} delete · ${history.timeout} timeout. Counts can overlap.`
      : "No scores for this rule version in the last 7 days. Try a sample message.",
  ]
    .filter(Boolean)
    .join("\n");
}
