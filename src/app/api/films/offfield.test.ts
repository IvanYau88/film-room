import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";
import type { HiddenTrack } from "@/tracking/types";
import { unpackOverlayFrames, type PackedOverlay } from "@/tracking/overlay";

/** Tracks the tracker tagged as off the field, as the coach's browser meets them (access: `src/app/access.test.ts`). */

const state = vi.hoisted(() => ({ jar: new Map<string, string>(), repo: null as Promise<unknown> | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void state.jar.set(name, value),
    delete: (name: string) => void state.jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/db", () => ({ getRepo: () => state.repo }));

const hiddenRoute = await import("./[id]/tracking/hidden/route");
const framesRoute = await import("./[id]/tracking/frames/route");
const opponentsRoute = await import("./[id]/tracking/opponents/route");
const progressRoute = await import("./[id]/tracking/progress/route");
const listProgressRoute = await import("./tracking/progress/route");
const conflictsRoute = await import("./[id]/tracking/conflicts/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const DIR = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
let handle: DbHandle;
let repo: Repo;
let coach: Account;
let filmId: string;
let runId: string;

/** The real run's first 10 s, with the bench (15) tagged by the ground rule and two strays (21, 22). */
async function newRun() {
  const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  const tags: Record<number, object> = {
    15: { reason: "ground", outside_share: 1 },
    21: { reason: "stray" },
    22: { reason: "crowd" },
  };
  for (const t of header.tracks) if (tags[t.track_id]) t.off_field = tags[t.track_id];
  const data = readFileSync(new URL("0000.json.gz", DIR));
  const film = await repo.createFilm({ title: "off the field", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  const run = await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  return { filmId: film.id, runId: run.id };
}

const params = () => ({ params: Promise.resolve({ id: filmId }) });
const hidden = async () => ((await (await hiddenRoute.GET(new Request("http://localhost/api/x"), params())).json()) as { hidden: HiddenTrack[] }).hidden;
const put = (body: unknown) =>
  hiddenRoute.PUT(new Request("http://localhost/api/x", { method: "PUT", body: JSON.stringify(body) }), params());
const putOpponents = (body: unknown) =>
  opponentsRoute.PUT(new Request("http://localhost/api/x", { method: "PUT", body: JSON.stringify(body) }), params());
const overlayBoxes = async () => {
  const res = await framesRoute.GET(new Request("http://localhost/api/x?from=1&to=3"), params());
  return unpackOverlayFrames((await res.json()) as PackedOverlay).flatMap((f) => f.boxes);
};
const overlayTracks = async () => {
  const res = await framesRoute.GET(new Request("http://localhost/api/x?from=1&to=3"), params());
  const frames = unpackOverlayFrames((await res.json()) as PackedOverlay);
  return new Set(frames.flatMap((f) => f.boxes.map((b) => b.trackId)));
};

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  coach = await makeAccount(repo, "coach", "admin");
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  state.jar.set(SESSION_COOKIE, sessionToken(coach, SECRET));
  ({ filmId, runId } = await newRun());
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
  };
});

describe("tracks the tracker tagged as off the field", () => {
  it("start hidden, are left off the overlay and are listed with why", async () => {
    expect((await repo.getTrackingRun(filmId))).toMatchObject({ hiddenTracks: [15, 21, 22], offFieldTracks: 3 });
    const shown = await overlayTracks();
    expect(shown.size).toBeGreaterThan(5);
    for (const id of [15, 21, 22]) expect(shown.has(id)).toBe(false);
    expect(shown.has(1)).toBe(true);

    const list = await hidden();
    expect(list.map((h) => [h.trackId, h.reason])).toEqual([
      [15, "ground"],
      [21, "stray"],
      [22, "crowd"],
    ]);
  });

  it("are restored one at a time, and a restored track appears on the overlay", async () => {
    const res = await put({ trackId: 15, hidden: false });
    expect(((await res.json()) as { hiddenTracks: number[] }).hiddenTracks).toEqual([21, 22]);
    expect((await overlayTracks()).has(15)).toBe(true);
    expect((await hidden()).map((h) => h.trackId)).toEqual([21, 22]);
  });

  it("are restored all at once, keeping the coach's own marks", async () => {
    await put({ trackId: 3, hidden: true });
    const res = await put({ restoreOffField: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { hiddenTracks: number[] }).hiddenTracks).toEqual([3]);
    expect((await hidden()).map((h) => [h.trackId, h.reason])).toEqual([[3, "coach"]]);
    expect((await repo.getTrackingRun(filmId))!.offFieldTracks).toBe(3);
  });

  it("refuse a body that is neither one track nor restore all", async () => {
    expect((await put({ restoreOffField: false })).status).toBe(400);
    expect((await put({})).status).toBe(400);
  });
});

describe("tracks marked as the other team", () => {
  it("stay on the overlay, marked, and are never offered a name", async () => {
    const res = await putOpponents({ trackIds: [2, 5], opponent: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { opponentTracks: number[] }).opponentTracks).toEqual([2, 5]);
    const boxes = await overlayBoxes();
    const two = boxes.filter((b) => b.trackId === 2);
    expect(two.length).toBeGreaterThan(0);
    for (const b of two) expect(b).toMatchObject({ opponent: true, suggestion: null });
    expect(boxes.find((b) => b.trackId === 1)?.opponent).toBe(false);
  });

  it("do not count as film to name in the naming progress", async () => {
    const tracked = async () => {
      const res = await progressRoute.GET(new Request("http://localhost/api/x"), params());
      return ((await res.json()) as { trackedSec: number }).trackedSec;
    };
    const before = await tracked();
    await putOpponents({ trackIds: [2, 5], opponent: true });
    expect(await tracked()).toBeLessThan(before);
  });

  it("give the film list the same share named as the film's own naming progress, for tracked films only", async () => {
    const untracked = await repo.createFilm({ title: "not tracked", youtubeId: "CfXeNYzfYZM", filmedOn: "2026-10-27" });
    const player = (await repo.listPlayers())[0]!;
    await repo.setTrackLabel(runId, 1, { startT: 0, endT: 5 }, player.id);
    const share = async () => {
      const p = (await (await progressRoute.GET(new Request("http://localhost/api/x"), params())).json()) as { namedSec: number; trackedSec: number };
      return p.namedSec / p.trackedSec;
    };
    const list = async () => (await (await listProgressRoute.GET()).json()) as Record<string, number>;
    const before = await share();
    expect(before).toBeGreaterThan(0);
    expect(await list()).toEqual({ [filmId]: before });
    // A name added and an opponent marked show on the next load.
    await repo.setTrackLabel(runId, 3, { startT: 0, endT: 5 }, player.id);
    await putOpponents({ trackIds: [2, 5], opponent: true });
    expect(await share()).toBeGreaterThan(before);
    expect(await list()).toEqual({ [filmId]: await share() });
    await repo.deleteFilm(untracked.id);
  });

  it("lose the mark when the coach takes it off, and refuse unknown tracks", async () => {
    await putOpponents({ trackIds: [2, 5], opponent: true });
    const res = await putOpponents({ trackIds: [5], opponent: false });
    expect(((await res.json()) as { opponentTracks: number[] }).opponentTracks).toEqual([2]);
    expect((await putOpponents({ trackIds: [99999], opponent: true })).status).toBe(404);
    expect((await putOpponents({ trackIds: [], opponent: true })).status).toBe(400);
  });
});

describe("one player named on two boxes at once", () => {
  it("is listed in YouTube time, unless one of the tracks is hidden", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!.id;
    await repo.setTrackingOffset(filmId, 100);
    await repo.setTrackLabel(runId, 1, { startT: 0, endT: 8 }, joel);
    await repo.setTrackLabel(runId, 2, { startT: 3, endT: 8 }, joel);
    const list = async () =>
      ((await (await conflictsRoute.GET(new Request("http://localhost/api/x"), params())).json()) as {
        conflicts: { playerId: string; older: number; newer: number; startT: number; endT: number }[];
      }).conflicts;
    expect(await list()).toEqual([{ playerId: joel, older: 1, newer: 2, startT: 103, endT: 108, keeper: 2, sure: false, olderFrom: expect.any(Number), newerFrom: expect.any(Number) }]);
    await put({ trackId: 2, hidden: true });
    expect(await list()).toEqual([]);
  });
});

describe("the same tracking delivered again", () => {
  /** The header of the run with the tags the tracker would now give (a re-tagged copy of the result). */
  const retagged = (tags: Record<number, object>) => {
    const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
    header.chunks.items = header.chunks.items.slice(0, 1);
    for (const t of header.tracks) if (tags[t.track_id]) t.off_field = tags[t.track_id];
    return header;
  };
  const deliver = async (header: unknown, chunk: Buffer = readFileSync(new URL("0000.json.gz", DIR))) =>
    repo.saveTrackingRun(filmId, await prepareRun({ header: async () => header, chunk: async () => chunk }));

  it("keeps names, the offset and what the coach restored, and hides what is newly tagged", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!.id;
    await repo.setTrackLabel(runId, 1, { startT: 0, endT: 5 }, joel);
    await repo.applyFindAll(runId, joel, [], [4]);
    await repo.setTrackingOffset(filmId, 899.5);
    await repo.setTrackHidden(runId, 3, true); // by the coach
    await repo.setTrackHidden(runId, 21, false); // restored a suggestion
    await repo.setReceiverPick(runId, 1, joel);
    await repo.setTracksOpponent(runId, [5], true);
    await repo.setJerseyVotes(runId, { "1": { "12": 4 } }, true);

    const run = await deliver(
      retagged({ 15: { reason: "ground" }, 21: { reason: "stray" }, 22: { reason: "crowd" }, 7: { reason: "crowd" } }),
    );
    expect(run.id).not.toBe(runId);
    expect(run.youtubeOffsetSec).toBe(899.5);
    // 3 (the coach's), 15 and 22 (still hidden), and 7 (a new suggestion); 21 stays restored.
    expect(run.hiddenTracks).toEqual([3, 7, 15, 22]);
    expect(run.opponentTracks).toEqual([5]);
    expect((await repo.listTrackLabels(run.id)).map((l) => [l.trackId, l.playerId, l.startT, l.endT])).toEqual([[1, joel, 0, 5]]);
    expect((await repo.listTrackRejections(run.id)).get(joel)).toEqual(new Set([4]));
    expect(await repo.listTrackLabels(runId)).toEqual([]);
    expect((await repo.getDiscFlights(run.id)).receiverPicks).toEqual({ "1": joel });
    expect(await repo.getJerseyVotes(run.id)).toEqual({ "1": { "12": 4 } });
    runId = run.id;
  });

  it("moves names, answers and the coach's hidden marks to another tracking of the film by where the boxes are", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!.id;
    await repo.setTrackLabel(runId, 1, { startT: 0, endT: 5 }, joel);
    await repo.applyFindAll(runId, joel, [], [4]);
    await repo.setTrackHidden(runId, 3, true);
    await repo.setTracksOpponent(runId, [2], true);
    await repo.setJerseyVotes(runId, { "1": { "7": 3 } }, true);
    // A new job of the same film: every track numbered differently, the boxes where they were.
    const chunk = JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", DIR))).toString("utf8"));
    for (const f of chunk.frames) for (const d of f.dets) d.track_id += 100;
    chunk.job_id = `${chunk.job_id}x`;
    const header = retagged({});
    header.job.id = `${header.job.id}x`;
    for (const t of header.tracks) t.track_id += 100;
    const run = await deliver(header, gzipSync(JSON.stringify(chunk)));
    expect(run.carriedNames).toEqual({ carried: 1, unmatched: 0 });
    const labels = await repo.listTrackLabels(run.id);
    expect(labels.map((l) => [l.trackId, l.playerId])).toEqual([[101, joel]]);
    expect((await repo.listTrackRejections(run.id)).get(joel)).toEqual(new Set([104]));
    expect(run.hiddenTracks).toContain(103);
    expect(run.opponentTracks).toEqual([102]);
    expect(await repo.getJerseyVotes(run.id)).toEqual({ "101": { "7": 3 } });
    runId = run.id;
  });
});
