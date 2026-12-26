-- Sync paged through tasks by a timestamp cut to milliseconds, so it could skip
-- any task whose own timestamp was finer than that. Mark those as changed once,
-- and every device that missed them fetches them on its next sync.
UPDATE "tasks" SET "updated_at" = now() AT TIME ZONE 'utc' WHERE "updated_at" <> date_trunc('milliseconds', "updated_at");
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "updated_at" SET DATA TYPE timestamp (3);--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "updated_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "is_device" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Phones sign in with every permission, every project and no expiry, which is
-- also how they are told apart from the tokens made in settings until now.
UPDATE "api_tokens" SET "is_device" = true WHERE "expires_at" IS NULL AND "project_ids" IS NULL AND "scopes" @> '["tasks:delete"]'::jsonb;
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "session_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "tasks_updated_idx" ON "tasks" USING btree ("updated_at","id");