import opentelemetry, { SpanStatusCode } from "@opentelemetry/api";
import type { Guild, GuildAuditLogsEntry, User } from "discord.js";
import type { Logger } from "pino";
import type { Result } from "ts-results";
import { Err, Ok } from "ts-results";

import type { AutomodAlertReactionService } from "@/features/automod/application/AutomodAlertReactionService";
import type { SpamAlertUpdateService } from "@/features/automod/application/SpamAlertUpdateService";
import type {
  DMFailureReason,
  DMResult,
} from "@/features/moderation/shared/domain/entities/ModerationCase";
import { ModerationCase } from "@/features/moderation/shared/domain/entities/ModerationCase";
import type { CaseProofRepository } from "../../shared/domain/repositories/CaseProofRepository";
import type { ModLogRepository } from "@/features/moderation/shared/domain/repositories/ModLogRepository";
import { Reason } from "@/features/moderation/shared/domain/value-objects/Reason";
import type { GuildConfig } from "@/shared/domain/entities/GuildConfig";
import type { GuildConfigRepository } from "@/shared/domain/repositories/GuildConfigRepository";

import { ActionType } from "../../shared";
import type { DMSentResult } from "../../shared/application/DMNotificationService";
import type { ModLogMessageService } from "../../shared/application/ModLogMessageService";
import type { SoftbanSuppressionSet } from "../../shared/application/SoftbanSuppressionSet";
import { AuditLogEvent } from "../domain/entities";
import type { ModLogPostingService } from "./ModLogPostingService";
import type { NativeTimeoutDMService } from "./NativeTimeoutDMService";

const tracer = opentelemetry.trace.getTracer("moderation-audit-log");

/**
 * Application service for handling Discord audit log events end-to-end.
 * Orchestrates the complete workflow from audit log entry to mod log posting.
 */
/**
 * Internal tagged result from findOrCreateModCase.
 * Distinguishes unrelated events from real mod actions where mod log posting is skipped.
 */
type FindOrCreateResult =
  | { tag: "unrelated" }
  | { tag: "skip"; auditLogEvent: AuditLogEvent; targetUserId: string }
  | {
      tag: "ok";
      auditLogEvent: AuditLogEvent;
      targetUserId: string;
      processedLog: ProcessedAuditLog;
    };

export class AuditLogService {
  constructor(
    private readonly modLogRepository: ModLogRepository,
    private readonly nativeTimeoutDMService: NativeTimeoutDMService,
    private readonly modLogPostingService: ModLogPostingService,
    private readonly guildConfigRepository: GuildConfigRepository,
    private readonly automodAlertReactionService: AutomodAlertReactionService,
    private readonly spamAlertUpdateService: SpamAlertUpdateService,
    private readonly logger: Logger,
    private readonly softbanSuppressionSet: SoftbanSuppressionSet,
    private readonly modLogMessageService: Pick<
      ModLogMessageService,
      "refresh" | "adoptUnhosted"
    >,
    private readonly caseProofRepository: Pick<CaseProofRepository, "add">,
  ) {}

  /**
   * Handles the complete audit log processing workflow.
   * This is the main entry point that orchestrates all steps.
   */
  async handleAuditLogEntry(
    entry: GuildAuditLogsEntry,
    guild: Guild,
  ): Promise<Result<void, string>> {
    // Step 1: Convert audit log entry to moderation case
    const findResult = await this.findOrCreateModCase(entry, guild);

    if (findResult.tag === "unrelated") {
      return Ok.EMPTY;
    }

    // Real moderation event — react to any recent native AutoMod alerts for this user
    this.automodAlertReactionService
      .reactToRecentAlerts(
        guild,
        findResult.targetUserId,
        findResult.auditLogEvent.actionType,
      )
      .catch((err: unknown) => {
        this.logger.warn({ err }, "Failed to react to automod alerts");
      });

    // Update sushii's own spam detection alert for this user if one exists
    this.spamAlertUpdateService
      .updateSpamAlert(
        guild,
        findResult.targetUserId,
        findResult.auditLogEvent.actionType,
        findResult.auditLogEvent.executorId,
      )
      .catch((err: unknown) => {
        this.logger.warn({ err }, "Failed to update spam alert");
      });

    if (findResult.tag === "skip") {
      // Mod log posting is disabled, but the case has been processed
      return Ok.EMPTY;
    }

    const processedLog = findResult.processedLog;

    // A real moderation case matched — span covers steps 2-4.
    return tracer.startActiveSpan(
      "moderation.audit-log.process-case",
      async (span) => {
        span.setAttributes({
          "guild.id": guild.id,
          "action.type": String(processedLog.auditLogEvent.actionType),
          "target.id": processedLog.modLogCase.userId,
          "case.id": processedLog.modLogCase.caseId,
          was_pending_case: processedLog.wasPendingCase,
        });

        try {
          // Step 2: Handle native timeout DMs if applicable
          let updatedModLogCase = processedLog.modLogCase;
          const dmResult = await this.sendTimeoutDMIfNeeded(
            processedLog.auditLogEvent,
            processedLog.targetUser,
            guild,
            processedLog.modLogCase.caseId,
            processedLog.wasPendingCase,
          );
          if (dmResult.err) {
            this.logger.warn(
              { err: dmResult.val },
              "Failed to send native timeout DM, continuing with mod log posting",
            );
          } else if (dmResult.ok) {
            const dmInfo = dmResult.val;
            if (dmInfo) {
              const dmResultForCase: DMResult = {};
              if (dmInfo.channelId) {
                dmResultForCase.channelId = dmInfo.channelId;
              }
              if (dmInfo.messageId) {
                dmResultForCase.messageId = dmInfo.messageId;
              }
              if (dmInfo.error) {
                dmResultForCase.error = dmInfo.error;
              }
              if (dmInfo.failureReason) {
                dmResultForCase.failureReason = dmInfo.failureReason;
              }
              updatedModLogCase =
                processedLog.modLogCase.withDMResult(dmResultForCase);
            }
          }

          // Step 3: Post mod log message with the current row, which may
          // carry a reason or DM deletion made while the case was pending
          const latestCase =
            (await this.modLogRepository.findById(
              guild.id,
              processedLog.modLogCase.caseId,
            )) ?? updatedModLogCase;
          const postResult = await this.modLogPostingService.postModLogMessage(
            processedLog.auditLogEvent,
            latestCase,
            processedLog.targetUser,
            guild,
            processedLog.guildConfig.modLogChannelId,
          );

          if (postResult.err) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: postResult.val,
            });
            return Err(postResult.val);
          }

          // Step 4: Update mod log case with message ID
          const messageId = postResult.val;
          await this.updateCaseMessageId(
            processedLog.modLogCase.guildId,
            processedLog.modLogCase.caseId,
            messageId,
          );

          await this.refreshIfChangedWhilePosting(
            latestCase,
            processedLog.auditLogEvent,
          );
          await this.adoptAfterPosting(
            processedLog.modLogCase.guildId,
            processedLog.modLogCase.caseId,
          );

          return Ok.EMPTY;
        } catch (err) {
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  /**
   * Converts Discord audit log entry to moderation case.
   * Finds existing pending case or creates a new one.
   * Checks guild configuration for mod log posting.
   */
  private async findOrCreateModCase(
    entry: GuildAuditLogsEntry,
    guild: Guild,
  ): Promise<FindOrCreateResult> {
    // Convert Discord entry to domain entity
    const auditLogEvent = AuditLogEvent.fromDiscordEntry(guild.id, entry);
    if (!auditLogEvent) {
      // Unrelated audit log entry
      return { tag: "unrelated" };
    }

    // Suppress spurious BanRemove cases created by the immediate unban in a softban
    if (
      auditLogEvent.actionType === ActionType.BanRemove &&
      this.softbanSuppressionSet.isSuppressed(
        auditLogEvent.guildId,
        auditLogEvent.targetId,
      )
    ) {
      this.logger.debug(
        {
          guildId: auditLogEvent.guildId,
          targetId: auditLogEvent.targetId,
          actionType: auditLogEvent.actionType,
        },
        "Suppressing BanRemove case creation — part of a softban",
      );
      return { tag: "unrelated" };
    }

    this.logger.debug(
      {
        guildId: guild.id,
        actionType: auditLogEvent.actionType,
        targetId: auditLogEvent.targetId,
        executorId: auditLogEvent.executorId,
      },
      "Processing moderation audit log event",
    );

    // Validate target
    if (!entry.targetId || entry.targetType !== "User") {
      this.logger.debug(
        { guildId: guild.id, targetType: entry.targetType },
        "Audit log target is not a user",
      );

      return { tag: "unrelated" };
    }

    // Fetch target user
    const targetUser = await guild.client.users.fetch(entry.targetId);

    // Find or create mod log case (always do this to mark pending cases as complete)
    const { modLogCase, wasPendingCase } =
      await this.resolvePendingOrCreateCase(auditLogEvent, targetUser);

    // Check guild configuration for mod log posting
    const guildConfig = await this.guildConfigRepository.findByGuildId(
      guild.id,
    );
    if (
      !guildConfig.loggingSettings.modLogChannel ||
      !guildConfig.loggingSettings.modLogEnabled
    ) {
      this.logger.debug(
        {
          guildId: guild.id,
          modLogChannelId: guildConfig.loggingSettings.modLogChannel,
          modLogEnabled: guildConfig.loggingSettings.modLogEnabled,
          wasPendingCase,
          caseId: modLogCase.caseId,
        },
        "Case processed but mod log not configured or disabled",
      );

      // Case has been processed (marked as not pending), but no mod log posting
      return {
        tag: "skip",
        auditLogEvent,
        targetUserId: auditLogEvent.targetId,
      };
    }

    return {
      tag: "ok",
      auditLogEvent,
      targetUserId: auditLogEvent.targetId,
      processedLog: {
        auditLogEvent,
        modLogCase,
        targetUser,
        guildConfig: {
          modLogChannelId: guildConfig.loggingSettings.modLogChannel,
        },
        wasPendingCase,
      },
    };
  }

  /**
   * Finds pending cases for the given audit log event.
   * Handles action type variations (Ban/TempBan, Timeout/TimeoutAdjust).
   */
  private async findPendingCases(
    auditLogEvent: AuditLogEvent,
  ): Promise<ModerationCase | null> {
    let actionTypesToSearch: ActionType[];

    if (auditLogEvent.actionType === ActionType.Ban) {
      // Ban audit log can be triggered by ban, tempban, or softban actions.
      actionTypesToSearch = [
        ActionType.Ban,
        ActionType.TempBan,
        ActionType.Softban,
      ];
    } else if (auditLogEvent.actionType === ActionType.Timeout) {
      // Discord always sends Timeout events, but bot may have saved as TimeoutAdjust
      actionTypesToSearch = [ActionType.Timeout, ActionType.TimeoutAdjust];
    } else {
      actionTypesToSearch = [auditLogEvent.actionType];
    }

    const foundPendingCases: ModerationCase[] = [];
    for (const actionType of actionTypesToSearch) {
      // Look for pending case created in the last minute
      const pendingCase = await this.modLogRepository.findPendingCase(
        auditLogEvent.guildId,
        auditLogEvent.targetId,
        actionType,
        1, // maxAgeMinutes
      );

      if (pendingCase) {
        foundPendingCases.push(pendingCase);
      }
    }

    // Select the most recent case if multiple found
    if (foundPendingCases.length === 0) {
      return null;
    }

    const foundPendingCase = foundPendingCases.reduce((mostRecent, current) =>
      current.actionTime > mostRecent.actionTime ? current : mostRecent,
    );

    // Log if we found a case with different action type than audit log
    if (foundPendingCase.actionType !== auditLogEvent.actionType) {
      this.logger.debug(
        {
          auditLogActionType: auditLogEvent.actionType,
          pendingCaseActionType: foundPendingCase.actionType,
          caseId: foundPendingCase.caseId,
          guildId: auditLogEvent.guildId,
        },
        "Found pending case with different action type than audit log",
      );
    }

    return foundPendingCase;
  }

  /**
   * Finds an existing pending mod log case or creates a new one.
   * Returns the moderation case and whether it was a pending case.
   */
  private async resolvePendingOrCreateCase(
    auditLogEvent: AuditLogEvent,
    targetUser: User,
  ): Promise<{ modLogCase: ModerationCase; wasPendingCase: boolean }> {
    const foundPendingCase = await this.findPendingCases(auditLogEvent);

    if (foundPendingCase) {
      this.logger.debug(
        {
          caseId: foundPendingCase.caseId,
          guildId: auditLogEvent.guildId,
          targetId: auditLogEvent.targetId,
          actionType: foundPendingCase.actionType,
          wasPending: foundPendingCase.pending,
        },
        "Found pending case, marking as not pending",
      );

      // Mark the case as not pending
      const updatedCase = await this.modLogRepository.markAsNotPending(
        auditLogEvent.guildId,
        foundPendingCase.caseId,
      );
      if (!updatedCase) {
        // Found moments ago, so the case vanishing in between is unexpected
        throw new Error("Pending case disappeared before it was marked", {
          cause: {
            caseId: foundPendingCase.caseId,
            guildId: auditLogEvent.guildId,
          },
        });
      }

      this.logger.debug(
        {
          caseId: updatedCase.caseId,
          guildId: updatedCase.guildId,
          nowPending: updatedCase.pending,
        },
        "Successfully marked case as not pending",
      );

      return {
        modLogCase: updatedCase,
        wasPendingCase: true,
      };
    }

    this.logger.debug(
      {
        guildId: auditLogEvent.guildId,
        targetId: auditLogEvent.targetId,
        actionType: auditLogEvent.actionType,
      },
      "No pending case found, creating new case",
    );

    const newCase = await this.createNewCase(auditLogEvent, targetUser);

    return {
      modLogCase: newCase,
      wasPendingCase: false,
    };
  }

  private async createNewCase(
    auditLogEvent: AuditLogEvent,
    targetUser: User,
  ): Promise<ModerationCase> {
    // Create new case if no matching case found
    this.logger.debug("No pending case found, creating new case");

    // Extract timeout duration in seconds if available
    const timeoutDuration = auditLogEvent.timeoutChange?.asSeconds() ?? null;

    // For audit log cases, we need to generate a case ID using the existing pattern
    // Since we don't have access to ModerationCaseRepository here, we'll use the ModLogRepository
    // which handles the case ID generation internally
    const newCase = new ModerationCase(
      auditLogEvent.guildId,
      "placeholder", // Will be replaced by repository
      auditLogEvent.actionType,
      new Date(),
      auditLogEvent.targetId,
      targetUser.tag,
      auditLogEvent.executorId || null,
      auditLogEvent.reason
        ? Reason.create(auditLogEvent.reason.slice(0, 1024)).unwrap()
        : null,
      null, // Will be set when message is sent
      [], // No attachments for audit log cases
      null, // No DM result yet
      false, // Not pending since it's from audit log
      timeoutDuration,
    );

    const createdCase = await this.modLogRepository.createCase(newCase);
    if (auditLogEvent.automodProof) {
      try {
        await this.caseProofRepository.add([
          {
            guildId: createdCase.guildId,
            caseId: createdCase.caseId,
            authorId: createdCase.executorId,
            content: auditLogEvent.automodProof,
            attachments: [],
            sourceMessageUrl: null,
            sourceAuthorId: null,
            sourceContent: null,
            hostMessageId: null,
            source: "action",
          },
        ]);
      } catch (err) {
        this.logger.error(
          { err, guildId: createdCase.guildId, caseId: createdCase.caseId },
          "Failed to save AutoMod proof, continuing with timeout notification",
        );
      }
    }
    this.logger.debug(
      { caseId: createdCase.caseId },
      "Created new mod log case",
    );

    return createdCase;
  }

  /**
   * Handles native timeout DM sending if applicable.
   * Contains the business logic for when and how to send timeout DMs.
   * Returns the DM information if a DM was sent successfully.
   */
  private async sendTimeoutDMIfNeeded(
    auditLogEvent: AuditLogEvent,
    targetUser: User,
    guild: Guild,
    caseId: string,
    wasPendingCase: boolean,
  ): Promise<Result<DMSentResult | null, string>> {
    // Check if we should send a DM for this event
    let guildConfig: GuildConfig | undefined;
    try {
      guildConfig = await this.guildConfigRepository.findByGuildId(guild.id);
    } catch (error) {
      this.logger.warn(
        { err: error, guildId: guild.id },
        "Failed to fetch guild config for native timeout DM, using default",
      );
    }

    const shouldSend = auditLogEvent.shouldSendTimeoutDM(
      wasPendingCase,
      guildConfig,
    );

    if (!shouldSend) {
      return Ok(null);
    }

    // Send the DM
    const dmResult = await this.nativeTimeoutDMService.sendTimeoutDM(
      auditLogEvent,
      targetUser,
      guild,
      guildConfig,
    );

    if (dmResult.err) {
      await this.updateCaseDMInfo(
        guild.id,
        caseId,
        null, // no channel
        null, // no message
        dmResult.val, // the error message
        null, // no failure reason
        false, // dmAttempted: false — no Discord API call was made
        true, // dmIntended: true — shouldSend was confirmed
      );
      return dmResult as Err<string>;
    }

    // Update mod log case with DM information
    const dmSentResult = dmResult.val;
    await this.updateCaseDMInfo(
      guild.id,
      caseId,
      dmSentResult.channelId,
      dmSentResult.messageId,
      dmSentResult.error,
      dmSentResult.failureReason ?? null,
      true, // dmAttempted: this path only runs after the DM was attempted (success or failure)
      true, // dmIntended: shouldSend was true to reach this point
    );

    return Ok(dmSentResult);
  }

  /**
   * An edit made between reading the case and storing the message ID found
   * no message to update, so re-render once if the row moved on.
   */
  private async refreshIfChangedWhilePosting(
    postedCase: ModerationCase,
    auditLogEvent: AuditLogEvent,
  ): Promise<void> {
    const current = await this.modLogRepository.findById(
      postedCase.guildId,
      postedCase.caseId,
    );
    if (!current || !renderedFieldsChanged(postedCase, current)) {
      return;
    }

    await this.modLogMessageService.refresh(current, {
      timeoutChange: auditLogEvent.timeoutChange,
    });
  }

  /**
   * Proof saved while the entry was posting found no message ID to host its
   * files on. The ID is stored now, so this read sees any such row.
   */
  private async adoptAfterPosting(
    guildId: string,
    caseId: string,
  ): Promise<void> {
    try {
      const current = await this.modLogRepository.findById(guildId, caseId);
      if (current?.msgId) {
        await this.modLogMessageService.adoptUnhosted(current);
      }
    } catch (err) {
      this.logger.warn(
        { err, guildId, caseId },
        "Failed to host proof files after posting the mod log entry",
      );
    }
  }

  /**
   * Updates a mod log case with message ID.
   */
  private async updateCaseMessageId(
    guildId: string,
    caseId: string,
    messageId: string,
  ): Promise<void> {
    this.logger.debug(
      { guildId, caseId, messageId },
      "Updating mod log case with message ID",
    );

    await this.modLogRepository.updateMessageId(guildId, caseId, messageId);

    this.logger.debug(
      { guildId, caseId, messageId },
      "Successfully updated mod log case with message ID",
    );
  }

  /**
   * Updates a mod log case with DM information.
   */
  private async updateCaseDMInfo(
    guildId: string,
    caseId: string,
    dmChannelId: string | null,
    dmMessageId: string | null,
    dmMessageError: string | null,
    dmFailureReason: DMFailureReason | null,
    dmAttempted: boolean,
    dmIntended: boolean,
  ): Promise<void> {
    const dmResult: DMResult = {
      channelId: dmChannelId || undefined,
      messageId: dmMessageId || undefined,
      error: dmMessageError || undefined,
      failureReason: dmFailureReason ?? undefined,
    };

    await this.modLogRepository.updateDMInfo(
      guildId,
      caseId,
      dmResult,
      dmAttempted,
      dmIntended,
      dmFailureReason,
    );

    this.logger.debug(
      {
        guildId,
        caseId,
        dmChannelId,
        dmMessageId,
        dmMessageError,
        dmAttempted,
        dmIntended,
      },
      "Updated mod log case with DM information",
    );
  }
}

/** Fields the mod log entry shows that another flow can change while it's being posted. */
function renderedFieldsChanged(
  posted: ModerationCase,
  current: ModerationCase,
): boolean {
  const postedDm = posted.dmResult;
  const currentDm = current.dmResult;

  return (
    posted.reason?.value !== current.reason?.value ||
    posted.reasonSetBy !== current.reasonSetBy ||
    posted.dmDeleted !== current.dmDeleted ||
    postedDm?.channelId !== currentDm?.channelId ||
    postedDm?.messageId !== currentDm?.messageId ||
    postedDm?.error !== currentDm?.error ||
    (postedDm?.failureReason ?? null) !== (currentDm?.failureReason ?? null)
  );
}

/**
 * Result of processing an audit log entry.
 */
export interface ProcessedAuditLog {
  auditLogEvent: AuditLogEvent;
  modLogCase: ModerationCase;
  targetUser: User;
  guildConfig: {
    modLogChannelId: string;
  };
  wasPendingCase: boolean;
}
