import { expect, mock, test } from "bun:test";
import { type ButtonInteraction, MessageFlags } from "discord.js";
import pino from "pino";

import {
  type EditableRule,
  changeThreshold,
  customRule,
  dirty,
  openRule,
  withRule,
} from "../../application/ScreeningRuleEditor";
import { decide, rulesFor, topRule } from "../../domain/rules";
import {
  type ScreeningPolicy,
  defaultScreeningSettings,
} from "../../domain/types";
import { ruleModal, rulesPanel, testModal } from "../views/ScreeningRulesPanel";
import { ScreeningRulesButtonHandler } from "./ScreeningRulesButtonHandler";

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
  for (const [action, threshold] of [
    ["timeout", "ban"],
    ["delete", "89"],
    ["timeout", "94"],
    ["timeout", "101"],
    ["review", "69"],
    ["delete", ""],
  ] as const) {
    expect(typeof changeThreshold(settings, scam, action, threshold)).toBe(
      "string",
    );
  }
  const deletion = valid(changeThreshold(settings, scam, "delete", "90"));
  const both = valid(changeThreshold(settings, deletion, "timeout", "95"));
  expect(both.thresholds).toEqual({ review: 0.7, delete: 0.9, timeout: 0.95 });
  const timeout = valid(changeThreshold(settings, both, "delete", "off"));
  expect(timeout.thresholds).toEqual({
    review: 0.7,
    delete: null,
    timeout: 0.95,
  });
  expect(valid(changeThreshold(settings, timeout, "timeout", "off"))).toEqual(
    scam,
  );
  expect(
    valid(changeThreshold(settings, scam, "review", "78%")).thresholds.review,
  ).toBe(0.78);
  expect(
    typeof changeThreshold(
      { ...settings, reviewThreshold: 0.98 },
      scam,
      "timeout",
      "97",
    ),
  ).toBe("string");
});
test("wording edits preserve actions, isolate scores and restore the original ID on undo", () => {
  const original = valid(
    customRule(settings, undefined, "Horse insults", "No sexist comparisons"),
  );
  const saved = withRule(settings, { policy: original, history });
  const policy = valid(changeThreshold(saved, original, "delete", "90"));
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
  const handler = new ScreeningRulesButtonHandler(
    { find: async () => settings },
    { savePolicies },
    {
      reserveTest,
      preview: async () => ({ checked: 0, review: 0, delete: 0, timeout: 0 }),
    },
    {
      classifyText,
      classifyImage: async () => {
        throw new Error("unexpected image");
      },
    },
    pino({ level: "silent" }),
  );
  let click!: (i: unknown) => Promise<void>;
  const collector = {
    on: (event: string, fn: typeof click) => {
      if (event === "collect") {
        click = fn;
      }
    },
  };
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
  const message = { interactionMetadata: { user: base.user } };
  const rejected = mock(async (_payload: unknown) => undefined);
  await handler.handleInteraction({
    ...base,
    message,
    user: { id: "11" },
    reply: rejected,
  } as unknown as ButtonInteraction);
  expect(rejected.mock.calls[0][0]).toMatchObject({
    flags: MessageFlags.Ephemeral,
  });
  let filter!: (i: unknown) => Promise<boolean>;
  const open = mock(async (_payload: unknown) => ({
    resource: {
      message: {
        createMessageComponentCollector: (options: {
          filter: typeof filter;
        }) => {
          filter = options.filter;
          return collector;
        },
      },
    },
  }));
  await handler.handleInteraction({
    ...base,
    message,
    reply: open,
  } as unknown as ButtonInteraction);
  expect(open.mock.calls[0][0]).toMatchObject({
    flags: MessageFlags.IsComponentsV2,
  });
  expect(JSON.stringify(open.mock.calls[0][0])).toContain("Only <@10>");
  expect(await filter({ ...base, user: { id: "11" }, reply: rejected })).toBe(
    false,
  );
  expect(rejected).toHaveBeenCalledTimes(2);
  expect(await filter(base)).toBe(true);
  const button = (customId: string, values: unknown) => ({
    ...base,
    customId,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    showModal: async () => undefined,
    awaitModalSubmit: async () => ({
      ...base,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      fields: values,
    }),
  });
  const select = (customId: string, value: string) =>
    click({
      ...button(customId, null),
      isStringSelectMenu: () => true,
      values: [value],
    });
  await click(button("add", fields("scam")));
  expect(edits.at(-1)).toContain("Fix rule");
  await click(button("retry", fields()));
  expect(edits.at(-1)).toContain("Delete · Off");
  await select("delete", "90");
  await select("timeout", "95");
  expect(edits.at(-1)).toContain("Unsaved changes");
  await click(button("test", { getTextInputValue: () => "A sample message" }));
  expect(edits.at(-1)).toContain("Would delete and time out");
  expect(edits.at(-1)).not.toContain("A sample message");
  expect(edits.at(-1)).toContain("Includes your unsaved changes");
  expect(edits.at(-1)).not.toContain("Self-promotion");
  await click(button("scores", null));
  expect(edits.at(-1)).toContain("Self-promotion");
  expect(classifyText).toHaveBeenCalledTimes(1);
  expect(savePolicies).not.toHaveBeenCalled();
  reserveTest.mockResolvedValue(false);
  await click(button("test", { getTextInputValue: () => "another message" }));
  expect(classifyText).toHaveBeenCalledTimes(1);
  expect(edits.at(-1)).toContain("Wait 15 seconds");
  expect(edits.at(-1)).not.toContain("Would delete");
  expect(edits.at(-1)).toContain("Unsaved changes");
  await click(button("save", null));
  expect(edits.at(-1)).toContain("Save automatic actions?");
  expect(edits.at(-1)).toContain("At 95%+ both actions run.");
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
  expect(edits.at(-1)).toContain("Remove Horse insults?");
  await click(button("removeNow", null));
  expect(savePolicies.mock.calls[1][1]).toEqual([]);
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
  const run = (deletion: string, timeout: string) => {
    let p = valid(openRule(settings, "scam"));
    p = valid(changeThreshold(settings, p, "review", "off"));
    p = valid(changeThreshold(settings, p, "delete", deletion));
    p = valid(changeThreshold(settings, p, "timeout", timeout));
    return decide({ ...settings, policies: [p] }, { scam: 1 });
  };
  expect(run("off", "off").flagged).toBe(false);
  expect(run("off", "95").actions.map((a) => a.action)).toEqual(["timeout"]);
  expect(run("90", "off").actions.map((a) => a.action)).toEqual(["delete"]);
});
test("mobile overview explains enforcement without repeating every setting", () => {
  const panel = rulesPanel(settings).components[0].toJSON();
  const content = panel.components
    .flatMap((c) => ("content" in c ? [c.content] : []))
    .join("\n");
  expect(content.match(/70%/g)).toHaveLength(1);
  expect(content).toContain("Review only");
  expect(content).toContain("No automatic actions");
  expect(content.length).toBeLessThan(200);
  expect(panel.components).toHaveLength(3);
});
test("near misses show the next threshold and stale scores never trigger disabled rules", () => {
  const policy = valid(openRule(settings, "scam"));
  const test = { sample: "Sample", scores: { scam: 0.69 }, expanded: false };
  const detail = rulesPanel(settings, { editor: { policy, history }, test });
  expect(JSON.stringify(detail)).toContain("Review at 70%");
  const off = valid(changeThreshold(settings, policy, "review", "off"));
  expect(
    JSON.stringify(rulesPanel({ ...settings, policies: [off] }, { test })),
  ).toContain("Off");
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
  const timeout = valid(changeThreshold(settings, original, "timeout", "95"));
  function confirm(policy: EditableRule) {
    const editor = { original, policy, history };
    return JSON.stringify(
      rulesPanel(withRule(settings, editor), { editor, confirm: "automation" }),
    );
  }
  expect(confirm(timeout)).toContain("The message stays visible.");
  const both = confirm(
    valid(changeThreshold(settings, timeout, "delete", "100")),
  );
  expect(both).toContain(
    "Below the delete threshold, the message stays visible.",
  );
  expect(both).toContain("At 100% both actions run.");
  expect(both).not.toContain("100%+");
});

test("automatic actions offer five-point steps and preserve saved exceptions", () => {
  const scam = valid(openRule(settings, "scam"));
  function options(
    key: "delete" | "timeout",
    policy = scam,
    original = policy,
    reviewThreshold = 0.7,
  ) {
    const panel = rulesPanel(
      { ...settings, reviewThreshold },
      { editor: { policy, original, history } },
    ).components[0].toJSON();
    for (const row of panel.components) {
      if ("components" in row) {
        for (const menu of row.components) {
          if ("options" in menu && menu.custom_id === key) {
            return menu.options;
          }
        }
      }
    }
    throw new Error("Missing action picker");
  }
  const values = (menu: ReturnType<typeof options>) => menu.map((o) => o.value);
  expect(values(options("delete"))).toEqual(["off", "90", "95", "100"]);
  expect(values(options("timeout"))).toEqual(["off", "95", "100"]);
  expect(options("delete")[1].description).toContain("Broader coverage");
  expect(values(options("delete", scam, scam, 0.96))).toEqual(["off", "100"]);
  const saved = valid(changeThreshold(settings, scam, "delete", "93"));
  expect(options("delete", saved).find((o) => o.default)?.value).toBe("93");
  expect(values(options("delete", scam, saved))).toContain("93");
});
