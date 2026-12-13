import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { loadOffField } from "@/tracking/field-load";
import { acceptProblem } from "@/tracking/find";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { lookGroups, MEET_MIN_SEC, MEET_SHOWN } from "@/tracking/meet";
import { requireAdmin } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

/** More groups than this is not a team. */
const MAX_GROUPS = 60;

async function runOf(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return { repo, run };
}

/**
 * "Meet the team" (`meet.ts`, README "Meet the team"): the film's unnamed tracks of 10 s or more, on the field and
 * not the other team, grouped by how they look into ?groups= groups (about as many as players came), each shown
 * as its most typical tracks, in YouTube time. Names nothing: the coach names each group (POST).
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const groups = Number(new URL(req.url).searchParams.get("groups"));
  if (!Number.isInteger(groups) || groups < 1 || groups > MAX_GROUPS) throw new HttpError(400, `groups must be 1 to ${MAX_GROUPS}`);
  const { repo, run } = await runOf(id);
  const [tracks, labels, offField] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id), loadOffField(repo, run)]);
  const hidden = notToName(run);
  const named = new Set(visibleLabels(labels, hidden).map((l) => l.trackId));
  const pool = visibleTracks(tracks, hidden).filter((t) => t.look && !named.has(t.trackId) && !offField.has(t.trackId) && t.lastT - t.firstT >= MEET_MIN_SEC);
  const offset = run.youtubeOffsetSec;
  return NextResponse.json({
    runId: run.id,
    groups: lookGroups(pool, groups, MEET_SHOWN).map((g) => g.map((t) => ({ trackId: t.trackId, firstT: t.firstT + offset, lastT: t.lastT + offset }))),
  });
});

const trackIds = z.array(z.int().min(1)).max(MEET_SHOWN);
const bodySchema = z.object({ playerId: z.uuid(), accept: trackIds.min(1), reject: trackIds });

/** One group answered: the tracks that are the player named (whole tracks), "Not them" for the rest. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const { repo, run } = await runOf(id);
  const [allTracks, allLabels] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id)]);
  const labels = visibleLabels(allLabels, notToName(run));
  const byId = new Map(visibleTracks(allTracks, notToName(run)).map((t) => [t.trackId, t]));
  const missing = [...body.accept, ...body.reject].find((t) => !byId.has(t));
  if (missing !== undefined) throw new HttpError(404, `Track ${missing} is not in this film's tracking, or is marked "Not a player"`);
  if (body.accept.some((t) => body.reject.includes(t))) throw new HttpError(400, "A track cannot be both accepted and rejected");
  const accept = [...new Set(body.accept)].map((t) => byId.get(t)!);
  const problem = acceptProblem(body.playerId, accept, labels);
  if (problem) throw new HttpError(409, problem);
  await repo.applyFindAll(
    run.id,
    body.playerId,
    accept.map((t) => ({ trackId: t.trackId, startT: t.firstT, endT: t.lastT })),
    body.reject,
  );
  return NextResponse.json({ named: accept.length });
});
