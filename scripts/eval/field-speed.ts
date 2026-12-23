// Speed check: what one request to each heavy tracking route costs the server and the database.
//   npx tsx scripts/eval/field-speed.ts [--minutes 30] [--rounds 5] [--only map,rings] [--dir .data/field-speed] [--json OUT.json]
// It imports a made-up film (`synthetic-film.ts`) into an embedded database of its own (--dir, kept between runs) and
// calls the real route handlers, signed in as an admin. Each request runs in a process of its own, as on a new
// serverless instance: "before" with nothing stored that is worked out on first use (a run imported before code that
// stores any), "cold" with what earlier requests stored, and "warm" the median of --rounds more calls in that process.
// The whole-film sweeps play the film through in one process. For each it prints wall and CPU time, the time inside
// the database, "app" (CPU less database: the embedded database runs in this process, a hosted one does not), what was
// read, and a hash of the answers. To compare two versions of the code, run both on copies of one database (ids are
// part of the answers): the same hash means no answer changed by a byte on this film.
// Not measured here: Vercel's own CPU accounting and Supabase's egress, which need the hosted site.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import type { Account } from "../../src/auth/viewer";
import { migrateAndSeed, type Db } from "../../src/db/connect";
import { createRepo, type Repo } from "../../src/db/repo";
import * as schema from "../../src/db/schema";
import { prepareRun } from "../../src/tracking/import";
import type { TrackingRunInfo } from "../../src/tracking/types";
import { syntheticFilm } from "./synthetic-film";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "30" },
    rounds: { type: "string", default: "5" },
    only: { type: "string" },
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
const ADMIN = "speed-check";

// ---- the database, with every read counted ----

const { PGlite } = await import("@electric-sql/pglite");
const { drizzle } = await import("drizzle-orm/pglite");
const client = new PGlite(DIR);
const tally = { queries: 0, ms: 0, bytes: 0 };
const sizeOf = (v: unknown): number =>
  v == null ? 0 : v instanceof Uint8Array ? v.byteLength : typeof v === "string" ? v.length : typeof v === "object" ? JSON.stringify(v).length : 8;
const query = client.query.bind(client);
let inFlight = 0;
let busySince = 0;
let sizing = true;
client.query = (async (text: string, params?: unknown[], options?: unknown) => {
  // Queries sent together overlap: the time counted is the time at least one was out, not their sum.
  if (inFlight++ === 0) busySince = performance.now();
  const result = await query(text, params as never, options as never).finally(() => {
    if (--inFlight === 0) tally.ms += performance.now() - busySince;
  });
  tally.queries++;
  if (sizing) for (const row of result.rows as unknown[]) for (const v of Array.isArray(row) ? row : Object.values(row as object)) tally.bytes += sizeOf(v);
  return result;
}) as typeof client.query;
const db = drizzle(client, { schema }) as unknown as Db;
const repo: Repo = createRepo(db);

// ---- the film ----

async function importFilm() {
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
  const account = (await repo.createAccount({ username: ADMIN, passwordHash: "not-a-hash", role: "coach" }))!;
  await repo.setAdmin(account.id, true);
  console.log(`imported ${MINUTES} min: ${made.chunkBytes.length} chunks, ${made.anchors.length} anchors, ${made.sceneCuts.length + 1} shots, ${run.trackCount} tracks`);
}

const filmRun = async () => {
  const [film] = await db.select().from(schema.films).where(eq(schema.films.title, TITLE));
  return film ? { filmId: film.id, run: (await repo.getTrackingRun(film.id))! } : null;
};

// ---- the routes, asked as the browser asks them ----

type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

/** One request: the route under `.../tracking/` and its query. */
type Ask = [route: string, query: string];

interface Scenario {
  key: string;
  name: string;
  asks: Ask[];
  /** Played once each way, with no warm rounds. */
  sweep?: boolean;
}

function scenarios(run: TrackingRunInfo): Scenario[] {
  const [, end] = run.trackedSpan;
  // In the middle of an anchored shot, and off the made-up film's round anchor times, as a film's offset puts it.
  const at = Math.min(633, Math.max(3, Math.floor(end / 20) * 10 - 17));
  const off = run.youtubeOffsetSec;
  const span = (from: number, to: number) => `from=${from + off}&to=${to + off}`;
  const steps = (step: number) => Array.from({ length: Math.floor((end - 3) / step) }, (_, k) => 3 + k * step);
  const one = (key: string, name: string, route: string, q = ""): Scenario => ({ key, name, asks: [[route, q]] });
  const onScreen = Array.from({ length: 15 }, (_, k) => run.trackCount - 40 + k).join(",");
  return [
    one("frames", "boxes with outlines, 8 s (frames)", "frames", `${span(at - 1, at + 7)}&outlines=1`),
    one("boxes", "boxes alone, 8 s (frames)", "frames", span(at - 1, at + 7)),
    one("lines", "field lines, 20 s (field/mappings)", "field/mappings", span(at, at + 20)),
    one("rings", "Game view rings, 10 s (field/mappings)", "field/mappings", `${span(at, at + 10)}&rings=1`),
    one("map", "field map, 20 s (field/map)", "field/map", span(at, at + 20)),
    one("metrics", "field numbers, 60 s (field/metrics)", "field/metrics", span(at, at + 60)),
    one("cards", "player cards, 240 s (field/metrics)", "field/metrics", `${span(at - 30, at + 210)}&cards=1`),
    one("tactics", "tactics, 60 s", "tactics", span(at, at + 60)),
    one("crossings", "crossings, 300 s", "crossings", span(at, at + 300)),
    one("gaps", "field gaps, whole film", "field/gaps"),
    one("throws", "throws", "throws"),
    one("likely", "who is this, 15 people (likely)", "likely", `tracks=${onScreen}`),
    one("moment", "name everyone here (moment)", "moment"),
    one("find", "find all of a player (find)", "find", "player=PLAYER"),
    one("meet", "meet the team (meet)", "meet", "groups=14"),
    one("queue", "name players (queue)", "queue"),
    one("progress", "naming progress (progress)", "progress"),
    one("conflicts", "name clashes (conflicts)", "conflicts"),
    one("swaps", "likely swaps (swaps)", "swaps"),
    one("odd", "names to check (odd-names)", "odd-names"),
    one("photos", "player photos (player-photos)", "player-photos"),
    one("shirts", "wrong shirts (shirts)", "shirts"),
    one("stats", "stats so far", "stats-so-far"),
    {
      key: "game",
      name: "the Game view through the whole film",
      sweep: true,
      asks: steps(10).flatMap((t, k): Ask[] => [["field/mappings", `${span(t, t + 10)}&rings=1`], ...(k % 2 ? [] : [["field/map", span(t, t + 20)] as Ask])]),
    },
    {
      key: "review",
      name: "the review screen through the whole film",
      sweep: true,
      asks: [
        ...steps(6).map((t): Ask => ["frames", `${span(t - 1, t + 7)}&outlines=1`]),
        ...steps(20).map((t): Ask => ["field/mappings", span(t, t + 20)]),
      ],
    },
  ];
}

/** The route handlers, signed in as the admin: only the request's cookies are made up. */
async function signedIn(filmId: string) {
  const { createSessionToken, accountSession, SESSION_COOKIE } = await import("../../src/auth/session");
  process.env.TRACKING_ENABLED = "true";
  process.env.AUTH_SECRET = "speed-check-speed-check-speed-check-0123";
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.username, ADMIN));
  const token = createSessionToken(accountSession(account as unknown as Account), process.env.AUTH_SECRET);
  const headers = `export const cookies = async () => ({ get: (n) => n === ${JSON.stringify(SESSION_COOKIE)} ? { name: n, value: ${JSON.stringify(token)} } : undefined }); export const headers = async () => new Headers();`;
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === "next/headers" ? { url: `data:text/javascript,${encodeURIComponent(headers)}`, format: "module", shortCircuit: true } : next(specifier, context),
  });
  (globalThis as { __filmRoomRepo?: Promise<Repo> }).__filmRoomRepo = Promise.resolve(repo);
  const player = (await repo.listPlayers())[0]!.id;
  const loaded = new Map<string, Handler>();
  const load = async (route: string) => {
    if (!loaded.has(route)) loaded.set(route, ((await import(`../../src/app/api/films/[id]/tracking/${route}/route`)) as { GET: Handler }).GET);
    return loaded.get(route)!;
  };
  return {
    load,
    async ask([route, q]: Ask): Promise<string> {
      const get = await load(route);
      const res = await get(new Request(`http://localhost/api/x?${q.replace("PLAYER", player)}`), { params: Promise.resolve({ id: filmId }) });
      const body = await res.text();
      if (res.status !== 200) throw new Error(`${route}?${q}: ${res.status} ${body}`);
      return body;
    },
  };
}

// ---- timing ----

const COLUMNS = ["wallMs", "cpuMs", "dbMs", "appMs", "queries", "readKb"] as const;
type Reading = Record<(typeof COLUMNS)[number], number>;

async function once(work: () => Promise<string>): Promise<{ reading: Reading; answer: string }> {
  Object.assign(tally, { queries: 0, ms: 0, bytes: 0 });
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const answer = await work();
  const wallMs = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  const cpuMs = (cpu.user + cpu.system) / 1000;
  return { answer, reading: { wallMs, cpuMs, dbMs: tally.ms, appMs: Math.max(0, cpuMs - tally.ms), queries: tally.queries, readKb: tally.bytes / 1024 } };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

interface Measured {
  first: Reading;
  warm: Reading | null;
  hash: string;
  answerKb: number;
}

/** A scenario's requests one after another, their answers hashed as they come so a film's worth is never held. */
async function measure(scenario: Scenario, ask: (a: Ask) => Promise<string>): Promise<Measured> {
  let answerBytes = 0;
  const work = async () => {
    answerBytes = 0;
    const hash = createHash("sha256");
    for (const a of scenario.asks) {
      const body = await ask(a);
      answerBytes += body.length;
      hash.update(body);
    }
    return hash.digest("hex").slice(0, 16);
  };
  const { answer, reading: first } = await once(work);
  const more: Reading[] = [];
  for (let k = 0; !scenario.sweep && k < ROUNDS; k++) {
    // What was read is counted on the first round only: sizing it takes time of its own.
    const next = await once(work);
    if (next.answer !== answer) throw new Error("the answer changed between two calls");
    more.push(next.reading);
  }
  const warm = more.length ? (Object.fromEntries(COLUMNS.map((c) => [c, median(more.map((r) => r[c]))])) as Reading) : null;
  return { first, warm, hash: answer, answerKb: answerBytes / 1024 };
}

/** What is stored on first use, dropped, as for a run imported before it was. Tables this code does not have are skipped. */
async function forget() {
  await query("update tracking_chunks set motion = null, boxes = null");
  await query("update tracking_runs set off_field_key = null, off_field = null");
}

const STATES = ["before", "cold"] as const;

if (values.scenario !== undefined) {
  // One scenario in a process of its own; the parent reads the last line.
  const { filmId, run } = (await filmRun())!;
  const scenario = scenarios(run).find((s) => s.key === values.scenario)!;
  if (values.state === "before") await forget();
  const { ask, load } = await signedIn(filmId);
  for (const [route] of scenario.asks) await load(route);
  sizing = !scenario.sweep;
  const measured = await measure(scenario, ask);
  await client.close();
  console.log(JSON.stringify(measured));
} else {
  await migrateAndSeed({ db, kind: "pglite", close: () => client.close() });
  if (!(await filmRun())) await importFilm();
  const { run } = (await filmRun())!;
  const only = values.only?.split(",");
  const list = scenarios(run).filter((s) => !only || only.includes(s.key));
  await client.close();

  const script = fileURLToPath(import.meta.url);
  const child = (key: string, state: (typeof STATES)[number]): Measured => {
    const args = [...process.execArgv, script, "--minutes", String(MINUTES), "--rounds", String(ROUNDS), "--dir", values.dir, "--scenario", key, "--state", state];
    const out = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 1 << 26 });
    if (out.status !== 0) throw new Error(`${key}: ${out.stderr}`);
    return JSON.parse(out.stdout.trim().split("\n").at(-1)!) as Measured;
  };
  const cells = (r: Reading) => COLUMNS.map((c) => r[c].toFixed(c === "queries" ? 0 : 1).padStart(10)).join("");
  console.log(`\n${MINUTES} min film, ${ROUNDS} rounds; times in ms, sizes in KB\n${"".padEnd(52)}${COLUMNS.map((c) => c.padStart(10)).join("")}`);
  const results: Record<string, { before: Reading; cold: Reading; warm: Reading | null; answerKb: number; hash: string }> = {};
  for (const { key, name, asks } of list) {
    const [before, cold] = STATES.map((state) => child(key, state)) as [Measured, Measured];
    if (before.hash !== cold.hash) throw new Error(`${name}: a new instance gave another answer`);
    results[key] = { before: before.first, cold: cold.first, warm: cold.warm, answerKb: cold.answerKb, hash: cold.hash };
    console.log(`${name.padEnd(45)}before ${cells(before.first)}`);
    console.log(`${"".padEnd(45)}cold   ${cells(cold.first)}`);
    if (cold.warm) console.log(`${"".padEnd(45)}warm   ${cells(cold.warm)}`);
    console.log(`${"".padEnd(45)}${asks.length} request${asks.length > 1 ? "s" : ""}, answer ${cold.answerKb.toFixed(0)} KB ${cold.hash}`);
  }
  if (values.json) writeFileSync(values.json, JSON.stringify({ minutes: MINUTES, rounds: ROUNDS, results }, null, 1));
}
