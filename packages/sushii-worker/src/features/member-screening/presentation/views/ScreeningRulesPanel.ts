import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  ModalBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
} from "discord.js";

import {
  type RuleAction,
  type RuleEditor,
  actionKeys,
  automated,
  dirty,
  minimum,
} from "../../application/ScreeningRuleEditor";
import {
  MAX_CUSTOM_RULES,
  decide,
  rulesFor,
  thresholdsFor,
} from "../../domain/rules";
import type {
  ActiveScreeningSettings,
  RuleThresholds,
  ScreeningRule,
  ScreeningRuleId,
} from "../../domain/types";

const percent = (n: number) => `${Number((n * 100).toFixed(2))}%`;
const threshold = (n: number) => percent(n) + (n === 1 ? "" : "+");
const title = (r: ScreeningRule) =>
  r.id.startsWith("c_")
    ? r.title
    : r.title.charAt(0).toUpperCase() + r.title.slice(1);
const text = (value: string) => new TextDisplayBuilder().setContent(value);
const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
const menu = (select: StringSelectMenuBuilder) =>
  new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
const quote = (value: string) =>
  `> ${escapeMarkdown(value.replace(/\s+/g, " "), { maskedLink: true })}`;
const labels = {
  review: "Review",
  delete: "Delete",
  timeout: "Timeout (10 min)",
};
const line = (k: RuleAction, n: number | null) =>
  `${labels[k]} · ${n === null ? "Off" : threshold(n)}`;
const divider = () => new SeparatorBuilder();
export interface TestResult {
  sample: string;
  scores: Partial<Record<ScreeningRuleId, number>>;
  expanded: boolean;
}
export interface RulePanelState {
  editor?: RuleEditor;
  confirm?: "remove" | "automation";
  test?: TestResult;
  note?: string;
  correction?: { message: string; values: { name: string; prompt: string } };
}

function summary(t: RuleThresholds) {
  return (
    actionKeys
      .flatMap((k) =>
        t[k] === null
          ? []
          : [`${k === "timeout" ? "Timeout" : labels[k]} ${threshold(t[k])}`],
      )
      .join(" · ") || "Off"
  );
}

function overview(panel: ContainerBuilder, settings: ActiveScreeningSettings) {
  const rules = rulesFor(settings);
  const custom = rules.filter((r) => r.id.startsWith("c_"));
  const auto: string[] = [];
  const reviews: number[] = [];
  const options = rules.map((r) => {
    const t = thresholdsFor(
      settings,
      settings.policies?.find((p) => p.id === r.id),
    );
    if (automated(t)) {
      const actions = [
        t.delete !== null && `Delete ${threshold(t.delete)}`,
        t.timeout !== null && `Timeout (10 min) ${threshold(t.timeout)}`,
      ].filter(Boolean);
      auto.push(`**${title(r)}**\n${actions.join(" · ")}`);
    }
    if (t.review !== null) {
      reviews.push(t.review);
    }
    return { label: title(r), value: r.id, description: summary(t) };
  });
  const range =
    reviews.length && new Set(reviews).size === 1
      ? ` at ${threshold(reviews[0])}`
      : "";
  const status = auto.length
    ? `**${auto.length} automatic ${auto.length === 1 ? "rule" : "rules"}** · Bans stay manual`
    : reviews.length
      ? `**Review only** · No automatic actions`
      : "**All rules off**";
  const destination = reviews.length
    ? `${reviews.length} ${reviews.length === 1 ? "rule flags" : "rules flag"} messages${range} in <#${settings.logChannelId}>.`
    : auto.length
      ? `Actions are logged in <#${settings.logChannelId}>.`
      : "Choose a rule to start screening.";
  panel.addTextDisplayComponents(
    text(
      `## Member screening\n${status}\n${destination}\n-# First ${settings.maxMessages} messages within ${settings.windowHours}h of joining`,
    ),
  );
  if (options.length) {
    panel.addActionRowComponents(
      menu(
        new StringSelectMenuBuilder()
          .setCustomId("rule")
          .setPlaceholder(`Choose a rule (${options.length})`)
          .addOptions(options),
      ),
    );
  }
  const buttons = [button("test", "Test message")];
  if (custom.length < MAX_CUSTOM_RULES) {
    buttons.unshift(button("add", "New rule", ButtonStyle.Primary));
  }
  panel.addActionRowComponents(row(...buttons));
  if (auto.length) {
    panel
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(auto.join("\n\n")));
  }
}

function actionHint(key: RuleAction, value: number) {
  if (key === "review") {
    return undefined;
  }
  if (value === 100) {
    return "Only act on the model’s highest possible score.";
  }
  if (value === 90) {
    return "Broader coverage · Include scores from 90% to 94%.";
  }
  if (value === 95) {
    return "More selective · Skip scores below 95%.";
  }
  return "Previously saved threshold";
}

function picker(
  settings: ActiveScreeningSettings,
  key: RuleAction,
  editor: RuleEditor,
) {
  const current = editor.policy.thresholds[key];
  const min = minimum(settings, key);
  const values =
    key === "review" ? [min, 75, 80, 85, 90, 95, 100] : [90, 95, 100];
  // Keep a previously saved threshold available for undo, without rounding it.
  for (const value of [current, editor.original?.thresholds[key]]) {
    if (value != null && Number.isInteger(Number((100 * value).toFixed(8)))) {
      values.push(Math.round(value * 100));
    }
  }
  const options = [...new Set(values.filter((v) => v >= min))]
    .sort((a, b) => a - b)
    .map((v) => ({
      value: String(v),
      label: line(key, v / 100),
      description: actionHint(key, v),
      default: current === v / 100,
    }));
  const select = new StringSelectMenuBuilder()
    .setCustomId(key)
    .setPlaceholder(line(key, current))
    .addOptions(
      { value: "off", label: line(key, null), default: current === null },
      ...options,
    );
  if (key === "review") {
    select.addOptions({ value: "exact", label: "Enter another percentage…" });
  }
  return menu(select);
}

function historyLine(editor: RuleEditor) {
  const {
    policy: { thresholds: t },
    history: h,
  } = editor;
  if (editor.original && editor.original.prompt !== editor.policy.prompt) {
    return "Past scores apply to the old wording. Test the new wording before saving.";
  }
  if (!h.checked) {
    return "No scores in the last 7 days. Test a sample before saving.";
  }
  const hits = actionKeys.flatMap((k) =>
    t[k] === null ? [] : [`${labels[k]} **${h[k]}**`],
  );
  return hits.length
    ? `**7-day preview** · ${h.checked} checks\n${hits.join(" · ")}\n-# A message can count toward more than one action.`
    : "This rule won’t flag or act on messages.";
}

function editorView(
  panel: ContainerBuilder,
  settings: ActiveScreeningSettings,
  editor: RuleEditor,
  confirm: RulePanelState["confirm"],
) {
  const { policy, original } = editor;
  const r = rulesFor(settings).find((r) => r.id === policy.id);
  if (!r) {
    throw new Error("Missing screening rule");
  }
  const name = title(r);
  const t = policy.thresholds;
  if (confirm === "remove") {
    panel
      .addTextDisplayComponents(
        text(
          `## Remove ${original?.name}?\nThis stops future checks for this rule. Previous reviews stay in <#${settings.logChannelId}>.`,
        ),
      )
      .addActionRowComponents(
        row(
          button("back", "Cancel"),
          button("removeNow", "Remove rule", ButtonStyle.Danger),
        ),
      );
    return;
  }
  if (confirm === "automation") {
    const consequences = [
      t.delete !== null && `**${threshold(t.delete)}** · Delete the message`,
      t.timeout !== null &&
        `**${threshold(t.timeout)}** · Time out the member for 10 minutes`,
    ].filter(Boolean);
    if (policy.prompt && original?.prompt !== policy.prompt) {
      consequences.unshift("**New wording**", quote(policy.prompt));
    }
    if (t.timeout !== null) {
      if (t.delete === null) {
        consequences.push("The message stays visible.");
      } else {
        if (t.delete > t.timeout) {
          consequences.push(
            "Below the delete threshold, the message stays visible.",
          );
        }
        consequences.push(
          `At ${threshold(Math.max(t.delete, t.timeout))} both actions run.`,
        );
      }
    }
    panel
      .addTextDisplayComponents(
        text(
          `## Save automatic actions?\n**${name}** · Future messages only\n${consequences.join("\n")}\n-# Actions are logged in <#${settings.logChannelId}>.`,
        ),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(historyLine(editor)))
      .addActionRowComponents(
        row(
          button("back", "Back"),
          button("commit", "Save automation", ButtonStyle.Danger),
        ),
      );
    return;
  }
  const description = policy.prompt
    ? quote(policy.prompt)
    : r.instructions.replace("`new_message.text`", "the message");
  panel
    .addTextDisplayComponents(
      text(
        `## ${name}\n**${dirty(editor) ? "Unsaved changes" : policy.prompt ? "Saved rule" : "Built-in rule"}**\n${description}`,
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        "**Minimum confidence**\n-# Start with review only. Higher thresholds catch fewer messages.",
      ),
    );
  for (const k of actionKeys) {
    panel.addActionRowComponents(picker(settings, k, editor));
  }
  panel.addTextDisplayComponents(text(historyLine(editor)));
  const changed = dirty(editor);
  const actions = [
    button(
      "test",
      "Test message",
      changed ? ButtonStyle.Secondary : ButtonStyle.Primary,
    ),
  ];
  const nav = [button("close", changed ? "Discard" : "Back")];
  if (changed) {
    actions.push(
      button(
        "save",
        automated(t) ? "Review changes" : "Save changes",
        ButtonStyle.Primary,
      ),
    );
  }
  if (policy.prompt) {
    nav.push(button("wording", "Edit wording"));
  }
  if (original?.prompt && !changed) {
    actions.push(button("remove", "Remove rule", ButtonStyle.Danger));
  }
  panel.addActionRowComponents(row(...actions), row(...nav));
}

function testView(
  panel: ContainerBuilder,
  settings: ActiveScreeningSettings,
  test: TestResult,
  editor?: RuleEditor,
) {
  const { reviewed, matches, actions, flagged } = decide(settings, test.scores);
  const outcome =
    actions.length > 1
      ? "Would delete and time out"
      : actions[0]?.action === "delete"
        ? "Would delete the message"
        : actions[0]?.action === "timeout"
          ? "Would time out the member"
          : flagged
            ? "Would flag for review"
            : "No match";
  if (actions.length) {
    panel.setAccentColor(0xe3aa47);
  }
  const draft =
    editor && dirty(editor) ? "-# Includes your unsaved changes\n" : "";
  const rules = rulesFor(settings)
    .slice()
    .sort((a, b) => (test.scores[b.id] ?? 0) - (test.scores[a.id] ?? 0));
  const lines = rules.flatMap((r) => {
    const hit = reviewed.some((m) => m.id === r.id);
    if (
      !test.expanded &&
      !hit &&
      r.id !== editor?.policy.id &&
      (flagged || r !== rules[0])
    ) {
      return [];
    }
    const t = thresholdsFor(
      settings,
      settings.policies?.find((p) => p.id === r.id),
    );
    const score = test.scores[r.id] ?? 0;
    const keys = actionKeys.filter((k) => t[k] !== null);
    const next = keys
      .filter((k) => (t[k] ?? 0) > score)
      .sort((a, b) => (t[a] ?? 0) - (t[b] ?? 0))[0];
    const triggered = matches
      .filter((m) => m.id === r.id)
      .map((m) => labels[m.action]);
    const reason = !keys.length
      ? "Off"
      : hit
        ? triggered.join(" + ") || "Review"
        : "No match";
    const detail =
      next && t[next] !== null
        ? ` · ${labels[next]} at ${percent(t[next])}`
        : "";
    return [`**${title(r)}** · ${percent(score)}\n-# ${reason}${detail}`];
  });
  panel
    .addTextDisplayComponents(
      text(`## ${outcome}\n**Test only · No action taken**\n${draft}`),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(lines.join("\n") || "No rules configured."));
  panel.addActionRowComponents(
    row(
      button("test", "Test again"),
      button("scores", test.expanded ? "Summary" : "All scores"),
    ),
  );
  const nav = [button("back", editor ? "Back to rule" : "Back to rules")];
  if (editor && dirty(editor)) {
    nav.push(
      button(
        "save",
        automated(editor.policy.thresholds) ? "Review changes" : "Save changes",
        ButtonStyle.Primary,
      ),
    );
  }
  panel.addActionRowComponents(row(...nav));
}

export function rulesPanel(
  settings: ActiveScreeningSettings,
  state: RulePanelState = {},
  ownerId?: string,
) {
  const { editor, note, test, confirm, correction } = state;
  const panel = new ContainerBuilder().setAccentColor(
    correction || confirm
      ? 0xda4351
      : test
        ? 0x43b89c
        : editor && dirty(editor)
          ? 0xe3aa47
          : 0x5865f2,
  );
  if (note) {
    panel.addTextDisplayComponents(text(note));
  }
  if (correction) {
    panel
      .addTextDisplayComponents(
        text(
          "## Check your rule\n" +
            correction.message +
            "\n-# Your entries are still here.",
        ),
      )
      .addActionRowComponents(
        row(
          button("retry", "Fix rule", ButtonStyle.Primary),
          button("back", "Cancel"),
        ),
      );
  } else if (test) {
    testView(panel, settings, test, editor);
  } else if (editor) {
    editorView(panel, settings, editor, confirm);
  } else {
    overview(panel, settings);
  }
  if (ownerId) {
    panel.addTextDisplayComponents(
      text(`-# Only <@${ownerId}> can edit · Drafts visible to this channel.`),
    );
  }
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
  if (value) {
    input.setValue(value);
  }
  if (placeholder) {
    input.setPlaceholder(placeholder);
  }
  return new LabelBuilder().setLabel(label).setTextInputComponent(input);
}

function modal(title: string) {
  return new ModalBuilder().setCustomId(crypto.randomUUID()).setTitle(title);
}
export function testModal(previous?: string) {
  return modal("Test a message").addLabelComponents(
    field(
      "text",
      "Sample message",
      500,
      previous,
      "Paste a message to check all rules.",
    ).setDescription(
      "Results are public. Sample hidden. One test per 15 seconds, up to 20 per server each UTC day.",
    ),
  );
}
export function ruleModal(
  editor?: RuleEditor,
  previous?: { name: string; prompt: string },
) {
  const p = previous ?? editor?.policy;
  return modal(editor ? "Edit wording" : "New custom rule").addLabelComponents(
    field("name", "Rule name", 24, p?.name, "Letters, numbers and spaces"),
    field(
      "prompt",
      "What should match?",
      400,
      p?.prompt,
      "Flag sexist insults comparing women to horses. Allow riding discussions and reports of abuse.",
    ).setDescription(
      "Describe what to flag and allow. Everyone in this channel can see the draft.",
    ),
  );
}
export function exactModal(settings: ActiveScreeningSettings) {
  return modal("Review threshold").addLabelComponents(
    field(
      "percent",
      `Minimum confidence · ${minimum(settings, "review")}–100%`,
      3,
      undefined,
      "Enter a whole number",
    ),
  );
}
