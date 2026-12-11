import { notFound } from "next/navigation";
import { filmName } from "@/lib/film-title";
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
  const viewer = await coachPage(`/films/${id}`);
  if (!isFilmId(id)) notFound();
  const repo = await getRepo();
  // Tracking is off by default; with it off the page is exactly as before.
  const config = trackingConfig();
  const [film, clips, players, trackingData] = await Promise.all([
    repo.getFilm(id),
    repo.listFilmClips(id),
    repo.listPlayers(),
    config.enabled
      ? Promise.all([repo.getTrackingRun(id), repo.getTrackingRequest(id), repo.helperOnline()])
      : Promise.resolve(null),
  ]);
  if (!film) notFound();
  // Only the teams playing in this film are offered for naming.
  const roster = rosterFor(players, film);
  const tracking = trackingData
    ? {
        canImport: Boolean(config.trackerUrl && config.trackerToken),
        run: trackingData[0],
        helper: {
          enabled: Boolean(config.helperToken),
          problem: config.helperProblem,
          request: trackingData[1],
          helperOnline: trackingData[2],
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
      admin={viewer.admin}
    />
  );
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isFilmId(id) || (await getViewer())?.role !== "coach") return {};
  const film = await (await getRepo()).getFilm(id);
  return { title: film ? filmName(film.title, film.filmedOn).display : "Film" };
}
