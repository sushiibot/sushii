import { expect, mock, test } from "bun:test";
import type { Client, Interaction } from "discord.js";
import { ComponentType, InteractionType } from "discord.js";

import type { DeploymentService } from "@/features/deployment/application/DeploymentService";
import type { InteractionMetrics } from "@/shared/infrastructure/metrics/InteractionMetrics";
import { ButtonHandler } from "@/shared/presentation/handlers";

import InteractionRouter from "./InteractionRouter";

test("overflow menu items reach the button handlers", async () => {
  const handled = mock(async () => undefined);
  class MenuHandler extends ButtonHandler {
    customIDMatch = (id: string) =>
      id === "menu/item"
        ? { path: id, index: 0, params: {} }
        : (false as const);
    handleInteraction = handled;
  }

  const router = new InteractionRouter(
    { rest: {} } as unknown as Client,
    { isCurrentDeploymentActive: () => true } as unknown as DeploymentService,
    { recordInteraction: mock() } as unknown as InteractionMetrics,
  );
  router.addButtons(new MenuHandler());

  const no = () => false;
  const interaction = {
    id: "1029384756102938401",
    type: InteractionType.MessageComponent,
    componentType: ComponentType.MenuActionItem,
    customId: "menu/item",
    createdTimestamp: Date.now(),
    user: { id: "150443906511667200" },
    isChatInputCommand: no,
    isContextMenuCommand: no,
    isButton: no,
    isMenuActionItem: () => true,
    isAnySelectMenu: no,
    isModalSubmit: no,
  } as unknown as Interaction;

  await router.handleAPIInteraction(interaction);

  expect(handled).toHaveBeenCalledWith(interaction);
});
