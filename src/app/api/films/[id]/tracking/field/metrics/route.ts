import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { fieldMetrics, type Team } from "@/tracking/field-metrics";
import { loadFieldWindow, windowField } from "@/tracking/field-load";
import { requireCoach } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import type { TrackLabel } from "@/tracking/labels";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * Field numbers between ?from and ?to (YouTube seconds): distance and top speed per track, and per team its
 * spacing, space control and open space. Estimates: they rest on the team colours and the field mapping.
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
  const [window, tracks, labels] = await Promise.all([
    loadFieldWindow(repo, run, fromT, toT),
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
  ]);
  const teams = new Map<number, Team | null>(tracks.map((t) => [t.trackId, t.team === "A" || t.team === "B" ? t.team : null]));
  const field = windowField(window);
  const metrics = fieldMetrics({
    frames: window.frames,
    mappings: window.mappings,
    field,
    teams,
    hidden: new Set(run.hiddenTracks),
    frameSize: { width: run.width, height: run.height },
  });
  return NextResponse.json({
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
