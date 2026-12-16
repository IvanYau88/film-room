import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fieldStore, type FieldStore } from "@/test/field-store";
import { anchorField, apply, carryAnchors, DEFAULT_MAX_CARRY_SEC, FIELDS, invert, landmarkAt, type FieldAnchor, type FrameMapping, type LandmarkId, type Mat3 } from "./field";
import { packFeet, packMaps, timelineScan, unpackFeet, unpackMaps, type FieldChunk } from "./field-cache";
import { IN_PLAY_CONTEXT_SEC, loadFieldWindow, loadInPlay, loadOffField, loadPlayWindow, playIn } from "./field-load";
import { inPlayByFrame, offFieldTracks, trackInPlay, type InPlayOptions } from "./in-play";
import type { TrackingFrame } from "./schema";
import type { TrackingRunInfo } from "./types";

// Field chunks (`field-cache.ts`) stand in for carrying the anchors through the film around each request. These
// check that every loader answers exactly as carrying the anchors through the padded window does, as the loaders did
// before field chunks, frame for frame and set for set, on generated films: anchors anywhere (at the edges a request
// read to, by scene cuts, proposed ones), runs whose frames are too far apart for field chunks, and after each change
// that makes stored field chunks stale. Who is in play is judged the same way on both sides (`inPlayByFrame`, which
// `in-play.test.ts` checks against the judging before feet codes).

// ---- the loaders without field chunks (the reference): carrying the anchors through the padded window ----

interface Film {
  frames: TrackingFrame[];
  cuts: number[];
  cameraMotion: boolean;
  trackIds: number[];
}

/** `loadFieldWindow` as it was before field chunks: the window's frames padded by the carry limit, carried together. */
function oldWindow(film: Film, anchors: readonly FieldAnchor[], fromT: number, toT: number) {
  const accepted = anchors.filter((a) => !a.proposed);
  const padded = film.frames.filter((f) => f.t >= Math.max(0, fromT - DEFAULT_MAX_CARRY_SEC) && f.t <= toT + DEFAULT_MAX_CARRY_SEC);
  const all = carryAnchors(padded, accepted, { sceneCuts: film.cuts, assumeStill: !film.cameraMotion });
  const frames: TrackingFrame[] = [];
  const mappings: (FrameMapping | null)[] = [];
  for (const [k, f] of padded.entries()) {
    if (f.t < fromT || f.t > toT) continue;
    frames.push(f);
    mappings.push(all[k] ?? null);
  }
  return { frames, mappings, anchors: accepted };
}

function oldWindowInPlay(window: ReturnType<typeof oldWindow>, film: Film, hidden: readonly number[], options: Pick<InPlayOptions, "named" | "teams"> = {}) {
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  return inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, { hidden: new Set(hidden), sceneCuts: film.cuts, ...options });
}

const sets = (list: readonly (Set<number> | null)[]) => list.map((s) => (s ? [...s] : null));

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

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

interface FilmSpec {
  seed: number;
  /** 5 a second puts frames 0.2 s apart, too far for field chunks: every request is read the old way. */
  fps: 5 | 7.5 | 15;
  durationSec: number;
  cuts: number[];
  cameraMotion: boolean;
  people: number;
  /**
   * Chance per frame that the frames stop for 0.5 to 4 s, as a run without camera motion lists only frames with
   * boxes: field chunks then cannot be used, and nothing is gained by trying.
   */
  drop: number;
}

const filmSpec: fc.Arbitrary<FilmSpec> = fc.record({
  seed: fc.integer({ min: 1, max: 2 ** 31 - 1 }),
  fps: fc.constantFrom(5 as const, 7.5 as const, 7.5 as const, 15 as const),
  durationSec: fc.integer({ min: 120, max: 330 }),
  cuts: fc.uniqueArray(fc.integer({ min: 5, max: 320 }), { maxLength: 3 }).map((c) => c.sort((a, b) => a - b).map((t) => t + 0.033)),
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
  return { frames, cuts, cameraMotion: spec.cameraMotion, trackIds: Array.from({ length: nextId - 1 }, (_, k) => k + 1) };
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
    fc.record({ kind: fc.constant("anywhere" as const), at: fc.double({ min: 0, max: 1, noNaN: true }) }),
    fc.record({ kind: fc.constant("cut" as const), cut: fc.nat(3), by: fc.double({ min: -0.4, max: 0.4, noNaN: true }) }),
    // An anchor this close to where the old way stopped reading moves the mapping of the window's first or last frame.
    { arbitrary: fc.record({ kind: fc.constant("edge" as const), window: fc.nat(5), side: fc.nat(5), by: fc.double({ min: -0.3, max: 0.3, noNaN: true }) }), weight: 3 },
  ),
  wobble: fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { minLength: 8, maxLength: 8 }),
  field: fc.constantFrom("wfdf" as const, "wfdf" as const, "usau" as const),
  clicked: fc.boolean(),
  proposed: fc.constantFrom(false, false, false, true),
});

type Window = [number, number];

const windowSpec: fc.Arbitrary<{ at: number; length: number }> = fc.record({
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  length: fc.oneof(fc.double({ min: 0.5, max: 12, noNaN: true }), fc.double({ min: 12, max: 60, noNaN: true })),
});

const toWindow = (film: Film, w: { at: number; length: number }): Window => {
  const end = film.frames.at(-1)?.t ?? 0;
  const from = r3(w.at * (end + 20));
  return [from, r3(from + w.length)];
};

/** The edges of what each loader reads around a window, the old way: where an anchor can make a difference. */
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

/** A run of the film in a store of its own, as the loaders see it. */
function stored(film: Film, anchors: FieldAnchor[], hidden: number[] = []) {
  const store = fieldStore(film.frames, byTime(anchors));
  const run = { id: store.runId, sceneCuts: film.cuts, cameraMotion: film.cameraMotion, hiddenTracks: hidden, opponentTracks: [] } as unknown as TrackingRunInfo;
  return { store, run };
}

/** Who the coach named and each track's shirt, picked from the film's tracks. */
const people = fc.record({ named: fc.array(fc.boolean(), { maxLength: 60 }), teams: fc.array(fc.constantFrom("A", "B", null), { maxLength: 60 }), hidden: fc.array(fc.boolean(), { maxLength: 60 }) });

function pick(film: Film, choice: { named: boolean[]; teams: (string | null)[]; hidden: boolean[] }) {
  const named = new Set(film.trackIds.filter((_, k) => choice.named[k % Math.max(1, choice.named.length)] ?? false));
  const teams = new Map(film.trackIds.map((id, k) => [id, choice.teams.length ? choice.teams[k % choice.teams.length]! : null]));
  const hidden = film.trackIds.filter((_, k) => choice.hidden[(k * 7) % Math.max(1, choice.hidden.length)] ?? false).slice(0, 6);
  return { named, teams, hidden };
}

/** Every loader, on every window, against the loaders before field chunks. */
async function expectSame(film: Film, store: FieldStore, run: TrackingRunInfo, windows: readonly Window[], who: ReturnType<typeof pick>) {
  const anchors = store.anchors;
  const hidden = run.hiddenTracks;
  for (const [from, to] of windows) {
    const old = oldWindow(film, anchors, from, to);
    expect(await loadFieldWindow(store.repo, run, from, to)).toEqual(old);

    // The Game view's rings: the window judged with the film either side of it.
    const wide = oldWindow(film, anchors, Math.max(0, from - IN_PLAY_CONTEXT_SEC), to + IN_PLAY_CONTEXT_SEC);
    const wideInPlay = oldWindowInPlay(wide, film, hidden, { named: who.named, teams: who.teams });
    const inside = wide.frames.flatMap((f, k) => (f.t >= from && f.t <= to ? [k] : []));
    const play = await loadPlayWindow(store.repo, run, from, to, IN_PLAY_CONTEXT_SEC);
    expect({ frames: play.frames, mappings: play.mappings, anchors: play.anchors }).toEqual({
      frames: inside.map((k) => wide.frames[k]),
      mappings: inside.map((k) => wide.mappings[k]),
      anchors: wide.anchors,
    });
    expect(sets(playIn(play, run, { named: who.named, teams: who.teams }))).toEqual(sets(inside.map((k) => wideInPlay[k]!)));

    // The overlay's sideline check.
    const named = oldWindowInPlay(wide, film, hidden, { named: who.named });
    const expected = wide.anchors.length
      ? wide.frames.flatMap((f, k) => (named[k] && f.t >= from && f.t <= to ? [[f.t, [...named[k]!]] as const] : []))
      : null;
    const got = await loadInPlay(store.repo, run, from, to, who.named);
    expect(got && [...got].map(([t, s]) => [t, [...s]] as const)).toEqual(expected);
  }
  const whole = oldWindow(film, anchors, 0, Number.MAX_SAFE_INTEGER);
  const off = whole.anchors.length ? [...offFieldTracks(trackInPlay(whole.frames, oldWindowInPlay(whole, film, hidden)))] : [];
  expect([...(await loadOffField(store.repo, run))]).toEqual(off);
}

describe("field chunks answer as carrying the anchors through the film does", () => {
  it("for any film, anchors and windows, every loader gives the old answer, stored chunks or not", async () => {
    await fc.assert(
      fc.asyncProperty(filmSpec, fc.array(windowSpec, { minLength: 1, maxLength: 4 }), fc.array(anchorSpec, { maxLength: 6 }), people, async (spec, ws, as, choice) => {
        const film = makeFilm(spec);
        const windows = ws.map((w) => toWindow(film, w));
        const who = pick(film, choice);
        const { store, run } = stored(film, as.map((a) => makeAnchor(film, windows, a)), who.hidden);
        // Twice: first working the field chunks out, then reading them as stored.
        await expectSame(film, store, run, windows, who);
        await expectSame(film, store, run, windows, who);
        // And for a run imported before field chunks were kept: nothing stored but the frames.
        store.forget();
        await expectSame(film, store, run, windows, who);
      }),
      { numRuns: 40 },
    );
  }, 120_000);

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
    fc.record({ kind: fc.constant("move" as const), which: fc.nat(), wobble: fc.double({ min: -1, max: 1, noNaN: true }) }),
    fc.record({ kind: fc.constant("accept" as const), which: fc.nat() }),
    fc.record({ kind: fc.constant("hide" as const), which: fc.nat() }),
    fc.record({ kind: fc.constant("unhide" as const), which: fc.nat() }),
  );

  it("after each change the coach makes, stale field chunks and off-field answers are never used", async () => {
    await fc.assert(
      fc.asyncProperty(
        filmSpec.filter((s) => s.fps !== 5),
        fc.array(windowSpec, { minLength: 1, maxLength: 3 }),
        fc.array(anchorSpec, { minLength: 1, maxLength: 4 }),
        fc.array(change, { minLength: 1, maxLength: 5 }),
        people,
        async (spec, ws, as, changes, choice) => {
          const film = makeFilm(spec);
          const windows = ws.map((w) => toWindow(film, w));
          const who = pick(film, choice);
          const { store, run } = stored(film, as.map((a) => makeAnchor(film, windows, a)), [...who.hidden]);
          await expectSame(film, store, run, windows, who);
          for (const c of changes) {
            const list = store.anchors;
            const at = (n: number) => (list.length ? n % list.length : -1);
            if (c.kind === "add") list.push(makeAnchor(film, windows, c.anchor));
            else if (c.kind === "remove" && list.length) list.splice(at(c.which), 1);
            // Edit replaces an anchor with a new one (`replaces` on POST .../tracking/field).
            else if (c.kind === "replace" && list.length) list.splice(at(c.which), 1, makeAnchor(film, windows, c.anchor));
            // Nothing in the app changes an anchor in place, but a key made of ids alone would miss it.
            else if (c.kind === "move" && list.length) {
              const a = list[at(c.which)]!;
              list[at(c.which)] = a.homography
                ? { ...a, homography: a.homography.map((v, k) => (k === 2 ? v + c.wobble : v)) as Mat3 }
                : { ...a, points: a.points.map((p, k) => (k ? p : { ...p, image: [p.image[0] + 0.01 * c.wobble, p.image[1]] })) };
            } else if (c.kind === "accept" && list.length) {
              list[at(c.which)] = Object.fromEntries(Object.entries(list[at(c.which)]!).filter(([k]) => k !== "proposed")) as FieldAnchor;
            } else if (c.kind === "hide") run.hiddenTracks = [...new Set([...run.hiddenTracks, film.trackIds[c.which % film.trackIds.length]!])];
            else if (c.kind === "unhide") run.hiddenTracks = run.hiddenTracks.filter((_, k) => k !== c.which % Math.max(1, run.hiddenTracks.length));
            store.anchors = byTime(list);
            await expectSame(film, store, run, windows, who);
          }
        },
      ),
      { numRuns: 25 },
    );
  }, 120_000);

  it("keeps the old answer where an anchor at the edge of what the old way read reaches one more frame", async () => {
    // 13.7 frames a second, so 90 s is no whole number of frames: some window's first or last frame is in the
    // anchor's reach only when the anchor's frame is the first one read, as the old way read it.
    const frames: TrackingFrame[] = Array.from({ length: Math.floor(260 * 13.7) }, (_, i) => ({
      i,
      t: r3(i / 13.7),
      dets: [{ track_id: 1, box: [0.5, 0.5, 0.02, 0.04], conf: 0.9 }],
      cam: i ? [1.0004, 0.0002, 0.001, -0.0001, 0.9997, 0.0005, 1e-5, -1e-5] : null,
    }));
    const film: Film = { frames, cuts: [], cameraMotion: true, trackIds: [1] };
    const a: FieldAnchor = { id: "edge", t: 130.02, field: "wfdf", points: [], homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] };
    const whole = oldWindow(film, [a], 0, Number.MAX_SAFE_INTEGER);
    const differs = (fromT: number, toT: number) => {
      const old = oldWindow(film, [a], fromT, toT);
      const inWhole = whole.frames.flatMap((f, k) => (f.t >= fromT && f.t <= toT ? [whole.mappings[k]] : []));
      return JSON.stringify(old.mappings) !== JSON.stringify(inWhole);
    };
    const windows: Window[] = [];
    for (let k = -40; k <= 40; k++) {
      const by = k / 100;
      for (const w of [
        [a.t + 90 + by, a.t + 98 + by],
        [a.t - 98 + by, a.t - 90 + by],
      ] as Window[]) {
        if (differs(...w)) windows.push(w);
      }
      for (const w of [
        [a.t + 120 + by, a.t + 128 + by],
        [a.t - 128 + by, a.t - 120 + by],
      ] as Window[]) {
        if (differs(Math.max(0, w[0] - IN_PLAY_CONTEXT_SEC), w[1] + IN_PLAY_CONTEXT_SEC)) windows.push(w);
      }
    }
    expect(windows.length).toBeGreaterThanOrEqual(4);
    const { store, run } = stored(film, [a]);
    await expectSame(film, store, run, windows, { named: new Set(), teams: new Map(), hidden: [] });
  });

  it("keeps the old answer where frames are far apart, as in a run without camera motion", async () => {
    // A shot listed densely near the window and sparsely past what the old way read: the slack an anchor gets
    // before the shot's first frame (`carryAnchors`) depends on which of its frames were read.
    const times = [
      ...Array.from({ length: 667 }, (_, k) => r3(k * 0.15)),
      ...Array.from({ length: 1000 }, (_, k) => r3(100.1 + k * 0.15)),
      ...Array.from({ length: 75 }, (_, k) => r3(250.5 + k * 2)),
    ];
    const frames: TrackingFrame[] = times.map((t, i) => ({ i, t, dets: [{ track_id: t < 100 ? 1 : 2, box: [0.5, 0.5, 0.02, 0.04], conf: 0.9 }] }));
    const film: Film = { frames, cuts: [100], cameraMotion: false, trackIds: [1, 2] };
    const a: FieldAnchor = { id: "before-cut", t: 99.85, field: "wfdf", points: [], homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] };
    const window: Window = [110, 120];
    const whole = oldWindow(film, [a], 0, Number.MAX_SAFE_INTEGER);
    const old = oldWindow(film, [a], ...window);
    expect(old.mappings.every((m) => m === null)).toBe(true);
    expect(whole.mappings.some((m, k) => m && whole.frames[k]!.t >= window[0] && whole.frames[k]!.t <= window[1])).toBe(true);
    const { store, run } = stored(film, [a]);
    await expectSame(film, store, run, [window], { named: new Set(), teams: new Map(), hidden: [] });
  });

  it("reads the frames again for a timeline that other code read", async () => {
    // The film of the test before: trusting a timeline that calls it regular would answer with the mappings carrying
    // through the whole film gives, not the ones the padded window gives.
    const times = [
      ...Array.from({ length: 667 }, (_, k) => r3(k * 0.15)),
      ...Array.from({ length: 1000 }, (_, k) => r3(100.1 + k * 0.15)),
      ...Array.from({ length: 75 }, (_, k) => r3(250.5 + k * 2)),
    ];
    const frames: TrackingFrame[] = times.map((t, i) => ({ i, t, dets: [{ track_id: t < 100 ? 1 : 2, box: [0.5, 0.5, 0.02, 0.04], conf: 0.9 }] }));
    const film: Film = { frames, cuts: [100], cameraMotion: false, trackIds: [1, 2] };
    const a: FieldAnchor = { id: "before-cut", t: 99.85, field: "wfdf", points: [], homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] };
    const window: Window = [110, 120];
    const whole = oldWindow(film, [a], 0, Number.MAX_SAFE_INTEGER);
    const old = oldWindow(film, [a], ...window);
    expect(JSON.stringify(old.mappings)).not.toBe(JSON.stringify(whole.mappings.filter((_, k) => whole.frames[k]!.t >= window[0] && whole.frames[k]!.t <= window[1])));
    const { store, run } = stored(film, [a]);
    store.keepTimeline({ regular: true, signature: "other code" });
    await expectSame(film, store, run, [window], { named: new Set(), teams: new Map(), hidden: [] });
    expect(store.chunksStored).toBe(0);
  });

  it("reads only the window's own chunks once the film's field chunks are stored", async () => {
    const film = makeFilm({ seed: 7, fps: 15, durationSec: 300, cuts: [150.033], cameraMotion: true, people: 10, drop: 0 });
    const anchors = [
      makeAnchor(film, [[0, 1]], { place: { kind: "anywhere", at: 0.42 }, wobble: [0, 0, 0, 0, 0, 0, 0, 0], field: "wfdf", clicked: false, proposed: false }),
      makeAnchor(film, [[0, 1]], { place: { kind: "anywhere", at: 0.75 }, wobble: [0.1, 0, 0, 0, 0, 0, 0, 0], field: "wfdf", clicked: false, proposed: false }),
    ];
    const { store, run } = stored(film, anchors);
    await loadFieldWindow(store.repo, run, 100, 120);
    store.chunksRead = 0;
    const w = await loadFieldWindow(store.repo, run, 130, 141);
    expect(store.chunksRead).toBe(2);
    expect(w.mappings.some(Boolean)).toBe(true);
    // The overlay's sideline check reads no frames at all.
    store.chunksRead = 0;
    expect(await loadInPlay(store.repo, run, 130, 138, new Set())).not.toBeNull();
    expect(store.chunksRead).toBe(0);
    // A film nobody has anchored is never read through for its timeline.
    const bare = stored(film, []);
    await loadInPlay(bare.store.repo, bare.run, 130, 138, new Set());
    await loadFieldWindow(bare.store.repo, bare.run, 130, 138);
    expect(bare.store.chunksRead).toBe(1);
  });
});

describe("packing field chunks", () => {
  const number = fc.oneof(fc.double({ noNaN: true }), fc.constant(-0), fc.constant(0));
  const chunk: fc.Arbitrary<FieldChunk> = fc.array(fc.tuple(fc.option(fc.tuple(fc.array(number, { minLength: 9, maxLength: 9 }), fc.constantFrom("a", "b", "an anchor id"), number)), fc.array(fc.tuple(fc.integer({ min: 1, max: 2 ** 32 - 1 }), fc.integer({ min: 0, max: 31 })), { maxLength: 30 })), { maxLength: 200 }).map((frames) => {
    const times = frames.map((_, k) => k / 15 + 600);
    return {
      index: 0,
      times,
      mappings: frames.map(([m]) => (m ? { homography: m[0] as Mat3, anchorId: m[1], carrySec: m[2] } : null)),
      feet: frames.map(([m, dets], k) => (m ? { t: times[k]!, ids: dets.map(([id]) => id), codes: dets.map(([, c]) => c) } : null)),
    };
  });

  it("gives back every number exactly", () => {
    fc.assert(
      fc.property(chunk, (c) => {
        const maps = unpackMaps(packMaps(c));
        expect(Array.from(maps.times)).toEqual(c.times);
        expect(maps.mappings).toEqual(c.mappings);
        const feetBack = unpackFeet(packFeet(c));
        expect(feetBack.feet.map((f) => f && { t: f.t, ids: Array.from(f.ids), codes: Array.from(f.codes) })).toEqual(c.feet);
      }),
      { numRuns: 100 },
    );
  });
});

describe("timelineScan", () => {
  const frames = (times: number[], cam: TrackingFrame["cam"] = [1, 0, 0, 0, 1, 0, 0, 0]): TrackingFrame[] => times.map((t, i) => ({ i, t, dets: [], cam: i ? cam : null }));

  it("takes frames 0.067 s apart as regular, across chunks and cuts", () => {
    const scan = timelineScan({ sceneCuts: [0.5] });
    scan.add({ startT: 0, endT: 0.4, frames: frames([0, 0.067, 0.133, 0.2, 0.267, 0.333]) });
    scan.add({ startT: 0.4, endT: 2, frames: frames([0.4, 0.467, 1.5, 1.567]).map((f, i) => (i === 2 ? { ...f, cam: null } : f)) });
    // 0.467 to 1.5 is a cut and then a frame of unknown motion: the chain breaks, so the gap does not count.
    expect(scan.done().regular).toBe(true);
  });

  it("takes a gap inside a shot, frames out of order or out of their chunk as irregular", () => {
    for (const [startT, endT, times] of [
      [0, 2, [0, 0.067, 0.3]],
      [0, 2, [0, 0.067, 0.067]],
      [0, 0.1, [0, 0.067, 0.133]],
    ] as const) {
      const scan = timelineScan({ sceneCuts: [] });
      scan.add({ startT, endT, frames: frames([...times]) });
      expect(scan.done().regular).toBe(false);
    }
  });
});
