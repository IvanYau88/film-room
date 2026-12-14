import type { Clip, ClipWithFilm, Player, PlayerSummary } from "@/lib/types";
import type { Stroke } from "@/pen/strokes";
import { labelledIn, playerPath, type PathPoint } from "@/tracking/follow";
import { visibleLabels } from "@/tracking/hidden";
import type { TrackLabel } from "@/tracking/labels";
import type { TrackingFrame } from "@/tracking/schema";
import { loadStatsSoFar, type StatsSoFarStore } from "@/tracking/stats-load";
import type { TrackingRunInfo } from "@/tracking/types";
import type { AuthConfig } from "./config";
import type { SessionSubject } from "./session";

/**
 * Who is looking, and what they may see.
 *
 * - An admin (a coach with `admin`) can do everything, the tracking included.
 * - A coach reviews film, makes clips and runs the team, but never sees the tracking's machinery: naming
 *   players on the video, field setup and the tracker's own panels. They see the names and the map the
 *   admin's work gives them.
 * - A player sees their own page and the accepted clips they are in, read-only, without coach notes,
 *   transcripts, other players, the review screen or anything from tracking.
 * - An account that is not on the team yet, or a player the coach has not linked to a roster name, sees
 *   only the waiting page.
 */
export type Viewer =
  | {
      role: "coach";
      /** What this request may do: false for a plain coach, and for an admin looking at the coach's view. */
      admin: boolean;
      /** An admin looking at the app as a coach sees it (`VIEW_COOKIE`): offered the way back. */
      viewingAsCoach: boolean;
      accountId: string | null;
      username: string | null;
    }
  | { role: "player"; accountId: string | null; username: string | null; player: Player };

export type AccountRole = "coach" | "player";

/** An account as sign-in sees it (never its password hash). */
export interface Account {
  id: string;
  username: string;
  /** Null until it joins the team. */
  role: AccountRole | null;
  /** The roster player it is linked to (players only). */
  playerId: string | null;
  /** A coach who also runs the tracking and sets who else is an admin. */
  admin: boolean;
  sessionVersion: number;
}

/** Whoever holds a valid session. */
export interface SignedIn {
  /** Null for a development sign-in. */
  account: Account | null;
  /** On the team and let in; null while waiting. */
  viewer: Viewer | null;
  /** Why `viewer` is null: no invite used yet, or a player not yet linked to a roster name. */
  waitingFor: "invite" | "roster" | null;
}

export interface SessionStore {
  getAccount(id: string): Promise<Account | null>;
  getPlayer(id: string): Promise<Player | null>;
}

const DEV = { accountId: null, username: null };

/** A coach viewer; an admin who asked to see the coach's view gets exactly a coach's rights. */
function coachViewer(admin: boolean, asCoach: boolean, who: { accountId: string | null; username: string | null }): Viewer {
  return { role: "coach", admin: admin && !asCoach, viewingAsCoach: admin && asCoach, ...who };
}

/**
 * Who a session belongs to and what they may do, looked up fresh on every request; null when the
 * session no longer counts (the account is gone, or its session version moved on). `asCoach`: an admin
 * looking at the app as a coach sees it (`VIEW_COOKIE`); it changes nothing for anyone else.
 */
export async function resolveSession(
  subject: SessionSubject,
  config: AuthConfig,
  store: SessionStore,
  { asCoach = false }: { asCoach?: boolean } = {},
): Promise<SignedIn | null> {
  switch (subject.kind) {
    case "account": {
      const account = await store.getAccount(subject.accountId);
      if (!account || account.sessionVersion !== subject.version) return null;
      const signedIn = (viewer: Viewer | null, waitingFor: SignedIn["waitingFor"]): SignedIn => ({ account, viewer, waitingFor });
      const who = { accountId: account.id, username: account.username };
      if (account.role === "coach") return signedIn(coachViewer(account.admin, asCoach, who), null);
      if (account.role === null) return signedIn(null, "invite");
      const player = account.playerId ? await store.getPlayer(account.playerId) : null;
      return player ? signedIn({ role: "player", ...who, player }, null) : signedIn(null, "roster");
    }
    case "dev-admin":
      return config.devSignIn ? { account: null, viewer: coachViewer(true, asCoach, DEV), waitingFor: null } : null;
    case "dev-coach":
      return config.devSignIn ? { account: null, viewer: coachViewer(false, false, DEV), waitingFor: null } : null;
    case "dev-player": {
      if (!config.devSignIn) return null;
      const player = await store.getPlayer(subject.playerId);
      return player ? { account: null, viewer: { role: "player", ...DEV, player }, waitingFor: null } : null;
    }
  }
}

export function canViewPlayer(viewer: Viewer, playerId: string): boolean {
  return viewer.role === "coach" || viewer.player.id === playerId;
}

/**
 * A clip as a player may see it. Built field by field (never spread), so a field added to clips later
 * stays out until someone decides a player may see it: the coach note, transcript, unresolved names,
 * the other players in the clip and how it was made are all left out.
 */
export function clipForPlayer(clip: ClipWithFilm, playerId: string): ClipWithFilm {
  return {
    id: clip.id,
    filmId: clip.filmId,
    startSec: clip.startSec,
    endSec: clip.endSec,
    tag: clip.tag,
    note: clip.note,
    coachNote: "",
    status: "accepted",
    source: "manual",
    transcript: null,
    unresolved: [],
    playerIds: [playerId],
    createdAt: clip.createdAt,
    updatedAt: clip.updatedAt,
    film: {
      id: clip.film.id,
      title: clip.film.title,
      youtubeId: clip.film.youtubeId,
      filmedOn: clip.film.filmedOn,
      durationSec: clip.film.durationSec,
    },
  };
}

/** What a player's follow view needs from tracking; see `loadClipFollow`. */
export interface FollowStore {
  getTrackingRun(filmId: string): Promise<TrackingRunInfo | null>;
  listTrackLabels(runId: string): Promise<TrackLabel[]>;
  trackingFrames(runId: string, fromT: number, toT: number): Promise<TrackingFrame[]>;
}

export interface PlayerPageStore extends Pick<FollowStore, "getTrackingRun" | "listTrackLabels">, StatsSoFarStore {
  getPlayerBySlug(slug: string): Promise<Player | null>;
  listFilms(): Promise<Array<{ id: string; title: string; filmedOn: string }>>;
  listPlayerClips(playerId: string): Promise<ClipWithFilm[]>;
  getSummary(playerId: string, clips: ClipWithFilm[]): Promise<PlayerSummary | null>;
  listPlayers(): Promise<Player[]>;
}

export interface PlayerPageData {
  player: Player;
  clips: ClipWithFilm[];
  summary: PlayerSummary | null;
  /** Names for the clips' players: the whole roster for the coach, only themselves for a player. */
  roster: Player[];
  /** Coach view: coach notes shown, summary can be (re)written. */
  coach: boolean;
  /**
   * The player's clips that offer "Follow me": tracking is on and the film's tracking has a track named
   * as this player in the clip. Worked out from the labels alone; no boxes are read or sent here.
   */
  followClipIds: string[];
  /**
   * Coach only, with tracking on: the player's clips, throws and catches in each tracked film they are named in,
   * from the names so far (`stats-so-far.ts`). Never on a player's own page.
   */
  soFar?: FilmSoFar[];
}

export interface FilmSoFar {
  film: { id: string; title: string; filmedOn: string };
  /** Share of the film's tracked time named, 0 to 100. */
  namedPct: number;
  clips: number;
  throws: number;
  catches: number;
}

/** The player's numbers from the names so far, film by film, for the films they are named in. */
async function playerSoFar(store: PlayerPageStore, playerId: string): Promise<FilmSoFar[]> {
  const films = await store.listFilms();
  const stats = await Promise.all(films.map((film) => loadStatsSoFar(store, film.id)));
  return films.flatMap((film, k) => {
    const s = stats[k];
    const p = s?.players.find((x) => x.playerId === playerId);
    if (!s || !p) return [];
    return [{ film: { id: film.id, title: film.title, filmedOn: film.filmedOn }, namedPct: s.namedPct, clips: p.clips, throws: p.throws, catches: p.catches }];
  });
}

/** Clips the player is named in on their film's tracking, by labels only. */
async function followableClips(clips: ClipWithFilm[], playerId: string, store: Pick<FollowStore, "getTrackingRun" | "listTrackLabels">) {
  const byFilm = new Map<string, Promise<{ run: TrackingRunInfo; labels: TrackLabel[] } | null>>();
  const tracking = (filmId: string) => {
    let found = byFilm.get(filmId);
    if (!found) {
      found = store.getTrackingRun(filmId).then(async (run) => (run ? { run, labels: await store.listTrackLabels(run.id) } : null));
      byFilm.set(filmId, found);
    }
    return found;
  };
  const ids: string[] = [];
  for (const clip of clips) {
    const t = await tracking(clip.film.id);
    if (!t) continue;
    const offset = t.run.youtubeOffsetSec;
    if (labelledIn(visibleLabels(t.labels, t.run.hiddenTracks), playerId, clip.startSec - offset, clip.endSec - offset)) ids.push(clip.id);
  }
  return ids;
}

/** Everything a player page shows, already cut down to what `viewer` may see; null means 404. */
export async function loadPlayerPage(
  viewer: Viewer,
  slug: string,
  store: PlayerPageStore,
  options: { tracking?: boolean } = {},
): Promise<PlayerPageData | null> {
  const player = await store.getPlayerBySlug(slug);
  if (!player || !canViewPlayer(viewer, player.id)) return null;
  const clips = await store.listPlayerClips(player.id);
  const summary = await store.getSummary(player.id, clips);
  if (viewer.role === "coach") {
    const soFar = options.tracking ? await playerSoFar(store, player.id) : undefined;
    return { player, clips, summary, roster: await store.listPlayers(), coach: true, followClipIds: [], ...(soFar ? { soFar } : {}) };
  }
  const followClipIds = options.tracking ? await followableClips(clips, player.id, store) : [];
  return { player, clips: clips.map((c) => clipForPlayer(c, player.id)), summary, roster: [player], coach: false, followClipIds };
}

/** A stroke as a player may see it, built field by field like `clipForPlayer`. */
function strokeForPlayer(s: Stroke): Stroke {
  return { id: s.id, tool: s.tool, color: s.color, atSec: s.atSec, frozen: s.frozen, points: s.points };
}

export interface ClipStrokesStore {
  getClip(id: string): Promise<Clip | null>;
  listStrokes(clipId: string): Promise<Stroke[]>;
}

/**
 * A clip's drawings, loaded when the clip is played. The coach gets any clip's; a player only those of an
 * accepted clip they are in, as on their page. Null means 404.
 */
export async function loadClipStrokes(viewer: Viewer, clipId: string, store: ClipStrokesStore): Promise<Stroke[] | null> {
  const clip = await store.getClip(clipId);
  if (!clip) return null;
  if (viewer.role === "coach") return store.listStrokes(clipId);
  if (clip.status !== "accepted" || !clip.playerIds.includes(viewer.player.id)) return null;
  return (await store.listStrokes(clipId)).map(strokeForPlayer);
}

/**
 * What a player's "Follow me" view is sent for one clip: the boxes of the tracks named as them, between
 * the clip's start and end, on the YouTube clock, as `{ t, box }` and nothing else. No other player's
 * boxes, track ids, names, disc data, coach notes or run details. Only for an accepted clip the player is
 * in; the coach uses the tracking routes instead. Null means 404.
 */
export async function loadClipFollow(
  viewer: Viewer,
  clipId: string,
  store: FollowStore & Pick<ClipStrokesStore, "getClip">,
): Promise<PathPoint[] | null> {
  if (viewer.role !== "player") return null;
  const clip = await store.getClip(clipId);
  if (!clip || clip.status !== "accepted" || !clip.playerIds.includes(viewer.player.id)) return null;
  const run = await store.getTrackingRun(clip.filmId);
  if (!run) return null;
  const offset = run.youtubeOffsetSec;
  const labels = visibleLabels(await store.listTrackLabels(run.id), run.hiddenTracks).filter((l) => l.playerId === viewer.player.id);
  if (!labelledIn(labels, viewer.player.id, clip.startSec - offset, clip.endSec - offset)) return null;
  const frames = await store.trackingFrames(run.id, clip.startSec - offset, clip.endSec - offset);
  const path = playerPath(frames, labels, viewer.player.id, run, { fromSec: clip.startSec, toSec: clip.endSec });
  return path.length > 0 ? path : null;
}
