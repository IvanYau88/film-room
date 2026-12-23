import { createHash } from "node:crypto";
import type { Repo } from "@/db/repo";
import { anchorField, carryAnchors, DEFAULT_MAX_CARRY_SEC, FIELDS, type FieldAnchor, type FieldSpec, type FrameMapping } from "./field";
import { inPlayByFrame, offFieldTracks, trackInPlay, type InPlayOptions } from "./in-play";
import type { TrackingFrame } from "./schema";
import type { TrackingRunInfo } from "./types";

export interface FieldWindow {
  frames: TrackingFrame[];
  mappings: (FrameMapping | null)[];
  anchors: FieldAnchor[];
}

/**
 * Frames with fromT <= t <= toT (file time) and the field mapping of each. The camera's motion up to the carry
 * limit on either side is read too, so an anchor outside the window still reaches into it.
 */
export async function loadFieldWindow(repo: Repo, run: TrackingRunInfo, fromT: number, toT: number): Promise<FieldWindow> {
  // Proposed anchors (venue matching) count only once the coach accepts them.
  const anchors = (await repo.listFieldAnchors(run.id)).filter((a) => !a.proposed);
  if (!anchors.length) {
    const frames = await repo.trackingFrames(run.id, fromT, toT);
    return { frames, mappings: frames.map(() => null), anchors };
  }
  const padded = await repo.trackingFrames(run.id, Math.max(0, fromT - DEFAULT_MAX_CARRY_SEC), toT + DEFAULT_MAX_CARRY_SEC, [fromT, toT]);
  // Without recorded motion only the frames with boxes are stored, so a hovering drone is the only reading.
  const all = carryAnchors(padded, anchors, { sceneCuts: run.sceneCuts, assumeStill: !run.cameraMotion, wanted: [fromT, toT] });
  const frames: TrackingFrame[] = [];
  const mappings: (FrameMapping | null)[] = [];
  for (const [k, f] of padded.entries()) {
    if (f.t < fromT || f.t > toT) continue;
    frames.push(f);
    mappings.push(all[k] ?? null);
  }
  return { frames, mappings, anchors };
}

/**
 * Who is in play in each of a window's frames (`inPlayByFrame`), judged on the field each frame's anchor
 * maps it to, never counting the tracks the coach hid. `named` and `teams` are passed on as given: with
 * `teams` each side keeps its own seven places.
 */
export function windowInPlay(
  window: FieldWindow,
  run: Pick<TrackingRunInfo, "hiddenTracks" | "sceneCuts">,
  options: Pick<InPlayOptions, "named" | "teams"> = {},
): (Set<number> | null)[] {
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  return inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden: new Set(run.hiddenTracks),
    sceneCuts: run.sceneCuts,
    ...options,
  });
}

/** Seconds of film read either side of a window to judge who is in play at its edges and who has played longest. */
export const IN_PLAY_CONTEXT_SEC = 30;

/**
 * Who is in play in each frame between fromT and toT (file time), by frame time (`inPlayByFrame`). Null when
 * the film has no field anchors yet: nobody can be judged. Frames with no mapping are left out of the map.
 */
export async function loadInPlay(
  repo: Repo,
  run: TrackingRunInfo,
  fromT: number,
  toT: number,
  named: ReadonlySet<number>,
): Promise<Map<number, Set<number>> | null> {
  const anchors = (await repo.listFieldAnchors(run.id)).filter((a) => !a.proposed);
  if (!anchors.length) return null;
  const window = await loadFieldWindow(repo, run, Math.max(0, fromT - IN_PLAY_CONTEXT_SEC), toT + IN_PLAY_CONTEXT_SEC);
  const inPlay = windowInPlay(window, run, { named });
  const out = new Map<number, Set<number>>();
  for (const [k, f] of window.frames.entries()) {
    const set = inPlay[k];
    if (set && f.t >= fromT && f.t <= toT) out.set(f.t, set);
  }
  return out;
}

/**
 * Part of every stored off-field answer's key (`loadOffField`). Bump it whenever the same film could get another
 * answer: how anchors are fitted, carried or blended (`field.ts`), who is in play or off the field (`in-play.ts`).
 * `src/db/packed-frames.test.ts` fails when known answers or any of the limits behind them change without a bump.
 */
export const OFF_FIELD_VERSION = 1;

/** Each run's off-field tracks as last asked for, so a warm server does not ask the database again. */
const offFieldCache = new Map<string, { key: string; tracks: Set<number> }>();

/**
 * Tracks off the field for naming (`offFieldTracks`): mapped long enough and rarely in play, as the bench and
 * the sideline are. Empty when the film has no field anchors. Worked out from the whole film once for each set of
 * anchors and hidden tracks, and stored with the run under a key of them.
 */
export async function loadOffField(repo: Repo, run: TrackingRunInfo): Promise<Set<number>> {
  const anchors = (await repo.listFieldAnchors(run.id)).filter((a) => !a.proposed);
  if (!anchors.length) return new Set();
  const keyOf = (from: FieldAnchor[]) =>
    createHash("sha256").update(JSON.stringify([OFF_FIELD_VERSION, from, [...run.hiddenTracks].sort((a, b) => a - b)])).digest("hex");
  let key = keyOf(anchors);
  const hit = offFieldCache.get(run.id);
  if (hit?.key === key) return hit.tracks;
  const stored = await repo.getOffField(run.id);
  let tracks: Set<number>;
  if (stored.key === key && stored.tracks) tracks = new Set(stored.tracks);
  else {
    const window = await loadFieldWindow(repo, run, 0, Number.MAX_SAFE_INTEGER);
    tracks = offFieldTracks(trackInPlay(window.frames, windowInPlay(window, run)));
    // The coach may have changed the anchors since they were read above: the answer belongs to those it was made with.
    key = keyOf(window.anchors);
    await repo.saveOffField(run.id, key, [...tracks]);
  }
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
