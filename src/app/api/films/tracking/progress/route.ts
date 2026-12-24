import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName } from "@/tracking/hidden";
import { namingProgress } from "@/tracking/progress";
import { requireAdmin } from "@/tracking/server";
import { route } from "../../../_lib";

/** The share of each tracked film's tracked time that is named, by film, for the film list: one request for all of them. */
export const GET = route(async () => {
  await requireAdmin();
  const repo = await getRepo();
  const shares = await Promise.all(
    (await repo.listTrackingRuns()).map(async ({ filmId, run }) => {
      const [tracks, labels] = await Promise.all([repo.getTrackSpans(run.id), repo.listTrackLabels(run.id)]);
      const p = namingProgress(tracks, labels, notToName(run), run.sceneCuts, run.trackedSpan);
      return [filmId, p.trackedSec > 0 ? p.namedSec / p.trackedSec : 0] as const;
    }),
  );
  return NextResponse.json(Object.fromEntries(shares));
});
