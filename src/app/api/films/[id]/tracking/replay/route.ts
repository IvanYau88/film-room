import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName } from "@/tracking/hidden";
import { DEFAULT_LINKS, linkParamsFor, type LinkParams } from "@/tracking/links";
import { replayNaming, type ReplayPick } from "@/tracking/replay";
import { requireCoach } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../_lib";

export const maxDuration = 300;
/** Leave the response time to spare under maxDuration. */
const BUDGET_MS = 240_000;

/**
 * Replay the coach's names with the suggestions (`replay.ts`): clicks and wrong suggestions, for the current
 * link settings or `?variant={"elsePrior":0.2}` on top of them, with the simulated coach naming by hand
 * `?pick=longest|busiest|reach`. Read-only, for tuning.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const search = new URL(req.url).searchParams;
  const raw = search.get("variant");
  const pick = (search.get("pick") ?? "busiest") as ReplayPick;
  if (!["longest", "busiest", "reach"].includes(pick)) throw new HttpError(400, "pick must be longest, busiest or reach");
  let variant: Partial<LinkParams> = {};
  if (raw) {
    try {
      variant = JSON.parse(raw) as Partial<LinkParams>;
    } catch {
      throw new HttpError(400, "variant must be JSON");
    }
    if (typeof variant !== "object" || variant === null || Array.isArray(variant)) throw new HttpError(400, "variant must be an object");
    for (const k of Object.keys(variant)) if (!(k in DEFAULT_LINKS)) throw new HttpError(400, `unknown setting ${k}`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [labels, tracks] = await Promise.all([repo.listTrackLabels(run.id), repo.getTrackEnds(run.id)]);
  const started = Date.now();
  const result = replayNaming(
    tracks,
    labels,
    run.sceneCuts,
    run.width / run.height,
    { ...linkParamsFor(run.appearanceMethod, run.appearanceLinks), ...variant },
    { hidden: new Set(notToName(run)), deadline: started + BUDGET_MS, pick },
  );
  return NextResponse.json({ ...result, variant, pick, seconds: (Date.now() - started) / 1000 });
});
