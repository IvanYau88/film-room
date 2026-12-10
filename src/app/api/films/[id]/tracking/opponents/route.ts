import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { markedShirt, shirtGroups, shirtTracks } from "@/tracking/game-setup";
import { requireAdmin } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

const bodySchema = z.union([
  z.object({
    trackIds: z.array(z.int().min(1)).min(1).max(500),
    /** true: the other team; false: take the mark off. */
    opponent: z.boolean(),
  }),
  /**
   * A whole shirt group at once (`shirtTracks`): the tracker's confident tracks in that colour group. Marking
   * leaves named tracks alone; taking the mark off covers the whole group.
   */
  z.object({ shirt: z.enum(["A", "B"]), opponent: z.boolean() }),
]);

/**
 * The tracker's two shirt groups with their colours (`shirtGroups`), for marking the other team in one click,
 * and which one is marked now (`markedShirt`), so the panel shows it after a reload.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const header = await repo.getTrackingHeader(run.id);
  return NextResponse.json({ groups: shirtGroups(header), marked: markedShirt(header, run.opponentTracks) });
});

/**
 * Mark whole tracks as the other team in a game against another team, or take the mark off. Marked tracks stay
 * on the overlay and in the field numbers but are never offered a name. Names already on them are kept.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  if ("shirt" in body) {
    const named = body.opponent ? new Set((await repo.listTrackLabels(run.id)).map((l) => l.trackId)) : new Set<number>();
    const wanted = shirtTracks(await repo.getTrackingHeader(run.id), body.shirt, named);
    const opponentTracks = wanted.length ? await repo.setTracksOpponent(run.id, wanted, body.opponent) : run.opponentTracks;
    return NextResponse.json({ opponentTracks, count: wanted.length });
  }
  const known = new Set((await repo.getTrackEnds(run.id)).map((t) => t.trackId));
  const wanted = [...new Set(body.trackIds)];
  const missing = wanted.find((t) => !known.has(t));
  if (missing !== undefined) throw new HttpError(404, `Track ${missing} is not in this film's tracking`);
  const opponentTracks = await repo.setTracksOpponent(run.id, wanted, body.opponent);
  return NextResponse.json({ opponentTracks });
});
