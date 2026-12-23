import opentelemetry, { SpanStatusCode } from "@opentelemetry/api";
import type {
  AnySelectMenuInteraction,
  AutocompleteFocusedOption,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  Client,
  ContextMenuCommandInteraction,
  Interaction,
  ModalSubmitInteraction,
  RESTPostAPIApplicationCommandsJSONBody,
  RESTPutAPIApplicationCommandsResult,
  RESTPutAPIApplicationGuildCommandsResult,
} from "discord.js";
import {
  ApplicationCommandType,
  Collection,
  ComponentType,
  DiscordAPIError,
  InteractionType,
  RESTJSONErrorCodes,
  Routes,
} from "discord.js";

import type { DeploymentService } from "@/features/deployment/application/DeploymentService";
import {
  type ProductEventName,
  type ProductEventTracker,
  noopProductEvents,
} from "@/features/product-analytics/domain/ProductEvent";
import {
  audienceForHandler,
  featureForHandler,
} from "@/features/product-analytics/domain/features";
import {
  type ReplyableInteraction,
  interactionReplyErrorInternal,
} from "@/interactions/responses/error";
import { config } from "@/shared/infrastructure/config";
import { scrubUrl } from "@/shared/infrastructure/logRedaction";
import log from "@/shared/infrastructure/logger";
import type { InteractionMetrics } from "@/shared/infrastructure/metrics/InteractionMetrics";
import type {
  AutocompleteHandler,
  ButtonHandler,
  ButtonOrMenuItemInteraction,
  ModalHandler,
  SelectMenuHandler,
  SlashCommandHandler,
} from "@/shared/presentation/handlers";
import type ContextMenuHandler from "@/shared/presentation/handlers/ContextMenuHandler";
import getFullCommandName from "@/utils/getFullCommandName";
import parseValidationError from "@/utils/parseValidationError";

import { CommandIdCache } from "./CommandIdCache";

const tracer = opentelemetry.trace.getTracer("interaction-client");

function getInteractionSpanName(type: InteractionType): string {
  switch (type) {
    case InteractionType.ApplicationCommand:
      return "discord.interaction.command";
    case InteractionType.ApplicationCommandAutocomplete:
      return "discord.interaction.autocomplete";
    case InteractionType.MessageComponent:
      return "discord.interaction.component";
    case InteractionType.ModalSubmit:
      return "discord.interaction.modal";
    default:
      return "discord.interaction";
  }
}

// For JSON.stringify()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(BigInt.prototype as any).toJSON = function (): string {
  return this.toString();
};

/**
 * Represents a focused option in an autocomplete interaction with its command path
 */
export interface FocusedOption {
  /** The full command path (e.g., "command.subgroup.subcommand") */
  path: string;
  /** The Discord.js focused option data */
  option: AutocompleteFocusedOption;
}

/**
 * Finds the focused option in an autocomplete interaction and builds its command path.
 * Handles nested command structures like command > subcommand group > subcommand.
 *
 * @param interaction - The Discord autocomplete interaction
 * @returns Object containing the command path and focused option, or undefined if none found
 *
 * @example
 * For "/tag get" command with focused "name" option:
 * Returns: { path: "tag.get", option: { name: "name", value: "user_input" } }
 *
 * For "/notification delete" command with focused "type" option:
 * Returns: { path: "notification.delete", option: { name: "type", value: "user_input" } }
 */
export function findFocusedOption(
  interaction: AutocompleteInteraction,
): FocusedOption | undefined {
  const parents = [interaction.commandName];

  const subGroup = interaction.options.getSubcommandGroup();
  if (subGroup) {
    parents.push(subGroup);
  }

  const subCommand = interaction.options.getSubcommand(false);
  if (subCommand) {
    parents.push(subCommand);
  }

  const focusedOption = interaction.options.getFocused(true);

  return {
    path: parents.join("."),
    option: focusedOption,
  };
}

export function productEventNameFor(
  interaction: Interaction,
): ProductEventName | undefined {
  if (interaction.isChatInputCommand()) {
    return "interaction.command";
  }
  if (interaction.isContextMenuCommand()) {
    return "interaction.context_menu";
  }
  if (interaction.isButton() || interaction.isMenuActionItem()) {
    return "interaction.button";
  }
  if (interaction.isAnySelectMenu()) {
    return "interaction.select";
  }
  if (interaction.isModalSubmit()) {
    return "interaction.modal";
  }
  return undefined;
}

export type AfterCommandHook = (
  interaction: ChatInputCommandInteraction,
) => Promise<void>;

export default class InteractionRouter {
  /**
   * Runs after a slash command handler finishes without throwing. Must not throw.
   */
  private afterCommandHook: AfterCommandHook | null = null;

  private productEvents: ProductEventTracker = noopProductEvents;

  /**
   * Discord client
   */
  private client: Client;

  /**
   * Deployment service for checking if current deployment is active
   */
  private deploymentService: DeploymentService;

  /**
   * Metrics for recording interaction events
   */
  private interactionMetrics: InteractionMetrics;

  /**
   * Global command handlers
   */
  private commands: Collection<string, SlashCommandHandler>;

  /**
   * Guild-specific command handlers, keyed by guild ID.
   * Commands here are registered only to their respective guilds.
   */
  private guildCommands: Map<string, Collection<string, SlashCommandHandler>>;

  /**
   * Guild IDs whose commands should be cleared on the next register() call.
   * Use this when a guild is removed from a command's registeredGuilds so the
   * stale commands are deleted from Discord rather than left as ghost entries.
   */
  private guildsToClear: Set<string>;

  /**
   * Autocomplete handlers
   */
  private autocompleteHandlers: Collection<string, AutocompleteHandler>;

  /**
   * Context menu handlers
   */
  private contextMenuHandlers: Collection<string, ContextMenuHandler>;

  /**
   * Modal handlers. This is only for *pure* handlers, if modals require some
   * side effects or logic, they should be handled in the command handler with
   * await modals.
   */
  private modalHandlers: ModalHandler[];

  /**
   * Button handlers
   */
  private buttonHandlers: ButtonHandler[];

  /**
   * select menu handlers
   */
  private selectMenuHandlers: SelectMenuHandler[];

  /**
   * Command IDs for rendering clickable command mentions
   */
  public readonly commandIdCache: CommandIdCache;

  constructor(
    client: Client,
    deploymentService: DeploymentService,
    interactionMetrics: InteractionMetrics,
  ) {
    this.client = client;
    this.deploymentService = deploymentService;
    this.interactionMetrics = interactionMetrics;
    this.commands = new Collection();
    this.guildCommands = new Map();
    this.guildsToClear = new Set();
    this.autocompleteHandlers = new Collection();
    this.modalHandlers = [];
    this.buttonHandlers = [];
    this.selectMenuHandlers = [];
    this.contextMenuHandlers = new Collection();
    this.commandIdCache = new CommandIdCache(
      client.rest,
      config.discord.applicationId,
      {
        isKnown: (name, guildId) =>
          this.commands.has(name) ||
          (guildId !== undefined &&
            (this.guildCommands.get(guildId)?.has(name) ?? false)),
        guildIds: () => this.guildCommands.keys(),
      },
    );
  }

  /**
   * Add multiple commands to register and handle
   *
   * @param commands SlashCommands to add
   */
  public addCommands(...commands: SlashCommandHandler[]): void {
    commands.forEach((c) => this.addCommand(c));
  }

  /**
   * Add a new command to register and handle
   *
   * @param command SlashCommand to add
   */
  public addCommand(command: SlashCommandHandler): void {
    if (command.registeredGuilds) {
      for (const guildId of command.registeredGuilds) {
        const guildHandlers =
          this.guildCommands.get(guildId) ??
          new Collection<string, SlashCommandHandler>();
        this.guildCommands.set(guildId, guildHandlers);
        guildHandlers.set(command.command.name, command);
      }
    } else {
      this.commands.set(command.command.name, command);
    }
  }

  /**
   * Mark guilds whose commands should be cleared on the next register() call.
   * Use this when a guild is retired from a command's registeredGuilds so the
   * stale commands are deleted from Discord rather than left as ghost entries.
   *
   * @param guildIds Guild IDs to clear commands for
   */
  public clearGuildCommands(...guildIds: string[]): void {
    for (const guildId of guildIds) {
      this.guildsToClear.add(guildId);
    }
  }

  /**
   * Add autocomplete handlers with conflict detection
   *
   * @param handlers AutocompleteHandlers to add
   */
  public addAutocompleteHandlers(...handlers: AutocompleteHandler[]): void {
    handlers.forEach((handler) => {
      const paths = handler.getPaths();

      for (const path of paths) {
        const existingHandler = this.autocompleteHandlers.get(path);

        if (existingHandler) {
          // Allow same handler instance to register multiple times (idempotent)
          if (existingHandler === handler) {
            continue;
          }

          // Prevent different handlers from claiming the same path
          throw new Error(
            `Autocomplete path conflict: '${path}' is already registered by ` +
              `${existingHandler.constructor.name}, cannot register ${handler.constructor.name}. ` +
              `Each autocomplete path must be handled by exactly one handler instance.`,
          );
        }

        this.autocompleteHandlers.set(path, handler);

        log.trace(
          {
            path,
            handlerClass: handler.constructor.name,
            totalPaths: paths.length,
          },
          "Registered autocomplete handler",
        );
      }
    });
  }

  /**
   * Add a new context menu handler to register and handle
   *
   * @param command ContextMenuHandler to add
   */
  public addContextMenus(...ctxMenuHandlers: ContextMenuHandler[]): void {
    ctxMenuHandlers.forEach((ctxMenuHandler) => {
      this.contextMenuHandlers.set(ctxMenuHandler.command.name, ctxMenuHandler);
    });
  }

  /**
   * Add a pure modal handler
   *
   * @param modalHandler ModalHandler to add
   */
  public addModalHandlers(...modalHandlers: ModalHandler[]): void {
    this.modalHandlers.push(...modalHandlers);
  }

  /**
   * Add a pure component handler
   *
   * @param buttonHandlers ButtonHandler to add
   */
  public addButtons(...buttonHandlers: ButtonHandler[]): void {
    this.buttonHandlers.push(...buttonHandlers);
  }

  /**
   * Add a pure component handler
   *
   * @param componentHandlers SelectMenuHandlers to add
   */
  public addSelectMenus(...componentHandlers: SelectMenuHandler[]): void {
    this.selectMenuHandlers.push(...componentHandlers);
  }

  /**
   *
   * @returns array of commands to register
   */
  public getCommandsArray(): RESTPostAPIApplicationCommandsJSONBody[] {
    const slashCmds = Array.from(this.commands.values()).map((c) => c.command);
    const contextMenus = Array.from(this.contextMenuHandlers.values()).map(
      (c) => c.command,
    );

    return [...slashCmds, ...contextMenus];
  }

  /**
   * Validate autocomplete handler registrations
   */
  private validateAutocompleteHandlers(): void {
    const registrationMap = new Map<string, string[]>();

    // Group paths by handler class for reporting
    for (const [path, handler] of this.autocompleteHandlers.entries()) {
      const className = handler.constructor.name;
      const existing = registrationMap.get(className) || [];
      existing.push(path);
      registrationMap.set(className, existing);
    }

    log.info(
      {
        totalHandlers: registrationMap.size,
        totalPaths: this.autocompleteHandlers.size,
        registrations: Object.fromEntries(registrationMap),
      },
      "Autocomplete handler validation complete",
    );

    // Validate that each handler has at least one path
    for (const [className, paths] of registrationMap.entries()) {
      if (paths.length === 0) {
        log.warn(
          { className },
          "Autocomplete handler registered with no paths",
        );
      }
    }
  }

  /**
   * Register all slash commands via REST api
   *
   * @returns
   */
  public async register(): Promise<void> {
    // Validate autocomplete handlers before registering commands
    this.validateAutocompleteHandlers();

    log.info("registering %s global commands...", this.commands.size);

    try {
      const registered = (await this.client.rest.put(
        Routes.applicationCommands(config.discord.applicationId),
        { body: this.getCommandsArray() },
      )) as RESTPutAPIApplicationCommandsResult;
      if (Array.isArray(registered)) {
        this.commandIdCache.setGlobal(registered);
      } else {
        log.warn(
          { responseType: typeof registered },
          "global command registration returned a non-array, skipping command ID cache",
        );
      }
    } catch (err) {
      log.error(err, "error registering global commands");
    }

    for (const [guildId, handlers] of this.guildCommands) {
      const body = [...handlers.values()].map((h) => h.command);
      log.info(
        { guildId, count: body.length },
        "registering guild-specific commands",
      );
      try {
        const registered = (await this.client.rest.put(
          Routes.applicationGuildCommands(
            config.discord.applicationId,
            guildId,
          ),
          { body },
        )) as RESTPutAPIApplicationGuildCommandsResult;
        if (Array.isArray(registered)) {
          this.commandIdCache.setGuild(guildId, registered);
        } else {
          log.warn(
            { guildId, responseType: typeof registered },
            "guild command registration returned a non-array, skipping command ID cache",
          );
        }
      } catch (err) {
        log.error({ err, guildId }, "error registering guild commands");
      }
    }

    for (const guildId of this.guildsToClear) {
      log.info({ guildId }, "clearing stale guild commands");
      try {
        await this.client.rest.put(
          Routes.applicationGuildCommands(
            config.discord.applicationId,
            guildId,
          ),
          { body: [] },
        );
      } catch (err) {
        log.error({ err, guildId }, "error clearing guild commands");
      }
    }

    log.info("commands registered!");
  }

  public setProductEvents(tracker: ProductEventTracker): void {
    this.productEvents = tracker;
  }

  private handlerNameFor(interaction: Interaction): string | undefined {
    if (interaction.isChatInputCommand()) {
      const guildCommand = interaction.guildId
        ? this.guildCommands
            .get(interaction.guildId)
            ?.get(interaction.commandName)
        : undefined;
      const handler =
        guildCommand ?? this.commands.get(interaction.commandName);
      return handler?.constructor.name;
    }
    if (interaction.isContextMenuCommand()) {
      return this.contextMenuHandlers.get(interaction.commandName)?.constructor
        .name;
    }

    let handlers: readonly (ButtonHandler | SelectMenuHandler | ModalHandler)[];
    if (interaction.isButton() || interaction.isMenuActionItem()) {
      handlers = this.buttonHandlers;
    } else if (interaction.isAnySelectMenu()) {
      handlers = this.selectMenuHandlers;
    } else if (interaction.isModalSubmit()) {
      handlers = this.modalHandlers;
    } else {
      return undefined;
    }

    const { customId } = interaction;
    return handlers.find((handler) => handler.customIDMatch(customId) !== false)
      ?.constructor.name;
  }

  /** Records the route, never the custom ID or options, which can hold IDs and user input. */
  private trackInteraction(
    interaction: Interaction,
    status: "success" | "error",
  ): void {
    const name = productEventNameFor(interaction);
    if (!name) {
      return;
    }

    try {
      const handlerName = this.handlerNameFor(interaction);
      const audience = audienceForHandler(handlerName);
      this.productEvents.track({
        name,
        feature: featureForHandler(handlerName),
        userId: interaction.user.id,
        guildId: interaction.guildId,
        props: {
          route: interaction.isChatInputCommand()
            ? getFullCommandName(interaction)
            : (handlerName ?? "unmatched"),
          status,
          ...(audience && { audience }),
        },
      });
    } catch (err) {
      // Best-effort: analytics must never turn into a failed interaction.
      log.warn({ err }, "Failed to track interaction");
    }
  }

  private async safeReplyInternalError(
    interaction: ReplyableInteraction,
  ): Promise<void> {
    const traceId = opentelemetry.trace.getActiveSpan()?.spanContext().traceId;
    try {
      await interactionReplyErrorInternal(interaction, traceId);
    } catch (replyErr) {
      log.warn(
        {
          err: replyErr,
          interactionId: interaction.id,
          interactionType: interaction.type,
          traceId,
        },
        "error replying with internal error",
      );
    }
  }

  /**
   * Handle an slash command
   *
   * @param interaction slash command interaction
   * @returns
   */
  private async handleSlashCommandInteraction(
    interaction: ChatInputCommandInteraction,
  ): Promise<boolean> {
    const command =
      this.commands.get(interaction.commandName) ??
      this.guildCommands
        .get(interaction.guildId ?? "")
        ?.get(interaction.commandName);

    if (!command) {
      log.error(`received unknown command: ${interaction.commandName}`);
      return false;
    }

    log.info(
      {
        command: getFullCommandName(interaction),
        guildId: interaction.guildId,
        userId: interaction.user.id,
      },
      "received command",
    );

    try {
      log.info(
        {
          command: getFullCommandName(interaction),
          guildId: interaction.guildId,
          userId: interaction.user.id,
        },
        "running command",
      );

      await command.handler(interaction);
    } catch (e) {
      // Extract validation error details if available
      const validationError = parseValidationError(e);

      if (validationError) {
        // Log detailed validation error with all individual errors in one structured log
        log.error(
          {
            err: e,
            command: getFullCommandName(interaction),
            guildId: interaction.guildId,
            userId: interaction.user.id,
            validationError: {
              name: validationError.name,
              message: validationError.message,
              // Include rich description if available
              description: validationError.description,
              // Flatten aggregate errors with rich descriptions for easy viewing
              errors: validationError.aggregateErrors?.map((err) => ({
                name: err.name,
                validator: err.validator,
                message: err.message,
                description: err.description, // Rich formatted error details
                given: err.given,
                expected: err.expected,
              })),
              // Include property errors with descriptions if present
              propertyErrors: validationError.propertyErrors?.map(
                (propErr) => ({
                  property: propErr.property,
                  error: {
                    name: propErr.error.name,
                    message: propErr.error.message,
                    description: propErr.error.description, // Rich formatted error details
                    validator: propErr.error.validator,
                    given: propErr.error.given,
                    expected: propErr.error.expected,
                  },
                }),
              ),
              // Total count for quick reference
              errorCount:
                (validationError.aggregateErrors?.length ?? 0) +
                (validationError.propertyErrors?.length ?? 0),
            },
          },
          "Validation error in command %s (%d error(s))",
          interaction.commandName,
          (validationError.aggregateErrors?.length ?? 0) +
            (validationError.propertyErrors?.length ?? 0),
        );
      } else {
        log.error(
          {
            err: e,
            command: getFullCommandName(interaction),
            guildId: interaction.guildId,
            userId: interaction.user.id,
          },
          "error running command",
        );
      }

      await this.safeReplyInternalError(interaction);

      // Failure
      return false;
    }

    if (this.afterCommandHook) {
      await this.afterCommandHook(interaction);
    }

    return true;
  }

  setAfterCommandHook(hook: AfterCommandHook): void {
    this.afterCommandHook = hook;
  }

  /**
   * Handle an autocomplete interaction
   *
   * @param interaction autocomplete interaction
   * @returns
   */
  private async handleAutocompleteInteraction(
    interaction: AutocompleteInteraction,
  ): Promise<boolean> {
    // Find focused option path, e.g. notification.delete
    const focusedOption = findFocusedOption(interaction);

    if (!focusedOption) {
      log.error(
        {
          commandName: interaction.commandName,
          guildId: interaction.guildId,
          userId: interaction.user.id,
        },
        "No focused option found for autocomplete",
      );

      return false;
    }

    const autocomplete = this.autocompleteHandlers.get(focusedOption.path);

    if (!autocomplete) {
      log.error(
        {
          path: focusedOption.path,
          commandName: interaction.commandName,
          guildId: interaction.guildId,
          userId: interaction.user.id,
          availablePaths: Array.from(this.autocompleteHandlers.keys()),
        },
        "Unknown autocomplete path",
      );

      // Provide empty response to prevent Discord timeout
      try {
        await interaction.respond([]);
      } catch (responseError) {
        log.warn(
          { err: responseError },
          "Failed to send empty autocomplete response",
        );
      }

      return false;
    }

    log.debug(
      {
        path: focusedOption.path,
        option: focusedOption.option,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        handlerClass: autocomplete.constructor.name,
      },
      "Processing autocomplete",
    );

    try {
      await autocomplete.handler(interaction, focusedOption.option);
      return true;
    } catch (err) {
      log.error(
        {
          err: err,
          path: focusedOption.path,
          handlerClass: autocomplete.constructor.name,
          guildId: interaction.guildId,
          userId: interaction.user.id,
          optionName: focusedOption.option.name,
          optionValue: focusedOption.option.value,
        },
        "Error in autocomplete handler",
      );

      return false;
    }
  }

  /**
   * Handle an application command, this can be a slash command or a context menu interaction
   *
   * @param interaction application interaction
   * @returns
   */
  private async handleContextMenuInteraction(
    interaction: ContextMenuCommandInteraction,
  ): Promise<boolean> {
    const command = this.contextMenuHandlers.get(interaction.commandName);

    if (!command) {
      log.error(`received unknown command: ${interaction.commandName}`);
      return false;
    }

    log.info("received %s command", interaction.commandName);

    try {
      await command.handler(interaction);
    } catch (e) {
      log.error(
        {
          err: e,
          command: interaction.commandName,
          guildId: interaction.guildId,
          userId: interaction.user.id,
        },
        "error running context menu command",
      );

      await this.safeReplyInternalError(interaction);

      return false;
    }

    return true;
  }

  /**
   * Handle a pure modal submit interaction
   *
   * @param interaction modal submit interaction
   */
  private async handleModalSubmit(
    interaction: ModalSubmitInteraction,
  ): Promise<boolean> {
    const modalHandler = this.modalHandlers.find(
      (handler) => handler.customIDMatch(interaction.customId) !== false,
    );

    if (!modalHandler) {
      // May be handled by an inline awaitModalSubmit collector
      log.debug(
        "no registered modal handler for custom id: %s",
        interaction.customId,
      );

      return true;
    }

    log.info("received %s modal submit", interaction.customId);

    try {
      await modalHandler.handleModalSubmit(interaction);
    } catch (e) {
      if (
        e instanceof DiscordAPIError &&
        e.code === RESTJSONErrorCodes.UnknownInteraction
      ) {
        log.warn(
          { err: e, interactionId: interaction.id },
          "stale interaction token (modal)",
        );
        return true;
      }

      log.error(
        {
          err: e,
          interactionId: interaction.id,
          customId: scrubUrl(interaction.customId),
          handler: modalHandler.constructor.name,
          guildId: interaction.guildId,
          userId: interaction.user.id,
        },
        "error handling modal",
      );

      await this.safeReplyInternalError(interaction);

      return false;
    }

    return true;
  }

  /**
   * Handle a click on a button or an overflow menu item
   *
   * @param interaction button or menu item interaction
   */
  private async handleButtonSubmit(
    interaction: ButtonOrMenuItemInteraction,
  ): Promise<boolean> {
    // TODO: button / select menu handlers don't really need to be a collection
    // as we are always iterating through all handlers
    const buttonHandler = this.buttonHandlers.find(
      (handler) => handler.customIDMatch(interaction.customId) !== false,
    );

    if (!buttonHandler) {
      // May be handled by an inline awaitMessageComponent collector
      log.debug(
        "no registered button handler for custom id: %s",
        scrubUrl(interaction.customId),
      );

      return true;
    }

    log.info("received %s button", scrubUrl(interaction.customId));

    try {
      await buttonHandler.handleInteraction(interaction);
    } catch (err) {
      const isStaleInteraction =
        err instanceof DiscordAPIError &&
        err.code === RESTJSONErrorCodes.UnknownInteraction;

      if (isStaleInteraction) {
        log.warn(
          {
            err,
            interactionId: interaction.id,
            handler: buttonHandler.constructor.name,
          },
          "stale interaction token (button)",
        );
        return true;
      }

      log.error(
        {
          err,
          interactionId: interaction.id,
          customId: scrubUrl(interaction.customId),
          handler: buttonHandler.constructor.name,
          guildId: interaction.guildId,
          userId: interaction.user.id,
        },
        "error handling button",
      );

      await this.safeReplyInternalError(interaction);

      return false;
    }

    return true;
  }

  /**
   * Handle a pure select menu interaction
   *
   * @param interaction select menu interaction
   */
  private async handleSelectMenuSubmit(
    interaction: AnySelectMenuInteraction,
  ): Promise<boolean> {
    const selectMenuHandler = this.selectMenuHandlers.find(
      (handler) => handler.customIDMatch(interaction.customId) !== false,
    );

    if (!selectMenuHandler) {
      // May be handled by an inline awaitMessageComponent collector
      log.debug(
        "no registered select menu handler for custom id: %s",
        interaction.customId,
      );

      return true;
    }

    log.info("received %s select menu", interaction.customId);

    try {
      await selectMenuHandler.handleInteraction(interaction);
    } catch (e) {
      if (
        e instanceof DiscordAPIError &&
        e.code === RESTJSONErrorCodes.UnknownInteraction
      ) {
        log.warn(
          { err: e, interactionId: interaction.id },
          "stale interaction token (select menu)",
        );
        return true;
      }

      log.error(
        {
          err: e,
          interactionId: interaction.id,
          customId: scrubUrl(interaction.customId),
          handler: selectMenuHandler.constructor.name,
          guildId: interaction.guildId,
          userId: interaction.user.id,
        },
        "error handling select menu",
      );

      await this.safeReplyInternalError(interaction);

      return false;
    }

    return true;
  }

  public async handleAPIInteraction(interaction: Interaction): Promise<void> {
    // Ignore all interactions that are not from the current deployment
    const active = this.deploymentService.isCurrentDeploymentActive(
      interaction.channelId,
    );
    if (!active) {
      log.info(
        {
          processDeploymentName: config.deployment.name,
          activeDeployment: this.deploymentService.getCurrentDeployment(),
          interactionId: interaction.id,
          channelId: interaction.channelId,
        },
        "Not active deployment, ignoring interaction",
      );

      return;
    }

    const ageMs = Date.now() - interaction.createdTimestamp;
    if (ageMs > 2500) {
      log.warn(
        {
          interactionId: interaction.id,
          interactionType: interaction.type,
          ageMs,
        },
        "Interaction is older than 2500ms, may fail with unknown interaction error",
      );
    }

    await tracer.startActiveSpan(
      getInteractionSpanName(interaction.type),
      async (span) => {
        span.setAttributes({
          "discord.interaction.id": interaction.id,
          "discord.interaction.type": interaction.type,
          "discord.interaction.age_ms": ageMs,
          "user.id": interaction.user.id,
          ...(interaction.guildId && { "guild.id": interaction.guildId }),
        });

        try {
          let success = true;

          switch (interaction.type) {
            case InteractionType.ApplicationCommand: {
              switch (interaction.commandType) {
                case ApplicationCommandType.ChatInput: {
                  span.setAttribute(
                    "discord.command.name",
                    interaction.commandName,
                  );
                  success =
                    await this.handleSlashCommandInteraction(interaction);
                  break;
                }
                case ApplicationCommandType.Message:
                case ApplicationCommandType.User: {
                  span.setAttribute(
                    "discord.command.name",
                    interaction.commandName,
                  );
                  success =
                    await this.handleContextMenuInteraction(interaction);
                  break;
                }
              }

              break;
            }
            case InteractionType.ApplicationCommandAutocomplete: {
              span.setAttribute(
                "discord.command.name",
                interaction.commandName,
              );
              success = await this.handleAutocompleteInteraction(interaction);
              break;
            }

            case InteractionType.MessageComponent: {
              switch (interaction.componentType) {
                case ComponentType.Button:
                case ComponentType.MenuActionItem: {
                  span.setAttribute(
                    "discord.component.custom_id",
                    scrubUrl(interaction.customId),
                  );
                  success = await this.handleButtonSubmit(interaction);
                  break;
                }
                case ComponentType.StringSelect:
                case ComponentType.UserSelect:
                case ComponentType.RoleSelect:
                case ComponentType.MentionableSelect:
                case ComponentType.ChannelSelect: {
                  span.setAttribute(
                    "discord.component.custom_id",
                    scrubUrl(interaction.customId),
                  );
                  success = await this.handleSelectMenuSubmit(interaction);
                  break;
                }
              }

              break;
            }

            case InteractionType.ModalSubmit: {
              span.setAttribute(
                "discord.component.custom_id",
                scrubUrl(interaction.customId),
              );
              success = await this.handleModalSubmit(interaction);
              break;
            }
          }

          if (!success) {
            span.setStatus({ code: SpanStatusCode.ERROR });
          }

          const status = success ? "success" : "error";
          this.interactionMetrics.recordInteraction(interaction, status);
          this.trackInteraction(interaction, status);

          return undefined;
        } catch (err) {
          span.recordException(err as Error);
          span.setStatus({ code: SpanStatusCode.ERROR });
          log.error(
            {
              err,
              interactionId: interaction.id,
              interactionType: interaction.type,
              guildId: interaction.guildId,
              userId: interaction.user.id,
            },
            "unhandled error handling interaction",
          );
          this.interactionMetrics.recordInteraction(interaction, "error");
          this.trackInteraction(interaction, "error");
        } finally {
          span.end();
        }
      },
    );
  }
}
