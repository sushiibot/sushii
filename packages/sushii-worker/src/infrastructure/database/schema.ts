import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  serial,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

import { FEATURE_FLAGS } from "@/features/feature-flags/domain/FeatureFlag";
import type { FeatureFlag } from "@/features/feature-flags/domain/FeatureFlag";
import { IGNORE_REASONS } from "@/features/member-screening/domain/types";
import type {
  IgnoreReason,
  JudgedImage,
  JudgedText,
  ScreeningPolicy,
  ScreeningRuleId,
  VerdictKind,
  VerdictOutcome,
} from "@/features/member-screening/domain/types";
import {
  CASE_PROOF_SOURCES,
  type CaseProofSource,
} from "@/features/moderation/shared/domain/entities/CaseProof";
import type { FishyResult } from "@/features/social/domain";
import { DELIVERY_STATUSES } from "@/features/sushii-updates/domain/UpdatePost";
import type { DeliveryStatus } from "@/features/sushii-updates/domain/UpdatePost";

export const appPublic = pgSchema("app_public");
export const appHidden = pgSchema("app_hidden");
export const appPrivate = pgSchema("app_private");
export const levelTimeframeInAppHidden = appHidden.enum("level_timeframe", [
  "ALL_TIME",
  "DAY",
  "WEEK",
  "MONTH",
]);
export const deploymentNameInAppPrivate = appPrivate.enum("deployment_name", [
  "blue",
  "green",
]);
export const blockTypeInAppPublic = appPublic.enum("block_type", [
  "channel",
  "role",
]);
export const emojiStickerActionTypeInAppPublic = appPublic.enum(
  "emoji_sticker_action_type",
  ["message", "reaction"],
);
export const giveawayNitroTypeInAppPublic = appPublic.enum(
  "giveaway_nitro_type",
  ["none", "nitro"],
);
export const guildAssetTypeInAppPublic = appPublic.enum("guild_asset_type", [
  "emoji",
  "sticker",
]);
export const notificationBlockTypeInAppPublic = appPublic.enum(
  "notification_block_type",
  ["user", "channel", "category"],
);
export const nameTypeInAppPublic = appPublic.enum("name_type", [
  "username",
  "global_name",
  "nickname",
]);

export const cachedUsersInAppPublic = appPublic.table("cached_users", {
  id: bigint({ mode: "bigint" }).primaryKey().notNull(),
  avatarUrl: text("avatar_url").notNull(),
  name: text().notNull(),
  discriminator: integer().notNull(),
  lastChecked: timestamp("last_checked", { mode: "date" }).notNull(),
});

export const userNameHistoryInAppPublic = appPublic.table(
  "user_name_history",
  {
    id: serial().primaryKey(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    nameType: nameTypeInAppPublic("name_type").notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }),
    value: text(),
    recordedAt: timestamp("recorded_at", { mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("idx_user_name_history_user").on(t.userId, t.recordedAt.desc()),
  ],
);

export const usersInAppPublic = appPublic.table("users", {
  id: bigint({ mode: "bigint" }).primaryKey().notNull(),
  rep: bigint({ mode: "bigint" })
    .default(sql`'0'::bigint`)
    .notNull(),
  fishies: bigint({ mode: "bigint" })
    .default(sql`'0'::bigint`)
    .notNull(),
  isPatron: boolean("is_patron").default(false).notNull(),
  lastFishies: timestamp("last_fishies", { mode: "date" }),
  lastRep: timestamp("last_rep", { mode: "date" }),
  fishyStreak: integer("fishy_streak").default(0).notNull(),
  repStreak: integer("rep_streak").default(0).notNull(),
  // Bit N set = used N UTC days before the anchor day (days since the Unix epoch)
  fishyDaysMask: integer("fishy_days_mask").default(0).notNull(),
  fishyDaysAnchor: integer("fishy_days_anchor"),
  fishyDaysTotal: integer("fishy_days_total").default(0).notNull(),
  repDaysMask: integer("rep_days_mask").default(0).notNull(),
  repDaysAnchor: integer("rep_days_anchor"),
  lastfmUsername: text("lastfm_username"),
  patronEmoji: text("patron_emoji"),
  profileData: jsonb("profile_data"),
  globalLeaderboardAnonymous: boolean("global_leaderboard_anonymous")
    .default(false)
    .notNull(),
});

export const userFishyCollection = appPublic.table(
  "user_fishy_collection",
  {
    userId: bigint("user_id", { mode: "bigint" })
      .notNull()
      .references(() => usersInAppPublic.id, { onDelete: "cascade" }),
    collectibleId: text("collectible_id").notNull(),
    catchCount: integer("catch_count").notNull().default(1),
    firstCaughtAt: timestamp("first_caught_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    lastCaughtAt: timestamp("last_caught_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.collectibleId] }),
    check("fishy_positive_count", sql`${t.catchCount} > 0`),
  ],
);

export const fishyInteractionResults = appPrivate.table(
  "fishy_interaction_results",
  {
    interactionId: bigint("interaction_id", { mode: "bigint" }).primaryKey(),
    userId: bigint("user_id", { mode: "bigint" })
      .notNull()
      .references(() => usersInAppPublic.id, { onDelete: "cascade" }),
    targetId: bigint("target_id", { mode: "bigint" }).notNull(),
    result: jsonb("result").$type<FishyResult>().notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
);

export const failuresInAppHidden = appHidden.table("failures", {
  failureId: text("failure_id").primaryKey().notNull(),
  maxAttempts: integer("max_attempts").default(25).notNull(),
  attemptCount: integer("attempt_count").notNull(),
  lastAttempt: timestamp("last_attempt", { mode: "string" }).notNull(),
  nextAttempt: timestamp("next_attempt", { mode: "string" })
    .notNull()
    .generatedAlwaysAs(
      sql`(last_attempt + (exp((LEAST(10, attempt_count))::double precision) * '00:00:01'::interval))`,
    ),
});

export const cachedGuildsInAppPublic = appPublic.table("cached_guilds", {
  id: bigint({ mode: "bigint" }).primaryKey().notNull(),
  name: text().notNull(),
  icon: text(),
  splash: text(),
  banner: text(),
  features: text().array().default([""]).notNull(),
  memberCount: bigint("member_count", { mode: "bigint" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
    .defaultNow()
    .notNull(),
});

export const messagesInAppPublic = appPublic.table(
  "messages",
  {
    messageId: bigint("message_id", { mode: "bigint" }).primaryKey().notNull(),
    authorId: bigint("author_id", { mode: "bigint" }).notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    created: timestamp({ mode: "string" }).notNull(),
    content: text().notNull(),
    msg: jsonb().notNull(),
    interactionUserId: bigint("interaction_user_id", { mode: "bigint" }),
  },
  (table) => [
    index("messages_created_idx").using(
      "btree",
      table.created.asc().nullsLast().op("timestamp_ops"),
    ),
    index("messages_guild_id_channel_id_created_idx").on(
      table.guildId,
      table.channelId,
      table.created,
    ),
    index("messages_guild_id_author_id_created_idx").on(
      table.guildId,
      table.authorId,
      table.created,
    ),
    index("messages_guild_id_interaction_user_id_created_idx")
      .on(table.guildId, table.interactionUserId, table.created)
      .where(sql`${table.interactionUserId} IS NOT NULL`),
  ],
);

export const messageLogPostsInAppPublic = appPublic.table(
  "message_log_posts",
  {
    messageId: bigint("message_id", { mode: "bigint" }).primaryKey().notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
    logChannelId: bigint("log_channel_id", { mode: "bigint" }).notNull(),
    logMessageId: bigint("log_message_id", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("message_log_posts_created_at_idx").on(table.createdAt)],
);

export const guildConfigsInAppPublic = appPublic.table("guild_configs", {
  id: bigint({ mode: "bigint" }).primaryKey().notNull(),
  prefix: text(),
  joinMsg: text("join_msg"),
  joinMsgEnabled: boolean("join_msg_enabled").default(true).notNull(),
  joinReact: text("join_react"),
  leaveMsg: text("leave_msg"),
  leaveMsgEnabled: boolean("leave_msg_enabled").default(true).notNull(),
  msgChannel: bigint("msg_channel", { mode: "bigint" }),
  logMsg: bigint("log_msg", { mode: "bigint" }),
  logMsgEnabled: boolean("log_msg_enabled").default(true).notNull(),
  logMod: bigint("log_mod", { mode: "bigint" }),
  logModEnabled: boolean("log_mod_enabled").default(true).notNull(),
  logMember: bigint("log_member", { mode: "bigint" }),
  logMemberEnabled: boolean("log_member_enabled").default(true).notNull(),
  logReaction: bigint("log_reaction", { mode: "bigint" }),
  logReactionEnabled: boolean("log_reaction_enabled").default(true).notNull(),
  logSushiiNotifications: bigint("log_sushii_notifications", {
    mode: "bigint",
  }),
  logSushiiNotificationsEnabled: boolean("log_sushii_notifications_enabled")
    .default(true)
    .notNull(),
  sushiiUpdatesEnabled: boolean("sushii_updates_enabled")
    .default(true)
    .notNull(),

  // Moderation action default behavior
  timeoutDmText: text("timeout_dm_text"),
  // Via /timeout command
  timeoutCommandDmEnabled: boolean("timeout_dm_enabled")
    .default(true)
    .notNull(),
  // Via right click timeout
  timeoutNativeDmEnabled: boolean("timeout_native_dm_enabled")
    .default(true)
    .notNull(),

  warnDmText: text("warn_dm_text"),
  // No warnDmEnabled, since it doesn't make sense to warn without a DM

  banDmText: text("ban_dm_text"),
  banDmEnabled: boolean("ban_dm_enabled").default(true).notNull(),

  kickDmText: text("kick_dm_text"),
  kickDmEnabled: boolean("kick_dm_enabled").default(false).notNull(),

  // Other
  disabledChannels: bigint("disabled_channels", { mode: "bigint" }).array(),
  lookupDetailsOptIn: boolean("lookup_details_opt_in").default(false).notNull(),
  lookupPrompted: boolean("lookup_prompted").default(false).notNull(),
  // Automod settings
  automodSpamEnabled: boolean("automod_spam_enabled").default(false).notNull(),
  automodScamImageEnabled: boolean("automod_scam_image_enabled")
    .default(false)
    .notNull(),
  automodAlertsChannelId: bigint("automod_alerts_channel_id", {
    mode: "bigint",
  }),
  automodExemptRoleIds: bigint("automod_exempt_role_ids", {
    mode: "bigint",
  }).array(),
});

export const scamImageHashesInAppPublic = appPublic.table("scam_image_hashes", {
  id: serial().primaryKey().notNull(),
  phash: bigint({ mode: "bigint" }),
  normalizedPhash: bigint("normalized_phash", { mode: "bigint" }),
  label: text(),
  s3Key: text("s3_key"),
  addedAt: timestamp("added_at", { mode: "date" }).defaultNow().notNull(),
});

export const scamCandidateSightingsInAppPublic = appPublic.table(
  "scam_candidate_sightings",
  {
    id: serial().primaryKey().notNull(),
    key: text().notNull(),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    attachmentUrls: text("attachment_urls").array().notNull(),
    content: text("content"),
    seenAt: timestamp("seen_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("scam_candidate_sightings_key_seen_at_idx").on(
      table.key,
      table.seenAt,
    ),
  ],
);

export const scamCandidateReviewStatusInAppPublic = appPublic.enum(
  "scam_candidate_review_status",
  ["claimed", "ready_to_post", "reviewing", "ignored", "added", "reverted"],
);

export const scamCandidateStateInAppPublic = appPublic.table(
  "scam_candidate_state",
  {
    key: text().primaryKey().notNull(),
    status: scamCandidateReviewStatusInAppPublic().notNull().default("claimed"),
    reviewId: text("review_id").notNull(),
    triggeredByUserId: text("triggered_by_user_id").notNull(),
    reviewChannelId: text("review_channel_id"),
    reviewMessageId: text("review_message_id"),
    channelCount: integer("channel_count").notNull().default(0),
    guildIds: text("guild_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    seenByUserIds: text("seen_by_user_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    trigger: text("trigger").notNull().default("threshold"),
    newImageResults: jsonb("new_image_results"),
    classificationResult: jsonb("classification_result"),
    attachmentUrls: text("attachment_urls")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    guildNames: text("guild_names")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    content: text("content"),
    claimedAt: timestamp("claimed_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("scam_candidate_state_review_id_idx").on(table.reviewId),
    index("scam_candidate_state_status_idx").on(table.status),
  ],
);

export const scamHashReportStatusInAppPublic = appPublic.enum(
  "scam_hash_report_status",
  ["pending", "posted", "reverted", "dismissed"],
);

export const scamHashReportsInAppPublic = appPublic.table(
  "scam_hash_reports",
  {
    id: serial().primaryKey().notNull(),
    hashId: integer("hash_id").notNull(),
    reporterId: text("reporter_id").notNull(),
    guildId: text("guild_id").notNull(),
    guildName: text("guild_name").notNull(),
    status: scamHashReportStatusInAppPublic().notNull().default("pending"),
    reviewMessageId: text("review_message_id"),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [index("scam_hash_reports_status_idx").on(table.status)],
);

export const ipGrabberDomainStatusInAppPublic = appPublic.enum(
  "ip_grabber_domain_status",
  ["active", "stale", "reverted"],
);

export const ipGrabberReviewStatusInAppPublic = appPublic.enum(
  "ip_grabber_review_status",
  ["pending", "posted", "reverted"],
);

export const ipGrabberDomainsInAppPublic = appPublic.table(
  "ip_grabber_domains",
  {
    hostname: text().primaryKey().notNull(),
    provider: text().notNull(),
    source: text().notNull(),
    status: ipGrabberDomainStatusInAppPublic().notNull().default("active"),
    firstSeenGuildId: text("first_seen_guild_id"),
    firstSeenGuildName: text("first_seen_guild_name"),
    firstSeenChannelId: text("first_seen_channel_id"),
    firstSeenChannelName: text("first_seen_channel_name"),
    reviewStatus: ipGrabberReviewStatusInAppPublic("review_status")
      .notNull()
      .default("pending"),
    reviewMessageId: text("review_message_id"),
    failedChecks: integer("failed_checks").notNull().default(0),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    lastCheckedAt: timestamp("last_checked_at", {
      mode: "date",
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("ip_grabber_domains_status_idx").on(table.status),
    index("ip_grabber_domains_review_status_idx").on(table.reviewStatus),
  ],
);

export const ipGrabberGuildSettingsInAppPublic = appPublic.table(
  "ip_grabber_guild_settings",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).primaryKey().notNull(),
    ruleId: bigint("rule_id", { mode: "bigint" }),
    ruleName: text("rule_name"),
    providers: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    managedKeywords: text("managed_keywords")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    lastSyncedAt: timestamp("last_synced_at", {
      mode: "date",
      withTimezone: true,
    }),
    lastError: text("last_error"),
  },
);

export const guildEmojisAndStickersInAppPublic = appPublic.table(
  "guild_emojis_and_stickers",
  {
    id: bigint({ mode: "bigint" }).primaryKey().notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    name: text().notNull(),
    type: guildAssetTypeInAppPublic().notNull(),
  },
);

export const activeDeploymentInAppPrivate = appPrivate.table(
  "active_deployment",
  {
    id: integer()
      .notNull()
      .generatedAlwaysAs(sql`1`),
    name: deploymentNameInAppPrivate().notNull(),
  },
  (table) => [unique("active_deployment_id_key").on(table.id)],
);

export const giveawaysInAppPublic = appPublic.table("giveaways", {
  id: bigint({ mode: "bigint" }).primaryKey().notNull(),
  channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
  guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
  hostUserId: bigint("host_user_id", { mode: "bigint" }).notNull(),
  prize: text().notNull(),
  numWinners: integer("num_winners").notNull(),
  requiredRoleId: bigint("required_role_id", { mode: "bigint" }),
  requiredMinLevel: integer("required_min_level"),
  requiredMaxLevel: integer("required_max_level"),
  requiredNitroState: giveawayNitroTypeInAppPublic("required_nitro_state"),
  requiredBoosting: boolean("required_boosting"),
  isEnded: boolean("is_ended").default(false).notNull(),
  startAt: timestamp("start_at", { mode: "string" }).notNull(),
  endAt: timestamp("end_at", { mode: "string" }).notNull(),
});

export const guildBansInAppPublic = appPublic.table(
  "guild_bans",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
  },
  (table) => [
    index("guild_bans_user_id_idx").using(
      "btree",
      table.userId.asc().nullsLast().op("int8_ops"),
    ),
    primaryKey({
      columns: [table.guildId, table.userId],
      name: "guild_bans_pkey",
    }),
  ],
);

export const membersInAppPublic = appPublic.table(
  "members",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    joinTime: timestamp("join_time", { mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.userId],
      name: "members_pkey",
    }),
  ],
);

export const notificationsInAppPublic = appPublic.table(
  "notifications",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    keyword: text().notNull(),
  },
  (table) => [
    index("notification_guild_id_idx").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
    ),
    index("notification_keyword_idx").using(
      "btree",
      table.keyword.asc().nullsLast().op("text_ops"),
    ),
    index("notifications_user_id_idx").using(
      "btree",
      table.userId.asc().nullsLast().op("int8_ops"),
    ),
    primaryKey({
      columns: [table.userId, table.guildId, table.keyword],
      name: "notifications_pkey",
    }),
  ],
);

export const xpBlocksInAppPublic = appPublic.table(
  "xp_blocks",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    blockId: bigint("block_id", { mode: "bigint" }).notNull(),
    blockType: blockTypeInAppPublic("block_type").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.blockId],
      name: "xp_blocks_pkey",
    }),
  ],
);

export const msgLogBlocksInAppPublic = appPublic.table(
  "msg_log_blocks",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.channelId],
      name: "msg_log_blocks_pkey",
    }),
  ],
);

export const notificationBlocksInAppPublic = appPublic.table(
  "notification_blocks",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    blockId: bigint("block_id", { mode: "bigint" }).notNull(),
    blockType: notificationBlockTypeInAppPublic("block_type").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.userId, table.blockId],
      name: "notification_blocks_pkey",
    }),
  ],
);

export const notificationUserSettingsInAppPublic = appPublic.table(
  "notification_user_settings",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    ignoreUnjoinedThreads: boolean("ignore_unjoined_threads")
      .notNull()
      .default(false),
  },
  (table) => [
    primaryKey({
      columns: [table.userId],
      name: "notification_user_settings_pkey",
    }),
  ],
);

export const levelRolesInAppPublic = appPublic.table(
  "level_roles",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    roleId: bigint("role_id", { mode: "bigint" }).notNull(),
    addLevel: bigint("add_level", { mode: "bigint" }),
    removeLevel: bigint("remove_level", { mode: "bigint" }),
  },
  (table) => [
    index("level_roles_guild_id_add_level_idx").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.addLevel.asc().nullsLast().op("int8_ops"),
    ),
    index("level_roles_guild_id_remove_level_idx").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.removeLevel.asc().nullsLast().op("int8_ops"),
    ),
    primaryKey({
      columns: [table.guildId, table.roleId],
      name: "level_roles_pkey",
    }),
    check("chk_add_before_remove", sql`add_level < remove_level`),
    check(
      "chk_at_least_one_level",
      sql`num_nonnulls(add_level, remove_level) >= 1`,
    ),
  ],
);

export const emojiStickerStatsRateLimitsInAppPublic = appPublic.table(
  "emoji_sticker_stats_rate_limits",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    assetId: bigint("asset_id", { mode: "bigint" }).notNull(),
    actionType: emojiStickerActionTypeInAppPublic("action_type").notNull(),
    lastUsed: timestamp("last_used", { mode: "string" })
      .default(sql`timezone('utc'::text, now())`)
      .notNull(),
  },
  (table) => [
    index("emoji_sticker_stats_rate_limits_idx_last_used").using(
      "btree",
      table.lastUsed.asc().nullsLast().op("timestamp_ops"),
    ),
    primaryKey({
      columns: [table.userId, table.assetId, table.actionType],
      name: "emoji_sticker_stats_rate_limits_pkey",
    }),
  ],
);

export const giveawayEntriesInAppPublic = appPublic.table(
  "giveaway_entries",
  {
    giveawayId: bigint("giveaway_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" })
      .defaultNow()
      .notNull(),
    isPicked: boolean("is_picked").default(false).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.giveawayId],
      foreignColumns: [giveawaysInAppPublic.id],
      name: "giveaway_entries_giveaway_id_fkey",
    }).onDelete("cascade"),
    primaryKey({
      columns: [table.giveawayId, table.userId],
      name: "giveaway_entries_pkey",
    }),
  ],
);

export const tempBansInAppPublic = appPublic.table(
  "temp_bans",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    expiresAt: timestamp("expires_at", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    // Critical index for expired temp ban cleanup task
    index("idx_temp_bans_expires_at").using(
      "btree",
      table.expiresAt.asc().nullsLast().op("timestamp_ops"),
    ),
    // Index for guild temp ban queries
    index("idx_temp_bans_guild_id").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
    ),
    primaryKey({
      columns: [table.userId, table.guildId],
      name: "temp_bans_pkey",
    }),
  ],
);

export const remindersInAppPublic = appPublic.table(
  "reminders",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    description: text().notNull(),
    setAt: timestamp("set_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    expireAt: timestamp("expire_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    id: bigint({ mode: "bigint" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id], name: "reminders_pkey" }),
  ],
);

export const botStatsInAppPublic = appPublic.table(
  "bot_stats",
  {
    name: text().notNull(),
    category: text().notNull(),
    count: bigint({ mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("bot_stats_category_idx").using(
      "btree",
      table.category.asc().nullsLast().op("text_ops"),
    ),
    primaryKey({
      columns: [table.name, table.category],
      name: "bot_stats_pkey",
    }),
  ],
);

export const roleMenusInAppPublic = appPublic.table(
  "role_menus",
  {
    id: serial("id").notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    menuName: text("menu_name").notNull(),
    description: text(),
    maxCount: integer("max_count"),
    requiredRole: bigint("required_role", { mode: "bigint" }),
  },
  (table) => [
    index("rolemenu_guildid_idx").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
    ),
    index("rolemenu_name_idx").using(
      "btree",
      table.menuName.asc().nullsLast().op("text_pattern_ops"),
    ),
    primaryKey({
      columns: [table.guildId, table.menuName],
      name: "role_menus_pkey",
    }),
  ],
);

export const roleMenuRolesInAppPublic = appPublic.table(
  "role_menu_roles",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    menuName: text("menu_name").notNull(),
    roleId: bigint("role_id", { mode: "bigint" }).notNull(),
    emoji: text(),
    description: varchar({ length: 100 }),
    position: integer(),
  },
  (table) => [
    foreignKey({
      columns: [table.guildId, table.menuName],
      foreignColumns: [
        roleMenusInAppPublic.guildId,
        roleMenusInAppPublic.menuName,
      ],
      name: "role_menu_roles_guild_id_menu_name_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    primaryKey({
      columns: [table.guildId, table.menuName, table.roleId],
      name: "role_menu_roles_pkey",
    }),
  ],
);

export const roleMenuMessagesInAppPublic = appPublic.table(
  "role_menu_messages",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    menuName: text("menu_name").notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
    messageId: bigint("message_id", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { mode: "string" })
      .defaultNow()
      .notNull(),
    needsUpdate: boolean("needs_update").default(false).notNull(),
    componentType: text("component_type", { enum: ["buttons", "select_menu"] })
      .default("buttons")
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.guildId, table.menuName],
      foreignColumns: [
        roleMenusInAppPublic.guildId,
        roleMenusInAppPublic.menuName,
      ],
      name: "role_menu_messages_guild_id_menu_name_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    index("idx_role_menu_messages_lookup").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.menuName.asc().nullsLast().op("text_ops"),
    ),
    primaryKey({
      columns: [table.guildId, table.menuName, table.messageId],
      name: "role_menu_messages_pkey",
    }),
  ],
);

export const emojiStickerStatsInAppPublic = appPublic.table(
  "emoji_sticker_stats",
  {
    time: timestamp({ mode: "string", precision: 0 })
      // Truncate time to day precision
      .default(sql`date_trunc('day'::text, timezone('utc'::text, now()))`)
      .notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    assetId: bigint("asset_id", { mode: "bigint" }).notNull(),
    actionType: emojiStickerActionTypeInAppPublic("action_type").notNull(),
    count: bigint({ mode: "bigint" }).notNull(),
    countExternal: bigint("count_external", { mode: "bigint" })
      .default(sql`0::bigint`)
      .notNull(),
  },
  (table) => [
    index("idx_action_type").using(
      "btree",
      table.actionType.asc().nullsLast().op("enum_ops"),
      table.time.asc().nullsLast().op("timestamp_ops"),
    ),
    index("idx_by_guild_emojis").using(
      "btree",
      table.assetId.asc().nullsLast().op("int8_ops"),
    ),
    primaryKey({
      columns: [table.time, table.assetId, table.actionType],
      name: "emoji_sticker_stats_pkey",
    }),
    check(
      "emoji_sticker_stats_time_check",
      sql`"time" = date_trunc('day'::text, "time")`,
    ),
  ],
);

export const tagsInAppPublic = appPublic.table(
  "tags",
  {
    ownerId: bigint("owner_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    tagName: text("tag_name").notNull(),
    content: text().notNull(),
    useCount: bigint("use_count", { mode: "bigint" }).notNull(),
    created: timestamp({ mode: "date" }).notNull(),
    attachment: text(),
  },
  (table) => [
    index("tag_name_idx").using(
      "gin",
      table.tagName.asc().nullsLast().op("gin_trgm_ops"),
    ),
    primaryKey({ columns: [table.guildId, table.tagName], name: "tags_pkey" }),
  ],
);

export const userLevelsInAppPublic = appPublic.table(
  "user_levels",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    msgAllTime: bigint("msg_all_time", { mode: "bigint" }).notNull(),
    msgMonth: bigint("msg_month", { mode: "bigint" }).notNull(),
    msgWeek: bigint("msg_week", { mode: "bigint" }).notNull(),
    msgDay: bigint("msg_day", { mode: "bigint" }).notNull(),
    lastMsg: timestamp("last_msg", { mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.userId, table.guildId],
      name: "user_levels_pkey",
    }),
    index("user_levels_last_msg_idx").on(table.lastMsg),
  ],
);

export const modLogsInAppPublic = appPublic.table(
  "mod_logs",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    caseId: bigint("case_id", { mode: "bigint" }).notNull(),

    action: text().notNull(),
    actionTime: timestamp("action_time", { mode: "date" }).notNull(),
    pending: boolean().notNull(),

    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    userTag: text("user_tag").notNull(),

    executorId: bigint("executor_id", { mode: "bigint" }),
    reason: text(),

    // Mod log message ID
    msgId: bigint("msg_id", { mode: "bigint" }),
    attachments: text().array().default([""]).notNull(),

    // Timeout duration
    timeoutDuration: bigint("timeout_duration", { mode: "bigint" }),

    // Delete message duration in seconds (softban)
    deleteMessageSeconds: bigint("delete_message_seconds", { mode: "bigint" }),

    // DM fields
    dmChannelId: bigint("dm_channel_id", { mode: "bigint" }),
    dmMessageId: bigint("dm_message_id", { mode: "bigint" }),
    dmMessageError: text("dm_message_error"),

    // DM intent tracking
    dmIntended: boolean("dm_intended").default(false).notNull(),
    dmIntentSource: text("dm_intent_source").default("unknown").notNull(),
    dmAttempted: boolean("dm_attempted").default(false).notNull(),
    dmNotAttemptedReason: text("dm_not_attempted_reason"),
    dmFailureReason: text("dm_failure_reason"),
    dmDeleted: boolean("dm_deleted").default(false).notNull(),

    // Who last set the reason after the action, kept apart from executor_id
    reasonSetBy: bigint("reason_set_by", { mode: "bigint" }),
    reasonSetAt: timestamp("reason_set_at", { mode: "date" }),
    dmDeletedBy: bigint("dm_deleted_by", { mode: "bigint" }),
    dmDeletedAt: timestamp("dm_deleted_at", { mode: "date" }),
  },
  (table) => [
    // Critical index for user history queries (findByUserId)
    index("idx_mod_logs_user_history").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.userId.asc().nullsLast().op("int8_ops"),
      table.actionTime.desc().nullsLast().op("timestamp_ops"),
    ),
    // Critical index for pending case lookups (findPendingCase)
    index("idx_mod_logs_pending_cases").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.userId.asc().nullsLast().op("int8_ops"),
      table.action.asc().nullsLast().op("text_ops"),
      table.pending.asc().nullsLast().op("bool_ops"),
      table.actionTime.desc().nullsLast().op("timestamp_ops"),
    ),
    // Index for case range queries (findByRange, updateReasonBulk)
    index("idx_mod_logs_case_range").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.caseId.desc().nullsLast().op("int8_ops"),
    ),
    // Index for guild activity queries (findByGuildId)
    index("idx_mod_logs_guild_activity").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.actionTime.desc().nullsLast().op("timestamp_ops"),
    ),
    primaryKey({
      columns: [table.guildId, table.caseId],
      name: "mod_logs_pkey",
    }),
  ],
);

export const mutesInAppPublic = appPublic.table(
  "mutes",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    startTime: timestamp("start_time", { mode: "string" }).notNull(),
    endTime: timestamp("end_time", { mode: "string" }),
    pending: boolean().default(false).notNull(),
    caseId: bigint("case_id", { mode: "bigint" }),
  },
  (table) => [
    foreignKey({
      columns: [table.guildId, table.caseId],
      foreignColumns: [modLogsInAppPublic.guildId, modLogsInAppPublic.caseId],
      name: "fk_mod_action",
    }),
    primaryKey({ columns: [table.guildId, table.userId], name: "mutes_pkey" }),
  ],
);

export const modLogProofsInAppPublic = appPublic.table(
  "mod_log_proofs",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    caseId: bigint("case_id", { mode: "bigint" }).notNull(),
    authorId: bigint("author_id", { mode: "bigint" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    content: text(),
    attachments: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    sourceMessageUrl: text("source_message_url"),
    sourceAuthorId: bigint("source_author_id", { mode: "bigint" }),
    sourceContent: text("source_content"),
    hostMessageId: bigint("host_message_id", { mode: "bigint" }),
    source: text().$type<CaseProofSource>().notNull(),
    batchId: uuid("batch_id"),
  },
  (table) => [
    foreignKey({
      columns: [table.guildId, table.caseId],
      foreignColumns: [modLogsInAppPublic.guildId, modLogsInAppPublic.caseId],
      name: "mod_log_proofs_case_fkey",
    }).onDelete("cascade"),
    check(
      "mod_log_proofs_source_check",
      sql`${table.source} IN (${sql.raw(CASE_PROOF_SOURCES.map((s) => `'${s}'`).join(", "))})`,
    ),
    index("mod_log_proofs_guild_id_case_id_created_at_idx").on(
      table.guildId,
      table.caseId,
      table.createdAt,
    ),
  ],
);

export const botEmojisInAppPublic = appPublic.table(
  "bot_emojis",
  {
    name: text().primaryKey().notNull(),
    id: text().notNull(),
    sha256: text().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("bot_emojis_name_idx").using(
      "btree",
      table.name.asc().nullsLast().op("text_ops"),
    ),
  ],
);

export const reactionStartersInAppPublic = appPublic.table(
  "reaction_starters",
  {
    messageId: bigint("message_id", { mode: "bigint" }).notNull(),
    emojiId: text("emoji_id").notNull(),
    emojiName: text("emoji_name"),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.messageId, table.emojiId, table.userId],
      name: "reaction_starters_pkey",
    }),
    index("reaction_starters_guild_idx").on(table.guildId),
    index("reaction_starters_created_at_idx").on(table.createdAt),
    index("reaction_starters_message_emoji_idx").on(
      table.messageId,
      table.emojiId,
    ),
  ],
);

export const schedulesInAppPublic = appPublic.table(
  "schedules",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    calendarId: text("calendar_id").notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull().unique(),
    logChannelId: bigint("log_channel_id", { mode: "bigint" }).notNull(),
    configuredByUserId: bigint("configured_by_user_id", {
      mode: "bigint",
    }).notNull(),
    calendarTitle: text("calendar_title").notNull().default(""),
    displayTitle: text("display_title"),
    syncToken: text("sync_token"),
    pollIntervalSec: integer("poll_interval_sec").notNull().default(120),
    nextPollAt: timestamp("next_poll_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastErrorAt: timestamp("last_error_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastErrorReason: text("last_error_reason"),
    discordChannelFailedAt: timestamp("discord_channel_failed_at", {
      withTimezone: true,
      mode: "date",
    }),
    accentColor: integer("accent_color"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.calendarId],
      name: "schedules_pkey",
    }),
    index("schedules_next_poll_at_idx").on(table.nextPollAt),
  ],
);

export const scheduleEventsInAppPublic = appPublic.table(
  "schedule_events",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    calendarId: text("calendar_id").notNull(),
    eventId: text("event_id").notNull(),
    summary: text("summary").notNull(),
    startUtc: timestamp("start_utc", { withTimezone: true, mode: "date" }),
    startDate: text("start_date"),
    isAllDay: boolean("is_all_day").notNull().default(false),
    url: text("url"),
    location: text("location"),
    status: text("status").notNull().default("confirmed"),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.calendarId, table.eventId],
      name: "schedule_events_pkey",
    }),
    foreignKey({
      columns: [table.guildId, table.calendarId],
      foreignColumns: [
        schedulesInAppPublic.guildId,
        schedulesInAppPublic.calendarId,
      ],
      name: "fk_schedule_events_schedule",
    }).onDelete("cascade"),
    index("schedule_events_calendar_start_idx").on(
      table.guildId,
      table.calendarId,
      table.startUtc,
    ),
  ],
);

export const guildPromptStatesInAppPublic = appPublic.table(
  "guild_prompt_states",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    promptId: text("prompt_id").notNull(),
    lastPromptedAt: timestamp("last_prompted_at", { mode: "date" }),
    snoozeUntil: timestamp("snooze_until", { mode: "date" }),
    dismissedAt: timestamp("dismissed_at", { mode: "date" }),
    completedAt: timestamp("completed_at", { mode: "date" }),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.promptId],
      name: "guild_prompt_states_pkey",
    }),
  ],
);

export const userPromptStatesInAppPublic = appPublic.table(
  "user_prompt_states",
  {
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    promptId: text("prompt_id").notNull(),
    lastPromptedAt: timestamp("last_prompted_at", { mode: "date" }),
    snoozeUntil: timestamp("snooze_until", { mode: "date" }),
    dismissedAt: timestamp("dismissed_at", { mode: "date" }),
    completedAt: timestamp("completed_at", { mode: "date" }),
  },
  (table) => [
    primaryKey({
      columns: [table.userId, table.promptId],
      name: "user_prompt_states_pkey",
    }),
    index("user_prompt_states_user_last_prompted_idx").on(
      table.userId,
      table.lastPromptedAt,
    ),
  ],
);

export const sushiiUpdatePostsInAppPublic = appPublic.table(
  "sushii_update_posts",
  {
    messageId: bigint("message_id", { mode: "bigint" }).primaryKey(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull(),
  },
  (table) => [index("sushii_update_posts_created_at_idx").on(table.createdAt)],
);

export const sushiiUpdateDeliveriesInAppPublic = appPublic.table(
  "sushii_update_deliveries",
  {
    postId: bigint("post_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    status: text("status").$type<DeliveryStatus>().notNull(),
    messageId: bigint("message_id", { mode: "bigint" }),
    errorCode: text("error_code"),
    attempts: integer("attempts").notNull().default(1),
    updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.postId, table.guildId],
      name: "sushii_update_deliveries_pkey",
    }),
    foreignKey({
      columns: [table.postId],
      foreignColumns: [sushiiUpdatePostsInAppPublic.messageId],
      name: "sushii_update_deliveries_post_id_fkey",
    }).onDelete("cascade"),
    index("sushii_update_deliveries_claimed_updated_at_idx")
      .on(table.updatedAt)
      .where(sql`${table.status} = 'claimed'`),
    check(
      "sushii_update_deliveries_status_check",
      sql`${table.status} IN (${sql.raw(DELIVERY_STATUSES.map((s) => `'${s}'`).join(", "))})`,
    ),
  ],
);

export const sushiiUpdateIntrosInAppPublic = appPublic.table(
  "sushii_update_intros",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).primaryKey(),
    sentAt: timestamp("sent_at", { mode: "date" }).notNull().defaultNow(),
  },
);

export const scheduleMessagesInAppPublic = appPublic.table(
  "schedule_messages",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    calendarId: text("calendar_id").notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
    year: smallint("year").notNull(),
    month: smallint("month").notNull(),
    messageIndex: smallint("message_index").notNull(),
    messageId: bigint("message_id", { mode: "bigint" }).notNull(),
    contentHash: text("content_hash").notNull().default(""),
    isArchived: boolean("is_archived").notNull().default(false),
    lastUpdatedAt: timestamp("last_updated_at", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.guildId,
        table.calendarId,
        table.year,
        table.month,
        table.messageIndex,
      ],
      name: "schedule_messages_pkey",
    }),
    foreignKey({
      columns: [table.guildId, table.calendarId],
      foreignColumns: [
        schedulesInAppPublic.guildId,
        schedulesInAppPublic.calendarId,
      ],
      name: "fk_schedule_messages_schedule",
    }).onDelete("cascade"),
    index("schedule_messages_calendar_idx").on(table.guildId, table.calendarId),
  ],
);

// ---------------------------------------------------------------------------
// Global leaderboard materialized views

function buildPeriodRankingView(period: "day" | "week" | "month") {
  return sql.raw(
    `SELECT filtered.user_id, all_time.all_time_xp, DENSE_RANK() OVER (ORDER BY filtered.total_xp DESC, filtered.user_id DESC) AS rank FROM (SELECT user_id, SUM(msg_${period}) AS total_xp FROM app_public.user_levels WHERE last_msg >= date_trunc('${period}', now()) AND last_msg < date_trunc('${period}', now()) + interval '1 ${period}' GROUP BY user_id) filtered JOIN (SELECT user_id, SUM(msg_all_time) AS all_time_xp FROM app_public.user_levels GROUP BY user_id) all_time ON filtered.user_id = all_time.user_id`,
  );
}

const globalRankingViewColumns = {
  userId: bigint("user_id", { mode: "bigint" }).notNull(),
  allTimeXp: bigint("all_time_xp", { mode: "bigint" }).notNull(),
  rank: bigint("rank", { mode: "bigint" }).notNull(),
};

export const globalUserLevelRankingsAllTime = appPublic
  .materializedView(
    "global_user_level_rankings_all_time",
    globalRankingViewColumns,
  )
  .as(
    sql`SELECT user_id, SUM(msg_all_time) AS all_time_xp, DENSE_RANK() OVER (ORDER BY SUM(msg_all_time) DESC, user_id DESC) AS rank FROM app_public.user_levels GROUP BY user_id`,
  );

export const globalUserLevelRankingsDay = appPublic
  .materializedView("global_user_level_rankings_day", globalRankingViewColumns)
  .as(buildPeriodRankingView("day"));

export const globalUserLevelRankingsWeek = appPublic
  .materializedView("global_user_level_rankings_week", globalRankingViewColumns)
  .as(buildPeriodRankingView("week"));

export const globalUserLevelRankingsMonth = appPublic
  .materializedView(
    "global_user_level_rankings_month",
    globalRankingViewColumns,
  )
  .as(buildPeriodRankingView("month"));

export const messageVerificationsInAppPublic = appPublic.table(
  "message_verifications",
  {
    code: text().primaryKey(),
    submitterUserId: text("submitter_user_id").notNull(),
    messageId: text("message_id").notNull(),
    channelId: text("channel_id").notNull(),
    authorId: text("author_id").notNull(),
    authorUsername: text("author_username").notNull(),
    content: text().notNull(),
    messageTimestamp: timestamp("message_timestamp", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    attachments: jsonb().notNull().$type<
      {
        filename: string;
        contentType: string | null;
        size: number;
        url?: string;
      }[]
    >(),
    channelContext: jsonb("channel_context").$type<
      | { type: "dm" }
      | { type: "group_dm"; name: string | null; recipients: string[] }
      | {
          type: "guild";
          guildId: string;
          guildName: string | null;
          memberCount: number | null;
          channelName: string | null;
        }
      | null
    >(),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .default(sql`now()`),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    })
      .notNull()
      .default(sql`now() + interval '24 hours'`),
  },
  (table) => [
    unique("message_verifications_submitter_message_unique").on(
      table.submitterUserId,
      table.messageId,
    ),
  ],
);

export const altIdentitiesInAppPublic = appPublic.table(
  "alt_identities",
  {
    id: serial("id").notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    nickname: text(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.id],
      name: "alt_identities_pkey",
    }),
  ],
);

export const altIdentityMembersInAppPublic = appPublic.table(
  "alt_identity_members",
  {
    identityId: integer("identity_id").notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    linkedBy: bigint("linked_by", { mode: "bigint" }).notNull(),
    linkedAt: timestamp("linked_at", { mode: "date" }).notNull().defaultNow(),
    reason: text(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.userId],
      name: "alt_identity_members_pkey",
    }),
    index("idx_alt_identity_members_identity").using(
      "btree",
      table.guildId.asc().nullsLast().op("int8_ops"),
      table.identityId.asc().nullsLast().op("int4_ops"),
    ),
    foreignKey({
      columns: [table.guildId, table.identityId],
      foreignColumns: [
        altIdentitiesInAppPublic.guildId,
        altIdentitiesInAppPublic.id,
      ],
      name: "alt_identity_members_guild_id_identity_id_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const permissionUsageInAppPublic = appPublic.table(
  "permission_usage",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    permission: text().notNull(),
    source: text().notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }),
    firstUsedAt: timestamp("first_used_at", { mode: "date" }).notNull(),
    lastUsedAt: timestamp("last_used_at", { mode: "date" }).notNull(),
    useCount: bigint("use_count", { mode: "bigint" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.guildId, table.userId, table.permission, table.source],
      name: "permission_usage_pkey",
    }),
    index("permission_usage_last_used_at_idx").on(table.lastUsedAt),
    index("permission_usage_user_id_idx").on(table.userId),
  ],
);

export const permissionUsageCoverageInAppPublic = appPublic.table(
  "permission_usage_coverage",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).primaryKey().notNull(),
    trackingStartedAt: timestamp("tracking_started_at", {
      mode: "date",
    }).notNull(),
    backfillClaimedAt: timestamp("backfill_claimed_at", { mode: "date" }),
    backfilledAt: timestamp("backfilled_at", { mode: "date" }),
    backfillCoverage:
      jsonb("backfill_coverage").$type<Record<string, string>>(),
  },
);

export const screeningGuildsInAppPublic = appPublic.table("screening_guilds", {
  guildId: bigint("guild_id", { mode: "bigint" }).primaryKey().notNull(),
  logChannelId: bigint("log_channel_id", { mode: "bigint" }),
  maxMessages: integer("max_messages").notNull(),
  windowHours: integer("window_hours").notNull(),
  policies: jsonb("policies").$type<ScreeningPolicy[]>().default([]).notNull(),
  lastTest: timestamp("last_test", { withTimezone: true }),
  testsToday: integer("tests_today").default(0).notNull(),
  reviewThreshold: doublePrecision("review_threshold").notNull(),
  rules: text("rules").array().$type<ScreeningRuleId[]>(),
  checkAvatars: boolean("check_avatars").notNull(),
  dailyCheckCap: integer("daily_check_cap").notNull(),
  enabled: boolean("enabled").default(false).notNull(),
});

export const guildFeatureFlagsInAppPublic = appPublic.table(
  "guild_feature_flags",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    flag: text("flag").$type<FeatureFlag>().notNull(),
    enabledBy: bigint("enabled_by", { mode: "bigint" }).notNull(),
    enabledAt: timestamp("enabled_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.flag] }),
    check(
      "guild_feature_flags_flag_check",
      sql`${table.flag} IN (${sql.raw(FEATURE_FLAGS.map((f) => `'${f}'`).join(", "))})`,
    ),
  ],
);

export const screeningVerdictsInAppPublic = appPublic.table(
  "screening_verdicts",
  {
    id: serial().primaryKey().notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    channelId: bigint("channel_id", { mode: "bigint" }).notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    messageId: bigint("message_id", { mode: "bigint" }).notNull(),
    kind: text("kind").$type<VerdictKind>().notNull(),
    automation: text("automation"),
    scores: jsonb("scores").$type<Partial<Record<ScreeningRuleId, number>>>(),
    categories: jsonb("categories").$type<string[]>(),
    topRule: text("top_rule").$type<ScreeningRuleId>(),
    flagged: boolean("flagged").default(false).notNull(),
    avatarHash: text("avatar_hash"),
    imageKey: text("image_key"),
    sourceUrl: text("source_url"),
    joinedAt: timestamp("joined_at", { mode: "date", withTimezone: true }),
    ordinal: integer("ordinal"),
    model: text("model"),
    cost: doublePrecision("cost"),
    judged: jsonb("judged").$type<JudgedText | JudgedImage>(),
    error: text("error"),
    postChannelId: bigint("post_channel_id", { mode: "bigint" }),
    postMessageId: bigint("post_message_id", { mode: "bigint" }),
    outcome: text("outcome").$type<VerdictOutcome>(),
    outcomeBy: bigint("outcome_by", { mode: "bigint" }),
    outcomeAction: text("outcome_action"),
    ignoreReason: text("ignore_reason").$type<IgnoreReason>(),
    outcomeAt: timestamp("outcome_at", { mode: "date", withTimezone: true }),
    messageDeleted: boolean("message_deleted").default(false).notNull(),
    createdAt: timestamp("created_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    check(
      "screening_verdicts_kind_check",
      sql`${table.kind} IN ('text', 'pfp', 'image', 'automod', 'miss')`,
    ),
    check(
      "screening_verdicts_outcome_check",
      sql`${table.outcome} IN ('ignored', 'actioned')`,
    ),
    check(
      "screening_verdicts_ignore_reason_check",
      sql`${table.ignoreReason} IN (${sql.raw(IGNORE_REASONS.map((r) => `'${r}'`).join(", "))})`,
    ),
    uniqueIndex("screening_automation_once")
      .on(table.messageId)
      .where(sql`automation is not null`),
    index("screening_verdicts_created_at_idx").on(table.createdAt),
    index("screening_verdicts_guild_id_created_at_idx").on(
      table.guildId,
      table.createdAt,
    ),
    index("screening_verdicts_guild_id_user_id_created_at_idx").on(
      table.guildId,
      table.userId,
      table.createdAt,
    ),
    index("screening_verdicts_user_id_avatar_hash_idx").on(
      table.userId,
      table.avatarHash,
    ),
    index("screening_verdicts_guild_id_image_key_idx").on(
      table.guildId,
      table.imageKey,
    ),
    index("screening_verdicts_message_id_idx").on(table.messageId),
    index("screening_verdicts_post_message_id_idx").on(table.postMessageId),
  ],
);

export const feedbackInAppPublic = appPublic.table(
  "feedback",
  {
    id: serial().primaryKey().notNull(),
    userId: bigint("user_id", { mode: "bigint" }).notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }),
    source: text().notNull(),
    kind: text().notNull(),
    feature: text(),
    traceId: text("trace_id"),
    content: text().notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("feedback_user_id_created_at_idx").on(table.userId, table.createdAt),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const productEventsInAppPublic = appPublic.table(
  "product_events",
  {
    id: bigint("id", { mode: "bigint" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    occurredAt: timestamp("occurred_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    name: text().notNull(),
    feature: text().notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }),
    actor: bytea(),
    props: jsonb()
      .$type<Readonly<Record<string, string>>>()
      .default({})
      .notNull(),
  },
  (table) => [
    index("product_events_occurred_at_idx").on(table.occurredAt),
    index("product_events_name_occurred_at_idx").on(
      table.name,
      table.occurredAt,
    ),
    index("product_events_actor_idx").on(table.actor),
  ],
);

export const productUsageWeeklyInAppPublic = appPublic.table(
  "product_usage_weekly",
  {
    week: date().notNull(),
    feature: text().notNull(),
    guilds: integer(),
    actors: integer(),
    events: integer().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.week, table.feature],
      name: "product_usage_weekly_pkey",
    }),
  ],
);

export const productRetentionWeeklyInAppPublic = appPublic.table(
  "product_retention_weekly",
  {
    cohortWeek: date("cohort_week").notNull(),
    unit: text().$type<"user" | "guild">().notNull(),
    feature: text().notNull(),
    weeksLater: smallint("weeks_later").notNull(),
    base: integer(),
    retained: integer(),
  },
  (table) => [
    primaryKey({
      columns: [table.cohortWeek, table.unit, table.feature, table.weeksLater],
      name: "product_retention_weekly_pkey",
    }),
  ],
);

export const productRollupStateInAppPublic = appPublic.table(
  "product_rollup_state",
  {
    id: boolean().primaryKey().default(true),
    watermark: date().notNull(),
  },
  (table) => [check("product_rollup_state_single_row", sql`${table.id}`)],
);

export const reasonTemplatesInAppPublic = appPublic.table(
  "reason_templates",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey().notNull(),
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    shortcut: text(),
    content: text().notNull(),
    contentKey: text("content_key").notNull(),
    createdBy: bigint("created_by", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }),
    useCount: integer("use_count").default(0).notNull(),
    lastUsedAt: timestamp("last_used_at", { mode: "date", withTimezone: true }),
  },
  (table) => [
    uniqueIndex("reason_templates_guild_id_shortcut_key")
      .on(table.guildId, table.shortcut)
      .where(sql`${table.shortcut} IS NOT NULL`),
    uniqueIndex("reason_templates_guild_id_content_key_key").on(
      table.guildId,
      table.contentKey,
    ),
    index("reason_templates_guild_id_use_count_idx").on(
      table.guildId,
      table.useCount.desc(),
    ),
  ],
);

export const serverNameHistoryInAppPublic = appPublic.table(
  "server_name_history",
  {
    guildId: bigint("guild_id", { mode: "bigint" }).notNull(),
    name: text().notNull(),
    lastUsedAt: timestamp("last_used_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.guildId, t.name] }),
    index("server_name_history_guild_id_last_used_at_idx").on(
      t.guildId,
      t.lastUsedAt.desc(),
    ),
  ],
);
