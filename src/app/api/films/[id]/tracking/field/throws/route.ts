import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { throwsOnField } from "@/tracking/field-map";
import { loadFieldWindow, windowField } from "@/tracking/field-load";
import { inPlayByFrame, onlyInPlay } from "@/tracking/in-play";
import { anchorField } from "@/tracking/field";
import { requireCoach } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/** Longest window one request may ask for, in seconds, as for the field numbers. */
const MAX_WINDOW_SEC = 300;

/**
 * The throws between ?from and ?to (YouTube seconds) on the field: where each started and was caught, and who
 * stood near where a long one landed. What the review screen needs to find the goals (`goals.ts`), without the
 * rest of the field numbers.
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
  const [window, labels, disc] = await Promise.all([
    loadFieldWindow(repo, run, toFileTime(from, offset), toFileTime(to, offset)),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
  ]);
  // Only the people on the field count: the sideline is not a team waiting for a pull (`in-play.ts`).
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  const playing = onlyInPlay(
    window.frames,
    inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
      hidden: new Set(run.hiddenTracks),
      named: new Set(labels.map((l) => l.trackId)),
      sceneCuts: run.sceneCuts,
    }),
  );
  const field = windowField(window);
  return NextResponse.json({ field: field.id, fieldThrows: throwsOnField(disc.flights, playing, window.mappings, field) });
});
