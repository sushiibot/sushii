import type { ButtonInteraction, InteractionResponse } from "discord.js";
import {
  DiscordjsError,
  DiscordjsErrorCodes,
  EmbedBuilder,
  MessageFlags,
} from "discord.js";
import type { Logger } from "pino";

import customIds from "@/interactions/customIds";
import { getErrorMessage } from "@/interactions/responses/error";
import { ButtonHandler } from "@/shared/presentation/handlers";
import Color from "@/utils/colors";

import type { GiveawayEligibilityService } from "../../application/GiveawayEligibilityService";
import type { GiveawayEntryCountService } from "../../application/GiveawayEntryCountService";
import type { GiveawayEntryService } from "../../application/GiveawayEntryService";
import type { GiveawayService } from "../../application/GiveawayService";
import { buildRemoveEntryComponents } from "../views/GiveawayComponentBuilder";

export class GiveawayButtonHandler extends ButtonHandler {
  customIDMatch = customIds.giveawayEnterButton.match;

  constructor(
    private readonly giveawayService: GiveawayService,
    private readonly giveawayEntryService: GiveawayEntryService,
    private readonly giveawayEntryCountService: GiveawayEntryCountService,
    private readonly giveawayEligibilityService: GiveawayEligibilityService,
    private readonly logger: Logger,
  ) {
    super();
  }

  async handleInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.inCachedGuild()) {
      throw new Error("Not a guild interaction");
    }

    const alreadyEntered = await this.giveawayEntryService.hasUserEntered(
      interaction.message.id,
      interaction.user.id,
    );

    if (alreadyEntered) {
      await this.replyAlreadyEntered(interaction);
      return;
    }

    // Get giveaway and check eligibility
    const giveaway = await this.giveawayService.getGiveaway(
      interaction.guildId,
      interaction.message.id,
    );

    if (!giveaway) {
      const embed = new EmbedBuilder()
        .setTitle("Giveaway not found")
        .setDescription(
          "Hmm... I either couldn't find this giveaway or it might have been deleted.",
        )
        .setColor(Color.Error);

      await interaction.reply({
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
      });

      return;
    }

    // Winners may already be drawn, so a new entry could never win
    if (giveaway.isEnded || giveaway.isExpired()) {
      await this.replyEnded(interaction);
      return;
    }

    // Check eligibility
    const eligibility = await this.giveawayEligibilityService.checkEligibility(
      giveaway,
      interaction.member,
    );

    if (!eligibility.eligible) {
      const embed = new EmbedBuilder()
        .setTitle("You're not eligible to enter this giveaway :(")
        .setColor(Color.Error)
        .setDescription(eligibility.reason);

      await interaction.reply({
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
      });

      return;
    }

    const result = await this.giveawayEntryService.addEntry(
      giveaway.id,
      interaction.user.id,
    );

    // Ended or deleted while checking eligibility
    if (result === "not_active") {
      await this.replyEnded(interaction);
      return;
    }

    // A second click got in first
    if (result === "already_entered") {
      await this.replyAlreadyEntered(interaction);
      return;
    }

    this.giveawayEntryCountService.requestUpdate(
      giveaway.id,
      interaction.message,
    );

    const embed = new EmbedBuilder()
      .setTitle("You've entered the giveaway!")
      .setColor(Color.Success);

    await interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
    });
  }

  private async replyEnded(
    interaction: ButtonInteraction<"cached">,
  ): Promise<void> {
    await interaction.reply(
      getErrorMessage(
        "Giveaway ended",
        "This giveaway has already ended.",
        true,
      ),
    );
  }

  private async replyAlreadyEntered(
    interaction: ButtonInteraction<"cached">,
  ): Promise<void> {
    const embed = new EmbedBuilder()
      .setTitle("You've already entered the giveaway!")
      .setDescription("You can remove your entry below.")
      .setColor(Color.Error);

    const removeEntryMsg = await interaction.reply({
      embeds: [embed],
      components: buildRemoveEntryComponents(),
      flags: MessageFlags.Ephemeral,
    });

    await this.awaitRemoveEntryButton(interaction, removeEntryMsg);
  }

  private async awaitRemoveEntryButton(
    interaction: ButtonInteraction<"cached">,
    interactionResp: InteractionResponse<true>,
  ): Promise<void> {
    const giveawayId = interaction.message.id;
    const userId = interaction.user.id;

    // Call awaitMessageComponent on the message instead of interactionResponse
    const msg = await interactionResp.fetch();

    let click;
    try {
      click = await msg.awaitMessageComponent({
        // 2 Minutes
        time: 1000 * 60 * 2,
      });
    } catch (err) {
      const timedOut =
        err instanceof DiscordjsError &&
        err.code === DiscordjsErrorCodes.InteractionCollectorError;
      if (!timedOut) {
        throw err;
      }

      this.logger.debug(
        { giveawayId, userId },
        "Remove entry button timed out",
      );

      // The remove button no longer works, so remove the prompt
      await interactionResp.delete();
      return;
    }

    const result = await this.giveawayEntryService.removeEntry(
      giveawayId,
      userId,
    );

    if (result === "not_active") {
      const embed = new EmbedBuilder()
        .setTitle("Giveaway ended")
        .setDescription(
          "This giveaway has already ended, so your entry can no longer be removed.",
        )
        .setColor(Color.Error);

      await click.update({ embeds: [embed], components: [] });
      return;
    }

    if (result === "removed") {
      this.giveawayEntryCountService.requestUpdate(
        giveawayId,
        interaction.message,
      );
    }

    const embed = new EmbedBuilder()
      .setTitle("Entry deleted")
      .setDescription(
        "You've deleted your giveaway entry. You can enter again by clicking the original giveaway button.",
      )
      .setColor(Color.Success);

    await click.update({
      embeds: [embed],
      components: [],
    });
  }
}
