import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { buildFieldMap } from "@/tracking/field-map";
import { loadFieldWindow, windowField, windowInPlay } from "@/tracking/field-load";
import { shirtGroups } from "@/tracking/game-setup";
import { namer } from "@/tracking/matchups";
import { requireCoach, trackedRun } from "@/tracking/server";
import { sides, trackTeams } from "@/tracking/teams";
import { toFileTime } from "@/tracking/schema";
import { route, type Ctx, secondsWindow } from "../../../../../_lib";

/** Longest window one request may ask for, in seconds. */
const MAX_WINDOW_SEC = 30;

/**
 * The field map between ?from and ?to (YouTube seconds): everyone in play in field metres with their team
 * and name, the disc flights projected onto the field (`field-map.ts`), and each team's shirt colour. An estimate, like the field
 * numbers: it rests on the field mapping and the team colours.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const [window, tracks, labels, disc, header] = await Promise.all([
    loadFieldWindow(repo, run, toFileTime(from, offset), toFileTime(to, offset)),
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
    repo.getTrackingHeader(run.id),
  ]);
  const hidden = new Set(run.hiddenTracks);
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const map = buildFieldMap({
    frames: window.frames,
    mappings: window.mappings,
    field: windowField(window),
    teams,
    nameAt: namer(labels),
    inPlay: windowInPlay(window, run, {
      named: new Set(labels.map((l) => l.trackId)),
      teams: sides(teams, run.opponentTracks),
    }),
    hidden,
    flights: disc.flights,
    picks: disc.picks,
    offsetSec: offset,
  });
  // The film's team colours: each shirt group's mean shirt colour, as the tracker saw it.
  const colors = Object.fromEntries(shirtGroups(header).map((g) => [g.label, g.color]));
  return NextResponse.json({ ...map, opponentsMarked: run.opponentTracks.length > 0, colors });
});
