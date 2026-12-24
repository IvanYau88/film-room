// A made-up film for speed checks: a drone over a WFDF field, two teams of seven, a sideline and a bench, with the
// camera motion, outlines, looks and disc flights a real tracking result carries. Deterministic for a seed. The camera
// drifts and its recorded motion is a little off, as a real one is, so two anchors in a shot disagree slightly and
// get blended. Nothing here is real footage: use it for timings and byte counts, never for what the numbers mean.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { apply, FIELDS, invert, landmarkAt, mul, type AnchorPoint, type FieldAnchor, type LandmarkId, type Mat3, type Vec2 } from "../../src/tracking/field";
import type { TrackingSource } from "../../src/tracking/import";
import { APPEARANCE_METHOD, APPEARANCE_VERSION, TRACKING_CHUNK_SCHEMA, TRACKING_SCHEMA_VERSION, type TrackingFrame } from "../../src/tracking/schema";

const FPS = 15;
const CHUNK_SEC = 10;
const LOOK_DIMS = 16;
const FIELD = FIELDS.wfdf;
const CORNERS: LandmarkId[] = ["A-back-1", "A-back-2", "B-back-1", "B-back-2", "A-goal-1", "B-goal-2"];

export interface SyntheticFilm {
  source: TrackingSource;
  durationSec: number;
  sceneCuts: number[];
  /** Coach anchors (clicked marks), one or two per shot; the last shot has none. */
  anchors: Omit<FieldAnchor, "id">[];
  /** A track of each of our seven players in each shot, with its span, for naming. */
  ours: { person: number; trackId: number; firstT: number; lastT: number }[];
  /** The bench's tracks. */
  bench: number[];
  /** Packed bytes of each chunk as the importer will store it. */
  chunkBytes: number[];
}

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

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** The field in the picture at time t of a shot: a high drone, drifting and breathing a little. */
function fieldToImage(shot: number, t: number): Mat3 {
  const ox = 0.1 + 0.02 * Math.sin(shot) + 0.03 * Math.sin(t / 17);
  const oy = 0.3 + 0.02 * Math.cos(shot) + 0.02 * Math.sin(t / 29);
  const sx = 0.8 * (1 + 0.03 * Math.sin(t / 23));
  const sy = 0.55 * (1 + 0.03 * Math.sin(t / 23));
  const p = 0.15;
  return [sx / FIELD.length, 0, ox, 0, sy / FIELD.width, oy, 0, p / FIELD.width, 1 - p / 2];
}

interface Person {
  at: Vec2;
  vel: Vec2;
  kind: "field" | "sideline" | "bench";
  team: "A" | "B";
  trackId: number;
  /** No box until this time (a track that broke). */
  goneUntil: number;
  shape: number[];
}

export function syntheticFilm(minutes: number, seed = 1): SyntheticFilm {
  const rand = rng(seed);
  const durationSec = Math.round(minutes * 60);
  const shotSec = 200;
  const sceneCuts = Array.from({ length: Math.floor((durationSec - 1) / shotSec) }, (_, k) => r4((k + 1) * shotSec + 0.033));
  const shotOf = (t: number) => sceneCuts.filter((c) => c <= t).length;
  const shotStart = (shot: number) => (shot === 0 ? 0 : sceneCuts[shot - 1]!);

  let nextTrack = 1;
  const tracks = new Map<number, { first: number; last: number; frames: number; conf: number; confN: number; team: "A" | "B"; person: number }>();
  const people: Person[] = [];
  const place = (kind: Person["kind"], team: "A" | "B"): Person => {
    const at: Vec2 =
      kind === "field"
        ? [5 + rand() * 90, 3 + rand() * 31]
        : kind === "sideline"
          ? [10 + rand() * 80, rand() < 0.5 ? -1.2 - rand() * 2 : FIELD.width + 1.2 + rand() * 2]
          : [30 + rand() * 40, -9 - rand() * 3];
    return { at, vel: [0, 0], kind, team, trackId: nextTrack++, goneUntil: 0, shape: Array.from({ length: 64 }, () => Math.floor(rand() * 24) - 12) };
  };
  for (let k = 0; k < 14; k++) people.push(place("field", k < 7 ? "A" : "B"));
  for (let k = 0; k < 5; k++) people.push(place("sideline", k % 2 ? "A" : "B"));
  for (let k = 0; k < 3; k++) people.push(place("bench", "A"));

  const outline = (p: Person, jitter: boolean): string => {
    const bytes = Buffer.alloc(64);
    for (let k = 0; k < 32; k++) {
      const a = (k / 32) * 2 * Math.PI;
      const wobble = jitter && k % 4 === 0 ? Math.floor(rand() * 5) - 2 : 0;
      bytes[2 * k] = Math.max(0, Math.min(255, Math.round(127.5 + 115 * Math.sin(a)) + p.shape[2 * k]! + wobble));
      bytes[2 * k + 1] = Math.max(0, Math.min(255, Math.round(127.5 - 115 * Math.cos(a)) + p.shape[2 * k + 1]!));
    }
    return bytes.toString("base64");
  };

  const frames: TrackingFrame[] = [];
  const flights: object[] = [];
  let prevToImage: Mat3 | null = null;
  let prevShot = -1;
  const total = Math.floor(durationSec * FPS);
  for (let i = 0; i < total; i++) {
    const t = Math.round((i / FPS) * 1000) / 1000;
    const shot = shotOf(t);
    const toImage = fieldToImage(shot, t - shotStart(shot));
    let cam: TrackingFrame["cam"] = null;
    if (shot !== prevShot) {
      // A new flight of the drone: every track ends, as the tracker never carries an id across a cut.
      for (const p of people) {
        p.trackId = nextTrack++;
        p.goneUntil = 0;
      }
      prevShot = shot;
    } else if (prevToImage) {
      const inv = invert(prevToImage)!;
      const m = mul(toImage, inv);
      // Measured motion is never exact: a small error on each step, which piles up over a long carry.
      cam = [m[0] / m[8], m[1] / m[8], m[2] / m[8], m[3] / m[8], m[4] / m[8], m[5] / m[8], m[6] / m[8], m[7] / m[8]].map(
        (v) => v + (rand() - 0.5) * 2e-5,
      ) as NonNullable<TrackingFrame["cam"]>;
    }
    prevToImage = toImage;

    const dets: TrackingFrame["dets"] = [];
    for (const [n, p] of people.entries()) {
      if (p.kind === "field") {
        p.vel = [p.vel[0] * 0.97 + (rand() - 0.5) * 0.9, p.vel[1] * 0.97 + (rand() - 0.5) * 0.6];
        const speed = Math.hypot(p.vel[0], p.vel[1]);
        if (speed > 7) p.vel = [(p.vel[0] * 7) / speed, (p.vel[1] * 7) / speed];
        p.at = [p.at[0] + p.vel[0] / FPS, p.at[1] + p.vel[1] / FPS];
        // A step past the lines turns back in, so players spend a moment out of bounds now and then.
        if (p.at[0] < -1 || p.at[0] > FIELD.length + 1) p.vel[0] = -p.vel[0];
        if (p.at[1] < -1 || p.at[1] > FIELD.width + 1) p.vel[1] = -p.vel[1];
      } else if (p.kind === "sideline") {
        p.at = [p.at[0] + (rand() - 0.5) * 0.08, p.at[1]];
      }
      if (t < p.goneUntil) continue;
      if (rand() < 1 / (45 * FPS)) {
        // The track breaks: the same person comes back under a new id.
        p.goneUntil = t + 0.3 + rand() * 0.7;
        p.trackId = nextTrack++;
        continue;
      }
      const feet = apply(toImage, p.at);
      if (!feet) continue;
      const h = 0.075;
      const w = 0.022;
      const box: [number, number, number, number] = [r4(feet[0] - w / 2), r4(feet[1] - h), w, h];
      if (box[0] < 0 || box[1] < 0 || box[0] + w > 1 || box[1] + h > 1) continue;
      const interp = rand() < 0.03;
      const conf = interp ? null : Math.round((0.8 + rand() * 0.15) * 1000) / 1000;
      dets.push({ track_id: p.trackId, box, conf, ...(interp ? { interp: true as const } : { outline: outline(p, rand() < 0.4) }) });
      const tr = tracks.get(p.trackId) ?? { first: t, last: t, frames: 0, conf: 0, confN: 0, team: p.team, person: n };
      tr.last = t;
      tr.frames++;
      if (conf !== null) {
        tr.conf += conf;
        tr.confN++;
      }
      tracks.set(p.trackId, tr);
    }
    frames.push({ i: i * 2, t, dets, cam });

    // A throw every nine seconds or so, between two players on the field.
    if (i % (9 * FPS) === 4 * FPS && shotOf(t + 1.4) === shot) {
      const from = people[Math.floor(rand() * 14)]!;
      const to = people[Math.floor(rand() * 14)]!;
      const a = apply(toImage, from.at);
      const b = apply(toImage, to.at);
      const inside = (p: Vec2 | null): p is Vec2 => !!p && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1;
      if (from !== to && inside(a) && inside(b)) {
        const n = 18;
        flights.push({
          flight_id: flights.length + 1,
          first_t: t,
          last_t: Math.round((t + (n - 1) / FPS) * 1000) / 1000,
          points: Array.from({ length: n }, (_, k) => ({
            t: Math.round((t + k / FPS) * 1000) / 1000,
            xy: [r4(a[0] + ((b[0] - a[0]) * k) / (n - 1)), r4(Math.max(0, a[1] - 0.04 + ((b[1] - a[1]) * k) / (n - 1)))],
          })),
          speed: 0.6,
          thrower_track_id: tracks.has(from.trackId) ? from.trackId : null,
          receiver_track_id: tracks.has(to.trackId) ? to.trackId : null,
          estimate: true,
        });
      }
    }
  }

  const header = JSON.parse(readFileSync(new URL("../../tracker/tests/fixtures/schema/real-run/header.json", import.meta.url), "utf8"));
  header.video.duration_sec = durationSec;
  header.video.frame_count = total * 2;
  header.pipeline.camera_motion = { method: "sparse-flow-homography", version: 1, max_side_px: 480 };
  header.pipeline.outlines = { model: "synthetic", points: 32, format: "box-relative-u8-b64", wall_sec: 0 };
  header.scene_cuts = sceneCuts;
  header.pipeline.appearance = { method: APPEARANCE_METHOD, version: APPEARANCE_VERSION, dims: LOOK_DIMS, min_box_h_px: 40, sample_every_sec: 0.5, min_samples: 3 };
  // A person's looks scatter around their own, so names, "Find all" and "Meet the team" have work to do.
  const own = people.map(() => Array.from({ length: LOOK_DIMS }, () => (rand() - 0.5) * 6));
  const look = (person: number) => own[person]!.map((v) => r4(v + (rand() + rand() + rand() - 1.5) * 1.6));
  header.tracks = [...tracks].map(([track_id, tr]) => ({
    track_id,
    first_t: tr.first,
    last_t: tr.last,
    frames: tr.frames,
    mean_conf: tr.confN ? Math.round((tr.conf / tr.confN) * 1000) / 1000 : 0.8,
    team: { label: tr.team, color_rgb: tr.team === "A" ? [230, 230, 235] : [40, 44, 60], confidence: 0.8, estimate: true },
    ...(tr.frames >= FPS ? { appearance: { vector: look(tr.person), samples: 5, first: look(tr.person), last: look(tr.person) } } : { appearance: null }),
  }));
  header.disc = { method: "motion", version: 1, params: {}, candidates: flights.length * 3, flights };
  const count = Math.ceil(durationSec / CHUNK_SEC);
  const packed: Buffer[] = [];
  header.chunks = { window_sec: CHUNK_SEC, items: [] };
  for (let index = 0; index < count; index++) {
    const start_t = index * CHUNK_SEC;
    const end_t = start_t + CHUNK_SEC;
    const own = frames.filter((f) => f.t >= start_t && f.t < end_t);
    header.chunks.items.push({ index, start_t, end_t, frames: own.length, dets: own.reduce((n, f) => n + f.dets.length, 0) });
    packed.push(
      gzipSync(JSON.stringify({ schema: TRACKING_CHUNK_SCHEMA, schema_version: TRACKING_SCHEMA_VERSION, job_id: header.job.id, index, start_t, end_t, frames: own })),
    );
  }

  // Anchors as a coach clicks them: marks to four decimals, a first one half a minute into each shot and a
  // second two minutes in. The last shot is left without one.
  const anchors: SyntheticFilm["anchors"] = [];
  for (let shot = 0; shot < sceneCuts.length; shot++) {
    for (const into of [30, 120]) {
      const t = Math.round((shotStart(shot) + into) * FPS) / FPS;
      if (t >= durationSec || shotOf(t) !== shot) continue;
      const toImage = fieldToImage(shot, t - shotStart(shot));
      const points: AnchorPoint[] = CORNERS.map((landmark) => {
        const p = apply(toImage, landmarkAt(FIELD, landmark))!;
        return { landmark, image: [r4(p[0]), r4(p[1])] };
      });
      anchors.push({ t: Math.round(t * 1000) / 1000, field: "wfdf", points });
    }
  }
  const ours = [...tracks].filter(([, tr]) => tr.person < 7).map(([trackId, tr]) => ({ person: tr.person, trackId, firstT: tr.first, lastT: tr.last }));
  const bench = [...tracks].filter(([, tr]) => people[tr.person]!.kind === "bench").map(([trackId]) => trackId);
  return {
    source: { header: async () => header, chunk: async (index) => packed[index]! },
    durationSec,
    sceneCuts,
    anchors,
    ours,
    bench,
    chunkBytes: packed.map((b) => b.length),
  };
}
