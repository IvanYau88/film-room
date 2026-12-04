"use client";

import { useEffect, useId, useMemo, useState, type RefObject } from "react";
import { api } from "@/lib/api";
import { PlaybackClock } from "@/lib/playback-clock";
import { fieldLines, type Vec2 } from "@/tracking/field";
import { COLOUR_PARTS, DEFAULT_VIEW, nextRotation, PALETTE, parseViews, rotatePoint, viewSize, type ColourPart, type MapView, type PaletteName } from "./map-view";
import { discOnMap, markPairs, openLanes, playersAt, type FieldMapWindow, type MapPlayer } from "@/tracking/field-map";
import type { Team } from "@/tracking/field-metrics";
import type { TrackingRunInfo } from "@/tracking/types";
import type { Player } from "@/lib/types";
import type { PlayerHandle } from "./youtube-player";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { btn, field as fieldClass } from "./ui";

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
  // Used when the tracker read no shirt colours, or two too alike to tell apart.
  A: "#4f8ff7",
  B: "#f5a524",
  unknown: "#9aa4b5",
  disc: "#ffffff",
};
/** Two shirt colours closer than this (RGB distance) are drawn in the fixed colours instead. */
const MIN_COLOUR_GAP = 60;

type Rgb = [number, number, number];

/** Each team's dot colour: the film's shirt colours when the tracker read two that differ, else the fixed ones. */
export function teamColours(colors: Partial<Record<Team, Rgb>> | undefined): Record<Team, string> {
  const a = colors?.A;
  const b = colors?.B;
  if (!a || !b || Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < MIN_COLOUR_GAP) return { A: COLOURS.A, B: COLOURS.B };
  return { A: `rgb(${a.join(" ")})`, B: `rgb(${b.join(" ")})` };
}

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  roster: Player[];
  player: RefObject<PlayerHandle | null>;
  /** Changes when names, teams or the field mapping change, so positions are read again. */
  version: string;
}

type MapResponse = FieldMapWindow & { opponentsMarked: boolean; colors?: Partial<Record<Team, Rgb>> };

/** Each film's map view (rotation and colours), per browser (`map-view.ts`). */
const viewsSetting = storedSetting<Record<string, MapView>>("film-room:map-view", parseViews, (v) =>
  Object.keys(v).length ? JSON.stringify(v) : null,
);
/** Films flipped end for end before rotation came in: they open turned 180 degrees. */
const oldFlipped = storedSetting<string[]>(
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

const PART_LABELS: Record<ColourPart, string> = { A: "Team 1", B: "Team 2", disc: "Disc", space: "Open space" };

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
  const [views, setViews] = useStoredSetting(viewsSetting, {});
  const [flippedBefore] = useStoredSetting(oldFlipped, []);
  const mapView: MapView = views[filmId] ?? (flippedBefore.includes(filmId) ? { ...DEFAULT_VIEW, rotation: 180 } : DEFAULT_VIEW);
  const setView = (v: MapView) => setViews({ ...views, [filmId]: v });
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
  const glow = `map-glow-${useId().replace(/:/g, "")}`;
  const placed = playersAt(frames, t);
  const found = discOnMap(flights, placed, t);

  if (!current) {
    return <p className="text-sm text-soft">{error ? "Could not load the field map." : "Loading the field map…"}</p>;
  }
  const { field } = current;
  const { rotation } = mapView;
  // Worked out on the field, then each point moved to where the turned drawing has it, so names stay upright.
  const turn = (pt: Vec2): Vec2 => rotatePoint(pt, field.length, field.width, rotation);
  // Open space: from the player holding the disc, the cones the other team leaves (`openLanes`).
  const holder = found?.holder != null ? placed.find((p) => p.trackId === found.holder) : undefined;
  const lanes =
    found && holder?.team
      ? openLanes(found.at, placed.filter((p) => p.team !== null && p.team !== holder.team).map((p) => p.at), field).map(turn)
      : null;
  const players = placed.map((p) => ({ ...p, at: turn(p.at) }));
  // Distances do not change with the turn, so the pairs come from the drawn points.
  const pairs = markPairs(players);
  const disc = found && { ...found, at: turn(found.at), trail: found.trail.map(turn) };
  const shirts = teamColours(current.colors);
  const picked = (part: ColourPart): string | null => {
    const name = mapView.colours[part];
    return name ? PALETTE[name].css : null;
  };
  const colours = { A: picked("A") ?? shirts.A, B: picked("B") ?? shirts.B };
  const discColour = picked("disc") ?? COLOURS.disc;
  const spaceColour = picked("space") ?? (holder?.team ? colours[holder.team] : "#ffffff");
  const [w, h] = viewSize(field.length, field.width, rotation);
  const pad = 4;
  const view = `${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`;
  /** An axis-aligned field rectangle where the turned drawing has it. */
  const box = (x0: number, y0: number, x1: number, y1: number) => {
    const [a, b] = [turn([x0, y0]), turn([x1, y1])];
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.abs(a[0] - b[0]), height: Math.abs(a[1] - b[1]) };
  };
  const ours = current.opponentsMarked ? oursOf(players) : null;
  const teamLabel = (team: Team) => (ours ? (team === ours ? "Us" : "Them") : `Team ${team === "A" ? 1 : 2}`);
  const counts = { A: players.filter((p) => p.team === "A").length, B: players.filter((p) => p.team === "B").length };

  return (
    <div className="space-y-2" data-field-map>
      <svg
        viewBox={view}
        className="mx-auto max-h-[70vh] w-full rounded-lg"
        role="img"
        aria-label={`Field map: ${players.length} players${disc ? ", the disc" : ""}${lanes ? ", open space" : ""}`}
      >
        <defs>
          {/* A soft white halo, so dots of any shirt colour stand out on the grass. */}
          <filter id={glow} x="-100%" y="-100%" width="300%" height="300%">
            <feMorphology in="SourceAlpha" operator="dilate" radius="0.25" result="grown" />
            <feGaussianBlur in="grown" stdDeviation="0.45" result="blur" />
            <feFlood floodColor="#ffffff" floodOpacity="0.85" />
            <feComposite in2="blur" operator="in" result="halo" />
            <feMerge>
              <feMergeNode in="halo" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <rect x={-pad} y={-pad} width={w + 2 * pad} height={h + 2 * pad} fill={COLOURS.grass} />
        {field.endzone > 0 && (
          <>
            <rect {...box(0, 0, field.endzone, field.width)} fill={COLOURS.endzone} />
            <rect {...box(field.length - field.endzone, 0, field.length, field.width)} fill={COLOURS.endzone} />
          </>
        )}
        {fieldLines(field).map(([a, b]) => [turn(a), turn(b)] as const).map(([a, b], k) => (
          <line key={k} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={COLOURS.chalk} strokeWidth={0.25} />
        ))}
        {lanes && (
          <polygon
            data-open-space
            points={lanes.map(([x, y]) => `${x},${y}`).join(" ")}
            fill={spaceColour}
            fillOpacity={0.22}
            stroke={spaceColour}
            strokeOpacity={0.55}
            strokeWidth={0.2}
            strokeLinejoin="round"
          />
        )}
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
          <Dot key={p.trackId} p={p} colour={p.team ? colours[p.team] : COLOURS.unknown} glow={glow} name={p.playerId ? names.get(p.playerId) ?? null : null} />
        ))}
        {disc && (
          <g data-disc>
            {disc.trail.length > 1 && (
              <polyline
                points={disc.trail.map(([x, y]) => `${x},${y}`).join(" ")}
                fill="none"
                stroke={discColour}
                strokeOpacity={0.6}
                strokeWidth={0.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {/* Held, it sits at the holder's shoulder so their dot still shows. */}
            <circle
              cx={disc.at[0] + (disc.holder !== null ? 1.2 : 0)}
              cy={disc.at[1] - (disc.holder !== null ? 1.2 : 0)}
              r={0.7}
              data-colour={discColour}
              fill={discColour}
              stroke="#111827"
              strokeWidth={0.12}
              filter={`url(#${glow})`}
            />
          </g>
        )}
      </svg>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-soft">
        {(["A", "B"] as const).map((team) => (
          <span key={team} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-full ring-1 ring-white/80" style={{ background: colours[team] }} />
            {teamLabel(team)} <span className="tabular-nums">{counts[team]}</span>
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block w-4 border-t border-dashed border-current" />
          Marking (within 5 m)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-1.5 rounded-full ring-1 ring-black/40" style={{ background: discColour }} />
          Disc
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2.5 rounded-sm opacity-60 ring-1 ring-white/50" style={{ background: spaceColour }} />
          Open space from the disc
        </span>
        <button
          type="button"
          onClick={() => setView({ ...mapView, rotation: nextRotation(rotation) })}
          className={`${btn} ml-auto px-2 py-0.5 text-xs`}
          title="Turn the map a quarter turn clockwise, to match the camera"
        >
          Rotate 90° <span className="text-soft">({rotation}°)</span>
        </button>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-soft">Colours</summary>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
          {COLOUR_PARTS.map((part) => (
            <label key={part} className="flex items-center gap-2">
              <span aria-hidden className="inline-block size-3 shrink-0 rounded-full ring-1 ring-white/70" style={{ background: part === "A" ? colours.A : part === "B" ? colours.B : part === "disc" ? discColour : spaceColour }} />
              <span className="w-20 shrink-0">{part === "A" || part === "B" ? teamLabel(part) : PART_LABELS[part]}</span>
              <select
                className={`${fieldClass} min-w-0 flex-1 py-0.5 text-xs`}
                aria-label={`${PART_LABELS[part]} colour`}
                value={mapView.colours[part] ?? ""}
                onChange={(e) => {
                  const colours = { ...mapView.colours };
                  if (e.target.value) colours[part] = e.target.value as PaletteName;
                  else delete colours[part];
                  setView({ ...mapView, colours });
                }}
              >
                <option value="">{part === "A" || part === "B" ? "Shirt colour" : part === "disc" ? "White" : "Team with the disc"}</option>
                {(Object.keys(PALETTE) as PaletteName[]).map((name) => (
                  <option key={name} value={name}>
                    {PALETTE[name].label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </details>
      <p className="text-xs text-soft">
        From the field mapping and shirt colours: an estimate. Rotation and colours are kept for this film in this browser. Mapped moments only. Between throws the disc is shown with
        the catcher or the next thrower, whoever is nearer in time. Open space is where a throw from the disc gets before
        a defender is in the way, shaded in the colour of the team with the disc.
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

function Dot({ p, colour, glow, name }: { p: MapPlayer; colour: string; glow: string; name: string | null }) {
  const first = name?.split(" ")[0] ?? null;
  return (
    <g data-player={p.team ?? "unknown"}>
      <circle cx={p.at[0]} cy={p.at[1]} r={1.4} fill={colour} stroke="#ffffff" strokeWidth={0.3} filter={`url(#${glow})`} />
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
