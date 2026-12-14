import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";

/** The throws route as the admin's browser calls it (access is covered by `src/app/access.test.ts`). */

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

const throws = await import("./[id]/tracking/throws/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const DIR = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
let handle: DbHandle;
let repo: Repo;
let admin: Account;
let filmId: string;
let runId: string;

const call = (method: "GET" | "PUT" | "POST", body?: unknown) =>
  throws[method](new Request("http://localhost/api/x", { method, body: body === undefined ? undefined : JSON.stringify(body) }), {
    params: Promise.resolve({ id: filmId }),
  });
const pick = (flightId: number, trackId: number | null) => call("PUT", { flightId, trackId });

type Listed = { throws: Array<{ flightId: number; thrower: { trackId: number | null; playerId: string | null }; throwerPicked: boolean }>; drafted: number[] };
const listed = async (res: Response) => (await res.json()) as Listed;

/** A film with a tracking run: the 15:05 throw as the tracker reports it (the thrower, 14, and the marker, 12, both close to the release) and a second throw. */
async function newRun(title: string) {
  const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  const flight = (id: number, first: number, last: number, candidates: Array<[number, number]>) => ({
    flight_id: id,
    first_t: first,
    last_t: last,
    points: [
      { t: first, xy: [0.3563, 0.3424] },
      { t: last, xy: [0.5334, 0.3607] },
    ],
    speed: 0.237,
    thrower_track_id: candidates[0]![0],
    receiver_track_id: 9,
    thrower_candidates: candidates.map(([track_id, p]) => ({ track_id, p })),
    release: { t: first - 0.4, xy: [0.27, 0.38] },
    estimate: true,
  });
  header.disc = {
    method: "motion",
    version: 1,
    params: {},
    candidates: 1,
    flights: [flight(1, 5.933, 7.267, [[14, 0.43], [12, 0.29], [4, 0.22]]), flight(2, 9.7, 10.5, [[9, 0.93]])],
  };
  const film = await repo.createFilm({ title, youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  const chunk = readFileSync(new URL("0000.json.gz", DIR));
  const run = await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => chunk }));
  return { filmId: film.id, runId: run.id };
}

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  // Correcting throws is an admin's work (a coach only reads them and drafts their clips).
  admin = await makeAccount(repo, "admin", "admin");
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  state.jar.set(SESSION_COOKIE, sessionToken(admin, SECRET));
  return () => vi.unstubAllEnvs();
});

describe("throws route", () => {
  beforeEach(async () => {
    ({ filmId, runId } = await newRun("throws route"));
    return () => repo.deleteFilm(filmId).then(() => undefined);
  });

  it("lists each throw with the tracker's candidates and no pick", async () => {
    const res = await call("GET");
    const body = (await res.json()) as { throws: Array<Record<string, unknown>> };
    expect(body.throws[0]).toMatchObject({
      flightId: 1,
      thrower: { trackId: 14 },
      throwerPicked: false,
      throwerCandidates: [{ trackId: 14, p: 0.43 }, { trackId: 12, p: 0.29 }, { trackId: 4, p: 0.22 }],
    });
  });

  it("keeps the admin's pick from the candidates, and clears it", async () => {
    const picked = await listed(await pick(1, 12));
    expect(picked.throws[0]).toMatchObject({ thrower: { trackId: 12 }, throwerPicked: true });
    expect(picked.throws[1]).toMatchObject({ thrower: { trackId: 9 }, throwerPicked: false });
    // Stored with the run, so it is still there for the next visit.
    expect((await repo.getDiscFlights(runId)).picks).toEqual({ "1": 12 });
    expect((await listed(await call("GET"))).throws[0]).toMatchObject({ thrower: { trackId: 12 }, throwerPicked: true });
    const cleared = await listed(await pick(1, null));
    expect(cleared.throws[0]).toMatchObject({ thrower: { trackId: 14 }, throwerPicked: false });
    expect((await repo.getDiscFlights(runId)).picks).toEqual({});
  });

  it("refuses a track that is not a candidate, a flight that does not exist, and a throw already drafted", async () => {
    expect((await pick(1, 3)).status).toBe(400);
    expect((await pick(9, 14)).status).toBe(404);
    expect((await call("PUT", { flightId: "x", trackId: 14 })).status).toBe(400);
    expect((await repo.getDiscFlights(runId)).picks).toEqual({});
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const rory = (await repo.getPlayerBySlug("rory"))!;
    await repo.setTrackLabel(runId, 9, { startT: 0, endT: 45 }, rory.id);
    await repo.setTrackLabel(runId, 14, { startT: 0, endT: 45 }, joel.id);
    expect((await call("POST", {})).status).toBe(200);
    expect((await pick(1, 12)).status).toBe(409);
    expect((await repo.getDiscFlights(runId)).picks).toEqual({});
  });
});

describe("thrower from the roster", () => {
  beforeEach(async () => {
    ({ filmId, runId } = await newRun("thrower from roster"));
    return () => repo.deleteFilm(filmId).then(() => undefined);
  });

  it("sets a thrower the tracker never offered, drafts with it, and clears it", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const nolan = (await repo.getPlayerBySlug("nolan"))!;
    const set = await listed(await call("PUT", { flightId: 1, thrower: { playerId: joel.id } }));
    expect(set.throws[0]).toMatchObject({ thrower: { trackId: null, playerId: joel.id }, throwerPicked: true });
    expect((await repo.getDiscFlights(runId)).picks).toEqual({ "1": { playerId: joel.id } });
    await repo.setTrackLabel(runId, 9, { startT: 0, endT: 45 }, nolan.id);
    const { clips } = (await (await call("POST", {})).json()) as { clips: Array<{ note: string }> };
    expect(clips[0]!.note).toBe("Joel to Nolan");
  });

  it("refuses a player not on the roster, and a candidate pick replaces a roster one", async () => {
    expect((await call("PUT", { flightId: 1, thrower: { playerId: "nobody" } })).status).toBe(400);
    const joel = (await repo.getPlayerBySlug("joel"))!;
    await call("PUT", { flightId: 1, thrower: { playerId: joel.id } });
    const back = await listed(await pick(1, null));
    expect(back.throws[0]).toMatchObject({ thrower: { trackId: 14 }, throwerPicked: false });
  });
});

describe("receiver picks", () => {
  beforeEach(async () => {
    ({ filmId, runId } = await newRun("receiver picks"));
    return () => repo.deleteFilm(filmId).then(() => undefined);
  });

  const receive = (flightId: number, receiver: unknown) => call("PUT", { flightId, receiver });

  it("sets the receiver from the roster or as incomplete, keeps it, and clears it", async () => {
    const rory = (await repo.getPlayerBySlug("rory"))!;
    const set = (await (await receive(1, { playerId: rory.id })).json()) as { throws: Array<Record<string, unknown>> };
    expect(set.throws[0]).toMatchObject({ receiver: { trackId: null, playerId: rory.id }, receiverPicked: true });
    expect((await repo.getDiscFlights(runId)).receiverPicks).toEqual({ "1": rory.id });
    await receive(2, "incomplete");
    expect((await repo.getDiscFlights(runId)).receiverPicks).toEqual({ "1": rory.id, "2": null });
    const listedNow = (await (await call("GET")).json()) as { throws: Array<Record<string, unknown>> };
    expect(listedNow.throws[1]).toMatchObject({ incomplete: true });
    await receive(1, null);
    expect((await repo.getDiscFlights(runId)).receiverPicks).toEqual({ "2": null });
    // The thrower pick is separate and untouched.
    expect((await repo.getDiscFlights(runId)).picks).toEqual({});
  });

  it("refuses a player who is not on the roster and a malformed receiver", async () => {
    expect((await receive(1, { playerId: "not-a-player" })).status).toBe(400);
    expect((await receive(1, "nobody")).status).toBe(400);
    expect((await receive(9, "incomplete")).status).toBe(404);
    expect((await repo.getDiscFlights(runId)).receiverPicks).toEqual({});
  });

  it("drafts an incomplete throw as the thrower's", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!;
    await repo.setTrackLabel(runId, 14, { startT: 0, endT: 45 }, joel.id);
    await receive(1, "incomplete");
    const { clips } = (await (await call("POST", {})).json()) as { clips: Array<{ note: string }> };
    expect(clips.map((c) => c.note)).toEqual(["Throw by Joel, incomplete"]);
  });
});

describe("drafting throws", () => {
  it("names the thrower the admin picked, not the tracker's first", async () => {
    ({ filmId, runId } = await newRun("drafting"));
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const rory = (await repo.getPlayerBySlug("rory"))!;
    const nolan = (await repo.getPlayerBySlug("nolan"))!;
    await repo.setTrackLabel(runId, 14, { startT: 0, endT: 45 }, joel.id);
    await repo.setTrackLabel(runId, 12, { startT: 0, endT: 45 }, rory.id);
    await repo.setTrackLabel(runId, 9, { startT: 0, endT: 45 }, nolan.id);
    await pick(1, 12);
    const { clips } = (await (await call("POST", {})).json()) as { clips: Array<{ note: string }> };
    // Not "Joel to Nolan". Flight 2 is thrown and caught by the same track, hence the second.
    expect(clips.map((c) => c.note)).toEqual(["Rory to Nolan", "Throw by Nolan"]);
    await repo.deleteFilm(filmId);
  });
});
