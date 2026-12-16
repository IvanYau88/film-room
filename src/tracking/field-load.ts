import type { Repo } from "@/db/repo";
import { anchorField, carryAnchors, FIELDS, type FieldAnchor, type FieldSpec, type FrameMapping } from "./field";
import {
  chunkKey,
  clearOfAnchors,
  clearPaddedWindow,
  deriveChunks,
  fieldSignature,
  judgingSignature,
  packFeet,
  packMaps,
  paddedWindow,
  runKey,
  timelineScan,
  unpackFeet,
  unpackMaps,
  type FieldChunk,
  type RunTimeline,
  type StoredFieldChunk,
} from "./field-cache";
import { feetInPlay, frameFeet, inPlayByFrame, inPlayFromFeet, offFieldTracks, trackInPlay, type FrameFeet, type InPlayOptions } from "./in-play";
import type { TrackingFrame } from "./schema";
import type { TrackingRunInfo } from "./types";

export interface FieldWindow {
  frames: TrackingFrame[];
  mappings: (FrameMapping | null)[];
  anchors: FieldAnchor[];
}

type FieldRun = Pick<TrackingRunInfo, "id" | "sceneCuts" | "cameraMotion">;

/** Proposed anchors (venue matching) count only once the coach accepts them. */
const accepted = (anchors: FieldAnchor[]) => anchors.filter((a) => !a.proposed);

/**
 * Frames with fromT <= t <= toT (file time) and the field mapping of each, from the run's field chunks
 * (`field-cache.ts`): only the window itself is read. Where they cannot stand in for carrying the anchors
 * again, the window is read the old way (`carryFieldWindow`); the answer is the same either way.
 */
export async function loadFieldWindow(repo: Repo, run: FieldRun, fromT: number, toT: number): Promise<FieldWindow> {
  const [all, known, frames, stored] = await Promise.all([
    repo.listFieldAnchors(run.id),
    storedTimeline(repo, run.id),
    repo.trackingFrames(run.id, fromT, toT),
    repo.fieldChunks(run.id, fromT, toT, "maps"),
  ]);
  const anchors = accepted(all);
  // Nothing maps a frame, so the film around the window has nothing to add.
  if (!anchors.length) return { frames, mappings: frames.map(() => null), anchors };
  const timeline = await runTimeline(repo, run, known);
  const chunks = usable(timeline, anchors, fromT, toT) ? await freshChunks(repo, run, anchors, stored, unpackMaps) : null;
  if (!chunks) return carryFieldWindow(repo, run, fromT, toT, anchors);
  const byTime = mappingsByTime(chunks);
  return { frames, mappings: frames.map((f) => byTime.get(f.t) ?? null), anchors };
}

/**
 * `loadFieldWindow` by carrying the anchors through the window again: frames up to the carry limit on either
 * side are read too, so an anchor outside the window still reaches into it. What a field chunk must agree
 * with, and the way whenever it might not.
 */
export async function carryFieldWindow(repo: Repo, run: FieldRun, fromT: number, toT: number, known?: FieldAnchor[]): Promise<FieldWindow> {
  const [startT, endT] = paddedWindow(fromT, toT);
  const [anchors, padded] = await Promise.all([known ?? repo.listFieldAnchors(run.id).then(accepted), repo.trackingFrames(run.id, startT, endT)]);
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

/** Runs' timelines, which never change: the last few are kept, and a scan under way is shared. */
const timelines = new Map<string, Promise<RunTimeline>>();
const KEEP_TIMELINES = 20;

function remember(runId: string, timeline: Promise<RunTimeline>): Promise<RunTimeline> {
  timelines.set(runId, timeline);
  timeline.catch(() => timelines.delete(runId));
  while (timelines.size > KEEP_TIMELINES) timelines.delete(timelines.keys().next().value!);
  return timeline;
}

/**
 * The run's `RunTimeline` as this server or the database has it, null when neither has one read by this code.
 * Reads no frames.
 */
async function storedTimeline(repo: Repo, runId: string): Promise<RunTimeline | null> {
  const known = timelines.get(runId);
  if (known) return known;
  const stored = await repo.fieldTimeline(runId);
  if (stored?.signature !== fieldSignature()) return null;
  remember(runId, Promise.resolve(stored));
  return stored;
}

/**
 * The run's `RunTimeline`: `known` when there is one (stored at import), and for a run imported before
 * timelines were kept, or read by other code, read from its frames once and stored. Asked for only once a film has anchors, so a film
 * nobody has mapped is never read through.
 */
function runTimeline(repo: Repo, run: FieldRun, known: RunTimeline | null): Promise<RunTimeline> {
  if (known) return Promise.resolve(known);
  const scanning = timelines.get(run.id);
  if (scanning) return scanning;
  return remember(
    run.id,
    (async () => {
      const scan = timelineScan({ sceneCuts: run.sceneCuts, assumeStill: !run.cameraMotion });
      await repo.eachTrackingChunk(run.id, scan.add);
      const timeline = scan.done();
      await repo.saveFieldTimeline(run.id, timeline);
      return timeline;
    })(),
  );
}

/** Whether field chunks give [fromT, toT] the mappings that carrying the anchors through its padded window does. */
function usable(timeline: RunTimeline, anchors: readonly FieldAnchor[], fromT: number, toT: number): boolean {
  return timeline.regular && clearOfAnchors(anchors, ...paddedWindow(fromT, toT));
}

/** Film worked out in one go when field chunks are missing, in whole blocks so the windows after it find theirs stored. */
const FILL_BLOCK_SEC = 300;
const FILL_MAX_SEC = 600;

/** Field chunks worked out during one request, by chunk index: the parts of one answer share them. */
type Made = Map<number, FieldChunk>;

/**
 * One part of the field chunks of `stored`'s chunks, in order: read where the stored one was made from these
 * anchors, worked out and stored where it was not. Chunks no anchor reaches have none. Null when one could not
 * be worked out.
 */
async function freshChunks<T extends Partial<FieldChunk>>(
  repo: Repo,
  run: FieldRun,
  anchors: FieldAnchor[],
  stored: readonly StoredFieldChunk[],
  unpack: (data: Buffer) => T,
  made: Made = new Map(),
): Promise<(T | FieldChunk)[] | null> {
  const wanted = stored.flatMap((row) => {
    const key = chunkKey(anchors, row.startT, row.endT);
    return key === null ? [] : [{ row, fresh: row.key === key && row.data !== null }];
  });
  // Missing chunks are worked out a stretch at a time, each stretch whole blocks of film.
  const missing = wanted.filter(({ row, fresh }) => !fresh && !made.has(row.index)).map(({ row }) => row);
  for (let k = 0; k < missing.length; ) {
    const from = Math.floor(missing[k]!.startT / FILL_BLOCK_SEC) * FILL_BLOCK_SEC;
    let to = from + FILL_BLOCK_SEC;
    for (; k < missing.length && missing[k]!.startT < from + FILL_MAX_SEC; k++) {
      to = Math.max(to, Math.ceil(missing[k]!.endT / FILL_BLOCK_SEC) * FILL_BLOCK_SEC);
    }
    const read = clearPaddedWindow(anchors, from, to);
    const chunks = await repo.trackingChunkFrames(run.id, read[0], read[1]);
    const derived = deriveChunks(chunks, anchors, { sceneCuts: run.sceneCuts, assumeStill: !run.cameraMotion }, read, [from, to]);
    await repo.saveFieldChunks(
      run.id,
      derived.map((c) => ({ index: c.index, key: chunkKey(anchors, c.startT, c.endT)!, maps: packMaps(c), feet: packFeet(c) })),
    );
    for (const c of derived) made.set(c.index, c);
  }
  const out: (T | FieldChunk)[] = [];
  for (const { row, fresh } of wanted) {
    const chunk = fresh ? unpack(row.data!) : made.get(row.index);
    if (!chunk) return null;
    out.push(chunk);
  }
  return out;
}

function mappingsByTime(chunks: readonly Pick<FieldChunk, "times" | "mappings">[]): Map<number, FrameMapping | null> {
  const byTime = new Map<number, FrameMapping | null>();
  for (const c of chunks) for (const [k, m] of c.mappings.entries()) byTime.set(c.times[k]!, m);
  return byTime;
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
 * The film between fromT and toT as judging who is in play needs it: the codes of every frame of the chunks an
 * anchor reaches (null for a frame with no mapping), in time order, with their times. Frames of chunks no anchor
 * reaches are left out: unmapped, they change nobody's answer. Null when field chunks cannot be used.
 */
async function playContext(
  repo: Repo,
  run: FieldRun,
  anchors: FieldAnchor[],
  timeline: RunTimeline,
  fromT: number,
  toT: number,
  stored: readonly StoredFieldChunk[],
  made: Made = new Map(),
): Promise<{ feet: (FrameFeet | null)[]; times: number[] } | null> {
  const chunks = usable(timeline, anchors, fromT, toT) ? await freshChunks(repo, run, anchors, stored, unpackFeet, made) : null;
  if (!chunks) return null;
  const feet: (FrameFeet | null)[] = [];
  const times: number[] = [];
  for (const c of chunks) {
    for (const [k, f] of c.feet.entries()) {
      const t = c.times[k]!;
      if (t < fromT || t > toT) continue;
      feet.push(f);
      times.push(t);
    }
  }
  return { feet, times };
}

/** A window (`loadFieldWindow`) with the film around it that judging who is in play in it takes (`playIn`). */
export interface PlayWindow extends FieldWindow {
  context: (FrameFeet | null)[];
  /** Where each of `frames` is in `context`; -1 for a frame with no field mapping. */
  at: number[];
}

/** The codes of a window read the old way, frame for frame. */
function windowFeet(window: FieldWindow): (FrameFeet | null)[] {
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  return window.frames.map((f, k) => {
    const m = window.mappings[k];
    const field = m && fields.get(m.anchorId);
    return m && field ? frameFeet(f, m, field) : null;
  });
}

/**
 * The frames and mappings between fromT and toT (file time), with `contextSec` of film either side to judge who
 * is in play in them (`playIn`), as `windowInPlay` judges the window widened by `contextSec`. Only the window's
 * own frames are read whole; the film around it comes from its field chunks.
 */
export async function loadPlayWindow(repo: Repo, run: FieldRun, fromT: number, toT: number, contextSec: number): Promise<PlayWindow> {
  const wideFrom = Math.max(0, fromT - contextSec);
  const wideTo = toT + contextSec;
  const [all, known, frames, maps, around] = await Promise.all([
    repo.listFieldAnchors(run.id),
    storedTimeline(repo, run.id),
    repo.trackingFrames(run.id, fromT, toT),
    repo.fieldChunks(run.id, fromT, toT, "maps"),
    repo.fieldChunks(run.id, wideFrom, wideTo, "feet"),
  ]);
  const anchors = accepted(all);
  if (!anchors.length) return { frames, mappings: frames.map(() => null), anchors, context: [], at: frames.map(() => -1) };
  const timeline = await runTimeline(repo, run, known);
  // The mappings must be the ones the wide window gives, so the wide window decides whether chunks can be used.
  const made: Made = new Map();
  const context = await playContext(repo, run, anchors, timeline, wideFrom, wideTo, around, made);
  const chunks = context && (await freshChunks(repo, run, anchors, maps, unpackMaps, made));
  if (!context || !chunks) {
    const wide = await carryFieldWindow(repo, run, wideFrom, wideTo, anchors);
    const first = wide.frames.findIndex((f) => f.t >= fromT);
    const past = wide.frames.findIndex((f) => f.t > toT);
    const lo = first < 0 ? wide.frames.length : first;
    const hi = past < 0 ? wide.frames.length : past;
    return {
      frames: wide.frames.slice(lo, hi),
      mappings: wide.mappings.slice(lo, hi),
      anchors,
      context: windowFeet(wide),
      at: Array.from({ length: hi - lo }, (_, k) => lo + k),
    };
  }
  const byTime = mappingsByTime(chunks);
  const where = new Map<number, number>();
  for (const [k, f] of context.feet.entries()) if (f) where.set(context.times[k]!, k);
  return {
    frames,
    mappings: frames.map((f) => byTime.get(f.t) ?? null),
    anchors,
    context: context.feet,
    at: frames.map((f) => where.get(f.t) ?? -1),
  };
}

/** Who is in play in each frame of a `PlayWindow` (as `windowInPlay`, judged with the film around the window). */
export function playIn(
  window: PlayWindow,
  run: Pick<TrackingRunInfo, "hiddenTracks" | "sceneCuts">,
  options: Pick<InPlayOptions, "named" | "teams"> = {},
): (Set<number> | null)[] {
  const judged = inPlayFromFeet(window.context, { hidden: new Set(run.hiddenTracks), sceneCuts: run.sceneCuts, ...options });
  return window.at.map((k) => (k < 0 ? null : judged[k]!));
}

/**
 * Who is in play in each frame between fromT and toT (file time), by frame time (`inPlayByFrame`), judged with
 * `IN_PLAY_CONTEXT_SEC` of film either side. Null when the film has no field anchors yet: nobody can be judged.
 * Frames with no mapping are left out of the map. Reads no frames, only field chunks.
 */
export async function loadInPlay(
  repo: Repo,
  run: TrackingRunInfo,
  fromT: number,
  toT: number,
  named: ReadonlySet<number>,
): Promise<Map<number, Set<number>> | null> {
  const wideFrom = Math.max(0, fromT - IN_PLAY_CONTEXT_SEC);
  const wideTo = toT + IN_PLAY_CONTEXT_SEC;
  const [all, known, around] = await Promise.all([
    repo.listFieldAnchors(run.id),
    storedTimeline(repo, run.id),
    repo.fieldChunks(run.id, wideFrom, wideTo, "feet"),
  ]);
  const anchors = accepted(all);
  if (!anchors.length) return null;
  const timeline = await runTimeline(repo, run, known);
  const options = { hidden: new Set(run.hiddenTracks), sceneCuts: run.sceneCuts, named };
  const out = new Map<number, Set<number>>();
  const context = await playContext(repo, run, anchors, timeline, wideFrom, wideTo, around);
  if (context) {
    for (const [k, set] of inPlayFromFeet(context.feet, options).entries()) {
      const t = context.times[k]!;
      if (set && t >= fromT && t <= toT) out.set(t, set);
    }
    return out;
  }
  const window = await carryFieldWindow(repo, run, wideFrom, wideTo, anchors);
  const inPlay = windowInPlay(window, run, { named });
  for (const [k, f] of window.frames.entries()) {
    const set = inPlay[k];
    if (set && f.t >= fromT && f.t <= toT) out.set(f.t, set);
  }
  return out;
}

/** Each run's off-field tracks as last asked for, so a warm server does not ask the database again. */
const offFieldCache = new Map<string, { key: string; tracks: Set<number> }>();

/**
 * Tracks off the field for naming (`offFieldTracks`): mapped long enough and rarely in play, as the bench and
 * the sideline are. Empty when the film has no field anchors. The answer is stored with the run under a key of
 * the anchors and hidden tracks it came from, so the film is gone through only when one of them changes, and
 * then from its field chunks.
 */
export async function loadOffField(repo: Repo, run: TrackingRunInfo): Promise<Set<number>> {
  const anchors = accepted(await repo.listFieldAnchors(run.id));
  if (!anchors.length) return new Set();
  const key = runKey(anchors, [[...run.hiddenTracks].sort((a, b) => a - b), judgingSignature()]);
  const hit = offFieldCache.get(run.id);
  if (hit?.key === key) return hit.tracks;
  const [known, stored] = await Promise.all([storedTimeline(repo, run.id), repo.storedOffField(run.id)]);
  let tracks: Set<number>;
  if (stored?.key === key) tracks = new Set(stored.tracks);
  else {
    // The answer is kept on the run's timeline row, so that row is made first for a run imported before it.
    tracks = await offField(repo, run, anchors, await runTimeline(repo, run, known));
    await repo.saveOffField(run.id, key, [...tracks]);
  }
  offFieldCache.set(run.id, { key, tracks });
  return tracks;
}

async function offField(repo: Repo, run: TrackingRunInfo, anchors: FieldAnchor[], timeline: RunTimeline): Promise<Set<number>> {
  const whole = [0, Number.MAX_SAFE_INTEGER] as const;
  const context = await playContext(repo, run, anchors, timeline, ...whole, await repo.fieldChunks(run.id, ...whole, "feet"));
  if (!context) {
    const window = await carryFieldWindow(repo, run, ...whole, anchors);
    return offFieldTracks(trackInPlay(window.frames, windowInPlay(window, run)));
  }
  const inPlay = inPlayFromFeet(context.feet, { hidden: new Set(run.hiddenTracks), sceneCuts: run.sceneCuts });
  return offFieldTracks(
    feetInPlay(
      context.feet.map((f) => f?.ids ?? []),
      inPlay,
    ),
  );
}

/** The field the mappings in a window were anchored on (the most used one), WFDF when there is none. */
export function windowField(window: FieldWindow): FieldSpec {
  const uses = new Map<string, number>();
  for (const m of window.mappings) if (m) uses.set(m.anchorId, (uses.get(m.anchorId) ?? 0) + 1);
  const top = [...uses.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const anchor = window.anchors.find((a) => a.id === top);
  return anchor ? anchorField(anchor) : FIELDS.wfdf;
}
