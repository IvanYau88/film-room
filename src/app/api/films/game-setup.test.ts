import { describe, expect, it, vi } from "vitest";
import { filmId, filmPerTest, params, repo, req } from "@/test/routes";
import type { Mat3 } from "@/tracking/field";
import { shirtGroups } from "@/tracking/game-setup";

/** Game film setup: the other team by shirt colour (opponents) and everyone off the mapped field (hidden). */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const opponentsRoute = await import("./[id]/tracking/opponents/route");
const hiddenRoute = await import("./[id]/tracking/hidden/route");

filmPerTest();

const put = (route: typeof hiddenRoute | typeof opponentsRoute, body: unknown) => route.PUT(req("PUT", body), params());

it("reads the shirt groups and each track's times and shirt from the database as they are in the whole header and tracks", async () => {
  const { id } = (await repo.getTrackingRun(filmId))!;
  const groups = shirtGroups(await repo.getTrackingHeader(id));
  expect(groups).toHaveLength(2);
  expect(await repo.getShirtGroups(id)).toEqual(groups);
  const spans = (await repo.getTrackEnds(id)).map(({ trackId, firstT, lastT, team }) => ({ trackId, firstT, lastT, team }));
  expect(spans.length).toBeGreaterThan(20);
  expect(await repo.getTrackSpans(id)).toEqual(spans);
});

describe("other team by shirt colour", () => {
  it("lists the two shirt groups and marks one group's confident, unnamed tracks", async () => {
    const run = (await repo.getTrackingRun(filmId))!;
    const groups = ((await (await opponentsRoute.GET(req("GET"), params())).json()) as { groups: { label: string; tracks: number; color: number[] }[] }).groups;
    expect(groups.map((g) => g.label)).toEqual(["A", "B"]);
    const b = groups.find((g) => g.label === "B")!;
    // A named B track keeps its name and is not marked.
    const header = await repo.getTrackingHeader(run.id);
    const named = (header.tracks as { track_id: number; team?: { label?: string; confidence?: number } }[]).find(
      (t) => t.team?.label === "B" && (t.team.confidence ?? 0) >= 0.5,
    )!.track_id;
    const ends = (await repo.getTrackEnds(run.id)).find((t) => t.trackId === named)!;
    const [sam] = await repo.listPlayers();
    await repo.setTrackLabel(run.id, named, { startT: ends.firstT, endT: ends.lastT }, sam!.id);
    const res = (await (await put(opponentsRoute, { shirt: "B", opponent: true })).json()) as { opponentTracks: number[]; count: number };
    expect(res.count).toBe(b.tracks - 1);
    expect(res.opponentTracks).not.toContain(named);
    const undo = (await (await put(opponentsRoute, { shirt: "B", opponent: false })).json()) as { opponentTracks: number[] };
    expect(undo.opponentTracks).toEqual([]);
  });
});

describe("hide everyone off the mapped field", () => {
  it("needs the field mapped", async () => {
    expect((await put(hiddenRoute, { offFieldByLines: true })).status).toBe(409);
  });

  it("hides the people whose feet stay outside the field lines, never named ones, and only once", async () => {
    const run = (await repo.getTrackingRun(filmId))!;
    // The picture's left half is the field; its right half lies beyond the far back line.
    const homography: Mat3 = [200, 0, 0, 0, 36, 0, 0, 0, 1];
    await repo.addFieldAnchor(run.id, { t: run.trackedSpan[0], field: "usau", points: [], homography });
    const first = (await (await put(hiddenRoute, { offFieldByLines: true })).json()) as { hiddenTracks: number[]; count: number; judged: number };
    expect(first.judged).toBeGreaterThan(0);
    expect(first.count).toBeGreaterThan(0);
    expect(first.count).toBeLessThan(first.judged);
    const named = new Set((await repo.listTrackLabels(run.id)).map((l) => l.trackId));
    expect(first.hiddenTracks.some((id) => named.has(id))).toBe(false);
    const again = (await (await put(hiddenRoute, { offFieldByLines: true })).json()) as { count: number };
    expect(again.count).toBe(0);
  });
});
