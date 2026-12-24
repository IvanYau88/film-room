import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { syntheticRun, type Box } from "@/test/tracking-run";
import { goalWindows } from "@/tracking/goals";
import { prepareRun } from "@/tracking/import";
import { partsOf } from "@/tracking/workload";
import { secondsWindow } from "../_lib";
import { unpackOverlayFrames, type PackedOverlay } from "@/tracking/overlay";

// Invariants that only show through the routes, driven as the page drives them (docs/invariants.md): "Hide area"
// on the first frame of a drone flight, and the Goals panel reading the film's throws window by window.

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
const fieldThrowsRoute = await import("./[id]/tracking/field/throws/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
let handle: DbHandle;
let repo: Repo;

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  const coach = await makeAccount(repo, "coach", "admin");
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  state.jar.set(SESSION_COOKIE, sessionToken(coach, SECRET));
}, 60_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await handle.close();
});

/**
 * A film of two drone flights cut at 1 s, 3 s in the second; `offset` s into the YouTube video. In the first
 * flight a player (track 5) stands where, in the second, someone off the field (track 6) stands in the picture.
 * The coach pauses on the first frame of the second flight and drags over track 6: the tracks hidden after.
 */
async function dragOnFirstFrameOfSecondFlight(offset: number): Promise<number[]> {
  const spot: Box = [0.4, 0.4, 0.05, 0.12];
  const elsewhere: Box = [0.8, 0.6, 0.05, 0.12];
  const film = await repo.createFilm({ title: "Two flights", youtubeId: "twoflights1", filmedOn: "2026-10-26" });
  const run = await repo.saveTrackingRun(
    film.id,
    await prepareRun(
      syntheticRun(
        "trk_two_flights",
        (t) =>
          t < 1
            ? [{ track_id: 5, box: spot }]
            : [
                { track_id: 6, box: spot },
                { track_id: 7, box: elsewhere },
              ],
        { seconds: 4, sceneCuts: [1] },
      ),
    ),
  );
  expect(run.sceneCuts).toEqual([1]);
  await repo.setTrackingOffset(film.id, offset);
  const params = { params: Promise.resolve({ id: film.id }) };

  const res = await framesRoute.GET(new Request(`http://localhost/api/x?from=${offset}&to=${offset + 4}&all=1`), params);
  const frame = unpackOverlayFrames((await res.json()) as PackedOverlay).find((f) => f.boxes.some((b) => b.trackId === 6))!;
  expect(frame.t).toBe(1 + offset);
  const put = await hiddenRoute.PUT(
    new Request("http://localhost/api/x", {
      method: "PUT",
      body: JSON.stringify({ area: { x1: 0.35, y1: 0.35, x2: 0.5, y2: 0.6 }, atSec: frame.t, trackIds: [6] }),
    }),
    params,
  );
  expect(put.status).toBe(200);
  const hidden = (await repo.getTrackingRun(film.id))!.hiddenTracks;
  await repo.deleteFilm(film.id);
  return hidden;
}

describe("hiding everyone in an area", () => {
  it("hides only people of the drone flight the coach dragged over, when the clocks agree exactly", async () => {
    expect(await dragOnFirstFrameOfSecondFlight(3)).toEqual([6]);
  });

  // Was a counterexample: file time to YouTube time and back was not exact in floating point, and the route
  // compares it with the cuts exactly. Minimal: a cut at 1 s with the film 3.1 s into the YouTube video came back
  // at 0.9999999999999996 s, so the route took the flight before as the drag's shot and also hid the player
  // standing in that part of the picture there (track 5).
  it("hides only people of the drone flight the coach dragged over, whatever the offset", async () => {
    expect(await dragOnFirstFrameOfSecondFlight(3.1)).toEqual([6]);
  });
});

describe("the Goals panel reading the throws", () => {
  // Was a counterexample: in floating point (start + 300) - start can come out above 300, which the route refused.
  // Minimal: a 900 s tracked film with the sync offset at 0.2 s asked for 285.2 to 585.2 s, 300.00000000000006 s
  // long, and "Find goals" stopped there.
  it("reads every window the panel asks for", async () => {
    const film = await repo.createFilm({ title: "Long game", youtubeId: "longgame001", filmedOn: "2026-10-26" });
    await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_long_game", () => [{ track_id: 1, box: [0.4, 0.4, 0.05, 0.12] }], { seconds: 900, fps: 1 })));
    const run = (await repo.setTrackingOffset(film.id, 0.2))!;
    const params = { params: Promise.resolve({ id: film.id }) };
    // As the panel builds its requests (`goals-panel.tsx`).
    const span = [run.trackedSpan[0] + run.youtubeOffsetSec, run.trackedSpan[1] + run.youtubeOffsetSec] as const;
    const statuses: string[] = [];
    for (const w of goalWindows(span[0], span[1])) {
      const res = await fieldThrowsRoute.GET(new Request(`http://localhost/api/x?from=${w.start}&to=${w.end}`), params);
      statuses.push(`${w.start} to ${w.end}: ${res.status}`);
    }
    await repo.deleteFilm(film.id);
    expect(statuses.filter((s) => !s.endsWith(": 200"))).toEqual([]);
  });
});

describe("a window of film", () => {
  const read = (from: number, to: number) => secondsWindow(new Request(`http://localhost/api/x?from=${from}&to=${to}`), 300);

  it("may be exactly as long as the limit from any start, as the panels that read a long shot in parts ask", () => {
    for (const p of partsOf({ n: 1, start: 285.2, end: 1200 })) expect(read(p.start, p.end)).toEqual({ from: p.start, to: p.end });
    expect(() => read(0, 300.01)).toThrow(/at most 300/);
  });
});

describe("an anchor saved a rounding error before its cut", () => {
  it("is read back on the cut, in the drone flight it was clicked in", async () => {
    const film = await repo.createFilm({ title: "Old anchor", youtubeId: "oldanchor01", filmedOn: "2026-10-26" });
    const run = await repo.saveTrackingRun(film.id, await prepareRun(syntheticRun("trk_old_anchor", () => [], { seconds: 2, sceneCuts: [1] })));
    const saved = await repo.addFieldAnchor(run.id, { t: 4.1 - 3.1, field: "wfdf", points: [] });
    expect(4.1 - 3.1).toBeLessThan(1);
    expect(saved && saved[0]!.t).toBe(1);
    await repo.deleteFilm(film.id);
  });
});
