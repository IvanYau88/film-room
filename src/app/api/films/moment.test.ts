import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";

/** "Name everyone here": the busiest unnamed moment, a name proposed for each person, confirmed as a set. */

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

const momentRoute = await import("./[id]/tracking/moment/route");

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
  const film = await repo.createFilm({ title: "Moment", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  filmId = film.id;
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
  };
});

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
