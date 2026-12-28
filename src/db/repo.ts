import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, not, or, sql } from "drizzle-orm";
import type { Account, AccountRole } from "@/auth/viewer";
import type { FilmGoal } from "@/lib/goals";
import type { Section } from "@/lib/sections";
import { filmName } from "@/lib/film-title";
import { uniqueSlug } from "@/lib/slug";
import type {
  HelperKeyInfo,
  Clip,
  ClipSource,
  ClipStatus,
  ClipMix,
  ClipTag,
  ClipWithFilm,
  Film,
  Player,
  PlayerSummary,
  SummaryContent,
  TeamAccount,
  UnresolvedMention,
} from "@/lib/types";
import { MAX_CLIP_STROKES, type Stroke } from "@/pen/strokes";
import { clipsFingerprint } from "@/summary/fingerprint";
import { carriedHidden, carryNames, sameTracking } from "@/tracking/carry";
import { readChunk, type PreparedRun } from "@/tracking/import";
import { isPacked, packFrames, unpackFrames, type PackedChunk } from "@/tracking/packed-frames";
import { shirtGroups, type ShirtGroupInfo } from "@/tracking/game-setup";
import { planLabel, type TrackEnds, type TrackLabel, type TrackSpan } from "@/tracking/labels";
import { anchorField, checkAnchor, type FieldAnchor, type FieldId, type Mat3, type PitchSize, type VenueMatch } from "@/tracking/field";
import { toFileTime, type AppearanceLinks, type TrackingDiscFlight, type TrackingFrame } from "@/tracking/schema";
import type { ThrowDraft } from "@/tracking/throws";
import type { SavedLog } from "@/tracking/stat-log";
import type { RunSummary, TrackingRequestKind } from "@/tracking/types";

/** A film already has an active helper request of the other kind (Track this film or Fill in this film). */
export class RequestBusyError extends Error {}

/** One venue-matching proposal from the helper, in YouTube time. */
export interface FieldProposal {
  t: number;
  field: FieldId;
  size: PitchSize | null;
  homography: Mat3;
  match: VenueMatch;
}
import type { DetectorCheck } from "@/tracking/detector-checks";
import { HELPER_ONLINE_SEC, MAX_REQUEST_TEXT, REQUEST_STALE_SEC } from "@/tracking/requests";
import {
  HELPER_STAGES,
  type HelperClaim,
  type HelperStage,
  TRACKING_REQUEST_ACTIVE,
  type TrackingRequestInfo,
  type TrackingRunInfo,
} from "@/tracking/types";
import type { Db } from "./connect";
import {
  accounts,
  authRateLimits,
  passwordResets,
  clipPlayers,
  clips,
  clipStrokes,
  fieldAnchors,
  filmSections,
  filmGoals,
  filmStatLogs,
  filmAnalytics,
  detectorChecks,
  films,
  playerSummaries,
  players,
  teamInvite,
  trackingChunks,
  trackingHelper,
  helperKeys,
  trackingRequests,
  trackingRuns,
  trackingUploadChunks,
  trackingUploads,
  trackLabels,
  trackRejections,
  trackingThumbs,
} from "./schema";

type ClipRow = typeof clips.$inferSelect;
type StrokeRow = typeof clipStrokes.$inferSelect;
type FilmRow = typeof films.$inferSelect;
type RunRow = typeof trackingRuns.$inferSelect;
type PlayerRow = typeof players.$inferSelect;
type AccountRow = typeof accounts.$inferSelect;
type RequestRow = typeof trackingRequests.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const toPlayer = (r: PlayerRow): Player => ({
  id: r.id,
  slug: r.slug,
  name: r.name,
  ...(r.team ? { team: r.team } : {}),
  ...(r.number ? { number: r.number } : {}),
});

/** Everything but the password hash, which only `findAccountForSignIn` and `getPasswordHash` return. */
const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  username: r.username,
  role: r.role,
  playerId: r.playerId,
  admin: r.admin,
  sessionVersion: r.sessionVersion,
});

/** A Postgres unique violation, also when wrapped by Drizzle. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Chunks are inserted a few at a time: a 60-minute game is about 360 chunks of 30 to 60 kB. */
const CHUNK_INSERT_BATCH = 20;
/** The stored chunks that overlap fromT to toT (file time). */
const chunksBetween = (fromT: number, toT: number) => and(gt(trackingChunks.endT, fromT), lte(trackingChunks.startT, toT))!;
/** Thumbnails are a few KB each. */
const THUMB_INSERT_BATCH = 200;

/** A browser upload not finished within this long is discarded when the next one starts. */
const UPLOAD_TTL_HOURS = 24;

/** What the run's info needs from `tracks` and `header`, stored as `tracking_runs.summary`. */
export function runSummary(tracks: TrackEnds[], header: Record<string, unknown>): RunSummary {
  let first = Infinity;
  let last = -Infinity;
  let offField = 0;
  for (const t of tracks) {
    if (t.firstT < first) first = t.firstT;
    if (t.lastT > last) last = t.lastT;
    if (t.offField) offField++;
  }
  const pipeline = header.pipeline as { camera_motion?: unknown; appearance?: { method?: unknown; links?: AppearanceLinks } } | undefined;
  return {
    trackedSpan: tracks.length ? [first, last] : [0, 0],
    trackCount: tracks.length,
    offFieldTracks: offField,
    throwCount: discFlights(header).length,
    discTracked: header.disc !== undefined,
    cameraMotion: pipeline?.camera_motion !== undefined,
    appearanceMethod: (pipeline?.appearance?.method as string | undefined) ?? null,
    appearanceLinks: pipeline?.appearance?.links ?? null,
  };
}

/** The run's columns that its info reads: everything but the big `tracks` and `header`. */
const runInfoColumns = {
  id: trackingRuns.id,
  jobId: trackingRuns.jobId,
  sourceName: trackingRuns.sourceName,
  youtubeOffsetSec: trackingRuns.youtubeOffsetSec,
  width: trackingRuns.width,
  height: trackingRuns.height,
  processFps: trackingRuns.processFps,
  durationSec: trackingRuns.durationSec,
  sceneCuts: trackingRuns.sceneCuts,
  hiddenTracks: trackingRuns.hiddenTracks,
  opponentTracks: trackingRuns.opponentTracks,
  summary: trackingRuns.summary,
  importedAt: trackingRuns.importedAt,
};
type RunInfoRow = Pick<RunRow, keyof typeof runInfoColumns>;

const toRunInfo = (r: RunInfoRow, summary: RunSummary): TrackingRunInfo => ({
  id: r.id,
  jobId: r.jobId,
  sourceName: r.sourceName,
  youtubeOffsetSec: r.youtubeOffsetSec,
  width: r.width,
  height: r.height,
  processFps: r.processFps,
  durationSec: r.durationSec,
  sceneCuts: r.sceneCuts,
  hiddenTracks: r.hiddenTracks,
  opponentTracks: r.opponentTracks,
  ...summary,
  importedAt: r.importedAt.toISOString(),
});

/**
 * A run's `tracks` and `header` never change after import (a new upload is a new row), so a warm server keeps
 * the last few instead of reading megabytes of JSON on every request.
 */
const RUN_CACHE_SIZE = 10;
const tracksCache = new Map<string, Promise<TrackEnds[]>>();
const headerCache = new Map<string, Promise<Record<string, unknown>>>();
const flightsCache = new Map<string, Promise<TrackingDiscFlight[]>>();
const shirtsCache = new Map<string, Promise<ShirtGroupInfo[]>>();
const spansCache = new Map<string, Promise<TrackSpan[]>>();
/** Spans are small, and the film list asks for every film's. */
const SPANS_CACHE_SIZE = 100;
type ChunkWindow = { index: number; startT: number; endT: number };
const windowsCache = new Map<string, Promise<ChunkWindow[]>>();
/**
 * Packed chunks as stored, by run and index: while a film plays, each request reads nearly the same minutes of camera
 * motion as the one before. A stored chunk never changes, and a new import is a new run.
 */
type PackedParts = { motion: Buffer | null; boxes: Buffer | null };
const partsCache = new Map<string, PackedParts>();
/** About four hours of film, some 25 MB. */
const PARTS_CACHE_SIZE = 1500;

function cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>, keep = RUN_CACHE_SIZE): Promise<T> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const value = load();
  cache.set(key, value);
  value.catch(() => {
    // Dropped and loaded again in the meantime: the newer load stays.
    if (cache.get(key) === value) cache.delete(key);
  });
  while (cache.size > keep) cache.delete(cache.keys().next().value!);
  return value;
}

const toRequestInfo = (r: RequestRow): TrackingRequestInfo => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  includeThrows: r.includeThrows,
  progress: r.progress,
  message: r.message,
  error: r.error,
  stalled: (HELPER_STAGES as readonly string[]).includes(r.status) && Date.now() - r.updatedAt.getTime() > REQUEST_STALE_SEC * 1000,
  createdAt: r.createdAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null,
});

const requestIsActive = inArray(trackingRequests.status, [...TRACKING_REQUEST_ACTIVE]);

/** A finished request speaks for the run it delivered, so it goes when that run is replaced or removed another way. */
async function dropFinishedRequest(tx: Tx, filmId: string): Promise<void> {
  await tx.delete(trackingRequests).where(and(eq(trackingRequests.filmId, filmId), not(requestIsActive)));
}

/**
 * Replace a film's run (and its labels) with a checked result, inside the caller's transaction. When the result is
 * the very tracking the film already has (same job, same tracks: a re-tagged copy of it), the coach's work moves
 * to the new run instead of going with the old one: names, "Find all" answers, hidden marks (with the
 * tracker's off-field suggestions following the new tags), thrower and receiver picks, drafted throws and the sync offset.
 */
async function insertRun(tx: Tx, filmId: string, run: PreparedRun): Promise<TrackingRunInfo> {
  const [old] = await tx.select().from(trackingRuns).where(eq(trackingRuns.filmId, filmId)).for("update");
  const carry = old && sameTracking(old, run) ? old : null;
  const labels = carry ? await tx.select().from(trackLabels).where(eq(trackLabels.runId, carry.id)) : [];
  const rejections = carry ? await tx.select().from(trackRejections).where(eq(trackRejections.runId, carry.id)) : [];
  // Another tracking of the same film: names, "Not them" answers "Not a player" and opponent marks follow the boxes.
  const moved = old && !carry ? await moveCoachWork(tx, old, run) : null;
  // Field anchors are in file time and map the picture, not the boxes: they stay valid for any tracking of
  // the same video (a new upload of looks, or a re-track with other settings).
  const anchors = old && videoSha(old.header) && videoSha(old.header) === videoSha(run.header)
    ? await tx.select().from(fieldAnchors).where(eq(fieldAnchors.runId, old.id))
    : [];
  await tx.delete(trackingRuns).where(eq(trackingRuns.filmId, filmId));
  const { chunks, thumbs, ...fields } = run;
  const kept = carry
    ? {
        youtubeOffsetSec: carry.youtubeOffsetSec,
        draftedFlights: carry.draftedFlights,
        throwerPicks: carry.throwerPicks,
        receiverPicks: carry.receiverPicks,
        hiddenTracks: carriedHidden(carry.hiddenTracks, carry.tracks, run.hiddenTracks),
        opponentTracks: carry.opponentTracks,
        nameChecks: carry.nameChecks,
        // Number reads the coach added after import: the same tracking has the same track ids.
        jerseyVotes: carry.jerseyVotes,
      }
    : {};
  const hidden = moved
    ? {
        hiddenTracks: [...new Set([...run.hiddenTracks, ...moved.hidden])].sort((a, b) => a - b),
        opponentTracks: [...new Set(moved.opponents)].sort((a, b) => a - b),
        nameChecks: moved.nameChecks,
        jerseyVotes: moved.jerseyVotes,
      }
    : {};
  const summary = runSummary(fields.tracks, fields.header);
  const [row] = await tx
    .insert(trackingRuns)
    .values({ filmId, ...fields, ...kept, ...hidden, summary })
    .returning(runInfoColumns);
  if (moved?.labels.length) {
    await tx.insert(trackLabels).values(moved.labels.map((l) => ({ runId: row!.id, ...l })));
  }
  if (anchors.length) {
    await tx.insert(fieldAnchors).values(
      anchors.map((a) => ({
        runId: row!.id,
        t: a.t,
        field: a.field,
        points: a.points,
        size: a.size,
        traces: a.traces,
        homography: a.homography,
        proposed: a.proposed,
        match: a.match,
        createdAt: a.createdAt,
      })),
    );
  }
  if (moved?.rejections.length) {
    await tx.insert(trackRejections).values(moved.rejections.map((r) => ({ runId: row!.id, ...r })));
  }
  if (labels.length) {
    await tx
      .insert(trackLabels)
      .values(labels.map((l) => ({ runId: row!.id, trackId: l.trackId, playerId: l.playerId, startT: l.startT, endT: l.endT, createdAt: l.createdAt })));
  }
  if (rejections.length) {
    await tx
      .insert(trackRejections)
      .values(rejections.map((r) => ({ runId: row!.id, trackId: r.trackId, playerId: r.playerId, createdAt: r.createdAt })));
  }
  for (let i = 0; i < thumbs.length; i += THUMB_INSERT_BATCH) {
    await tx
      .insert(trackingThumbs)
      .values(thumbs.slice(i, i + THUMB_INSERT_BATCH).map((t) => ({ runId: row!.id, trackId: t.trackId, data: t.data })));
  }
  for (let i = 0; i < chunks.length; i += CHUNK_INSERT_BATCH) {
    await tx.insert(trackingChunks).values(
      chunks.slice(i, i + CHUNK_INSERT_BATCH).map((c) => ({
        runId: row!.id,
        index: c.index,
        startT: c.startT,
        endT: c.endT,
        data: c.data,
        motion: c.motion,
        boxes: c.boxes,
      })),
    );
  }
  const info = toRunInfo(row!, summary);
  return moved ? { ...info, carriedNames: { carried: moved.labels.length, unmatched: moved.unmatched } } : info;
}

/**
 * The coach's names, answers and hidden marks on the film's earlier tracking, moved to the new one by where
 * the boxes overlap (`carryNames`). Read before the old run is deleted.
 */
const videoSha = (header: Record<string, unknown>): string | undefined =>
  (header.video as { sha256?: string } | undefined)?.sha256;

async function moveCoachWork(tx: Tx, old: typeof trackingRuns.$inferSelect, run: PreparedRun) {
  const [labels, rejections] = await Promise.all([
    tx.select().from(trackLabels).where(eq(trackLabels.runId, old.id)),
    tx.select().from(trackRejections).where(eq(trackRejections.runId, old.id)),
  ]);
  const wasTagged = new Set(old.tracks.filter((t) => t.offField).map((t) => t.trackId));
  const coachHidden = old.hiddenTracks.filter((id) => !wasTagged.has(id));
  const votes = Object.entries(old.jerseyVotes ?? {});
  if (!labels.length && !rejections.length && !coachHidden.length && !old.opponentTracks.length && !old.nameChecks.length && !votes.length)
    return null;
  const chunks = await tx
    .select({ data: trackingChunks.data })
    .from(trackingChunks)
    .where(eq(trackingChunks.runId, old.id))
    .orderBy(asc(trackingChunks.index));
  const oldFrames = chunks.flatMap((c) => readChunk(c.data));
  const newFrames = [...run.chunks].sort((a, b) => a.index - b.index).flatMap((c) => readChunk(c.data));
  const out = carryNames(oldFrames, newFrames, labels);
  const seen = new Set<string>();
  const moved = rejections.flatMap((r) => {
    const trackId = out.trackMap.get(r.trackId);
    const key = `${trackId}:${r.playerId}`;
    if (trackId === undefined || seen.has(key)) return [];
    seen.add(key);
    return [{ trackId, playerId: r.playerId, createdAt: r.createdAt }];
  });
  const hidden = coachHidden.flatMap((id) => {
    const to = out.trackMap.get(id);
    return to === undefined ? [] : [to];
  });
  const opponents = old.opponentTracks.flatMap((id) => {
    const to = out.trackMap.get(id);
    return to === undefined ? [] : [to];
  });
  const nameChecks = old.nameChecks.flatMap((c) => {
    const to = out.trackMap.get(c.trackId);
    return to === undefined ? [] : [{ trackId: to, playerId: c.playerId }];
  });
  // Number reads added after import follow the boxes too; old tracks that became one new track add up.
  const jerseyVotes: Record<string, Record<string, number>> = {};
  for (const [id, reads] of votes) {
    const to = out.trackMap.get(Number(id));
    if (to === undefined) continue;
    const into = (jerseyVotes[String(to)] ??= {});
    for (const [number, n] of Object.entries(reads)) into[number] = (into[number] ?? 0) + n;
  }
  return { labels: out.labels, rejections: moved, hidden, opponents, nameChecks, jerseyVotes, unmatched: out.unmatched.length };
}

/** Name (or clear) one track over a file-time range, inside the caller's transaction; overlapped labels give way. */
async function labelTrack(
  tx: Tx,
  runId: string,
  trackId: number,
  range: { startT: number; endT: number },
  playerId: string | null,
): Promise<void> {
  const existing = await tx
    .select()
    .from(trackLabels)
    .where(and(eq(trackLabels.runId, runId), eq(trackLabels.trackId, trackId)));
  const change = planLabel(existing, range, playerId);
  if (change.remove.length) await tx.delete(trackLabels).where(inArray(trackLabels.id, change.remove));
  for (const u of change.update) {
    await tx.update(trackLabels).set({ startT: u.startT, endT: u.endT }).where(eq(trackLabels.id, u.id));
  }
  if (change.add.length) await tx.insert(trackLabels).values(change.add.map((a) => ({ runId, trackId, ...a })));
}

/** The run's disc flights, when the job found the disc (they live in the stored header). */
function discFlights(header: Record<string, unknown>): TrackingDiscFlight[] {
  return (header.disc as { flights?: TrackingDiscFlight[] } | undefined)?.flights ?? [];
}

export interface NewClip {
  startSec: number;
  endSec: number;
  tag: ClipTag;
  note?: string;
  coachNote?: string;
  status?: ClipStatus;
  source?: ClipSource;
  transcript?: string | null;
  unresolved?: UnresolvedMention[];
  playerIds?: string[];
}

export type ClipPatch = Partial<Omit<NewClip, "source">>;

const toFilm = (r: FilmRow): Film => ({
  id: r.id,
  title: r.title,
  youtubeId: r.youtubeId,
  filmedOn: r.filmedOn,
  durationSec: r.durationSec,
  ...(r.teams.length ? { teams: r.teams } : {}),
});

const toStroke = (r: StrokeRow): Stroke => ({
  id: r.id,
  tool: r.tool,
  color: r.color,
  atSec: r.atSec,
  frozen: r.frozen,
  points: r.points,
});

/** What saving a stroke did. */
export type SaveStrokeResult = "saved" | "no-clip" | "full" | "taken";

const toClip = (r: ClipRow, playerIds: string[]): Clip => ({
  id: r.id,
  filmId: r.filmId,
  startSec: r.startSec,
  endSec: r.endSec,
  tag: r.tag,
  note: r.note,
  coachNote: r.coachNote,
  status: r.status,
  source: r.source,
  transcript: r.transcript,
  unresolved: r.unresolved,
  playerIds,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export function createRepo(db: Db) {
  /** Pack and store chunks of a run imported before chunks were packed (or packed by older code), a few at a time. */
  async function packChunks(runId: string, indexes: number[]): Promise<Map<number, PackedChunk>> {
    const out = new Map<number, PackedChunk>();
    for (let i = 0; i < indexes.length; i += CHUNK_INSERT_BATCH) {
      const rows = await db
        // The scripts in `scripts/eval/` read the live database in read-only transactions: nothing is stored there.
        .select({ index: trackingChunks.index, data: trackingChunks.data, readOnly: sql<boolean>`current_setting('transaction_read_only') = 'on'` })
        .from(trackingChunks)
        .where(and(eq(trackingChunks.runId, runId), inArray(trackingChunks.index, indexes.slice(i, i + CHUNK_INSERT_BATCH))));
      if (!rows.length) continue;
      const packed = rows.map((r) => [r.index, packFrames(readChunk(r.data))] as const);
      for (const [index, chunk] of packed) out.set(index, chunk);
      if (rows[0]!.readOnly) continue;
      const list = packed.map(([index, c]) => sql`(${index}::integer, ${c.motion}::bytea, ${c.boxes}::bytea)`);
      await db.execute(sql`
        update ${trackingChunks} set motion = made.motion, boxes = made.boxes
        from (values ${sql.join(list, sql`, `)}) as made (idx, motion, boxes)
        where ${trackingChunks.runId} = ${runId} and ${trackingChunks.index} = made.idx`);
    }
    return out;
  }

  /** Work out and store the summary of a run imported before `tracking_runs.summary` existed. */
  async function fillSummary(runId: string): Promise<RunSummary> {
    const [row] = await db
      .select({ tracks: trackingRuns.tracks, header: trackingRuns.header })
      .from(trackingRuns)
      .where(eq(trackingRuns.id, runId));
    const summary = runSummary(row?.tracks ?? [], row?.header ?? {});
    await db.update(trackingRuns).set({ summary }).where(eq(trackingRuns.id, runId));
    return summary;
  }

  async function withPlayers(rows: ClipRow[]): Promise<Clip[]> {
    if (rows.length === 0) return [];
    const links = await db
      .select()
      .from(clipPlayers)
      .where(inArray(clipPlayers.clipId, rows.map((r) => r.id)));
    const byClip = new Map<string, string[]>();
    for (const l of links) byClip.set(l.clipId, [...(byClip.get(l.clipId) ?? []), l.playerId]);
    return rows.map((r) => toClip(r, byClip.get(r.id) ?? []));
  }

  /** Inside the clip's own transaction, so a failed save never leaves a clip without its players. */
  async function setClipPlayers(tx: Tx, clipId: string, playerIds: string[]) {
    await tx.delete(clipPlayers).where(eq(clipPlayers.clipId, clipId));
    // A screen opened before a player was taken off the roster still sends them: they are left out.
    const onRoster = await tx.select({ id: players.id }).from(players).where(inArray(players.id, playerIds));
    if (onRoster.length) await tx.insert(clipPlayers).values(onRoster.map((p) => ({ clipId, playerId: p.id })));
  }

  const repo = {
    // ---- roster ----
    async listPlayers(): Promise<Player[]> {
      const rows = await db.select().from(players).orderBy(asc(sql`lower(${players.name})`));
      return rows.map(toPlayer);
    },

    async getPlayer(id: string): Promise<Player | null> {
      const [row] = await db.select().from(players).where(eq(players.id, id));
      return row ? toPlayer(row) : null;
    },

    async getPlayerBySlug(slug: string): Promise<Player | null> {
      const [row] = await db.select().from(players).where(eq(players.slug, slug));
      return row ? toPlayer(row) : null;
    },

    /** Rename a player. Names are unique regardless of case. */
    async renamePlayer(id: string, name: string): Promise<Player | null> {
      const [row] = await db.update(players).set({ name: name.trim() }).where(eq(players.id, id)).returning();
      return row ? toPlayer(row) : null;
    },

    /** Set or clear a player's jersey number. */
    async setPlayerNumber(id: string, number: string | null): Promise<Player | null> {
      const [row] = await db.update(players).set({ number }).where(eq(players.id, id)).returning();
      return row ? toPlayer(row) : null;
    },

    async acceptedClipCounts(): Promise<Record<string, number>> {
      const rows = await db
        .select({ playerId: clipPlayers.playerId, n: count() })
        .from(clipPlayers)
        .innerJoin(clips, eq(clips.id, clipPlayers.clipId))
        .where(eq(clips.status, "accepted"))
        .groupBy(clipPlayers.playerId);
      return Object.fromEntries(rows.map((r) => [r.playerId, r.n]));
    },

    /**
     * Per player, their accepted clips by kind and the day of the latest film they have one in: the day the film
     * shows (`filmName`), which a dated title like "11 9 practice" sets rather than the day it was added.
     */
    async acceptedClipMix(): Promise<Record<string, ClipMix>> {
      const rows = await db
        .select({ playerId: clipPlayers.playerId, tag: clips.tag, title: films.title, filmedOn: films.filmedOn, n: count() })
        .from(clipPlayers)
        .innerJoin(clips, eq(clips.id, clipPlayers.clipId))
        .innerJoin(films, eq(films.id, clips.filmId))
        .where(eq(clips.status, "accepted"))
        .groupBy(clipPlayers.playerId, clips.tag, films.id, films.title, films.filmedOn);
      const out: Record<string, ClipMix> = {};
      for (const r of rows) {
        const m = (out[r.playerId] ??= { total: 0, positive: 0, negative: 0, coaching: 0, lastFilmedOn: null });
        m.total += r.n;
        if (r.tag === "positive" || r.tag === "negative" || r.tag === "coaching") m[r.tag] += r.n;
        const day = filmName(r.title, r.filmedOn).playedOn;
        if (!m.lastFilmedOn || day > m.lastFilmedOn) m.lastFilmedOn = day;
      }
      return out;
    },

    /** Add a player to our team, or to another team by name (an opponent the coach names on film). */
    async createPlayer(name: string, team = ""): Promise<Player> {
      const taken = new Set((await db.select({ slug: players.slug }).from(players)).map((r) => r.slug));
      const slugBase = team ? `${team} ${name}` : name;
      const [row] = await db
        .insert(players)
        .values({ name: name.trim(), team: team.trim(), slug: uniqueSlug(slugBase, taken) })
        .returning();
      return toPlayer(row!);
    },

    async deletePlayer(id: string): Promise<boolean> {
      const rows = await db.delete(players).where(eq(players.id, id)).returning({ id: players.id });
      return rows.length > 0;
    },

    // ---- films ----
    /** Every film, with its accepted clips and the drafts (pending clips) still waiting for the coach. */
    async listFilms(): Promise<Array<Film & { clipCount: number; pendingCount: number; createdAt: string }>> {
      const counts = await db
        .select({ filmId: clips.filmId, status: clips.status, n: count() })
        .from(clips)
        .groupBy(clips.filmId, clips.status);
      const n = (filmId: string, status: ClipStatus) => counts.find((c) => c.filmId === filmId && c.status === status)?.n ?? 0;
      const rows = await db.select().from(films).orderBy(desc(films.filmedOn), desc(films.createdAt));
      return rows.map((r) => ({ ...toFilm(r), clipCount: n(r.id, "accepted"), pendingCount: n(r.id, "pending"), createdAt: r.createdAt.toISOString() }));
    },

    async getFilm(id: string): Promise<Film | null> {
      const [row] = await db.select().from(films).where(eq(films.id, id));
      return row ? toFilm(row) : null;
    },

    async createFilm(data: { title: string; youtubeId: string; filmedOn: string }, startSec = 0): Promise<Film> {
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(films).values(data).returning();
        if (startSec > 0) {
          await tx.insert(filmAnalytics).values({
            filmId: row!.id, revision: 1,
            review: { start: startSec, season: data.filmedOn.slice(0,4), lightAttacks: "unknown", edits: [] },
          });
        }
        return toFilm(row!);
      });
    },

    async updateFilm(
      id: string,
      patch: Partial<{ title: string; filmedOn: string; durationSec: number; teams: string[] }>,
    ): Promise<Film | null> {
      if (Object.keys(patch).length === 0) return repo.getFilm(id);
      const [row] = await db.update(films).set(patch).where(eq(films.id, id)).returning();
      return row ? toFilm(row) : null;
    },

    async deleteFilm(id: string): Promise<boolean> {
      const rows = await db.delete(films).where(eq(films.id, id)).returning({ id: films.id });
      return rows.length > 0;
    },

    // ---- clips ----
    async listFilmClips(filmId: string): Promise<Clip[]> {
      const rows = await db.select().from(clips).where(eq(clips.filmId, filmId)).orderBy(asc(clips.startSec), asc(clips.createdAt));
      return withPlayers(rows);
    },

    async getClip(id: string): Promise<Clip | null> {
      const [row] = await db.select().from(clips).where(eq(clips.id, id));
      return row ? (await withPlayers([row]))[0]! : null;
    },

    async createClip(filmId: string, data: NewClip): Promise<Clip> {
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(clips)
          .values({
            filmId,
            startSec: data.startSec,
            endSec: data.endSec,
            tag: data.tag,
            note: data.note ?? "",
            coachNote: data.coachNote ?? "",
            status: data.status ?? "accepted",
            source: data.source ?? "manual",
            transcript: data.transcript ?? null,
            unresolved: data.unresolved ?? [],
          })
          .returning({ id: clips.id });
        await setClipPlayers(tx, row!.id, data.playerIds ?? []);
        return row!.id;
      });
      return (await repo.getClip(id))!;
    },

    async updateClip(id: string, patch: ClipPatch): Promise<Clip | null> {
      const { playerIds, ...fields } = patch;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .update(clips)
          .set({ ...fields, updatedAt: new Date() })
          .where(eq(clips.id, id))
          .returning({ id: clips.id });
        if (row && playerIds) await setClipPlayers(tx, id, playerIds);
      });
      return repo.getClip(id);
    },

    async deleteClip(id: string): Promise<boolean> {
      const rows = await db.delete(clips).where(eq(clips.id, id)).returning({ id: clips.id });
      return rows.length > 0;
    },

    // ---- strokes (the pen layer) ----
    /** A clip's strokes in the order drawn. Loaded on their own, so clip lists stay small. */
    async listStrokes(clipId: string): Promise<Stroke[]> {
      const rows = await db
        .select()
        .from(clipStrokes)
        .where(eq(clipStrokes.clipId, clipId))
        .orderBy(asc(clipStrokes.createdAt), asc(clipStrokes.id));
      return rows.map(toStroke);
    },

    /**
     * Store a stroke on a clip. Saving the same stroke again is a no-op; a stroke id already used on
     * another clip is refused ("taken"), as is a stroke past the clip's limit ("full").
     */
    async saveStroke(clipId: string, stroke: Stroke): Promise<SaveStrokeResult> {
      return db.transaction(async (tx) => {
        // Locks the clip row, so two saves at once cannot both squeeze under the limit.
        const [clip] = await tx.select({ id: clips.id }).from(clips).where(eq(clips.id, clipId)).for("update");
        if (!clip) return "no-clip";
        const [existing] = await tx.select({ clipId: clipStrokes.clipId }).from(clipStrokes).where(eq(clipStrokes.id, stroke.id));
        if (existing) return existing.clipId === clipId ? "saved" : "taken";
        const [total] = await tx.select({ n: count() }).from(clipStrokes).where(eq(clipStrokes.clipId, clipId));
        if ((total?.n ?? 0) >= MAX_CLIP_STROKES) return "full";
        await tx.insert(clipStrokes).values({ ...stroke, clipId });
        return "saved";
      });
    },

    /** Remove one stroke (undo); false when the clip has no such stroke. */
    async deleteStroke(clipId: string, strokeId: string): Promise<boolean> {
      const rows = await db
        .delete(clipStrokes)
        .where(and(eq(clipStrokes.id, strokeId), eq(clipStrokes.clipId, clipId)))
        .returning({ id: clipStrokes.id });
      return rows.length > 0;
    },

    /** Remove every stroke on a clip; false when there is no such clip. */
    async clearStrokes(clipId: string): Promise<boolean> {
      const [clip] = await db.select({ id: clips.id }).from(clips).where(eq(clips.id, clipId));
      if (!clip) return false;
      await db.delete(clipStrokes).where(eq(clipStrokes.clipId, clipId));
      return true;
    },

    async latestClip(filmId: string, opts?: { voiceOnly?: boolean }): Promise<Clip | null> {
      const [row] = await db
        .select()
        .from(clips)
        .where(and(eq(clips.filmId, filmId), opts?.voiceOnly ? eq(clips.source, "voice") : undefined))
        .orderBy(desc(clips.createdAt))
        .limit(1);
      return row ? (await withPlayers([row]))[0]! : null;
    },

    /** Accepted clips of a player across films, newest film first, each film in playback order. */
    async listPlayerClips(playerId: string): Promise<ClipWithFilm[]> {
      const rows = await db
        .select({ clip: clips, film: films })
        .from(clipPlayers)
        .innerJoin(clips, eq(clips.id, clipPlayers.clipId))
        .innerJoin(films, eq(films.id, clips.filmId))
        .where(and(eq(clipPlayers.playerId, playerId), eq(clips.status, "accepted")))
        .orderBy(desc(films.filmedOn), desc(films.createdAt), asc(clips.startSec));
      const withIds = await withPlayers(rows.map((r) => r.clip));
      return withIds.map((clip, i) => ({ ...clip, film: toFilm(rows[i]!.film) }));
    },

    // ---- tracking (coach-only; nothing a player sees reads these) ----
    /**
     * Store a checked result for a film, replacing any earlier run and its labels, unless it is the same tracking
     * again (see `insertRun`), which keeps the coach's work. The film's finished "Track this film" request goes
     * too: its result is no longer the film's run.
     */
    async saveTrackingRun(filmId: string, run: PreparedRun): Promise<TrackingRunInfo> {
      return db.transaction(async (tx) => {
        await dropFinishedRequest(tx, filmId);
        return insertRun(tx, filmId, run);
      });
    },

    async getTrackingRun(filmId: string): Promise<TrackingRunInfo | null> {
      const [row] = await db.select(runInfoColumns).from(trackingRuns).where(eq(trackingRuns.filmId, filmId));
      return row ? toRunInfo(row, row.summary ?? (await fillSummary(row.id))) : null;
    },

    /** Every tracked film's run. */
    async listTrackingRuns(): Promise<{ filmId: string; run: TrackingRunInfo }[]> {
      const rows = await db.select({ ...runInfoColumns, filmId: trackingRuns.filmId }).from(trackingRuns);
      return Promise.all(rows.map(async (row) => ({ filmId: row.filmId, run: toRunInfo(row, row.summary ?? (await fillSummary(row.id))) })));
    },

    /** The worker's header as stored with the run (`tracking_runs.header`). */
    async getTrackingHeader(runId: string): Promise<Record<string, unknown>> {
      return cached(headerCache, runId, async () => {
        const [row] = await db.select({ header: trackingRuns.header }).from(trackingRuns).where(eq(trackingRuns.id, runId));
        return row?.header ?? {};
      });
    },

    /** The two shirt groups (`shirtGroups`), without loading the header, which holds every track's looks. */
    async getShirtGroups(runId: string): Promise<ShirtGroupInfo[]> {
      return cached(shirtsCache, runId, async () => {
        const [row] = await db
          .select({ teams: sql<unknown[]>`jsonb_path_query_array(${trackingRuns.header}, '$.tracks[*].team')` })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId));
        return shirtGroups({ tracks: (row?.teams ?? []).map((team) => ({ team })) });
      });
    },

    /** Each track's times and shirt, in the order of `getTrackEnds` but without its looks (a megabyte on a 30-minute film). */
    async getTrackSpans(runId: string): Promise<TrackSpan[]> {
      return cached(spansCache, runId, async () => {
        const [row] = await db
          .select({
            spans: sql<TrackSpan[] | null>`(
              select jsonb_agg(jsonb_build_object('trackId', t->'trackId', 'firstT', t->'firstT', 'lastT', t->'lastT', 'team', t->'team') order by n)
              from jsonb_array_elements(${trackingRuns.tracks}) with ordinality as e(t, n))`,
          })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId));
        return row?.spans ?? [];
      }, SPANS_CACHE_SIZE);
    },

    async getTrackEnds(runId: string): Promise<TrackEnds[]> {
      return cached(tracksCache, runId, async () => {
        const [row] = await db.select({ tracks: trackingRuns.tracks }).from(trackingRuns).where(eq(trackingRuns.id, runId));
        return row?.tracks ?? [];
      });
    },

    /** Jersey number reads added after import (`tracking_runs.jersey_votes`), track id -> number -> reads. */
    async getJerseyVotes(runId: string): Promise<Record<string, Record<string, number>>> {
      const [row] = await db.select({ votes: trackingRuns.jerseyVotes }).from(trackingRuns).where(eq(trackingRuns.id, runId));
      return row?.votes ?? {};
    },

    /** Store number reads for tracks, replacing what those tracks had; `replace` drops every other track's too. */
    async setJerseyVotes(runId: string, votes: Record<string, Record<string, number>>, replace: boolean): Promise<number> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ votes: trackingRuns.jerseyVotes })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return 0;
        const next = Object.fromEntries(
          Object.entries({ ...(replace ? {} : row.votes), ...votes }).filter(([, v]) => Object.keys(v).length > 0),
        );
        await tx.update(trackingRuns).set({ jerseyVotes: next }).where(eq(trackingRuns.id, runId));
        return Object.keys(next).length;
      });
    },

    /** A track's thumbnail strip (JPEG), if the worker sent one. */
    async getTrackThumb(runId: string, trackId: number): Promise<Buffer | null> {
      const [row] = await db
        .select({ data: trackingThumbs.data })
        .from(trackingThumbs)
        .where(and(eq(trackingThumbs.runId, runId), eq(trackingThumbs.trackId, trackId)));
      return row?.data ?? null;
    },

    /** Tracks the coach said are not a player ("Find all"), as player id -> track ids. */
    async listTrackRejections(runId: string): Promise<Map<string, Set<number>>> {
      const rows = await db
        .select({ trackId: trackRejections.trackId, playerId: trackRejections.playerId })
        .from(trackRejections)
        .where(eq(trackRejections.runId, runId));
      const out = new Map<string, Set<number>>();
      for (const r of rows) out.set(r.playerId, (out.get(r.playerId) ?? new Set()).add(r.trackId));
      return out;
    },

    /**
     * The coach's answers in "Find all" for one player: name the accepted tracks (whole tracks) and remember
     * the rejected ones. Names already on an accepted track give way, as when naming it by hand.
     */
    async applyFindAll(
      runId: string,
      playerId: string,
      accept: Array<{ trackId: number; startT: number; endT: number }>,
      reject: number[],
    ): Promise<void> {
      await db.transaction(async (tx) => {
        for (const a of accept) await labelTrack(tx, runId, a.trackId, { startT: a.startT, endT: a.endT }, playerId);
        if (reject.length) {
          await tx
            .insert(trackRejections)
            .values(reject.map((trackId) => ({ runId, trackId, playerId })))
            .onConflictDoNothing();
        }
      });
    },

    /** "Name everyone here": name each track (whole track) and remember the turned-down names, together. */
    async applyMoment(
      runId: string,
      names: Array<{ trackId: number; playerId: string; startT: number; endT: number }>,
      notThem: Array<{ trackId: number; playerId: string }>,
    ): Promise<void> {
      await db.transaction(async (tx) => {
        for (const n of names) await labelTrack(tx, runId, n.trackId, { startT: n.startT, endT: n.endT }, n.playerId);
        if (notThem.length) {
          await tx
            .insert(trackRejections)
            .values(notThem.map((r) => ({ runId, trackId: r.trackId, playerId: r.playerId })))
            .onConflictDoNothing();
        }
      });
    },

    async getDiscFlights(runId: string): Promise<{
      flights: TrackingDiscFlight[];
      drafted: number[];
      picks: Record<string, number | { playerId: string }>;
      receiverPicks: Record<string, string | null>;
    }> {
      // Only the flights are read out of the header, which holds every track's looks too (megabytes on a game).
      const [flights, [row]] = await Promise.all([
        cached(flightsCache, runId, async () => {
          const [found] = await db
            .select({ flights: sql<TrackingDiscFlight[] | null>`${trackingRuns.header}->'disc'->'flights'` })
            .from(trackingRuns)
            .where(eq(trackingRuns.id, runId));
          return found?.flights ?? [];
        }),
        db
          .select({ drafted: trackingRuns.draftedFlights, picks: trackingRuns.throwerPicks, receiverPicks: trackingRuns.receiverPicks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId)),
      ]);
      return row
        ? { flights, drafted: row.drafted, picks: row.picks, receiverPicks: row.receiverPicks }
        : { flights: [], drafted: [], picks: {}, receiverPicks: {} };
    },

    /**
     * The receiver the coach set for a flight: a player id, null for "incomplete", or undefined to go back to the
     * tracker's guess.
     */
    async setReceiverPick(runId: string, flightId: number, playerId: string | null | undefined): Promise<void> {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ picks: trackingRuns.receiverPicks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return;
        const picks = { ...row.picks };
        if (playerId === undefined) delete picks[String(flightId)];
        else picks[String(flightId)] = playerId;
        await tx.update(trackingRuns).set({ receiverPicks: picks }).where(eq(trackingRuns.id, runId));
      });
    },

    /**
     * The thrower the coach chose for a flight: a candidate track, a roster player, or null to go back to the
     * tracker's own pick.
     */
    async setThrowerPick(runId: string, flightId: number, trackId: number | { playerId: string } | null): Promise<void> {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ picks: trackingRuns.throwerPicks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return;
        const picks = { ...row.picks };
        if (trackId === null) delete picks[String(flightId)];
        else picks[String(flightId)] = trackId;
        await tx.update(trackingRuns).set({ throwerPicks: picks }).where(eq(trackingRuns.id, runId));
      });
    },

    /** Mark a track "Not a player" (or restore it); returns the run's hidden track ids. */
    async setTrackHidden(runId: string, trackId: number, hidden: boolean): Promise<number[]> {
      return this.setTracksHidden(runId, [trackId], hidden);
    },

    /** Mark several tracks "Not a player" at once (or restore them); returns the run's hidden track ids. */
    async setTracksHidden(runId: string, trackIds: number[], hidden: boolean): Promise<number[]> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ hidden: trackingRuns.hiddenTracks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return [];
        const next = new Set(row.hidden);
        for (const trackId of trackIds) {
          if (hidden) next.add(trackId);
          else next.delete(trackId);
        }
        const sorted = [...next].sort((a, b) => a - b);
        await tx.update(trackingRuns).set({ hiddenTracks: sorted }).where(eq(trackingRuns.id, runId));
        return sorted;
      });
    },

    /** The names the coach confirmed in "Check names". */
    async getNameChecks(runId: string): Promise<{ trackId: number; playerId: string }[]> {
      const [row] = await db.select({ checks: trackingRuns.nameChecks }).from(trackingRuns).where(eq(trackingRuns.id, runId));
      return row?.checks ?? [];
    },

    /** Remember that the coach confirmed a track's name in "Check names". */
    async addNameCheck(runId: string, check: { trackId: number; playerId: string }): Promise<void> {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ checks: trackingRuns.nameChecks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row || row.checks.some((c) => c.trackId === check.trackId && c.playerId === check.playerId)) return;
        await tx.update(trackingRuns).set({ nameChecks: [...row.checks, check] }).where(eq(trackingRuns.id, runId));
      });
    },

    /** Mark tracks as the other team (or take the mark off); returns the run's opponent track ids. */
    async setTracksOpponent(runId: string, trackIds: number[], opponent: boolean): Promise<number[]> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ opponents: trackingRuns.opponentTracks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return [];
        const next = new Set(row.opponents);
        for (const trackId of trackIds) {
          if (opponent) next.add(trackId);
          else next.delete(trackId);
        }
        const sorted = [...next].sort((a, b) => a - b);
        await tx.update(trackingRuns).set({ opponentTracks: sorted }).where(eq(trackingRuns.id, runId));
        return sorted;
      });
    },

    /** Restore every track the tracker tagged as off the field (the coach's own "Not a player" marks stay). */
    async restoreOffFieldTracks(runId: string): Promise<number[]> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ hidden: trackingRuns.hiddenTracks, tracks: trackingRuns.tracks })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return [];
        const tagged = new Set(row.tracks.filter((t) => t.offField).map((t) => t.trackId));
        const next = row.hidden.filter((id) => !tagged.has(id));
        await tx.update(trackingRuns).set({ hiddenTracks: next }).where(eq(trackingRuns.id, runId));
        return next;
      });
    },

    /**
     * Pending clips for throws, each flight at most once per run: flights are claimed first (in one
     * transaction, so a double click cannot draft twice), then their clips are created.
     */
    async draftThrows(filmId: string, runId: string, drafts: ThrowDraft[]): Promise<Clip[]> {
      const claimed = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ drafted: trackingRuns.draftedFlights })
          .from(trackingRuns)
          .where(eq(trackingRuns.id, runId))
          .for("update");
        if (!row) return [];
        const done = new Set(row.drafted);
        const fresh = drafts.filter((d) => !done.has(d.flightId));
        if (fresh.length) {
          await tx
            .update(trackingRuns)
            .set({ draftedFlights: [...row.drafted, ...fresh.map((d) => d.flightId)] })
            .where(eq(trackingRuns.id, runId));
        }
        return fresh;
      });
      const created: Clip[] = [];
      for (const d of claimed) {
        created.push(
          await repo.createClip(filmId, {
            startSec: d.startSec,
            endSec: d.endSec,
            tag: "coaching",
            note: d.note,
            status: "pending",
            source: "tracking",
            playerIds: d.playerIds,
          }),
        );
      }
      return created;
    },

    async setTrackingOffset(filmId: string, youtubeOffsetSec: number): Promise<TrackingRunInfo | null> {
      const [row] = await db
        .update(trackingRuns)
        .set({ youtubeOffsetSec })
        .where(eq(trackingRuns.filmId, filmId))
        .returning(runInfoColumns);
      return row ? toRunInfo(row, row.summary ?? (await fillSummary(row.id))) : null;
    },

    /** Remove a film's run, and its finished "Track this film" request with it. */
    async deleteTrackingRun(filmId: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        await dropFinishedRequest(tx, filmId);
        const rows = await tx.delete(trackingRuns).where(eq(trackingRuns.filmId, filmId)).returning({ id: trackingRuns.id });
        return rows.length > 0;
      });
    },

    /**
     * Stage a browser upload of a tracking result (its header is already schema-checked). It replaces
     * any unfinished upload for the film, and uploads left unfinished for a day are discarded.
     */
    async startTrackingUpload(filmId: string, header: Record<string, unknown>, chunkIndexes: number[]): Promise<string> {
      return db.transaction(async (tx) => {
        const stale = new Date(Date.now() - UPLOAD_TTL_HOURS * 3_600_000);
        await tx.delete(trackingUploads).where(or(eq(trackingUploads.filmId, filmId), lt(trackingUploads.createdAt, stale)));
        const [row] = await tx
          .insert(trackingUploads)
          .values({ filmId, header, chunkIndexes })
          .returning({ id: trackingUploads.id });
        return row!.id;
      });
    },

    /** The chunk indexes an upload's header lists, or null when the film has no such upload. */
    async trackingUploadChunkIndexes(filmId: string, uploadId: string): Promise<number[] | null> {
      const [row] = await db
        .select({ chunkIndexes: trackingUploads.chunkIndexes })
        .from(trackingUploads)
        .where(and(eq(trackingUploads.id, uploadId), eq(trackingUploads.filmId, filmId)));
      return row?.chunkIndexes ?? null;
    },

    /** Store one uploaded chunk as sent (gzipped); sending a chunk again replaces it. */
    async putTrackingUploadChunk(uploadId: string, index: number, data: Buffer): Promise<void> {
      await db
        .insert(trackingUploadChunks)
        .values({ uploadId, index, data })
        .onConflictDoUpdate({ target: [trackingUploadChunks.uploadId, trackingUploadChunks.index], set: { data } });
    },

    async getTrackingUploadHeader(filmId: string, uploadId: string): Promise<Record<string, unknown> | null> {
      const [row] = await db
        .select({ header: trackingUploads.header })
        .from(trackingUploads)
        .where(and(eq(trackingUploads.id, uploadId), eq(trackingUploads.filmId, filmId)));
      return row?.header ?? null;
    },

    async getTrackingUploadChunk(uploadId: string, index: number): Promise<Buffer | null> {
      const [row] = await db
        .select({ data: trackingUploadChunks.data })
        .from(trackingUploadChunks)
        .where(and(eq(trackingUploadChunks.uploadId, uploadId), eq(trackingUploadChunks.index, index)));
      return row?.data ?? null;
    },

    async deleteTrackingUpload(filmId: string, uploadId: string): Promise<boolean> {
      const rows = await db
        .delete(trackingUploads)
        .where(and(eq(trackingUploads.id, uploadId), eq(trackingUploads.filmId, filmId)))
        .returning({ id: trackingUploads.id });
      return rows.length > 0;
    },

    // ---- "Track this film" requests, worked by the tracking helper (coach-only) ----
    /**
     * Queue a request for a film, dropping its finished one. A film has at most one active request: asking
     * again while one is active returns it unchanged.
     */
    async queueTrackingRequest(
      filmId: string,
      includeThrows = false,
      kind: TrackingRequestKind = "track",
    ): Promise<{ request: TrackingRequestInfo; created: boolean }> {
      return db.transaction(async (tx) => {
        const [active] = await tx
          .select()
          .from(trackingRequests)
          .where(and(eq(trackingRequests.filmId, filmId), requestIsActive));
        if (active && active.kind !== kind) {
          throw new RequestBusyError(
            active.kind === "track"
              ? "The film is being tracked: fill in the field once it is done"
              : "The helper is filling in the field for this film: track it once that is done",
          );
        }
        if (active) return { request: toRequestInfo(active), created: false };
        await tx.delete(trackingRequests).where(and(eq(trackingRequests.filmId, filmId), eq(trackingRequests.kind, kind)));
        const [row] = await tx.insert(trackingRequests).values({ filmId, includeThrows, kind }).returning();
        return { request: toRequestInfo(row!), created: true };
      });
    },

    /** The film's latest request of a kind (the active one, or the last to finish), if any. */
    async getTrackingRequest(filmId: string, kind: TrackingRequestKind = "track"): Promise<TrackingRequestInfo | null> {
      const [row] = await db
        .select()
        .from(trackingRequests)
        .where(and(eq(trackingRequests.filmId, filmId), eq(trackingRequests.kind, kind)))
        .orderBy(desc(trackingRequests.createdAt))
        .limit(1);
      return row ? toRequestInfo(row) : null;
    },

    /** The coach cancels the film's active request; the helper learns on its next call. Null when none is active. */
    async cancelTrackingRequest(filmId: string, kind: TrackingRequestKind = "track"): Promise<TrackingRequestInfo | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(trackingRequests)
          .set({ status: "cancelled", message: null, finishedAt: new Date() })
          .where(and(eq(trackingRequests.filmId, filmId), eq(trackingRequests.kind, kind), requestIsActive))
          .returning();
        if (!row) return null;
        await tx.delete(trackingUploads).where(eq(trackingUploads.filmId, filmId));
        return toRequestInfo(row);
      });
    },

    /** The helper called the site: remember when, so the review screen can say whether it is running. */
    async noteHelperSeen(): Promise<void> {
      const seenAt = new Date();
      await db.insert(trackingHelper).values({ seenAt }).onConflictDoUpdate({ target: trackingHelper.slot, set: { seenAt } });
    },

    async listHelperKeys(): Promise<HelperKeyInfo[]> {
      const rows = await db.select().from(helperKeys).orderBy(asc(helperKeys.createdAt));
      return rows.map(({ id, name, createdAt, lastSeenAt }) => ({
        id,
        name,
        createdAt: createdAt.toISOString(),
        lastSeenAt: lastSeenAt?.toISOString() ?? null,
      }));
    },

    /** Keep a new helper key (its hash only). */
    async addHelperKey(name: string, hash: string): Promise<HelperKeyInfo[]> {
      await db.insert(helperKeys).values({ name, hash });
      return this.listHelperKeys();
    },

    /** Remove a helper key: a helper still using it is refused from its next call. */
    async deleteHelperKey(id: string): Promise<HelperKeyInfo[]> {
      await db.delete(helperKeys).where(eq(helperKeys.id, id));
      return this.listHelperKeys();
    },

    /** Whether a helper key with this hash exists; if so, note that it was just used. */
    async useHelperKey(hash: string): Promise<boolean> {
      const rows = await db.update(helperKeys).set({ lastSeenAt: new Date() }).where(eq(helperKeys.hash, hash)).returning({ id: helperKeys.id });
      return rows.length > 0;
    },

    async helperOnline(): Promise<boolean> {
      const [row] = await db.select({ seenAt: trackingHelper.seenAt }).from(trackingHelper);
      return !!row && Date.now() - row.seenAt.getTime() <= HELPER_ONLINE_SEC * 1000;
    },

    /**
     * Hand the oldest waiting request to the helper: a queued one, or one claimed by a helper that has
     * gone quiet. The new claim token replaces the old one, so the earlier helper's calls are refused.
     */
    /**
     * The oldest queued request (or one whose helper went quiet) of the kinds this helper can work. A helper
     * that names no kinds is an older one that only tracks: it is never handed a "field" request.
     */
    async claimTrackingRequest(kinds: readonly TrackingRequestKind[] = ["track"]): Promise<HelperClaim | null> {
      return db.transaction(async (tx) => {
        const quiet = new Date(Date.now() - REQUEST_STALE_SEC * 1000);
        const [next] = await tx
          .select({ id: trackingRequests.id })
          .from(trackingRequests)
          .where(
            and(
              inArray(trackingRequests.kind, [...kinds]),
              or(
                eq(trackingRequests.status, "queued"),
                and(inArray(trackingRequests.status, [...HELPER_STAGES]), lt(trackingRequests.updatedAt, quiet)),
              ),
            ),
          )
          .orderBy(asc(trackingRequests.createdAt))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!next) return null;
        const claim = randomUUID();
        const [row] = await tx
          .update(trackingRequests)
          .set({ status: "downloading", claim, progress: null, message: null, error: null, updatedAt: new Date() })
          .where(eq(trackingRequests.id, next.id))
          .returning();
        const [film] = await tx.select({ youtubeId: films.youtubeId }).from(films).where(eq(films.id, row!.filmId));
        const [run] = await tx
          .select({
            id: trackingRuns.id,
            youtubeOffsetSec: trackingRuns.youtubeOffsetSec,
            sceneCuts: trackingRuns.sceneCuts,
            summary: trackingRuns.summary,
            durationSec: trackingRuns.durationSec,
          })
          .from(trackingRuns)
          .where(eq(trackingRuns.filmId, row!.filmId))
          .limit(1);
        const out: HelperClaim = {
          id: row!.id,
          claim,
          filmId: row!.filmId,
          youtubeId: film!.youtubeId,
          hasRun: run !== undefined,
          includeThrows: row!.includeThrows,
          kind: row!.kind,
        };
        if (row!.kind === "field" && run) {
          const anchors = (await tx.select().from(fieldAnchors).where(and(eq(fieldAnchors.runId, run.id), eq(fieldAnchors.proposed, false))))
            .map((a) => {
              const field = anchorField(a);
              const homography = a.homography ?? checkAnchor(field, a.points).homography;
              return homography
                ? { id: a.id, t: a.t + run.youtubeOffsetSec, field: a.field, size: a.size, length: field.length, width: field.width, homography: [...homography] }
                : null;
            })
            .filter((a) => a !== null);
          const [first, last] = run.summary?.trackedSpan ?? [0, run.durationSec];
          out.field = {
            anchors,
            start: first + run.youtubeOffsetSec,
            end: last + run.youtubeOffsetSec,
            sceneCuts: run.sceneCuts.map((c) => c + run.youtubeOffsetSec),
          };
        }
        return out;
      });
    },

    /**
     * The helper's venue-matching proposals for a "field" request, in YouTube time: they replace the run's
     * unanswered proposals and the request becomes ready, in one transaction. Null when the helper lost it.
     */
    async finishFieldRequest(id: string, claim: string, proposals: FieldProposal[], stretches: number): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(trackingRequests)
          .set({
            status: "ready",
            progress: 1,
            message: `${proposals.length} of ${stretches} stretches of flight matched`,
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(and(eq(trackingRequests.id, id), eq(trackingRequests.claim, claim), eq(trackingRequests.kind, "field"), requestIsActive))
          .returning({ filmId: trackingRequests.filmId });
        if (!row) return false;
        const [run] = await tx
          .select({ id: trackingRuns.id, offset: trackingRuns.youtubeOffsetSec, durationSec: trackingRuns.durationSec })
          .from(trackingRuns)
          .where(eq(trackingRuns.filmId, row.filmId));
        if (!run) return true;
        await tx.delete(fieldAnchors).where(and(eq(fieldAnchors.runId, run.id), eq(fieldAnchors.proposed, true)));
        const rows = proposals
          .map((p) => ({ ...p, t: p.t - run.offset }))
          .filter((p) => p.t >= 0 && p.t <= run.durationSec)
          .map((p) => ({ runId: run.id, t: p.t, field: p.field, points: [], size: p.size, traces: null, homography: p.homography, match: p.match, proposed: true }));
        if (rows.length) await tx.insert(fieldAnchors).values(rows);
        return true;
      });
    },

    async reportTrackingRequest(
      id: string,
      claim: string,
      report: { stage: HelperStage; progress: number | null; message: string | null },
    ): Promise<string | null> {
      const [row] = await db
        .update(trackingRequests)
        .set({
          status: report.stage,
          progress: report.progress,
          message: report.message?.slice(0, MAX_REQUEST_TEXT) ?? null,
          updatedAt: new Date(),
        })
        .where(and(eq(trackingRequests.id, id), eq(trackingRequests.claim, claim), requestIsActive))
        .returning({ filmId: trackingRequests.filmId });
      return row?.filmId ?? null;
    },

    /** Touch a request the helper holds, for each part it uploads: its film id, or null when the helper lost it. */
    async touchTrackingRequest(id: string, claim: string): Promise<string | null> {
      const [row] = await db
        .update(trackingRequests)
        .set({ updatedAt: new Date() })
        .where(and(eq(trackingRequests.id, id), eq(trackingRequests.claim, claim), eq(trackingRequests.status, "uploading")))
        .returning({ filmId: trackingRequests.filmId });
      return row?.filmId ?? null;
    },

    /** The helper gives up with a reason. False when it no longer holds the request. */
    async failTrackingRequest(id: string, claim: string, reason: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(trackingRequests)
          .set({ status: "failed", error: reason.slice(0, MAX_REQUEST_TEXT), message: null, finishedAt: new Date() })
          .where(and(eq(trackingRequests.id, id), eq(trackingRequests.claim, claim), requestIsActive))
          .returning({ filmId: trackingRequests.filmId });
        if (!row) return false;
        await tx.delete(trackingUploads).where(eq(trackingUploads.filmId, row.filmId));
        return true;
      });
    },

    /**
     * The helper's checked result replaces the film's run and the request becomes ready, in one transaction:
     * a request cancelled or taken over first saves nothing (null), and a saved run is never reported as
     * cancelled.
     */
    async finishTrackingRequest(id: string, claim: string, run: PreparedRun): Promise<TrackingRunInfo | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(trackingRequests)
          .set({ status: "ready", progress: 1, message: null, finishedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(trackingRequests.id, id), eq(trackingRequests.claim, claim), eq(trackingRequests.status, "uploading")))
          .returning({ filmId: trackingRequests.filmId });
        if (!row) return null;
        return insertRun(tx, row.filmId, run);
      });
    },

    /**
     * Frames with fromT <= t <= toT (file time) from the packed chunks that overlap (`packed-frames.ts`), without
     * outlines (`outlinedFrames` has them). With `boxes`, people are read only for the chunks that overlap that
     * stretch of it (null: none): frames elsewhere come with their time and camera motion alone.
     */
    async trackingFrames(runId: string, fromT: number, toT: number, boxes: readonly [number, number] | null = [fromT, toT]): Promise<TrackingFrame[]> {
      const windows = await cached(windowsCache, runId, () =>
        db
          .select({ index: trackingChunks.index, startT: trackingChunks.startT, endT: trackingChunks.endT })
          .from(trackingChunks)
          .where(eq(trackingChunks.runId, runId))
          .orderBy(asc(trackingChunks.index)),
      );
      const overlaps = (w: ChunkWindow, from: number, to: number) => w.endT > from && w.startT <= to;
      const read = windows
        .filter((w) => overlaps(w, fromT, toT))
        .map((w) => ({ index: w.index, people: boxes !== null && overlaps(w, ...boxes), parts: partsCache.get(`${runId}:${w.index}`) ?? { motion: null, boxes: null } }));
      const lacking = (r: (typeof read)[number]) => !isPacked(r.parts.motion) || (r.people && !isPacked(r.parts.boxes));

      const ask = read.filter(lacking);
      if (ask.length) {
        const only = (part: typeof trackingChunks.motion | typeof trackingChunks.boxes, of: typeof ask) =>
          sql<Buffer | null>`case when ${of.length ? inArray(trackingChunks.index, of.map((r) => r.index)) : sql`false`} then ${part} end`.mapWith(part);
        const rows = await db
          .select({
            index: trackingChunks.index,
            motion: only(trackingChunks.motion, ask.filter((r) => !isPacked(r.parts.motion))),
            boxes: only(trackingChunks.boxes, ask.filter((r) => r.people && !isPacked(r.parts.boxes))),
          })
          .from(trackingChunks)
          .where(and(eq(trackingChunks.runId, runId), inArray(trackingChunks.index, ask.map((r) => r.index))));
        const found = new Map(rows.map((r) => [r.index, r]));
        for (const r of ask) r.parts = { motion: found.get(r.index)?.motion ?? r.parts.motion, boxes: found.get(r.index)?.boxes ?? r.parts.boxes };
        const packed = await packChunks(runId, ask.filter(lacking).map((r) => r.index));
        for (const r of ask) {
          r.parts = packed.get(r.index) ?? r.parts;
          partsCache.delete(`${runId}:${r.index}`);
          partsCache.set(`${runId}:${r.index}`, r.parts);
        }
        while (partsCache.size > PARTS_CACHE_SIZE) partsCache.delete(partsCache.keys().next().value!);
      }
      return read
        .flatMap(({ people, parts }) => (isPacked(parts.motion) ? unpackFrames(parts.motion, people ? parts.boxes : null) : []))
        .filter((f) => f.t >= fromT && f.t <= toT);
    },

    /** Frames with fromT <= t <= toT (file time) as the worker wrote them, outlines included. */
    async outlinedFrames(runId: string, fromT: number, toT: number): Promise<TrackingFrame[]> {
      const rows = await db
        .select({ data: trackingChunks.data })
        .from(trackingChunks)
        .where(and(eq(trackingChunks.runId, runId), chunksBetween(fromT, toT)))
        .orderBy(asc(trackingChunks.index));
      return rows.flatMap((r) => readChunk(r.data)).filter((f) => f.t >= fromT && f.t <= toT);
    },

    /** The run's off-field tracks as last worked out, with the key of what they were worked out from (`loadOffField`). */
    async getOffField(runId: string): Promise<{ key: string | null; tracks: number[] | null }> {
      const [row] = await db.select({ key: trackingRuns.offFieldKey, tracks: trackingRuns.offField }).from(trackingRuns).where(eq(trackingRuns.id, runId));
      return row ?? { key: null, tracks: null };
    },

    async saveOffField(runId: string, key: string, tracks: number[]): Promise<void> {
      await db.update(trackingRuns).set({ offFieldKey: key, offField: tracks }).where(eq(trackingRuns.id, runId));
    },

    async listSections(filmId: string): Promise<Section[]> {
      const rows = await db.select().from(filmSections).where(eq(filmSections.filmId, filmId)).orderBy(asc(filmSections.startSec));
      return rows.map(({ startSec, endSec, kind }) => ({ startSec, endSec, kind }));
    },

    async listGoals(filmId: string): Promise<FilmGoal[]> {
      const rows = await db.select().from(filmGoals).where(eq(filmGoals.filmId, filmId)).orderBy(asc(filmGoals.atSec));
      return rows.map(({ id, atSec, verdict, source, scorerId, assistId, team }) => ({ id, atSec, verdict, source, scorerId, assistId, team }));
    },

    /** Mark a goal (or a stretch that held none), or change one the coach marked before, by its id. */
    async saveGoal(filmId: string, goal: Omit<FilmGoal, "id"> & { id?: string }): Promise<FilmGoal[] | false> {
      const { id, ...values } = goal;
      if (id) {
        const changed = await db
          .update(filmGoals)
          .set(values)
          .where(and(eq(filmGoals.filmId, filmId), eq(filmGoals.id, id)))
          .returning({ id: filmGoals.id });
        if (!changed.length) return false;
      } else {
        await db.insert(filmGoals).values({ filmId, ...values });
      }
      return repo.listGoals(filmId);
    },

    async deleteGoal(filmId: string, id: string): Promise<boolean> {
      const gone = await db
        .delete(filmGoals)
        .where(and(eq(filmGoals.filmId, filmId), eq(filmGoals.id, id)))
        .returning({ id: filmGoals.id });
      return gone.length > 0;
    },

    /** The film's UltiAnalytics log as the admin lined it up, if any (`src/tracking/stat-log.ts`). */
    async getAnalytics(filmId: string) {
      const [row] = await db.select().from(filmAnalytics).where(eq(filmAnalytics.filmId, filmId));
      return row ?? null;
    },

    async seasonReviews(season: string, except: string) {
      return db.select({ review: filmAnalytics.review, runId: trackingRuns.id })
        .from(filmAnalytics).leftJoin(trackingRuns, eq(trackingRuns.filmId, filmAnalytics.filmId))
        .where(and(ne(filmAnalytics.filmId, except), sql`${filmAnalytics.review}->>'season' = ${season}`));
    },

    async saveAnalytics(filmId: string, runId: string, revision: number, review: import("@/tracking/analytics").Review) {
      return db.transaction(async (tx) => {
        const [current] = await tx.select({ id: trackingRuns.id }).from(trackingRuns)
          .where(eq(trackingRuns.filmId, filmId)).for("update");
        if (current?.id !== runId) return false;
        const values = { revision: revision + 1, review };
        const saved = revision === 0
          ? await tx.insert(filmAnalytics).values({ filmId, ...values }).onConflictDoNothing().returning({ id: filmAnalytics.filmId })
          : await tx.update(filmAnalytics).set(values)
              .where(and(eq(filmAnalytics.filmId, filmId), eq(filmAnalytics.revision, revision))).returning({ id: filmAnalytics.filmId });
        return saved.length === 1;
      });
    },

    async getStatLog(filmId: string): Promise<SavedLog | null> {
      const [row] = await db.select().from(filmStatLogs).where(eq(filmStatLogs.filmId, filmId));
      return row ? { game: row.game, team: row.team, names: row.names, spans: row.spans } : null;
    },

    async saveStatLog(filmId: string, log: SavedLog): Promise<void> {
      await db
        .insert(filmStatLogs)
        .values({ filmId, ...log })
        .onConflictDoUpdate({ target: filmStatLogs.filmId, set: { ...log, updatedAt: new Date() } });
    },

    async deleteStatLog(filmId: string): Promise<void> {
      await db.delete(filmStatLogs).where(eq(filmStatLogs.filmId, filmId));
    },

    async listDetectorChecks(filmId: string): Promise<DetectorCheck[]> {
      const rows = await db.select().from(detectorChecks).where(eq(detectorChecks.filmId, filmId)).orderBy(asc(detectorChecks.t));
      return rows.map(({ id, t, boxes, unsure, added, removed }) => ({ id, t, boxes, unsure, added, removed }));
    },

    /** Save the coach's check of the frame at t (YouTube time), replacing an earlier check of it. */
    async saveDetectorCheck(filmId: string, check: Omit<DetectorCheck, "id">): Promise<DetectorCheck[]> {
      const { t, boxes, unsure, added, removed } = check;
      await db
        .insert(detectorChecks)
        .values({ filmId, t, boxes, unsure, added, removed })
        .onConflictDoUpdate({
          target: [detectorChecks.filmId, detectorChecks.t],
          set: { boxes, unsure, added, removed, checkedAt: new Date() },
        });
      return repo.listDetectorChecks(filmId);
    },

    async deleteDetectorCheck(filmId: string, id: string): Promise<boolean> {
      const gone = await db
        .delete(detectorChecks)
        .where(and(eq(detectorChecks.filmId, filmId), eq(detectorChecks.id, id)))
        .returning({ id: detectorChecks.id });
      return gone.length > 0;
    },

    /** Replace a film's practice sections. */
    async setSections(filmId: string, sections: readonly Section[]): Promise<Section[]> {
      await db.transaction(async (tx) => {
        await tx.delete(filmSections).where(eq(filmSections.filmId, filmId));
        if (sections.length) await tx.insert(filmSections).values(sections.map((s) => ({ filmId, ...s })));
      });
      return repo.listSections(filmId);
    },

    async listFieldAnchors(runId: string): Promise<FieldAnchor[]> {
      const rows = await db.select().from(fieldAnchors).where(eq(fieldAnchors.runId, runId)).orderBy(asc(fieldAnchors.t));
      return rows.map(({ id, t, field, points, size, traces, homography, proposed, match }) => ({
        id,
        // Anchors saved before `toFileTime` rounded can sit a rounding error before the cut they were clicked on.
        t: toFileTime(t, 0),
        field,
        points,
        size,
        traces,
        homography,
        ...(proposed ? { proposed, match } : {}),
      }));
    },

    /** Venue matching's proposed anchors for a run, replacing any not yet answered. */
    async replaceProposedAnchors(runId: string, anchors: Omit<FieldAnchor, "id" | "proposed">[]): Promise<FieldAnchor[]> {
      await db.transaction(async (tx) => {
        await tx.delete(fieldAnchors).where(and(eq(fieldAnchors.runId, runId), eq(fieldAnchors.proposed, true)));
        if (anchors.length) await tx.insert(fieldAnchors).values(anchors.map((a) => ({ runId, ...a, proposed: true })));
      });
      return repo.listFieldAnchors(runId);
    },

    /** Accept proposed anchors (they are used from now on) or reject them (removed). */
    async answerProposedAnchors(runId: string, ids: string[], accept: boolean): Promise<FieldAnchor[]> {
      if (ids.length) {
        const which = and(eq(fieldAnchors.runId, runId), eq(fieldAnchors.proposed, true), inArray(fieldAnchors.id, ids));
        if (accept) await db.update(fieldAnchors).set({ proposed: false }).where(which);
        else await db.delete(fieldAnchors).where(which);
      }
      return repo.listFieldAnchors(runId);
    },

    /**
     * Add an anchor; with `replaces`, in place of that one (the coach moved a mark), in one transaction.
     * False when `replaces` names no anchor of this run.
     */
    async addFieldAnchor(runId: string, anchor: Omit<FieldAnchor, "id">, replaces?: string): Promise<FieldAnchor[] | false> {
      const done = await db.transaction(async (tx) => {
        if (replaces) {
          const gone = await tx
            .delete(fieldAnchors)
            .where(and(eq(fieldAnchors.runId, runId), eq(fieldAnchors.id, replaces)))
            .returning({ id: fieldAnchors.id });
          if (gone.length === 0) return false;
        }
        await tx.insert(fieldAnchors).values({ runId, ...anchor });
        return true;
      });
      return done ? repo.listFieldAnchors(runId) : false;
    },

    /** Remove one anchor; false when the run has no such anchor. */
    async deleteFieldAnchor(runId: string, id: string): Promise<boolean> {
      const gone = await db
        .delete(fieldAnchors)
        .where(and(eq(fieldAnchors.runId, runId), eq(fieldAnchors.id, id)))
        .returning({ id: fieldAnchors.id });
      return gone.length > 0;
    },

    async listTrackLabels(runId: string): Promise<TrackLabel[]> {
      const rows = await db
        .select()
        .from(trackLabels)
        .where(eq(trackLabels.runId, runId))
        .orderBy(asc(trackLabels.trackId), asc(trackLabels.startT));
      return rows.map(({ id, trackId, playerId, startT, endT }) => ({ id, trackId, playerId, startT, endT }));
    },

    /** Name (or clear, with playerId null) one track over a file-time range; overlapped labels give way. */
    async setTrackLabel(
      runId: string,
      trackId: number,
      range: { startT: number; endT: number },
      playerId: string | null,
      /** Stretches of other tracks to clear in the same transaction (the name moving here, `exclusiveName`). */
      clears: ReadonlyArray<{ trackId: number; startT: number; endT: number }> = [],
    ): Promise<TrackLabel[]> {
      await db.transaction(async (tx) => {
        for (const c of clears) await labelTrack(tx, runId, c.trackId, c, null);
        await labelTrack(tx, runId, trackId, range, playerId);
      });
      return repo.listTrackLabels(runId);
    },

    /** Clear names from stretches of tracks, together ("Same name on two boxes" fixes). */
    async clearTrackLabels(runId: string, spans: ReadonlyArray<{ trackId: number; startT: number; endT: number }>): Promise<void> {
      if (!spans.length) return;
      await db.transaction(async (tx) => {
        for (const c of spans) await labelTrack(tx, runId, c.trackId, c, null);
      });
    },

    // ---- accounts and the team invite (src/auth/) ----
    /** A new account, or null when the username (already normalized) is taken. */
    async createAccount(data: { username: string; passwordHash: string; role: AccountRole | null }): Promise<Account | null> {
      const [row] = await db.insert(accounts).values(data).onConflictDoNothing({ target: accounts.username }).returning();
      return row ? toAccount(row) : null;
    },

    async getAccount(id: string): Promise<Account | null> {
      const [row] = await db.select().from(accounts).where(eq(accounts.id, id));
      return row ? toAccount(row) : null;
    },

    /** The account signing in as `username` (already normalized) with its password hash. */
    async findAccountForSignIn(username: string): Promise<{ account: Account; passwordHash: string } | null> {
      const [row] = await db.select().from(accounts).where(eq(accounts.username, username));
      return row ? { account: toAccount(row), passwordHash: row.passwordHash } : null;
    },

    async getPasswordHash(accountId: string): Promise<string | null> {
      const [row] = await db.select({ hash: accounts.passwordHash }).from(accounts).where(eq(accounts.id, accountId));
      return row?.hash ?? null;
    },

    /**
     * Set a new password hash. Raises the session version, so every session of the account ends; the
     * caller signs the current browser back in with the returned account.
     */
    async setPassword(accountId: string, passwordHash: string): Promise<Account | null> {
      const [row] = await db
        .update(accounts)
        .set({ passwordHash, sessionVersion: sql`${accounts.sessionVersion} + 1` })
        .where(eq(accounts.id, accountId))
        .returning();
      return row ? toAccount(row) : null;
    },

    /**
     * Put an account on the team. A player code only lets in an account that is not on the team yet (it
     * never turns a coach into a player); the coach code makes any account a coach, dropping a roster link.
     */
    async joinTeam(accountId: string, role: AccountRole): Promise<Account | null> {
      if (role === "coach") {
        // The team's first coach is its admin, so a new team always has one; later coaches start as plain coaches.
        await db.transaction(async (tx) => {
          const [anyAdmin] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.admin, true)).limit(1);
          const [me] = await tx.select({ admin: accounts.admin }).from(accounts).where(eq(accounts.id, accountId));
          await tx
            .update(accounts)
            .set({ role: "coach", playerId: null, admin: (me?.admin ?? false) || !anyAdmin })
            .where(eq(accounts.id, accountId));
        });
      } else {
        await db.update(accounts).set({ role: "player" }).where(and(eq(accounts.id, accountId), isNull(accounts.role)));
      }
      return repo.getAccount(accountId);
    },

    /** Everyone on the team, coaches first, for the coach's Team page. */
    async listTeamAccounts(): Promise<TeamAccount[]> {
      const rows = await db
        .select({ account: accounts, playerName: players.name })
        .from(accounts)
        .leftJoin(players, eq(players.id, accounts.playerId))
        .where(isNotNull(accounts.role))
        .orderBy(asc(accounts.role), asc(accounts.username));
      return rows.map(({ account: a, playerName }) => ({
        id: a.id,
        username: a.username,
        role: a.role!,
        admin: a.admin,
        player: a.playerId && playerName !== null ? { id: a.playerId, name: playerName } : null,
        createdAt: a.createdAt.toISOString(),
      }));
    },

    /**
     * Link a player account to a roster player (null unlinks it). Null when there is no such player
     * account; a roster player already linked to another account is refused by `accounts_player_id_unique`.
     */
    async linkAccount(accountId: string, playerId: string | null): Promise<Account | null> {
      // Only our own players have accounts: another team's player is never linked.
      if (playerId) {
        const [p] = await db.select({ team: players.team }).from(players).where(eq(players.id, playerId));
        if (p && p.team !== "") return null;
      }
      const [row] = await db
        .update(accounts)
        .set({ playerId })
        .where(and(eq(accounts.id, accountId), eq(accounts.role, "player")))
        .returning();
      return row ? toAccount(row) : null;
    },

    /** Take an account off the team (it sees only the waiting page again) and end its sessions. */
    async removeFromTeam(accountId: string): Promise<boolean> {
      const rows = await db
        .update(accounts)
        .set({ role: null, playerId: null, admin: false, sessionVersion: sql`${accounts.sessionVersion} + 1` })
        .where(and(eq(accounts.id, accountId), isNotNull(accounts.role)))
        .returning({ id: accounts.id });
      return rows.length > 0;
    },

    /**
     * Make a coach an admin, or an admin a plain coach. Null when there is no such coach, and when it would
     * leave the team with no admin (the last one cannot stop being one).
     */
    async setAdmin(accountId: string, admin: boolean): Promise<Account | null> {
      return db.transaction(async (tx) => {
        if (!admin) {
          const others = await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(and(eq(accounts.admin, true), ne(accounts.id, accountId)))
            .limit(1);
          if (!others.length) return null;
        }
        const [row] = await tx
          .update(accounts)
          // No sign-out needed: the role is looked up on every request (`resolveSession`).
          .set({ admin })
          .where(and(eq(accounts.id, accountId), eq(accounts.role, "coach")))
          .returning();
        return row ? toAccount(row) : null;
      });
    },

    // ---- the account's own email and password reset links (src/auth/email.ts, password-reset.ts) ----
    /** The account's email, for the account itself only (never part of `Account` or the Team page). */
    async getOwnEmail(accountId: string): Promise<{ email: string | null; verified: boolean } | null> {
      const [row] = await db.select({ email: accounts.email, at: accounts.emailVerifiedAt }).from(accounts).where(eq(accounts.id, accountId));
      return row ? { email: row.email, verified: row.at !== null } : null;
    },

    /**
     * Save a new (normalized) email, unconfirmed, or none. The account's reset links in flight are dropped,
     * since they went to the old address. Saving the address it already has changes nothing.
     */
    async setEmail(accountId: string, email: string | null): Promise<"saved" | "same" | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx.select({ email: accounts.email }).from(accounts).where(eq(accounts.id, accountId)).for("update");
        if (!row) return null;
        if (row.email === email) return "same";
        await tx.update(accounts).set({ email, emailVerifiedAt: null }).where(eq(accounts.id, accountId));
        await tx.delete(passwordResets).where(eq(passwordResets.accountId, accountId));
        return "saved";
      });
    },

    /**
     * Confirm `email` for the account, if it is still the account's email. "taken" when another account
     * confirmed the same address first (only whoever reads that inbox gets this far).
     */
    async confirmEmail(accountId: string, email: string, now: Date = new Date()): Promise<"confirmed" | "already" | "changed" | "taken"> {
      const [row] = await db.select({ email: accounts.email, at: accounts.emailVerifiedAt }).from(accounts).where(eq(accounts.id, accountId));
      if (!row || row.email !== email) return "changed";
      if (row.at) return "already";
      try {
        const [done] = await db
          .update(accounts)
          .set({ emailVerifiedAt: now })
          .where(and(eq(accounts.id, accountId), eq(accounts.email, email)))
          .returning({ id: accounts.id });
        return done ? "confirmed" : "changed";
      } catch (error) {
        if (isUniqueViolation(error)) return "taken";
        throw error;
      }
    },

    async findResetTargets(identifier: string): Promise<Array<{ id: string; username: string; email: string }>> {
      const rows = await db
        .select({ id: accounts.id, username: accounts.username, email: accounts.email })
        .from(accounts)
        .where(and(isNotNull(accounts.emailVerifiedAt), or(eq(accounts.username, identifier), eq(accounts.email, identifier))));
      return rows.flatMap((r) => (r.email ? [{ id: r.id, username: r.username, email: r.email }] : []));
    },

    /** A new reset link; the account's expired ones go, so links never asked for again do not pile up. */
    async createPasswordReset(accountId: string, tokenHash: string, expiresAt: Date, now: Date = new Date()): Promise<void> {
      await db.delete(passwordResets).where(and(eq(passwordResets.accountId, accountId), lte(passwordResets.expiresAt, now)));
      await db.insert(passwordResets).values({ accountId, tokenHash, expiresAt });
    },

    /** Whether a reset link would still work: known, unused and unexpired. */
    async passwordResetUsable(tokenHash: string, now: Date = new Date()): Promise<boolean> {
      const [row] = await db
        .select({ id: passwordResets.id })
        .from(passwordResets)
        .where(and(eq(passwordResets.tokenHash, tokenHash), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, now)));
      return Boolean(row);
    },

    /**
     * Use a reset link: marks it used in one statement, so two tabs cannot both use it, and drops the
     * account's other links. The account it resets, or null for an unknown, used or expired link.
     */
    async usePasswordReset(tokenHash: string, now: Date = new Date()): Promise<string | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(passwordResets)
          .set({ usedAt: now })
          .where(and(eq(passwordResets.tokenHash, tokenHash), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, now)))
          .returning({ id: passwordResets.id, accountId: passwordResets.accountId });
        if (!row) return null;
        await tx.delete(passwordResets).where(and(eq(passwordResets.accountId, row.accountId), ne(passwordResets.id, row.id)));
        return row.accountId;
      });
    },

    async getInviteCode(): Promise<string | null> {
      const [row] = await db.select({ code: teamInvite.code }).from(teamInvite);
      return row?.code ?? null;
    },

    /** Replace the invite code, which turns the old one off. */
    async setInviteCode(code: string): Promise<void> {
      await db
        .insert(teamInvite)
        .values({ slot: 1, code })
        .onConflictDoUpdate({ target: teamInvite.slot, set: { code, createdAt: sql`now()` } });
    },

    async deleteInviteCode(): Promise<void> {
      await db.delete(teamInvite);
    },

    // ---- sign-in throttling (src/auth/rate-limit.ts) ----
    /** Count one hit on `key` in its window (a window older than `windowSec` starts over) and return the count. */
    async rateLimitHit(key: string, windowSec: number, now: Date = new Date()): Promise<number> {
      const cutoff = new Date(now.getTime() - windowSec * 1000).toISOString();
      const expired = sql`${authRateLimits.windowStart} <= ${cutoff}::timestamptz`;
      const [row] = await db
        .insert(authRateLimits)
        .values({ key, count: 1, windowStart: now })
        .onConflictDoUpdate({
          target: authRateLimits.key,
          set: {
            count: sql`case when ${expired} then 1 else ${authRateLimits.count} + 1 end`,
            windowStart: sql`case when ${expired} then ${now.toISOString()}::timestamptz else ${authRateLimits.windowStart} end`,
          },
        })
        .returning({ count: authRateLimits.count });
      return row!.count;
    },

    /** Take back one hit on `key`. */
    async rateLimitRefund(key: string): Promise<void> {
      await db
        .update(authRateLimits)
        .set({ count: sql`greatest(${authRateLimits.count} - 1, 0)` })
        .where(eq(authRateLimits.key, key));
    },

    async rateLimitReset(key: string): Promise<void> {
      await db.delete(authRateLimits).where(eq(authRateLimits.key, key));
    },

    // ---- summaries ----
    async getSummary(playerId: string, currentClips: ClipWithFilm[]): Promise<PlayerSummary | null> {
      const [row] = await db.select().from(playerSummaries).where(eq(playerSummaries.playerId, playerId));
      if (!row) return null;
      return {
        content: row.content,
        model: row.model,
        clipCount: row.clipCount,
        generatedAt: row.generatedAt.toISOString(),
        stale: row.clipsFingerprint !== clipsFingerprint(currentClips),
      };
    },

    async saveSummary(
      playerId: string,
      content: SummaryContent,
      model: string,
      sourceClips: ClipWithFilm[],
    ): Promise<void> {
      const values = {
        content,
        model,
        clipCount: sourceClips.length,
        clipsFingerprint: clipsFingerprint(sourceClips),
        generatedAt: new Date(),
      };
      await db
        .insert(playerSummaries)
        .values({ playerId, ...values })
        .onConflictDoUpdate({ target: playerSummaries.playerId, set: values });
    },
  };
  return repo;
}

export type Repo = ReturnType<typeof createRepo>;
