import { NextResponse } from "next/server";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { getLlm } from "@/llm";
import { generatePlayerSummary } from "@/summary/generate";
import { HttpError, route, type Ctx } from "../../../_lib";

export const maxDuration = 60;

export const POST = route(async (_req: Request, { params }: Ctx) => {
  await coachOnly();
  const { id } = await params;
  const repo = await getRepo();
  const player = (await repo.listPlayers()).find((p) => p.id === id);
  if (!player) throw new HttpError(404, "Player not found");

  const clips = await repo.listPlayerClips(id);
  if (clips.length === 0) throw new HttpError(400, `${player.name} has no clips to summarise yet`);

  const llm = getLlm();
  const content = await generatePlayerSummary(llm, player, clips);
  await repo.saveSummary(id, content, llm.model, clips);
  const summary = await repo.getSummary(id, clips);
  return NextResponse.json({ summary });
});
