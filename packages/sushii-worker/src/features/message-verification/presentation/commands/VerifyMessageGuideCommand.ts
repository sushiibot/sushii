import type { ChatInputCommandInteraction } from "discord.js";
import {
  ApplicationIntegrationType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";

import { SlashCommandHandler } from "@/shared/presentation/handlers";

import { createVerificationGuideMessage } from "../views/VerificationGuideView";

export class VerifyMessageGuideCommand extends SlashCommandHandler {
  command = new SlashCommandBuilder()
    .setName("verify-message-guide")
    .setDescription(
      "Learn how to request a verification code and look up a reported message.",
    )
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .toJSON();

  private readonly installUrl: string;

  constructor(applicationId: string) {
    super();
    this.installUrl = `https://discord.com/oauth2/authorize?client_id=${applicationId}&integration_type=1&scope=applications.commands`;
  }

  async handler(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.reply(createVerificationGuideMessage(this.installUrl));
  }
}
