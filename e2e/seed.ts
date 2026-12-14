// Seeds the end-to-end run's own embedded database (PGLITE_DIR, never the developer's .data/pglite) with one
// film that exercises the review screen: the real 45 s tracking fixture, a named player, a player named on two
// boxes at once, a field anchor, disc flights and a clip. Writes the ids the tests need to e2e/.seed.json. Run by playwright.config.ts before `next dev`.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { connectPglite, migrateAndSeed } from "../src/db/connect";
import { createRepo } from "../src/db/repo";
import { prepareRun, type TrackingSource } from "../src/tracking/import";

const dir = process.env.PGLITE_DIR;
if (!dir || dir === ".data/pglite") throw new Error("Set PGLITE_DIR to the end-to-end database, not the dev one");
rmSync(dir, { recursive: true, force: true });

/** An oval person outline: 32 points around the box, clockwise from the top (`src/tracking/outline.ts`). */
const OVAL = Buffer.from(
  Array.from({ length: 32 }, (_, k) => {
    const a = (k / 32) * 2 * Math.PI;
    return [Math.round(127.5 + 127.5 * Math.sin(a)), Math.round(127.5 - 127.5 * Math.cos(a))];
  }).flat(),
).toString("base64");

const FIXTURE = new URL("../tracker/tests/fixtures/schema/real-run/", import.meta.url);
const source: TrackingSource = {
  header: async () => {
    const header = JSON.parse(readFileSync(new URL("header.json", FIXTURE), "utf8"));
    header.chunks.items = header.chunks.items.slice(0, 1); // only the first chunk is in the fixtures
    // Twenty short disc flights in the first chunk, so the Throws panel has a list to scroll.
    header.disc = {
      method: "motion",
      version: 1,
      params: {},
      candidates: 40,
      flights: Array.from({ length: 20 }, (_, i) => ({
        flight_id: i + 1,
        first_t: 0.5 + i * 0.45,
        last_t: 0.8 + i * 0.45,
        points: [
          { t: 0.5 + i * 0.45, xy: [0.3, 0.5] },
          { t: 0.8 + i * 0.45, xy: [0.6, 0.45] },
        ],
        speed: 0.8,
        thrower_track_id: null,
        receiver_track_id: null,
        estimate: true,
      })),
    };
    // A crossing of the named track 1 with another that tracker reid thought swapped, for "Likely swaps in the film".
    header.swap_checks = [{ a: 1, b: 14, start_t: 4, end_t: 5, ratio: 0.3 }];
    return header;
  },
  // The fixture predates person outlines: every detected box gets an oval one, as the tracker would write it.
  chunk: async () => {
    const chunk = JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", FIXTURE))).toString("utf8"));
    for (const f of chunk.frames) for (const d of f.dets) if (!d.interp) d.outline = OVAL;
    return gzipSync(JSON.stringify(chunk));
  },
};

const handle = await connectPglite(dir);
try {
  await migrateAndSeed(handle);
  const repo = createRepo(handle.db);
  const players = await repo.listPlayers();
  const named = players[0]!;
  const film = await repo.createFilm({ title: "11 9 practice", youtubeId: "CfXeNYzfYZM", filmedOn: "2026-11-28" });
  const run = await repo.saveTrackingRun(film.id, await prepareRun(source));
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
