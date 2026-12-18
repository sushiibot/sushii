import { expect, mock, test } from "bun:test";
import type { ButtonInteraction } from "discord.js";
import pino from "pino";

import { decide, rulesFor, topRule } from "../../domain/rules";
import {
  type ScreeningPolicy,
  defaultScreeningSettings,
} from "../../domain/types";
import { ruleModal, rulesPanel, testModal } from "../views/ScreeningRulesPanel";
import {
  ScreeningRulesButtonHandler,
  editPolicy,
} from "./ScreeningRulesButtonHandler";

const settings = {
  ...defaultScreeningSettings("1"),
  enabled: true,
  logChannelId: "2",
};
function fields(
  action: string,
  threshold: string,
  prompt = "A sexist comparison with a horse",
) {
  const values: Record<string, string> = {
    review: "70",
    delete: "off",
    timeout: "off",
    [action]: threshold,
    prompt,
    name: "Horse insults",
  };
  return {
    getTextInputValue: (id: string) => values[id],
  };
}
test("built-in actions are opt-in, bounded and never ban", () => {
  const rule = rulesFor(settings)[0];
  expect(decide(settings, { scam: 1 }).actions).toEqual([]);
  for (const [action, threshold] of [
    ["timeout", "ban"],
    ["delete", "89"],
    ["timeout", "94"],
    ["timeout", "101"],
    ["review", "69"],
  ]) {
    expect(typeof editPolicy(settings, rule, fields(action, threshold))).toBe(
      "string",
    );
  }
  expect(editPolicy(settings, rule, fields("delete", "90"))).toEqual({
    id: "scam",
    thresholds: { review: 0.7, delete: 0.9, timeout: null },
  });
});
test("custom prompts have stable ids only until the definition changes", () => {
  const policy = editPolicy(
    settings,
    undefined,
    fields("review", "80"),
  ) as ScreeningPolicy;
  const saved = { ...settings, policies: [policy] };
  const custom = rulesFor(saved).at(-1);
  expect(custom?.criteria.true.what).toBe(policy.prompt);
  expect(editPolicy(saved, custom, fields("delete", "90"))).toMatchObject({
    id: policy.id,
  });
  expect(
    editPolicy(saved, custom, fields("delete", "90", "Different")),
  ).not.toMatchObject({ id: policy.id });

  expect(topRule({ [policy.id]: 0.99, scam: 0.1 })).toBe(policy.id);
  expect(decide(saved, { [policy.id]: 0.79 }).flagged).toBe(false);
  expect(decide(saved, { [policy.id]: 0.8 })).toMatchObject({
    flagged: true,
    actions: [],
  });
  for (const modal of [
    ruleModal(saved, custom),
    ruleModal(saved),
    ruleModal(saved, rulesFor(saved)[0]),
    testModal(),
  ])
    expect(modal.toJSON().components.length).toBeLessThanOrEqual(5);
  expect(JSON.stringify(rulesPanel(saved, true, "").components)).toContain(
    "Save changes",
  );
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
      if (event === "collect") click = fn;
    },
  };
  const edits: string[] = [];
  const base = {
    member: { permissions: { has: () => true } },
    user: { id: "10" },
    guildId: "1",
    inCachedGuild: () => true,
    update: async (payload: unknown) => edits.push(JSON.stringify(payload)),
    deferUpdate: async function (this: { deferred?: boolean }) {
      this.deferred = true;
    },
  };
  await handler.handleInteraction({
    ...base,
    reply: async () => ({
      resource: {
        message: { createMessageComponentCollector: () => collector },
      },
    }),
    editReply: async (payload: unknown) => edits.push(JSON.stringify(payload)),
  } as unknown as ButtonInteraction);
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
  const customFields = fields("timeout", "96");
  await click(
    button("add", {
      getTextInputValue: (id: string) =>
        id === "delete" ? "90" : customFields.getTextInputValue(id),
    }),
  );
  expect(edits.at(-1)).toContain("Unsaved changes");
  await click(button("test", { getTextInputValue: () => "A sample message" }));
  expect(edits.at(-1)).toContain(
    "Horse insults 97% → Delete message + Time out for 10 minutes",
  );
  expect(savePolicies).not.toHaveBeenCalled();
  reserveTest.mockResolvedValue(false);
  await click(button("test", { getTextInputValue: () => "another message" }));
  expect(classifyText).toHaveBeenCalledTimes(1);
  await click(button("save", null));
  expect(savePolicies).toHaveBeenCalledWith(settings, [
    expect.objectContaining({
      thresholds: { review: 0.7, delete: 0.9, timeout: 0.96 },
    }),
  ]);

  const id = savePolicies.mock.calls[0][1][0].id;
  await click({
    ...button("rule", null),
    isStringSelectMenu: () => true,
    values: ["remove:" + id],
  });
  expect(edits.at(-1)).toContain("Remove **Horse insults**?");
  await click(button("save", null));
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
    const p = editPolicy(settings, rulesFor(settings)[0], {
      getTextInputValue: (id) =>
        id === "delete" ? deletion : id === "timeout" ? timeout : "off",
    });
    if (typeof p === "string") throw new Error(p);
    return decide({ ...settings, policies: [p] }, { scam: 1 });
  };
  expect(run("off", "off").flagged).toBe(false);
  expect(run("off", "95").actions.map((a) => a.action)).toEqual(["timeout"]);
  expect(run("90", "off").actions.map((a) => a.action)).toEqual(["delete"]);
});
