import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import type { Mat3 } from "@/tracking/field";
import { shirtGroups } from "@/tracking/game-setup";
import { prepareRun } from "@/tracking/import";

/** Game film setup: the other team by shirt colour (opponents) and everyone off the mapped field (hidden). */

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

const opponentsRoute = await import("./[id]/tracking/opponents/route");
const hiddenRoute = await import("./[id]/tracking/hidden/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const DIR = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
const HEADER = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
let handle: DbHandle;
let repo: Repo;
let coach: Account;
let filmId: string;


const params = () => ({ params: Promise.resolve({ id: filmId }) });
const req = (method: string, body?: unknown, query = "") =>
  new Request(`http://localhost/api/x${query}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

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
  const header = structuredClone(HEADER);
  header.chunks.items = header.chunks.items.slice(0, 1);
  const data = readFileSync(new URL("0000.json.gz", DIR));
  const film = await repo.createFilm({ title: "Game", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  filmId = film.id;
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
  };
});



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
