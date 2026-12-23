import type { Logger } from "pino";

import type { BotEmojiRepository } from "@/features/bot-emojis/domain";
import {
  ButtonHandler,
  type ButtonOrMenuItemInteraction,
} from "@/shared/presentation/handlers";
import {
  ANY_MOD_PERMISSION,
  requireMemberPermission,
} from "@/shared/presentation/requireMemberPermission";

import type { ReasonTemplateService } from "../../application/ReasonTemplateService";
import { REASON_TEMPLATE_LIMIT } from "../../application/ReasonTemplateService";
import type { PanelAction } from "../customIds";
import { buildModalId, matchPanelCustomId, parsePanelId } from "../customIds";
import type { ReasonTemplatesEmojis } from "../templateModal";
import {
  REASON_TEMPLATES_EMOJIS,
  requireModOnSubmit,
  showAndAwaitModal,
} from "../templateModal";
import {
  MISSING_TEMPLATE_NOTICE,
  addedNotice,
  buildDeleteConfirmMessage,
  buildListMessage,
  deletedNotice,
  savedNotice,
} from "../views/ReasonTemplatesPanelView";
import { buildReasonTemplateErrorMessage } from "../views/reasonTemplateErrors";
import {
  buildTemplateFormModal,
  readTemplateFields,
} from "../views/reasonTemplateModals";

type TemplateAction = Extract<PanelAction, { templateId: string }>;

export class ReasonTemplatesPanelButtonHandler extends ButtonHandler {
  customIDMatch = matchPanelCustomId;

  constructor(
    private readonly reasonTemplateService: ReasonTemplateService,
    private readonly emojiRepository: Pick<BotEmojiRepository, "getEmojis">,
    private readonly logger: Logger,
  ) {
    super();
  }

  async handleInteraction(
    interaction: ButtonOrMenuItemInteraction,
  ): Promise<void> {
    if (!interaction.inCachedGuild()) {
      throw new Error("Must be in guild.");
    }

    const action = parsePanelId(interaction.customId);
    if (!action) {
      return;
    }

    if (
      !(await requireMemberPermission(
        interaction,
        ANY_MOD_PERMISSION.flags,
        ANY_MOD_PERMISSION.name,
      ))
    ) {
      return;
    }

    const emojis = await this.emojiRepository.getEmojis(
      REASON_TEMPLATES_EMOJIS,
    );

    switch (action.action) {
      case "page":
      case "manage":
        // Older panels still have Manage buttons; the list now has their actions.
        await this.showList(interaction, action.page, emojis);
        return;
      case "add":
        await this.add(interaction, emojis);
        return;
      case "edit":
        await this.edit(interaction, action, emojis);
        return;
      case "delete":
        await this.confirmDelete(interaction, action, emojis);
        return;
      case "deleteConfirm":
        await this.delete(interaction, action, emojis);
        return;
    }
  }

  private async showList(
    interaction: ButtonOrMenuItemInteraction<"cached">,
    page: number,
    emojis: ReasonTemplatesEmojis,
    notice: string | null = null,
  ): Promise<void> {
    const list = await this.reasonTemplateService.list(
      interaction.guildId,
      page,
    );

    await interaction.update(buildListMessage(list, emojis, notice));
  }

  private async confirmDelete(
    interaction: ButtonOrMenuItemInteraction<"cached">,
    { templateId, page }: TemplateAction,
    emojis: ReasonTemplatesEmojis,
  ): Promise<void> {
    const template = await this.reasonTemplateService.get(
      interaction.guildId,
      templateId,
    );
    if (!template) {
      await this.showList(interaction, page, emojis, MISSING_TEMPLATE_NOTICE);
      return;
    }

    await interaction.update(buildDeleteConfirmMessage(template, page));
  }

  private async delete(
    interaction: ButtonOrMenuItemInteraction<"cached">,
    { templateId, page }: TemplateAction,
    emojis: ReasonTemplatesEmojis,
  ): Promise<void> {
    const template = await this.reasonTemplateService.get(
      interaction.guildId,
      templateId,
    );
    const deleted = template
      ? await this.reasonTemplateService.delete(
          interaction.guildId,
          templateId,
          "panel",
        )
      : false;

    this.logger.info(
      {
        guildId: interaction.guildId,
        templateId,
        deleted,
        userId: interaction.user.id,
      },
      "Reason template delete",
    );

    await this.showList(
      interaction,
      page,
      emojis,
      deleted ? deletedNotice(template) : MISSING_TEMPLATE_NOTICE,
    );
  }

  private async add(
    interaction: ButtonOrMenuItemInteraction<"cached">,
    emojis: ReasonTemplatesEmojis,
  ): Promise<void> {
    if (
      !(await this.reasonTemplateService.hasRoomFor(
        interaction.guildId,
        "panel",
      ))
    ) {
      await interaction.reply(
        buildReasonTemplateErrorMessage(
          { code: "limit_reached", limit: REASON_TEMPLATE_LIMIT },
          emojis,
        ),
      );
      return;
    }

    const submit = await showAndAwaitModal(
      interaction,
      buildTemplateFormModal(buildModalId("addModal"), null),
    );
    if (!submit || !(await requireModOnSubmit(submit, emojis))) {
      return;
    }

    const created = await this.reasonTemplateService.create(
      interaction.guildId,
      { ...readTemplateFields(submit.fields), createdBy: submit.user.id },
      "panel",
    );
    if (created.err) {
      await submit.reply(buildReasonTemplateErrorMessage(created.val, emojis));
      return;
    }

    // Unused and newest, so it sorts last; the service clamps to the last page.
    const list = await this.reasonTemplateService.list(
      interaction.guildId,
      Number.MAX_SAFE_INTEGER,
    );
    const message = buildListMessage(list, emojis, addedNotice(created.val));
    if (submit.isFromMessage()) {
      await submit.update(message);
    } else {
      await submit.reply(message);
    }
  }

  private async edit(
    interaction: ButtonOrMenuItemInteraction<"cached">,
    { templateId, page }: TemplateAction,
    emojis: ReasonTemplatesEmojis,
  ): Promise<void> {
    const template = await this.reasonTemplateService.get(
      interaction.guildId,
      templateId,
    );
    if (!template) {
      await this.showList(interaction, page, emojis, MISSING_TEMPLATE_NOTICE);
      return;
    }

    const submit = await showAndAwaitModal(
      interaction,
      buildTemplateFormModal(buildModalId("editModal"), template),
    );
    if (!submit || !(await requireModOnSubmit(submit, emojis))) {
      return;
    }

    const updated = await this.reasonTemplateService.update(
      interaction.guildId,
      templateId,
      readTemplateFields(submit.fields),
      "panel",
    );
    if (
      updated.err &&
      updated.val.code === "not_found" &&
      submit.isFromMessage()
    ) {
      const list = await this.reasonTemplateService.list(
        interaction.guildId,
        page,
      );
      await submit.update(
        buildListMessage(list, emojis, MISSING_TEMPLATE_NOTICE),
      );
      return;
    }

    if (updated.err) {
      await submit.reply(buildReasonTemplateErrorMessage(updated.val, emojis));
      return;
    }

    const list = await this.reasonTemplateService.list(
      interaction.guildId,
      page,
    );
    const message = buildListMessage(list, emojis, savedNotice(updated.val));
    if (submit.isFromMessage()) {
      await submit.update(message);
    } else {
      await submit.reply(message);
    }
  }
}
