import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { syntheticRun } from "@/test/tracking-run";
import { nameConflicts } from "@/tracking/conflicts";
import { prepareRun } from "@/tracking/import";
import type { HiddenTrack } from "@/tracking/types";

// Rules past fixes set in route code, each checked on generated clicks through the real routes and database.
// Commits named in a test are the fixes it guards.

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

const labelsRoute = await import("./[id]/tracking/labels/route");
const hiddenRoute = await import("./[id]/tracking/hidden/route");
const opponentsRoute = await import("./[id]/tracking/opponents/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const SECONDS = 20;
let handle: DbHandle;
let repo: Repo;
let coach: Account;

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

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  state.jar.set(SESSION_COOKIE, sessionToken(coach, SECRET));
  return () => vi.unstubAllEnvs();
});

type Route = { PUT: typeof labelsRoute.PUT };
const put = async <T>(route: Route, filmId: string, body: unknown): Promise<T> => {
  const res = await route.PUT(new Request("http://localhost/api/x", { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: filmId }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

const span = fc
  .tuple(fc.integer({ min: 0, max: SECONDS - 1 }), fc.integer({ min: 1, max: SECONDS }))
  .map(([a, length]) => ({ from: a, to: Math.min(SECONDS, a + length) }));
type Tracks = Array<{ from: number; to: number }>;

let films = 0;
/** A film whose tracks 1, 2, ... are each on screen over the given seconds. */
async function withFilm(tracks: Tracks, opts: Parameters<typeof syntheticRun>[2], check: (filmId: string, runId: string) => Promise<void>) {
  const film = await repo.createFilm({ title: "Property", youtubeId: `rprp${String(films++).padStart(7, "0")}`, filmedOn: "2026-10-26" });
  const source = syntheticRun(
    "trk_property",
    (t) => tracks.flatMap((s, k) => (t >= s.from && t <= s.to ? [{ track_id: k + 1, box: [0.05 + 0.15 * k, 0.4, 0.05, 0.12] as [number, number, number, number] }] : [])),
    { seconds: SECONDS, fps: 2, ...opts },
  );
  try {
    const run = await repo.saveTrackingRun(film.id, await prepareRun(source));
    await check(film.id, run.id);
  } finally {
    await repo.deleteFilm(film.id);
  }
}

describe("naming boxes one after another", () => {
  it("never leaves a player on two boxes at once, and the box just named has the name (215e487)", async () => {
    const players = (await repo.listPlayers()).slice(0, 2);
    const click = fc.record({
      track: fc.nat(3),
      player: fc.nat(1),
      scope: fc.constantFrom("track", "from", "until"),
      at: fc.double({ min: 0.05, max: 0.95, noNaN: true }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(span, { minLength: 4, maxLength: 4 }), fc.array(click, { minLength: 1, maxLength: 8 }), (tracks, clicks) =>
        withFilm(tracks, {}, async (filmId, runId) => {
          for (const c of clicks) {
            const { from, to } = tracks[c.track]!;
            const atSec = from + c.at * (to - from);
            await put(labelsRoute, filmId, { trackId: c.track + 1, playerId: players[c.player]!.id, scope: c.scope, atSec });
            const labels = await repo.listTrackLabels(runId);
            expect(nameConflicts(labels)).toEqual([]);
            const there = labels.filter((l) => l.trackId === c.track + 1 && l.startT <= atSec && atSec <= l.endT);
            expect(there.map((l) => l.playerId)).toContain(players[c.player]!.id);
          }
        }),
      ),
      { numRuns: 25 },
    );
  });
});

describe("a slip of the hand", () => {
  const ids = fc.uniqueArray(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 6 });
  const everyone: Tracks = [0, 1, 2, 3, 4, 5].map((from) => ({ from, to: SECONDS }));

  it("is undone for exactly the tracks it hid, and the coach's own are listed first (2831986)", async () => {
    await fc.assert(
      fc.asyncProperty(ids, ids, ids, (tagged, before, slip) =>
        withFilm(everyone, { offField: tagged }, async (filmId, runId) => {
          await repo.setTracksHidden(runId, before, true);
          const was = (await repo.getTrackingRun(filmId))!.hiddenTracks;
          const hit = slip.filter((t) => !was.includes(t));
          if (hit.length === 0) return;
          const { hidden } = await put<{ hidden: HiddenTrack[] }>(hiddenRoute, filmId, { trackIds: hit, hidden: true });
          const mine = hidden.map((h) => h.reason === "coach");
          expect(mine).toEqual([...mine].sort((a, b) => Number(b) - Number(a)));
          expect(hidden.filter((h) => h.reason === "coach").map((h) => h.trackId)).toEqual([...new Set([...before, ...hit])].filter((t) => !tagged.includes(t)).sort((a, b) => a - b));
          expect((await put<{ hiddenTracks: number[] }>(hiddenRoute, filmId, { trackIds: hit, hidden: false })).hiddenTracks).toEqual(was);
        }),
      ),
      { numRuns: 20 },
    );
  });

  it("marking a shirt as the other team shows as marked after a reload, and its undo as not (0ca2fb9)", async () => {
    const marked = async (filmId: string) => {
      const res = await opponentsRoute.GET(new Request("http://localhost/api/x"), { params: Promise.resolve({ id: filmId }) });
      return ((await res.json()) as { marked: string | null }).marked;
    };
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 5 }), fc.constantFrom("A", "B"), (theirShirt, shirt) =>
        withFilm(everyone, { theirShirt }, async (filmId) => {
          expect(await marked(filmId)).toBeNull();
          await put(opponentsRoute, filmId, { shirt, opponent: true });
          expect(await marked(filmId)).toBe(shirt);
          await put(opponentsRoute, filmId, { shirt, opponent: false });
          expect(await marked(filmId)).toBeNull();
        }),
      ),
      { numRuns: 15 },
    );
  });
});
