import { NextResponse } from "next/server";
import { z } from "zod";
import { getRepo } from "@/db";
import { filmTeams, teamOf } from "@/lib/teams";
import { visibleLabels } from "@/tracking/hidden";
import { requireAdmin } from "@/tracking/server";
import { shotStarts } from "@/tracking/shots";
import { matchLogThrows, offLineNames, statCheck, type Shot } from "@/tracking/stat-log";
import { resolveThrows } from "@/tracking/throws";
import { HttpError, parseBody, route, type Ctx } from "../../../../_lib";

/** A game is a few hundred events; this is many games' worth. */
const MAX_EVENTS = 5000;
const MAX_POINTS = 200;
const name = z.string().trim().min(1).max(80);

const eventSchema = z.object({
  side: z.enum(["offense", "defense"]),
  action: z.string().max(40),
  passer: name.nullable(),
  receiver: name.nullable(),
  defender: name.nullable(),
  t: z.number().finite(),
});
const pointSchema = z.object({
  ours: z.int().min(0),
  theirs: z.int().min(0),
  start: z.enum(["O", "D"]),
  line: z.array(name).max(28),
  seconds: z.number().finite().min(0),
  events: z.array(eventSchema).max(MAX_EVENTS),
});
const spanSchema = z.object({ startSec: z.number().finite().min(0), endSec: z.number().finite() }).refine((s) => s.endSec > s.startSec, "A point must end after it starts").nullable();
const bodySchema = z
  .object({
    game: z.object({
      key: z.string().max(300),
      date: z.string().max(40),
      tournament: z.string().max(120),
      opponent: z.string().max(120),
      points: z.array(pointSchema).min(1).max(MAX_POINTS),
    }),
    team: z.string().max(80),
    names: z.record(name, z.uuid().nullable()),
    spans: z.array(spanSchema),
  })
  .refine((b) => b.spans.length === b.game.points.length, "One place on the film for each point")
  .refine((b) => b.game.points.reduce((n, p) => n + p.events.length, 0) <= MAX_EVENTS, `At most ${MAX_EVENTS} events`);

/**
 * The film's UltiAnalytics log (README "Stat log"): what the admin saved, the film's shots to line points up
 * with, and what the log says about the names and throws so far: names in points their player sat out, throws
 * it matches (offered in the throws panel, never applied), and players whose throws and catches differ.
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const starts = shotStarts(run.sceneCuts, run.trackedSpan, offset);
  const shots: Shot[] = starts.map((s, k) => ({ startSec: s, endSec: starts[k + 1] ?? run.trackedSpan[1] + offset }));
  const log = await repo.getStatLog(id);
  if (!log) return NextResponse.json({ log: null, shots });
  const [labels, players, { flights, picks, receiverPicks }] = await Promise.all([repo.listTrackLabels(run.id), repo.listPlayers(), repo.getDiscFlights(run.id)]);
  const named = visibleLabels(labels, run.hiddenTracks);
  const throws = resolveThrows(flights, offset, labels, picks, run.hiddenTracks, receiverPicks);
  const matched = matchLogThrows(log, throws);
  return NextResponse.json({
    log,
    shots,
    offLine: offLineNames(log, named, offset, new Set(players.filter((p) => teamOf(p) === log.team).map((p) => p.id))),
    throws: [...matched].map(([flightId, t]) => ({
      flightId,
      point: t.point,
      action: t.action,
      passerId: log.names[t.passer] ?? null,
      receiverId: t.receiver ? (log.names[t.receiver] ?? null) : null,
      caught: t.caught,
    })),
    statCheck: statCheck(log, throws),
  });
});

/** Save the game, its names on the roster and its points on the film, as the admin checked them. */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const body = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const [run, film] = await Promise.all([repo.getTrackingRun(id), repo.getFilm(id)]);
  if (!run || !film) throw new HttpError(404, "This film has no tracking");
  if (!filmTeams(film).includes(body.team)) throw new HttpError(400, "That team is not playing in this film");
  const team = new Set((await repo.listPlayers()).filter((p) => teamOf(p) === body.team).map((p) => p.id));
  if (Object.values(body.names).some((p) => p !== null && !team.has(p))) throw new HttpError(400, "A name is matched to someone not on that team");
  await repo.saveStatLog(id, body);
  return NextResponse.json({ saved: true });
});

/** Forget the film's log: the lines stop narrowing the names offered. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  await repo.deleteStatLog(id);
  return NextResponse.json({ deleted: true });
});
