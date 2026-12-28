import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { eq, sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ANCHOR_SLACK_SEC,
  anchorField,
  apply,
  BLEND_REACH_M,
  carryAnchors,
  DEFAULT_MAX_CARRY_SEC,
  FIELDS,
  invert,
  landmarkAt,
  MAX_ANCHOR_ERROR_M,
  MAX_BLEND_GAP_M,
  MIN_BLEND_POINTS,
  type FieldAnchor,
  type FrameMapping,
  type LandmarkId,
  type Mat3,
} from "@/tracking/field";
import { IN_PLAY_CONTEXT_SEC, loadFieldWindow, loadInPlay, loadOffField, OFF_FIELD_VERSION, windowInPlay } from "@/tracking/field-load";
import { prepareRun, type PreparedRun } from "@/tracking/import";
import {
  DEEP_M,
  DEEP_SEC,
  DEEP_WINDOW_SEC,
  IN_PLAY_MARGIN_M,
  inPlayByFrame,
  MAX_EXCURSION_M,
  MAX_ON_FIELD,
  OFF_FIELD_MIN_FRAMES,
  OFF_FIELD_SHARE,
  offFieldTracks,
  STEP_OUT_SEC,
  trackInPlay,
  type InPlayOptions,
} from "@/tracking/in-play";
import { packFrames } from "@/tracking/packed-frames";
import type { TrackingFrame } from "@/tracking/schema";
import type { TrackingRunInfo } from "@/tracking/types";
import { connectPglite, migrateAndSeed, type DbHandle } from "./connect";
import { createRepo, type Repo } from "./repo";
import { trackingChunks, trackingRuns } from "./schema";

// Packed frames in the database (`src/tracking/packed-frames.ts`): every field loader must answer exactly as it did
// when each request read the worker's JSON through the padded window, on generated films longer than any request reads,
// with their chunks packed at import, packed by older code or not at all, and after each change the coach makes.

// ---- the loaders as they were, from the worker's frames ----

interface Film {
  frames: TrackingFrame[];
  cuts: number[];
  cameraMotion: boolean;
  trackIds: number[];
}

/** What a packed frame keeps. */
const kept = ({ t, cam, dets }: TrackingFrame): TrackingFrame => ({ t, ...(cam === undefined ? {} : { cam }), dets: dets.map(({ track_id, box }) => ({ track_id, box })) });

function oldWindow(film: Film, all: readonly FieldAnchor[], fromT: number, toT: number) {
  const anchors = all.filter((a) => !a.proposed);
  const padded = film.frames.filter((f) => f.t >= Math.max(0, fromT - DEFAULT_MAX_CARRY_SEC) && f.t <= toT + DEFAULT_MAX_CARRY_SEC);
  const carried = carryAnchors(padded, anchors, { sceneCuts: film.cuts, assumeStill: !film.cameraMotion });
  const frames: TrackingFrame[] = [];
  const mappings: (FrameMapping | null)[] = [];
  for (const [k, f] of padded.entries()) {
    if (f.t < fromT || f.t > toT) continue;
    frames.push(f);
    mappings.push(carried[k] ?? null);
  }
  return { frames, mappings, anchors };
}

function oldInPlay(window: ReturnType<typeof oldWindow>, film: Film, hidden: readonly number[], options: Pick<InPlayOptions, "named" | "teams"> = {}) {
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  return inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, { hidden: new Set(hidden), sceneCuts: film.cuts, ...options });
}

// ---- generated films ----

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Evenly spread numbers. `fc.double` picks among all doubles, most of which are next to 0: every window began at 0 s. */
const between = (min: number, max: number) => fc.integer({ min: 0, max: 1e6 }).map((v) => min + ((max - min) * v) / 1e6);

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

interface FilmSpec {
  seed: number;
  fps: 5 | 7.5 | 15;
  durationSec: number;
  cuts: number[];
  cameraMotion: boolean;
  people: number;
  /** Chance per frame that the frames stop for 0.5 to 4 s, as a run without camera motion lists only frames with boxes. */
  drop: number;
}

const filmSpec: fc.Arbitrary<FilmSpec> = fc.record({
  seed: fc.integer({ min: 1, max: 2 ** 31 - 1 }),
  fps: fc.constantFrom(5 as const, 7.5 as const, 7.5 as const, 15 as const),
  durationSec: fc.integer({ min: 60, max: 900 }),
  cuts: fc.uniqueArray(fc.integer({ min: 5, max: 800 }), { maxLength: 4 }).map((c) => c.sort((a, b) => a - b).map((t) => t + 0.033)),
  cameraMotion: fc.boolean(),
  people: fc.integer({ min: 3, max: 18 }),
  drop: fc.constantFrom(0, 0, 0, 0.01),
});

/**
 * A drone over a field seen from above: the picture's 0..1 square is about the field, so feet near the picture's
 * edges are on or past the lines. People wander, some stay on the sideline, tracks break now and then.
 */
function makeFilm(spec: FilmSpec): Film {
  const rand = rng(spec.seed);
  const cuts = spec.cuts.filter((c) => c < spec.durationSec);
  const people = Array.from({ length: spec.people }, (_, n) => ({
    x: rand() * 1.1 - 0.05,
    y: n % 4 === 3 ? (rand() < 0.5 ? -0.03 : 1.03) : rand(),
    id: n + 1,
  }));
  let nextId = spec.people + 1;
  const frames: TrackingFrame[] = [];
  const count = Math.floor(spec.durationSec * spec.fps);
  let shot = -1;
  let quietUntil = -1;
  for (let i = 0; i < count; i++) {
    const t = r3(i / spec.fps);
    const here = cuts.filter((c) => c <= t).length;
    const cut = here !== shot;
    shot = here;
    for (const p of people) {
      if (cut || rand() < 0.002) p.id = nextId++;
      p.x = Math.min(1.12, Math.max(-0.12, p.x + (rand() - 0.5) * 0.02));
      p.y = Math.min(1.12, Math.max(-0.12, p.y + (rand() - 0.5) * 0.02));
    }
    if (t < quietUntil) continue;
    if (rand() < spec.drop) {
      quietUntil = t + 0.5 + rand() * 3.5;
      continue;
    }
    const dets = people.flatMap((p) => (rand() < 0.05 ? [] : [{ track_id: p.id, box: [r4(p.x - 0.01), r4(p.y - 0.04), 0.02, 0.04] as [number, number, number, number], conf: 0.9 }]));
    const cam = spec.cameraMotion && !cut && rand() > 0.0002 ? ([1 + (rand() - 0.5) * 2e-3, (rand() - 0.5) * 1e-3, (rand() - 0.5) * 2e-3, (rand() - 0.5) * 1e-3, 1 + (rand() - 0.5) * 2e-3, (rand() - 0.5) * 2e-3, (rand() - 0.5) * 1e-4, (rand() - 0.5) * 1e-4] as [number, number, number, number, number, number, number, number]) : null;
    frames.push({ i, t, dets, ...(spec.cameraMotion ? { cam } : {}) });
  }
  // As read back from the stored JSON, which has no -0.
  return { frames: JSON.parse(JSON.stringify(frames)) as TrackingFrame[], cuts, cameraMotion: spec.cameraMotion, trackIds: Array.from({ length: nextId - 1 }, (_, k) => k + 1) };
}

const CORNERS: LandmarkId[] = ["A-back-1", "A-back-2", "B-back-1", "B-back-2", "A-goal-1"];

/** Where an anchor is put relative to the film: anywhere, by a cut, or at an edge some request reads to. */
type Place = { kind: "anywhere"; at: number } | { kind: "cut"; cut: number; by: number } | { kind: "edge"; window: number; side: number; by: number };

interface AnchorSpec {
  place: Place;
  /** Small changes to a top-down mapping: two anchors in a shot then disagree a little and are blended. */
  wobble: number[];
  field: "wfdf" | "usau";
  clicked: boolean;
  proposed: boolean;
}

const anchorSpec: fc.Arbitrary<AnchorSpec> = fc.record({
  place: fc.oneof(
    fc.record({ kind: fc.constant("anywhere" as const), at: between(0, 1) }),
    fc.record({ kind: fc.constant("cut" as const), cut: fc.nat(3), by: between(-0.4, 0.4) }),
    // An anchor this close to where a request stops reading moves the mapping of the window's first or last frame.
    { arbitrary: fc.record({ kind: fc.constant("edge" as const), window: fc.nat(5), side: fc.nat(5), by: between(-0.3, 0.3) }), weight: 3 },
  ),
  wobble: fc.array(between(-1, 1), { minLength: 8, maxLength: 8 }),
  field: fc.constantFrom("wfdf" as const, "wfdf" as const, "usau" as const),
  clicked: fc.boolean(),
  proposed: fc.constantFrom(false, false, false, true),
});

type Window = [number, number];

const windowSpec: fc.Arbitrary<{ at: number; length: number }> = fc.record({
  at: between(0, 1),
  length: fc.oneof(between(0.5, 12), between(12, 60)),
});

const toWindow = (film: Film, w: { at: number; length: number }): Window => {
  const end = film.frames.at(-1)?.t ?? 0;
  const from = r3(w.at * (end + 20));
  return [from, r3(from + w.length)];
};

/** The edges of what each loader reads around a window: where an anchor can make a difference. */
const edgesOf = ([from, to]: Window): number[] => [
  from - DEFAULT_MAX_CARRY_SEC,
  to + DEFAULT_MAX_CARRY_SEC,
  from - IN_PLAY_CONTEXT_SEC - DEFAULT_MAX_CARRY_SEC,
  to + IN_PLAY_CONTEXT_SEC + DEFAULT_MAX_CARRY_SEC,
  from,
  to,
];

let anchorIds = 0;

function makeAnchor(film: Film, windows: readonly Window[], spec: AnchorSpec): FieldAnchor {
  const end = film.frames.at(-1)?.t ?? 0;
  const p = spec.place;
  const t =
    p.kind === "anywhere"
      ? p.at * end
      : p.kind === "cut"
        ? (film.cuts[p.cut % Math.max(1, film.cuts.length)] ?? end / 2) + p.by
        : edgesOf(windows[p.window % windows.length]!)[p.side]! + p.by;
  const field = FIELDS[spec.field];
  const w = spec.wobble;
  const H: Mat3 = [field.length * (1 + 0.02 * w[0]!), 0.5 * w[1]!, 0.5 * w[2]!, 0.4 * w[3]!, field.width * (1 + 0.02 * w[4]!), 0.3 * w[5]!, 0.001 * w[6]!, 0.001 * w[7]!, 1];
  const toImage = invert(H)!;
  const id = `anchor-${++anchorIds}`;
  const base = { id, t: r3(Math.max(0, t)), field: spec.field, ...(spec.proposed ? { proposed: true } : {}) };
  // Clicked marks are solved for their mapping (`checkAnchor`); the others carry one, as a traced or matched anchor does.
  if (spec.clicked) return { ...base, points: CORNERS.map((landmark) => ({ landmark, image: apply(toImage, landmarkAt(field, landmark))! })) };
  return { ...base, points: [], homography: H };
}

const byTime = (anchors: FieldAnchor[]) => [...anchors].sort((a, b) => a.t - b.t);

/** Who the coach named and each track's shirt, picked from the film's tracks. */
const people = fc.record({ named: fc.array(fc.boolean(), { maxLength: 60 }), teams: fc.array(fc.constantFrom("A", "B", null), { maxLength: 60 }), hidden: fc.array(fc.boolean(), { maxLength: 60 }) });

function pick(film: Film, choice: { named: boolean[]; teams: (string | null)[]; hidden: boolean[] }) {
  const named = new Set(film.trackIds.filter((_, k) => choice.named[k % Math.max(1, choice.named.length)] ?? false));
  const teams = new Map(film.trackIds.map((id, k) => [id, choice.teams.length ? choice.teams[k % choice.teams.length]! : null]));
  const hidden = film.trackIds.filter((_, k) => choice.hidden[(k * 7) % Math.max(1, choice.hidden.length)] ?? false).slice(0, 6);
  return { named, teams, hidden };
}

// ---- a stored run ----

let handle: DbHandle;
let repo: Repo;
let base: PreparedRun;

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  const DIR = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
  const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  const chunk = readFileSync(new URL("0000.json.gz", DIR));
  base = await prepareRun({ header: async () => header, chunk: async () => chunk });
}, 60_000);

afterAll(async () => {
  await handle.close();
});

const CHUNK_SEC = 10;

function chunksOf(frames: readonly TrackingFrame[]): PreparedRun["chunks"] {
  const by = new Map<number, TrackingFrame[]>();
  for (const f of frames) by.set(Math.floor(f.t / CHUNK_SEC), [...(by.get(Math.floor(f.t / CHUNK_SEC)) ?? []), f]);
  return [...by].map(([index, own]) => ({ index, startT: index * CHUNK_SEC, endT: (index + 1) * CHUNK_SEC, data: gzipSync(JSON.stringify({ frames: own })), ...packFrames(own) }));
}

/** The film stored as a run of its own, with `anchors` as the coach left them. */
async function stored(film: Film, anchors: FieldAnchor[], hidden: number[] = []) {
  const { id } = await repo.createFilm({ title: "Packed", youtubeId: "CfXeNYzfYZM", filmedOn: "2026-11-28" });
  const saved = await repo.saveTrackingRun(id, { ...base, sceneCuts: film.cuts, chunks: chunksOf(film.frames) });
  const run: TrackingRunInfo = { ...saved, sceneCuts: film.cuts, cameraMotion: film.cameraMotion, hiddenTracks: hidden };
  // The coach's anchors, changed in place by a test as clicks change the table; everything else is the database's.
  const state = { anchors: byTime(anchors) };
  const store = { ...repo, listFieldAnchors: async () => [...state.anchors] };
  return { run, state, store, drop: () => repo.deleteFilm(id) };
}

/** The packed parts as stored, as text: comparing buffers byte by byte takes seconds. */
const packs = async (runId: string) => {
  const rows = await handle.db.select().from(trackingChunks).where(eq(trackingChunks.runId, runId)).orderBy(trackingChunks.index);
  return rows.map(({ index, motion, boxes }) => ({ index, motion: motion && motion.toString("base64"), boxes: boxes && boxes.toString("base64") }));
};

/** Leave some chunks as a run imported before packed frames has them, and some as code with another layout packed them. */
async function age(runId: string, old: (index: number) => "packed" | "missing" | "other") {
  for (const { index } of await packs(runId)) {
    const how = old(index);
    if (how === "packed") continue;
    const part = how === "missing" ? null : Buffer.from([255, 1, 2, 3]);
    await handle.db.update(trackingChunks).set({ motion: part, boxes: part }).where(sql`${trackingChunks.runId} = ${runId} and ${trackingChunks.index} = ${index}`);
  }
}

const sets = (list: readonly (Set<number> | null)[]) => list.map((s) => (s ? [...s] : null));

/** Every loader, on every window, against the loaders as they were. */
async function expectSame(film: Film, { run, state, store }: Awaited<ReturnType<typeof stored>>, windows: readonly Window[], who: ReturnType<typeof pick>) {
  for (const [from, to] of windows) {
    const old = oldWindow(film, state.anchors, from, to);
    const now = await loadFieldWindow(store, run, from, to);
    expect(now).toEqual({ ...old, frames: old.frames.map(kept) });
    const options = { named: who.named, teams: who.teams };
    expect(sets(windowInPlay(now, run, options))).toEqual(sets(oldInPlay(old, film, run.hiddenTracks, options)));
    // The overlay's sideline check: judged with the film either side of the window.
    const wide = oldWindow(film, state.anchors, Math.max(0, from - IN_PLAY_CONTEXT_SEC), to + IN_PLAY_CONTEXT_SEC);
    const judged = oldInPlay(wide, film, run.hiddenTracks, { named: who.named });
    const expected = wide.anchors.length ? wide.frames.flatMap((f, k) => (judged[k] && f.t >= from && f.t <= to ? [[f.t, [...judged[k]!]] as const] : [])) : null;
    const got = await loadInPlay(store, run, from, to, who.named);
    expect(got && [...got].map(([t, s]) => [t, [...s]] as const)).toEqual(expected);
  }
  const whole = oldWindow(film, state.anchors, 0, Number.MAX_SAFE_INTEGER);
  const off = whole.anchors.length ? [...offFieldTracks(trackInPlay(whole.frames, oldInPlay(whole, film, run.hiddenTracks)))] : [];
  expect([...(await loadOffField(store, run))]).toEqual(off);
}

const aged = fc.array(fc.constantFrom("packed" as const, "missing" as const, "other" as const), { minLength: 1, maxLength: 7 });

describe("field loaders on packed frames answer as reading the worker's frames did", () => {
  type Change =
    | { kind: "add"; anchor: AnchorSpec }
    | { kind: "remove"; which: number }
    | { kind: "replace"; which: number; anchor: AnchorSpec }
    | { kind: "move"; which: number; wobble: number }
    | { kind: "accept"; which: number }
    | { kind: "hide"; which: number }
    | { kind: "unhide"; which: number };

  const change: fc.Arbitrary<Change> = fc.oneof(
    fc.record({ kind: fc.constant("add" as const), anchor: anchorSpec }),
    fc.record({ kind: fc.constant("remove" as const), which: fc.nat() }),
    fc.record({ kind: fc.constant("replace" as const), which: fc.nat(), anchor: anchorSpec }),
    fc.record({ kind: fc.constant("move" as const), which: fc.nat(), wobble: between(-1, 1) }),
    fc.record({ kind: fc.constant("accept" as const), which: fc.nat() }),
    fc.record({ kind: fc.constant("hide" as const), which: fc.nat() }),
    fc.record({ kind: fc.constant("unhide" as const), which: fc.nat() }),
  );

  it("for any film, anchors and windows, after each change the coach makes, whatever is packed", async () => {
    await fc.assert(
      fc.asyncProperty(
        filmSpec,
        fc.array(windowSpec, { minLength: 1, maxLength: 3 }),
        fc.array(anchorSpec, { maxLength: 6 }),
        fc.array(change, { maxLength: 4 }),
        people,
        aged,
        async (spec, ws, as, changes, choice, old) => {
          const film = makeFilm(spec);
          const windows = ws.map((w) => toWindow(film, w));
          const who = pick(film, choice);
          const saved = await stored(film, as.map((a) => makeAnchor(film, windows, a)), [...who.hidden]);
          const { run, state } = saved;
          await age(run.id, (index) => old[index % old.length]!);
          await expectSame(film, saved, windows, who);
          for (const c of changes) {
            const list = state.anchors;
            const at = (n: number) => (list.length ? n % list.length : -1);
            if (c.kind === "add") list.push(makeAnchor(film, windows, c.anchor));
            else if (c.kind === "remove" && list.length) list.splice(at(c.which), 1);
            // Edit replaces an anchor with a new one (`replaces` on POST .../tracking/field).
            else if (c.kind === "replace" && list.length) list.splice(at(c.which), 1, makeAnchor(film, windows, c.anchor));
            // Nothing in the app changes an anchor in place, but a key made of ids alone would miss it.
            else if (c.kind === "move" && list.length) {
              const a = list[at(c.which)]!;
              list[at(c.which)] = a.homography
                ? { ...a, homography: a.homography.map((v, k) => (k === 2 ? v + 3 * c.wobble : v)) as Mat3 }
                : { ...a, points: a.points.map((p, k) => (k ? p : { ...p, image: [p.image[0] + 0.01 * c.wobble, p.image[1]] })) };
            } else if (c.kind === "accept" && list.length) {
              list[at(c.which)] = Object.fromEntries(Object.entries(list[at(c.which)]!).filter(([k]) => k !== "proposed")) as FieldAnchor;
            } else if (c.kind === "hide") run.hiddenTracks = [...new Set([...run.hiddenTracks, film.trackIds[c.which % film.trackIds.length]!])];
            else if (c.kind === "unhide") run.hiddenTracks = run.hiddenTracks.filter((_, k) => k !== c.which % Math.max(1, run.hiddenTracks.length));
            state.anchors = byTime(list);
            await expectSame(film, saved, windows, who);
          }
          await saved.drop();
        },
      ),
      { numRuns: 25 },
    );
  }, 300_000);
});

describe("packed frames in the database", () => {
  const film = () => makeFilm({ seed: 7, fps: 15, durationSec: 400, cuts: [150.033], cameraMotion: true, people: 10, drop: 0 });
  const anchorAt = (f: Film, at: number) => makeAnchor(f, [[0, 1]], { place: { kind: "anywhere", at }, wobble: [0, 0, 0, 0, 0, 0, 0, 0], field: "wfdf", clicked: false, proposed: false });

  it("are stored at import, and a run from before is packed only where a request reads", async () => {
    const f = film();
    const { run, store, drop } = await stored(f, [anchorAt(f, 0.5)]);
    const atImport = await packs(run.id);
    expect(atImport).toHaveLength(40);
    expect(atImport.every((r) => r.motion && r.boxes)).toBe(true);
    await age(run.id, () => "missing");
    await loadFieldWindow(store, run, 200, 215);
    // 200 to 215 s, with 90 s of motion either side.
    expect((await packs(run.id)).filter((r) => r.motion).map((r) => r.index)).toEqual(Array.from({ length: 20 }, (_, k) => 11 + k));
    await store.trackingFrames(run.id, 0, 400);
    expect(await packs(run.id)).toEqual(atImport);
    await drop();
  }, 60_000);

  it("read people only for the stretch asked for, and outlines only from the worker's frames", async () => {
    const f = film();
    const { run, drop } = await stored(f, []);
    const frames = await repo.trackingFrames(run.id, 100, 300, [200, 215]);
    const near = (t: number) => t >= 200 && t < 220;
    expect(frames).toEqual(f.frames.filter((x) => x.t >= 100 && x.t <= 300).map(kept).map((x) => (near(x.t) ? x : { ...x, dets: [] })));
    expect(await repo.trackingFrames(run.id, 100, 300, null)).toEqual(f.frames.filter((x) => x.t >= 100 && x.t <= 300).map((x) => ({ ...kept(x), dets: [] })));
    expect(await repo.outlinedFrames(run.id, 200, 201)).toEqual(f.frames.filter((x) => x.t >= 200 && x.t <= 201));
    await drop();
  }, 60_000);

  it("are read from the database once by a warm server, each part only when a request first needs it", async () => {
    const f = film();
    const { run, drop } = await stored(f, []);
    const read = (from: number, to: number, boxes?: [number, number]) => repo.trackingFrames(run.id, from, to, boxes);
    const first = await read(100, 300, [200, 215]);
    const people = await read(200, 260);
    // From here the stored bytes are gone: only what was read before can answer.
    await handle.db.update(trackingChunks).set({ data: Buffer.of(), motion: null, boxes: null }).where(eq(trackingChunks.runId, run.id));
    expect(await read(100, 300, [200, 215])).toEqual(first);
    expect(await read(200, 260)).toEqual(people);
    expect(people).toEqual(f.frames.filter((x) => x.t >= 200 && x.t <= 260).map(kept));
    await expect(read(100, 110)).rejects.toThrow();
    await drop();
  }, 60_000);

  it("store nothing in a read-only transaction, as the scripts read the live database", async () => {
    const f = film();
    const { run, drop } = await stored(f, []);
    await age(run.id, () => "missing");
    const frames = await handle.db.transaction((tx) => createRepo(tx).trackingFrames(run.id, 200, 215), { accessMode: "read only" });
    expect(frames).toEqual(f.frames.filter((x) => x.t >= 200 && x.t <= 215).map(kept));
    expect((await packs(run.id)).every((r) => r.motion === null)).toBe(true);
    await drop();
  }, 60_000);

  it("keep who is off the field with the run, and never use an answer worked out from other anchors", async () => {
    const f = film();
    const { run, state, store, drop } = await stored(f, [anchorAt(f, 0.5)]);
    const first = await loadOffField(store, run);
    const [row] = await handle.db.select().from(trackingRuns).where(eq(trackingRuns.id, run.id));
    expect(new Set(row!.offField)).toEqual(first);
    // Another server, with nothing in memory, takes the stored answer without reading a frame.
    const elsewhere = { ...store, getOffField: async () => ({ key: row!.offFieldKey, tracks: [12345] }), trackingFrames: async () => Promise.reject(new Error("read the film")) };
    const { loadOffField: fresh } = await freshLoader();
    expect(await fresh(elsewhere, run)).toEqual(new Set([12345]));
    const outOfDate = async (now = run) => expect((await freshLoader()).loadOffField(elsewhere, now)).rejects.toThrow("read the film");
    const [anchor] = state.anchors;
    // A track hidden, the same anchor moved, an anchor added: each asks for a new answer.
    await outOfDate({ ...run, hiddenTracks: [3] });
    state.anchors = [{ ...anchor!, homography: anchor!.homography!.map((v, k) => (k === 2 ? v + 1 : v)) as Mat3 }];
    await outOfDate();
    state.anchors = [anchor!, anchorAt(f, 0.7)];
    await outOfDate();
    await drop();
  }, 60_000);

  it("keep it under the anchors it was made with when the coach adds one while it is being worked out", async () => {
    const f = film();
    const before = anchorAt(f, 0.5);
    const { run, state, store, drop } = await stored(f, [before]);
    let reads = 0;
    const racing = {
      ...store,
      listFieldAnchors: async () => {
        if (reads++ === 1) state.anchors = [before, makeAnchor(f, [[0, 1]], { place: { kind: "anywhere", at: 0.52 }, wobble: [-40, 0, 0, 0, -40, 0, 0, 0], field: "wfdf", clicked: false, proposed: false })];
        return [...state.anchors];
      },
    };
    const during = await (await freshLoader()).loadOffField(racing, run);
    // The new anchor goes again: the answer is the one for the first anchor alone, not the one just stored.
    state.anchors = [before];
    const after = await (await freshLoader()).loadOffField(store, run);
    const whole = oldWindow(f, [before], 0, Number.MAX_SAFE_INTEGER);
    expect(after).toEqual(offFieldTracks(trackInPlay(whole.frames, oldInPlay(whole, f, []))));
    expect(after).not.toEqual(during);
    await drop();
  }, 60_000);
});

/**
 * Each version of the stored off-field answer: what it said about the films below, and the limits it was worked out
 * with, as a film only shows a changed limit when something in it lies between the old and the new one. Add an entry
 * for a new version, never edit one.
 */
const KNOWN: Record<number, { films: string; limits: Record<string, number> }> = {
  1: {
    films: "e8e9db06f4630ef5",
    limits: {
      ANCHOR_SLACK_SEC: 0.2,
      BLEND_REACH_M: 60,
      DEEP_M: 3,
      DEEP_SEC: 1,
      DEEP_WINDOW_SEC: 20,
      DEFAULT_MAX_CARRY_SEC: 90,
      IN_PLAY_MARGIN_M: 2,
      MAX_ANCHOR_ERROR_M: 3,
      MAX_BLEND_GAP_M: 8,
      MAX_EXCURSION_M: 8,
      MAX_ON_FIELD: 14,
      MIN_BLEND_POINTS: 6,
      OFF_FIELD_MIN_FRAMES: 15,
      OFF_FIELD_SHARE: 0.2,
      STEP_OUT_SEC: 3,
    },
  },
  // An anchor no longer reaches over a cut into the next shot.
  2: {
    films: "e8e9db06f4630ef5",
    limits: {
      ANCHOR_SLACK_SEC: 0.2,
      BLEND_REACH_M: 60,
      DEEP_M: 3,
      DEEP_SEC: 1,
      DEEP_WINDOW_SEC: 20,
      DEFAULT_MAX_CARRY_SEC: 90,
      IN_PLAY_MARGIN_M: 2,
      MAX_ANCHOR_ERROR_M: 3,
      MAX_BLEND_GAP_M: 8,
      MAX_EXCURSION_M: 8,
      MAX_ON_FIELD: 14,
      MIN_BLEND_POINTS: 6,
      OFF_FIELD_MIN_FRAMES: 15,
      OFF_FIELD_SHARE: 0.2,
      STEP_OUT_SEC: 3,
    },
  },
};

describe("the version of stored off-field answers", () => {
  it("is bumped when a limit behind them changes", () => {
    const limits = {
      ANCHOR_SLACK_SEC,
      BLEND_REACH_M,
      DEEP_M,
      DEEP_SEC,
      DEEP_WINDOW_SEC,
      DEFAULT_MAX_CARRY_SEC,
      IN_PLAY_MARGIN_M,
      MAX_ANCHOR_ERROR_M,
      MAX_BLEND_GAP_M,
      MAX_EXCURSION_M,
      MAX_ON_FIELD,
      MIN_BLEND_POINTS,
      OFF_FIELD_MIN_FRAMES,
      OFF_FIELD_SHARE,
      STEP_OUT_SEC,
    };
    expect(limits, "a limit changed: bump OFF_FIELD_VERSION and add its entry to KNOWN").toEqual(KNOWN[OFF_FIELD_VERSION]?.limits);
  });

  it("is bumped when the same films get other mappings, players in play or off-field tracks", async () => {
    const said: unknown[] = [];
    // How the second anchor of the first shot differs from the first: near enough to blend, too far apart to blend, or
    // both seeing far past the lines.
    for (const [seed, fps, cameraMotion, drop, apartM, wide] of [[11, 15, true, 0, 6, false], [12, 7.5, true, 0.001, 12, false], [13, 5, false, 0.002, 1, true]] as const) {
      const film = makeFilm({ seed, fps, durationSec: 420, cuts: [95.2, 260.1], cameraMotion, people: 14, drop });
      // Everyone is once 7 m past the end line for a second and back.
      for (const f of film.frames) for (const d of f.dets) if (f.t >= 200 + d.track_id % 14 && f.t < 201 + d.track_id % 14) d.box = [-0.08, 0.46, 0.02, 0.04];
      // A shot with two anchors that disagree, one with a clicked anchor, one with an anchor of the other field size.
      const at = [0.05, 0.16, 0.45, 0.8, 0.95];
      const anchors = at.map((share, k): FieldAnchor => {
        const wobble = Array.from({ length: 8 }, (_, j) => Math.sin(seed + 3 * k + j));
        if (k === 1) wobble[2] = 2 * apartM;
        if (k < 2 && wide) wobble[0] = wobble[4] = 50;
        return {
          ...makeAnchor(film, [[0, 1]], { place: { kind: "anywhere", at: share }, wobble, field: k === 3 ? "usau" : "wfdf", clicked: k === 2, proposed: false }),
          id: `anchor-of-${k}`,
        };
      });
      const { run, store, drop: remove } = await stored(film, anchors, [2, 5]);
      const window = await loadFieldWindow(store, run, 0, Number.MAX_SAFE_INTEGER);
      const mapped = window.mappings.map((m) => m && [m.anchorId, m.homography.map((v) => Number(v.toPrecision(6)))]);
      const off = [...(await loadOffField(store, run))];
      expect(mapped.filter(Boolean).length).toBeGreaterThan(1000);
      expect(off.length).toBeGreaterThan(0);
      said.push([mapped, sets(windowInPlay(window, run)), off]);
      await remove();
    }
    const hash = createHash("sha256").update(JSON.stringify(said)).digest("hex").slice(0, 16);
    expect(hash, "known answers changed: bump OFF_FIELD_VERSION and add its entry to KNOWN").toBe(KNOWN[OFF_FIELD_VERSION]?.films);
  }, 60_000);
});

/** The loaders as a new server has them. */
async function freshLoader() {
  vi.resetModules();
  return import("@/tracking/field-load");
}
