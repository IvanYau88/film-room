import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type NewClip, type Repo } from "@/db/repo";
import type { Player } from "@/lib/types";
import { syntheticRun, type RunDet } from "@/test/tracking-run";
import { prepareRun } from "@/tracking/import";

// Rules past fixes set in database code, each checked on generated inputs. Commits named in a test are the
// fixes it guards.

let handle: DbHandle;
let repo: Repo;
let roster: Player[];

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  roster = (await repo.listPlayers()).slice(0, 6);
}, 60_000);

afterAll(async () => {
  await handle.close();
});

let films = 0;
async function withFilm<T>(check: (filmId: string) => Promise<T>): Promise<T> {
  const film = await repo.createFilm({ title: "Property", youtubeId: `prop${String(films++).padStart(7, "0")}`, filmedOn: "2026-10-26" });
  try {
    return await check(film.id);
  } finally {
    await repo.deleteFilm(film.id);
  }
}

/** Six people standing apart, each on their own track, by index. */
const PEOPLE = [0, 1, 2, 3, 4, 5];
const spot = (person: number): RunDet["box"] => [0.05 + 0.15 * person, 0.4, 0.05, 0.12];
const run = (jobId: string, idOf: (person: number) => number, opts?: Parameters<typeof syntheticRun>[2], sha?: string) => {
  const source = syntheticRun(jobId, () => PEOPLE.map((p) => ({ track_id: idOf(p), box: spot(p) })), { seconds: 2, fps: 5, ...opts });
  return prepareRun({
    ...source,
    header: async () => {
      const header = (await source.header()) as { video: { sha256?: string } };
      if (sha) header.video.sha256 = sha;
      return header;
    },
  });
};
const people = fc.uniqueArray(fc.constantFrom(...PEOPLE), { maxLength: 6 });
const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);

describe("saving a clip", () => {
  it("keeps exactly its players still on the roster, or changes nothing (18c950a)", async () => {
    // A stale screen may send a player taken off the roster, or one twice; "bad" makes the save itself fail.
    const pick = fc.oneof({ weight: 6, arbitrary: fc.nat(5) }, { weight: 2, arbitrary: fc.constant("gone" as const) }, { weight: 1, arbitrary: fc.constant("bad" as const) });
    const save = fc.record({ create: fc.boolean(), note: fc.string({ maxLength: 8 }).filter((s) => !s.includes("\0")), picks: fc.option(fc.array(pick, { maxLength: 6 }), { nil: undefined }) });
    const gone = await repo.createPlayer("Gone Soon");
    await repo.deletePlayer(gone.id);
    await fc.assert(
      fc.asyncProperty(fc.array(save, { minLength: 1, maxLength: 6 }), (saves) =>
        withFilm(async (filmId) => {
          const want = new Map<string, { note: string; players: string[] }>();
          let last: string | undefined;
          for (const { create, note, picks } of saves) {
            const ids = picks?.map((p) => (p === "gone" ? gone.id : p === "bad" ? "not-a-player-id" : roster[p]!.id));
            const players = [...new Set(ids?.filter((id) => id !== gone.id))].sort();
            const fresh: NewClip = { startSec: 1, endSec: 5, tag: "coaching", note, playerIds: ids };
            const done = create || !last ? repo.createClip(filmId, fresh) : repo.updateClip(last, { note, playerIds: ids });
            if (picks?.includes("bad")) {
              await expect(done).rejects.toThrow();
            } else {
              const clip = (await done)!;
              want.set(clip.id, { note, players: ids ? players : (want.get(clip.id)?.players ?? []) });
              last = clip.id;
            }
            const now = await repo.listFilmClips(filmId);
            expect(new Map(now.map((c) => [c.id, { note: c.note, players: [...c.playerIds].sort() }]))).toEqual(want);
          }
        }),
      ),
      { numRuns: 25 },
    );
  });
});

describe("uploading a film's tracking again", () => {
  it("keeps the field anchors and proposals for the same video only (c0a238b)", async () => {
    const sha = fc.constantFrom("a".repeat(64), "b".repeat(64));
    const anchor = fc.record({ t: fc.integer({ min: 0, max: 20 }).map((n) => n / 10), proposed: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(sha, sha, fc.array(anchor, { maxLength: 4 }), fc.boolean(), (before, after, anchors, sameJob) =>
        withFilm(async (filmId) => {
          const old = await repo.saveTrackingRun(filmId, await run("trk_a", (p) => p + 1, {}, before));
          for (const a of anchors) await repo.addFieldAnchor(old.id, { ...a, field: "usau", points: [], homography: [1, 0, 0, 0, 1, 0, 0, 0, 1], match: null });
          const next = await repo.saveTrackingRun(filmId, await run(sameJob ? "trk_a" : "trk_b", (p) => p + 1, {}, after));
          const kept = (await repo.listFieldAnchors(next.id)).map((a) => `${a.t} ${a.proposed ?? false}`).sort();
          expect(kept).toEqual(before === after ? anchors.map((a) => `${a.t} ${a.proposed}`).sort() : []);
        }),
      ),
      { numRuns: 20 },
    );
  });

  it("moves names, answers, marks and number reads with the boxes (b18e944, b43bb94)", async () => {
    const reads = fc.dictionary(fc.constantFrom("7", "12", "23"), fc.integer({ min: 1, max: 9 }), { minKeys: 1 });
    await fc.assert(
      fc.asyncProperty(
        fc.shuffledSubarray([21, 22, 23, 24, 25, 26], { minLength: 6 }),
        fc.boolean(),
        fc.record({ named: people, notThem: people, hidden: people, theirs: people, checked: people, reads: fc.array(fc.option(reads), { minLength: 6, maxLength: 6 }) }),
        (newIds, sameTracking, work) =>
          withFilm(async (filmId) => {
            const oldId = (p: number) => p + 1;
            const newId = sameTracking ? oldId : (p: number) => newIds[p]!;
            const old = await repo.saveTrackingRun(filmId, await run("trk_a", oldId));
            for (const p of work.named) await repo.setTrackLabel(old.id, oldId(p), { startT: 0, endT: 2 }, roster[p]!.id);
            await repo.applyFindAll(old.id, roster[0]!.id, [], work.notThem.map(oldId));
            await repo.setTracksHidden(old.id, work.hidden.map(oldId), true);
            await repo.setTracksOpponent(old.id, work.theirs.map(oldId), true);
            for (const p of work.checked) await repo.addNameCheck(old.id, { trackId: oldId(p), playerId: roster[p]!.id });
            const votes = (id: (p: number) => number) => Object.fromEntries(work.reads.flatMap((r, p) => (r ? [[String(id(p)), r]] : [])));
            await repo.setJerseyVotes(old.id, votes(oldId), true);

            const next = await repo.saveTrackingRun(filmId, await run(sameTracking ? "trk_a" : "trk_b", newId));
            const labels = await repo.listTrackLabels(next.id);
            expect(new Map(labels.map((l) => [l.trackId, l.playerId]))).toEqual(new Map(work.named.map((p) => [newId(p), roster[p]!.id])));
            expect(sorted((await repo.listTrackRejections(next.id)).get(roster[0]!.id) ?? [])).toEqual(sorted(work.notThem.map(newId)));
            expect(next.hiddenTracks).toEqual(sorted(work.hidden.map(newId)));
            expect(next.opponentTracks).toEqual(sorted(work.theirs.map(newId)));
            expect(new Map((await repo.getNameChecks(next.id)).map((c) => [c.trackId, c.playerId]))).toEqual(new Map(work.checked.map((p) => [newId(p), roster[p]!.id])));
            expect(await repo.getJerseyVotes(next.id)).toEqual(votes(newId));
          }),
      ),
      { numRuns: 25 },
    );
  });

  it("keeps the coach's say over which tagged tracks are hidden (83fefe8)", async () => {
    await fc.assert(
      fc.asyncProperty(people, people, people, people, fc.integer({ min: 0, max: 50 }), (tagged, nowTagged, hide, restore, offset) =>
        withFilm(async (filmId) => {
          const id = (p: number) => p + 1;
          const old = await repo.saveTrackingRun(filmId, await run("trk_a", id, { offField: tagged.map(id) }));
          expect(old.hiddenTracks).toEqual(sorted(tagged.map(id)));
          await repo.setTracksHidden(old.id, hide.map(id), true);
          await repo.setTracksHidden(old.id, restore.map(id), false);
          await repo.setTrackingOffset(filmId, offset);

          const next = await repo.saveTrackingRun(filmId, await run("trk_a", id, { offField: nowTagged.map(id) }));
          const hidden = PEOPLE.filter((p) => {
            const was = (tagged.includes(p) || hide.includes(p)) && !restore.includes(p);
            // The tracker's own suggestion goes when it no longer tags the track; one it adds is new to the coach.
            return tagged.includes(p) ? was && nowTagged.includes(p) : was || nowTagged.includes(p);
          });
          expect(next.hiddenTracks).toEqual(hidden.map(id));
          expect(next.youtubeOffsetSec).toBe(offset);
        }),
      ),
      { numRuns: 25 },
    );
  });
});
