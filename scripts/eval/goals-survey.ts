// Goals check: lays the app's goal stretches (`src/tracking/goals.ts`) against the coach's own goal times.
// Read-only: every read runs in one READ ONLY transaction.
//   npx tsx --env-file=.env.local scripts/eval/goals-survey.ts --film BBQ [--truth scripts/eval/goals-bbq.truth.json]
// --truth is a JSON array of YouTube seconds, one per real goal (end zone drills left out).
// goals-bbq.truth.json is the coach's goal times for the BBQ vs Dreadnought film, checked by eye on 2026-12-11.
// History on that film: a catch in an end zone alone found 2 of 9 goals with 13 false. Long throws from near a
// goal line are pulls only when the receiving team waits where they land (4:53, 12:12, 15:53 and 19:25 were
// long throws out of a pinned end zone, or a toss after a goal).
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ilike } from "drizzle-orm";
import { connectPostgres } from "../../src/db/connect";
import { createRepo } from "../../src/db/repo";
import { films } from "../../src/db/schema";
import { anchorField } from "../../src/tracking/field";
import { carryFieldWindow, windowField } from "../../src/tracking/field-load";
import { throwsOnField } from "../../src/tracking/field-map";
import { caughtIn, depthIn, goalStretches, pullFrom } from "../../src/tracking/goals";
import { inPlayByFrame, onlyInPlay } from "../../src/tracking/in-play";
import { resolveThrows } from "../../src/tracking/throws";

const { values } = parseArgs({ options: { film: { type: "string", default: "BBQ" }, truth: { type: "string" } } });
/** A stretch holds a goal when the goal falls inside it, give or take this much. */
const TOL_SEC = 4;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const handle = connectPostgres(url);
const data = await handle.db
  .transaction(
    async (tx) => {
      const repo = createRepo(tx);
      const found = await tx.select({ id: films.id, title: films.title }).from(films).where(ilike(films.title, `%${values.film}%`));
      if (found.length !== 1) throw new Error(`"${values.film}" matches ${found.length} films: ${found.map((f) => f.title).join(", ")}`);
      const film = found[0]!;
      const run = await repo.getTrackingRun(film.id);
      if (!run) throw new Error(`${film.title} has no tracking`);
      // One after another: a transaction is one connection, and pg will not queue queries on it.
      const disc = await repo.getDiscFlights(run.id);
      const labels = await repo.listTrackLabels(run.id);
      const window = await carryFieldWindow(repo, run, 0, Number.MAX_SAFE_INTEGER);
      return { film, run, disc, labels, window };
    },
    { accessMode: "read only" },
  )
  .finally(() => handle.close?.());

const { film, run, disc, labels, window } = data;
const offset = run.youtubeOffsetSec;
const field = windowField(window);
// The same in-play people the metrics route measures with.
const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
const playing = onlyInPlay(
  window.frames,
  inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden: new Set(run.hiddenTracks),
    named: new Set(labels.map((l) => l.trackId)),
    sceneCuts: run.sceneCuts,
  }),
);
const onField = new Map(throwsOnField(disc.flights, playing, window.mappings, field).map((t) => [t.flightId, t]));
const throws = resolveThrows(disc.flights, offset, labels, disc.picks, run.hiddenTracks, disc.receiverPicks);
const [spanFrom, spanTo] = run.trackedSpan;
const edges = [...run.sceneCuts.filter((c) => c > spanFrom && c < spanTo), spanTo].map((c) => c + offset).sort((a, b) => a - b);
const stretches = goalStretches(throws, onField, field, edges);
const mm = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

console.log(`${film.title}: ${field.name}, ${throws.length} throws, ${onField.size} on the field`);
console.log("\nLong throws (pull or not):");
for (const t of throws) {
  const f = onField.get(t.flightId);
  if (!f || f.nearLanding === null) continue;
  const from = f.to[0] < f.from[0] ? "B" : "A";
  console.log(
    `  ${mm(t.startSec)} ${f.from[0].toFixed(0)} -> ${f.to[0].toFixed(0)} m (${f.m.toFixed(0)} m, ${depthIn(field, f.from[0], from).toFixed(0)} m past ${from}'s goal line): ` +
      `${Math.round(f.nearLanding * 100)}% near landing${pullFrom(field, f) ? " PULL" : ""}`,
  );
}
console.log(`End zone catches: ${throws.filter((t) => onField.has(t.flightId) && caughtIn(field, onField.get(t.flightId)!)).length}`);
console.log(`\nGoal stretches: ${stretches.length}`);
for (const s of stretches) {
  console.log(`  ${s.why.padEnd(4)} end ${s.end} ${mm(s.from)}-${mm(s.to)}${s.likely ? ` likely ${mm(s.likely.at)}` : ""}`);
}

if (values.truth) {
  const truth: number[] = JSON.parse(readFileSync(values.truth, "utf8"));
  const holds = (g: number) => stretches.find((s) => g >= s.from - TOL_SEC && g <= s.to + TOL_SEC);
  console.log(`\nAgainst ${truth.length} real goals:`);
  let found = 0;
  let exact = 0;
  for (const g of truth) {
    const s = holds(g);
    if (s) found++;
    if (s?.likely && Math.abs(s.likely.at - g) <= TOL_SEC) exact++;
    console.log(`  ${mm(g)}: ${s ? `in ${s.why} stretch ${mm(s.from)}-${mm(s.to)}${s.likely ? `, likely ${mm(s.likely.at)}` : ""}` : "MISSED"}`);
  }
  const empty = stretches.filter((s) => !truth.some((g) => g >= s.from - TOL_SEC && g <= s.to + TOL_SEC));
  const wrongLikely = stretches.filter((s) => s.likely && !empty.includes(s) && !truth.some((g) => Math.abs(s.likely!.at - g) <= TOL_SEC));
  console.log(`\nFound ${found} of ${truth.length} goals in ${stretches.length} stretches; ${empty.length} hold no goal (${empty.map((s) => mm(s.from)).join(", ") || "none"}).`);
  console.log(`Likely catch right for ${exact}; wrong for ${wrongLikely.length} (${wrongLikely.map((s) => mm(s.likely!.at)).join(", ") || "none"}).`);
}
