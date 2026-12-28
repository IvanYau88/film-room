// Puts made-up players and one tracked film in the dev site's empty database (README "Dev site"). Render runs it on
// every build, so it does nothing once there is a player or a film.
import { connectPostgres, migrate } from "../src/db/connect";
import { createRepo } from "../src/db/repo";
import { prepareRun } from "../src/tracking/import";
import { trackedFilm } from "../e2e/tracked-film";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const handle = connectPostgres(url);
try {
  await migrate(handle);
  const run = await prepareRun(trackedFilm);
  // One transaction, so a build that fails part way leaves the database empty for the next one.
  const seeded = await handle.db.transaction(async (tx) => {
    const repo = createRepo(tx);
    if ((await repo.listPlayers()).length > 0 || (await repo.listFilms()).length > 0) return false;
    const players = [];
    for (const name of ["Test Ash", "Test Birch", "Test Cedar", "Test Elm", "Test Fir", "Test Hazel", "Test Maple", "Test Oak"]) {
      players.push(await repo.createPlayer(name));
    }
    const [ash, birch] = players;
    // Big Buck Bunny, a free film: the tracked boxes do not match its picture.
    const film = await repo.createFilm({ title: "Made-up practice", youtubeId: "aqz-KE-bpKQ", filmedOn: "2026-01-01" });
    const saved = await repo.saveTrackingRun(film.id, run);
    await repo.setTrackLabel(saved.id, 1, { startT: 0, endT: 10 }, ash!.id);
    await repo.createClip(film.id, { startSec: 1, endSec: 6, tag: "positive", note: "Good cut", status: "accepted", playerIds: [ash!.id] });
    await repo.createClip(film.id, { startSec: 30, endSec: 34, tag: "coaching", note: "Face the thrower", status: "accepted", playerIds: [birch!.id] });
    await repo.createClip(film.id, { startSec: 20, endSec: 26, tag: "coaching", note: "Late on the mark", status: "pending", playerIds: [ash!.id] });
    return true;
  });
  console.log(seeded ? "Added the made-up film and players." : "The dev database already has data; nothing added.");
} finally {
  await handle.close();
}
