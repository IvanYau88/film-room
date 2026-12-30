import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { filmId, filmPerTest, params, realRun, repo, req, runId, saveRun } from "@/test/routes";
import type { HiddenTrack } from "@/tracking/types";
import { unpackOverlayFrames, type PackedOverlay } from "@/tracking/overlay";

/** Tracks the tracker tagged as off the field, as the coach's browser meets them (access: `src/app/access.test.ts`). */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const hiddenRoute = await import("./[id]/tracking/hidden/route");
const framesRoute = await import("./[id]/tracking/frames/route");
const opponentsRoute = await import("./[id]/tracking/opponents/route");
const progressRoute = await import("./[id]/tracking/progress/route");
const listProgressRoute = await import("./tracking/progress/route");
const conflictsRoute = await import("./[id]/tracking/conflicts/route");

/** The real run with these tracks tagged by the tracker as off the field. */
function tagged(tags: Record<number, object>) {
  const run = realRun();
  for (const t of run.header.tracks) if (tags[t.track_id]) t.off_field = tags[t.track_id];
  return run;
}

// The bench (15) tagged by the ground rule and two strays (21, 22).
filmPerTest(() => tagged({ 15: { reason: "ground", outside_share: 1 }, 21: { reason: "stray" }, 22: { reason: "crowd" } }));

const hidden = async () => ((await (await hiddenRoute.GET(req("GET"), params())).json()) as { hidden: HiddenTrack[] }).hidden;
const put = (body: unknown) => hiddenRoute.PUT(req("PUT", body), params());
const putOpponents = (body: unknown) => opponentsRoute.PUT(req("PUT", body), params());
const overlayBoxes = async () => {
  const res = await framesRoute.GET(req("GET", undefined, "?from=1&to=3"), params());
  return unpackOverlayFrames((await res.json()) as PackedOverlay).flatMap((f) => f.boxes);
};
const overlayTracks = async () => new Set((await overlayBoxes()).map((b) => b.trackId));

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
      const res = await progressRoute.GET(req("GET"), params());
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
      ((await (await conflictsRoute.GET(req("GET"), params())).json()) as {
        conflicts: { playerId: string; older: number; newer: number; startT: number; endT: number }[];
      }).conflicts;
    expect(await list()).toEqual([{ playerId: joel, older: 1, newer: 2, startT: 103, endT: 108, keeper: 2, sure: false, olderFrom: expect.any(Number), newerFrom: expect.any(Number) }]);
    await put({ trackId: 2, hidden: true });
    expect(await list()).toEqual([]);
  });
});

describe("the same tracking delivered again", () => {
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

    const run = await saveRun(
      filmId,
      tagged({ 15: { reason: "ground" }, 21: { reason: "stray" }, 22: { reason: "crowd" }, 7: { reason: "crowd" } }),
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
  });

  it("moves names, answers and the coach's hidden marks to another tracking of the film by where the boxes are", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!.id;
    await repo.setTrackLabel(runId, 1, { startT: 0, endT: 5 }, joel);
    await repo.applyFindAll(runId, joel, [], [4]);
    await repo.setTrackHidden(runId, 3, true);
    await repo.setTracksOpponent(runId, [2], true);
    await repo.setJerseyVotes(runId, { "1": { "7": 3 } }, true);
    // A new job of the same film: every track numbered differently, the boxes where they were.
    const { header, chunk: data } = realRun();
    const chunk = JSON.parse(gunzipSync(data).toString("utf8"));
    for (const f of chunk.frames) for (const d of f.dets) d.track_id += 100;
    chunk.job_id = `${chunk.job_id}x`;
    header.job.id = `${header.job.id}x`;
    for (const t of header.tracks) t.track_id += 100;
    const run = await saveRun(filmId, { header, chunk: gzipSync(JSON.stringify(chunk)) });
    expect(run.carriedNames).toEqual({ carried: 1, unmatched: 0 });
    const labels = await repo.listTrackLabels(run.id);
    expect(labels.map((l) => [l.trackId, l.playerId])).toEqual([[101, joel]]);
    expect((await repo.listTrackRejections(run.id)).get(joel)).toEqual(new Set([104]));
    expect(run.hiddenTracks).toContain(103);
    expect(run.opponentTracks).toEqual([102]);
    expect(await repo.getJerseyVotes(run.id)).toEqual({ "101": { "7": 3 } });
  });
});
