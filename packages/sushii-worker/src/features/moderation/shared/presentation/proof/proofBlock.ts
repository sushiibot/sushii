import { ButtonBuilder, ButtonStyle, escapeMarkdown } from "discord.js";

import type { BotEmojiNameType, EmojiMap } from "@/features/bot-emojis/domain";
import { quoteMarkdownString } from "@/utils/markdown";

import type { CaseProof } from "../../domain/entities/CaseProof";
import { splitCaseAttachments } from "../caseMedia";
import { buildAddProofCustomId } from "./customIds";
import { withEmoji } from "./reasonBlock";

export const PROOF_EMOJIS = [
  "lock",
  "attachment",
] as const satisfies readonly BotEmojiNameType[];

export type ProofEmojis = EmojiMap<typeof PROOF_EMOJIS>;

type ProofEntry = Pick<
  CaseProof,
  | "authorId"
  | "createdAt"
  | "content"
  | "attachments"
  | "sourceMessageUrl"
  | "sourceAuthorId"
  | "sourceContent"
> &
  Partial<Pick<CaseProof, "source">>;

export function proofHeading(emojis: ProofEmojis): string {
  return `**${withEmoji(emojis.lock, "Proof")}** · mods only`;
}

/** Stops at brackets and parens so a masked link's `[text](` still matches around it. */
const URL_SPAN = /<https?:\/\/[^\s>]+>|https?:\/\/[^\s<>()[\]]+/g;
const PLACEHOLDER = /\uE000(\d+)\uE001/g;

/** Escapes copied message text without putting backslashes into its URLs. */
function escapeQuotedText(text: string): string {
  const urls: string[] = [];
  const masked = text.replace(URL_SPAN, (url) => {
    urls.push(url);
    return `\uE000${urls.length - 1}\uE001`;
  });

  return escapeMarkdown(masked, {
    maskedLink: true,
    heading: true,
    bulletedList: true,
    numberedList: true,
  })
    .replace(/^(\s*)-#/gm, "$1\\-#")
    .replace(PLACEHOLDER, (_, index: string) => urls[Number(index)]);
}

function fileCount(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

/** Suggested proof is stored as one label and a list of raw links per channel.
 * Keep the original row for deduplication and the full case detail view. */
export function compactProofEntryText(
  proof: ProofEntry,
  emojis: ProofEmojis,
): string {
  const { content } = proof;
  if (proof.source !== "suggestion" || !content) {
    return proofEntryText(proof, emojis);
  }

  // AutoMod rule names may contain separators and URLs.
  const separator = content.lastIndexOf(" · ");
  if (separator === -1) {
    return content;
  }
  const label = content.slice(0, separator);
  const links = content.slice(separator + 3);
  const heading = label.replace(
    /^(?:💬|🗑️) (\d+ (?:deleted )?messages?) in (<#\d+>)/u,
    "$2 **$1**",
  );
  return `${heading}\n${links}`;
}

export function proofEntryText(
  proof: ProofEntry,
  _emojis: ProofEmojis,
): string {
  const files = proof.attachments.filter(Boolean).length;
  const meta = [
    proof.authorId ? `<@${proof.authorId}>` : "Unknown mod",
    `<t:${Math.floor(proof.createdAt.getTime() / 1000)}:R>`,
    files > 0 ? fileCount(files) : null,
    proof.sourceAuthorId ? `message from <@${proof.sourceAuthorId}>` : null,
  ].filter((part) => part !== null);

  const lines = [`-# ${meta.join(" · ")}`];
  if (proof.content) {
    lines.push(proof.content);
  }
  if (proof.sourceContent) {
    lines.push(quoteMarkdownString(escapeQuotedText(proof.sourceContent)));
  }
  if (proof.sourceMessageUrl) {
    lines.push(proof.sourceMessageUrl);
  }

  return lines.join("\n");
}

function splitProofAttachments(
  proofs: readonly Pick<CaseProof, "attachments">[],
) {
  return splitCaseAttachments(proofs.flatMap((proof) => proof.attachments));
}

/** URLs a Media Gallery can show, in proof order. */
export function proofMediaUrls(
  proofs: readonly Pick<CaseProof, "attachments">[],
): string[] {
  return splitProofAttachments(proofs).media;
}

/** Raw URLs for files a gallery can't show. */
export function proofFileLinks(
  proofs: readonly Pick<CaseProof, "attachments">[],
): string[] {
  return splitProofAttachments(proofs).links;
}

export function addProofButton(
  caseIds: string[],
  emojis: ProofEmojis,
  opts: { disabled?: boolean } = {},
): ButtonBuilder {
  const button = new ButtonBuilder()
    .setCustomId(buildAddProofCustomId(caseIds))
    .setStyle(ButtonStyle.Primary)
    .setLabel("Add proof")
    .setDisabled(opts.disabled ?? false);

  if (emojis.attachment) {
    button.setEmoji(emojis.attachment);
  }

  return button;
}
