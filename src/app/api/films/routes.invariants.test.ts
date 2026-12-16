import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { syntheticRun, type Box } from "@/test/tracking-run";
import { goalWindows } from "@/tracking/goals";
import { prepareRun } from "@/tracking/import";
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

  // COUNTEREXAMPLE. File time to YouTube time and back is not exact in floating point, and the route compares
  // the result with the cuts exactly. Minimal: the cut at 1 s (the tracker puts cuts on frame times) with the
  // film 3.1 s into the YouTube video. On the first frame of the second flight the page sends 4.1 s; the route
  // reads 0.9999999999999996 s, takes the flight before as the drag's shot, and also hides the player standing
  // in that part of the picture there (track 5) as "Not a player", out of every number and name. Over cuts and
  // offsets on a millisecond grid about 1 in 60 pairs comes back early; the page allows for it (`shotIndexAt`).
  it.fails("hides only people of the drone flight the coach dragged over, whatever the offset", async () => {
    expect(await dragOnFirstFrameOfSecondFlight(3.1)).toEqual([6]);
  });
});

describe("the Goals panel reading the throws", () => {
  // COUNTEREXAMPLE. The panel cuts the film into windows of at most 300 s (`goalWindows`, starts 285 s apart) and
  // the route refuses a window longer than 300 s (`secondsWindow`), but in floating point (start + 300) - start
  // can come out above 300. Minimal: a 900 s tracked film with the sync offset at 0.2 s: the second window is
  // 285.2 to 585.2 s, 300.00000000000006 s long, and "Find goals" stops with "from and to must be seconds, at most
  // 300 apart" (the other windows read fine). For a 90 min film, 58% of offsets on a millisecond grid and 58% of
  // offsets nudged by whole processed frames hit it; a span starting on a whole second (the helper's own YouTube
  // copy, offset 0) never does.
  it.fails("reads every window the panel asks for", async () => {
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
