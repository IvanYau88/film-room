import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { requireAdmin, requireCoach } from "@/tracking/server";
import { resolveThrows, throwDraft, type ThrowDraft } from "@/tracking/throws";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [{ flights, drafted, picks, receiverPicks }, labels] = await Promise.all([
    repo.getDiscFlights(run.id),
    repo.listTrackLabels(run.id),
  ]);
  return {
    repo,
    run,
    drafted,
    throws: resolveThrows(flights, run.youtubeOffsetSec, labels, picks, run.hiddenTracks, receiverPicks),
  };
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

const pickSchema = z.union([
  z.object({
    flightId: z.int().min(1),
    /** One of the flight's thrower candidates, or null to go back to the tracker's first. */
    trackId: z.int().min(1).nullable(),
  }),
  z.object({
    flightId: z.int().min(1),
    /** A player on the roster, when the real thrower is not among the candidates. */
    thrower: z.object({ playerId: z.string().min(1) }),
  }),
  z.object({
    flightId: z.int().min(1),
    /** A player on the roster, "incomplete" when nobody caught it, or null to go back to the tracker's guess. */
    receiver: z.union([z.object({ playerId: z.string().min(1) }), z.literal("incomplete"), z.null()]),
  }),
]);

/**
 * Choose who threw a flight from the tracker's candidates or the roster (never applied by the tracker itself),
 * or set who caught it from the roster. Correcting the throws gets the film ready, an admin's work.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, pickSchema);
  const { repo, run, throws, drafted } = await load(id);
  const target = throws.find((t) => t.flightId === body.flightId);
  if (!target) throw new HttpError(404, `Flight ${body.flightId} is not in this film's tracking`);
  if (drafted.includes(body.flightId)) throw new HttpError(409, "This throw is already drafted");
  if ("receiver" in body) {
    const r = body.receiver;
    if (r !== null && r !== "incomplete" && !(await repo.listPlayers()).some((p) => p.id === r.playerId)) {
      throw new HttpError(400, "That player is not on the roster");
    }
    await repo.setReceiverPick(run.id, body.flightId, r === null ? undefined : r === "incomplete" ? null : r.playerId);
  } else if ("thrower" in body) {
    if (!(await repo.listPlayers()).some((p) => p.id === body.thrower.playerId)) throw new HttpError(400, "That player is not on the roster");
    await repo.setThrowerPick(run.id, body.flightId, { playerId: body.thrower.playerId });
  } else {
    if (body.trackId !== null && !target.throwerCandidates.some((c) => c.trackId === body.trackId)) {
      throw new HttpError(400, `Track ${body.trackId} is not one of this throw's thrower candidates`);
    }
    await repo.setThrowerPick(run.id, body.flightId, body.trackId);
  }
  const after = await load(id);
  return NextResponse.json({ throws: after.throws, drafted: after.drafted });
});
