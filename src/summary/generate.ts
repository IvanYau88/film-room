import { z } from "zod";
import { formatRange } from "@/lib/clip-range";
import type { ClipWithFilm, Player, SummaryContent, SummaryPoint } from "@/lib/types";
import type { LlmClient } from "@/llm";

const pointSchema = z.object({
  text: z.string().describe("One concise sentence"),
  clips: z.array(z.number().int()).describe("Clip numbers the point is based on, e.g. [1, 4]"),
});

export const summarySchema = z.object({
  strengths: z.array(pointSchema),
  recurringIssues: z.array(pointSchema),
  coachingPoints: z.array(pointSchema),
});

const SYSTEM = `You summarise individual film review for an ultimate frisbee player. You are given the reviewer's own notes on clips of that player, each numbered. You cannot see the video: rely only on the notes, tags and timestamps given, and never invent details about plays.

Return three lists:
- strengths: things the player does well, from positive clips.
- recurringIssues: problems that show up more than once, or a clear single issue worth fixing.
- coachingPoints: concrete things to work on, from coaching notes and the issues above.
Every point must cite the clip numbers it came from in "clips", and only clips that actually support it. Prefer patterns across several clips over restating one clip. If a list has nothing well supported, leave it empty. Keep each point to one sentence.`;

export function summaryPrompt(player: Player, clips: ClipWithFilm[]): string {
  const lines = clips.map((c, i) => {
    const note = c.note.trim() || "(no note)";
    return `[${i + 1}] film="${c.film.title}" (${c.film.filmedOn}) at ${formatRange({ start: c.startSec, end: c.endSec })} tag=${c.tag} note=${JSON.stringify(note)}`;
  });
  return `PLAYER: ${player.name}\nCLIPS (${clips.length}):\n${lines.join("\n")}`;
}

function toPoints(points: z.infer<typeof pointSchema>[], clips: ClipWithFilm[]): SummaryPoint[] {
  return points
    .map((p) => ({
      text: p.text.trim(),
      // Drop citations that point at no clip; the model only sees numbers.
      clipIds: [...new Set(p.clips)].flatMap((n) => (clips[n - 1] ? [clips[n - 1]!.id] : [])),
    }))
    // A claim with no evidence behind it is not shown.
    .filter((p) => p.text && p.clipIds.length > 0);
}

export async function generatePlayerSummary(
  llm: LlmClient,
  player: Player,
  clips: ClipWithFilm[],
): Promise<SummaryContent> {
  if (clips.length === 0) throw new Error("Player has no clips to summarise");
  const out = await llm.generate({
    task: "player_summary",
    system: SYSTEM,
    prompt: summaryPrompt(player, clips),
    schema: summarySchema,
    maxTokens: 4096,
  });
  return {
    strengths: toPoints(out.strengths, clips),
    recurringIssues: toPoints(out.recurringIssues, clips),
    coachingPoints: toPoints(out.coachingPoints, clips),
  };
}
