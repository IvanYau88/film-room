import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { loadFieldWindow, projectFieldLines, windowField } from "@/tracking/field-load";
import { requireCoach } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { anchorField, checkAnchor } from "@/tracking/field";
import { HttpError, isUuid, route, type Ctx } from "../../../../../_lib";

/** Half the window searched for the processed frame nearest ?at. */
const NEAR_SEC = 0.5;

/**
 * The field lines as the mapping places them at ?at (YouTube seconds), for checking it against the painted
 * lines. With ?anchor=<id>, that anchor's own mapping (a proposed anchor, checked before accepting it).
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const url = new URL(req.url);
  const at = Number(url.searchParams.get("at"));
  if (!Number.isFinite(at) || at < 0) throw new HttpError(400, "at must be seconds");
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const only = url.searchParams.get("anchor");
  if (only !== null) {
    const anchor = isUuid(only) ? (await repo.listFieldAnchors(run.id)).find((a) => a.id === only) : undefined;
    if (!anchor) throw new HttpError(404, "No such anchor");
    const homography = anchor.homography ?? checkAnchor(anchorField(anchor), anchor.points).homography;
    if (!homography) return NextResponse.json({ mapped: false });
    const mapping = { homography, anchorId: anchor.id, carrySec: 0 };
    return NextResponse.json({ mapped: true, anchorId: anchor.id, carrySec: 0, lines: projectFieldLines(mapping, anchorField(anchor)) });
  }
  const t = toFileTime(at, run.youtubeOffsetSec);
  const window = await loadFieldWindow(repo, run, t - NEAR_SEC, t + NEAR_SEC);
  let best = -1;
  for (const [k, f] of window.frames.entries()) {
    if (best < 0 || Math.abs(f.t - t) < Math.abs(window.frames[best]!.t - t)) best = k;
  }
  const mapping = best >= 0 ? window.mappings[best] : null;
  if (!mapping) return NextResponse.json({ mapped: false });
  return NextResponse.json({
    mapped: true,
    anchorId: mapping.anchorId,
    carrySec: mapping.carrySec,
    lines: projectFieldLines(mapping, windowField(window)),
  });
});
