CREATE TABLE "film_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"film_id" uuid NOT NULL,
	"at_sec" double precision NOT NULL,
	"verdict" text NOT NULL,
	"source" text NOT NULL,
	"scorer_id" uuid,
	"assist_id" uuid,
	"team" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "film_goals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "film_goals" ADD CONSTRAINT "film_goals_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_goals" ADD CONSTRAINT "film_goals_scorer_id_players_id_fk" FOREIGN KEY ("scorer_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_goals" ADD CONSTRAINT "film_goals_assist_id_players_id_fk" FOREIGN KEY ("assist_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "film_goals_film_idx" ON "film_goals" USING btree ("film_id","at_sec");