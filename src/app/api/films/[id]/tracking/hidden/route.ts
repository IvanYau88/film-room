import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { tracksInArea } from "@/tracking/area-hide";
import { anchorField, carryAnchors } from "@/tracking/field";
import { offFieldTracks } from "@/tracking/game-setup";
import { toFileTime } from "@/tracking/schema";
import { requireAdmin } from "@/tracking/server";
import type { HiddenTrack } from "@/tracking/types";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

async function load(filmId: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(filmId);
  if (!run) throw new HttpError(404, "This film has no tracking");
  return { repo, run };
}

/**
 * The hidden tracks on the YouTube clock, with why each is hidden, for the Show hidden list: the ones the coach
 * hid first (a slip of "Not a player" is the one to find), then the tracker's, each in film order.
 */
async function hiddenTracks(filmId: string): Promise<HiddenTrack[]> {
  const { repo, run } = await load(filmId);
  const hidden = new Set(run.hiddenTracks);
  return (await repo.getTrackEnds(run.id))
    .filter((t) => hidden.has(t.trackId))
    .map((t): HiddenTrack => ({
      trackId: t.trackId,
      reason: t.offField ?? "coach",
      startSec: t.firstT + run.youtubeOffsetSec,
      endSec: t.lastT + run.youtubeOffsetSec,
    }))
    .sort((a, b) => Number(a.reason !== "coach") - Number(b.reason !== "coach") || a.startSec - b.startSec);
}

export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  return NextResponse.json({ hidden: await hiddenTracks(id) });
});

const bodySchema = z.union([
  z.object({
    trackId: z.int().min(1),
    /** true: "Not a player" for the whole track; false: restore it. */
    hidden: z.boolean(),
  }),
  /** Restore every track the tracker tagged as off the field at once. */
  z.object({ restoreOffField: z.literal(true) }),
  /** Hide everyone whose feet stay outside the mapped field lines over the whole film (`offFieldTracks`). */
  z.object({ offFieldByLines: z.literal(true) }),
  /** Several tracks at once: everyone in an area the coach dragged over (far background, a crowd). */
  z.object({ trackIds: z.array(z.int().min(1)).min(1).max(500), hidden: z.boolean() }),
  /**
   * "Hide area" for the whole shot: the area dragged over (fractions of the picture) at YouTube time
   * `atSec`, followed through the drone's motion to the shot's other frames (`tracksInArea`). `trackIds`
   * are the people in it at that moment, hidden as well.
   */
  z.object({
    area: z
      .object({ x1: z.number().min(0).max(1), y1: z.number().min(0).max(1), x2: z.number().min(0).max(1), y2: z.number().min(0).max(1) })
      .refine((a) => a.x2 > a.x1 && a.y2 > a.y1, "The area needs a width and a height"),
    atSec: z.number(),
    trackIds: z.array(z.int().min(1)).max(500).default([]),
  }),
]);

/**
 * Mark a whole track "Not a player" (bench, passers-by), or restore it. Names given to it are kept. Tracks the
 * tracker tagged as off the field start hidden and are restored the same way.
 */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const { repo, run } = await load(id);
  if ("restoreOffField" in body) {
    const ids = await repo.restoreOffFieldTracks(run.id);
    return NextResponse.json({ hiddenTracks: ids, hidden: await hiddenTracks(id) });
  }
  if ("offFieldByLines" in body) {
    const [all, frames, labels] = await Promise.all([
      repo.listFieldAnchors(run.id),
      repo.trackingFrames(run.id, 0, Number.MAX_SAFE_INTEGER),
      repo.listTrackLabels(run.id),
    ]);
    // Proposed anchors (venue matching) map nothing until the coach accepts them.
    const anchors = all.filter((a) => !a.proposed);
    if (!anchors.length) throw new HttpError(409, "Map the field first: anchor a frame in the Field panel");
    const mappings = carryAnchors(frames, anchors, { sceneCuts: run.sceneCuts, assumeStill: !run.cameraMotion });
    const fields = new Map(anchors.map((a) => [a.id, anchorField(a)]));
    const skip = new Set([...labels.map((l) => l.trackId), ...run.hiddenTracks]);
    const { trackIds, judged } = offFieldTracks(frames, mappings, (id) => fields.get(id) ?? null, skip);
    const ids = trackIds.length ? await repo.setTracksHidden(run.id, trackIds, true) : run.hiddenTracks;
    return NextResponse.json({ hiddenTracks: ids, hidden: await hiddenTracks(id), count: trackIds.length, judged });
  }
  const known = new Set((await repo.getTrackEnds(run.id)).map((t) => t.trackId));
  if ("area" in body) {
    const at = toFileTime(body.atSec, run.youtubeOffsetSec);
    const cuts = [...run.sceneCuts].sort((a, b) => a - b);
    const start = cuts.filter((c) => c <= at).at(-1) ?? run.trackedSpan[0];
    const end = cuts.find((c) => c > at) ?? run.trackedSpan[1];
    const [frames, labels] = await Promise.all([repo.trackingFrames(run.id, start, end), repo.listTrackLabels(run.id)]);
    const named = new Set(labels.map((l) => l.trackId));
    const found = tracksInArea(frames, body.area, at, cuts, named);
    const wanted = [...new Set([...body.trackIds.filter((t) => known.has(t) && !named.has(t)), ...found])];
    const ids = wanted.length ? await repo.setTracksHidden(run.id, wanted, true) : run.hiddenTracks;
    return NextResponse.json({ hiddenTracks: ids, hidden: await hiddenTracks(id), count: wanted.length });
  }
  const wanted = "trackIds" in body ? [...new Set(body.trackIds)] : [body.trackId];
  const missing = wanted.find((t) => !known.has(t));
  if (missing !== undefined) throw new HttpError(404, `Track ${missing} is not in this film's tracking`);
  const ids = await repo.setTracksHidden(run.id, wanted, body.hidden);
  return NextResponse.json({ hiddenTracks: ids, hidden: await hiddenTracks(id) });
});
