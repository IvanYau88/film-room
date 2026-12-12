import { NextResponse } from "next/server";
import { z } from "zod";
import { isOurs } from "@/lib/teams";
import { getRepo } from "@/db";
import { notToName, visibleLabels, visibleTracks } from "@/tracking/hidden";
import { linkParamsFor } from "@/tracking/links";
import { loadOffField } from "@/tracking/field-load";
import { NUMBER_LOG_ODDS, proposeMoment } from "@/tracking/moment";
import { withJersey } from "@/tracking/numbers";
import { requireAdmin } from "@/tracking/server";
import { cachedLinks } from "@/tracking/suggest-cache";
import { rejectionsWithLines } from "@/tracking/stat-log-load";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

/** Above this log-odds a proposed name is shown as likely, below it as a maybe. */
const LIKELY_LOG_ODDS = 2;
const MAX_SKIP = 2000;

const ids = (v: string | null) => (v ? v.split(",").filter(Boolean).map(Number) : []);

async function load(id: string) {
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const [tracks, labels, rejected, players, votes] = await Promise.all([
    repo.getTrackEnds(run.id),
    repo.listTrackLabels(run.id),
    repo.listTrackRejections(run.id),
    repo.listPlayers(),
    repo.getJerseyVotes(run.id),
  ]);
  return { repo, run, tracks, labels, rejected: await rejectionsWithLines(repo, id, run, tracks, rejected, players), players, votes };
}

/**
 * "Name everyone here" (`solveMoment`, README "Name players"): the moment with the most unnamed players worth
 * naming, and a name proposed for each by looks, every player once. ?skip=1,2 leaves out tracks the coach
 * passed over in this sitting. Names nothing: the coach confirms the set (POST).
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const search = new URL(req.url).searchParams;
  const skip = new Set(ids(search.get("skip")));
  if (skip.size > MAX_SKIP || ![...skip].every(Number.isInteger)) throw new HttpError(400, "skip must be track ids");
  // ?at=<YouTube seconds>: the frame the coach is paused on (a roll call, a huddle) instead of the busiest moment.
  const atRaw = search.get("at");
  const atSec = atRaw === null ? null : Number(atRaw);
  if (atSec !== null && !(Number.isFinite(atSec) && atSec >= 0)) throw new HttpError(400, "at must be a time in seconds");
  const { repo, run, tracks, labels, rejected, players, votes } = await load(id);
  // People on the bench and the sideline are left out where the field is mapped.
  const offField = await loadOffField(repo, run);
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
    params: linkParamsFor(run.appearanceMethod, run.appearanceLinks),
  });
  const ours = players.filter(isOurs);
  const numbered = ours.filter((p) => p.number);
  const hiddenSet = new Set(hidden);
  const { at, open, here, picks } = proposeMoment({
    tracks: withJersey(
      ctx.tracks.filter((t) => !hiddenSet.has(t.trackId)),
      votes,
    ),
    allTracks: tracks.filter((t) => !run.hiddenTracks.includes(t.trackId)),
    named,
    ourPlayers: new Set(ours.map((p) => p.id)),
    opponentTracks: run.opponentTracks,
    playerLooks: ctx.playerLooks,
    playerTeams: ctx.playerTeams,
    rejected,
    params: ctx.params,
    skip,
    offField,
    numbers: numbered.length
      ? {
          byPlayer: new Map(numbered.map((p) => [p.id, p.number!])),
          roster: new Set(numbered.map((p) => p.number!)),
          logOdds: NUMBER_LOG_ODDS,
        }
      : null,
    atT: atSec === null ? undefined : atSec - run.youtubeOffsetSec,
  });
  if (at === null) return NextResponse.json({ atSec: null, tracks: [], left: 0, busy: [] });
  const byTrack = new Map(picks.map((p) => [p.trackId, p]));
  const offset = run.youtubeOffsetSec;
  // Players already named on someone else on screen at that moment: not offered in the picker.
  const busy = [...new Set(named.filter((l) => l.startT <= at && at <= l.endT).map((l) => l.playerId))];
  return NextResponse.json({
    atSec: at + offset,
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
  await requireAdmin();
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
