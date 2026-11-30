import { notFound } from "next/navigation";
import { coachPage, getViewer } from "@/auth/server";
import { getRepo } from "@/db";
import { otherTeams, rosterFor } from "@/lib/teams";
import { ReviewClient } from "@/components/review-client";
import { trackingConfig } from "@/tracking/server";
import { resolveSpeechConfig } from "@/voice/config";

export const dynamic = "force-dynamic";

const isFilmId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** The review screen: coach only. */
export default async function FilmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await coachPage(`/films/${id}`);
  if (!isFilmId(id)) notFound();
  const repo = await getRepo();
  const film = await repo.getFilm(id);
  if (!film) notFound();
  const [clips, players] = await Promise.all([repo.listFilmClips(id), repo.listPlayers()]);
  // Only the teams playing in this film are offered for naming.
  const roster = rosterFor(players, film);
  // Tracking is off by default; with it off the page is exactly as before.
  const config = trackingConfig();
  const tracking = config.enabled
    ? {
        canImport: Boolean(config.trackerUrl && config.trackerToken),
        run: await repo.getTrackingRun(id),
        helper: {
          enabled: Boolean(config.helperToken),
          problem: config.helperProblem,
          request: await repo.getTrackingRequest(id),
          helperOnline: await repo.helperOnline(),
        },
      }
    : undefined;
  return (
    <ReviewClient
      film={film}
      initialClips={clips}
      roster={roster}
      teams={otherTeams(players)}
      speech={resolveSpeechConfig(process.env)}
      tracking={tracking}
    />
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isFilmId(id) || (await getViewer())?.role !== "coach") return {};
  const film = await (await getRepo()).getFilm(id);
  return { title: film?.title ?? "Film" };
}
