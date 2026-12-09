import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import type { Player } from "@/lib/types";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";
import type { NumberSummary } from "@/tracking/numbers";
import type { FindList } from "@/tracking/types";

/** Jersey numbers: on the roster, read on tracks, and offered in "Find all" (access: `src/app/access.test.ts`). */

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

const numbersRoute = await import("./[id]/tracking/numbers/route");
const findRoute = await import("./[id]/tracking/find/route");
const playerRoute = await import("../players/[id]/route");
const playersRoute = await import("../players/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const DIR = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
let handle: DbHandle;
let repo: Repo;
let coach: Account;
let filmId: string;
let tommy: Player;
let ryan: Player;

/** The real run's first 10 s. The tracker read #31 on tracks 16 (0 to 5 s) and 19 (6 s on), and #34 on 3. */
async function newRun() {
  const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  const reads: Record<number, Record<string, number>> = { 16: { "31": 5, "34": 1 }, 19: { "31": 4 }, 3: { "34": 6 } };
  for (const t of header.tracks) if (reads[t.track_id]) t.jersey = { votes: reads[t.track_id] };
  const data = readFileSync(new URL("0000.json.gz", DIR));
  const film = await repo.createFilm({ title: "numbers", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  return film.id;
}

const params = (id = filmId) => ({ params: Promise.resolve({ id }) });
const summary = async () =>
  (await (await numbersRoute.GET(new Request("http://localhost/api/x"), params())).json()) as {
    hasReads: boolean;
    numbered: number;
    players: NumberSummary[];
  };
const putVotes = (body: unknown) =>
  numbersRoute.PUT(new Request("http://localhost/api/x", { method: "PUT", body: JSON.stringify(body) }), params());
const patchPlayer = (id: string, body: unknown) =>
  playerRoute.PATCH(new Request("http://localhost/api/x", { method: "PATCH", body: JSON.stringify(body) }), params(id));
const findList = async (playerId: string) =>
  (await (await findRoute.GET(new Request(`http://localhost/api/x?player=${playerId}`), params())).json()) as FindList;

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
  filmId = await newRun();
  tommy = await repo.createPlayer("Tommy");
  ryan = await repo.createPlayer("Ryan N");
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
    await repo.deletePlayer(tommy.id);
    await repo.deletePlayer(ryan.id);
  };
});

describe("jersey numbers on the roster", () => {
  it("are set, changed and cleared by the coach, and checked", async () => {
    let res = await patchPlayer(tommy.id, { number: "31" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { player: Player }).player).toMatchObject({ name: "Tommy", number: "31" });
    res = await patchPlayer(tommy.id, { name: "Tommy B", number: "00" });
    expect(((await res.json()) as { player: Player }).player).toMatchObject({ name: "Tommy B", number: "00" });
    expect((await patchPlayer(tommy.id, { number: "123" })).status).toBe(400);
    expect((await patchPlayer(tommy.id, {})).status).toBe(400);
    res = await patchPlayer(tommy.id, { number: "" });
    expect(((await res.json()) as { player: Player }).player.number).toBeUndefined();
  });

  it("can come with a new player", async () => {
    const res = await playersRoute.POST(
      new Request("http://localhost/api/x", { method: "POST", body: JSON.stringify({ name: "Nick", team: "BBQ", number: "14" }) }),
    );
    const { player } = (await res.json()) as { player: Player };
    expect(player).toMatchObject({ name: "Nick", team: "BBQ", number: "14" });
    await repo.deletePlayer(player.id);
  });
});

describe("numbers read on tracks", () => {
  it("come in with the tracking and list each numbered player's tracks", async () => {
    expect((await summary()).players).toEqual([]);
    await patchPlayer(tommy.id, { number: "31" });
    await patchPlayer(ryan.id, { number: "34" });
    const s = await summary();
    expect(s).toMatchObject({ hasReads: true, numbered: 2 });
    expect(s.players.map((p) => [p.number, p.tracks, p.ambiguous])).toEqual(
      expect.arrayContaining([
        ["31", 2, 0],
        ["34", 1, 0],
      ]),
    );
  });

  it("are listed first in Find all, and a teammate's number keeps a track out", async () => {
    await patchPlayer(tommy.id, { number: "31" });
    await patchPlayer(ryan.id, { number: "34" });
    const list = await findList(tommy.id);
    const byNumber = list.candidates.filter((c) => c.via === "number");
    expect(byNumber.map((c) => c.trackId).sort((a, b) => a - b)).toEqual([16, 19]);
    expect(byNumber.every((c) => c.likely && c.number?.read === "31")).toBe(true);
    expect(list.candidates.map((c) => c.trackId)).not.toContain(3);
  });

  it("can be added after import in place of a track's own, and taken off again", async () => {
    await patchPlayer(ryan.id, { number: "34" });
    const ryans = async () => (await summary()).players.find((p) => p.playerId === ryan.id);
    const ryanNumberTracks = async () =>
      (await findList(ryan.id)).candidates.filter((c) => c.via === "number").map((c) => c.trackId);
    expect(await ryans()).toMatchObject({ tracks: 1 });

    // Read again as #16: track 3 no longer says Ryan's number.
    expect((await putVotes({ votes: { "3": { "16": 4 } } })).status).toBe(200);
    expect(await ryans()).toBeUndefined();
    // {} takes the added reads off: the tracker's own come back.
    await putVotes({ votes: { "3": {} } });
    expect(await ryanNumberTracks()).toEqual([3]);

    const res = await putVotes({ votes: { "3": { "16": 4 }, "23": { "34": 3 } }, replace: true });
    expect(await res.json()).toEqual({ tracks: 2 });
    expect(await ryanNumberTracks()).toEqual([23]);
  });

  it("refuse a track that is not in the tracking", async () => {
    expect((await putVotes({ votes: { "9999": { "31": 2 } } })).status).toBe(404);
    expect((await putVotes({ votes: { "3": { "abc": 2 } } })).status).toBe(400);
  });
});
