import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { detectCuts, possessionFromFlights } from "@/tracking/cuts";
import { loadFieldWindow, windowField } from "@/tracking/field-load";
import { inPlayByFrame, onlyInPlay } from "@/tracking/in-play";
import { anchorField } from "@/tracking/field";
import { requireAdmin } from "@/tracking/server";
import { sides, trackTeams } from "@/tracking/teams";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx } from "../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * The cuts between ?from and ?to (YouTube seconds), with the player each track is named as at the cut
 * (`cuts.ts`). Needs a field anchor in the window; drafts for the coach, never clips on their own.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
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
  const mapped = window.mappings.filter(Boolean).length;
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
  const cuts = detectCuts({
    frames: playing,
    mappings: window.mappings,
    field: windowField(window),
    teams,
    hidden: new Set(run.hiddenTracks),
    possession: possessionFromFlights(disc.flights, disc.picks),
  });
  const nameAt = (trackId: number, t: number) => labels.find((l) => l.trackId === trackId && l.startT <= t && t <= l.endT)?.playerId ?? null;
  return NextResponse.json({
    mappedShare: window.frames.length ? mapped / window.frames.length : 0,
    discTracked: run.discTracked,
    cuts: cuts.map((c) => ({
      ...c,
      playerId: nameAt(c.trackId, c.peakT),
      startT: c.startT + offset,
      peakT: c.peakT + offset,
      endT: c.endT + offset,
    })),
  });
});
