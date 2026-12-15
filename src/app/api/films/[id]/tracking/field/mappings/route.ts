import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import type { Mat3 } from "@/tracking/field";
import { loadFieldWindow } from "@/tracking/field-load";
import type { LiveMappings } from "@/tracking/field-live";
import { shirtGroups } from "@/tracking/game-setup";
import { requireCoach } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/** Longest stretch one request may ask for, in seconds. */
const MAX_WINDOW_SEC = 60;

const round = (h: Mat3) => h.map((v) => Number(v.toPrecision(7))) as unknown as Mat3;

/**
 * Every processed frame's field mapping between ?from and ?to (YouTube seconds), so the field lines can be
 * drawn while the video plays and the Game view's rings lie flat on the grass. Accepted anchors only, as everywhere the field is read.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_WINDOW_SEC) {
    throw new HttpError(400, `from and to must be seconds, at most ${MAX_WINDOW_SEC} apart`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const [window, header] = await Promise.all([
    loadFieldWindow(repo, run, toFileTime(from, offset), toFileTime(to, offset)),
    repo.getTrackingHeader(run.id),
  ]);
  const index = new Map(window.anchors.map((a, k) => [a.id, k]));
  const body: LiveMappings = {
    t: window.frames.map((f) => Math.round((f.t + offset) * 1000) / 1000),
    h: window.mappings.map((m) => (m ? round(m.homography) : null)),
    a: window.mappings.map((m) => (m ? (index.get(m.anchorId) ?? -1) : -1)),
    anchors: window.anchors.map(({ id: anchorId, field, size }) => ({ id: anchorId, field, size })),
    colors: Object.fromEntries(shirtGroups(header).map((g) => [g.label, g.color])),
  };
  return NextResponse.json(body);
});
