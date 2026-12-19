import {
  ACTION_MIN,
  MAX_CUSTOM_RULES,
  SCREENING_RULES,
  rulesFor,
  thresholdsFor,
} from "../domain/rules";
import type {
  ActiveScreeningSettings,
  RuleThresholds,
  ScreeningPolicy,
  ScreeningRuleId,
} from "../domain/types";

export type EditableRule = ScreeningPolicy & { thresholds: RuleThresholds };
export type RuleAction = keyof RuleThresholds;
export const actionKeys = ["review", "delete", "timeout"] as const;
export interface History {
  checked: number;
  review: number;
  delete: number;
  timeout: number;
}
export interface RuleEditor {
  original?: EditableRule;
  policy: EditableRule;
  history: History;
}

export function openRule(
  settings: ActiveScreeningSettings,
  id: string,
): EditableRule | undefined {
  const rule = rulesFor(settings).find((r) => r.id === id);
  if (!rule) {
    return;
  }
  const p = settings.policies?.find((p) => p.id === id);
  return {
    id: rule.id,
    name: p?.name,
    prompt: p?.prompt,
    thresholds: thresholdsFor(settings, p),
  };
}

export function dirty({ original, policy }: RuleEditor) {
  return (
    !original ||
    original.name !== policy.name ||
    original.prompt !== policy.prompt ||
    actionKeys.some((k) => original.thresholds[k] !== policy.thresholds[k])
  );
}

export function automated(t: RuleThresholds) {
  return t.delete !== null || t.timeout !== null;
}

export function needsConfirmation({ original, policy }: RuleEditor) {
  return (["delete", "timeout"] as const).some((key) => {
    const next = policy.thresholds[key];
    const before = original?.thresholds[key];
    return (
      next !== null &&
      (before == null || next < before || original?.prompt !== policy.prompt)
    );
  });
}

export function withRule(
  saved: ActiveScreeningSettings,
  editor: RuleEditor,
  remove = false,
): ActiveScreeningSettings {
  const policies = (saved.policies ?? []).filter(
    (p) => p.id !== editor.original?.id,
  );
  if (!remove) {
    policies.push(editor.policy);
  }
  return { ...saved, policies };
}

export function customRule(
  saved: ActiveScreeningSettings,
  editor: RuleEditor | undefined,
  name: string,
  prompt: string,
): EditableRule | string {
  name = name.trim();
  prompt = prompt.trim();
  if (
    !/^[\p{L}\p{N}][\p{L}\p{N} ]{0,23}$/u.test(name) ||
    !prompt ||
    prompt.length > 400
  ) {
    return "Use 1–24 letters, numbers or spaces for the name and describe what to flag.";
  }
  const others = (saved.policies ?? []).filter(
    (p) => p.id !== editor?.original?.id,
  );
  if (others.filter((p) => p.prompt).length >= MAX_CUSTOM_RULES) {
    return "This server already has five custom rules.";
  }
  const taken = [
    ...SCREENING_RULES.flatMap((r) => [r.id, r.title]),
    ...others.map((p) => p.name ?? p.id),
    "constructor",
  ];
  if (taken.some((n) => n.toLowerCase() === name.toLowerCase())) {
    return "That rule name is taken. Choose another name.";
  }
  // Reuse historical scores only when they were collected for this exact definition.
  const same = [editor?.original, editor?.policy].find(
    (r) => r?.prompt === prompt,
  );
  const id: ScreeningRuleId =
    same?.id ?? `c_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  return {
    id,
    name,
    prompt,
    thresholds: editor?.policy.thresholds ?? thresholdsFor(saved),
  };
}

export function setAction(
  settings: ActiveScreeningSettings,
  editor: RuleEditor,
  key: RuleAction,
  enabled: boolean,
): EditableRule {
  const { policy, original } = editor;
  // Preserve existing stricter settings when undoing a change in this draft.
  const value =
    policy.thresholds[key] ??
    original?.thresholds[key] ??
    Math.max(settings.reviewThreshold, ACTION_MIN[key] / 100);
  return {
    ...policy,
    thresholds: { ...policy.thresholds, [key]: enabled ? value : null },
  };
}
