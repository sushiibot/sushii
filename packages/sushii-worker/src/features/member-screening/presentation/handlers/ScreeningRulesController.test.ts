import { expect, mock, test } from "bun:test";
import { ContainerBuilder, MessageFlags } from "discord.js";
import pino from "pino";

import {
  type EditableRule,
  customRule,
  dirty,
  needsConfirmation,
  openRule,
  setAction,
  withRule,
} from "../../application/ScreeningRuleEditor";
import { decide, rulesFor, topRule } from "../../domain/rules";
import {
  type ScreeningPolicy,
  defaultScreeningSettings,
} from "../../domain/types";
import {
  matchExamples,
  ruleModal,
  rulesPanel,
  testModal,
} from "../views/ScreeningRulesPanel";
import {
  RULES_PREFIX,
  ScreeningRulesController,
} from "./ScreeningRulesController";

const settings = {
  ...defaultScreeningSettings("1"),
  enabled: true,
  logChannelId: "2",
};
const history = { checked: 0, review: 0, delete: 0, timeout: 0 };
function fields(
  name = "Horse insults",
  prompt = "A sexist comparison with a horse",
) {
  return { getTextInputValue: (id: string) => (id === "name" ? name : prompt) };
}
function valid(p: EditableRule | string | undefined) {
  if (!p || typeof p === "string") {
    throw new Error(p ?? "Missing rule");
  }
  return p;
}
test("automatic actions are explicit, bounded and independently reversible", () => {
  const scam = valid(openRule(settings, "scam"));
  expect(scam.thresholds).toEqual({ review: 0.7, delete: null, timeout: null });
  const deletion = setAction(
    settings,
    { policy: scam, history },
    "delete",
    true,
  );
  const both = setAction(
    settings,
    { policy: deletion, history },
    "timeout",
    true,
  );
  expect(both.thresholds).toEqual({ review: 0.7, delete: 0.9, timeout: 0.95 });
  const strict = { ...settings, reviewThreshold: 0.98 };
  expect(
    setAction(strict, { policy: scam, history }, "timeout", true).thresholds
      .timeout,
  ).toBe(0.98);
  const original = {
    ...both,
    thresholds: { ...both.thresholds, delete: 0.97 },
  };
  const off = setAction(
    settings,
    { original, policy: original, history },
    "delete",
    false,
  );
  expect(off.thresholds.delete).toBeNull();
  expect(
    setAction(settings, { original, policy: off, history }, "delete", true),
  ).toEqual(original);
});
test("wording edits preserve actions, isolate scores and restore the original ID on undo", () => {
  const original = valid(
    customRule(settings, undefined, "Horse insults", "No sexist comparisons"),
  );
  const saved = withRule(settings, { policy: original, history });
  const policy = setAction(
    saved,
    { policy: original, history },
    "delete",
    true,
  );
  const editor = { policy, original, history };
  expect(dirty(editor)).toBe(true);
  const renamed = valid(
    customRule(saved, editor, "New name", "No sexist comparisons"),
  );
  expect(renamed.id).toBe(original.id);
  const changed = valid(customRule(saved, editor, "New name", "Changed"));
  expect(changed.id).not.toBe(original.id);
  expect(changed.thresholds.delete).toBe(0.9);
  const updated = { ...editor, policy: changed };
  const confirmation = JSON.stringify(
    rulesPanel(withRule(saved, updated), {
      editor: updated,
      confirm: "automation",
    }),
  );
  expect(confirmation).toContain("New wording");
  expect(confirmation).toContain("> Changed");
  expect(confirmation).toContain("Past scores apply to the old wording");
  expect(
    valid(
      customRule(
        saved,
        { ...editor, policy: changed },
        "New name",
        "No sexist comparisons",
      ),
    ).id,
  ).toBe(original.id);
  expect(withRule(saved, { ...editor, policy: changed }).policies).toEqual([
    changed,
  ]);
  expect(topRule({ [policy.id]: 0.99, scam: 0.1 })).toBe(policy.id);
  expect(rulesFor(saved).at(-1)?.criteria.true.what).toBe(original.prompt);
  expect(ruleModal().toJSON().components).toHaveLength(2);
  expect(testModal().toJSON().components).toHaveLength(1);
});
test("each action runs once, ignores disabled rules and respects floors even on bad saved data", () => {
  const policies: ScreeningPolicy[] = [
    { id: "scam", action: "delete", threshold: 0.9 },
    { id: "promo", action: "delete", threshold: 0.9 },
    { id: "hate", action: "timeout", threshold: 0.1 },
    { id: "sale", action: "timeout", threshold: 1 },
  ];
  const saved = { ...settings, policies };
  expect(decide(saved, { sale: 1, hate: 0.94, scam: 0.89 })).toMatchObject({
    flagged: true,
    actions: [],
  });
  expect(decide(saved, { scam: 0.9, promo: 1, hate: 0.95 }).actions).toEqual([
    { id: "scam", action: "delete", threshold: 0.9 },
    { id: "hate", action: "timeout", threshold: 0.95 },
  ]);
});

test("panel previews, tests and saves a custom rule only on confirmation", async () => {
  const savePolicies = mock(
    async (_expected: unknown, _policies: ScreeningPolicy[]) => true,
  );
  const reserveTest = mock(async () => true);
  const classifyText = mock(
    async (_state: unknown, rules: ReturnType<typeof rulesFor>) => ({
      model: "mock",
      cost: 0,
      scores: { [rules.at(-1)?.id ?? "missing"]: 0.97 },
    }),
  );
  const handler = new ScreeningRulesController(
    { find: async () => settings },
    { savePolicies },
    {
      reserveTest,
      recentMatches: async () =>
        ["3", "4", "5"].map((channelId) => ({
          channelId,
          messageId: "90",
          flagged: true,
          deleted: false,
          score: 0.97,
          excerpt: "private excerpt " + channelId,
          reviewChannelId: channelId === "5" ? "6" : null,
        })),
      preview: async () => ({ checked: 3, review: 3, delete: 0, timeout: 0 }),
    },
    {
      classifyText,
      classifyImage: async () => {
        throw new Error("unexpected image");
      },
    },
    pino({ level: "silent" }),
  );
  const edits: string[] = [];
  const base = {
    member: { permissions: { has: () => true } },
    user: { id: "10" },
    guildId: "1",
    inCachedGuild: () => true,
    editReply: async (payload: unknown) => edits.push(JSON.stringify(payload)),
    update: async (payload: unknown) => edits.push(JSON.stringify(payload)),
    deferUpdate: async function (this: { deferred?: boolean }) {
      this.deferred = true;
    },
  };
  const back = mock(async () => undefined);
  const host = {
    ended: false,
    back,
    resetIdle: () => undefined,
    home: () => new ContainerBuilder(),
  };
  const rejected = mock(async (_payload: unknown) => undefined);
  const session = await handler.open("1", host);
  if (!session) throw new Error("Missing session");
  const click = (i: unknown) =>
    session.click(i as Parameters<typeof session.click>[0]);
  expect(session.atHome).toBe(true);
  expect(JSON.stringify(session.render())).toContain("Choose a rule");
  expect(JSON.stringify(session.render())).not.toContain("Only <@");
  await click({
    ...base,
    member: { permissions: { has: () => false } },
    reply: rejected,
  });
  expect(rejected.mock.calls[0][0]).toMatchObject({
    flags: MessageFlags.Ephemeral,
  });
  const button = (customId: string, values: unknown) => ({
    ...base,
    customId: RULES_PREFIX + customId,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    showModal: async () => undefined,
    awaitModalSubmit: async () => ({
      ...base,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: values,
      reply: rejected,
    }),
  });
  const select = (customId: string, value: string) =>
    click({
      ...button(customId, null),
      isStringSelectMenu: () => true,
      values: [value],
    });
  await select("rule", "scam");
  const before = edits.length;
  const examples = mock(async (_payload: unknown) => undefined);
  const viewMatches = (accessible: string[]) =>
    click({
      ...button("matches", null),
      reply: examples,
      member: {
        permissions: base.member.permissions,
        guild: { channels: { resolve: (id: string) => ({ id }) } },
        permissionsIn: ({ id }: { id: string }) => ({
          has: () => accessible.includes(id),
        }),
      },
    });
  await viewMatches(["3"]);
  expect(examples.mock.calls[0][0]).toMatchObject({
    flags: MessageFlags.Ephemeral,
  });
  await viewMatches(["2", "3", "5"]);
  const privateReply = examples.mock.calls[1][0];
  expect(privateReply).toMatchObject({
    flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral],
    allowedMentions: { parse: [] },
  });
  expect(JSON.stringify(privateReply)).toContain("private excerpt 3");
  expect(JSON.stringify(privateReply)).not.toContain("private excerpt 4");
  expect(JSON.stringify(privateReply)).not.toContain("private excerpt 5");
  expect(edits).toHaveLength(before);
  expect(JSON.stringify(session.render())).not.toContain("private excerpt");
  expect(classifyText).not.toHaveBeenCalled();
  await click(button("close", null));
  await click(button("add", fields("scam")));
  expect(edits.at(-1)).toContain("Fix rule");
  await click(button("back", null));
  expect(edits.at(-1)).toContain("Discard your entries?");
  await click(button("back", null));
  expect(edits.at(-1)).toContain("Fix rule");
  await click(button("retry", fields()));
  expect(edits.at(-1)).toContain("➖ **Delete message**");
  await select("delete", "90");
  expect(edits.at(-1)).toContain("➖ **Delete message**");
  await click(button("enable:delete", null));
  await click(button("enable:timeout", null));
  expect(edits.at(-1)).toContain("Unsaved changes");
  await click(button("close", null));
  expect(edits.at(-1)).toContain("Discard changes?");
  await click(button("back", null));
  expect(edits.at(-1)).toContain("✅ **Delete message**");
  expect(classifyText).not.toHaveBeenCalled();
  expect(reserveTest).not.toHaveBeenCalled();
  await click(button("test", { getTextInputValue: () => "A sample message" }));
  expect(edits.at(-1)).toContain("Would delete and time out");
  expect(edits.at(-1)).not.toContain("A sample message");
  expect(edits.at(-1)).toContain("Draft test · No action taken");
  expect(edits.at(-1)).toContain("✅ **Delete message**");
  expect(edits.at(-1)).toContain("← All rules");
  await click(button("disable:timeout", null));
  expect(edits.at(-1)).toContain("Would delete the message");
  expect(edits.at(-1)).not.toContain("Would delete and time out");
  await click(button("enable:timeout", null));
  expect(edits.at(-1)).toContain("Would delete and time out");
  expect(classifyText).toHaveBeenCalledTimes(1);
  expect(edits.at(-1)).not.toContain("Self-promotion");
  await click(button("save", null));
  expect(edits.at(-1)).toContain("← Edit rule");
  expect(edits.at(-1)).toContain("**Horse insults**");
  await click(button("back", null));
  expect(edits.at(-1)).toContain("Would delete and time out");
  await click(button("scores", null));
  expect(edits.at(-1)).toContain("Self-promotion");
  expect(classifyText).toHaveBeenCalledTimes(1);
  expect(savePolicies).not.toHaveBeenCalled();
  reserveTest.mockResolvedValue(false);
  await click(button("test", { getTextInputValue: () => "another message" }));
  expect(classifyText).toHaveBeenCalledTimes(1);
  expect(rejected.mock.calls.at(-1)?.[0]).toMatchObject({
    content: expect.stringContaining("Wait 15 seconds"),
    flags: MessageFlags.Ephemeral,
  });
  expect(edits.at(-1)).toContain("Would delete");
  await click(button("clearTest", null));
  expect(edits.at(-1)).not.toContain("Would delete");
  expect(edits.at(-1)).toContain("Unsaved changes");
  await click(button("save", null));
  expect(edits.at(-1)).toContain("Save automatic actions?");
  expect(edits.at(-1)).toContain(
    "Only stronger matches also trigger a timeout.",
  );
  expect(savePolicies).not.toHaveBeenCalled();
  await click(button("back", null));
  await click(button("commit", null));
  expect(savePolicies).not.toHaveBeenCalled();
  await click(button("save", null));
  await click(button("commit", null));
  expect(savePolicies).toHaveBeenCalledWith(settings, [
    expect.objectContaining({
      thresholds: { review: 0.7, delete: 0.9, timeout: 0.95 },
    }),
  ]);

  const id = savePolicies.mock.calls[0][1][0].id;
  await select("rule", id);
  await click(button("remove", null));
  expect(edits.at(-1)).toContain("Remove rule?");
  await click(button("removeNow", null));
  expect(savePolicies.mock.calls[1][1]).toEqual([]);
  expect(session.atHome).toBe(true);
  expect(edits.at(-1)).toContain("Choose a rule");
});

test("one rule escalates at each inclusive boundary", () => {
  const saved = {
    ...settings,
    policies: [
      {
        id: "scam" as const,
        thresholds: { review: 0.75, delete: 0.9, timeout: 0.95 },
      },
    ],
  };
  const check = (score: number) => decide(saved, { scam: score });
  expect(check(0.74).flagged).toBe(false);
  expect(check(0.75)).toMatchObject({ flagged: true, actions: [] });
  expect(check(0.9).actions.map((a) => a.action)).toEqual(["delete"]);
  expect(check(0.95).actions.map((a) => a.action)).toEqual([
    "delete",
    "timeout",
  ]);
  saved.policies[0].thresholds.review = 0.98;
  expect(check(0.95).flagged).toBe(true);
});
test("standalone review, delete and timeout can be disabled independently", () => {
  const run = (deletion: boolean, timeout: boolean) => {
    let policy = valid(openRule(settings, "scam"));
    policy = setAction(settings, { policy, history }, "review", false);
    policy = setAction(settings, { policy, history }, "delete", deletion);
    policy = setAction(settings, { policy, history }, "timeout", timeout);
    return decide({ ...settings, policies: [policy] }, { scam: 1 });
  };
  expect(run(false, false).flagged).toBe(false);
  expect(run(false, true).actions.map((a) => a.action)).toEqual(["timeout"]);
  expect(run(true, false).actions.map((a) => a.action)).toEqual(["delete"]);
});
test("mobile overview explains enforcement without repeating every setting", () => {
  const panel = rulesPanel(settings).components[0].toJSON();
  const content = panel.components
    .flatMap((c) => ("content" in c ? [c.content] : []))
    .join("\n");
  expect(JSON.stringify(panel)).not.toContain("%");
  expect(content).toContain("Review only");
  expect(content).not.toContain("Screening rules");
  expect(content.length).toBeLessThan(200);
  expect(panel.components).toHaveLength(4);
});
test("near misses show the score only and stale scores never trigger disabled rules", () => {
  const policy = valid(openRule(settings, "scam"));
  const test = { sample: "Sample", scores: { scam: 0.69 }, expanded: false };
  const detail = rulesPanel(settings, { editor: { policy, history }, test });
  expect(JSON.stringify(detail)).toContain("69%");
  expect(JSON.stringify(detail)).not.toContain("70%");
  const off = setAction(settings, { policy, history }, "review", false);
  expect(
    JSON.stringify(rulesPanel({ ...settings, policies: [off] }, { test })),
  ).toContain("Off");
});
test("new rules use a neutral example and disclose draft visibility", () => {
  const form = JSON.stringify(ruleModal().toJSON());
  expect(form).toContain("Promotions");
  expect(form).toContain("Flag unsolicited ads.");
  expect(form).toContain("Everyone in this channel");
});
test("invalid input can be corrected without retyping the prompt", () => {
  const modal = ruleModal(undefined, {
    name: "Example",
    prompt: "Keep these words",
  }).toJSON();
  expect(JSON.stringify(modal)).toContain("Keep these words");
});

test("confirmation explains when a timeout leaves the message visible", () => {
  const original = valid(openRule(settings, "scam"));
  const timeout = setAction(
    settings,
    { policy: original, history },
    "timeout",
    true,
  );
  function confirm(policy: EditableRule) {
    const editor = { original, policy, history };
    return JSON.stringify(
      rulesPanel(withRule(settings, editor), { editor, confirm: "automation" }),
    );
  }
  expect(confirm(timeout)).toContain("The message stays visible.");
  const both = confirm({
    ...timeout,
    thresholds: { ...timeout.thresholds, delete: 1 },
  });
  expect(both).toContain("A timeout can leave the message visible.");
  expect(both).not.toContain("%");
});
test("editor has one switch per action and no threshold controls", () => {
  const policy = valid(openRule(settings, "scam"));
  const panel = JSON.stringify(
    rulesPanel(settings, { editor: { original: policy, policy, history } }),
  );
  expect(panel).toContain("disable:review");
  expect(panel).toContain("enable:delete");
  expect(panel).toContain("enable:timeout");
  expect(panel).not.toContain("%");
  expect(panel).not.toContain("options");
});
test("rule edits keep the same accent and show each action state beside its name", () => {
  const original = valid(openRule(settings, "scam"));
  const policy = setAction(
    settings,
    { policy: original, history },
    "delete",
    true,
  );
  const editor = { original, policy, history };
  const render = (current: typeof editor) =>
    rulesPanel(withRule(settings, current), { editor: current }, undefined, {
      on: "✅",
      off: "➖",
    }).components[0].toJSON();
  const saved = render({ ...editor, policy: original });
  const draft = render(editor);
  expect(draft.accent_color).toBe(saved.accent_color);
  expect(JSON.stringify(saved)).toContain("➖ **Delete message**");
  expect(JSON.stringify(draft)).toContain("✅ **Delete message**");
  expect(JSON.stringify(draft)).toContain("➖ **Timeout (10 min)**");
  expect(JSON.stringify(draft)).toContain("AutoMod › Member screening");
});

test("adding automation needs confirmation and disabling it does not", () => {
  const original = valid(openRule(settings, "scam"));
  const both = setAction(
    settings,
    { policy: original, history },
    "delete",
    true,
  );
  expect(needsConfirmation({ original, policy: both, history })).toBe(true);
  expect(needsConfirmation({ original: both, policy: original, history })).toBe(
    false,
  );
});

test("seven-day projection explains the sample and separates overlapping actions", () => {
  const original = valid(openRule(settings, "scam"));
  const policy = {
    ...original,
    thresholds: { review: 0.7, delete: 0.9, timeout: 0.95 },
  };
  const editor = {
    original,
    policy,
    history: { checked: 124, review: 8, delete: 4, timeout: 2 },
  };
  const current = withRule(settings, editor);
  const summary = JSON.stringify(rulesPanel(current, { editor }));
  expect(summary).toContain("8 of 124 would match");
  expect(summary).toContain("View matches");
  expect(summary).not.toContain("previously scored messages");
  for (const view of [
    rulesPanel(current, { editor, confirm: "automation" }),
    matchExamples(current, editor, []),
  ]) {
    const text = view.components[0]
      .toJSON()
      .components.flatMap((c) => ("content" in c ? [c.content] : []))
      .join("\n");
    expect(text).toContain("124 previously scored messages");
    expect(text).toContain(
      "• Flagged **8** for review\n• Deleted **4** messages\n• Applied **2** timeouts",
    );
    expect(text).toContain("One message can count toward multiple actions.");
  }
});
