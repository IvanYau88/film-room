"use client";

import { Pause, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { filmName } from "@/lib/film-title";
import { api } from "@/lib/api";
import { formatRange } from "@/lib/clip-range";
import { CLIP_TAGS, TAG_LABELS, type ClipTag, type ClipWithFilm, type Player, type PlayerSummary } from "@/lib/types";
import type { Stroke } from "@/pen/strokes";
import type { PathPoint } from "@/tracking/follow";
import { ClipCard } from "./clip-card";
import { FollowFrame } from "./follow-frame";
import { StrokeLayer } from "./stroke-layer";
import { SummaryPanel } from "./summary-panel";
import { useClipStrokes } from "@/hooks/use-clip-strokes";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";
import { SpeedControl, useSpeed } from "./speed-control";
import { CLIP_SEARCH_FROM, clipMatches } from "@/lib/clip-search";
import { useStoredSetting } from "./stored-setting";
import { addWatched, watchedClips } from "./watched-clips";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { segmentGroupClass, segmentItemClass } from "@/components/ui/segmented";
import { PlayIcon } from "@/components/tags";

const NO_STROKES: Stroke[] = [];

function Kbd({ children }: { children: string }) {
  return <kbd className="rounded border border-border px-1 font-mono">{children}</kbd>;
}
/** The server's stand-in for the watched list, told apart by identity from an empty stored one. */
const NOT_READ: string[] = [];

interface Props {
  player: Player;
  clips: ClipWithFilm[];
  roster: Player[];
  summary: PlayerSummary | null;
  /** The coach's view: may write the summary. A player's page is read-only. */
  coach: boolean;
  /** Clips that offer "Follow me" (tracking is on and has the player named in them). */
  followClipIds?: string[];
  /** A shared link's clip (`?clip=<id>`): played as the page opens, if it is one of this player's. */
  openClipId?: string | null;
  /** An admin looking at the page as the player sees it: playing a clip marks nothing watched in this browser. */
  preview?: boolean;
  /** The page's own title line, above the video. */
  heading: ReactNode;
  /** Their numbers from the tracked films, after the summary. */
  soFar?: ReactNode;
}

/** The link that opens a player's page on one clip. */
export function clipLink(origin: string, path: string, clipId: string): string {
  return `${origin}${path}?clip=${encodeURIComponent(clipId)}`;
}

export function PlayerClient({ player, clips, roster, summary, coach, followClipIds = [], openClipId = null, preview = false, heading, soFar }: Props) {
  const playerRef = useRef<PlayerHandle>(null);
  const speed = useSpeed();
  // A shared link's clip is the page's clip from the first render; it loads into the player once that is ready.
  const [linked] = useState(() => (openClipId ? (clips.find((c) => c.id === openClipId) ?? null) : null));
  const [activeId, setActiveId] = useState<string | null>(linked?.id ?? null);
  const [nowPlaying, setNowPlaying] = useState<ClipWithFilm | null>(linked);
  // Bumped on every play, so the clip's paused-frame drawings pause playback again.
  const [pass, setPass] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const { strokes, load: loadStrokes } = useClipStrokes(setError);
  const playSeq = useRef(0);
  // The clip being watched zoomed in on the player (their own boxes, fetched when asked for), if any.
  const [following, setFollowing] = useState<{ clip: ClipWithFilm; path: PathPoint[]; pass: number } | null>(null);
  // "Play all": the clips in page order, played one after another; null when playing one clip at a time.
  const [queueAt, setQueueAt] = useState<number | null>(null);
  // Clips played in this browser; NOT_READ on the server and during hydration, so nothing is marked new there.
  const [watched, setWatched] = useStoredSetting(watchedClips, NOT_READ);
  const seen = useMemo(() => (watched === NOT_READ ? null : new Set(watched)), [watched]);
  const markWatched = useCallback(
    (id: string) => {
      if (!preview) setWatched(addWatched(watchedClips.get(), id));
    },
    [setWatched, preview],
  );
  const newCount = seen ? clips.filter((c) => !seen.has(c.id)).length : 0;
  // Which kind of clip the list shows (and Play all plays); null for all of them.
  const [only, setOnly] = useState<ClipTag | null>(null);
  const counts = useMemo(() => {
    const c = new Map<ClipTag, number>();
    for (const clip of clips) c.set(clip.tag, (c.get(clip.tag) ?? 0) + 1);
    return c;
  }, [clips]);
  // What was typed in the search box (shown from CLIP_SEARCH_FROM clips): note, film title or date.
  const [query, setQuery] = useState("");
  // "Only new": the clips that were new when it was turned on, so one does not vanish as soon as it is played.
  const [onlyNewIds, setOnlyNewIds] = useState<ReadonlySet<string> | null>(null);
  const shown = useMemo(
    () => clips.filter((c) => (!only || c.tag === only) && (!onlyNewIds || onlyNewIds.has(c.id)) && clipMatches(c, query)),
    [clips, only, onlyNewIds, query],
  );

  const groups = useMemo(() => {
    const map = new Map<string, { film: ClipWithFilm["film"]; clips: ClipWithFilm[] }>();
    for (const clip of shown) {
      const group = map.get(clip.film.id) ?? { film: clip.film, clips: [] };
      group.clips.push(clip);
      map.set(clip.film.id, group);
    }
    return [...map.values()];
  }, [shown]);
  // Page order: film by film, as the list shows them.
  const ordered = useMemo(() => groups.flatMap((g) => g.clips), [groups]);

  // A clip plays once its drawings are in (or after a short wait), so a drawing on its first frame still pauses there.
  const play = useCallback(
    (clip: ClipWithFilm, inQueue = false) => {
      if (!inQueue) setQueueAt(null);
      markWatched(clip.id);
      setActiveId(clip.id);
      setNowPlaying(clip);
      setPass((n) => n + 1);
      setError(null);
      setFollowing(null);
      const seq = ++playSeq.current;
      void loadStrokes(clip.id).then(() => {
        if (seq === playSeq.current) playerRef.current?.load(clip.film.youtubeId, { start: clip.startSec, end: clip.endSec });
      });
      document.getElementById(`clip-${clip.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    },
    [loadStrokes, markWatched],
  );

  // "Follow me": the embed zoomed in on the player, once the drawings and their own boxes are in.
  const follow = useCallback(
    async (clip: ClipWithFilm) => {
      setActiveId(clip.id);
      setNowPlaying(clip);
      setError(null);
      setQueueAt(null);
      ++playSeq.current;
      if (playerRef.current?.isPlaying()) playerRef.current.toggle();
      const seq = playSeq.current;
      try {
        const [{ path }] = await Promise.all([api<{ path: PathPoint[] }>(`/api/clips/${clip.id}/follow`), loadStrokes(clip.id)]);
        if (seq !== playSeq.current) return;
        markWatched(clip.id);
        setFollowing({ clip, path, pass: Date.now() });
      } catch (e) {
        if (seq === playSeq.current) setError(`Could not load your follow view: ${e instanceof Error ? e.message : "something went wrong"}.`);
      }
    },
    [loadStrokes, markWatched],
  );

  const playAt = (k: number) => {
    const clip = ordered[k];
    if (!clip) {
      setQueueAt(null);
      return;
    }
    setQueueAt(k);
    play(clip, true);
  };
  // Loop: the clip plays again from its start until it is turned off.
  const [loop, setLoop] = useState(false);
  // In "Play all", the end of one clip starts the next; the last one ends the run. Loop wins over moving on.
  const clipEnded = () => {
    if (loop && nowPlaying) play(nowPlaying, queueAt !== null);
    else if (queueAt !== null) playAt(queueAt + 1);
  };

  // YouTube reports ready more than once; the linked clip plays on the first.
  const opened = useRef(false);
  const playerReady = () => {
    if (opened.current || !linked) return;
    opened.current = true;
    play(linked);
  };

  const copyLink = async (clip: { id: string }) => {
    try {
      await navigator.clipboard.writeText(clipLink(window.location.origin, window.location.pathname, clip.id));
      return true;
    } catch {
      return false;
    }
  };

  // The next (1) or previous (-1) clip in the list, or in the Play all run; nothing past either end.
  const step = (d: 1 | -1) => {
    if (queueAt !== null) {
      if (ordered[queueAt + d]) playAt(queueAt + d);
      return;
    }
    const at = ordered.findIndex((c) => c.id === activeId);
    const next = ordered[at < 0 ? (d > 0 ? 0 : ordered.length - 1) : at + d];
    if (next) play(next);
  };

  const playPause = () => {
    if (nowPlaying) playerRef.current?.toggle();
    else if (ordered[0]) play(ordered[0]);
  };

  // A sideways swipe under the video (phones): left for the next clip, right for the previous one. Touches on
  // the video itself go to YouTube's frame and never reach the page.
  const swipeFrom = useRef<{ x: number; y: number } | null>(null);
  const swipeStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    swipeFrom.current = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  };
  const swipeEnd = (e: React.TouchEvent) => {
    const from = swipeFrom.current;
    const t = e.changedTouches[0];
    swipeFrom.current = null;
    if (!from || !t || following) return;
    const dx = t.clientX - from.x;
    const dy = t.clientY - from.y;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > 2 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
  };

  // Keys, never while typing: Space plays or pauses, N and P move through the list, R plays the clip again.
  // Re-added each render so it always sees the current list and clip.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey || following) return;
      const key = e.key.toLowerCase();
      if (key === " ") {
        if (el.closest("button, a")) return;
        e.preventDefault();
        playPause();
      } else if (key === "n" || key === "p") {
        step(key === "n" ? 1 : -1);
      } else if (key === "r" && nowPlaying) {
        play(nowPlaying, queueAt !== null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const first = clips[0];
  if (!first) {
    return (
      <div className="space-y-4">
        {heading}
        {soFar}
        <div className="empty rounded-lg p-6">
          {coach
            ? `No clips for ${player.name} yet. Clips appear here once they are tagged with their name in a film review.`
            : "No clips for you yet. They appear here once your coach tags you in a film review."}
        </div>
      </div>
    );
  }

  return (
    <div data-bay className="flex flex-col gap-4 lg:grid lg:h-full lg:min-h-[35rem] lg:grid-cols-[minmax(0,1fr)_25.5rem] lg:gap-0">
      {/* On a phone its parts join the page's own column: the video stays in view over the clips, the summary follows them. */}
      <div className="contents lg:relative lg:block lg:min-h-0 lg:space-y-3 lg:overflow-y-auto lg:px-4 lg:py-3">
        {heading}
        <div onTouchStart={swipeStart} onTouchEnd={swipeEnd} className="sticky top-0 z-20 -mx-4 sticky-bar px-4 pb-2 sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:p-0">
          {following && (
            <FollowFrame
              key={following.pass}
              videoId={following.clip.film.youtubeId}
              range={{ start: following.clip.startSec, end: following.clip.endSec }}
              path={following.path}
              strokes={strokes.get(following.clip.id) ?? NO_STROKES}
              pass={following.pass}
            />
          )}
          {/* Kept mounted while following, so going back to a normal clip does not rebuild the embed. */}
          <div className={following ? "hidden" : "lg:mx-auto lg:max-w-[calc((100dvh-20rem)*16/9)]"}>
            <YouTubePlayer ref={playerRef} videoId={first.film.youtubeId} onReady={playerReady} onTick={(_, isPlaying) => setPlaying(isPlaying)} onClipEnd={clipEnded} rate={speed}>
              {/* The coach's drawings on the clip, replayed in time with it; read-only here. */}
              <StrokeLayer player={playerRef} strokes={(nowPlaying && strokes.get(nowPlaying.id)) || NO_STROKES} pass={pass} />
            </YouTubePlayer>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 lg:mt-3">
            {!following && (
              <Button variant="ghost" size="icon" type="button" className="text-foreground" onClick={playPause} aria-label={playing ? "Pause" : "Play"} title="Play or pause (Space)">
                {playing ? <Pause aria-hidden fill="currentColor" strokeWidth={0} /> : <PlayIcon className="size-4" />}
              </Button>
            )}
            {ordered.length > 1 && !following && queueAt === null && (
              <div className="flex" role="group" aria-label="Clip by clip">
                <Button variant="ghost" size="icon" type="button" onClick={() => step(-1)} aria-label="Previous clip" title="Previous clip (P)">
                  <SkipBack aria-hidden />
                </Button>
                <Button variant="ghost" size="icon" type="button" onClick={() => step(1)} aria-label="Next clip" title="Next clip (N)">
                  <SkipForward aria-hidden />
                </Button>
              </div>
            )}
            <SpeedControl />
            <span className="flex-1" />
            {!following && (
              <Button variant={loop ? "default" : "outline"} type="button" aria-pressed={loop} onClick={() => setLoop(!loop)} title="Play the clip again from its start each time it ends">
                <Repeat aria-hidden />
                Loop clip
              </Button>
            )}
            {ordered.length > 1 && !following && (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Play all">
                {queueAt === null ? (
                  <Button type="button" onClick={() => playAt(0)}>
                    <PlayIcon />
                    Play all ({ordered.length})
                  </Button>
                ) : (
                  <>
                    <Button variant="outline" type="button" disabled={queueAt === 0} onClick={() => playAt(queueAt - 1)}>
                      Previous
                    </Button>
                    <Button variant="outline" type="button" disabled={queueAt >= ordered.length - 1} onClick={() => playAt(queueAt + 1)}>
                      Next
                    </Button>
                    <Button
                      variant="outline"
                      type="button"
                      onClick={() => {
                        setQueueAt(null);
                        if (playerRef.current?.isPlaying()) playerRef.current.toggle();
                      }}
                    >
                      Stop
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-[0.8125rem] text-muted-foreground">
            <p aria-live="polite">
              {nowPlaying
                ? `${queueAt !== null ? `Clip ${queueAt + 1} of ${ordered.length}: ` : ""}${filmName(nowPlaying.film.title, nowPlaying.film.filmedOn).display} - ${formatRange({ start: nowPlaying.startSec, end: nowPlaying.endSec })}`
                : "Tap a clip to play it here."}
            </p>
            <p className="hidden text-xs lg:block" data-keys>
              <Kbd>Space</Kbd> play or pause, <Kbd>N</Kbd> next clip, <Kbd>P</Kbd> previous, <Kbd>R</Kbd> play again
            </p>
          </div>
          {error && (
            <p role="alert" className="mt-1 text-sm text-negative">
              {error}
            </p>
          )}
        </div>
        <div className="flat space-y-4 max-lg:order-1 lg:pt-3">
          {(coach || summary) && <SummaryPanel player={player} clips={clips} initial={summary} canWrite={coach} onCite={play} />}
          {soFar}
        </div>
      </div>

      <aside aria-label="Clips" className="min-w-0 lg:relative lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:border-l lg:border-border lg:bg-card lg:px-4 lg:pt-3 lg:pb-6">
        <div className="space-y-3 pb-3">
          <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground">
            <h2 className="mr-auto text-[0.9375rem] font-semibold text-foreground">
              Clips <span className="tnum font-normal text-muted-foreground">{clips.length}</span>
            </h2>
            {seen && (
              <span className="flex items-center gap-2" data-watched>
                <span
                  className="h-1 w-14 overflow-hidden rounded-full bg-foreground/15"
                  role="progressbar"
                  aria-label="Clips watched"
                  aria-valuemin={0}
                  aria-valuemax={clips.length}
                  aria-valuenow={clips.length - newCount}
                >
                  <span className="block h-full bg-foreground" style={{ width: `${((clips.length - newCount) / clips.length) * 100}%` }} />
                </span>
                <span className="tabular-nums">
                  {clips.length - newCount} of {clips.length} watched
                </span>
              </span>
            )}
          </div>
          {counts.size > 1 && (
            <div className={segmentGroupClass} role="group" aria-label="Show clips">
              {([null, ...CLIP_TAGS.filter((t) => counts.has(t))] as (ClipTag | null)[]).map((tag) => (
                <button
                  key={tag ?? "all"}
                  type="button"
                  aria-pressed={only === tag}
                  onClick={() => {
                    setOnly(tag);
                    setQueueAt(null);
                  }}
                  className={segmentItemClass(only === tag, "px-2 text-[0.8125rem]")}
                >
                  {tag ? TAG_LABELS[tag] : "All"} <span className="tnum font-normal text-muted-foreground">{tag ? counts.get(tag) : clips.length}</span>
                </button>
              ))}
            </div>
          )}
          {seen && (newCount > 0 || onlyNewIds) && (
            <div className="flex items-center gap-3 text-[0.8125rem] text-muted-foreground">
              {newCount > 0 && (
                <span data-new-count>
                  {newCount} new {newCount === 1 ? "clip" : "clips"}
                </span>
              )}
              <Button
                variant={onlyNewIds ? "default" : "outline"}
                size="sm"
                type="button"
                aria-pressed={onlyNewIds !== null}
                onClick={() => {
                  setOnlyNewIds(onlyNewIds ? null : new Set(clips.filter((c) => !seen.has(c.id)).map((c) => c.id)));
                  setQueueAt(null);
                }}
              >
                Only new
              </Button>
            </div>
          )}
          {clips.length >= CLIP_SEARCH_FROM && (
            <Input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setQueueAt(null);
              }}
              placeholder="Search clips by note, film or date"
              aria-label="Search clips"
            />
          )}
          {query && shown.length === 0 && <p className="empty rounded-lg p-5">No clips match “{query}”.</p>}
        </div>
        {groups.map(({ film, clips: filmClips }) => (
          <section key={film.id} aria-label={film.title} className="pb-4">
            <h3 className="pb-2 text-[0.8125rem] font-medium text-muted-foreground">{filmName(film.title, film.filmedOn).display}</h3>
            <ul className="-mx-4 border-b border-border sm:-mx-6 lg:-mx-4">
              {filmClips.map((clip) => (
                <ClipCard
                  key={clip.id}
                  clip={clip}
                  roster={roster}
                  active={clip.id === activeId}
                  hidePlayers
                  onPlay={() => play(clip)}
                  onFollow={followClipIds.includes(clip.id) ? () => void follow(clip) : undefined}
                  followLabel="Follow me"
                  onCopyLink={copyLink}
                  isNew={seen !== null && !seen.has(clip.id)}
                />
              ))}
            </ul>
          </section>
        ))}
      </aside>
    </div>
  );
}
