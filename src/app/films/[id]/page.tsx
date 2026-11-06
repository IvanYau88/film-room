import { notFound } from "next/navigation";
import { getRepo } from "@/db";
import { ReviewClient } from "@/components/review-client";
import { isCoach, trackingConfig } from "@/tracking/server";
import { resolveSpeechConfig } from "@/voice/config";

export const dynamic = "force-dynamic";

export default async function FilmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const repo = await getRepo();
  const film = await repo.getFilm(id);
  if (!film) notFound();
  const [clips, roster] = await Promise.all([repo.listFilmClips(id), repo.listPlayers()]);
  // Tracking is coach-only and off by default; with it off the page is exactly as before.
  const config = trackingConfig();
  const coach = await isCoach(config);
  const tracking = config.enabled
    ? { coach, canImport: Boolean(config.trackerUrl && config.trackerToken), run: coach ? await repo.getTrackingRun(id) : null }
    : undefined;
  return (
    <ReviewClient
      film={film}
      initialClips={clips}
      roster={roster}
      speech={resolveSpeechConfig(process.env)}
      tracking={tracking}
    />
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return {};
  const film = await (await getRepo()).getFilm(id);
  return { title: film?.title ?? "Film" };
}
