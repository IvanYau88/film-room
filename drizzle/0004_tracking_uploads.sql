CREATE TABLE "tracking_upload_chunks" (
	"upload_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "tracking_upload_chunks_upload_id_idx_pk" PRIMARY KEY("upload_id","idx")
);
--> statement-breakpoint
ALTER TABLE "tracking_upload_chunks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tracking_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"header" jsonb NOT NULL,
	"chunk_indexes" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tracking_uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tracking_upload_chunks" ADD CONSTRAINT "tracking_upload_chunks_upload_id_tracking_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."tracking_uploads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracking_uploads" ADD CONSTRAINT "tracking_uploads_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;