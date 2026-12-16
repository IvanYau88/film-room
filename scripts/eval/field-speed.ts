// Speed check for the field routes: what one request costs the server and the database.
//   npx tsx scripts/eval/field-speed.ts [--minutes 30] [--rounds 5] [--at 630] [--dir .data/field-speed] [--json OUT.json]
// It imports a made-up film (`synthetic-film.ts`) into an embedded database of its own (--dir, kept between runs),
// then does the work each route does for one window, as the route's handler does it after its access check. Each
// piece of work runs in a process of its own, as a request on a new serverless instance: "before" on a run with
// nothing stored for the field routes yet (as imported before code that stores any), "changed" right after the
// anchors changed (what was stored from them stale), "cold" with what earlier requests stored, and "warm" the median
// of --rounds more calls in that process. The two whole-film sweeps run once each way, with no warm rounds. For each it prints
// wall time, CPU time, time inside the database, rows and bytes read from tracking_chunks, bytes read in all, and a
// hash of the answer: the same hash before and after a change means the route's answer did not change by a byte on
// this film (run both on copies of one database: ids are part of the answers).
// Not measured here: Vercel's CPU accounting and Supabase's egress, which need the hosted site. The embedded
// database runs in the same process, so its own CPU is in "cpu" where a hosted one's would not be ("db" is the
// wall time spent in it). Bytes are as the driver hands them over: Postgres sends bytea as hex text, twice that.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { migrateAndSeed, type Db, type DbHandle } from "../../src/db/connect";
import { createRepo, type Repo } from "../../src/db/repo";
import * as schema from "../../src/db/schema";
import { detectCuts, possessionFromFlights } from "../../src/tracking/cuts";
import type { Mat3 } from "../../src/tracking/field";
import { IN_PLAY_CONTEXT_SEC, loadFieldWindow, loadInPlay, loadOffField, windowField, windowInPlay } from "../../src/tracking/field-load";
import { buildFieldMap, fullyMapped, throwsOnField } from "../../src/tracking/field-map";
import { fieldMetrics } from "../../src/tracking/field-metrics";
import { shirtGroups } from "../../src/tracking/game-setup";
import { cardRuns } from "../../src/tracking/game-view";
import { visibleLabels } from "../../src/tracking/hidden";
import { prepareRun } from "../../src/tracking/import";
import { onlyInPlay } from "../../src/tracking/in-play";
import { matchups, namer } from "../../src/tracking/matchups";
import { buildOverlayFrames, packOverlayFrames } from "../../src/tracking/overlay";
import { sides, trackTeams } from "../../src/tracking/teams";
import type { TrackingRunInfo } from "../../src/tracking/types";
import { syntheticFilm } from "./synthetic-film";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "30" },
    rounds: { type: "string", default: "5" },
    at: { type: "string" },
    dir: { type: "string", default: ".data/field-speed" },
    json: { type: "string" },
    scenario: { type: "string" },
    state: { type: "string" },
  },
});
const MINUTES = Number(values.minutes);
const ROUNDS = Number(values.rounds);
const DIR = `${values.dir}-${MINUTES}`;
const TITLE = "Speed check film";

// ---- the database, with every read counted ----

const { PGlite } = await import("@electric-sql/pglite");
const { drizzle } = await import("drizzle-orm/pglite");
const client = new PGlite(DIR);
const tally = { queries: 0, ms: 0, rows: 0, bytes: 0, chunkRows: 0, chunkBytes: 0 };
const sizeOf = (v: unknown): number =>
  v == null ? 0 : v instanceof Uint8Array ? v.byteLength : typeof v === "string" ? v.length : typeof v === "object" ? JSON.stringify(v).length : 8;
const query = client.query.bind(client);
let inFlight = 0;
let busySince = 0;
client.query = (async (text: string, params?: unknown[], options?: unknown) => {
  // Queries sent together overlap: the time counted is the time at least one was out, not their sum.
  if (inFlight++ === 0) busySince = performance.now();
  const result = await query(text, params as never, options as never).finally(() => {
    if (--inFlight === 0) tally.ms += performance.now() - busySince;
  });
  tally.queries++;
  let bytes = 0;
  for (const row of result.rows as unknown[]) for (const v of Array.isArray(row) ? row : Object.values(row as object)) bytes += sizeOf(v);
  tally.rows += result.rows.length;
  tally.bytes += bytes;
  // A query that only joins tracking_chunks for their windows reads none of their frames.
  if (/from "tracking_chunks"/.test(text) && /"data"/.test(text)) {
    tally.chunkRows += result.rows.length;
    tally.chunkBytes += bytes;
  }
  return result;
}) as typeof client.query;
const db = drizzle(client, { schema }) as unknown as Db;
const handle: DbHandle = { db, kind: "pglite", close: () => client.close() };

// ---- the film ----

async function importFilm(repo: Repo) {
  const made = syntheticFilm(MINUTES);
  const created = await repo.createFilm({ title: TITLE, youtubeId: "CfXeNYzfYZM", filmedOn: "2026-11-28" });
  const run = await repo.saveTrackingRun(created.id, await prepareRun(made.source));
  for (const anchor of made.anchors) await repo.addFieldAnchor(run.id, anchor);
  const players = await repo.listPlayers();
  // Our seven are named for the first half of the film, as a coach part way through naming has them.
  for (const o of made.ours) {
    if (o.firstT < made.durationSec / 2) await repo.setTrackLabel(run.id, o.trackId, { startT: o.firstT, endT: o.lastT }, players[o.person % players.length]!.id);
  }
  await repo.setTracksHidden(run.id, made.bench.slice(0, Math.ceil(made.bench.length / 2)), true);
  const sizes = [...made.chunkBytes].sort((a, b) => a - b);
  console.log(
    `imported ${MINUTES} min: ${made.chunkBytes.length} chunks, median ${Math.round(sizes[sizes.length >> 1]! / 1024)} KB packed, ` +
      `${made.anchors.length} anchors, ${made.sceneCuts.length + 1} shots, ${run.trackCount} tracks`,
  );
}

// ---- what each route does for one window (after its access check), as its handler does it ----

const round7 = (h: Mat3) => h.map((v) => Number(v.toPrecision(7))) as unknown as Mat3;

/** `.../field/mappings`: the field lines while the video plays, and with rings the Game view's boxes. */
async function mappings(repo: Repo, run: TrackingRunInfo, start: number, end: number, rings: boolean) {
  const offset = run.youtubeOffsetSec;
  const pad = rings ? IN_PLAY_CONTEXT_SEC : 0;
  const [window, header, tracks, labels] = await Promise.all([
    loadFieldWindow(repo, run, Math.max(0, start - pad), end + pad),
    repo.getTrackingHeader(run.id),
    rings ? repo.getTrackEnds(run.id) : [],
    rings ? repo.listTrackLabels(run.id) : [],
  ]);
  const first = window.frames.findIndex((f) => f.t >= start);
  const past = window.frames.findIndex((f) => f.t > end);
  const lo = first < 0 ? window.frames.length : first;
  const hi = past < 0 ? window.frames.length : past;
  const frames = window.frames.slice(lo, hi);
  const maps = window.mappings.slice(lo, hi);
  const index = new Map(window.anchors.map((a, k) => [a.id, k]));
  const body = {
    t: frames.map((f) => Math.round((f.t + offset) * 1000) / 1000),
    h: maps.map((m) => (m ? round7(m.homography) : null)),
    a: maps.map((m) => (m ? (index.get(m.anchorId) ?? -1) : -1)),
    anchors: window.anchors.map(({ id: anchorId, field, size }) => ({ id: anchorId, field, size })),
    colors: Object.fromEntries(shirtGroups(header).map((g) => [g.label, g.color])),
  };
  if (!rings) return body;
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const inPlay = windowInPlay(window, run, { named: new Set(labels.map((l) => l.trackId)), teams: sides(teams, run.opponentTracks) });
  const visible = onlyInPlay(frames, inPlay.slice(lo, hi));
  const shirts = tracks.map((t) => ({ ...t, team: teams.get(t.trackId) ?? null }));
  const overlay = buildOverlayFrames(visible, offset, labels, new Map(), shirts, run.hiddenTracks, run.opponentTracks);
  return { ...body, runId: run.id, overlay: packOverlayFrames(overlay) };
}

/** `.../tracking/frames`: the boxes over the video, without its name suggestions (they read no frames). */
async function overlayFrames(repo: Repo, run: TrackingRunInfo, from: number, to: number) {
  const [frames, labels, tracks] = await Promise.all([repo.trackingFrames(run.id, from, to), repo.listTrackLabels(run.id), repo.getTrackEnds(run.id)]);
  const hidden = run.hiddenTracks;
  const named = visibleLabels(labels, [...hidden, ...run.opponentTracks]);
  const inPlay = await loadInPlay(repo, run, from, to, new Set(named.map((l) => l.trackId)));
  return packOverlayFrames(
    buildOverlayFrames(frames, run.youtubeOffsetSec, visibleLabels(labels, hidden), new Map(), tracks, hidden, run.opponentTracks, inPlay ?? undefined),
    false,
  );
}

/** `.../field/map`. */
async function fieldMap(repo: Repo, run: TrackingRunInfo, from: number, to: number) {
  const [window, tracks, labels, disc, header] = await Promise.all([
    loadFieldWindow(repo, run, from, to),
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
    repo.getTrackingHeader(run.id),
  ]);
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const map = buildFieldMap({
    frames: window.frames,
    mappings: window.mappings,
    field: windowField(window),
    teams,
    nameAt: namer(labels),
    inPlay: windowInPlay(window, run, { named: new Set(labels.map((l) => l.trackId)), teams: sides(teams, run.opponentTracks) }),
    hidden: new Set(run.hiddenTracks),
    flights: disc.flights,
    picks: disc.picks,
    offsetSec: run.youtubeOffsetSec,
  });
  const colors = Object.fromEntries(shirtGroups(header).map((g) => [g.label, g.color]));
  return { ...map, opponentsMarked: run.opponentTracks.length > 0, colors };
}

/** `.../field/metrics`: the field numbers, or with `cards` what the Game view's player cards read. */
async function metrics(repo: Repo, run: TrackingRunInfo, fromT: number, toT: number, cards: boolean) {
  const offset = run.youtubeOffsetSec;
  const [window, tracks, labels, disc] = await Promise.all([
    loadFieldWindow(repo, run, fromT, toT),
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
  ]);
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const playing = onlyInPlay(window.frames, windowInPlay(window, run, { named: new Set(labels.map((l) => l.trackId)), teams: sides(teams, run.opponentTracks) }));
  const field = windowField(window);
  const hidden = new Set(run.hiddenTracks);
  const input = { frames: playing, mappings: window.mappings, field, teams, hidden, frameSize: { width: run.width, height: run.height } };
  const nameAt = namer(labels);
  const fieldThrows = throwsOnField(
    cards
      ? disc.flights.filter(
          (f) =>
            f.first_t >= fromT && f.last_t <= toT && !run.sceneCuts.some((t) => t > f.first_t && t <= f.last_t) && fullyMapped(f, playing, window.mappings, field),
        )
      : disc.flights,
    playing,
    window.mappings,
    field,
  );
  if (cards) return { runId: run.id, field: field.id, fieldThrows, runs: cardRuns(input, nameAt, offset) };
  const numbers = fieldMetrics(input);
  const cuts = detectCuts({ frames: playing, mappings: window.mappings, field, teams, hidden, possession: possessionFromFlights(disc.flights, disc.picks) });
  return { matchups: matchups(numbers.samples, nameAt), cuts: cuts.map((c) => ({ ...c, playerId: nameAt(c.trackId, c.peakT) })), runId: run.id, fieldThrows, field: field.id, ...numbers };
}

interface Scenario {
  name: string;
  work: (repo: Repo, run: TrackingRunInfo) => Promise<unknown>;
  /** Run once each way, with no warm rounds: a sweep through the whole film. */
  sweep?: boolean;
}

/** Requests of the last sweep that read tracking chunks outside their own window (carried again, or worked out). */
let readBeyond = 0;

/** A sweep's requests one after another, each answer hashed as it comes so the film's worth is never held at once. */
async function sweep(requests: [from: number, to: number, ask: () => Promise<unknown>][]): Promise<unknown> {
  readBeyond = 0;
  const hash = createHash("sha256");
  for (const [from, to, ask] of requests) {
    const before = tally.chunkRows;
    hash.update(JSON.stringify(await ask()));
    // The synthetic film's chunks are 10 s each from 0: these are the ones overlapping the request's own window.
    const own = Math.floor(to / 10) - Math.floor(Math.max(0, from) / 10) + 1;
    if (tally.chunkRows - before > own) readBeyond++;
  }
  return { requests: requests.length, answers: hash.digest("hex") };
}

/**
 * Each piece of work for a window starting at `at` (file time, in the middle of an anchored shot), then the whole
 * film played through. The sweeps start 3.2 s in, as a film's YouTube offset puts its windows anywhere in file time,
 * where the one-minute ones start on the synthetic film's round anchor times, the worst case for field chunks.
 */
function scenarios(at: number, end: number): Scenario[] {
  const shift = 3.2;
  const steps = (step: number) => Array.from({ length: Math.ceil((end - shift) / step) }, (_, k) => shift + k * step);
  return [
    { name: "loadFieldWindow, 20 s", work: (repo, run) => loadFieldWindow(repo, run, at, at + 20) },
    { name: "loadInPlay, 8 s (the frames route's sideline check)", work: async (repo, run) => [...((await loadInPlay(repo, run, at - 1, at + 7, new Set())) ?? [])] },
    { name: "field lines, 20 s (field/mappings)", work: (repo, run) => mappings(repo, run, at, at + 20, false) },
    { name: "Game view rings, 10 s (field/mappings?rings=1)", work: (repo, run) => mappings(repo, run, at, at + 10, true) },
    { name: "boxes over the video, 8 s (frames)", work: (repo, run) => overlayFrames(repo, run, at - 1, at + 7) },
    { name: "field map, 20 s (field/map)", work: (repo, run) => fieldMap(repo, run, at, at + 20) },
    { name: "field numbers, 60 s (field/metrics)", work: (repo, run) => metrics(repo, run, at, at + 60, false) },
    { name: "player cards, 240 s (field/metrics?cards=1)", work: (repo, run) => metrics(repo, run, at - 30, at + 210, true) },
    {
      name: "a minute of the Game view (6 rings, 3 maps)",
      work: async (repo, run) => {
        const out: unknown[] = [];
        for (let t = at; t < at + 60; t += 10) {
          out.push(await mappings(repo, run, t, t + 10, true));
          if ((t - at) % 20 === 0) out.push(await fieldMap(repo, run, t, t + 20));
        }
        return out;
      },
    },
    {
      name: "a minute of the review screen (10 frames, 3 field lines)",
      work: async (repo, run) => {
        const out: unknown[] = [];
        for (let t = at; t < at + 60; t += 6) out.push(await overlayFrames(repo, run, t - 1, t + 7));
        for (let t = at; t < at + 60; t += 20) out.push(await mappings(repo, run, t, t + 20, false));
        return out;
      },
    },
    { name: "who is off the field, whole film (loadOffField)", work: async (repo, run) => [...(await loadOffField(repo, run))].sort((a, b) => a - b) },
    {
      name: "the Game view through the whole film",
      sweep: true,
      work: (repo, run) =>
        sweep(
          steps(10).flatMap((t, k): [number, number, () => Promise<unknown>][] => [
            [t, t + 10, () => mappings(repo, run, t, t + 10, true)],
            ...(k % 2 ? [] : [[t, t + 20, () => fieldMap(repo, run, t, t + 20)] as [number, number, () => Promise<unknown>]]),
          ]),
        ),
    },
    {
      name: "the review screen through the whole film",
      sweep: true,
      work: (repo, run) =>
        sweep([
          ...steps(6).map((t): [number, number, () => Promise<unknown>] => [t - 1, t + 7, () => overlayFrames(repo, run, t - 1, t + 7)]),
          ...steps(20).map((t): [number, number, () => Promise<unknown>] => [t, t + 20, () => mappings(repo, run, t, t + 20, false)]),
        ]),
    },
  ];
}

// ---- timing ----

interface Reading {
  wallMs: number;
  cpuMs: number;
  dbMs: number;
  queries: number;
  chunkRows: number;
  chunkKb: number;
  readKb: number;
}

async function once(work: () => Promise<unknown>): Promise<Reading & { answer: unknown }> {
  Object.assign(tally, { queries: 0, ms: 0, rows: 0, bytes: 0, chunkRows: 0, chunkBytes: 0 });
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const answer = await work();
  const wallMs = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  return {
    answer,
    wallMs,
    cpuMs: (cpu.user + cpu.system) / 1000,
    dbMs: tally.ms,
    queries: tally.queries,
    chunkRows: tally.chunkRows,
    chunkKb: tally.chunkBytes / 1024,
    readKb: tally.bytes / 1024,
  };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const hashOf = (answer: unknown) => createHash("sha256").update(JSON.stringify(answer)).digest("hex").slice(0, 16);

interface Measured {
  first: Reading & { readBeyond: number };
  warm: Reading | null;
  hash: string;
  answerKb: number;
}

/** One piece of work in this process: once as a new instance, then `rounds` more times. */
async function measure(work: () => Promise<unknown>, rounds: number): Promise<Measured> {
  const { answer, ...first } = await once(work);
  const beyond = readBeyond;
  const json = JSON.stringify(answer);
  const more: Reading[] = [];
  for (let k = 0; k < rounds; k++) {
    const { answer: next, ...reading } = await once(work);
    if (JSON.stringify(next) !== json) throw new Error("the answer changed between two calls");
    more.push(reading);
  }
  const pick = (key: keyof Reading) => median(more.map((r) => r[key]));
  const keys: (keyof Reading)[] = ["wallMs", "cpuMs", "dbMs", "queries", "chunkRows", "chunkKb", "readKb"];
  return {
    first: { ...first, readBeyond: beyond },
    warm: more.length ? (Object.fromEntries(keys.map((k) => [k, pick(k)])) as unknown as Reading) : null,
    hash: hashOf(answer),
    answerKb: json.length / 1024,
  };
}

/**
 * What the run has stored for the field routes, if this code stores any, as it would be: "before", nothing (a run
 * imported before field chunks were kept); "changed", the run's timeline but no field chunks and no off-field answer
 * (the anchors just changed).
 */
async function setState(state: string) {
  const present = async (table: string) => (await query<{ present: boolean }>("select to_regclass($1) is not null as present", [table])).rows[0]?.present;
  if (await present("tracking_field_chunks")) await query("delete from tracking_field_chunks");
  if (!(await present("tracking_field_runs"))) return;
  if (state === "before") await query("delete from tracking_field_runs");
  else await query("update tracking_field_runs set off_field_key = null, off_field = null");
}

const filmRun = async (repo: Repo) => {
  const [film] = await db.select().from(schema.films).where(eq(schema.films.title, TITLE));
  return film ? repo.getTrackingRun(film.id) : null;
};
const windowAt = (run: TrackingRunInfo) => (values.at ? Number(values.at) : Math.min(630, Math.max(0, Math.floor(run.trackedSpan[1] / 2 / 10) * 10 - 20)));

const STATES = ["before", "changed", "cold"] as const;

if (values.scenario !== undefined) {
  // One piece of work in a process of its own; the parent reads the last line.
  const repo = createRepo(db);
  const run = (await filmRun(repo))!;
  const scenario = scenarios(windowAt(run), run.trackedSpan[1])[Number(values.scenario)]!;
  if (values.state !== "cold") await setState(values.state!);
  const measured = await measure(() => scenario.work(repo, run), scenario.sweep ? 0 : ROUNDS);
  await handle.close();
  console.log(JSON.stringify(measured));
} else {
  await migrateAndSeed(handle);
  const repo = createRepo(db);
  if (!(await filmRun(repo))) await importFilm(repo);
  const run = (await filmRun(repo))!;
  const at = windowAt(run);
  const list = scenarios(at, run.trackedSpan[1]);
  await handle.close();

  const script = fileURLToPath(import.meta.url);
  const child = (k: number, state: (typeof STATES)[number]): Measured => {
    const args = [...process.execArgv, script, "--minutes", String(MINUTES), "--rounds", String(ROUNDS), "--dir", values.dir!, "--at", String(at), "--scenario", String(k), "--state", state];
    const out = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 1 << 26 });
    if (out.status !== 0) throw new Error(`${list[k]!.name}: ${out.stderr}`);
    return JSON.parse(out.stdout.trim().split("\n").at(-1)!);
  };
  type Row = Reading & { readBeyond?: number };
  const results: Record<string, { rows: Record<string, Row>; answerKb: number; hash: string }> = {};
  for (const [k, { name }] of list.entries()) {
    const runs = STATES.map((state) => child(k, state));
    if (new Set(runs.map((r) => r.hash)).size > 1) throw new Error(`${name}: a new instance gave another answer`);
    const rows: Record<string, Row> = Object.fromEntries(STATES.map((state, j) => [state, runs[j]!.first]));
    if (runs[2]!.warm) rows.warm = runs[2]!.warm;
    results[name] = { rows, answerKb: runs[2]!.answerKb, hash: runs[2]!.hash };
  }

  const f0 = (v: number) => v.toFixed(0).padStart(8);
  console.log(`\n${MINUTES} min film, window at ${at} s, ${ROUNDS} rounds; times in ms, sizes in KB`);
  console.log(
    `${"".padEnd(58)} ${"".padEnd(7)} ${["wall", "cpu", "db", "queries", "chunks", "chunkKB", "readKB"].map((h) => h.padStart(8)).join("")}`,
  );
  for (const [name, r] of Object.entries(results)) {
    for (const [j, [label, x]] of Object.entries(r.rows).entries()) {
      const tail = label === "cold" && x.readBeyond !== undefined && list.find((s) => s.name === name)?.sweep ? `  ${x.readBeyond} read beyond their window` : "";
      console.log(
        `${(j === 0 ? name : "").padEnd(58)} ${label.padEnd(7)} ${[x.wallMs, x.cpuMs, x.dbMs, x.queries, x.chunkRows, x.chunkKb, x.readKb].map(f0).join("")}` +
          (j === Object.keys(r.rows).length - 1 ? `  answer ${r.answerKb.toFixed(0)} KB ${r.hash}` : "") +
          tail,
      );
    }
  }
  if (values.json) writeFileSync(values.json, JSON.stringify({ minutes: MINUTES, at, rounds: ROUNDS, results }, null, 1));
}
