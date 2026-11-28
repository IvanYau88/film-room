CREATE TABLE "detector_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"t" double precision NOT NULL,
	"boxes" jsonb NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "detector_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "detector_checks" ADD CONSTRAINT "detector_checks_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "detector_checks_film_t_idx" ON "detector_checks" USING btree ("film_id","t");