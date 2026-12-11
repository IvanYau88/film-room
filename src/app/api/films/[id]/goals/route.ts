import { NextResponse } from "next/server";
import { z } from "zod";
import { adminOnly, coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { GOAL_SOURCES, GOAL_VERDICTS } from "@/lib/goals";
import { filmTeams } from "@/lib/teams";
import { HttpError, parseBody, route, type Ctx } from "../../../_lib";

const putSchema = z
  .object({
    id: z.uuid().optional(),
    atSec: z.number().min(0).max(60 * 60 * 24),
    verdict: z.enum(GOAL_VERDICTS),
    source: z.enum(GOAL_SOURCES),
    scorerId: z.uuid().nullable().default(null),
    assistId: z.uuid().nullable().default(null),
    team: z.string().max(100).nullable().default(null),
  })
  .refine((g) => !g.scorerId || g.scorerId !== g.assistId, "A player cannot assist their own goal");

async function film(id: string) {
  const repo = await getRepo();
  if (!(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return repo;
}

/** The goals an admin marked on the film, and the stretches they said held none (`src/lib/goals.ts`). */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const repo = await film(id);
  return NextResponse.json({ goals: await repo.listGoals(id) });
});

/** Mark a goal or "not a goal", or change one (with its id). Getting the film ready is an admin's work. */
export const PUT = route(async (req: Request, { params }: Ctx) => {
  await adminOnly();
  const { id } = await params;
  const goal = await parseBody(req, putSchema);
  const repo = await getRepo();
  const found = await repo.getFilm(id);
  if (!found) throw new HttpError(404, "Film not found");
  const teams = filmTeams(found);
  if (goal.team !== null && (teams.length < 2 || !teams.includes(goal.team))) throw new HttpError(400, "That team is not playing in this film");
  for (const playerId of [goal.scorerId, goal.assistId]) {
    if (playerId && !(await repo.getPlayer(playerId))) throw new HttpError(400, "That player is not on the roster");
  }
  const goals = await repo.saveGoal(id, goal);
  if (!goals) throw new HttpError(404, "No such goal");
  return NextResponse.json({ goals });
});

/** Take one back, ?id=... */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  await adminOnly();
  const { id } = await params;
  const goalId = new URL(req.url).searchParams.get("id") ?? "";
  const repo = await film(id);
  if (!z.uuid().safeParse(goalId).success || !(await repo.deleteGoal(id, goalId))) throw new HttpError(404, "No such goal");
  return NextResponse.json({ goals: await repo.listGoals(id) });
});
