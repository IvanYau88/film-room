"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";
import { api } from "@/lib/api";
import { PlaybackClock } from "@/lib/playback-clock";
import { fieldLines, type Vec2 } from "@/tracking/field";
import { discOnMap, markPairs, playersAt, type FieldMapWindow, type MapPlayer } from "@/tracking/field-map";
import type { Team } from "@/tracking/field-metrics";
import type { TrackingRunInfo } from "@/tracking/types";
import type { Player } from "@/lib/types";
import type { PlayerHandle } from "./youtube-player";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { btn } from "./ui";

/** Seconds of positions per request (the route allows 30). */
const WINDOW_SEC = 20;
/** Windows kept: the one playing, the next, and a couple behind for seeking back. */
const KEEP_WINDOWS = 4;
/** The diagram redraws at most this often while playing. */
const DRAW_HZ = 30;

/** Fixed colours, the same in light and dark: a grass field with chalk lines reads as a field in both. */
const COLOURS = {
  grass: "#24573a",
  endzone: "#1d4a31",
  chalk: "rgb(255 255 255 / 0.75)",
  A: "#4f8ff7",
  B: "#f5a524",
  unknown: "#9aa4b5",
  disc: "#ffffff",
};

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  roster: Player[];
  player: RefObject<PlayerHandle | null>;
  /** Changes when names, teams or the field mapping change, so positions are read again. */
  version: string;
}

type MapResponse = FieldMapWindow & { opponentsMarked: boolean };

/**
 * Films whose map is turned end for end, per browser: the coach lines the map up with the camera's side of
 * the field, which differs by venue, so it is remembered per film.
 */
const flippedSetting = storedSetting<string[]>(
  "film-room:map-flipped",
  (raw) => {
    try {
      const v: unknown = JSON.parse(raw ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  },
  (ids) => (ids.length ? JSON.stringify(ids) : null),
);

/**
 * A bird's-eye diagram of the field beside the video: everyone in play as a dot in their team's colour, a
 * line from each player to the opponent marking them, and the disc with a short trail. Follows the video as
 * it plays, read every animation frame like the overlays.
 */
export function FieldMap({ filmId, run, roster, player, version }: Props) {
  const key = `${filmId}:${run.id}:${run.youtubeOffsetSec}:${version}`;
  // Loaded windows and a failed load belong to one key; a new key starts empty.
  const [loaded, setLoaded] = useState<{ key: string; windows: Map<number, MapResponse> }>({ key: "", windows: new Map() });
  const [failed, setFailed] = useState("");
  const [t, setT] = useState(0);
  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);
  const [flippedFilms, setFlippedFilms] = useStoredSetting(flippedSetting, []);
  const flipped = flippedFilms.includes(filmId);
  const windows = useMemo(() => (loaded.key === key ? loaded.windows : new Map<number, MapResponse>()), [loaded, key]);
  const error = failed === key;

  useEffect(() => {
    const got = new Map<number, MapResponse>();
    const loading = new Set<number>();
    const clock = new PlaybackClock();
    let stopped = false;
    let raf = 0;
    let lastDraw = -Infinity;
    let lastT = NaN;
    const want = (start: number) => {
      if (start < 0 || got.has(start) || loading.has(start)) return;
      loading.add(start);
      api<MapResponse>(`/api/films/${filmId}/tracking/field/map?from=${start}&to=${start + WINDOW_SEC}`)
        .then((w) => {
          if (stopped) return;
          got.set(start, w);
          const far = [...got.keys()].sort((a, b) => Math.abs(a - start) - Math.abs(b - start)).slice(KEEP_WINDOWS);
          for (const k of far) got.delete(k);
          setLoaded({ key, windows: new Map(got) });
        })
        .catch(() => !stopped && setFailed(key))
        .finally(() => loading.delete(start));
    };

    const tick = (ms: number) => {
      raf = requestAnimationFrame(tick);
      const p = player.current;
      if (!p) return;
      clock.observe(p.getTime(), p.isPlaying(), p.getPlaybackRate(), ms);
      const now = clock.timeAt(ms);
      const start = Math.floor(now / WINDOW_SEC) * WINDOW_SEC;
      want(start);
      want(start + WINDOW_SEC);
      if (ms - lastDraw >= 1000 / DRAW_HZ && now !== lastT) {
        lastDraw = ms;
        lastT = now;
        setT(now);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
    // `key` covers the film, run and everything the positions depend on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const current = windows.get(Math.floor(t / WINDOW_SEC) * WINDOW_SEC) ?? null;
  // Positions either side of a window's edge: the frames of both windows, in order.
  const frames = useMemo(
    () => [...windows.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, w]) => w.frames),
    [windows],
  );
  const flights = useMemo(() => {
    const seen = new Map<number, MapResponse["flights"][number]>();
    for (const w of windows.values()) for (const f of w.flights) if (!seen.has(f.flightId)) seen.set(f.flightId, f);
    return [...seen.values()];
  }, [windows]);
  const placed = playersAt(frames, t);
  const found = discOnMap(flights, placed, t);

  if (!current) {
    return <p className="text-sm text-soft">{error ? "Could not load the field map." : "Loading the field map…"}</p>;
  }
  const { field } = current;
  // Turned end for end: each point to the opposite corner, so names stay upright.
  const turn = ([x, y]: Vec2): Vec2 => (flipped ? [field.length - x, field.width - y] : [x, y]);
  const players = placed.map((p) => ({ ...p, at: turn(p.at) }));
  const pairs = markPairs(players);
  const disc = found && { ...found, at: turn(found.at), trail: found.trail.map(turn) };
  const pad = 4;
  const view = `${-pad} ${-pad} ${field.length + 2 * pad} ${field.width + 2 * pad}`;
  const ours = current.opponentsMarked ? oursOf(players) : null;
  const teamLabel = (team: Team) => (ours ? (team === ours ? "Us" : "Them") : `Team ${team === "A" ? 1 : 2}`);
  const counts = { A: players.filter((p) => p.team === "A").length, B: players.filter((p) => p.team === "B").length };

  return (
    <div className="space-y-2" data-field-map>
      <svg
        viewBox={view}
        className="w-full rounded-lg"
        role="img"
        aria-label={`Field map: ${players.length} players${disc ? ", the disc" : ""}`}
      >
        <rect x={-pad} y={-pad} width={field.length + 2 * pad} height={field.width + 2 * pad} fill={COLOURS.grass} />
        {field.endzone > 0 && (
          <>
            <rect x={0} y={0} width={field.endzone} height={field.width} fill={COLOURS.endzone} />
            <rect x={field.length - field.endzone} y={0} width={field.endzone} height={field.width} fill={COLOURS.endzone} />
          </>
        )}
        {fieldLines(field).map(([a, b]) => [turn(a), turn(b)] as const).map(([a, b], k) => (
          <line key={k} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={COLOURS.chalk} strokeWidth={0.25} />
        ))}
        {pairs.map(([a, b]) => (
          <line
            key={`${a.trackId}-${b.trackId}`}
            data-mark-pair
            x1={a.at[0]}
            y1={a.at[1]}
            x2={b.at[0]}
            y2={b.at[1]}
            stroke="rgb(255 255 255 / 0.55)"
            strokeWidth={0.3}
            strokeDasharray="0.8 0.5"
          />
        ))}
        {players.map((p) => (
          <Dot key={p.trackId} p={p} name={p.playerId ? names.get(p.playerId) ?? null : null} />
        ))}
        {disc && (
          <g data-disc>
            {disc.trail.length > 1 && (
              <polyline
                points={disc.trail.map(([x, y]) => `${x},${y}`).join(" ")}
                fill="none"
                stroke={COLOURS.disc}
                strokeOpacity={0.6}
                strokeWidth={0.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            <circle cx={disc.at[0]} cy={disc.at[1]} r={disc.flying ? 1.1 : 0.9} fill={COLOURS.disc} stroke="#111827" strokeWidth={0.15} />
          </g>
        )}
      </svg>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-soft">
        {(["A", "B"] as const).map((team) => (
          <span key={team} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: COLOURS[team] }} />
            {teamLabel(team)} <span className="tabular-nums">{counts[team]}</span>
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block w-4 border-t border-dashed border-current" />
          Marking (within 5 m)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2 rounded-full border border-current bg-white" />
          Disc
        </span>
        <button
          type="button"
          aria-pressed={flipped}
          onClick={() => setFlippedFilms(flipped ? flippedFilms.filter((id) => id !== filmId) : [...flippedFilms, filmId])}
          className={`${btn} ml-auto px-2 py-0.5 text-xs`}
          title="Turn the map end for end, to match the side the camera is on"
        >
          Flip ends
        </button>
      </div>
      <p className="text-xs text-soft">
        From the field mapping and shirt colours: an estimate. Mapped moments only; the disc is shown in flight and with the
        catcher until the next throw.
      </p>
    </div>
  );
}

/** Our team, when the coach has marked the other one: the colour most named players wear. */
function oursOf(players: readonly MapPlayer[]): Team | null {
  let a = 0;
  let b = 0;
  for (const p of players) {
    if (!p.playerId) continue;
    if (p.team === "A") a++;
    else if (p.team === "B") b++;
  }
  return a === b ? null : a > b ? "A" : "B";
}

function Dot({ p, name }: { p: MapPlayer; name: string | null }) {
  const colour = p.team ? COLOURS[p.team] : COLOURS.unknown;
  const first = name?.split(" ")[0] ?? null;
  return (
    <g data-player={p.team ?? "unknown"}>
      <circle cx={p.at[0]} cy={p.at[1]} r={1.5} fill={colour} stroke="#0b1220" strokeWidth={0.3} />
      {first && (
        <text
          x={p.at[0]}
          y={p.at[1] - 2.2}
          textAnchor="middle"
          fontSize={2.6}
          fill="#ffffff"
          stroke="#0b1220"
          strokeWidth={0.5}
          paintOrder="stroke"
        >
          {first}
        </text>
      )}
    </g>
  );
}
