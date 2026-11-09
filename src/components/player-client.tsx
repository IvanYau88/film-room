"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { formatRange } from "@/lib/clip-range";
import type { ClipWithFilm, Player, PlayerSummary } from "@/lib/types";
import type { Stroke } from "@/pen/strokes";
import { ClipCard } from "./clip-card";
import { StrokeLayer } from "./stroke-layer";
import { SummaryPanel } from "./summary-panel";
import { useClipStrokes } from "./use-clip-strokes";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";

const NO_STROKES: Stroke[] = [];

interface Props {
  player: Player;
  clips: ClipWithFilm[];
  roster: Player[];
  summary: PlayerSummary | null;
  /** The coach's view: may write the summary. A player's page is read-only. */
  coach: boolean;
}

export function PlayerClient({ player, clips, roster, summary, coach }: Props) {
  const playerRef = useRef<PlayerHandle>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [nowPlaying, setNowPlaying] = useState<ClipWithFilm | null>(null);
  // Bumped on every play, so the clip's paused-frame drawings pause playback again.
  const [pass, setPass] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { strokes, load: loadStrokes } = useClipStrokes(setError);
  const playSeq = useRef(0);

  const groups = useMemo(() => {
    const map = new Map<string, { film: ClipWithFilm["film"]; clips: ClipWithFilm[] }>();
    for (const clip of clips) {
      const group = map.get(clip.film.id) ?? { film: clip.film, clips: [] };
      group.clips.push(clip);
      map.set(clip.film.id, group);
    }
    return [...map.values()];
  }, [clips]);

  // A clip plays once its drawings are in (or after a short wait), so a drawing on its first frame still pauses there.
  const play = useCallback(
    (clip: ClipWithFilm) => {
      setActiveId(clip.id);
      setNowPlaying(clip);
      setPass((n) => n + 1);
      setError(null);
      const seq = ++playSeq.current;
      void loadStrokes(clip.id).then(() => {
        if (seq === playSeq.current) playerRef.current?.load(clip.film.youtubeId, { start: clip.startSec, end: clip.endSec });
      });
      document.getElementById(`clip-${clip.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    },
    [loadStrokes],
  );

  const first = clips[0];
  if (!first) {
    return (
      <div className="rounded-2xl border border-dashed border-line p-6 text-soft">
        {coach
          ? `No clips for ${player.name} yet. Clips appear here once they are tagged with their name in a film review.`
          : "No clips for you yet. They appear here once your coach tags you in a film review."}
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)] lg:items-start">
      <div className="min-w-0 space-y-4 lg:order-1">
        {(coach || summary) && <SummaryPanel player={player} clips={clips} initial={summary} canWrite={coach} onCite={play} />}
        {groups.map(({ film, clips: filmClips }) => (
          <section key={film.id} aria-label={film.title}>
            <h2 className="mb-2 text-base font-semibold leading-snug">
              {film.title}{" "}
              <span className="font-normal text-soft">
                {new Date(`${film.filmedOn}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "medium" })}
              </span>
            </h2>
            <ul className="space-y-2">
              {filmClips.map((clip) => (
                <div key={clip.id} id={`clip-${clip.id}`}>
                  <ClipCard clip={clip} roster={roster} active={clip.id === activeId} hidePlayers onPlay={() => play(clip)} />
                </div>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div className="sticky top-0 z-20 -mx-4 bg-chalk px-4 pb-2 pt-2 sm:-mx-6 sm:px-6 lg:order-2 lg:top-4 lg:mx-0 lg:p-0">
        <YouTubePlayer ref={playerRef} videoId={first.film.youtubeId}>
          {/* The coach's drawings on the clip, replayed in time with it; read-only here. */}
          <StrokeLayer player={playerRef} strokes={(nowPlaying && strokes.get(nowPlaying.id)) || NO_STROKES} pass={pass} />
        </YouTubePlayer>
        <p className="mt-2 text-sm text-soft" aria-live="polite">
          {nowPlaying
            ? `${nowPlaying.film.title} - ${formatRange({ start: nowPlaying.startSec, end: nowPlaying.endSec })}`
            : "Tap a clip to play it here."}
        </p>
        {error && (
          <p role="alert" className="mt-1 text-sm text-negative">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
