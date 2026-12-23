import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { detectCuts, possessionFromFlights } from "@/tracking/cuts";
import { loadFieldWindow, windowField, windowInPlay } from "@/tracking/field-load";
import { onlyInPlay } from "@/tracking/in-play";
import { namer } from "@/tracking/matchups";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { sides, trackTeams } from "@/tracking/teams";
import { toFileTime } from "@/tracking/schema";
import { route, type Ctx, secondsWindow } from "../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * The cuts between ?from and ?to (YouTube seconds), with the player each track is named as at the cut
 * (`cuts.ts`). Needs a field anchor in the window; drafts for the coach, never clips on their own.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const fromT = toFileTime(from, offset);
  const toT = toFileTime(to, offset);
  const [window, tracks, labels, disc] = await Promise.all([
    loadFieldWindow(repo, run, fromT, toT),
    repo.getTrackSpans(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
  ]);
  const mapped = window.mappings.filter(Boolean).length;
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  // Only the people on the field count: the sideline walking up and down is not play (`in-play.ts`).
  const playing = onlyInPlay(
    window.frames,
    windowInPlay(window, run, {
      named: new Set(labels.map((l) => l.trackId)),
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
  const nameAt = namer(labels);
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
