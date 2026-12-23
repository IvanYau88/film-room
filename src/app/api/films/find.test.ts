import { gunzipSync, gzipSync } from "node:zlib";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { filmId, filmPerTest, params, realRun, repo, req, runId } from "@/test/routes";
import type { FindList } from "@/tracking/types";

/** "Find all" and track thumbnails as the coach's browser calls them (access is covered by `src/app/access.test.ts`). */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const find = await import("./[id]/tracking/find/route");
const thumbs = await import("./[id]/tracking/thumbs/[trackId]/route");

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
let joel: string;

/**
 * The real run's first 10 s, with looks and a cut at 5.5 s: track 16 (0 to 5.3 s) is Joel; in the next
 * shot 21 (6.8 to 8.5 s) and 23 (8.7 to 9.7 s) look like him, and so does 22, on screen with 21; everyone
 * else looks nothing like him.
 */
filmPerTest(() => {
  const { header, chunk: data } = realRun();
  header.scene_cuts = [5.5];
  header.pipeline.appearance = { method: "region-lab-lda", version: 1, dims: 2, min_box_h_px: 14, sample_every_sec: 0.5, min_samples: 3 };
  const looks: Record<number, number[]> = { 16: [0, 0], 21: [0.3, 0], 22: [0.2, 0.3], 23: [0, 0.3] };
  for (const t of header.tracks) t.appearance = { vector: looks[t.track_id] ?? [8, 8], samples: 10 };
  const chunk = JSON.parse(gunzipSync(data).toString("utf8"));
  chunk.thumbs = [{ track_id: 21, jpeg: JPEG.toString("base64") }];
  return { header, chunk: gzipSync(JSON.stringify(chunk)) };
});
beforeAll(async () => {
  joel = (await repo.getPlayerBySlug("joel"))!.id;
}, 60_000);
beforeEach(() => repo.setTrackLabel(runId, 16, { startT: 0, endT: 5.272 }, joel));

const get = async () => {
  const res = await find.GET(req("GET", undefined, `?player=${joel}`), params());
  return { status: res.status, body: (await res.json()) as FindList };
};
const answer = (accept: number[], reject: number[]) => find.POST(req("POST", { playerId: joel, accept, reject }), params());
const thumb = (trackId: string, run = runId) =>
  thumbs.GET(req("GET", undefined, `?run=${run}`), { params: Promise.resolve({ id: filmId, trackId }) });

describe("find route", () => {
  it("lists the player's likely tracks, a lookalike on screen with a likelier one marked as such", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ runId, playerId: joel, namedTracks: 1, noLook: false });
    const rows = new Map(body.candidates.map((c) => [c.trackId, c]));
    expect([...rows.keys()].sort()).toEqual([21, 22, 23]);
    const [a, b] = [rows.get(21)!, rows.get(22)!];
    expect(a.conflictsWith === null ? b.conflictsWith : a.conflictsWith).toBe(a.conflictsWith === null ? 21 : 22);
  });

  it("names the accepted tracks, remembers the rejected ones and lists what is left", async () => {
    const res = await answer([21], [23]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as FindList;
    expect(body.namedTracks).toBe(2);
    expect(body.candidates.map((c) => c.trackId)).not.toContain(21);
    expect(body.candidates.map((c) => c.trackId)).not.toContain(23);
    expect((await repo.listTrackLabels(runId)).filter((l) => l.playerId === joel).map((l) => l.trackId)).toEqual([16, 21]);
    expect((await repo.listTrackRejections(runId)).get(joel)).toEqual(new Set([23]));
  });

  it("refuses two tracks on screen together, a track that is not in the run, and a track marked Not a player", async () => {
    expect((await answer([21, 22], [])).status).toBe(409);
    expect((await answer([999], [])).status).toBe(404);
    expect((await answer([21], [21])).status).toBe(400);
    await repo.setTrackHidden(runId, 23, true);
    expect((await answer([23], [])).status).toBe(404);
    expect((await get()).body.candidates.map((c) => c.trackId)).not.toContain(23);
    expect((await repo.listTrackLabels(runId)).filter((l) => l.playerId === joel)).toHaveLength(1);
  });

  it("refuses a track the coach has since named as someone else, and keeps that name", async () => {
    const amir = (await repo.getPlayerBySlug("amir"))!.id;
    await repo.setTrackLabel(runId, 21, { startT: 6.807, endT: 8.475 }, amir);
    expect((await answer([21], [])).status).toBe(409);
    const labels = await repo.listTrackLabels(runId);
    expect(labels.filter((l) => l.trackId === 21).map((l) => l.playerId)).toEqual([amir]);
  });

  it("only clashes with the time the player's other names cover, not their tracks' whole span", async () => {
    // Track 1 runs the whole 21 s, but is Joel only from between the shots until just after 21 starts.
    await repo.setTrackLabel(runId, 1, { startT: 5.6, endT: 7 }, joel);
    expect((await answer([21], [])).status).toBe(409);
    expect((await answer([23], [])).status).toBe(200);
  });

  it("serves a track's thumbnail for the current run only", async () => {
    const res = await thumb("21");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);
    expect((await thumb("16")).status).toBe(404);
    expect((await thumb("21", "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await thumb("abc")).status).toBe(404);
  });
});
