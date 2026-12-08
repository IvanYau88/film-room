import { NextResponse } from "next/server";
import { coachOnly } from "@/auth/server";
import { getRepo } from "@/db";
import { teamClipsCsv } from "@/lib/clips-csv";
import { filmName } from "@/lib/film-title";
import { route } from "../../_lib";

/** Every film's saved clips, coach notes included, as one spreadsheet download (Team page). Drafts are left out. */
export const GET = route(async () => {
  await coachOnly();
  const repo = await getRepo();
  const [films, roster] = await Promise.all([repo.listFilms(), repo.listPlayers()]);
  const withClips = await Promise.all(
    films
      .filter((f) => f.clipCount > 0)
      .map(async (f) => {
        const name = filmName(f.title, f.filmedOn);
        const clips = (await repo.listFilmClips(f.id)).filter((c) => c.status === "accepted");
        return { name: name.display, playedOn: name.playedOn, youtubeId: f.youtubeId, clips };
      }),
  );
  const today = new Date().toISOString().slice(0, 10);
  return new NextResponse(teamClipsCsv(withClips, roster), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="team clips ${today}.csv"`,
      "Cache-Control": "no-store",
    },
  });
});
