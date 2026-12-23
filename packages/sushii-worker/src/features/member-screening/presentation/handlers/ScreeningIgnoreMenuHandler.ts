import customIds from "@/interactions/customIds";
import {
  ButtonHandler,
  type ButtonOrMenuItemInteraction,
} from "@/shared/presentation/handlers";

import {
  type IgnoreScreeningPostDeps,
  ignoreScreeningPost,
} from "./ignoreScreeningPost";

/** The "Ignore as" items in a screening post's overflow menu. */
export class ScreeningIgnoreMenuHandler extends ButtonHandler {
  customIDMatch = customIds.screeningIgnoreAs.match;

  constructor(private readonly deps: IgnoreScreeningPostDeps) {
    super();
  }

  async handleInteraction(
    interaction: ButtonOrMenuItemInteraction,
  ): Promise<void> {
    if (!interaction.inCachedGuild()) {
      throw new Error("Not a cached guild interaction");
    }

    const params = customIds.screeningIgnoreAs.matchParams(
      interaction.customId,
    );
    if (!params) {
      throw new Error("No screening ignore match");
    }

    await ignoreScreeningPost(interaction, this.deps, params);
  }
}
