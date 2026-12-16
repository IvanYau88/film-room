import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { throwsOnField } from "@/tracking/field-map";
import { loadFieldWindow, windowField, windowInPlay } from "@/tracking/field-load";
import { onlyInPlay } from "@/tracking/in-play";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { route, type Ctx, secondsWindow } from "../../../../../_lib";

/** Longest window one request may ask for, in seconds, as for the field numbers. */
const MAX_WINDOW_SEC = 300;

/**
 * The throws between ?from and ?to (YouTube seconds) on the field: where each started and was caught, and who
 * stood near where a long one landed. What an admin needs to find the goals (`goals.ts`), without the
 * rest of the field numbers.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const [window, labels, disc] = await Promise.all([
    loadFieldWindow(repo, run, toFileTime(from, offset), toFileTime(to, offset)),
    repo.listTrackLabels(run.id),
    repo.getDiscFlights(run.id),
  ]);
  // Only the people on the field count: the sideline is not a team waiting for a pull (`in-play.ts`).
  const playing = onlyInPlay(
    window.frames,
    windowInPlay(window, run, {
      named: new Set(labels.map((l) => l.trackId)),
    }),
  );
  const field = windowField(window);
  return NextResponse.json({ field: field.id, fieldThrows: throwsOnField(disc.flights, playing, window.mappings, field) });
});
