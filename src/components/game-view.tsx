"use client";

import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { X } from "lucide-react";
import { useAnimationFrameEffect } from "@/hooks/use-animation-frame";
import { useLoad } from "@/hooks/use-load";
import { api } from "@/lib/api";
import { runningScore, type FilmGoal } from "@/lib/goals";
import { PlaybackClock } from "@/lib/playback-clock";
import type { Section } from "@/lib/sections";
import { filmTeams } from "@/lib/teams";
import type { Film, Player } from "@/lib/types";
import { formatDistance, formatSpeed } from "@/lib/units";
import { cn } from "@/lib/utils";
import { summarize, type AnalyticsData } from "@/tracking/analytics";
import { feet, fieldLines, FIELDS, invert, type Vec2 } from "@/tracking/field";
import { frameIndexAt, type LiveMappings } from "@/tracking/field-live";
import { isFollowed, type Followed } from "@/tracking/field-map";
import { HEAT_COLS, HEAT_ROWS, heatPixels, playerTotals, ringFromBox, ringOnGrass, throwsOf } from "@/tracking/game-view";
import { boxesAt, contentRect } from "@/tracking/overlay";
import { discAt, type Throw } from "@/tracking/throws";
import type { OverlayBox, OverlayFrame, TrackingRunInfo } from "@/tracking/types";
import { filmEntries, measure } from "./analysis-field";
import { FieldMap, teamColours, useMapView } from "./field-map";
import { loadOverlayFrames } from "./overlay-frames";
import { useUnits } from "./units";
import type { PlayerHandle } from "./youtube-player";
import { Button } from "./ui/button";
import { segmentGroupClass, segmentItemClass } from "./ui/segmented";

/** Seconds of boxes and field mappings per request. */
const WINDOW_SEC = 10;
/** Windows kept: the one playing, the next, and a couple behind for seeking back. */
const KEEP_WINDOWS = 4;
/** The rings redraw at most this often while playing. */
const DRAW_HZ = 30;
/** The picked player, on the grass and over their head. */
const CHOSEN = "#ffce28";
const NO_TEAM = "#9aa4b5";

const followedOf = (b: Pick<OverlayBox, "playerId" | "trackId">): Followed => (b.playerId ? { playerId: b.playerId } : { trackId: b.trackId });

interface RingsProps {
  filmId: string;
  run: TrackingRunInfo;
  roster: Player[];
  player: RefObject<PlayerHandle | null>;
  throws: Throw[];
  /** Changes when names, teams or the field mapping change, so everything is read again. */
  version: string;
  chosen: Followed | null;
  onChoose: (who: Followed | null) => void;
}

/**
 * A ring on the grass under everyone in play, in their shirt colour, over the video. The ring lies flat the way the
 * camera sees the field where the picture is mapped (`ringOnGrass`). Clicking a player picks them.
 */
export function GameRings({ filmId, run, roster, player, throws, version, chosen, onChoose }: RingsProps) {
  const key = `${filmId}:${run.id}:${run.youtubeOffsetSec}:${version}`;
  type Window = { frames: OverlayFrame[]; live: LiveMappings };
  const [loaded, setLoaded] = useState<{ key: string; windows: Map<number, Window> }>({ key: "", windows: new Map() });
  const [t, setT] = useState(0);
  const [view] = useMapView(filmId);
  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);

  useAnimationFrameEffect(() => {
    const got = new Map<number, Window>();
    const asked = new Set<number>();
    const clock = new PlaybackClock();
    const ctrl = new AbortController();
    let lastDraw = -Infinity;
    const want = (start: number) => {
      if (asked.has(start)) return;
      asked.add(start);
      const range = `?from=${start}&to=${start + WINDOW_SEC}`;
      Promise.all([
        loadOverlayFrames(`/api/films/${filmId}/tracking/frames${range}`, { signal: ctrl.signal }),
        api<LiveMappings>(`/api/films/${filmId}/tracking/field/mappings${range}`, { signal: ctrl.signal }),
      ])
        .then(([{ frames }, live]) => {
          got.set(start, { frames, live });
          for (const k of [...got.keys()].sort((a, b) => Math.abs(a - start) - Math.abs(b - start)).slice(KEEP_WINDOWS)) {
            got.delete(k);
            asked.delete(k);
          }
          setLoaded({ key, windows: new Map(got) });
        })
        // Nothing is drawn for a stretch that did not load; coming back to it asks again.
        .catch(() => asked.delete(start));
    };
    let at = NaN;
    return {
      frame: (ms) => {
        const p = player.current;
        if (!p) return;
        clock.observe(p.getTime(), p.isPlaying(), p.getPlaybackRate(), ms);
        const now = clock.timeAt(ms);
        const start = Math.floor(now / WINDOW_SEC) * WINDOW_SEC;
        if (start !== at) {
          at = start;
          want(start);
          want(start + WINDOW_SEC);
        }
        if (ms - lastDraw < 1000 / DRAW_HZ) return;
        lastDraw = ms;
        setT(now);
      },
      stop: () => ctrl.abort(),
    };
  }, [key, filmId, player]);

  const { width: W, height: H } = run;
  const rect = contentRect(W, H);
  const now = loaded.key === key ? loaded.windows.get(Math.floor(t / WINDOW_SEC) * WINDOW_SEC) : undefined;
  const maxGapSec = 0.75 / run.processFps + 0.05;
  const boxes = (now && boxesAt(now.frames, t, maxGapSec)?.boxes.filter((b) => !b.offField)) || [];
  const k = now ? frameIndexAt(now.live.t, t, maxGapSec) : -1;
  const toField = (k >= 0 && now?.live.h[k]) || null;
  const toPicture = toField && invert(toField);
  const colours = teamColours(now?.live.colors, view);
  const disc = discAt(throws, t);
  return (
    <svg
      data-game-rings
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="pointer-events-none absolute"
      style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
      role="group"
      aria-label={`${boxes.length} players on the video`}
    >
      {boxes.map((b) => {
        const [x, y, w, h] = b.box;
        const isChosen = isFollowed(b, chosen);
        const colour = isChosen ? CHOSEN : b.team && b.team !== "unknown" ? colours[b.team] : NO_TEAM;
        const ring = (toField && toPicture && ringOnGrass(feet(b.box), toField, toPicture)) ?? ringFromBox(b.box, W / H);
        const points = ring.map((p) => `${p[0] * W},${p[1] * H}`).join(" ");
        const name = b.playerId ? names.get(b.playerId) : undefined;
        const pick = () => onChoose(isChosen ? null : followedOf(b));
        return (
          <g
            key={b.trackId}
            data-ring
            data-chosen={isChosen || undefined}
            className="pointer-events-auto cursor-pointer"
            onClick={pick}
          >
            <title>{name ?? "Unnamed player"}</title>
            <rect x={x * W} y={y * H} width={w * W} height={h * H} fill="transparent" />
            {/* A light edge, so a dark shirt's ring shows on grass. */}
            <polygon points={points} fill={colour} fillOpacity={0.45} stroke="#ffffff" strokeOpacity={0.45} strokeWidth={H / 154} />
            <polygon points={points} fill="none" stroke={colour} strokeOpacity={0.95} strokeWidth={H / 432} />
            {name && (
              <text
                x={(x + w / 2) * W}
                y={y * H - H / 180}
                textAnchor="middle"
                fontSize={H / 60}
                fontWeight={600}
                fill={isChosen ? CHOSEN : "#ffffff"}
                stroke="#0b1220"
                strokeWidth={H / 360}
                paintOrder="stroke"
              >
                {isChosen ? name : name.split(" ")[0]}
              </text>
            )}
          </g>
        );
      })}
      {disc && <circle data-game-disc cx={disc.xy[0] * W} cy={disc.xy[1] * H} r={H / 180} fill="#ffffff" stroke="#0b1220" strokeWidth={H / 720} />}
    </svg>
  );
}

interface HudProps extends Omit<RingsProps, "roster"> {
  film: Film;
  /** The players who can be on this film (`rosterFor`). */
  roster: Player[];
  goals: FilmGoal[];
  sections: Section[];
  /** The film's reviewed plays; undefined while they load. */
  book: AnalyticsData | undefined;
  /** The film has an accepted field mapping. */
  anchored: boolean;
  nowSec: number;
  rings: boolean;
  onRings: (on: boolean) => void;
  onClose: () => void;
}

const panelClass = "pointer-events-auto rounded-xl border border-border bg-card/90 p-3 shadow-lg backdrop-blur";

/** The panels around the video in the Game view: the score, the live map, and the picked player's card. */
export function GameHud({ filmId, film, run, roster, player, throws, version, chosen, onChoose, goals, sections, book, anchored, nowSec, rings, onRings, onClose }: HudProps) {
  const [showMap, setShowMap] = useState(true);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  const teams = filmTeams(film);
  const score = runningScore(goals.filter((g) => g.atSec <= nowSec), sections, teams).at(-1)?.score ?? teams.map(() => 0);
  const field = useLoad(anchored && book ? [run.id, version, book.review.start, run.youtubeOffsetSec].join("/") : null, (signal) =>
    measure(film.id, run, book!.review.start, throws, book!.kits, signal),
  );
  return (
    <div data-game-hud className="pointer-events-none flex flex-col gap-2 p-2 text-sm lg:absolute lg:inset-0 lg:p-4">
      <div className="flex flex-wrap items-start gap-2">
        {teams.length >= 2 && (
          <p className={cn(panelClass, "flex items-center gap-3 py-2 font-semibold")} aria-label="Score">
            {teams.map((team, k) => (
              <span key={team} className="inline-flex items-center gap-2">
                {k > 0 && <span className="text-muted-foreground">–</span>}
                {team || "Our team"} <span className="tnum text-lg leading-none">{score[k]}</span>
              </span>
            ))}
          </p>
        )}
        <div className="pointer-events-auto ml-auto flex gap-2">
          <Button type="button" size="sm" variant="outline" className="dark:bg-card/90" aria-pressed={rings} onClick={() => onRings(!rings)}>
            {rings ? "Hide rings" : "Show rings"}
          </Button>
          {anchored && (
            <Button type="button" size="sm" variant="outline" className="dark:bg-card/90" aria-pressed={showMap} onClick={() => setShowMap(!showMap)}>
              {showMap ? "Hide map" : "Show map"}
            </Button>
          )}
          <Button ref={closeRef} type="button" size="sm" variant="outline" className="dark:bg-card/90" onClick={onClose} title="Back to the film (G or Esc)">
            <X aria-hidden /> Close
          </Button>
        </div>
      </div>
      {/* Clear of YouTube's own bar along the bottom of the video. */}
      <div className="flex flex-col items-start gap-2 lg:mt-auto lg:flex-row lg:items-end lg:justify-between lg:pb-14">
        {anchored && showMap ? (
          <section aria-label="Live map" className={cn(panelClass, "w-full lg:w-[min(24rem,30vw)]")}>
            <FieldMap filmId={filmId} run={run} roster={roster} player={player} version={version} game={{ follow: chosen, onFollow: onChoose }} />
          </section>
        ) : (
          <span />
        )}
        {chosen ? (
          <PlayerCard
            key={"playerId" in chosen ? chosen.playerId : chosen.trackId}
            who={chosen}
            film={film}
            run={run}
            roster={roster}
            book={book}
            throws={throws}
            goals={goals}
            sections={sections}
            anchored={anchored}
            field={field}
            onClose={() => onChoose(null)}
          />
        ) : (
          <p className={cn(panelClass, "py-2 text-muted-foreground")}>Click a player to see their card</p>
        )}
      </div>
    </div>
  );
}

type Measured = Awaited<ReturnType<typeof measure>>;

function PlayerCard({
  who,
  film,
  run,
  roster,
  book,
  throws,
  goals,
  sections,
  anchored,
  field,
  onClose,
}: Pick<HudProps, "film" | "run" | "roster" | "book" | "throws" | "goals" | "sections" | "anchored"> & {
  who: Followed;
  field: { data: Measured | undefined; error: string | null };
  onClose: () => void;
}) {
  const [units] = useUnits();
  const [tab, setTab] = useState<"heat" | "throws">("heat");
  const m = field.data;
  const plays = useMemo(() => {
    if (!book) return null;
    const { cuts, entries } = filmEntries(run, book, throws, goals, sections, m ?? null);
    return { entries, players: summarize(entries, cuts).players };
  }, [run, book, throws, goals, sections, m]);
  const totals = useMemo(() => m && playerTotals(m.parts, who), [m, who]);
  // An unnamed player's plays are kept under the code their track has until it is named.
  const id = "playerId" in who ? who.playerId : book?.kits[who.trackId]?.code;
  const line = id ? plays?.players.get(id) : undefined;
  const name = "playerId" in who ? (roster.find((p) => p.id === who.playerId)?.name ?? "Unknown player") : "Unnamed player";
  const thrown = m && plays && id ? throwsOf(plays.entries, id, m.mapped) : [];
  const count = (n: number | undefined) => (plays ? String(n ?? 0) : "–");
  const ran = totals && totals.mappedSec > 0 ? totals : null;
  const minutes = ran && `${Math.floor(ran.mappedSec / 60)}:${String(Math.floor(ran.mappedSec % 60)).padStart(2, "0")}`;
  const stats: [string, string][] = [
    ["Distance", ran ? formatDistance(ran.distanceM, units) : "–"],
    ["Top speed", ran && ran.topSpeedMs !== null ? formatSpeed(ran.topSpeedMs, units) : "–"],
    ["Time on field", minutes ?? "–"],
    ["Throws caught", plays ? `${line?.completed ?? 0}/${line?.attempts ?? 0}` : "–"],
    ["Catches", count(line?.catches)],
    ["Blocks", count(line?.ds)],
    ["Goals", count(line?.goals)],
    ["Assists", count(line?.assists)],
    ["Turnovers", count(line?.turnovers)],
  ];
  return (
    <section aria-label="Player card" data-player-card className={cn(panelClass, "w-full space-y-3 lg:w-80")}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: CHOSEN }} />
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{name}</h2>
        <span className="text-xs text-muted-foreground">Whole film</span>
        <Button type="button" variant="ghost" size="icon" className="-my-2 -mr-2" aria-label="Close player card" onClick={onClose}>
          <X aria-hidden />
        </Button>
      </div>
      <dl className="grid grid-cols-3 gap-x-2 gap-y-3">
        {stats.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="tnum text-base font-semibold leading-tight">{value}</dd>
          </div>
        ))}
      </dl>
      {!anchored ? (
        <p className="text-xs text-muted-foreground">Running and the heat map need the field mapped, which this film does not have yet.</p>
      ) : field.error ? (
        <p role="alert" className="text-xs text-negative">Could not measure running for this film.</p>
      ) : !m || !totals ? (
        <p role="status" className="text-xs text-muted-foreground">Measuring running over the whole film…</p>
      ) : !ran ? (
        <p className="text-xs text-muted-foreground">This player was never on a mapped part of the film.</p>
      ) : (
        <div className="space-y-2">
          <div role="group" aria-label="Card map" className={segmentGroupClass}>
            {(["heat", "throws"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={tab === v} onClick={() => setTab(v)} className={segmentItemClass(tab === v, "min-h-7 flex-1 px-3 text-xs font-medium")}>
                {v === "heat" ? "Heat map" : "Throws"}
              </button>
            ))}
          </div>
          <CardMap filmId={film.id} field={FIELDS[m.parts[0]!.field]} heat={tab === "heat" ? totals.heat : null} throws={tab === "throws" ? thrown : []} />
          {tab === "throws" && (
            <p className="text-xs text-muted-foreground">
              {thrown.length ? "Yellow arrows were caught, gray ones were not. Only throws on a mapped part of the film." : "No throws by this player on a mapped part of the film."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** Where the player was, or where they threw, on the same way round as the live map. */
function CardMap({ filmId, field, heat, throws }: { filmId: string; field: (typeof FIELDS)[keyof typeof FIELDS]; heat: number[] | null; throws: { from: Vec2; to: Vec2; caught: boolean }[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view] = useMapView(filmId);
  const arrow = `arrow-${useId().replace(/:/g, "")}`;
  useEffect(() => {
    const g = canvas.current?.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, HEAT_COLS, HEAT_ROWS);
    if (heat) g.putImageData(new ImageData(heatPixels(heat), HEAT_COLS, HEAT_ROWS), 0, 0);
  }, [heat]);
  return (
    <div
      className="relative overflow-hidden rounded-md bg-muted"
      style={{ aspectRatio: `${field.length} / ${field.width}`, rotate: view.rotation === 180 ? "180deg" : undefined }}
    >
      <canvas ref={canvas} width={HEAT_COLS} height={HEAT_ROWS} className="absolute inset-0 size-full" />
      <svg viewBox={`0 0 ${field.length} ${field.width}`} className="absolute inset-0 size-full" role="img" aria-label={heat ? "Heat map of where they were" : `${throws.length} throws on the field`}>
        <defs>
          {[true, false].map((caught) => (
            <marker key={String(caught)} id={`${arrow}-${caught}`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="4" markerHeight="4" orient="auto">
              <path d="M0 0 6 3 0 6z" fill={caught ? CHOSEN : NO_TEAM} />
            </marker>
          ))}
        </defs>
        {fieldLines(field).map(([a, b], k) => (
          <line key={k} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#ffffff" strokeOpacity={0.35} strokeWidth={0.4} />
        ))}
        {throws.map(({ from, to, caught }, k) => (
          <line key={k} data-card-throw x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={caught ? CHOSEN : NO_TEAM} strokeWidth={0.6} markerEnd={`url(#${arrow}-${caught})`} />
        ))}
      </svg>
    </div>
  );
}
