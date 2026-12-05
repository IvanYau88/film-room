import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { clearSpans, proposeFix, type Span } from "@/tracking/conflict-fix";
import { conflictKey, nameConflicts } from "@/tracking/conflicts";
import { notToName } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { requireCoach } from "@/tracking/server";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

async function load(id: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [tracks, labels] = await Promise.all([repo.getTrackEnds(run.id), repo.listTrackLabels(run.id)]);
  const hidden = new Set(notToName(run));
  const byId = new Map(tracks.map((t) => [t.trackId, t]));
  const params = linkParamsFor(run.appearanceMethod, run.appearanceLinks);
  const conflicts = nameConflicts(labels, hidden).map((c) => ({ ...c, fix: proposeFix(c, byId, labels, hidden, params) }));
  return { repo, run, labels, conflicts, byId };
}

/**
 * Every place one player is named on two boxes at once (`conflicts.ts`), earliest first, in YouTube time, each
 * with the box that looks more like the player (`proposeFix`; `sure` when the looks settle it).
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const { run, conflicts, byId } = await load(id);
  const offset = run.youtubeOffsetSec;
  const since = (trackId: number) => (byId.get(trackId)?.firstT ?? 0) + offset;
  return NextResponse.json({
    conflicts: conflicts.map(({ fix, ...c }) => ({
      ...c,
      startT: c.startT + offset,
      endT: c.endT + offset,
      /** When each box first appears, so the coach can tell them apart. */
      olderFrom: since(c.older),
      newerFrom: since(c.newer),
      keeper: fix?.keeper ?? null,
      sure: fix?.sure ?? false,
    })),
  });
});

const bodySchema = z.union([
  /** Apply every sure fix. */
  z.object({ sure: z.literal(true) }),
  /** The coach's answers: in each clash, the track that is not the player (it loses the name over the clash). */
  z.object({
    fixes: z
      .array(z.object({ playerId: z.uuid(), older: z.int().min(1), newer: z.int().min(1), loser: z.int().min(1) }))
      .min(1)
      .max(500),
  }),
]);

/** Settle clashes: clear the name from the losing box over the clash only. Clashes already gone are skipped. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const { repo, run, labels, conflicts } = await load(id);
  const spans: Span[] = [];
  let fixed = 0;
  if ("sure" in body) {
    for (const c of conflicts) {
      if (!c.fix?.sure) continue;
      spans.push(...c.fix.clears);
      fixed++;
    }
  } else {
    const byKey = new Map(conflicts.map((c) => [conflictKey(c), c]));
    for (const f of body.fixes) {
      if (f.loser !== f.older && f.loser !== f.newer) throw new HttpError(400, "The track to clear must be one of the two");
      const c = byKey.get(conflictKey(f));
      if (!c) continue;
      spans.push(...clearSpans(labels, f.loser, c.playerId, c.startT, c.endT));
      fixed++;
    }
  }
  await repo.clearTrackLabels(run.id, spans);
  return NextResponse.json({ fixed, left: conflicts.length - fixed });
});
