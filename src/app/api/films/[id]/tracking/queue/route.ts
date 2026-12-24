import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { oddNames } from "@/tracking/odd-names";
import { isOurs } from "@/lib/teams";
import { opponentScores } from "@/tracking/opponent-guess";
import { GAIN_SHORTLIST, namingGains } from "@/tracking/gain";
import { namingQueue } from "@/tracking/queue";
import { requireAdmin, trackedRun } from "@/tracking/server";
import { cachedLinks } from "@/tracking/suggest-cache";
import { HttpError, route, type Ctx } from "../../../../_lib";
import { rejectionsWithLines } from "@/tracking/stat-log-load";

/** Most skipped tracks one request may pass (?skip=). */
const MAX_SKIP = 500;

const ids = (v: string | null) => (v ? v.split(",").filter(Boolean).map(Number) : []);

/**
 * "Name players" (`queue.ts`): names to check, then unnamed tracks, in YouTube time. ?after=<track> puts the
 * continuations of the track just named first; ?skip=1,2 leaves out tracks skipped in this sitting.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const url = new URL(req.url);
  const afterParam = url.searchParams.get("after");
  const after = afterParam === null ? undefined : Number(afterParam);
  const skip = ids(url.searchParams.get("skip"));
  if ((after !== undefined && !Number.isInteger(after)) || skip.length > MAX_SKIP || !skip.every(Number.isInteger)) {
    throw new HttpError(400, "after and skip must be track ids");
  }
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const [tracks, labels, coachRejected, confirmed, players] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.getNameChecks(run.id),
    repo.listPlayers(),
  ]);
  const rejected = await rejectionsWithLines(repo, id, run, tracks, coachRejected, players);
  const hidden = notToName(run);
  const unnamed = new Set(hidden);
  const named = visibleLabels(labels, hidden);
  const { suggestions, ctx } = cachedLinks({
    runId: run.id,
    tracks: visibleTracks(tracks, hidden),
    labels: named,
    hidden,
    rejected,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: linkParamsFor(run.appearanceMethod, run.appearanceLinks),
  });
  // Answered tracks: named one of ours, or marked (or named) as the other team.
  const ourPlayers = new Set(players.filter(isOurs).map((p) => p.id));
  const theirs = new Set(run.opponentTracks);
  for (const l of named) if (!ourPlayers.has(l.playerId)) theirs.add(l.trackId);
  const ours = new Set(named.filter((l) => ourPlayers.has(l.playerId) && !theirs.has(l.trackId)).map((l) => l.trackId));
  const shown = tracks.filter((t) => !run.hiddenTracks.includes(t.trackId));
  const odd = oddNames(tracks, labels, unnamed, confirmed);
  const opponentScore = opponentScores(shown, ours, theirs);
  const queueOf = (brought?: Map<number, number>) =>
    namingQueue({
      tracks,
      labels: named,
      notToName: unnamed,
      suggestions,
      odd,
      after,
      skip: new Set(skip),
      opponentScore,
      brought,
    });
  // The first few tracks to name are weighed again by what their names would bring (`gain.ts`).
  const first = queueOf();
  const shortlistIds = first.items
    .filter((i) => i.kind === "name" && !i.follows && !i.likelyOpponent)
    .slice(0, GAIN_SHORTLIST)
    .map((i) => i.trackId);
  // With the looks as the suggestions learned them (`suggest-cache.ts`).
  const shortlist = shortlistIds.flatMap((id) => ctx.byId.get(id) ?? []);
  const gains = namingGains(shortlist, {
    pool: ctx.tracks,
    labels: named,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: ctx.params,
    rejected,
    current: suggestions,
    notToName: unnamed,
  });
  const queue = shortlist.length ? queueOf(new Map(gains.map((g) => [g.trackId, g.brought]))) : first;
  const offset = run.youtubeOffsetSec;
  return NextResponse.json({
    ...queue,
    items: queue.items.map((item) =>
      item.kind === "check"
        ? { ...item, startT: item.startT + offset, endT: item.endT + offset, odd: { ...item.odd, startT: item.odd.startT + offset, endT: item.odd.endT + offset } }
        : { ...item, startT: item.startT + offset, endT: item.endT + offset },
    ),
  });
});
