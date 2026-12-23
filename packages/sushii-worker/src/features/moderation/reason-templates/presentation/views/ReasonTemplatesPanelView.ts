import type {
  InteractionReplyOptions,
  InteractionUpdateOptions,
} from "discord.js";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from "discord.js";

import type { BotEmojiNameType, EmojiMap } from "@/features/bot-emojis/domain";
import { quoteLines } from "@/features/moderation/shared/presentation/reasonFields";
import { MESSAGE_TEXT_MAX_LENGTH } from "@/features/moderation/shared/presentation/views/ModLogMessageView";
import { buildOverflowMenu } from "@/shared/presentation/overflowMenu";
import Color from "@/utils/colors";
import { truncateText } from "@/utils/truncateText";

import type { ReasonTemplatePage } from "../../application/ReasonTemplateService";
import type { ReasonTemplate } from "../../domain/ReasonTemplate";
import {
  PAGE_INFO_ID,
  buildAddId,
  buildPageId,
  buildTemplateActionId,
} from "../customIds";

export const REASON_TEMPLATES_PANEL_EMOJIS = [
  "reason",
] as const satisfies readonly BotEmojiNameType[];

export type PanelEmojis = EmojiMap<typeof REASON_TEMPLATES_PANEL_EMOJIS>;

export type PanelMessage = InteractionReplyOptions & InteractionUpdateOptions;

/** Covers the newline and `-# ` markup around each row's text. */
const ROW_TEXT_MARGIN = 4;
const DELETE_PREVIEW_LENGTH = 200;

function panelMessage(container: ContainerBuilder): PanelMessage {
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function usedTimes(count: number): string {
  return `used ${count} ${count === 1 ? "time" : "times"}`;
}

function divider(): SeparatorBuilder {
  return new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(SeparatorSpacingSize.Small);
}

export function shortcutCode(shortcut: string): string {
  return `\`!${shortcut}\``;
}

function rowHead(template: ReasonTemplate): string {
  return template.shortcut
    ? `**${shortcutCode(template.shortcut)}** · ${usedTimes(template.useCount)}`
    : `-# no shortcut · ${usedTimes(template.useCount)}`;
}

/** Shares `budget` characters so short texts stay whole and only the longest are cut. */
function fitContents(contents: readonly string[], budget: number): string[] {
  let remaining = budget;
  let limit = Number.POSITIVE_INFINITY;
  const shortestFirst = contents
    .map((content) => content.length)
    .sort((a, b) => a - b);
  for (const [index, length] of shortestFirst.entries()) {
    const share = Math.floor(remaining / (shortestFirst.length - index));
    if (length > share) {
      limit = share;
      break;
    }
    remaining -= length;
  }

  return contents.map((content) => truncateText(content, limit));
}

export function buildListMessage(
  list: ReasonTemplatePage,
  emojis: PanelEmojis,
  notice: string | null = null,
): PanelMessage {
  const container = new ContainerBuilder().setAccentColor(Color.Info);
  const title = `## ${emojis.reason} Reason templates\n-# ${plural(list.total, "template")} · shared with all mods · start any reason with \`!shortcut\``;

  if (notice) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${notice}`),
    );
  }

  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title))
    .addSeparatorComponents(divider());

  if (list.items.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "No templates yet.\nAdd one here, or tick **Save as template** when you set a reason. Templates show up in the reason autocomplete and in reason forms.",
      ),
    );
  }

  const fixedText = [notice ?? "", title, ...list.items.map(rowHead)].reduce(
    (total, text) => total + text.length + ROW_TEXT_MARGIN,
    0,
  );
  const contents = fitContents(
    list.items.map((template) => template.content),
    MESSAGE_TEXT_MAX_LENGTH - fixedText,
  );

  list.items.forEach((template, index) => {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `${rowHead(template)}\n${contents[index]}`,
          ),
        )
        .setOverflowMenuAccessory(
          buildOverflowMenu([
            {
              items: [
                {
                  label: "Edit",
                  customId: buildTemplateActionId(
                    "edit",
                    template.id,
                    list.page,
                  ),
                },
                {
                  label: "Delete",
                  customId: buildTemplateActionId(
                    "delete",
                    template.id,
                    list.page,
                  ),
                  danger: true,
                },
              ],
            },
          ]),
        ),
    );
  });

  container.addSeparatorComponents(divider());

  if (list.pages > 1) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(buildPageId(list.page - 1))
          .setLabel("Previous")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(list.page <= 1),
        new ButtonBuilder()
          .setCustomId(PAGE_INFO_ID)
          .setLabel(`Page ${list.page} of ${list.pages}`)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
        new ButtonBuilder()
          .setCustomId(buildPageId(list.page + 1))
          .setLabel("Next")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(list.page >= list.pages),
      ),
    );
  }

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(buildAddId())
        .setLabel("Add template")
        .setStyle(ButtonStyle.Primary),
    ),
  );

  return panelMessage(container);
}

export function buildDeleteConfirmMessage(
  template: ReasonTemplate,
  page: number,
): PanelMessage {
  const title = template.shortcut
    ? `### Delete ${shortcutCode(template.shortcut)}?`
    : "### Delete this template?";
  const footer = template.shortcut
    ? `-# Past cases keep their reason text. ${shortcutCode(template.shortcut)} stops working in new reasons.`
    : "-# Past cases keep their reason text.";

  const container = new ContainerBuilder()
    .setAccentColor(Color.Error)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${title}\n${quoteLines(truncateText(template.content, DELETE_PREVIEW_LENGTH), DELETE_PREVIEW_LENGTH * 2)}\n${footer}`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            buildTemplateActionId("deleteConfirm", template.id, page),
          )
          .setLabel("Delete")
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(buildPageId(page))
          .setLabel("Cancel")
          .setStyle(ButtonStyle.Secondary),
      ),
    );

  return panelMessage(container);
}

export function deletedNotice(template: ReasonTemplate | null): string {
  return template?.shortcut
    ? `Deleted ${shortcutCode(template.shortcut)}`
    : "Deleted a template";
}

export function addedNotice(template: ReasonTemplate): string {
  return template.shortcut
    ? `Added ${shortcutCode(template.shortcut)}`
    : "Added a template";
}

export function savedNotice(template: ReasonTemplate): string {
  return template.shortcut
    ? `Saved ${shortcutCode(template.shortcut)}`
    : "Saved the template";
}

export const MISSING_TEMPLATE_NOTICE = "That template was already deleted.";
