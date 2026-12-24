import { describe, expect, it, vi } from "vitest";
import { filmId, filmPerTest, params, repo, req } from "@/test/routes";

/** "Name everyone here": the busiest unnamed moment, a name proposed for each person, confirmed as a set. */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const momentRoute = await import("./[id]/tracking/moment/route");

filmPerTest();

type Moment = { atSec: number | null; left: number; busy: string[]; tracks: { trackId: number; playerId: string | null; sure: string | null }[] };
const moment = async (query = "") => (await (await momentRoute.GET(req("GET", undefined, query), params())).json()) as Moment;

describe("name everyone here", () => {
  it("pauses where the most people are unnamed and names the confirmed set", async () => {
    const first = await moment();
    expect(first.atSec).not.toBeNull();
    expect(first.tracks.length).toBeGreaterThan(1);
    const [sam, alex] = await repo.listPlayers();
    const [a, b] = first.tracks;
    const res = await momentRoute.POST(
      req("POST", { names: [{ trackId: a!.trackId, playerId: sam!.id }], notThem: [{ trackId: b!.trackId, playerId: alex!.id }] }),
      params(),
    );
    expect(res.status).toBe(200);
    const run = (await repo.getTrackingRun(filmId))!;
    const labels = await repo.listTrackLabels(run.id);
    expect(labels.filter((l) => l.trackId === a!.trackId).map((l) => l.playerId)).toEqual([sam!.id]);
    expect((await repo.listTrackRejections(run.id)).get(alex!.id)?.has(b!.trackId)).toBe(true);
    // The named track is no longer offered, and skipped ones stay out; Sam, named there now, is busy.
    const next = await moment(`?skip=${b!.trackId}`);
    expect(next.busy).toContain(sam!.id);
    expect(next.tracks.map((t) => t.trackId)).not.toContain(a!.trackId);
    expect(next.tracks.map((t) => t.trackId)).not.toContain(b!.trackId);
  });

  it("refuses a player in two places at once, saving nothing", async () => {
    const { tracks } = await moment();
    const [sam] = await repo.listPlayers();
    const [a, b] = tracks;
    const res = await momentRoute.POST(
      req("POST", { names: [{ trackId: a!.trackId, playerId: sam!.id }, { trackId: b!.trackId, playerId: sam!.id }], notThem: [] }),
      params(),
    );
    expect(res.status).toBe(409);
    const run = (await repo.getTrackingRun(filmId))!;
    expect(await repo.listTrackLabels(run.id)).toEqual([]);
  });

  it("refuses a track that is not in the film", async () => {
    const [sam] = await repo.listPlayers();
    const res = await momentRoute.POST(req("POST", { names: [{ trackId: 99999, playerId: sam!.id }], notThem: [] }), params());
    expect(res.status).toBe(404);
  });
});
