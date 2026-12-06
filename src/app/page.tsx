import { coachPage } from "@/auth/server";
import { AddFilmForm } from "@/components/add-film-form";
import { FilmList } from "@/components/film-list";
import { getRepo } from "@/db";
import { trackingConfig } from "@/tracking/server";

export const dynamic = "force-dynamic";

export default async function Home() {
  await coachPage("/");
  const films = await (await getRepo()).listFilms();

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <AddFilmForm />
      <section aria-labelledby="films-heading">
        {films.length === 0 ? (
          <>
            <h2 id="films-heading" className="mb-3 text-lg font-semibold tracking-tight">
              Films
            </h2>
            <p className="empty rounded-xl p-5 text-soft">
              No films yet. Paste a link above and the review starts right away.
            </p>
          </>
        ) : (
          <FilmList
            films={films.map(({ id, title, youtubeId, filmedOn, clipCount, pendingCount }) => ({ id, title, youtubeId, filmedOn, clipCount, pendingCount }))}
            tracking={trackingConfig().enabled}
          />
        )}
      </section>
    </div>
  );
}
