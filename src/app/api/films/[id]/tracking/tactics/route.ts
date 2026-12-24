import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import type { Team } from "@/tracking/field-metrics";
import { loadFieldWindow, windowField, windowInPlay } from "@/tracking/field-load";
import { onlyInPlay } from "@/tracking/in-play";
import { namer } from "@/tracking/matchups";
import { fieldPaths, readThrows } from "@/tracking/possession-read";
import { toFileTime } from "@/tracking/schema";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { readTactics, type TacticsAnswer } from "@/tracking/tactics-read";
import { sides, trackTeams } from "@/tracking/teams";
import { route, type Ctx, secondsWindow } from "../../../../_lib";

/** Longest window one request may ask for, in seconds (about a long point). */
const MAX_WINDOW_SEC = 300;

/**
 * The offence's shape, clogged lanes and open receivers for each stretch between ?from and ?to (YouTube seconds)
 * when one player is known to hold the disc (`tactics-read.ts`). Estimates for the coach to look at on the film.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const [window, tracks, labels, disc, goals] = await Promise.all([
    loadFieldWindow(repo, run, toFileTime(from, offset), toFileTime(to, offset)),
    repo.getTrackSpans(run.id),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
    repo.listGoals(id),
  ]);
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const frames = onlyInPlay(
    window.frames,
    windowInPlay(window, run, {
      named: new Set(labels.map((l) => l.trackId)),
      teams: sides(teams, run.opponentTracks),
    }),
  );
  const field = windowField(window);
  const paths = fieldPaths(frames, window.mappings, field);
  // A thrower the coach picked says whose disc it was.
  const coach = new Map<number, Team>();
  for (const [flightId, pick] of Object.entries(disc.picks)) {
    const team = typeof pick === "number" ? teams.get(pick) : null;
    if (team) coach.set(Number(flightId), team);
  }
  const answer = readTactics({
    throws: readThrows({ flights: disc.flights, frames, mappings: window.mappings, field, teams, paths, aspect: run.width / run.height, coach }),
    breaks: [...run.sceneCuts, ...goals.filter((g) => g.verdict === "goal").map((g) => toFileTime(g.atSec, offset))],
    paths,
    teams,
    field,
    nameAt: namer(labels),
  });
  return NextResponse.json({
    ...answer,
    mappedShare: window.frames.length ? window.mappings.filter(Boolean).length / window.frames.length : 0,
    rows: answer.rows.map((r) => ({
      ...r,
      fromT: r.fromT + offset,
      toT: r.toT + offset,
      clogs: r.clogs.map((c) => ({ ...c, fromT: c.fromT + offset, toT: c.toT + offset })),
    })),
  } satisfies TacticsAnswer);
});
