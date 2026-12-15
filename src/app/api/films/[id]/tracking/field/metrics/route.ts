import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { detectCuts, possessionFromFlights } from "@/tracking/cuts";
import { fullyMapped, throwsOnField } from "@/tracking/field-map";
import { cardRuns } from "@/tracking/game-view";
import { fieldMetrics } from "@/tracking/field-metrics";
import { matchups, namer } from "@/tracking/matchups";
import { loadFieldWindow, windowField } from "@/tracking/field-load";
import { inPlayByFrame, onlyInPlay } from "@/tracking/in-play";
import { anchorField } from "@/tracking/field";
import { requireCoach } from "@/tracking/server";
import { sides, trackTeams } from "@/tracking/teams";
import { toFileTime } from "@/tracking/schema";
import type { TrackLabel } from "@/tracking/labels";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * Field numbers between ?from and ?to (YouTube seconds): distance and top speed per track, and per team its
 * spacing, space control and open space; who was on whom (`matchups.ts`); and each named player's cuts
 * (`cuts.ts`). Estimates: they rest on the team colours and the field mapping.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_WINDOW_SEC) {
    throw new HttpError(400, `from and to must be seconds, at most ${MAX_WINDOW_SEC} apart`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const fromT = toFileTime(from, offset);
  const toT = toFileTime(to, offset);
  const [window, tracks, labels, disc] = await Promise.all([
    loadFieldWindow(repo, run, fromT, toT),
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
  ]);
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  // Only the people on the field count: the sideline walking up and down is not play (`in-play.ts`).
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  const playing = onlyInPlay(
    window.frames,
    inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
      hidden: new Set(run.hiddenTracks),
      named: new Set(labels.map((l) => l.trackId)),
      sceneCuts: run.sceneCuts,
      teams: sides(teams, run.opponentTracks),
    }),
  );
  const field = windowField(window);
  const hidden = new Set(run.hiddenTracks);
  const input = {
    frames: playing,
    mappings: window.mappings,
    field,
    teams,
    hidden,
    frameSize: { width: run.width, height: run.height },
  };
  const nameAt = namer(labels);
  const cards = url.searchParams.get("cards") === "1";
  const fieldThrows = throwsOnField(cards || url.searchParams.has("analytics") ? disc.flights.filter(f =>
    f.first_t >= fromT && f.last_t <= toT && !run.sceneCuts.some(t=>t>f.first_t && t<=f.last_t) &&
    fullyMapped(f,playing,window.mappings,field)
  ) : disc.flights, playing, window.mappings, field);
  // Cards need no matchups, cut detection or team control grids.
  if (cards) return NextResponse.json({ runId: run.id, field: field.id, fieldThrows, runs: cardRuns(input, nameAt, offset) });
  const metrics = fieldMetrics(input);
  const cuts = new Map<string, { n: number; graded: number; onTime: number }>();
  for (const c of detectCuts({
    frames: playing,
    mappings: window.mappings,
    field,
    teams,
    hidden,
    possession: possessionFromFlights(disc.flights, disc.picks),
  })) {
    const playerId = nameAt(c.trackId, c.peakT);
    if (!playerId) continue;
    const count = cuts.get(playerId) ?? { n: 0, graded: 0, onTime: 0 };
    count.n += 1;
    if (c.timing) count.graded += 1;
    if (c.timing?.grade === "on-time") count.onTime += 1;
    cuts.set(playerId, count);
  }
  return NextResponse.json({
    matchups: matchups(metrics.samples, nameAt),
    cuts: [...cuts].map(([playerId, count]) => ({ playerId, ...count })),
    runId: run.id,
    fieldThrows,
    field: field.id,
    ...metrics,
    players: metrics.players.map((p) => ({ ...p, playerId: namedOver(labels, p.trackId, fromT, toT) })),
    samples: metrics.samples.map((s) => ({ ...s, t: s.t + offset })),
  });
});

/** The player a track is labelled as for most of the window, if any. */
function namedOver(labels: TrackLabel[], trackId: number, fromT: number, toT: number): string | null {
  const time = new Map<string, number>();
  for (const l of labels) {
    if (l.trackId !== trackId) continue;
    const overlap = Math.min(l.endT, toT) - Math.max(l.startT, fromT);
    if (overlap > 0) time.set(l.playerId, (time.get(l.playerId) ?? 0) + overlap);
  }
  return [...time.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
