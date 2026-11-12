import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { resolveThrows, throwDraft, type ThrowDraft } from "@/tracking/throws";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [{ flights, drafted, picks }, labels] = await Promise.all([
    repo.getDiscFlights(run.id),
    repo.listTrackLabels(run.id),
  ]);
  return { repo, run, drafted, throws: resolveThrows(flights, run.youtubeOffsetSec, labels, picks, run.hiddenTracks) };
}

/** Disc flights on the YouTube clock, with the players named at each end, and which are drafted. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { throws, drafted } = await load(id);
  return NextResponse.json({ throws, drafted });
});

/** Draft a pending clip for every throw between two named players that has not been drafted yet. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { repo, run, throws, drafted } = await load(id);
  const film = await repo.getFilm(id);
  const names = new Map((await repo.listPlayers()).map((p) => [p.id, p.name]));
  const done = new Set(drafted);
  const drafts = throws
    .filter((t) => !done.has(t.flightId))
    .map((t) => throwDraft(t, names, film?.durationSec ?? undefined))
    .filter((d): d is ThrowDraft => d !== null);
  const clips = await repo.draftThrows(id, run.id, drafts);
  const after = await repo.getDiscFlights(run.id);
  return NextResponse.json({ clips, drafted: after.drafted });
});

const pickSchema = z.object({
  flightId: z.int().min(1),
  /** One of the flight's thrower candidates, or null to go back to the tracker's first. */
  trackId: z.int().min(1).nullable(),
});

/** Choose who threw a flight from the tracker's candidates (never applied by the tracker itself). */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, pickSchema);
  const { repo, run, throws, drafted } = await load(id);
  const target = throws.find((t) => t.flightId === body.flightId);
  if (!target) throw new HttpError(404, `Flight ${body.flightId} is not in this film's tracking`);
  if (drafted.includes(body.flightId)) throw new HttpError(409, "This throw is already drafted");
  if (body.trackId !== null && !target.throwerCandidates.some((c) => c.trackId === body.trackId)) {
    throw new HttpError(400, `Track ${body.trackId} is not one of this throw's thrower candidates`);
  }
  await repo.setThrowerPick(run.id, body.flightId, body.trackId);
  const after = await load(id);
  return NextResponse.json({ throws: after.throws, drafted: after.drafted });
});
