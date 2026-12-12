import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { notToName, visibleLabels } from "@/tracking/hidden";
import { hasNumbers, numberSummary, withJersey } from "@/tracking/numbers";
import { requireAdmin } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";
import { rejectionsWithLines } from "@/tracking/stat-log-load";

/** Most tracks one request may carry reads for; a long game film has a few thousand. */
const MAX_TRACKS = 10_000;

const readsSchema = z
  .record(z.string().regex(/^\d{1,2}$/), z.int().min(1).max(100_000))
  .refine((v) => Object.keys(v).length <= 20, "At most 20 numbers per track");

const bodySchema = z.object({
  /** Track id -> jersey number -> how many reads said it. An empty object takes off the reads added for that track. */
  votes: z
    .record(z.string().regex(/^[1-9]\d*$/), readsSchema)
    .refine((v) => Object.keys(v).length <= MAX_TRACKS, `At most ${MAX_TRACKS} tracks`),
  /** Drop reads on every track not in `votes`. */
  replace: z.boolean().default(false),
});

/**
 * "Name by number": each player with a jersey number and the unnamed tracks saying it (`numberSummary`), for
 * opening their "Find all" list. Only players of the film's teams are listed.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const [run, film] = await Promise.all([repo.getTrackingRun(id), repo.getFilm(id)]);
  if (!run || !film) throw new HttpError(404, "This film has no tracking");
  const [ends, votes, allLabels, coachRejected, players] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.getJerseyVotes(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.listPlayers(),
  ]);
  const rejected = await rejectionsWithLines(repo, id, run, ends, coachRejected, players);
  const skip = new Set(notToName(run));
  const tracks = withJersey(ends, votes).filter((t) => !skip.has(t.trackId));
  const named = new Set(visibleLabels(allLabels, notToName(run)).map((l) => l.trackId));
  const teams = new Set(film.teams?.length ? film.teams : [""]);
  const onFilm = players.filter((p) => teams.has(p.team ?? ""));
  return NextResponse.json({
    hasReads: hasNumbers(tracks),
    numbered: onFilm.filter((p) => p.number).length,
    players: numberSummary(onFilm, tracks, named, rejected),
  });
});

/**
 * Add jersey number reads to an imported run, for runs tracked before the tracker read numbers. Evidence
 * only: nothing is named.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const known = new Set((await repo.getTrackEnds(run.id)).map((t) => String(t.trackId)));
  const missing = Object.keys(body.votes).find((t) => !known.has(t));
  if (missing !== undefined) throw new HttpError(404, `Track ${missing} is not in this film's tracking`);
  const tracks = await repo.setJerseyVotes(run.id, body.votes, body.replace);
  return NextResponse.json({ tracks });
});
