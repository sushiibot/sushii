ALTER TABLE "app_public"."screening_guilds" ADD COLUMN "policies" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "app_public"."screening_guilds" ADD COLUMN "last_test" timestamp with time zone;
ALTER TABLE "app_public"."screening_guilds" ADD COLUMN "tests_today" integer DEFAULT 0 NOT NULL;
ALTER TABLE "app_public"."screening_verdicts" ADD COLUMN "automation" text;
CREATE UNIQUE INDEX "screening_automation_once" ON "app_public"."screening_verdicts" USING btree ("message_id") WHERE automation is not null;