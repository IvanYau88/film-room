import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import type { Repo } from "@/db/repo";
import { acceptProblem, findPlayer } from "@/tracking/find";
import { findNumbers, withJersey } from "@/tracking/numbers";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { learnLooks } from "@/tracking/look-metric";
import { requireAdmin } from "@/tracking/server";
import type { FindList } from "@/tracking/types";
import { HttpError, isUuid, parseBody, route, type Ctx } from "../../../../_lib";
import { rejectionsWithLines } from "@/tracking/stat-log-load";

/** The film's run, or 404. */
async function runOf(repo: Repo, filmId: string) {
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return run;
}

/** The list for one player, in YouTube time. */
async function listFor(repo: Repo, filmId: string, playerId: string): Promise<FindList> {
  const run = await runOf(repo, filmId);
  const [ends, votes, allLabels, coachRejected, players] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.getJerseyVotes(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.listPlayers(),
  ]);
  const rejected = await rejectionsWithLines(repo, filmId, run, ends, coachRejected, players);
  const allTracks = withJersey(ends, votes);
  // A track marked "Not a player" is neither listed nor counted towards anyone's look.
  const tracks = visibleTracks(allTracks, notToName(run));
  const labels = visibleLabels(allLabels, notToName(run));
  // Looks are compared the way the coach's names on this film say works best (`look-metric.ts`).
  const learned = learnLooks(tracks, labels, run.sceneCuts, linkParamsFor(run.appearanceMethod, run.appearanceLinks));
  const found = findPlayer(
    playerId,
    learned.tracks,
    labels,
    run.sceneCuts,
    run.width / run.height,
    rejected,
    learned.params,
    undefined,
    findNumbers(players, playerId),
  );
  const offset = run.youtubeOffsetSec;
  return {
    runId: run.id,
    playerId,
    namedTracks: new Set(labels.filter((l) => l.playerId === playerId).map((l) => l.trackId)).size,
    noLook: found.noLook,
    candidates: found.candidates.map((c) => ({ ...c, firstT: c.firstT + offset, lastT: c.lastT + offset })),
    lookCheck: { baseline: learned.baseline, learned: learned.learned, used: learned.used },
  };
}

const playerParam = (req: Request) => {
  const player = new URL(req.url).searchParams.get("player") ?? "";
  if (!isUuid(player)) throw new HttpError(400, "player must be a player id");
  return player;
};

/** "Find all of <name>": unnamed tracks across the film likely to be that player, most likely first. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const player = playerParam(req);
  const repo = await getRepo();
  return NextResponse.json(await listFor(repo, id, player));
});

const trackIds = z.array(z.int().min(1)).max(500);
const bodySchema = z.object({ playerId: z.uuid(), accept: trackIds, reject: trackIds });

/**
 * The coach's answers to a "Find all" list: name the accepted tracks (whole tracks) and remember the
 * rejected ones, then answer the list again (naming more tracks can find more).
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const run = await runOf(repo, id);
  const [allTracks, allLabels] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id)]);
  const labels = visibleLabels(allLabels, notToName(run));
  const byId = new Map(visibleTracks(allTracks, notToName(run)).map((t) => [t.trackId, t]));
  const accept = [...new Set(body.accept)].map((trackId) => {
    const t = byId.get(trackId);
    if (!t) throw new HttpError(404, `Track ${trackId} is not in this film's tracking, or is marked "Not a player"`);
    return t;
  });
  if (body.reject.some((t) => !byId.has(t))) throw new HttpError(404, "A rejected track is not in this film's tracking");
  if (accept.some((t) => body.reject.includes(t.trackId)))
    throw new HttpError(400, "A track cannot be both accepted and rejected");
  const problem = acceptProblem(body.playerId, accept, labels);
  if (problem) throw new HttpError(409, problem);
  await repo.applyFindAll(
    run.id,
    body.playerId,
    accept.map((t) => ({ trackId: t.trackId, startT: t.firstT, endT: t.lastT })),
    body.reject,
  );
  return NextResponse.json(await listFor(repo, id, body.playerId));
});
