import {
  MenuActionItemBuilder,
  MenuActionItemStyle,
  OverflowMenuBuilder,
  OverflowMenuGroupBuilder,
  parseEmoji,
} from "discord.js";

export interface MenuItemOptions {
  label: string;
  customId: string;
  description?: string;
  /** Emoji string; empty for a bot emoji that hasn't synced yet. */
  emoji?: string;
  danger?: boolean;
}

export interface MenuGroupOptions {
  label?: string;
  items: readonly MenuItemOptions[];
}

function buildMenuItem(options: MenuItemOptions): MenuActionItemBuilder {
  const item = new MenuActionItemBuilder()
    .setLabel(options.label)
    .setCustomId(options.customId);

  if (options.description) {
    item.setDescription(options.description);
  }

  // Unlike ButtonBuilder, this builder rejects emoji strings.
  const emoji = options.emoji ? parseEmoji(options.emoji) : null;
  if (emoji) {
    item.setEmoji(
      emoji.id
        ? { id: emoji.id, name: emoji.name, animated: emoji.animated }
        : { name: emoji.name },
    );
  }

  if (options.danger) {
    item.setStyle(MenuActionItemStyle.Danger);
  }

  return item;
}

/** Discord allows 8 items in total, and counts each one toward a message's 40 components. */
export function buildOverflowMenu(
  groups: readonly MenuGroupOptions[],
): OverflowMenuBuilder {
  return new OverflowMenuBuilder().addGroups(
    groups
      .filter((group) => group.items.length > 0)
      .map((group) => {
        const builder = new OverflowMenuGroupBuilder().addComponents(
          group.items.map(buildMenuItem),
        );
        return group.label ? builder.setLabel(group.label) : builder;
      }),
  );
}
