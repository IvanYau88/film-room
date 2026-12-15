import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { buildFieldMap } from "@/tracking/field-map";
import { loadFieldWindow, windowField } from "@/tracking/field-load";
import { inPlayByFrame } from "@/tracking/in-play";
import { anchorField } from "@/tracking/field";
import { shirtGroups } from "@/tracking/game-setup";
import { namer } from "@/tracking/matchups";
import { requireCoach } from "@/tracking/server";
import { sides, trackTeams } from "@/tracking/teams";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx } from "../../../../../_lib";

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
  const [window, tracks, labels, disc, header] = await Promise.all([
    loadFieldWindow(repo, run, toFileTime(from, offset), toFileTime(to, offset)),
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
    repo.getTrackingHeader(run.id),
  ]);
  const hidden = new Set(run.hiddenTracks);
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const map = buildFieldMap({
    frames: window.frames,
    mappings: window.mappings,
    field: windowField(window),
    teams,
    nameAt: namer(labels),
    inPlay: inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
      hidden,
      named: new Set(labels.map((l) => l.trackId)),
      sceneCuts: run.sceneCuts,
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
