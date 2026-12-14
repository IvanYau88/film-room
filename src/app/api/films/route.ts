import { NextResponse } from "next/server";
import { z } from "zod";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { parseYouTubeUrl, youtubeWatchUrl } from "@/lib/youtube";
import { HttpError, parseBody, route } from "../_lib";

const bodySchema = z.object({
  url: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  filmedOn: z.iso.date().optional(),
});

async function fetchYouTubeTitle(videoId: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(videoId))}`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { title?: string };
    return data.title?.trim() || null;
  } catch {
    return null;
  }
}

export const POST = route(async (req: Request) => {
  await coachOnly();
  const body = await parseBody(req, bodySchema);
  const parsed = parseYouTubeUrl(body.url);
  if (!parsed) throw new HttpError(400, "That does not look like a YouTube link");

  if (parsed.startSec > 86400) throw new HttpError(400, "Check the YouTube start time");
  const title = body.title ?? (await fetchYouTubeTitle(parsed.videoId)) ?? "Untitled film";
  const filmedOn = body.filmedOn ?? new Date().toISOString().slice(0, 10);
  const repo = await getRepo();
  const film = await repo.createFilm({ title, youtubeId: parsed.videoId, filmedOn }, parsed.startSec);
  return NextResponse.json({ film, startSec: parsed.startSec }, { status: 201 });
});
