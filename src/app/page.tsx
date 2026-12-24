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
    <div className="mx-auto max-w-5xl">
      <div className="mb-6 flex flex-col justify-between gap-x-8 gap-y-3 sm:flex-row">
        <h1 className="text-xl leading-9 font-semibold">Films</h1>
        <AddFilmForm canTrack={adminTracking && Boolean(tracking.helperToken)} />
      </div>
      <section aria-label="Films">
        {films.length === 0 ? (
          steps && <FirstRun steps={steps} />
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
