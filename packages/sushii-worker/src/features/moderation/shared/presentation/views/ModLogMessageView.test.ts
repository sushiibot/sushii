import { describe, expect, test } from "bun:test";
import type {
  APIActionRowComponent,
  APIButtonComponentWithCustomId,
  APIContainerComponent,
  APIMediaGalleryComponent,
  APIMenuActionItemComponent,
  APIOverflowMenuComponent,
  APISectionComponent,
} from "discord.js";
import {
  ButtonStyle,
  ComponentType,
  MenuActionItemStyle,
  MessageFlags,
} from "discord.js";

import type {
  DMIntentSource,
  DMResult,
} from "../../domain/entities/ModerationCase";
import { ModerationCase } from "../../domain/entities/ModerationCase";
import { ActionType } from "../../domain/value-objects/ActionType";
import { Reason } from "../../domain/value-objects/Reason";
import {
  MOD_LOG_EMOJIS,
  MOD_LOG_FACTS_ID,
  type ModLogEmojis,
  type ModLogMessageInput,
  type ModLogProof,
  buildDeleteDmConfirm,
  buildLegacyConversionBody,
  buildModLogMessage,
  extractFactsBlock,
  extractLegacyFacts,
  isLegacyEntryWithDeletedDm,
} from "./ModLogMessageView";
import { parseModLogDmButtonId } from "./modLogCustomIds";

const GUILD = "187450744427773963";
const TARGET = "912345678901234567";
const EXECUTOR = "150443906511667200";
const SETTER = "238381427315195904";
const DM_CHANNEL = "1029384756102938400";
const DM_MESSAGE = "1029384756102938401";
const ACTION_TIME = new Date("2026-10-27T11:00:00.000Z");
const ACTION_UNIX = ACTION_TIME.getTime() / 1000;

const emojis = Object.fromEntries(
  MOD_LOG_EMOJIS.map((name, i) => [name, `<:${name}:14000000000000002${i}>`]),
) as ModLogEmojis;

const NATIVE_EMOJI = /\p{Extended_Pictographic}/u;

const PROOF_TIME = new Date("2026-10-27T11:55:00.000Z");
const PROOF_UNIX = PROOF_TIME.getTime() / 1000;

function proof(o: Partial<ModLogProof> = {}): ModLogProof {
  return {
    authorId: SETTER,
    createdAt: PROOF_TIME,
    content: "Same scam in DMs",
    attachments: [],
    sourceMessageUrl: null,
    sourceAuthorId: null,
    sourceContent: null,
    ...o,
  };
}

interface CaseOptions {
  actionType?: ActionType;
  executorId?: string | null;
  reason?: string | null;
  attachments?: string[];
  dmResult?: DMResult | null;
  timeoutDuration?: number | null;
  dmNotAttemptedReason?: "user_not_in_guild" | null;
  dmFailureReason?: "user_blocked" | null;
  dmIntentSource?: DMIntentSource;
  deleteMessageSeconds?: number | null;
  dmDeleted?: boolean;
  dmDeletedBy?: string | null;
  dmDeletedAt?: Date | null;
  reasonSetBy?: string | null;
  reasonSetAt?: Date | null;
}

function makeCase(o: CaseOptions = {}): ModerationCase {
  return new ModerationCase(
    GUILD,
    "4822",
    o.actionType ?? ActionType.Ban,
    ACTION_TIME,
    TARGET,
    "spambot",
    o.executorId === undefined ? EXECUTOR : o.executorId,
    o.reason ? Reason.create(o.reason).unwrap() : null,
    "1029384756102938499",
    o.attachments ?? [],
    o.dmResult ?? null,
    false,
    o.timeoutDuration ?? null,
    false,
    o.dmIntentSource ?? "unknown",
    false,
    o.dmNotAttemptedReason ?? null,
    o.dmFailureReason ?? null,
    o.deleteMessageSeconds ?? null,
    o.dmDeleted ?? false,
    o.reasonSetBy ?? null,
    o.reasonSetAt ?? null,
    o.dmDeletedBy ?? null,
    o.dmDeletedAt ?? null,
  );
}

function render(
  moderationCase: ModerationCase,
  extra: Partial<ModLogMessageInput> = {},
): APIContainerComponent {
  const message = buildModLogMessage({
    moderationCase,
    target: {
      id: TARGET,
      username: "spambot",
    },
    emojis,
    ...extra,
  });

  expect(message.flags).toBe(MessageFlags.IsComponentsV2);
  expect(message.allowedMentions).toEqual({ parse: [] });
  expect(message.components).toHaveLength(1);

  return message.components[0]?.toJSON();
}

function texts(container: APIContainerComponent): string[] {
  const out: string[] = [];
  for (const child of container.components) {
    if (child.type === ComponentType.TextDisplay) {
      out.push(child.content);
    } else if (child.type === ComponentType.Section) {
      out.push(...child.components.map((c) => c.content));
    }
  }
  return out;
}

function allText(container: APIContainerComponent): string {
  return texts(container).join("\n");
}

function buttons(
  container: APIContainerComponent,
): APIButtonComponentWithCustomId[] {
  const row = container.components.find(
    (c) => c.type === ComponentType.ActionRow,
  ) as APIActionRowComponent<APIButtonComponentWithCustomId> | undefined;
  return row?.components ?? [];
}

function menuGroups(
  container: APIContainerComponent,
): APIMenuActionItemComponent[][] {
  const section = container.components[0] as APISectionComponent;
  const menu = section.accessory as unknown as APIOverflowMenuComponent;
  expect(menu.type).toBe(ComponentType.OverflowMenu);
  return menu.groups.map((group) => [...group.components]);
}

function menuLabels(container: APIContainerComponent): string[][] {
  return menuGroups(container).map((group) => group.map((item) => item.label));
}

const liveDm: DMResult = { channelId: DM_CHANNEL, messageId: DM_MESSAGE };

describe("buildModLogMessage", () => {
  test("notes read as a note, with Edit note", () => {
    const container = render(
      makeCase({ actionType: ActionType.Note, reason: "Watch for alts" }),
    );

    expect(allText(container)).toContain("**Note**\nWatch for alts");
    expect(allText(container)).not.toContain("**Reason**");
    expect(menuLabels(container)).toEqual([["Edit note", "Add proof"]]);
    expect(buttons(container)).toEqual([]);
  });

  test("a note without text offers Set note", () => {
    const container = render(makeCase({ actionType: ActionType.Note }));

    expect(allText(container)).toContain("-# No note yet.");
    expect(buttons(container).map((b) => b.label)).toEqual(["Set note"]);
    expect(menuLabels(container)).toEqual([["Add proof"]]);
  });

  test("with a reason there is no button row between the links and the timestamp", () => {
    const container = render(makeCase({ reason: "Raid", dmResult: liveDm }), {
      proofs: [
        proof({
          attachments: [
            "https://cdn.discordapp.com/attachments/1/2/shot.png?ex=1&is=2&hm=3&",
            "https://cdn.discordapp.com/attachments/1/2/log.txt?ex=1&is=2&hm=3&",
          ],
        }),
      ],
    });

    expect(container.components.map((c) => c.type)).toEqual([
      ComponentType.Section,
      ComponentType.Separator,
      ComponentType.TextDisplay,
      ComponentType.Separator,
      ComponentType.TextDisplay,
      ComponentType.MediaGallery,
      ComponentType.TextDisplay,
      ComponentType.TextDisplay,
    ]);
    expect(container.components.at(-1)).toMatchObject({
      content: `-# <t:${ACTION_UNIX}:f>`,
    });
    expect(container.components.at(-2)).toMatchObject({
      content:
        "https://cdn.discordapp.com/attachments/1/2/log.txt?ex=1&is=2&hm=3&",
    });
    const gallery = container.components[5] as APIMediaGalleryComponent;
    expect(gallery.items).toEqual([
      {
        media: {
          url: "https://cdn.discordapp.com/attachments/1/2/shot.png?ex=1&is=2&hm=3&",
        },
      },
    ]);

    expect(texts(container)[2]).toBe(
      `**${emojis.lock} Proof** · mods only\n\n-# <@${SETTER}> · <t:${PROOF_UNIX}:R> · 2 files\nSame scam in DMs`,
    );
  });

  test("suggested proof keeps deleted counts and raw log links without a byline", () => {
    const url = "https://discord.com/channels/1/2/3";
    const container = render(makeCase({ reason: "Raid" }), {
      proofs: [
        proof({
          source: "suggestion",
          content: `🗑️ 4 deleted messages in <#5> · ${url}`,
        }),
        proof({
          source: "suggestion",
          content: `🤖 AutoMod alert · Scam links · blocked in <#6> · ${url}`,
        }),
      ],
    });
    expect(texts(container)[2]).toBe(
      [
        `**${emojis.lock} Proof** · mods only`,
        `<#5> **4 deleted messages**\n${url}`,
        `🤖 AutoMod alert · Scam links · blocked in <#6>\n${url}`,
      ].join("\n\n"),
    );
  });

  test("empty proof uses a short status", () => {
    const container = render(makeCase({ reason: "Raid" }));

    expect(allText(container)).toContain(
      `**${emojis.lock} Proof** · mods only\n-# No proof yet.`,
    );
    expect(
      container.components.some((c) => c.type === ComponentType.MediaGallery),
    ).toBe(false);
  });

  test("every proof entry is shown in full, then the overflow link", () => {
    const long = "p".repeat(1000);
    const container = render(makeCase({ reason: "Raid" }), {
      proofs: [
        proof({ content: long }),
        proof({
          content: null,
          sourceAuthorId: TARGET,
          sourceContent: "free nitro here",
          sourceMessageUrl: `https://discord.com/channels/${GUILD}/1/2`,
        }),
      ],
      moreProofUrl: `https://discord.com/channels/${GUILD}/3/4`,
    });

    const text = allText(container);
    expect(text).toContain(long);
    expect(text).toContain(
      `-# <@${SETTER}> · <t:${PROOF_UNIX}:R> · message from <@${TARGET}>\n> free nitro here\nhttps://discord.com/channels/${GUILD}/1/2\n-# More proof in the reply below: https://discord.com/channels/${GUILD}/3/4`,
    );
  });

  test("files waiting for upload go in the gallery; their links wait for a URL", () => {
    const container = render(makeCase(), {
      proofs: [
        proof({
          attachments: ["attachment://1_a.png", "attachment://2_b.pdf"],
        }),
      ],
    });

    const gallery = container.components.find(
      (c) => c.type === ComponentType.MediaGallery,
    ) as APIMediaGalleryComponent;
    expect(gallery.items).toEqual([{ media: { url: "attachment://1_a.png" } }]);
    expect(allText(container)).not.toContain("attachment://");
  });

  test("native ban without a reason keeps Set reason as the only button", () => {
    const container = render(makeCase());

    const section = container.components[0] as APISectionComponent;
    expect(section.type).toBe(ComponentType.Section);
    expect(section.components[0]?.content).toBe(
      `### ${emojis.ban} Banned spambot · Case #4822\n**User:** <@${TARGET}> · \`${TARGET}\`\n**Moderator:** <@${EXECUTOR}>`,
    );

    expect(allText(container)).toContain(
      `**${emojis.reason} Reason** · not sent\n-# No reason yet.`,
    );

    expect(buttons(container)).toEqual([
      {
        type: ComponentType.Button,
        style: ButtonStyle.Primary,
        label: "Set reason",
        custom_id: `/modlog/reason/4822`,
        emoji: {
          id: /:(\d+)>$/.exec(emojis.message_edit)?.[1],
          name: "message_edit",
          animated: false,
        },
      },
    ]);
    expect(menuGroups(container)).toEqual([
      [
        expect.objectContaining({
          type: ComponentType.MenuActionItem,
          label: "Add proof",
          custom_id: "caseProof/add/4822",
          emoji: {
            id: /:(\d+)>$/.exec(emojis.attachment)?.[1],
            name: "attachment",
            animated: false,
          },
        }),
      ],
    ]);
  });

  test("reason with a live DM offers Edit reason and Delete DM", () => {
    const container = render(
      makeCase({
        reason: "Spamming in channels (rule 3).",
        dmResult: liveDm,
        deleteMessageSeconds: 3600,
      }),
    );

    expect(allText(container)).toContain(
      `**${emojis.dm_sent} Reason** · sent by DM\nSpamming in channels (rule 3).`,
    );
    expect(allText(container)).toContain(
      `-# ${emojis.trash} Deleted messages from the previous hour`,
    );
    expect(allText(container)).not.toContain("server's ban message");

    const withServerText = render(
      makeCase({ reason: "Spam", dmResult: liveDm }),
      { dmIncludedServerText: true },
    );
    expect(allText(withServerText)).toContain(
      "Spam\n-# Also included your server's ban message",
    );

    expect(buttons(container)).toEqual([]);
    const [[edit], [deleteDm]] = menuGroups(container) as {
      custom_id: string;
    }[][];
    expect(edit).toMatchObject({
      label: "Edit reason",
      custom_id: "/modlog/reason/4822",
    });
    expect(deleteDm).toMatchObject({
      label: "Delete DM",
      style: MenuActionItemStyle.Danger,
      description: "The user won't see the reason anymore",
    });
    expect(parseModLogDmButtonId(deleteDm.custom_id)).toEqual({
      action: "delete",
      caseId: "4822",
    });
    expect(deleteDm.custom_id).toBe(
      `/modlog/rmDM/4822/${DM_CHANNEL}/${DM_MESSAGE}`,
    );
  });

  test("deleted DM hides Delete DM and names who deleted it when known", () => {
    const moderationCase = makeCase({
      reason: "Spam",
      dmResult: liveDm,
      dmDeleted: true,
    });
    const at = new Date("2026-10-27T11:59:40.000Z");

    const plain = render(moderationCase, { dmIncludedServerText: true });
    expect(allText(plain)).toContain(
      `**${emojis.reason} Reason** · not sent (DM deleted)\nSpam`,
    );
    expect(allText(plain)).not.toContain("server's ban message");
    expect(menuLabels(plain)).toEqual([["Edit reason", "Add proof"]]);

    const withWho = render(
      makeCase({
        reason: "Spam",
        dmResult: liveDm,
        dmDeleted: true,
        dmDeletedBy: SETTER,
        dmDeletedAt: at,
      }),
    );
    expect(allText(withWho)).toContain(
      `**${emojis.reason} Reason** · not sent (DM deleted by <@${SETTER}>)`,
    );
  });

  test("failed DM shows the failure reason", () => {
    const container = render(
      makeCase({
        actionType: ActionType.Warn,
        reason: "Arguing with mods",
        dmResult: {
          error: "User has blocked the bot",
          failureReason: "user_blocked",
        },
        dmFailureReason: "user_blocked",
      }),
    );

    expect(allText(container)).toContain(
      `**${emojis.reason} Reason** · not sent (DM failed: they have DMs off or blocked sushii)\nArguing with mods`,
    );
    expect(allText(container)).toContain(`### ${emojis.warn} Warned`);
  });

  test("member not in the server", () => {
    const container = render(
      makeCase({ dmNotAttemptedReason: "user_not_in_guild" }),
    );

    expect(allText(container)).toContain(
      "Reason** · not sent (they weren't in the server)",
    );
  });

  test("DMs left off by the server or the mod say why", () => {
    expect(
      allText(render(makeCase({ dmIntentSource: "guild_default" }))),
    ).toContain("· not sent (ban DMs are off)");
    expect(
      allText(
        render(
          makeCase({
            actionType: ActionType.Timeout,
            dmIntentSource: "executor_no",
          }),
        ),
      ),
    ).toContain("· not sent (the mod chose no DM)");
  });

  test("notes and unbans have no DM line but still get a set button", () => {
    for (const [actionType, label] of [
      [ActionType.Note, "Set note"],
      [ActionType.BanRemove, "Set reason"],
    ] as const) {
      const container = render(makeCase({ actionType }));
      expect(allText(container)).not.toContain("DM");
      expect(allText(container)).not.toContain("(");
      expect(buttons(container).map((b) => b.label)).toEqual([label]);
      expect(menuLabels(container)).toEqual([["Add proof"]]);
    }
  });

  test("reason set later notes who set it and keeps the executor", () => {
    const at = new Date("2026-10-27T11:59:40.000Z");
    const container = render(
      makeCase({ reason: "Raid", reasonSetBy: SETTER, reasonSetAt: at }),
    );

    expect(allText(container)).toContain(`**Moderator:** <@${EXECUTOR}>`);
    expect(allText(container)).toContain(
      `Raid\n-# Set by <@${SETTER}> <t:${at.getTime() / 1000}:R>`,
    );
  });

  test("a reason set by the moderator who acted has no extra note", () => {
    const at = new Date("2026-10-27T11:59:40.000Z");
    const container = render(
      makeCase({ reason: "Raid", reasonSetBy: EXECUTOR, reasonSetAt: at }),
    );

    expect(allText(container)).not.toContain("Set by");
  });

  test("missing executor falls back to the given id", () => {
    const container = render(makeCase({ executorId: null }), {
      fallbackExecutorId: "1",
    });
    expect(allText(container)).toContain("**Moderator:** <@1>");

    const noFallback = render(makeCase({ executorId: null }));
    expect(allText(noFallback)).not.toContain("**Moderator:**");
    expect(allText(noFallback)).toContain(`\n-# <t:${ACTION_UNIX}:f>`);
  });

  test("timeout shows the duration and end from the stored duration", () => {
    const container = render(
      makeCase({
        actionType: ActionType.Timeout,
        reason: "Spam",
        timeoutDuration: 86400,
      }),
    );

    expect(allText(container)).toContain(
      `-# ${emojis.duration} 1 day · ends <t:${ACTION_UNIX + 86400}:f>`,
    );
    expect(allText(container)).toContain(`### ${emojis.timeout} Timed out`);
  });

  test("tempban shows the duration", () => {
    const container = render(
      makeCase({ actionType: ActionType.TempBan, timeoutDuration: 604800 }),
    );

    expect(allText(container)).toContain(
      `7 days · ends <t:${ACTION_UNIX + 604800}:f>`,
    );
  });

  test("softban with no deleted messages says so", () => {
    const container = render(
      makeCase({ actionType: ActionType.Softban, deleteMessageSeconds: 0 }),
    );

    expect(allText(container)).toContain("-# No messages deleted");
  });

  test("the case's old attachments column is not shown; proof replaces it", () => {
    const container = render(
      makeCase({
        attachments: ["https://cdn.discordapp.com/attachments/1/2/old.png"],
      }),
      { factsBlock: "-# Attachments: [old.png](https://x)\n-# kept" },
    );

    expect(JSON.stringify(container)).not.toContain("old.png");
    expect(allText(container)).toContain("-# kept");
  });

  test("suggestions join the menu and Delete DM keeps its own group", () => {
    const container = render(makeCase({ reason: "Spam", dmResult: liveDm }), {
      suggestProofButtonId: "suggest/4822",
    });
    expect(menuLabels(container)).toEqual([
      ["Edit reason", "Add proof", "Suggested proof"],
      ["Delete DM"],
    ]);
    expect(menuGroups(container)[0]?.[2]).toMatchObject({
      custom_id: "suggest/4822",
      emoji: { name: "💡" },
    });
  });

  test("confirm state shows Delete DM / Cancel and takes Delete DM out of the menu", () => {
    const container = render(makeCase({ reason: "Spam", dmResult: liveDm }), {
      confirmDeleteDm: true,
    });

    expect(allText(container)).toContain(
      "**Delete the DM sent to spambot?** They won't see the reason anymore. The case and its reason stay.",
    );
    expect(buttons(container).map((b) => b.label)).toEqual([
      "Delete DM",
      "Cancel",
    ]);
    expect(menuLabels(container)).toEqual([["Edit reason", "Add proof"]]);
    const [confirm, cancel] = buttons(container);
    expect(confirm).toMatchObject({
      label: "Delete DM",
      style: ButtonStyle.Danger,
      custom_id: "modLog/dm/deleteConfirm/4822",
    });
    expect(cancel).toMatchObject({
      label: "Cancel",
      style: ButtonStyle.Secondary,
      custom_id: "modLog/dm/cancel/4822",
    });
  });

  test("missing emoji leave no empty emoji or stray spaces", () => {
    const blank = Object.fromEntries(
      MOD_LOG_EMOJIS.map((name) => [name, ""]),
    ) as ModLogEmojis;
    const container = render(makeCase({ dmResult: liveDm, reason: "x" }), {
      emojis: blank,
    });

    for (const item of menuGroups(container).flat()) {
      expect(item.emoji).toBeUndefined();
    }
    expect(allText(container)).toContain("### Banned spambot · Case #4822");
    expect(allText(container)).toContain("**Reason** · sent by DM\nx");
    expect(allText(container)).toContain("**Proof** · mods only");
  });

  test("never uses native emoji", () => {
    const variants = [
      makeCase(),
      makeCase({ reason: "Spam", dmResult: liveDm, deleteMessageSeconds: 60 }),
      makeCase({ dmDeleted: true, dmResult: liveDm }),
      makeCase({ dmResult: { error: "x" }, dmFailureReason: "user_blocked" }),
      makeCase({ actionType: ActionType.Timeout, timeoutDuration: 600 }),
      makeCase({ actionType: ActionType.Softban, deleteMessageSeconds: 0 }),
    ];

    for (const moderationCase of variants) {
      expect(JSON.stringify(render(moderationCase))).not.toMatch(NATIVE_EMOJI);
      expect(
        JSON.stringify(render(moderationCase, { confirmDeleteDm: true })),
      ).not.toMatch(NATIVE_EMOJI);
    }
  });

  test("never truncates a long reason or proof", () => {
    const reason = "r".repeat(3000);
    const note = "n".repeat(1000);
    const container = render(
      makeCase({
        actionType: ActionType.Timeout,
        reason,
        timeoutDuration: 86400,
      }),
      { proofs: [proof({ content: note })] },
    );

    expect(allText(container)).toContain(`${reason}\n`);
    expect(allText(container)).toContain(note);
    expect(allText(container)).not.toContain("…");
  });

  test("escapes markdown in the target name", () => {
    const container = render(makeCase(), {
      target: {
        id: TARGET,
        username: "evil_*name*",
      },
    });

    expect(allText(container)).toContain("evil\\_\\*name\\*");
  });
});

describe("buildLegacyConversionBody", () => {
  test("adds the v2 flag and clears embeds and content with null", () => {
    const message = buildModLogMessage({
      moderationCase: makeCase(),
      target: {
        id: TARGET,
        username: "spambot",
      },
      emojis,
    });

    expect(buildLegacyConversionBody(message, 0)).toEqual({
      flags: MessageFlags.IsComponentsV2,
      components: message.components.map((c) => c.toJSON()),
      embeds: [],
      content: null,
      allowed_mentions: { parse: [] },
    });
  });

  test("keeps SuppressEmbeds and drops flags an edit can't send", () => {
    const message = buildModLogMessage({
      moderationCase: makeCase(),
      target: {
        id: TARGET,
        username: "spambot",
      },
      emojis,
    });

    expect(
      buildLegacyConversionBody(
        message,
        MessageFlags.SuppressEmbeds | MessageFlags.Crossposted,
      ).flags,
    ).toBe(MessageFlags.SuppressEmbeds | MessageFlags.IsComponentsV2);
  });
});

describe("preserved facts", () => {
  test("the executor's tag sits under the mention", () => {
    const container = render(makeCase(), { executorTag: "tzuyu_*" });

    expect(allText(container)).toContain(
      `**Moderator:** <@${EXECUTOR}> · tzuyu\\_\\*`,
    );
  });

  test("the facts block has a stable id and a re-render can copy it", () => {
    const first = render(
      makeCase({ actionType: ActionType.Timeout, timeoutDuration: 600 }),
    );
    const block = extractFactsBlock({ components: [first] });
    expect(block).toContain("10 minutes");
    expect(
      first.components.some(
        (c) => (c as { id?: number }).id === MOD_LOG_FACTS_ID,
      ),
    ).toBe(true);

    const copied = render(makeCase({ actionType: ActionType.TimeoutRemove }), {
      factsBlock: "-# Timeout would have ended <t:9:R>",
    });
    expect(allText(copied)).toContain("Timeout would have ended <t:9:R>");
  });

  test("a timeout change from the audit log wins over a copied block", () => {
    const container = render(
      makeCase({ actionType: ActionType.Timeout, timeoutDuration: 600 }),
      {
        factsBlock: "-# stale",
        timeoutChange: { actionType: ActionType.Timeout } as never,
      },
    );

    expect(allText(container)).not.toContain("stale");
    expect(allText(container)).toContain("10 minutes");
  });

  test("legacy fields the row can't rebuild are carried over verbatim", () => {
    const embeds = [
      {
        fields: [
          { name: "User timeout adjust", value: "<@1> x" },
          { name: "Timeout Duration", value: "1 hour\nExpiring <t:5:R>" },
          { name: "Previous Timeout", value: "Would have expired <t:3:R>" },
          { name: "Removed Timeout", value: "Would have expired <t:4:R>" },
        ],
      },
    ];

    expect(
      extractLegacyFacts(
        { embeds },
        makeCase({ actionType: ActionType.TimeoutAdjust }),
      ),
    ).toEqual([
      "Timeout Duration: 1 hour · Expiring <t:5:R>",
      "Previous Timeout: Would have expired <t:3:R>",
      "Removed Timeout: Would have expired <t:4:R>",
    ]);

    // A stored duration is rendered from the row instead.
    expect(
      extractLegacyFacts(
        { embeds },
        makeCase({
          actionType: ActionType.TimeoutAdjust,
          timeoutDuration: 3600,
        }),
      ),
    ).toEqual([
      "Previous Timeout: Would have expired <t:3:R>",
      "Removed Timeout: Would have expired <t:4:R>",
    ]);

    const many = Array.from({ length: 40 }, () => ({
      name: "Previous Timeout",
      value: "Would have expired <t:3:R>",
    }));
    const capped = extractLegacyFacts(
      { embeds: [{ fields: many }] },
      makeCase({ actionType: ActionType.TimeoutAdjust }),
    );
    expect(capped.join("").length).toBeLessThanOrEqual(600);
    expect(capped.length).toBeGreaterThan(0);

    const container = render(makeCase(), {
      extraFacts: ["Previous Timeout: Would have expired <t:3:R>"],
    });
    expect(allText(container)).toContain(
      "-# Previous Timeout: Would have expired <t:3:R>",
    );
  });
});

describe("buildDeleteDmConfirm", () => {
  test("names the DM count for several recipients", () => {
    const { prompt, row } = buildDeleteDmConfirm({
      recipient: { count: 2 },
      confirmCustomId: "c",
      cancelCustomId: "x",
    });

    expect(prompt.toJSON().content).toBe(
      "**Delete the 2 DMs sent by this action?** They won't see the reason anymore. The case and its reason stay.",
    );
    expect(
      row.toJSON().components.map((b) => (b as { label: string }).label),
    ).toEqual(["Delete 2 DMs", "Cancel"]);
  });
});

describe("isLegacyEntryWithDeletedDm", () => {
  const row = (label: string) => ({
    toJSON: () => ({ type: 1, components: [{ type: 2, label }] }),
  });
  const flags = (bits: number) => ({
    has: (flag: MessageFlags) => (bits & flag) === flag,
  });

  test("matches an embed entry with the disabled Reason DM deleted button", () => {
    expect(
      isLegacyEntryWithDeletedDm({
        flags: flags(0),
        components: [row("Reason DM deleted")],
      }),
    ).toBe(true);
  });

  test("ignores live legacy entries and components v2 entries", () => {
    expect(
      isLegacyEntryWithDeletedDm({
        flags: flags(0),
        components: [row("Reason DM sent")],
      }),
    ).toBe(false);
    expect(
      isLegacyEntryWithDeletedDm({
        flags: flags(MessageFlags.IsComponentsV2),
        components: [row("Reason DM deleted")],
      }),
    ).toBe(false);
  });
});
