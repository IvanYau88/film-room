import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { prepareRun } from "@/tracking/import";
import { trackTeams } from "@/tracking/teams";
import { syntheticRun, type Box } from "@/test/tracking-run";

// Invariants of moving the coach's work to another tracking of the same film (`moveCoachWork`, docs/invariants.md),
// through the real import: "names, 'Not them' answers, 'Not a player' and opponent marks follow the boxes".
// A name the coach gave a box must still count after the move: never on a track the move hides or marks as the
// other team, unless the coach had the same box's track in that state.

/** Three people standing apart. */
const AT: Record<"a" | "b" | "c", Box> = { a: [0.1, 0.4, 0.05, 0.12], b: [0.6, 0.4, 0.05, 0.12], c: [0.35, 0.7, 0.05, 0.12] };

describe("moving the coach's work to another tracking (saveTrackingRun)", () => {
  let handle: DbHandle;
  let repo: Repo;
  let ours: { id: string };

  beforeAll(async () => {
    handle = await connectPglite();
    await migrateAndSeed(handle);
    repo = createRepo(handle.db);
    ours = await repo.createPlayer("Zed");
  }, 60_000);

  afterAll(async () => {
    await handle.close();
  });

  /** The tracks the move left both named and hidden or marked as the other team. */
  async function namedButGone(filmId: string): Promise<{ trackId: number; hidden: boolean; opponent: boolean }[]> {
    const run = (await repo.getTrackingRun(filmId))!;
    const labels = await repo.listTrackLabels(run.id);
    return [...new Set(labels.map((l) => l.trackId))]
      .map((trackId) => ({ trackId, hidden: run.hiddenTracks.includes(trackId), opponent: run.opponentTracks.includes(trackId) }))
      .filter((t) => t.hidden || t.opponent);
  }

  // Each old track's marks go to the new track that holds most of its boxes (`trackMap`), and two old tracks can
  // both have most of their boxes on one new track when the new tracking swaps them at a crossing, the commonest
  // tracker error. The example: person A (old track 1, 0 to 10 s) marked as the other team,
  // person B (old track 2, 5 to 15 s) named; the new tracking swaps them at 8 s (track 11 is A to 8 s, then B).
  // Track 11 holds 80% of A and 70% of B, so it once took A's opponent mark and B's name from 8 to 15 s: our
  // player's 7 s were left out of their names (`notToName`) and counted for the other team in the field numbers
  // (`trackTeams`: the mark wins over the name).
  it("never leaves a name on a track the move marks as the other team", async () => {
    const film = await repo.createFilm({ title: "Swap at a crossing", youtubeId: "swapcross01", filmedOn: "2026-10-26" });
    const old = await repo.saveTrackingRun(
      film.id,
      await prepareRun(
        syntheticRun("trk_before", (t) => [
          ...(t <= 10 ? [{ track_id: 1, box: AT.a }] : []),
          ...(t >= 5 ? [{ track_id: 2, box: AT.b }] : []),
        ], { theirShirt: [1] }),
      ),
    );
    await repo.setTracksOpponent(old.id, [1], true);
    await repo.setTrackLabel(old.id, 2, { startT: 5, endT: 15 }, ours.id);
    expect(await namedButGone(film.id)).toEqual([]);

    const swapped = (t: number) => (t < 8 ? { a: 11, b: 12 } : { a: 12, b: 11 });
    await repo.saveTrackingRun(
      film.id,
      await prepareRun(
        syntheticRun("trk_after", (t) => [
          ...(t <= 10 ? [{ track_id: swapped(t).a, box: AT.a }] : []),
          ...(t >= 5 ? [{ track_id: swapped(t).b, box: AT.b }] : []),
        ]),
      ),
    );
    const run = (await repo.getTrackingRun(film.id))!;
    const labels = await repo.listTrackLabels(run.id);
    const tracks = await repo.getTrackEnds(run.id);
    // Where the coach's name is, the box is ours.
    const teams = trackTeams(tracks, labels, run.opponentTracks);
    const ourTeam = teams.get(labels.find((l) => l.startT < 8)?.trackId ?? -1);
    for (const l of labels) expect({ track: l.trackId, team: teams.get(l.trackId) }).toEqual({ track: l.trackId, team: ourTeam });
    expect(await namedButGone(film.id)).toEqual([]);
  });

  // A track the tracker tagged as off the field and the coach restored stays visible when the new tracking tags the
  // same box again, or the name on it is hidden with it. The example: person C tagged off the field by both trackings (old track 3, new 13),
  // restored and named by the coach in between.
  it("never hides a name the coach gave on a track they restored", async () => {
    const film = await repo.createFilm({ title: "Restored and named", youtubeId: "restored001", filmedOn: "2026-10-26" });
    const old = await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_tagged", () => [{ track_id: 3, box: AT.c }], { offField: [3] })));
    expect(old.hiddenTracks).toEqual([3]);
    await repo.setTrackHidden(old.id, 3, false);
    await repo.setTrackLabel(old.id, 3, { startT: 0, endT: 15 }, ours.id);
    expect(await namedButGone(film.id)).toEqual([]);

    await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_tagged_again", () => [{ track_id: 13, box: AT.c }], { offField: [13] })));
    const run = (await repo.getTrackingRun(film.id))!;
    expect((await repo.listTrackLabels(run.id)).map((l) => l.trackId)).toEqual([13]);
    expect(await namedButGone(film.id)).toEqual([]);
  });

  // The tracker's new tag is no coach mark: a name it met for the first time on 2 s of a 15 s track was once dropped
  // and reported as having no matching box, though every box matched.
  it("never drops a short name for the new tracking's own off-field tag", async () => {
    const film = await repo.createFilm({ title: "Short name, newly tagged", youtubeId: "newlytag001", filmedOn: "2026-10-26" });
    const both = (c: number, a: number) => () => [{ track_id: c, box: AT.c }, { track_id: a, box: AT.a }];
    const old = await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_untagged", both(3, 4))));
    await repo.setTrackLabel(old.id, 3, { startT: 0, endT: 2 }, ours.id);

    const run = await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_newly_tagged", both(13, 14), { offField: [13, 14] })));
    expect((await repo.listTrackLabels(run.id)).map((l) => [l.trackId, l.playerId, l.startT, l.endT])).toEqual([[13, ours.id, 0, 2]]);
    expect(run.carriedNames).toEqual({ carried: 1, unmatched: 0 });
    // Named, so shown; the unnamed one follows the tag.
    expect(run.hiddenTracks).toEqual([14]);
  });

  it("keeps a restore the coach made without naming anyone, and hides what they left hidden", async () => {
    const film = await repo.createFilm({ title: "Restored only", youtubeId: "restored002", filmedOn: "2026-10-26" });
    const both = (c: number, a: number) => () => [{ track_id: c, box: AT.c }, { track_id: a, box: AT.a }];
    const old = await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_two", both(3, 4), { offField: [3, 4] })));
    expect(old.hiddenTracks).toEqual([3, 4]);
    await repo.setTrackHidden(old.id, 3, false);
    const run = await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_two_again", both(13, 14), { offField: [13, 14] })));
    expect(run.hiddenTracks).toEqual([14]);
  });
});
