import { coachPage } from "@/auth/server";
import { AddFilmForm } from "@/components/add-film-form";
import { FilmList } from "@/components/film-list";
import { FirstRun } from "@/components/first-run";
import { setupSteps } from "@/lib/first-run";
import { isOurs } from "@/lib/teams";
import { getRepo } from "@/db";
import { trackingConfig } from "@/tracking/server";

export const dynamic = "force-dynamic";

export default async function Home() {
  const viewer = await coachPage("/");
  const repo = await getRepo();
  const films = await repo.listFilms();
  // Before the first film, the setup steps take the empty list's place.
  const steps =
    films.length === 0
      ? setupSteps({
          players: (await repo.listPlayers()).filter(isOurs).length,
          films: 0,
          clips: 0,
          teamAccounts: (await repo.listTeamAccounts()).length,
        })
      : null;
  const tracking = trackingConfig();
  // Queueing films for tracking and how much of each is named are an admin's; a coach sees just the films.
  const adminTracking = tracking.enabled && viewer.admin;

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <AddFilmForm canTrack={adminTracking && Boolean(tracking.helperToken)} />
      <section aria-labelledby="films-heading">
        {films.length === 0 ? (
          <>
            <h2 id="films-heading" className="mb-3 text-lg font-semibold tracking-tight">
              Films
            </h2>
            {steps && <FirstRun steps={steps} />}
          </>
        ) : (
          <FilmList
            films={films.map(({ id, title, youtubeId, filmedOn, clipCount, pendingCount }) => ({ id, title, youtubeId, filmedOn, clipCount, pendingCount }))}
            tracking={adminTracking}
          />
        )}
      </section>
    </div>
  );
}
