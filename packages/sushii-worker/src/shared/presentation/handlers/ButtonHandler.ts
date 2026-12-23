import type {
  ButtonInteraction,
  CacheType,
  MenuActionItemInteraction,
} from "discord.js";

import MessageComponentHandler from "./MessageComponentHandler";

export type ButtonOrMenuItemInteraction<Cached extends CacheType = CacheType> =
  | ButtonInteraction<Cached>
  | MenuActionItemInteraction<Cached>;

export default abstract class ButtonHandler extends MessageComponentHandler {
  /**
   * Handles clicks on buttons and overflow menu items. Handlers whose custom
   * IDs are only ever on buttons can narrow this to ButtonInteraction.
   */
  abstract handleInteraction(
    interaction: ButtonOrMenuItemInteraction,
  ): Promise<void>;
}
