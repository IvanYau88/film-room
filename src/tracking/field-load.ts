import type { Repo } from "@/db/repo";
import { anchorField, apply, carryAnchors, DEFAULT_MAX_CARRY_SEC, FIELDS, fieldLines, invert, landmarks, type AnchorPoint, type FieldAnchor, type FieldSpec, type FrameMapping, type Vec2 } from "./field";
import { inPlayByFrame, offFieldTracks, trackInPlay } from "./in-play";
import type { TrackingFrame } from "./schema";
import type { TrackingRunInfo } from "./types";

export interface FieldWindow {
  frames: TrackingFrame[];
  mappings: (FrameMapping | null)[];
  anchors: FieldAnchor[];
}

/**
 * Frames with fromT <= t <= toT (file time) and the field mapping of each. Frames up to the carry limit on
 * either side are read too, so an anchor outside the window still reaches into it.
 * Only a mapped field needs extra context to decide who's on the sideline.
 */
export async function loadFieldWindow(repo: Repo, run: TrackingRunInfo, fromT: number, toT: number, contextSec = 0): Promise<FieldWindow> {
  const anchors = (await repo.listFieldAnchors(run.id)).filter((a) => !a.proposed);
  if (!anchors.length) {
    const frames = await repo.trackingFrames(run.id, fromT, toT);
    return { frames, mappings: frames.map(() => null), anchors };
  }
  fromT = Math.max(0, fromT - contextSec);
  toT += contextSec;
  const padded = await repo.trackingFrames(run.id, Math.max(0, fromT - DEFAULT_MAX_CARRY_SEC), toT + DEFAULT_MAX_CARRY_SEC);
  // Without recorded motion only the frames with boxes are stored, so a hovering drone is the only reading.
  const all = carryAnchors(padded, anchors, { sceneCuts: run.sceneCuts, assumeStill: !run.cameraMotion });
  const frames: TrackingFrame[] = [];
  const mappings: (FrameMapping | null)[] = [];
  for (const [k, f] of padded.entries()) {
    if (f.t < fromT || f.t > toT) continue;
    frames.push(f);
    mappings.push(all[k] ?? null);
  }
  return { frames, mappings, anchors };
}

/** Seconds of film read either side of a window to judge who is in play at its edges and who has played longest. */
export const IN_PLAY_CONTEXT_SEC = 30;

/**
 * Return the overlay boxes from the same frames used to judge who is in play.
 * Frames with no mapping are left out of the in-play map.
 */
export async function loadInPlay(
  repo: Repo,
  run: TrackingRunInfo,
  fromT: number,
  toT: number,
  named: ReadonlySet<number>,
) {
  const window = await loadFieldWindow(repo, run, fromT, toT, IN_PLAY_CONTEXT_SEC);
  if (!window.anchors.length) return { frames: window.frames, inPlay: undefined };
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  const inPlay = inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden: new Set(run.hiddenTracks),
    named,
    sceneCuts: run.sceneCuts,
  });
  const out = new Map<number, Set<number>>();
  const frames: TrackingFrame[] = [];
  for (const [k, f] of window.frames.entries()) {
    if (f.t < fromT || f.t > toT) continue;
    frames.push(f);
    const set = inPlay[k];
    if (set) out.set(f.t, set);
  }
  return { frames, inPlay: out };
}

/** Each run's off-field tracks, while its anchors and hidden tracks stay the same: reading every frame takes seconds. */
const offFieldCache = new Map<string, { key: string; tracks: Set<number> }>();

/**
 * Tracks off the field for naming (`offFieldTracks`): mapped long enough and rarely in play, as the bench and
 * the sideline are. Empty when the film has no field anchors. Reads every frame of the run once per set of
 * anchors.
 */
export async function loadOffField(repo: Repo, run: TrackingRunInfo): Promise<Set<number>> {
  const anchors = (await repo.listFieldAnchors(run.id)).filter((a) => !a.proposed);
  if (!anchors.length) return new Set();
  const key = JSON.stringify([anchors.map((a) => a.id).sort(), [...run.hiddenTracks].sort((a, b) => a - b)]);
  const hit = offFieldCache.get(run.id);
  if (hit?.key === key) return hit.tracks;
  const window = await loadFieldWindow(repo, run, 0, Number.MAX_SAFE_INTEGER);
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  const inPlay = inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden: new Set(run.hiddenTracks),
    sceneCuts: run.sceneCuts,
  });
  const tracks = offFieldTracks(trackInPlay(window.frames, inPlay));
  offFieldCache.set(run.id, { key, tracks });
  return tracks;
}

/** The field the mappings in a window were anchored on (the most used one), WFDF when there is none. */
export function windowField(window: FieldWindow): FieldSpec {
  const uses = new Map<string, number>();
  for (const m of window.mappings) if (m) uses.set(m.anchorId, (uses.get(m.anchorId) ?? 0) + 1);
  const top = [...uses.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const anchor = window.anchors.find((a) => a.id === top);
  return anchor ? anchorField(anchor) : FIELDS.wfdf;
}

/** Steps along each field line, so a line that leaves the picture or bends at the horizon is cut cleanly. */
const LINE_STEPS = 24;

/**
 * The field's lines as they should appear in the frame, normalized, for checking a mapping by eye: if they
 * no longer sit on the painted lines, the drone's motion has drifted and the coach should anchor again.
 */
export function projectFieldLines(mapping: FrameMapping, field: FieldSpec): [Vec2, Vec2][] {
  const toImage = invert(mapping.homography);
  if (!toImage) return [];
  const out: [Vec2, Vec2][] = [];
  // A homography's overall sign is arbitrary: the side the picture's centre is on is the side in front.
  const centre = apply(mapping.homography, [0.5, 0.5]);
  if (!centre) return [];
  const front = Math.sign(toImage[6] * centre[0] + toImage[7] * centre[1] + toImage[8]);
  const inView = ([x, y]: Vec2) => x >= -0.5 && x <= 1.5 && y >= -0.5 && y <= 1.5;
  for (const [a, b] of fieldLines(field)) {
    let prev: Vec2 | null = null;
    for (let s = 0; s <= LINE_STEPS; s++) {
      const f: Vec2 = [a[0] + ((b[0] - a[0]) * s) / LINE_STEPS, a[1] + ((b[1] - a[1]) * s) / LINE_STEPS];
      // Points behind the camera project with a flipped sign: drop them rather than draw across the picture.
      const w = toImage[6] * f[0] + toImage[7] * f[1] + toImage[8];
      const p = w * front > 0 ? apply(toImage, f) : null;
      const cur = p && inView(p) ? p : null;
      if (prev && cur) out.push([round(prev), round(cur)]);
      prev = cur;
    }
  }
  return out;
}

/**
 * Where the mapping puts each of the field's marks in the frame (normalized), for the marks in the picture:
 * "Adjust here" starts an anchor with them placed, so the coach drags only the one that is off its cone.
 */
export function projectLandmarks(mapping: FrameMapping, field: FieldSpec): AnchorPoint[] {
  const toImage = invert(mapping.homography);
  const centre = apply(mapping.homography, [0.5, 0.5]);
  if (!toImage || !centre) return [];
  const front = Math.sign(toImage[6] * centre[0] + toImage[7] * centre[1] + toImage[8]);
  const out: AnchorPoint[] = [];
  for (const l of landmarks(field)) {
    const w = toImage[6] * l.at[0] + toImage[7] * l.at[1] + toImage[8];
    const p = w * front > 0 ? apply(toImage, l.at) : null;
    if (p && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1) out.push({ landmark: l.id, image: round(p) });
  }
  return out;
}

const round = ([x, y]: Vec2): Vec2 => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4];
