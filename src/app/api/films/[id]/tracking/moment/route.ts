import { NextResponse } from "next/server";
import { z } from "zod";
import { isOurs } from "@/lib/teams";
import { getRepo } from "@/db";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { opponentScores, VERY_LIKELY } from "@/tracking/opponent-guess";
import { busiestMoment } from "@/tracking/progress";
import { MIN_UNNAMED_SEC } from "@/tracking/queue";
import { requireCoach } from "@/tracking/server";
import { solveMoment } from "@/tracking/solver";
import { cachedLinks } from "@/tracking/suggest-cache";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

/** Above this log-odds a proposed name is shown as likely, below it as a maybe. */
const LIKELY_LOG_ODDS = 2;
/** Proposals below this log-odds are not made (`replay-export.ts` on 8 named practices: the fewest clicks). */
const MIN_LOG_ODDS = -1;
const MAX_SKIP = 2000;

const ids = (v: string | null) => (v ? v.split(",").filter(Boolean).map(Number) : []);

async function load(id: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [tracks, labels, rejected, players] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.listPlayers(),
  ]);
  return { repo, run, tracks, labels, rejected, players };
}

/**
 * "Name everyone here" (`solveMoment`, README "Name players"): the moment with the most unnamed players worth
 * naming, and a name proposed for each by looks, every player once. ?skip=1,2 leaves out tracks the coach
 * passed over in this sitting. Names nothing: the coach confirms the set (POST).
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const skip = new Set(ids(new URL(req.url).searchParams.get("skip")));
  if (skip.size > MAX_SKIP || ![...skip].every(Number.isInteger)) throw new HttpError(400, "skip must be track ids");
  const { run, tracks, labels, rejected, players } = await load(id);
  const hidden = notToName(run);
  const named = visibleLabels(labels, hidden);
  const { ctx } = cachedLinks({
    runId: run.id,
    tracks: visibleTracks(tracks, hidden),
    labels: named,
    hidden,
    rejected,
    sceneCuts: run.sceneCuts,
    aspect: run.width / run.height,
    params: linkParamsFor(run.appearanceMethod),
  });

  // The other team is never offered: tracks marked or named as theirs, and ones the guess is very sure of.
  const ourPlayers = new Set(players.filter(isOurs).map((p) => p.id));
  const theirs = new Set(run.opponentTracks);
  for (const l of named) if (!ourPlayers.has(l.playerId)) theirs.add(l.trackId);
  const ours = new Set(named.filter((l) => ourPlayers.has(l.playerId) && !theirs.has(l.trackId)).map((l) => l.trackId));
  const opponent = opponentScores(
    tracks.filter((t) => !run.hiddenTracks.includes(t.trackId)),
    ours,
    theirs,
  );
  const labelled = new Set(named.map((l) => l.trackId));
  const hiddenSet = new Set(hidden);
  const open = ctx.tracks.filter(
    (t) =>
      !hiddenSet.has(t.trackId) &&
      !theirs.has(t.trackId) &&
      !labelled.has(t.trackId) &&
      !skip.has(t.trackId) &&
      (opponent.get(t.trackId) ?? 0) < VERY_LIKELY &&
      t.lastT - t.firstT >= MIN_UNNAMED_SEC,
  );
  const at = busiestMoment(
    open.map((t) => [t.firstT, t.lastT] as const),
    -Infinity,
    Infinity,
  );
  if (!at) return NextResponse.json({ atSec: null, tracks: [], left: 0, busy: [] });
  const here = open.filter((t) => t.firstT <= at.t && at.t <= t.lastT);
  const looks = new Map([...ctx.playerLooks].filter(([p]) => ourPlayers.has(p)));
  const picks = solveMoment(here, named, looks, ctx.playerTeams, {
    params: ctx.params,
    rejected,
    minLogOdds: MIN_LOG_ODDS,
  });
  const byTrack = new Map(picks.map((p) => [p.trackId, p]));
  const offset = run.youtubeOffsetSec;
  // Players already named on someone else on screen at that moment: not offered in the picker.
  const busy = [...new Set(named.filter((l) => l.startT <= at.t && at.t <= l.endT).map((l) => l.playerId))];
  return NextResponse.json({
    atSec: at.t + offset,
    left: open.length,
    busy,
    tracks: here
      .map((t) => {
        const p = byTrack.get(t.trackId);
        return {
          trackId: t.trackId,
          startT: t.firstT + offset,
          endT: t.lastT + offset,
          playerId: p?.playerId ?? null,
          sure: p ? (p.logOdds >= LIKELY_LOG_ODDS ? "likely" : "maybe") : null,
        };
      })
      // Proposed names first, the surest first; then the ones with none.
      .sort((a, b) => Number(b.playerId !== null) - Number(a.playerId !== null) || Number(b.sure === "likely") - Number(a.sure === "likely")),
  });
});

const trackId = z.int().min(1);
const bodySchema = z.object({
  names: z.array(z.object({ trackId, playerId: z.uuid() })).max(40),
  notThem: z.array(z.object({ trackId, playerId: z.uuid() })).max(40),
});

/**
 * The coach's answers for one moment: name each track (whole track) and remember each proposed name they
 * turned down ("Not them"). Refused, with nothing saved, if a track is already named as someone else or a
 * player would be in two places at once.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const { repo, run, tracks, labels } = await load(id);
  const hidden = notToName(run);
  const byId = new Map(visibleTracks(tracks, hidden).map((t) => [t.trackId, t]));
  const named = visibleLabels(labels, hidden);
  const all = [...body.names, ...body.notThem];
  const missing = all.find((n) => !byId.has(n.trackId));
  if (missing) throw new HttpError(404, `Track ${missing.trackId} is not in this film's tracking, or is marked "Not a player"`);
  if (new Set(body.names.map((n) => n.trackId)).size !== body.names.length) throw new HttpError(400, "A track is named twice");
  for (const n of body.names) {
    const t = byId.get(n.trackId)!;
    if (named.some((l) => l.trackId === n.trackId && l.playerId !== n.playerId)) {
      throw new HttpError(409, "One of these is already named as someone else. Load the moment again.");
    }
    const clash = (s: number, e: number) => s < t.lastT && t.firstT < e;
    const elsewhere = named.some((l) => l.playerId === n.playerId && l.trackId !== n.trackId && clash(l.startT, l.endT));
    const twice = body.names.some((m) => m !== n && m.playerId === n.playerId && clash(byId.get(m.trackId)!.firstT, byId.get(m.trackId)!.lastT));
    if (elsewhere || twice) throw new HttpError(409, "A player would be in two places at once. Change one of the names.");
  }
  await repo.applyMoment(
    run.id,
    body.names.map((n) => ({ ...n, startT: byId.get(n.trackId)!.firstT, endT: byId.get(n.trackId)!.lastT })),
    body.notThem,
  );
  return NextResponse.json({ named: body.names.length });
});
