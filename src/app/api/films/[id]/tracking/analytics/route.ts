import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { rosterFor } from "@/lib/teams";
import { requireAdmin, requireCoach } from "@/tracking/server";
import { reviewSchema, seasonStats, type AnalyticsData, type Kits, type Review } from "@/tracking/analytics";
import { trackNumber, withJersey } from "@/tracking/numbers";
import { trackTeams } from "@/tracking/teams";
import type { TrackLabel } from "@/tracking/labels";
import { HttpError, isUuid, readBody, route, type Ctx } from "../../../../_lib";

/** The name that covers most of a track, if it has any. */
function longestName(labels: TrackLabel[]): string | null {
  const time = new Map<string,number>();
  for (const l of labels) time.set(l.playerId,(time.get(l.playerId) ?? 0)+l.endT-l.startT);
  return [...time].sort((a,b)=>b[1]-a[1])[0]?.[0] ?? null;
}

async function load(id: string) {
  if (!isUuid(id)) throw new HttpError(404,"Film not found");
  const repo = await getRepo();
  const [run, film, saved] = await Promise.all([repo.getTrackingRun(id),repo.getFilm(id),repo.getAnalytics(id)]);
  if (!run || !film) throw new HttpError(404,"This film has no tracking");
  const review: Review = saved?.review ?? {
    start:0, lightAttacks:"unknown", season:film.filmedOn.slice(0,4), edits:[],
  };
  const [tracks,labels,votes] = await Promise.all([
    repo.getTrackEnds(run.id),repo.listTrackLabels(run.id),repo.getJerseyVotes(run.id),
  ]);
  const teams = trackTeams(tracks,labels,run.opponentTracks);
  const hidden = new Set(run.hiddenTracks);
  const kits: Kits = {};
  const counts = {L:0,D:0,U:0};
  // Order is independent of visibility. Restoring a hidden person must not renumber the rest.
  for (const track of withJersey(tracks,votes).sort((a,b)=>a.firstT-b.firstT || a.trackId-b.trackId)) {
    const shirt = track.team === "A" ? "L" : track.team === "B" ? "D" : "U";
    const code = shirt + (++counts[shirt]);
    if (!hidden.has(track.trackId)) kits[track.trackId] = {
      code, team:teams.get(track.trackId) ?? null,
      jersey:run.opponentTracks.includes(track.trackId) ? null : trackNumber(track)?.number ?? null,
      named:longestName(labels.filter(l => l.trackId === track.trackId)),
    };
  }
  return {repo,run,film,kits,review,revision:saved?.revision ?? 0};
}

export const GET = route(async (_req: Request, {params}: Ctx) => {
  await requireCoach();
  const {id} = await params;
  const {repo,run,kits,review,revision} = await load(id);
  const season = seasonStats(await repo.seasonReviews(review.season,id));
  return NextResponse.json({runId:run.id,review,revision,kits,season} satisfies AnalyticsData);
});

const update = z.object({runId:z.uuid(),revision:z.int().nonnegative(),review:reviewSchema});
export const PUT = route(async (req: Request, {params}: Ctx) => {
  await requireAdmin();
  const {id} = await params;
  const raw = await readBody(req, 2_000_000, "Game log");
  let input: unknown;
  try { input=JSON.parse(raw.toString()); } catch { throw new HttpError(400,"Invalid game log"); }
  const {runId,revision,review} = update.parse(input);
  const {repo,run,film,kits,review:old} = await load(id);
  const players = new Set(rosterFor(await repo.listPlayers(),film).map(p=>p.id));
  const codes = new Map(Object.values(kits).map(k=>[k.code,k]));
  const conflict = new HttpError(409,"This film changed. Reload before editing.");
  if (runId!==run.id) throw conflict;
  for (const e of review.edits) {
    if (old.edits.some(b=>b.key===e.key && Object.entries(e).every(([key,v])=>b[key as keyof typeof e]===v))) continue;
    if (!e.key.startsWith(runId+":") && !e.key.startsWith("manual:")) throw conflict;
    if ([e.from,e.to,e.defender].some(p=>p && !players.has(p) && !codes.has(p))) throw new HttpError(400,"A player is missing");
  }
  if (!await repo.saveAnalytics(id,runId,revision,review)) throw conflict;
  return NextResponse.json({revision:revision+1});
});
