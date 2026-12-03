import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { runCheck, scoreThrows, type CheckScore, type CheckThrow } from "../src/tracking/check";
import type { TrackEnds, TrackLabel } from "../src/tracking/labels";
import { linkParamsFor } from "../src/tracking/links";

// The naming check (`src/tracking/check.ts`) on one film's exports, with no database. The folder holds, from the
// live site as the coach: naming-<film>.json (GET /api/films/<id>/tracking/naming-export), throws-<film>.json
// (GET .../tracking/throws) and players-<film>.json (GET /api/players), plus optionally the tracker's result
// folder (header.json, for the tracker's receiver where the coach picked another).
//   npx tsx scripts/naming-check.ts --dir "<Film Room>/bbq" --film bbq --team "Texas BBQ" [--budget 5]
//     [--baseline scripts/naming-check.baseline.json] [--save]
// Prints the four numbers; with a baseline, the change from it, and exits 1 when the wrong-name rate rose.
const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    film: { type: "string", default: "bbq" },
    team: { type: "string", default: "Texas BBQ" },
    budget: { type: "string", default: "5" },
    sets: { type: "string", default: "0" },
    header: { type: "string" },
    baseline: { type: "string", default: "scripts/naming-check.baseline.json" },
    save: { type: "boolean", default: false },
    label: { type: "string", default: "" },
  },
});
if (!values.dir) {
  console.error('usage: npx tsx scripts/naming-check.ts --dir FOLDER [--film bbq] [--team "Texas BBQ"] [--budget 5] [--save]');
  process.exit(1);
}
const read = <T>(name: string): T => JSON.parse(readFileSync(join(values.dir!, name), "utf8")) as T;
const naming = read<{
  width: number;
  height: number;
  sceneCuts: number[];
  appearanceMethod?: string | null;
  hidden: number[];
  tracks: TrackEnds[];
  labels: TrackLabel[];
}>(`naming-${values.film}.json`);
const { players } = read<{ players: { id: string; team?: string }[] }>(`players-${values.film}.json`);
const { throws } = read<{
  throws: {
    flightId: number;
    startSec: number;
    endSec: number;
    releaseSec: number | null;
    thrower: { trackId: number | null; playerId: string | null };
    receiver: { trackId: number | null; playerId: string | null };
    throwerCandidates: { trackId: number }[];
    throwerPicked: boolean;
    receiverPicked: boolean;
  }[];
}>(`throws-${values.film}.json`);

const team = new Set(players.filter((p) => (p.team ?? "") === values.team).map((p) => p.id));
const truth = naming.labels.filter((l) => team.has(l.playerId));

// The tracker's own thrower and receiver, for throws where the coach picked someone else.
const guess = new Map<number, { thrower: number | null; receiver: number | null }>();
const headerPath = values.header ?? findHeader(values.dir);
if (headerPath) {
  const header = JSON.parse(readFileSync(headerPath, "utf8")) as {
    disc?: { flights?: { flight_id: number; thrower_track_id?: number | null; receiver_track_id?: number | null }[] };
  };
  for (const f of header.disc?.flights ?? []) guess.set(f.flight_id, { thrower: f.thrower_track_id ?? null, receiver: f.receiver_track_id ?? null });
}
const onTeam = (id: string | null) => (id && team.has(id) ? id : null);
const checkThrows: CheckThrow[] = throws.map((t) => ({
  flightId: t.flightId,
  releaseT: t.releaseSec ?? t.startSec,
  catchT: t.endSec,
  throwerTrack: t.throwerPicked ? (t.throwerCandidates[0]?.trackId ?? guess.get(t.flightId)?.thrower ?? null) : t.thrower.trackId,
  receiverTrack: t.receiverPicked ? (guess.get(t.flightId)?.receiver ?? null) : t.receiver.trackId,
  thrower: onTeam(t.thrower.playerId),
  receiver: onTeam(t.receiver.playerId),
  throwerPicked: t.throwerPicked,
  receiverPicked: t.receiverPicked,
}));

const params = linkParamsFor(naming.appearanceMethod);
const aspect = naming.width / naming.height;
const hidden = new Set(naming.hidden);
const sets = values.sets === "off" ? null : Number(values.sets);
const run = (budget: number) =>
  runCheck(naming.tracks, truth, naming.sceneCuts, aspect, checkThrows, params, { budget, setMinLogOdds: sets, hidden });

const started = Date.now();
const budgeted = run(Number(values.budget));
const full = run(Infinity);

interface Board {
  named: number;
  clicksPerPoint: number;
  wrong: number;
  throws: number;
  detail: Record<string, number | string>;
}
const pct = (a: number, b: number) => (b > 0 ? (100 * a) / b : 0);
const board = (b: CheckScore, f: CheckScore): Board => ({
  named: pct(b.rightSec, b.truthSec),
  clicksPerPoint: f.clicks / Math.max(1, f.points),
  wrong: pct(b.wrongSec, b.namedSec),
  throws: pct(b.throws.thrower.right + b.throws.receiver.right, b.throws.thrower.of + b.throws.receiver.of),
  detail: {
    budget: Number(values.budget),
    points: b.points,
    truthSec: Math.round(b.truthSec),
    rightSec: Math.round(b.rightSec),
    wrongSec: Math.round(b.wrongSec),
    clicksInBudget: b.clicks,
    suggestClicks: b.suggestClicks,
    setClicks: b.setClicks,
    handClicks: b.handClicks,
    fullClicks: f.clicks,
    fullWrongPct: Number(pct(f.wrongSec, f.namedSec).toFixed(2)),
    thrower: `${b.throws.thrower.right}/${b.throws.thrower.of}`,
    receiver: `${b.throws.receiver.right}/${b.throws.receiver.of}`,
    picked: `${b.throws.picked.right}/${b.throws.picked.of}`,
    // Throw ends right with every coach name in place: the most names alone can reach (the rest is the tracker).
    throwsCeilingPct: Number(pct(ceiling.thrower.right + ceiling.receiver.right, ceiling.thrower.of + ceiling.receiver.of).toFixed(1)),
  },
});
const ceiling = scoreThrows(checkThrows, truth.filter((l) => !hidden.has(l.trackId)));
const now = board(budgeted, full);

const row = (name: string, b: Board) =>
  `${name.padEnd(10)} ${b.named.toFixed(1).padStart(8)}% ${b.clicksPerPoint.toFixed(2).padStart(9)} ${b.wrong.toFixed(2).padStart(8)}% ${b.throws.toFixed(1).padStart(8)}%`;
console.log(`naming check: ${values.film}, team ${values.team}, ${values.budget} clicks a point (${((Date.now() - started) / 1000).toFixed(0)} s)`);
console.log(`${"".padEnd(10)} ${"(a) named".padStart(9)} ${"(b) clk/pt".padStart(9)} ${"(c) wrong".padStart(9)} ${"(d) throws".padStart(9)}`);
let base: Board | null = null;
if (existsSync(values.baseline)) {
  base = (JSON.parse(readFileSync(values.baseline, "utf8")) as { board: Board }).board;
  console.log(row("baseline", base));
}
console.log(row("now", now));
console.log(Object.entries(now.detail).map(([k, v]) => `${k} ${v}`).join(", "));
console.log("goal: (a) >= 90% at <= 5 clicks a point, (c) <= 2%");

if (values.save) {
  writeFileSync(
    values.baseline,
    JSON.stringify({ film: values.film, team: values.team, label: values.label, date: new Date().toISOString().slice(0, 10), board: now }, null, 2) + "\n",
  );
  console.log(`saved ${values.baseline}`);
} else if (base && now.wrong > base.wrong + 0.005) {
  console.error(`wrong names rose: ${base.wrong.toFixed(2)}% -> ${now.wrong.toFixed(2)}%. This change does not ship.`);
  process.exit(1);
}

function findHeader(dir: string): string | undefined {
  for (const sub of ["bbq-result-v2/bbq-max-v2", "result"]) {
    const p = join(dir, sub, "header.json");
    if (existsSync(p)) return p;
  }
  return undefined;
}
