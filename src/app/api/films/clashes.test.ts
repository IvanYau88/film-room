import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";

/** One player on one box at a time: naming moves the name (labels PUT), and clashes are settled (conflicts). */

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
const conflictsRoute = await import("./[id]/tracking/conflicts/route");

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
  coach = await makeAccount(repo, "coach", "coach");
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
  const film = await repo.createFilm({ title: "Clashes", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  filmId = film.id;
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
  };
});


/** Two tracks on screen together for at least 2 s, the earlier-starting first. */
async function pair() {
  const run = (await repo.getTrackingRun(filmId))!;
  const ends = (await repo.getTrackEnds(run.id)).sort((a, b) => a.firstT - b.firstT);
  for (const a of ends)
    for (const b of ends) {
      if (b.trackId === a.trackId || b.firstT < a.firstT) continue;
      if (Math.min(a.lastT, b.lastT) - b.firstT >= 2) return { run, a, b };
    }
  throw new Error("no overlapping tracks in the fixture");
}

const put = (body: unknown) => labelsRoute.PUT(req("PUT", body), params());
type Clash = { playerId: string; older: number; newer: number; startT: number; endT: number; keeper: number | null; sure: boolean };
const clashes = async () => ((await (await conflictsRoute.GET(req("GET"), params())).json()) as { conflicts: Clash[] }).conflicts;

describe("one box per player", () => {
  it("naming a box where the player is already on another moves the name", async () => {
    const { run, a, b } = await pair();
    const [sam] = await repo.listPlayers();
    const off = run.youtubeOffsetSec;
    expect((await put({ trackId: a.trackId, playerId: sam!.id, scope: "track", atSec: a.firstT + off })).status).toBe(200);
    const at = b.firstT + 1;
    const res = await put({ trackId: b.trackId, playerId: sam!.id, scope: "track", atSec: at + off });
    const json = (await res.json()) as { cleared: { trackId: number }[]; trimmed: boolean };
    expect(json.cleared.map((c) => c.trackId)).toEqual([a.trackId]);
    expect(await clashes()).toEqual([]);
  });

  it("a whole-track name stops short of the player's other box away from where the coach looked", async () => {
    const { run, a, b } = await pair();
    const [sam] = await repo.listPlayers();
    const off = run.youtubeOffsetSec;
    await put({ trackId: a.trackId, playerId: sam!.id, scope: "track", atSec: a.firstT + off });
    // Looking at track b after track a has ended (or at its last moment): b is named only from where a stops.
    const json = (await (await put({ trackId: b.trackId, playerId: sam!.id, scope: "track", atSec: b.lastT + off })).json()) as {
      cleared: unknown[];
      trimmed: boolean;
    };
    if (b.lastT > a.lastT) {
      expect(json.cleared).toEqual([]);
      expect(json.trimmed).toBe(true);
    }
    expect(await clashes()).toEqual([]);
  });

  it("settles an existing clash by clearing the losing box over the clash only", async () => {
    const { run, a, b } = await pair();
    const [sam] = await repo.listPlayers();
    // A clash made before this check existed.
    await repo.setTrackLabel(run.id, a.trackId, { startT: a.firstT, endT: a.lastT }, sam!.id);
    await repo.setTrackLabel(run.id, b.trackId, { startT: b.firstT, endT: b.lastT }, sam!.id);
    const [c] = await clashes();
    expect(c).toMatchObject({ playerId: sam!.id, older: a.trackId, newer: b.trackId });
    const bad = await conflictsRoute.POST(req("POST", { fixes: [{ ...c!, loser: 99999 }] }), params());
    expect(bad.status).toBe(400);
    const res = await conflictsRoute.POST(
      req("POST", { fixes: [{ playerId: c!.playerId, older: c!.older, newer: c!.newer, loser: b.trackId }] }),
      params(),
    );
    expect(((await res.json()) as { fixed: number }).fixed).toBe(1);
    expect(await clashes()).toEqual([]);
    const left = (await repo.listTrackLabels(run.id)).filter((l) => l.playerId === sam!.id);
    expect(left.some((l) => l.trackId === a.trackId)).toBe(true);
    // "Fix the clear ones" with nothing left to fix changes nothing.
    const sure = await conflictsRoute.POST(req("POST", { sure: true }), params());
    expect(((await sure.json()) as { fixed: number }).fixed).toBe(0);
  });
});
