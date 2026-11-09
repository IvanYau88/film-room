CREATE TYPE "public"."account_role" AS ENUM('coach', 'player');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"password_temporary" boolean DEFAULT false NOT NULL,
	"role" "account_role",
	"player_id" uuid,
	"session_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_username_unique" UNIQUE("username"),
	CONSTRAINT "accounts_player_id_unique" UNIQUE("player_id"),
	CONSTRAINT "accounts_player_is_player" CHECK ("accounts"."player_id" is null or "accounts"."role" = 'player')
);
--> statement-breakpoint
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "team_invite" (
	"slot" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_invite_one_slot" CHECK ("team_invite"."slot" = 1)
);
--> statement-breakpoint
ALTER TABLE "team_invite" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP INDEX "players_email_idx";--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "players" DROP COLUMN "email";