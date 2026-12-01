CREATE TABLE "helper_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "helper_keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
ALTER TABLE "helper_keys" ENABLE ROW LEVEL SECURITY;