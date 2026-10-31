import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { resolveThrows, throwDraft, type ThrowDraft } from "@/tracking/throws";
import { HttpError, route, type Ctx } from "../../../../_lib";

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [{ flights, drafted }, labels] = await Promise.all([repo.getDiscFlights(run.id), repo.listTrackLabels(run.id)]);
  return { repo, run, drafted, throws: resolveThrows(flights, run.youtubeOffsetSec, labels) };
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
