import type { MessageComponentInteraction } from "discord.js";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import type { Logger } from "pino";

import { requireMemberPermission } from "@/shared/presentation/requireMemberPermission";

import type { ScreeningPostRenderer } from "../../application/ScreeningPostRenderer";
import type { ScreeningMetrics } from "../../domain/ScreeningMetrics";
import type { ScreeningVerdictRepository } from "../../domain/repositories/ScreeningVerdictRepository";
import { IGNORE_REASONS, type IgnoreReason } from "../../domain/types";

export interface IgnoreScreeningPostDeps {
  verdictRepo: ScreeningVerdictRepository;
  renderer: Pick<ScreeningPostRenderer, "renderPost">;
  metrics: ScreeningMetrics;
  logger: Logger;
}

function isIgnoreReason(value: string | undefined): value is IgnoreReason {
  return IGNORE_REASONS.some((reason) => reason === value);
}

/** Marks the clicked screening post ignored for `reason` and re-renders it. */
export async function ignoreScreeningPost(
  interaction: MessageComponentInteraction<"cached">,
  { verdictRepo, renderer, metrics, logger }: IgnoreScreeningPostDeps,
  input: { verdictId: string; reason: string | undefined },
): Promise<void> {
  if (
    !(await requireMemberPermission(
      interaction,
      PermissionFlagsBits.ManageMessages,
      "Manage Messages",
    ))
  ) {
    return;
  }

  const { reason } = input;
  if (!isIgnoreReason(reason)) {
    await interaction.reply({
      content: "Unknown ignore reason.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const verdictId = Number(input.verdictId);
  if (!Number.isSafeInteger(verdictId) || verdictId <= 0) {
    throw new Error("Invalid screening verdict id", {
      cause: { verdictId: input.verdictId },
    });
  }

  const verdict = await verdictRepo.findById(verdictId);
  if (!verdict || verdict.guildId !== interaction.guildId) {
    await interaction.reply({
      content: "This flag no longer exists.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const postMessageId = interaction.message.id;
  const changed = await verdictRepo.setIgnored(
    postMessageId,
    interaction.user.id,
    reason,
    new Date(),
  );

  if (changed.length === 0) {
    // defer: ack-only, nothing changed so there is nothing new to render
    await interaction.deferUpdate();
    return;
  }

  const container = await renderer.renderPost(postMessageId);
  if (!container) {
    throw new Error("Ignored screening post has no verdict", {
      cause: { postMessageId },
    });
  }

  await interaction.update({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });

  metrics.recordOutcome("ignored", { source: "button", reason });
  logger.info(
    {
      guildId: interaction.guildId,
      postMessageId,
      verdictId: verdict.id,
      reason,
      executorId: interaction.user.id,
      changed: changed.length,
    },
    "Screening post ignored",
  );
}
