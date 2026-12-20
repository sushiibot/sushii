import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SectionBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  escapeMarkdown,
} from "discord.js";

import Color from "@/utils/colors";

import {
  type RuleAction,
  type RuleEditor,
  actionKeys,
  automated,
  dirty,
  needsConfirmation,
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

export const RULES_PREFIX = "settings:rules:";
const percent = (n: number) => `${Number((n * 100).toFixed(2))}%`;
const title = (r: ScreeningRule) =>
  r.id.startsWith("c_")
    ? r.title
    : r.title.charAt(0).toUpperCase() + r.title.slice(1);
const text = (value: string) => new TextDisplayBuilder().setContent(value);
const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder()
    .setCustomId(RULES_PREFIX + id)
    .setLabel(label)
    .setStyle(style);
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
const divider = () => new SeparatorBuilder();
export interface TestResult {
  sample: string;
  scores: Partial<Record<ScreeningRuleId, number>>;
  expanded: boolean;
}
export interface RulePanelState {
  editor?: RuleEditor;
  confirm?: "remove" | "automation" | "discard";
  test?: TestResult;
  note?: string;
  correction?: { message: string; values: { name: string; prompt: string } };
}

function summary(t: RuleThresholds) {
  return (
    actionKeys
      .filter((k) => t[k] !== null)
      .map((k) => labels[k])
      .join(" · ") || "Off"
  );
}

function overview(
  panel: ContainerBuilder,
  settings: ActiveScreeningSettings,
  test?: TestResult,
) {
  const rules = rulesFor(settings);
  const custom = rules.filter((r) => r.id.startsWith("c_"));
  const auto: string[] = [];
  let reviews = false;
  const options = rules.map((r) => {
    const t = thresholdsFor(
      settings,
      settings.policies?.find((p) => p.id === r.id),
    );
    if (automated(t)) {
      auto.push(`**${title(r)}** · ${summary({ ...t, review: null })}`);
    }
    if (t.review !== null) {
      reviews = true;
    }
    return { label: title(r), value: r.id, description: summary(t) };
  });
  const status = auto.length
    ? `**${auto.length} automatic ${auto.length === 1 ? "rule" : "rules"}**`
    : reviews
      ? "**Review only**"
      : "**All rules off**";
  const details = [status, ...auto.slice(0, 2)];
  if (auto.length > 2) {
    details.push(`-# + ${auto.length - 2} more in the rule menu`);
  }
  details.push(
    `-# First ${settings.maxMessages} messages within ${settings.windowHours}h of joining`,
  );
  panel
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(details.join("\n")));
  if (options.length) {
    panel.addActionRowComponents(
      menu(
        new StringSelectMenuBuilder()
          .setCustomId(RULES_PREFIX + "rule")
          .setPlaceholder(`Choose a rule (${options.length})`)
          .addOptions(options),
      ),
    );
  }
  const buttons = [button("test", test ? "Test again" : "Test message")];
  if (custom.length < MAX_CUSTOM_RULES) {
    buttons.unshift(button("add", "New rule", ButtonStyle.Primary));
  }
  panel.addActionRowComponents(row(...buttons));
  if (test) {
    testView(panel, settings, test);
  }
}

interface StatusIcons {
  on: string;
  off: string;
}

function actionSwitch(key: RuleAction, enabled: boolean, icons: StatusIcons) {
  const name = {
    review: "Flag for review",
    delete: "Delete message",
    timeout: "Timeout (10 min)",
  }[key];
  return new SectionBuilder()
    .addTextDisplayComponents(
      text(`${enabled ? icons.on : icons.off} **${name}**`),
    )
    .setButtonAccessory(
      button(
        `${enabled ? "disable" : "enable"}:${key}`,
        enabled ? "Turn off" : "Turn on",
      ),
    );
}

function historyLine(editor: RuleEditor) {
  const {
    policy: { thresholds: t },
    history: h,
  } = editor;
  if (actionKeys.every((k) => t[k] === null)) {
    return "This rule won’t flag or act on messages.";
  }
  if (editor.original && editor.original.prompt !== editor.policy.prompt) {
    return "Past scores apply to the old wording. Test a sample to check the new wording.";
  }
  if (!h.checked) {
    return "No saved scores for this rule in the last 7 days.";
  }
  const lines = [
    `Based on ${h.checked} previously scored ${h.checked === 1 ? "message" : "messages"}, this rule would have:`,
    `• Flagged **${h.review}** for review`,
  ];
  if (t.delete !== null) {
    lines.push(
      `• Deleted **${h.delete}** ${h.delete === 1 ? "message" : "messages"}`,
    );
  }
  if (t.timeout !== null) {
    lines.push(
      `• Applied **${h.timeout}** ${h.timeout === 1 ? "timeout" : "timeouts"}`,
    );
  }
  if (automated(t)) {
    lines.push("-# One message can count toward multiple actions.");
  }
  return lines.join("\n");
}

interface RuleExample {
  channelId: string;
  messageId: string;
  deleted: boolean;
  flagged: boolean;
  excerpt: string | null;
  score: number;
}

export function matchExamples(
  settings: ActiveScreeningSettings,
  editor: RuleEditor,
  examples: RuleExample[],
) {
  const { id } = editor.policy;
  const rule = rulesFor(settings).find((r) => r.id === id);
  const panel = new ContainerBuilder()
    .setAccentColor(Color.Info)
    .addTextDisplayComponents(
      text(
        `## ${rule ? title(rule) : "Rule"} · Last 7 days\n${dirty(editor) ? "Draft" : "Saved rule"} · No action taken\n${historyLine(editor)}\n-# Up to 5 recent matches`,
      ),
    );
  if (!examples.length) {
    panel.addTextDisplayComponents(
      text("No recent matches available in channels you can read."),
    );
  }
  for (const match of examples) {
    const { actions } = decide(settings, { [id]: match.score });
    const outcome =
      actions.length === 2
        ? "Would delete and time out"
        : actions[0]?.action === "delete"
          ? "Would delete"
          : actions[0]?.action === "timeout"
            ? "Would time out"
            : "Would flag for review";
    const target = match.deleted
      ? "Original deleted"
      : `[Open message](https://discord.com/channels/${settings.guildId}/${match.channelId}/${match.messageId})`;
    const body = match.excerpt?.replace(/\s+/g, " ").trim();
    const excerpt = body
      ? "> `" +
        Array.from(body).slice(0, 180).join("").replaceAll("`", "ʼ") +
        (Array.from(body).length > 180 ? "…" : "") +
        "`"
      : "Message text wasn’t saved.";
    panel
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(
          `**${percent(match.score)}** · ${outcome}\n${excerpt}\n-# ${match.flagged ? "Previously flagged" : "Previously unflagged"} · <#${match.channelId}> · ${target}`,
        ),
      );
  }
  return {
    flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] as const,
    components: [panel],
    allowedMentions: { parse: [] as [] },
  };
}

function editorView(
  panel: ContainerBuilder,
  settings: ActiveScreeningSettings,
  editor: RuleEditor,
  confirm: RulePanelState["confirm"],
  icons: StatusIcons,
  test?: TestResult,
) {
  const { policy, original } = editor;
  const r = rulesFor(settings).find((r) => r.id === policy.id);
  if (!r) {
    throw new Error("Missing screening rule");
  }
  const name = title(r);
  const t = policy.thresholds;
  if (confirm === "discard") {
    panel
      .addTextDisplayComponents(
        text(`## Discard changes?\nYour draft will be lost.`),
      )
      .addActionRowComponents(
        row(button("discard", "Discard changes", ButtonStyle.Danger)),
      );
    return;
  }
  if (confirm === "remove") {
    panel
      .addTextDisplayComponents(
        text(
          `## Remove rule?\nThis stops future checks for this rule. Previous reviews stay in <#${settings.logChannelId}>.`,
        ),
      )
      .addActionRowComponents(
        row(button("removeNow", "Remove rule", ButtonStyle.Danger)),
      );
    return;
  }
  if (confirm === "automation") {
    const consequences = [
      t.delete !== null && "• Delete the message",
      t.timeout !== null && "• Time out the member for 10 minutes",
    ].filter(Boolean);
    if (policy.prompt && original?.prompt !== policy.prompt) {
      consequences.unshift("**New wording**", quote(policy.prompt));
    }
    if (t.timeout !== null) {
      if (t.delete === null) {
        consequences.push("The message stays visible.");
      } else {
        consequences.push(
          t.delete > t.timeout
            ? "A timeout can leave the message visible."
            : t.delete === t.timeout
              ? "Both actions run together."
              : "Only stronger matches also trigger a timeout.",
        );
      }
    }
    panel
      .addTextDisplayComponents(
        text(
          `## Save automatic actions?\nFuture messages only\n${consequences.join("\n")}\n-# Actions are logged in <#${settings.logChannelId}>.`,
        ),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text("**Last 7 days**\n" + historyLine(editor)))
      .addActionRowComponents(
        row(button("commit", "Save automation", ButtonStyle.Danger)),
      );
    return;
  }
  const changed = dirty(editor);
  const description = policy.prompt
    ? quote(policy.prompt)
    : r.instructions.replace("`new_message.text`", "the message");
  panel
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          text(`-# AutoMod › Member screening\n## ${name}`),
        )
        .setButtonAccessory(button("close", "← All rules")),
    )
    .addTextDisplayComponents(
      text(
        changed
          ? `**Unsaved changes** · 5 min idle limit\n${description}`
          : description,
      ),
    )
    .addSeparatorComponents(divider());
  for (const k of actionKeys) {
    panel.addSectionComponents(actionSwitch(k, t[k] !== null, icons));
  }
  if (automated(t) && t.review === null) {
    panel.addTextDisplayComponents(
      text("-# Automatic actions still go to review."),
    );
  }
  if (test) {
    testView(panel, settings, test, editor);
  } else {
    const { checked, review } = editor.history;
    const active = actionKeys.some((k) => t[k] !== null);
    if (active && checked && (!original || original.prompt === policy.prompt)) {
      panel.addSeparatorComponents(divider());
      const preview = text(
        `**7-day preview**\n${review} of ${checked} would match`,
      );
      if (review) {
        panel.addSectionComponents(
          new SectionBuilder()
            .addTextDisplayComponents(preview)
            .setButtonAccessory(button("matches", "View matches")),
        );
      } else {
        panel.addTextDisplayComponents(preview);
      }
    } else if (!active) {
      panel.addTextDisplayComponents(text("This rule is off."));
    } else if (original) {
      panel.addTextDisplayComponents(
        text(
          original.prompt !== policy.prompt
            ? "Wording changed. Test a message to preview it."
            : "No scores in the last 7 days.",
        ),
      );
    }
  }
  panel.addSeparatorComponents(divider());
  const actions = [button("test", test ? "Test again" : "Test message")];
  const nav: ButtonBuilder[] = [];
  if (changed) {
    actions.push(
      button(
        "save",
        needsConfirmation(editor) ? "Check & save" : "Save changes",
        ButtonStyle.Primary,
      ),
    );
  }
  if (policy.prompt) {
    nav.push(button("wording", "Edit wording"));
  }
  if (original?.prompt && !changed) {
    nav.push(button("remove", "Remove rule"));
  }
  panel.addActionRowComponents(row(...actions));
  if (nav.length) {
    panel.addActionRowComponents(row(...nav));
  }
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

  const draft = editor && dirty(editor) ? "Draft test" : "Test";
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
    const triggered = matches
      .filter((m) => m.id === r.id)
      .map((m) => labels[m.action]);
    const reason = !keys.length
      ? "Off"
      : hit
        ? triggered.join(" + ") || "Review"
        : "No match";
    const single = !test.expanded && reviewed.length === 1 && hit;
    return [
      `**${title(r)}** · ${percent(score)}${single ? "" : " · " + reason}`,
    ];
  });
  panel
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `**${draft} · No action taken**\n${outcome}\n${lines.join("\n") || "No rules configured."}`,
      ),
    );
  panel.addActionRowComponents(
    row(
      button("scores", test.expanded ? "Summary" : "All scores"),
      button("clearTest", "Clear test"),
    ),
  );
}

export function rulesPanel(
  settings: ActiveScreeningSettings,
  state: RulePanelState = {},
  home: () => ContainerBuilder = () => new ContainerBuilder(),
  icons: StatusIcons = { on: "✅", off: "➖" },
) {
  const { editor, note, test, confirm, correction } = state;
  const nested = correction || confirm;
  const panel =
    !nested && !editor
      ? home()
      : new ContainerBuilder().setAccentColor(Color.Info);
  if (nested) {
    const rule = editor
      ? rulesFor(settings).find((r) => r.id === editor.policy.id)
      : undefined;
    const parent =
      confirm === "discard" ? "Keep editing" : rule ? "Edit rule" : "All rules";
    panel.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          text(
            `-# AutoMod › Member screening\n**${rule ? title(rule) : "New rule"}**`,
          ),
        )
        .setButtonAccessory(button("back", `← ${parent}`)),
    );
  }
  if (note) {
    panel.addTextDisplayComponents(text(note));
  }
  if (correction && confirm === "discard") {
    panel
      .addTextDisplayComponents(
        text(
          "## Discard your entries?\nThe name and wording you just entered will be lost.",
        ),
      )
      .addActionRowComponents(
        row(button("discard", "Discard entries", ButtonStyle.Danger)),
      );
  } else if (correction) {
    panel
      .addTextDisplayComponents(
        text(
          "## Check your rule\n" +
            correction.message +
            "\n-# Your entries are still here.",
        ),
      )
      .addActionRowComponents(
        row(button("retry", "Fix rule", ButtonStyle.Primary)),
      );
  } else if (editor) {
    editorView(panel, settings, editor, confirm, icons, test);
  } else {
    overview(panel, settings, test);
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
    field("name", "Rule name", 24, p?.name, "e.g. Promotions"),
    field(
      "prompt",
      "What should match?",
      400,
      p?.prompt,
      "Flag unsolicited ads. Allow recommendations when someone asks.",
    ).setDescription("Everyone in this channel can see your draft."),
  );
}
