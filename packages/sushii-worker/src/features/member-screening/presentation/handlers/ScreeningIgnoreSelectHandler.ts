import type { AnySelectMenuInteraction } from "discord.js";

import customIds from "@/interactions/customIds";
import { SelectMenuHandler } from "@/shared/presentation/handlers";

import {
  type IgnoreScreeningPostDeps,
  ignoreScreeningPost,
} from "./ignoreScreeningPost";

/** The Ignore dropdown, still on posts that predate the overflow menu. */
export class ScreeningIgnoreSelectHandler extends SelectMenuHandler {
  customIDMatch = customIds.screeningIgnore.match;

  constructor(private readonly deps: IgnoreScreeningPostDeps) {
    super();
  }

  async handleInteraction(
    interaction: AnySelectMenuInteraction,
  ): Promise<void> {
    if (!interaction.inCachedGuild() || !interaction.isStringSelectMenu()) {
      throw new Error("Not a cached guild string select interaction");
    }

    const params = customIds.screeningIgnore.matchParams(interaction.customId);
    if (!params) {
      throw new Error("No screening ignore match");
    }

    await ignoreScreeningPost(interaction, this.deps, {
      verdictId: params.verdictId,
      reason: interaction.values[0],
    });
  }
}
