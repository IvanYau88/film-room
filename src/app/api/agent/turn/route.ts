import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { runAgentTurn } from "@/agent/graph";
import { MAX_TURN_WORDS, MAX_WORD_LENGTH } from "@/agent/turns";
import { createAgentStore } from "@/db/agent-store";
import { getRepo } from "@/db";
import { rosterFor } from "@/lib/teams";
import { getLlm } from "@/llm";
import { HttpError, parseBody, route } from "../../_lib";

export const maxDuration = 60;

const bodySchema = z.object({
  filmId: z.uuid(),
  words: z
    .array(z.object({ text: z.string().max(MAX_WORD_LENGTH), start: z.number().min(0), end: z.number().min(0) }))
    .min(1)
    .max(MAX_TURN_WORDS),
});

/** One burst of the reviewer's speech goes through the agent graph; drafts come back as pending clips. */
export const POST = route(async (req: Request) => {
  await coachOnly();
  const { filmId, words } = await parseBody(req, bodySchema);
  const repo = await getRepo();
  const film = await repo.getFilm(filmId);
  if (!film) throw new HttpError(404, "Film not found");

  const events = await runAgentTurn(
    { llm: getLlm(), clips: createAgentStore(repo) },
    { filmId, durationSec: film.durationSec, roster: rosterFor(await repo.listPlayers(), film), words },
  );
  return NextResponse.json({ events, clips: await repo.listFilmClips(filmId) });
});
