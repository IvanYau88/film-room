import type { Clip, ClipWithFilm, Player, PlayerSummary } from "@/lib/types";
import type { Stroke } from "@/pen/strokes";
import type { AuthConfig } from "./config";
import type { SessionSubject } from "./session";

/**
 * Who is looking, and what they may see.
 *
 * - The coach can do everything.
 * - A player sees their own page and the accepted clips they are in, read-only, without coach notes,
 *   transcripts, other players, the review screen or anything from tracking.
 * - An account that is not on the team yet, or a player the coach has not linked to a roster name, sees
 *   only the waiting page.
 */
export type Viewer =
  | { role: "coach"; accountId: string | null; username: string | null }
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
  sessionVersion: number;
  /** The coach reset the password; the account is asked to choose its own. */
  passwordTemporary: boolean;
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

/**
 * Who a session belongs to and what they may do, looked up fresh on every request; null when the
 * session no longer counts (the account is gone, or its session version moved on).
 */
export async function resolveSession(subject: SessionSubject, config: AuthConfig, store: SessionStore): Promise<SignedIn | null> {
  switch (subject.kind) {
    case "account": {
      const account = await store.getAccount(subject.accountId);
      if (!account || account.sessionVersion !== subject.version) return null;
      const signedIn = (viewer: Viewer | null, waitingFor: SignedIn["waitingFor"]): SignedIn => ({ account, viewer, waitingFor });
      const who = { accountId: account.id, username: account.username };
      if (account.role === "coach") return signedIn({ role: "coach", ...who }, null);
      if (account.role === null) return signedIn(null, "invite");
      const player = account.playerId ? await store.getPlayer(account.playerId) : null;
      return player ? signedIn({ role: "player", ...who, player }, null) : signedIn(null, "roster");
    }
    case "dev-coach":
      return config.devSignIn ? { account: null, viewer: { role: "coach", ...DEV }, waitingFor: null } : null;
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

export interface PlayerPageStore {
  getPlayerBySlug(slug: string): Promise<Player | null>;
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
}

/** Everything a player page shows, already cut down to what `viewer` may see; null means 404. */
export async function loadPlayerPage(viewer: Viewer, slug: string, store: PlayerPageStore): Promise<PlayerPageData | null> {
  const player = await store.getPlayerBySlug(slug);
  if (!player || !canViewPlayer(viewer, player.id)) return null;
  const clips = await store.listPlayerClips(player.id);
  const summary = await store.getSummary(player.id, clips);
  if (viewer.role === "coach") {
    return { player, clips, summary, roster: await store.listPlayers(), coach: true };
  }
  return { player, clips: clips.map((c) => clipForPlayer(c, player.id)), summary, roster: [player], coach: false };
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
