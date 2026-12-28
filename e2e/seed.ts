// Seeds the end-to-end run's own embedded database (PGLITE_DIR, never the developer's .data/pglite) with one
// film that exercises the review screen: the real 45 s tracking fixture, a named player, a player named on two
// boxes at once, a field anchor, disc flights and a clip. Writes the ids the tests need to e2e/.seed.json. Run by playwright.config.ts before `next dev`.
import { rmSync, writeFileSync } from "node:fs";
import { connectPglite, migrateAndSeed } from "../src/db/connect";
import { createRepo } from "../src/db/repo";
import { prepareRun } from "../src/tracking/import";
import { trackedFilm } from "./tracked-film";

const dir = process.env.PGLITE_DIR;
if (!dir || dir === ".data/pglite") throw new Error("Set PGLITE_DIR to the end-to-end database, not the dev one");
rmSync(dir, { recursive: true, force: true });

const handle = await connectPglite(dir);
try {
  await migrateAndSeed(handle);
  const repo = createRepo(handle.db);
  const players = await repo.listPlayers();
  const named = players[0]!;
  const film = await repo.createFilm({ title: "11 9 practice", youtubeId: "CfXeNYzfYZM", filmedOn: "2026-11-28" });
  const run = await repo.saveTrackingRun(film.id, await prepareRun(trackedFilm));
  await repo.setTrackLabel(run.id, 1, { startT: 0, endT: 10 }, named.id);
  // A second player named on two boxes at once, as a track jumping at a crossing leaves it.
  const ends = (await repo.getTrackEnds(run.id)).filter((t) => t.trackId !== 1).sort((a, b) => a.firstT - b.firstT);
  const [a, b] = ends.flatMap((a) => ends.filter((b) => b.firstT > a.firstT && Math.min(a.lastT, b.lastT) - b.firstT >= 2).map((b) => [a, b]))[0]!;
  const twice = players[1]!;
  await repo.setTrackLabel(run.id, a!.trackId, { startT: a!.firstT, endT: a!.lastT }, twice.id);
  await repo.setTrackLabel(run.id, b!.trackId, { startT: b!.firstT, endT: b!.lastT }, twice.id);
  // A player whose track ends part way through, so the tracks starting just after are offered as them ("Name
  // players" has a name to propose, which the keyboard test accepts with Enter).
  const early = ends.filter((t) => t.lastT < 6).sort((x, y) => x.lastT - y.lastT)[0]!;
  await repo.setTrackLabel(run.id, early.trackId, { startT: early.firstT, endT: early.lastT }, players[3]!.id);
  // A top-down mapping: the frame (0..1) onto the 100 x 37 m field.
  await repo.addFieldAnchor(run.id, { t: 2, field: "usau", points: [], homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] });
  // A jersey number read on an unnamed track, for "Name by number".
  const numbered = players[2] ?? players[0]!;
  await repo.setPlayerNumber(numbered.id, "7");
  await repo.setJerseyVotes(run.id, { "21": { "7": 4, "1": 1 } }, false);
  await repo.createClip(film.id, { startSec: 1, endSec: 6, tag: "positive", note: "Good cut", status: "accepted", playerIds: [named.id] });
  // A second accepted clip, so the player page has something to "Play all" through.
  await repo.createClip(film.id, { startSec: 30, endSec: 34, tag: "coaching", note: "Face the thrower", status: "accepted", playerIds: [named.id] });
  // A voice draft with a name heard close to a roster name: offered, never applied ("near").
  await repo.createClip(film.id, {
    startSec: 20,
    endSec: 26,
    tag: "coaching",
    note: "Late on the mark",
    status: "pending",
    source: "voice",
    playerIds: [],
    unresolved: [{ mention: `${named.name}y`, reason: "near", candidateIds: [named.id] }],
  });
  await repo.addHelperKey("Laptop", "0".repeat(64));
  await repo.useHelperKey("0".repeat(64));
  writeFileSync(new URL(".seed.json", import.meta.url), JSON.stringify({ filmId: film.id, playerId: named.id, playerSlug: named.slug, twiceName: twice.name, numberedName: numbered.name, numberedId: numbered.id }));
  console.log(`e2e seed: film ${film.id}, ${run.trackCount} tracks`);
} finally {
  await handle.close();
}
