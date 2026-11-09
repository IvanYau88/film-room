import Link from "next/link";
import { coachPage } from "@/auth/server";
import { AddFilmForm } from "@/components/add-film-form";
import { getRepo } from "@/db";
import { youtubeThumbnailUrl } from "@/lib/youtube";

export const dynamic = "force-dynamic";

export default async function Home() {
  await coachPage("/");
  const films = await (await getRepo()).listFilms();

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <AddFilmForm />
      <section aria-labelledby="films-heading">
        <h2 id="films-heading" className="mb-3 text-lg font-semibold tracking-tight">
          Films
        </h2>
        {films.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line p-5 text-soft">
            No films yet. Paste a link above and the review starts right away.
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {films.map((f) => (
              <li key={f.id}>
                <Link href={`/films/${f.id}`} className="group block overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-turf">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={youtubeThumbnailUrl(f.youtubeId)} alt="" className="aspect-video w-full bg-surface-2 object-cover" loading="lazy" />
                  <div className="p-3">
                    <p className="line-clamp-2 font-medium leading-snug group-hover:underline">{f.title}</p>
                    <p className="mt-1 text-sm text-soft">
                      {new Date(`${f.filmedOn}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "medium" })}
                      {" - "}
                      {f.clipCount} {f.clipCount === 1 ? "clip" : "clips"}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
