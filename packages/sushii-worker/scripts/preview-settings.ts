// Run from sushii-worker: bun scripts/preview-settings.ts > /tmp/settings.json
// Insert stdout into the Discord flow template's #flow-spec. No network, DB or model calls.
import { MessageFlags, type ModalBuilder } from "discord.js";

import { buildFeedbackPanelButton } from "@/features/feedback/presentation/views/FeedbackButton";
import {
  type ChannelHealth,
  computeSettingsStatus,
} from "@/features/guild-settings/application/SettingsStatus";
import {
  type ModalContext,
  buildSettingsModal,
} from "@/features/guild-settings/presentation/modals/settingsModals";
import {
  AUTOMOD_FEATURES,
  type AutomodFeature,
  SETTINGS_EDIT_TARGETS,
  SETTINGS_TABS,
  type SettingsTab,
} from "@/features/guild-settings/presentation/session/settingsIds";
import {
  PANEL_EMOJI_NAMES,
  type PanelEmojis,
  buildSettingsPanel,
  tabRow,
} from "@/features/guild-settings/presentation/views/panel/SettingsPanel";
import { statusIcon } from "@/features/guild-settings/presentation/views/panel/panelParts";
import {
  type RuleEditor,
  customRule,
  openRule,
  setAction,
  withRule,
} from "@/features/member-screening/application/ScreeningRuleEditor";
import {
  type ActiveScreeningSettings,
  SCREENING_RULE_IDS,
  defaultScreeningSettings,
} from "@/features/member-screening/domain/types";
import {
  type RulePanelState,
  matchExamples,
  ruleModal,
  rulesPanel,
  testModal,
} from "@/features/member-screening/presentation/views/ScreeningRulesPanel";
import { buildInternalErrorContainer } from "@/interactions/responses/error";
import { GuildConfig } from "@/shared/domain/entities/GuildConfig";

const guild = "1029384756102938000";
const invoker = { id: "150443906511667200", name: "sana" };
const channels: Record<string, string> = {};
function channel(name: string) {
  const id = String(
    1029384756102938400n + BigInt(Object.keys(channels).length),
  );
  channels[id] = name;
  return id;
}
const mod = channel("mod-log"),
  member = channel("member-log"),
  message = channel("message-log"),
  reaction = channel("reaction-log"),
  updates = channel("server-updates"),
  review = channel("mod-review"),
  alerts = channel("alerts"),
  welcome = channel("welcome");
const ignored = Array.from({ length: 25 }, (_, i) =>
  channel("off-topic-" + (i + 1)),
);
const roles = Object.fromEntries(
  ["Moderators", "Community team", "Event hosts"].map((name, i) => [
    String(1029384756102938475n + BigInt(i)),
    { name, color: 0x55b4d8 },
  ]),
);
const now = "2026-12-18T12:00:00Z";
const cases = [
  "Configured",
  "New server",
  "Needs attention",
  "Long content",
  "Expired",
] as const;
type Scenario = (typeof cases)[number];

function context(scenario: Scenario): ModalContext {
  const config = GuildConfig.createDefault(guild);
  const active = scenario !== "New server";
  const broken = scenario === "Needs attention";
  const long = scenario === "Long content";
  const copy =
    "Please read the rules before posting again. Contact the moderation team if you have questions.";
  if (active) {
    Object.assign(config.loggingSettings, {
      modLogChannel: mod,
      memberLogChannel: member,
      messageLogChannel: message,
      reactionLogChannel: reaction,
      reactionLogEnabled: false,
      sushiiNotificationsChannel: updates,
    });
    Object.assign(config.moderationSettings, {
      timeoutDmText: long ? copy.repeat(10) : copy,
      timeoutNativeDmEnabled: true,
      timeoutCommandDmEnabled: !broken,
      banDmText: "Appeal at https://example.org/appeals",
      lookupDetailsOptIn: true,
      automodScamImageEnabled: true,
      automodSpamEnabled: true,
      automodExemptRoleIds: Object.keys(roles),
      automodAlertsChannelId: alerts,
    });
    Object.assign(config.messageSettings, {
      messageChannel: welcome,
      joinMessageEnabled: true,
      joinMessage:
        "Welcome <mention> to **<server>**! You're member #<member_number>.\n" +
        (long ? copy.repeat(10) : "Choose your roles and introduce yourself."),
      leaveMessage: "<username> has left the server.",
      leaveMessageEnabled: long,
    });
  }
  const screening = {
    enabled: active,
    logChannelId: active ? review : null,
    checkAvatars: !long,
  };
  const ipGrabbers: ModalContext["ipGrabbers"] = {
    ruleId: active ? "300000000000000101" : null,
    ruleName: active ? "Block suspicious links" : null,
    providers: active ? ["grabify", "iplogger"] : [],
    keywordCount: active ? 25 : 0,
    lastSyncedAt: active ? new Date("2026-12-18T09:00:00Z") : null,
    problem: broken ? "rule_full" : null,
    rules: [
      {
        id: "300000000000000101",
        name: "Block suspicious links",
        keywordCount: 167,
      },
      { id: "300000000000000102", name: "Spam", keywordCount: 21 },
    ],
    rulesError: null,
  };
  const channelHealth = new Map<string, ChannelHealth>();
  if (broken) {
    for (const id of [mod, welcome, review]) {
      channelHealth.set(id, {
        kind: "missing_permissions",
        permissions: ["Send Messages", "Embed Links"],
      });
    }
    for (const id of [message, alerts]) {
      channelHealth.set(id, { kind: "missing_channel" });
    }
  }
  const ignoredChannelIds = ignored.slice(0, long ? 25 : active ? 2 : 0);
  return {
    config,
    screening,
    ipGrabbers,
    status: computeSettingsStatus({
      config,
      screening,
      ipGrabbers,
      channelHealth,
    }),
    sushiiUpdatesAvailable: active,
    ignoredChannelIds,
    prefilledIgnoredChannelIds: ignoredChannelIds,
    prefilledExemptRoleIds: config.moderationSettings.automodExemptRoleIds,
  };
}

// Synthetic IDs map to the same local emoji exports the worker loads.
const emojiFiles = Object.fromEntries(
  [...PANEL_EMOJI_NAMES, "message"].map((name, i) => [
    String(1400000000000000001n + BigInt(i)),
    name,
  ]),
);
const emojis = Object.fromEntries(
  Object.entries(emojiFiles).map(([id, name]) => [name, `<:${name}:${id}>`]),
) as PanelEmojis & { message: string };

function panel(
  tab: SettingsTab,
  scenario: Scenario,
  automodFeature?: AutomodFeature,
  hideOptional = false,
) {
  const ctx = context(scenario);
  if (hideOptional) {
    ctx.screening = null;
    ctx.ipGrabbers = null;
    ctx.status = computeSettingsStatus({ ...ctx, channelHealth: new Map() });
  }
  return buildSettingsPanel(
    {
      ...ctx,
      tab,
      automodFeature,
      expired: scenario === "Expired",
      emojis,
      preview: {
        userId: invoker.id,
        username: invoker.name,
        guildName: "ONCE Lounge",
        memberCount: 48213,
      },
    },
    buildFeedbackPanelButton(`settings.${tab}`, emojis.message),
  );
}
function messageBody(data: ReturnType<typeof rulesPanel>) {
  return {
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: data.allowedMentions,
    components: data.components.map((c) => c.toJSON()),
  };
}
const screening: ActiveScreeningSettings = {
  ...defaultScreeningSettings(guild),
  enabled: true,
  logChannelId: review,
};
const thresholds = { review: 0.7, delete: 0.9, timeout: 0.95 };
const custom = {
  id: "c_407fa75a33932ec1",
  name: "Fake staff",
  prompt:
    "Flag impersonation of server staff to solicit payments. Allow reports of impersonation.",
  thresholds,
} as const;
const configured = { ...screening, policies: [custom] };
const full = {
  ...screening,
  rules: [...SCREENING_RULE_IDS],
  policies: Array.from({ length: 5 }, (_, i) => ({
    ...custom,
    id: `c_407fa75a33932ec${i}` as const,
    name: "Suspicious invite rule " + (i + 1),
    prompt: custom.prompt.repeat(5).slice(0, 400),
  })),
} satisfies ActiveScreeningSettings;
function ruleBody(
  state: RulePanelState,
  settings: ActiveScreeningSettings = configured,
  scenario: Scenario = "Configured",
) {
  return messageBody(
    rulesPanel(
      state.editor ? withRule(settings, state.editor) : settings,
      state,
      () => panel("automod", scenario, "screening").components[0],
      () => tabRow("automod", emojis, false, true),
      { on: statusIcon(emojis, "on"), off: statusIcon(emojis, "off") },
    ),
  );
}
const base = "features/guild-settings/presentation/";
const ruleSource =
  "features/member-screening/presentation/views/ScreeningRulesPanel.ts";
const screens = (tab: SettingsTab, feature?: AutomodFeature) => {
  const variants: {
    label: string;
    fixture: string;
    payload: ReturnType<typeof messageBody>;
  }[] = cases.map((label) => ({
    label,
    fixture: label,
    payload:
      feature === "screening" && label !== "Expired" && label !== "New server"
        ? ruleBody({}, label === "Long content" ? full : configured, label)
        : messageBody(panel(tab, label, feature)),
  }));
  if (!feature && ["automod", "overview"].includes(tab)) {
    variants.push({
      label: "Optional features hidden",
      fixture: "No screening or IP grabber integration",
      payload: messageBody(panel(tab, "Configured", undefined, true)),
    });
  }
  if (feature === "screening") {
    variants.push(
      {
        label: "Review only",
        fixture: "Default rules",
        payload: ruleBody({}, screening),
      },
      {
        label: "All off",
        fixture: "No rules active",
        payload: ruleBody({}, { ...screening, rules: [] }),
      },
    );
  }
  return {
    id: feature ?? tab,
    label: feature ?? tab,
    source:
      base +
      "views/panel/SettingsPanel.ts" +
      (feature === "screening" ? " + " + ruleSource : ""),
    provenance: "executed",
    endpoint: tab === "overview" ? "reply" : "update",
    invoked: "/settings",
    variants,
  };
};
const modalBody = (builder: ModalBuilder) => ({
  type: 9,
  data: builder.toJSON(),
});
const modals = SETTINGS_EDIT_TARGETS.map((target) => ({
  id: "edit-" + target,
  label: target,
  source: base + "modals/settingsModals.ts",
  respondsTo: "component",
  provenance: "executed",
  variants: cases
    .filter((label) => label !== "Expired")
    .map((label) => ({
      label,
      fixture: label,
      payload: modalBody(buildSettingsModal(target, context(label))),
    })),
}));
const history = { checked: 124, review: 8, delete: 4, timeout: 2 };
const empty = { checked: 0, review: 0, delete: 0, timeout: 0 };
const scam = openRule(configured, "scam");
if (!scam) {
  throw new Error("Missing scam rule");
}
const builtin = {
  original: scam,
  policy: scam,
  history: { ...history, delete: 0, timeout: 0 },
};
const deletion = {
  ...builtin,
  policy: setAction(configured, builtin, "delete", true),
  history: { ...history, timeout: 0 },
};
const draft = {
  ...deletion,
  policy: setAction(configured, deletion, "timeout", true),
  history,
};
const saved = { original: custom, policy: custom, history };
const newRule = customRule(
  configured,
  undefined,
  "Ticket spam",
  "Flag repeated offers for concert tickets. Allow genuine requests for ticket advice.",
);
if (typeof newRule === "string") {
  throw new Error(newRule);
}
const fresh: RuleEditor = { policy: newRule, history: empty };
const test = {
  sample: "Message from staff",
  scores: { scam: 0.97, promo: 0.12, [custom.id]: 0.94 },
  expanded: false,
};
const duplicate = customRule(configured, undefined, custom.name, custom.prompt);
if (typeof duplicate !== "string") {
  throw new Error("Expected duplicate name");
}
const correction = {
  message: duplicate,
  values: { name: custom.name, prompt: custom.prompt },
};
function rule(
  id: string,
  label: string,
  state: RulePanelState,
  settings: ActiveScreeningSettings = configured,
) {
  return {
    id,
    label,
    source: ruleSource,
    endpoint: "update",
    provenance: "executed",
    payload: ruleBody(state, settings),
  };
}
function modal(id: string, label: string, builder: ModalBuilder) {
  return {
    id,
    label,
    source: ruleSource,
    respondsTo: "component",
    provenance: "executed",
    payload: modalBody(builder),
  };
}
const timeout = {
  ...builtin,
  policy: setAction(configured, builtin, "timeout", true),
  history: { ...history, delete: 0 },
};
const longest = openRule(full, full.policies[0].id);
if (!longest) {
  throw new Error("Missing custom rule");
}
const edited = customRule(
  configured,
  saved,
  custom.name,
  "Flag requests for payment from purported moderators. Exclude staff fundraising announcements.",
);
if (typeof edited === "string") {
  throw new Error(edited);
}
const examples = matchExamples(withRule(configured, draft), draft, [
  {
    channelId: welcome,
    messageId: "300000000000000099",
    deleted: false,
    flagged: true,
    score: 0.97,
    excerpt: "You won a free membership! Send me your login code to claim it.",
  },
  {
    channelId: welcome,
    messageId: "300000000000000098",
    deleted: true,
    flagged: true,
    score: 0.93,
    excerpt: "I can double your credits. Just send me a gift card first.",
  },
  {
    channelId: welcome,
    messageId: "300000000000000097",
    deleted: false,
    flagged: false,
    score: 0.76,
    excerpt: null,
  },
]);
const sections = [
  {
    label: "Settings",
    kind: "grid",
    items: SETTINGS_TABS.map((tab) => screens(tab)),
  },
  {
    label: "AutoMod features",
    kind: "grid",
    items: AUTOMOD_FEATURES.map((feature) => screens("automod", feature)),
  },
  {
    label: "Configure a rule",
    kind: "flow",
    items: [
      rule("builtin", "Built-in rule", { editor: builtin }),
      { arrow: "Enable deletion" },
      rule("deletion", "Delete messages", { editor: deletion }),
      { arrow: "Enable timeout" },
      rule("draft", "Draft", { editor: draft }),
      { arrow: "Test message" },
      modal("test", "Sample message", testModal()),
      { arrow: "Submit" },
      rule("result", "Test result", { editor: draft, test }),
      { arrow: "Check & save" },
      rule("confirm", "Confirm automation", {
        editor: draft,
        confirm: "automation",
      }),
      { arrow: "Save" },
      rule(
        "saved",
        "Changes saved",
        { note: "Changes saved for future messages." },
        withRule(configured, draft),
      ),
    ],
  },
  {
    label: "Custom rules",
    kind: "grid",
    items: [
      modal("new", "New rule", ruleModal()),
      rule("fresh", "New draft", { editor: fresh }),
      rule("custom", "Saved rule", { editor: saved }),
      rule(
        "longest",
        "Max-length custom rule",
        {
          editor: { policy: longest, original: longest, history },
          test: { ...test, expanded: true },
        },
        full,
      ),
      rule("changed", "Confirm new wording", {
        editor: { ...saved, policy: edited, history: empty },
        confirm: "automation",
      }),
      rule("timeout", "Timeout without deletion", {
        editor: timeout,
        confirm: "automation",
      }),
      modal("wording", "Edit wording", ruleModal(saved)),
      rule("remove", "Remove rule", { editor: saved, confirm: "remove" }),
      rule("discard", "Discard changes", { editor: draft, confirm: "discard" }),
      rule("invalid", "Duplicate name", { correction }),
      modal(
        "retry",
        "Correct entries",
        ruleModal(undefined, correction.values),
      ),
      rule("discard-invalid", "Discard entries", {
        correction,
        confirm: "discard",
      }),
    ],
  },
  {
    label: "Sample checks",
    kind: "grid",
    items: [
      {
        id: "matches",
        label: "Private matches",
        source: ruleSource,
        provenance: "executed",
        endpoint: "reply",
        respondsTo: "component",
        payload: {
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          allowed_mentions: examples.allowedMentions,
          components: examples.components.map((c) => c.toJSON()),
        },
      },
      rule("summary", "All rules", { test }),
      rule("expanded", "Expanded scores", {
        editor: draft,
        test: { ...test, expanded: true },
      }),
      rule("miss", "No match", {
        editor: draft,
        test: { ...test, scores: { scam: 0.11 } },
      }),
      rule("flag", "Review only", {
        editor: draft,
        test: { ...test, scores: { scam: 0.75 } },
      }),
      rule("test-delete", "Delete only", {
        editor: draft,
        test: { ...test, scores: { scam: 0.93 } },
      }),
      rule("test-timeout", "Timeout only", {
        editor: timeout,
        test: { ...test, scores: { scam: 0.99 } },
      }),
      modal("again", "Test again", testModal(test.sample)),
    ],
  },
  { label: "Settings forms", kind: "grid", items: modals },
  {
    label: "Recovery",
    kind: "grid",
    items: [
      {
        id: "internal-error",
        label: "Private error",
        source: "interactions/responses/error.ts",
        provenance: "executed",
        endpoint: "reply",
        respondsTo: "component",
        payload: {
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          allowed_mentions: { parse: [] },
          components: [
            buildInternalErrorContainer(
              invoker.id,
              "d26c304060084656ac5db26b97235ddd",
            ).toJSON(),
          ],
        },
      },
    ],
  },
];
await Bun.write(
  process.argv[2] ?? Bun.stdout,
  JSON.stringify({
    title: "Server settings",
    feature: "settings",
    command: "/settings",
    description:
      "Executed Discord builders with local sample settings, local app icons and simulated scores.",
    now,
    app: { name: "sushii staging" },
    invoker,
    emojiFiles,
    mentions: { users: { [invoker.id]: invoker.name }, channels, roles },
    sections,
  }),
);
