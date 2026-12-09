ALTER TABLE "accounts" ADD COLUMN "admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_admin_is_coach" CHECK (not "accounts"."admin" or "accounts"."role" = 'coach');--> statement-breakpoint
-- Every coach so far could do everything: they all stay admins, and an admin makes others plain coaches.
UPDATE "accounts" SET "admin" = true WHERE "role" = 'coach';
