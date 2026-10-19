import { count } from "drizzle-orm";
import type { Db } from "./connect";
import { ROSTER_SEED } from "./roster";
import { players } from "./schema";
import { slugify } from "@/lib/slug";

/** Seeds the roster only into an empty table so edits made in the app are never undone. */
export async function seedRoster(db: Db): Promise<void> {
  const [row] = await db.select({ n: count() }).from(players);
  if ((row?.n ?? 0) > 0) return;
  await db
    .insert(players)
    .values(ROSTER_SEED.map((name) => ({ name, slug: slugify(name) })))
    .onConflictDoNothing();
}
