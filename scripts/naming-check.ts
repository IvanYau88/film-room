import type { AppearanceLinks } from "../src/tracking/schema";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { lineRejections } from "../src/tracking/stat-log";
import { swapChecksOf, type SwapCheck } from "../src/tracking/swaps";
import { linesFromNames, runCheck, scoreThrows, type CheckScore, type CheckThrow } from "../src/tracking/check";
import type { TrackEnds, TrackLabel } from "../src/tracking/labels";
import { linkParamsFor, type LinkParams } from "../src/tracking/links";
import { MOMENT_MAX_PICKS, MOMENT_MIN_LOG_ODDS, NUMBER_LOG_ODDS } from "../src/tracking/moment";
import { DEFAULT_LOOK_METRIC, type LookMetricParams } from "../src/tracking/look-metric";
import { withJersey } from "../src/tracking/numbers";
import { anchorField, carryAnchors, type FieldAnchor } from "../src/tracking/field";
import { readChunk } from "../src/tracking/import";
import { findCrossings } from "../src/tracking/crossings";
import type { CrossingSpan } from "../src/tracking/name-guard";
import { inPlayByFrame, offFieldTracks, trackInPlay } from "../src/tracking/in-play";
import type { TrackingFrame } from "../src/tracking/schema";

// The naming check (`src/tracking/check.ts`) on one film's exports, with no database. The folder holds, from the
// live site as the coach: naming-<film>.json (GET /api/films/<id>/tracking/naming-export), throws-<film>.json
// (GET .../tracking/throws) and players-<film>.json (GET /api/players), plus optionally the tracker's result
// folder (header.json, for the tracker's receiver where the coach picked another).
//   npx tsx scripts/naming-check.ts --dir "<Film Room>/naming-1021"            (the main team, 10-21 practice)
//   npx tsx scripts/naming-check.ts --dir "<Film Room>/bbq" --film bbq --team "Texas BBQ"   (other teams' game film)
//     [--budget 5] [--votes VOTES.json] [--order set-first|suggest-first] [--sets N|off] [--set-picks N|all] [--set-numbers N|off]
//     [--find SEED,ROUNDS|off] [--hand gain|longest] [--present off|named|named+N [--seed N]] [--lines off|named|log]
//     [--baseline FILE] [--save --label TEXT]
// Defaults are the app as it is: its set threshold and number weight, the export's number reads.
// Prints the four numbers; with a baseline, the change from it, and exits 1 when the wrong-name rate rose.
const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    // The main team's held-out practice by default (no re-id model trains on 10-21); "" is the main team,
    // whose players carry no team in players-<film>.json.
    film: { type: "string", default: "1021" },
    team: { type: "string", default: "" },
    budget: { type: "string", default: "5" },
    // "Name everyone here" threshold (log-odds); "off" leaves sets out. Default: the app's.
    sets: { type: "string", default: String(MOMENT_MIN_LOG_ODDS) },
    // Most names one "Name everyone here" set proposes; "all" for no limit. Default: the app's.
    "set-picks": { type: "string", default: String(MOMENT_MAX_PICKS) },
    // "Find all" after a first pass: "SEED,ROUNDS" (clicks a point first, then rounds of Find all); "off" for none.
    find: { type: "string", default: "off" },
    header: { type: "string" },
    // Default: scripts/naming-check.baseline-<film>.json (the BBQ film's is scripts/naming-check.baseline.json).
    baseline: { type: "string" },
    save: { type: "boolean", default: false },
    label: { type: "string", default: "" },
    // Jersey number reads per track, {trackId: {number: reads}}, as PUT .../tracking/numbers takes them, in
    // place of the export's own (`jerseyVotes`).
    votes: { type: "string" },
    // "Name everyone here" weighs roster numbers at these log-odds ("off" leaves them out). Default: the app's.
    "set-numbers": { type: "string", default: String(NUMBER_LOG_ODDS) },
    // What the coach does first in a point: "set-first" (Name everyone here) or "suggest-first".
    order: { type: "string", default: "set-first" },
    // The coach's field anchors (GET .../tracking/field saved as a file), to judge who is off the field when the
    // export has no `offField`; needs the tracker's result folder (--result, or found under --dir).
    field: { type: "string" },
    result: { type: "string" },
    // Older exports lump the other team in with hidden tracks: "shirt" takes the hidden tracks in the shirt group
    // the team's named tracks are not in as the other team's marks.
    // Default: "shirt" for another team's game film (--team set), "off" for the main team's practice, where
    // both shirt colours are the team and the app marks nobody as the other team.
    opponents: { type: "string" },
    // Whether "Name everyone here" leaves the off-field tracks out ("off": as the app did before).
    "sets-off-field": { type: "string", default: "on" },
    // Link settings over the run's own (`LinkParams`), as JSON: to try a look model before the app has it.
    links: { type: "string" },
    // Which track the coach names by hand: "gain" (the most film its name brings, as the queue orders them) or
    // "longest" in the point (the app before #162).
    hand: { type: "string", default: "gain" },
    // Who was there: "named" is every team player the coach named in the film (attendance), "named+N" the same
    // plus N roster players who were not there (a checklist is never perfect; picked with --seed). Candidate
    // lists offer only them.
    present: { type: "string", default: "off" },
    seed: { type: "string", default: "1" },
    // Who was on the field each point: "named" is the players named in it (an upper bound for a coach's lines);
    // "log" is the film's stat log as the app uses it (the export's statLines).
    lines: { type: "string", default: "off" },
    // "Name everyone here" by the look margin (the next player this many times farther) instead of --sets.
    "set-margin": { type: "string", default: "off" },
    // "Meet the team" first: "GROUPS,SHOWN" look groups of SHOWN tracks each; GROUPS may be "players" (as many
    // as the players named in the film) or a multiple of it ("1.5players").
    "meet-team": { type: "string", default: "off" },
    // A set's pick on a track the coach never named: "wrong" (a "Not them", as always) or "skip" (not scored).
    unknown: { type: "string", default: "wrong" },
    // The per-film look metric's settings over the app's (`LookMetricParams`), as JSON.
    "look-metric": { type: "string" },
    // With --field: off the field when in play on under this share of its mapped frames (the app's is OFF_FIELD_SHARE).
    "off-share": { type: "string" },
    // Write the scores (budgeted, full, and each point's) to this file, for scripts/naming-fair.ts.
    json: { type: "string" },
    "given-out": { type: "string" },
    exclusive: { type: "string", default: "off" },
    "frames-dir": { type: "string" },
    // "Name everyone here" with maybes: "FLOOR,MAX" (log-odds above FLOOR, up to MAX a set, each its own Yes).
    "set-maybe": { type: "string", default: "off" },
    "point-players": { type: "boolean", default: false },
    "set-calibrate": { type: "string", default: "off" },
    "swaps-dir": { type: "string" },
    // How "Name everyone here" picks its moment: "busiest" (the app's) or "gain".
    "set-moment": { type: "string", default: "busiest" },
  },
});
const baselinePath = values.baseline ?? (values.film === "bbq" ? "scripts/naming-check.baseline.json" : `scripts/naming-check.baseline-${values.film}.json`);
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
  appearanceLinks?: AppearanceLinks | null;
  hidden: number[];
  tracks: TrackEnds[];
  labels: TrackLabel[];
  jerseyVotes?: Record<string, Record<string, number>>;
  offField?: number[];
  opponentTracks?: number[];
  youtubeOffsetSec?: number;
  statLines?: { startSec: number; endSec: number; line: string[]; partial: boolean }[] | null;
}>(`naming-${values.film}.json`);
const { players } = read<{ players: { id: string; team?: string; number?: string }[] }>(`players-${values.film}.json`);
const votes = values.votes
  ? (JSON.parse(readFileSync(values.votes, "utf8")) as Record<string, Record<string, number>>)
  : (naming.jerseyVotes ?? {});
const hasVotes = Object.keys(votes).length > 0;
naming.tracks = withJersey(naming.tracks, votes);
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

const opponentsRule = values.opponents ?? (values.team ? "shirt" : "off");
const opponentTracks = naming.opponentTracks ?? (opponentsRule === "shirt" ? opponentsByShirt() : []);
const offField = naming.offField ? new Set(naming.offField) : values.field ? offFieldFromFiles(values.field) : new Set<number>();
const params = { ...linkParamsFor(naming.appearanceMethod, naming.appearanceLinks), ...(values.links ? (JSON.parse(values.links) as Partial<LinkParams>) : {}) };
const aspect = naming.width / naming.height;
const hidden = new Set(naming.hidden);
/** The tracker's likely swaps for this film, from `--swaps-dir`/run<film>-clip/header.json; none without one. */
function swapStops(): SwapCheck[] | null {
  if (!values["swaps-dir"]) return null;
  const file = join(values["swaps-dir"], `run${values.film}-clip`, "header.json");
  return existsSync(file) ? swapChecksOf(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : [];
}
const sets = values.sets === "off" ? null : Number(values.sets);
const setPicks = values["set-picks"] === "all" ? null : Number(values["set-picks"]);
if (setPicks !== null && !(Number.isInteger(setPicks) && setPicks > 0)) throw new Error('--set-picks takes a whole number or "all"');
if (values.find !== "off" && !/^\d+,\d+$/.test(values.find)) throw new Error('--find takes "SEED,ROUNDS" or "off"');
const [seed, rounds] = values.find === "off" ? [null, null] : values.find.split(",").map(Number);
const find = seed === null || seed === undefined ? null : { seedPerPoint: seed, rounds: rounds ?? 4 };
const present = presentPlayers(values.present);
const lines = values.lines === "named" ? linesFromNames(truth, naming.sceneCuts) : values.lines === "off" || values.lines === "log" ? null : bad("--lines takes named, log or off");
const logPoints = values.lines === "log" ? (naming.statLines ?? bad("--lines log needs an export of a film with a saved stat log")) : [];
const seedRejected = logPoints.length
  ? lineRejections(
      logPoints.map((p, index) => ({ ...p, index, line: new Set(p.line) })),
      naming.tracks,
      naming.youtubeOffsetSec ?? 0,
      players.filter((p) => (p.team ?? "") === values.team).map((p) => p.id),
      new Map(),
      offField,
    )
  : null;
const run = (budget: number) =>
  runCheck(naming.tracks, truth, naming.sceneCuts, aspect, checkThrows, params, {
    budget,
    setMinLogOdds: sets,
    hidden,
    find,
    roster: players.filter((p) => (p.team ?? "") === values.team),
    numberLogOdds: values["set-numbers"] === "off" || !hasVotes ? null : Number(values["set-numbers"]),
    order: values.order === "set-first" ? "set-first" : "suggest-first",
    offField,
    setsSkipOffField: values["sets-off-field"] !== "off",
    opponentTracks,
    handPick: values.hand === "gain" ? "gain" : "longest",
    setMaxPicks: setPicks,
    present,
    lines,
    seedRejected,
    unknownPicks: values.unknown === "skip" ? "skip" : "wrong",
    setMoment: values["set-moment"] === "gain" ? "gain" : "busiest",
    pointPlayers: values["point-players"],
    swapStops: swapStops(),
    exclusive: values.exclusive === "off" ? null : values.exclusive === "app" || values.exclusive === "cross" ? values.exclusive : bad("--exclusive takes off, app or cross"),
    crossings: values.exclusive === "cross" ? allCrossings() : null,
    setCalibrate: values["set-calibrate"] === "off" ? null : (([step, floor]) => ({ step: Number(step), floor: Number(floor ?? 0) }))(values["set-calibrate"].split(",")),
    setMaybe: values["set-maybe"] === "off" ? null : (([floor, max]) => ({ floor: Number(floor), max: Number(max ?? 4) }))(values["set-maybe"].split(",")),
    lookMetric: { ...DEFAULT_LOOK_METRIC, ...(values["look-metric"] ? (JSON.parse(values["look-metric"]) as Partial<LookMetricParams>) : {}) },
    setMargin: values["set-margin"] === "off" ? null : Number(values["set-margin"]),
    meetTeam: meetTeam(values["meet-team"]),
  });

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
// (a) and (c) on the field when the field mapping says who is (the goal is on-field time), else on every name.
const board = (b: CheckScore, f: CheckScore): Board => ({
  named: b.onField ? pct(b.onField.rightSec, b.onField.truthSec) : pct(b.rightSec, b.truthSec),
  clicksPerPoint: f.clicks / Math.max(1, f.points),
  wrong: b.onField ? pct(b.onField.wrongSec, b.onField.namedSec) : pct(b.wrongSec, b.namedSec),
  throws: pct(b.throws.thrower.right + b.throws.receiver.right, b.throws.thrower.of + b.throws.receiver.of),
  detail: {
    budget: Number(values.budget),
    points: b.points,
    scoredOn: b.onField ? "on-field names" : "all names",
    onFieldTruthSec: b.onField ? Math.round(b.onField.truthSec) : "-",
    allNamesPct: Number(pct(b.rightSec, b.truthSec).toFixed(1)),
    allWrongPct: Number(pct(b.wrongSec, b.namedSec).toFixed(2)),
    truthSec: Math.round(b.truthSec),
    rightSec: Math.round(b.rightSec),
    wrongSec: Math.round(b.wrongSec),
    clicksInBudget: b.clicks,
    suggestClicks: b.suggestClicks,
    setClicks: b.setClicks,
    handClicks: b.handClicks,
    findClicks: b.findClicks,
    find: values.find,
    votes: hasVotes ? "yes" : "no",
    setNumbers: values["set-numbers"],
    setPicks: values["set-picks"],
    order: values.order,
    hand: values.hand,
    present: present ? `${values.present} (${present.size})` : "off",
    lines: values.lines,
    offField: offField.size,
    setsOffField: values["sets-off-field"],
    opponents: naming.opponentTracks ? `export ${opponentTracks.length}` : `${opponentsRule} ${opponentTracks.length}`,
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
if (existsSync(baselinePath)) {
  base = (JSON.parse(readFileSync(baselinePath, "utf8")) as { board: Board }).board;
  console.log(row("baseline", base));
}
console.log(row("now", now));
console.log(Object.entries(now.detail).map(([k, v]) => `${k} ${v}`).join(", "));
console.log(`points (right s / named s): ${budgeted.byPoint.map((p) => `${Math.round(p.rightSec)}/${Math.round(p.truthSec)}`).join(" ")}`);
console.log("goal: (a) >= 90% at <= 5 clicks a point, (c) <= 2%");
if (values["given-out"]) writeFileSync(values["given-out"], JSON.stringify(budgeted.given));
if (values.json) writeFileSync(values.json, JSON.stringify({ film: values.film, board: now, byPoint: budgeted.byPoint }));

if (values.save) {
  writeFileSync(
    baselinePath,
    JSON.stringify({ film: values.film, team: values.team, label: values.label, date: new Date().toISOString().slice(0, 10), board: now }, null, 2) + "\n",
  );
  console.log(`saved ${baselinePath}`);
} else if (base && now.wrong > base.wrong + 0.005) {
  console.error(`wrong names rose: ${base.wrong.toFixed(2)}% -> ${now.wrong.toFixed(2)}%. This change does not ship.`);
  process.exit(1);
}

function meetTeam(v: string): { groups: number; shown: number } | null {
  if (v === "off") return null;
  const [g = "players", shown = "6"] = v.split(",");
  const players = new Set(truth.map((l) => l.playerId)).size;
  const times = /^([\d.]*)players$/.exec(g);
  const groups = times ? Math.round((times[1] ? Number(times[1]) : 1) * players) : Number(g);
  return { groups, shown: Number(shown) };
}

/**
 * Every crossing of two visible boxes, named or not, from the run's frames: `--frames-dir`/run<film>-clip, or the
 * `--result` folder (BBQ).
 */
function allCrossings(): CrossingSpan[] {
  const dir = values["frames-dir"] && existsSync(join(values["frames-dir"], `run${values.film}-clip`))
    ? join(values["frames-dir"], `run${values.film}-clip`)
    : (values.result ?? bad("--exclusive cross needs --frames-dir (or --result) for the run's frames"));
  const chunkDir = join(dir, "chunks");
  const frames: TrackingFrame[] = readdirSync(chunkDir)
    .filter((f) => f.endsWith(".json.gz"))
    .sort()
    .flatMap((f) => readChunk(readFileSync(join(chunkDir, f))));
  // findCrossings keeps only pairs with a name; every track carries a stand-in name so none is dropped.
  const everyone: TrackLabel[] = naming.tracks.map((t) => ({ id: String(t.trackId), trackId: t.trackId, playerId: "-", startT: t.firstT, endT: t.lastT }));
  return findCrossings(frames, everyone, hidden).map(({ a, b, startT, endT }) => ({ a, b, startT, endT }));
}

function bad(message: string): never {
  throw new Error(message);
}

/** The players who were there, for --present: the team's players named in the film, plus N who were not. */
function presentPlayers(rule: string): Set<string> | null {
  if (rule === "off") return null;
  const m = /^named(?:\+(\d+))?$/.exec(rule) ?? bad("--present takes off, named or named+N");
  const named = new Set(truth.map((l) => l.playerId));
  const away = players.filter((p) => (p.team ?? "") === values.team && !named.has(p.id)).map((p) => p.id).sort();
  // A small seeded shuffle, so a run can be repeated.
  let x = Number(values.seed) >>> 0 || 1;
  const next = () => ((x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 2 ** 32);
  for (let i = away.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [away[i], away[j]] = [away[j]!, away[i]!];
  }
  return new Set([...named, ...away.slice(0, Number(m[1] ?? 0))]);
}

/** Hidden tracks in the other shirt group (the tracker's `team`) than most of the team's named tracks. */
function opponentsByShirt(): number[] {
  const byId = new Map(naming.tracks.map((t) => [t.trackId, t]));
  const groups = new Map<string, number>();
  for (const l of truth) {
    const g = byId.get(l.trackId)?.team;
    if (g === "A" || g === "B") groups.set(g, (groups.get(g) ?? 0) + 1);
  }
  const ours = [...groups.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!ours) return [];
  return naming.hidden.filter((id) => {
    const g = byId.get(id)?.team;
    return (g === "A" || g === "B") && g !== ours;
  });
}

/** Off-field tracks from the coach's anchors and the tracker's frames, as the app's `loadOffField` finds them. */
function offFieldFromFiles(fieldFile: string): Set<number> {
  const resultDir = values.result ?? dirname(headerPath ?? "");
  if (!resultDir) throw new Error("--field needs --result (the tracker's result folder)");
  const header = JSON.parse(readFileSync(join(resultDir, "header.json"), "utf8")) as {
    sync?: { youtube_offset_sec?: number };
    pipeline?: { camera_motion?: unknown };
  };
  const offset = header.sync?.youtube_offset_sec ?? 0;
  const { anchors } = JSON.parse(readFileSync(fieldFile, "utf8")) as { anchors: FieldAnchor[] };
  const accepted = anchors.filter((a) => !a.proposed).map((a) => ({ ...a, t: a.t - offset }));
  const chunkDir = join(resultDir, "chunks");
  const frames: TrackingFrame[] = readdirSync(chunkDir)
    .filter((f) => f.endsWith(".json.gz"))
    .sort()
    .flatMap((f) => readChunk(readFileSync(join(chunkDir, f))));
  const mappings = carryAnchors(frames, accepted, { sceneCuts: naming.sceneCuts, assumeStill: !header.pipeline?.camera_motion });
  const fields = new Map(accepted.map((a) => [a.id, anchorField(a)]));
  const inPlay = inPlayByFrame(frames, mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden: new Set(naming.hidden),
    sceneCuts: naming.sceneCuts,
  });
  const mapped = mappings.filter(Boolean).length;
  const out = values["off-share"] ? offFieldTracks(trackInPlay(frames, inPlay), Number(values["off-share"])) : offFieldTracks(trackInPlay(frames, inPlay));
  console.log(`field: ${accepted.length} anchors map ${mapped} of ${frames.length} frames; ${out.size} tracks off the field`);
  return out;
}

function findHeader(dir: string): string | undefined {
  for (const sub of ["bbq-result-v2/bbq-max-v2", "result"]) {
    const p = join(dir, sub, "header.json");
    if (existsSync(p)) return p;
  }
  return undefined;
}
