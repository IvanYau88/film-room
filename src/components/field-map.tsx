"use client";

import { useId, useMemo, useRef, useState, type RefObject } from "react";
import { useAnimationFrameEffect } from "@/hooks/use-animation-frame";
import { api } from "@/lib/api";
import { PlaybackClock } from "@/lib/playback-clock";
import { dropFarWindows, onEnterWindow } from "@/lib/playback-windows";
import { fieldLines, type Vec2 } from "@/tracking/field";
import {
  COLOUR_PARTS,
  DEFAULT_LAYERS,
  DEFAULT_VIEW,
  DOT_SIZES,
  dotOpacity,
  FADED_OPACITY,
  nextRotation,
  PALETTE,
  parseLayers,
  parseViews,
  rotatePoint,
  serializeLayers,
  viewSize,
  type ColourPart,
  type DotSize,
  type Layer,
  type MapLayers,
  type MapView,
  type Others,
  type PaletteName,
} from "./map-view";
import type { Team } from "@/tracking/field-metrics";
import { discOnMap, FOLLOW_TRAIL_SEC, followPath, isFollowed, markPairs, openLanes, playersAt, teamShape, zones, zoneShares, type FieldMapWindow, type Followed, type MapPlayer } from "@/tracking/field-map";
import type { TrackingRunInfo } from "@/tracking/types";
import type { Player } from "@/lib/types";
import type { PlayerHandle } from "./youtube-player";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { saveFile, textDataUrl } from "./save-file";
import { Button } from "@/components/ui/button";
import { useUnits } from "./units";
import { formatDistance } from "@/lib/units";
import { NativeSelect } from "@/components/ui/input";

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
/** The step buttons, seconds back and forward. */
const STEPS = [-5, -1, 1, 5];

/**
 * Save the drawing as a PNG, at `scale` times its size on screen: the SVG drawn onto a canvas, so the file
 * looks like the map does now (rotation, colours, the followed player's path).
 */
export async function saveMapImage(svg: SVGSVGElement, fileName: string, scale = 3): Promise<void> {
  const box = svg.getBoundingClientRect();
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(Math.round(box.width * scale)));
  copy.setAttribute("height", String(Math.round(box.height * scale)));
  const img = new Image();
  await new Promise<void>((done, fail) => {
    img.onload = () => done();
    img.onerror = () => fail(new Error("Could not draw the map"));
    img.src = textDataUrl(new XMLSerializer().serializeToString(copy), "image/svg+xml");
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext("2d")?.drawImage(img, 0, 0);
  saveFile(fileName, canvas.toDataURL("image/png"));
}

/** Two shirt colours closer than this (RGB distance) are drawn in the fixed colours instead. */
const MIN_COLOUR_GAP = 60;

type Rgb = [number, number, number];

const pickedColour = (view: MapView, part: ColourPart): string | null => {
  const name = view.colours[part];
  return name ? PALETTE[name].css : null;
};

/**
 * Each team's dot colour: the coach's pick, else the film's shirt colours when the tracker read two that differ,
 * else the fixed ones.
 */
export function teamColours(colors: Partial<Record<Team, Rgb>> | undefined, view: MapView): Record<Team, string> {
  const a = colors?.A;
  const b = colors?.B;
  const read = a && b && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= MIN_COLOUR_GAP;
  return {
    A: pickedColour(view, "A") ?? (read ? `rgb(${a.join(" ")})` : COLOURS.A),
    B: pickedColour(view, "B") ?? (read ? `rgb(${b.join(" ")})` : COLOURS.B),
  };
}

interface Props {
  filmId: string;
  run: TrackingRunInfo;
  roster: Player[];
  player: RefObject<PlayerHandle | null>;
  /** Changes when names, teams or the field mapping change, so positions are read again. */
  version: string;
  /** In the Game view: the drawing alone with field control, following the player picked there. */
  game?: { follow: Followed | null; onFollow: (who: Followed | null) => void };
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

/** How the coach likes this film's map. */
export function useMapView(filmId: string): [MapView, (v: MapView) => void] {
  const [views, setViews] = useStoredSetting(viewsSetting, {});
  const [flippedBefore] = useStoredSetting(oldFlipped, []);
  const view = views[filmId] ?? (flippedBefore.includes(filmId) ? { ...DEFAULT_VIEW, rotation: 180 } : DEFAULT_VIEW);
  return [view, (v) => setViews({ ...views, [filmId]: v })];
}

/** What the map draws, the same for every film in this browser (`map-view.ts`). */
const layersSetting = storedSetting("film-room:map-layers", parseLayers, serializeLayers);

const LAYER_LABELS: Record<Layer, string> = {
  teamA: "Team 1",
  teamB: "Team 2",
  unknown: "Players with no team",
  names: "Names",
  marking: "Marking lines",
  disc: "Disc",
  discTrail: "Disc trail",
  space: "Open space",
  zones: "Field control",
  trail: "Followed player's path",
  lines: "Field lines",
};
/** What the Game view's map draws, whatever the coach picked for the Map tab. */
const GAME_LAYERS: MapLayers = { ...DEFAULT_LAYERS, show: { ...DEFAULT_LAYERS.show, marking: false, names: false, space: false, zones: true }, others: "show", dotSize: "large" };
const OTHERS_LABELS: Record<Others, string> = { fade: "Fade them", hide: "Hide them", show: "Show as normal" };
const DOT_LABELS: Record<DotSize, string> = { small: "Small", medium: "Medium", large: "Large" };

const PART_LABELS: Record<ColourPart, string> = { A: "Team 1", B: "Team 2", disc: "Disc", space: "Open space" };

/**
 * A bird's-eye diagram of the field beside the video: everyone in play as a dot in their team's colour, a
 * line from each player to the opponent marking them, and the disc with a short trail. Follows the video as
 * it plays, read every animation frame like the overlays.
 */
export function FieldMap({ filmId, run, roster, player, version, game }: Props) {
  // Counts the coach's "Try again": a window that failed is otherwise asked for only on entering it, never while paused on it.
  const [attempt, setAttempt] = useState(0);
  const key = `${filmId}:${run.id}:${run.youtubeOffsetSec}:${version}:${attempt}`;
  // Loaded windows and a failed load belong to one key; a new key starts empty.
  const [loaded, setLoaded] = useState<{ key: string; windows: Map<number, MapResponse> }>({ key: "", windows: new Map() });
  const [failed, setFailed] = useState("");
  const [t, setT] = useState(0);
  const [ownFollow, setOwnFollow] = useState<Followed | null>(null);
  const follow = game ? game.follow : ownFollow;
  const setFollow = game ? game.onFollow : setOwnFollow;
  const [saving, setSaving] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);
  const [units] = useUnits();
  const [mapView, setView] = useMapView(filmId);
  const [ownLayers, setLayers] = useStoredSetting(layersSetting, DEFAULT_LAYERS);
  const layers = game ? GAME_LAYERS : ownLayers;
  const { show } = layers;
  const toggle = (l: Layer) => setLayers({ ...layers, show: { ...show, [l]: !show[l] } });
  const windows = useMemo(() => (loaded.key === key ? loaded.windows : new Map<number, MapResponse>()), [loaded, key]);
  const error = failed === key;

  useAnimationFrameEffect(() => {
    const got = new Map<number, MapResponse>();
    const loading = new Set<number>();
    const clock = new PlaybackClock();
    let stopped = false;
    let lastDraw = -Infinity;
    let lastT = NaN;
    const want = (start: number) => {
      if (start < 0 || got.has(start) || loading.has(start)) return;
      loading.add(start);
      api<MapResponse>(`/api/films/${filmId}/tracking/field/map?from=${start}&to=${start + WINDOW_SEC}`)
        .then((w) => {
          if (stopped) return;
          got.set(start, w);
          dropFarWindows(got, playing, KEEP_WINDOWS);
          setLoaded({ key, windows: new Map(got) });
        })
        .catch(() => !stopped && setFailed(key))
        .finally(() => loading.delete(start));
    };
    const enter = onEnterWindow(WINDOW_SEC, want);
    let playing = 0;

    const tick = (ms: number) => {
      const p = player.current;
      if (!p) return;
      clock.observe(p.getTime(), p.isPlaying(), p.getPlaybackRate(), ms);
      const now = clock.timeAt(ms);
      playing = enter(now);
      if (ms - lastDraw >= 1000 / DRAW_HZ && now !== lastT) {
        lastDraw = ms;
        lastT = now;
        setT(now);
      }
    };
    return {
      frame: tick,
      stop: () => {
        stopped = true;
      },
    };
  }, [key, filmId, player]);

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
  // The follow menu only changes when a window or roster changes, never on a playback tick.
  const followable = useMemo(() => game ? [] : [...new Set(frames.flatMap((f) => f.players.map((p) => p.playerId)).filter((id): id is string => id !== null))]
    .map((id) => ({ id, name: names.get(id) ?? "Unknown" }))
    .sort((a, b) => a.name.localeCompare(b.name)), [frames, names, game]);
  const glow = `map-glow-${useId().replace(/:/g, "")}`;
  const placed = playersAt(frames, t);
  const found = discOnMap(flights, placed, t);

  if (!current) {
    if (!error) return <p className="text-sm text-muted-foreground">Loading the field map…</p>;
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        Could not load the field map.
        <Button type="button" size="sm" variant="outline" onClick={() => setAttempt(attempt + 1)}>
          Try again
        </Button>
      </p>
    );
  }
  const { field } = current;
  const { rotation } = mapView;
  // Worked out on the field, then each point moved to where the turned drawing has it, so names stay upright.
  const turn = (pt: Vec2): Vec2 => rotatePoint(pt, field.length, field.width, rotation);
  // Open space: from the player holding the disc, the cones the other team leaves (`openLanes`).
  const holder = found?.holder != null ? placed.find((p) => p.trackId === found.holder) : undefined;
  const lanes =
    show.space && found && holder?.team
      ? openLanes(found.at, placed.filter((p) => p.team !== null && p.team !== holder.team).map((p) => p.at), field).map(turn)
      : null;
  const players = placed.map((p) => ({ ...p, at: turn(p.at) }));
  const inTeams = placed.flatMap((p) => (p.team ? [{ ...p, team: p.team }] : []));
  const followed = follow ? placed.find((p) => isFollowed(p, follow)) : undefined;
  const trail = follow && show.trail ? followPath(frames, follow, t).map((piece) => piece.map(turn)) : [];
  const cells = show.zones ? zones(inTeams, field) : [];
  const step = (sec: number) => {
    const p = player.current;
    if (!p) return;
    const to = Math.max(0, p.getTime() + sec);
    if (p.isPlaying()) p.seekTo(to);
    else p.pauseAt(to);
  };
  const save = async () => {
    if (!svgRef.current) return;
    setSaving(true);
    try {
      await saveMapImage(svgRef.current, `field-map-${Math.floor(t / 60)}m${String(Math.floor(t % 60)).padStart(2, "0")}s.png`);
    } catch {
      // Nothing saved; the button is there to try again.
    } finally {
      setSaving(false);
    }
  };
  // Distances do not change with the turn, so the pairs come from the drawn points.
  const pairs = show.marking ? markPairs(players) : [];
  const disc = show.disc && found && { ...found, at: turn(found.at), trail: found.trail.map(turn) };
  // While a followed player is on the map, everyone else is faded or left out (`dotOpacity`), and so is what
  // belongs to them: marking lines that do not touch the followed player, and the open space.
  const focused = followed !== undefined;
  const opacityOf = (p: MapPlayer) => dotOpacity(p.team, isFollowed(p, follow), focused, layers);
  const drawn = players.map((p) => ({ p, opacity: opacityOf(p) })).filter((d): d is { p: MapPlayer; opacity: number } => d.opacity !== null);
  const shownIds = new Set(drawn.map((d) => d.p.trackId));
  const fadeRest = focused && layers.others !== "show" ? FADED_OPACITY : 1;
  const dotScale = DOT_SIZES[layers.dotSize];
  const colours = teamColours(current.colors, mapView);
  const picked = (part: ColourPart) => pickedColour(mapView, part);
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

  const drawing = (
    <svg
      ref={svgRef}
      viewBox={view}
      className="mx-auto max-h-[55vh] w-full rounded-lg"
      role="img"
      aria-label={`Field map: ${drawn.length} players${disc ? ", the disc" : ""}${lanes ? ", open space" : ""}`}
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
      {show.lines && fieldLines(field).map(([a, b]) => [turn(a), turn(b)] as const).map(([a, b], k) => (
        <line key={k} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={COLOURS.chalk} strokeWidth={0.25} />
      ))}
      {cells.map(({ player: p, shape }) => (
          <polygon
            key={p.trackId}
            data-zone={p.team}
            points={shape.map((pt) => turn(pt).join(",")).join(" ")}
            fill={colours[p.team]}
            fillOpacity={0.4}
            stroke={COLOURS.grass}
            strokeWidth={0.2}
          />
        ))}
      {lanes && (
        <polygon
          data-open-space
          opacity={fadeRest}
          points={lanes.map(([x, y]) => `${x},${y}`).join(" ")}
          fill={spaceColour}
          fillOpacity={0.22}
          stroke={spaceColour}
          strokeOpacity={0.55}
          strokeWidth={0.2}
          strokeLinejoin="round"
        />
      )}
      {pairs
        .filter(([a, b]) => shownIds.has(a.trackId) && shownIds.has(b.trackId))
        .map(([a, b]) => (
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
          opacity={focused && !isFollowed(a, follow) && !isFollowed(b, follow) ? fadeRest : 1}
        />
      ))}
      {trail.map((piece, k) => (
        <polyline
          key={k}
          data-follow-trail
          points={piece.map(([x, y]) => `${x},${y}`).join(" ")}
          fill="none"
          stroke={followed?.team ? colours[followed.team] : "#ffffff"}
          strokeOpacity={0.9}
          strokeWidth={0.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {drawn.map(({ p, opacity }) => (
        <Dot
          key={p.trackId}
          p={p}
          opacity={opacity}
          scale={dotScale}
          showName={show.names || isFollowed(p, follow)}
          colour={p.team ? colours[p.team] : COLOURS.unknown}
          glow={glow}
          name={p.playerId ? names.get(p.playerId) ?? null : null}
          followed={isFollowed(p, follow)}
          onPick={() => setFollow(isFollowed(p, follow) ? null : p.playerId ? { playerId: p.playerId } : { trackId: p.trackId })}
        />
      ))}
      {disc && (
        <g data-disc>
          {show.discTrail && disc.trail.length > 1 && (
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
            r={0.7 * dotScale}
            data-colour={discColour}
            fill={discColour}
            stroke="#111827"
            strokeWidth={0.12}
            filter={`url(#${glow})`}
          />
        </g>
      )}
    </svg>
  );

  if (game) {
    const control = zoneShares(cells);
    const shape = { A: teamShape(placed, "A", field), B: teamShape(placed, "B", field) };
    return (
      <div className="space-y-2" data-field-map>
        {drawing}
        <div className="flex items-center gap-2 text-xs" aria-label="Field control">
          <ControlSide label={teamLabel("A")} share={control?.A} colour={colours.A} />
          <span aria-hidden className="flex h-1.5 min-w-0 flex-1 gap-0.5 overflow-hidden rounded-full bg-muted">
            {control && (
              <>
                <span style={{ width: `${control.A * 100}%`, background: colours.A }} />
                <span className="flex-1" style={{ background: colours.B }} />
              </>
            )}
          </span>
          <ControlSide label={teamLabel("B")} share={control?.B} colour={colours.B} />
        </div>
        {(shape.A || shape.B) && (
          <table aria-label="Team shape" className="tnum w-full text-xs">
            <thead className="text-muted-foreground">
              <tr><th className="text-left font-normal">In view</th><th className="text-right font-normal">Width</th><th className="text-right font-normal">Depth</th></tr>
            </thead>
            <tbody>
              {(["A", "B"] as const).map((team) => (
                <tr key={team}>
                  <th scope="row" className="text-left font-medium">{teamLabel(team)} · {counts[team]}</th>
                  <td className="text-right">{shape[team] ? formatDistance(shape[team].width, units) : "–"}</td>
                  <td className="text-right">{shape[team] ? formatDistance(shape[team].depth, units) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-xs text-muted-foreground">
          {players.length === 0 ? "The field is not mapped at this moment." : holder?.team ? `${teamLabel(holder.team)} ${teamLabel(holder.team) === "Us" || teamLabel(holder.team) === "Them" ? "have" : "has"} the disc` : "Colored by who is nearest"}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 px-1" data-field-map>
      {drawing}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {(["A", "B"] as const).filter((team) => show[team === "A" ? "teamA" : "teamB"]).map((team) => (
          <span key={team} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-full ring-1 ring-white/80" style={{ background: colours[team] }} />
            {teamLabel(team)} <span className="tabular-nums">{counts[team]}</span>
          </span>
        ))}
        {show.marking && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block w-4 border-t border-dashed border-current" />
            Marking (within 5 m)
          </span>
        )}
        {show.disc && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-1.5 rounded-full ring-1 ring-black/40" style={{ background: discColour }} />
            Disc
          </span>
        )}
        {show.space && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-sm opacity-60 ring-1 ring-white/50" style={{ background: spaceColour }} />
            Open space from the disc
          </span>
        )}
        <Button variant="outline"
          type="button"
          onClick={() => setView({ ...mapView, rotation: nextRotation(rotation) })}
          className="ml-auto px-2 py-0.5 text-xs"
          title="Turn the map a quarter turn clockwise, to match the camera"
        >
          Rotate 90° <span className="text-muted-foreground">({rotation}°)</span>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="Map controls">
        {STEPS.map((sec) => (
          <Button variant="outline" key={sec} type="button" className="px-2 py-0.5 text-xs" onClick={() => step(sec)} title={`${sec < 0 ? "Back" : "Forward"} ${Math.abs(sec)} s`}>
            {sec < 0 ? `−${-sec} s` : `+${sec} s`}
          </Button>
        ))}
        <Button variant="outline" type="button" className="px-2 py-0.5 text-xs" onClick={() => player.current?.toggle()}>
          Play / pause
        </Button>
        <NativeSelect
          className="min-w-40 flex-1 !py-1 !text-xs"
          aria-label="Follow a player on the map"
          value={follow ? ("playerId" in follow ? follow.playerId : `track:${follow.trackId}`) : ""}
          onChange={(e) => {
            const v = e.target.value;
            setFollow(!v ? null : v.startsWith("track:") ? { trackId: Number(v.slice(6)) } : { playerId: v });
          }}
        >
          <option value="">Follow a player…</option>
          {follow && "trackId" in follow && <option value={`track:${follow.trackId}`}>Track {follow.trackId}</option>}
          {followable.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </NativeSelect>
        <Button variant="outline" type="button" className="px-2 py-0.5 text-xs" disabled={saving} onClick={() => void save()} title="Download the map as it is now, as a picture">
          {saving ? "Saving…" : "Save image"}
        </Button>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Colours</summary>
        <div className="mt-2 space-y-2">
          {COLOUR_PARTS.map((part) => (
            <label key={part} className="flex items-center gap-2">
              <span aria-hidden className="inline-block size-3 shrink-0 rounded-full ring-1 ring-white/70" style={{ background: part === "A" ? colours.A : part === "B" ? colours.B : part === "disc" ? discColour : spaceColour }} />
              <span className="w-24 shrink-0">{part === "A" || part === "B" ? teamLabel(part) : PART_LABELS[part]}</span>
              <NativeSelect
                className="min-w-0 flex-1 !py-1 !text-xs"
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
              </NativeSelect>
            </label>
          ))}
        </div>
      </details>
      <details className="text-xs" data-map-layers>
        <summary className="cursor-pointer text-muted-foreground">Show on the map</summary>
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {(Object.keys(LAYER_LABELS) as Layer[]).map((l) => (
              <label key={l} className="flex items-center gap-2">
                <input type="checkbox" checked={show[l]} onChange={() => toggle(l)} />
                {l === "teamA" || l === "teamB" ? teamLabel(l === "teamA" ? "A" : "B") : LAYER_LABELS[l]}
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2">
            <span className="w-40 shrink-0">Others while following</span>
            <NativeSelect
              className="min-w-0 flex-1 !py-1 !text-xs"
              value={layers.others}
              onChange={(e) => setLayers({ ...layers, others: e.target.value as Others })}
            >
              {(Object.keys(OTHERS_LABELS) as Others[]).map((o) => (
                <option key={o} value={o}>
                  {OTHERS_LABELS[o]}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="flex items-center gap-2">
            <span className="w-40 shrink-0">Dot size</span>
            <NativeSelect
              className="min-w-0 flex-1 !py-1 !text-xs"
              value={layers.dotSize}
              onChange={(e) => setLayers({ ...layers, dotSize: e.target.value as DotSize })}
            >
              {(Object.keys(DOT_LABELS) as DotSize[]).map((d) => (
                <option key={d} value={d}>
                  {DOT_LABELS[d]}
                </option>
              ))}
            </NativeSelect>
          </label>
          <Button variant="outline" type="button" className="px-2 py-0.5 text-xs" onClick={() => setLayers(DEFAULT_LAYERS)}>
            Show everything
          </Button>
        </div>
      </details>
      <p className="text-xs text-muted-foreground">
        From the field mapping and shirt colours: an estimate. Rotation and colours are kept for this film in this browser, what the map shows for every film. Click a dot (or pick a name) to draw where that player ran over the last {FOLLOW_TRAIL_SEC} s, with everyone else faded. Mapped moments only. Between throws the disc is shown with
        the catcher or the next thrower, whoever is nearer in time. Open space is where a throw from the disc gets before
        a defender is in the way, shaded in the colour of the team with the disc.
      </p>
    </div>
  );
}

function ControlSide({ label, share, colour }: { label: string; share: number | undefined; colour: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span aria-hidden className="size-2.5 rounded-full ring-1 ring-white/80" style={{ background: colour }} />
      {label} <span className="tnum font-semibold">{share === undefined ? "–" : `${Math.round(share * 100)}%`}</span>
    </span>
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

function Dot({
  p,
  colour,
  glow,
  name,
  followed,
  onPick,
  opacity,
  scale,
  showName,
}: {
  opacity: number;
  scale: number;
  showName: boolean;
  p: MapPlayer;
  colour: string;
  glow: string;
  name: string | null;
  followed: boolean;
  onPick: () => void;
}) {
  const first = showName ? (name?.split(" ")[0] ?? null) : null;
  return (
    <g
      data-player={p.team ?? "unknown"}
      data-followed={followed || undefined}
      data-faded={opacity < 1 || undefined}
      opacity={opacity}
      className="cursor-pointer"
      onClick={onPick}
    >
      <title>{`${name ?? "Unnamed player"}: click to ${followed ? "stop following" : "follow"}`}</title>
      {followed && <circle cx={p.at[0]} cy={p.at[1]} r={2.4 * scale} fill="none" stroke="#ffffff" strokeWidth={0.35} />}
      <circle cx={p.at[0]} cy={p.at[1]} r={1.4 * scale} fill={colour} stroke="#ffffff" strokeWidth={0.3} filter={`url(#${glow})`} />
      {first && (
        <text
          x={p.at[0]}
          y={p.at[1] - 2.2 * scale}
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
