import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Player } from "@/lib/types";
import { filmPerTest, params, realRun, repo, req } from "@/test/routes";
import type { NumberSummary } from "@/tracking/numbers";
import type { FindList } from "@/tracking/types";

/** Jersey numbers: on the roster, read on tracks, and offered in "Find all" (access: `src/app/access.test.ts`). */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const numbersRoute = await import("./[id]/tracking/numbers/route");
const findRoute = await import("./[id]/tracking/find/route");
const playerRoute = await import("../players/[id]/route");
const playersRoute = await import("../players/route");

let tommy: Player;
let rory: Player;

/** The tracker read #31 on tracks 16 (0 to 5 s) and 19 (6 s on), and #34 on 3. */
filmPerTest(() => {
  const { header, chunk } = realRun();
  const reads: Record<number, Record<string, number>> = { 16: { "31": 5, "34": 1 }, 19: { "31": 4 }, 3: { "34": 6 } };
  for (const t of header.tracks) if (reads[t.track_id]) t.jersey = { votes: reads[t.track_id] };
  return { header, chunk };
});

const summary = async () =>
  (await (await numbersRoute.GET(req("GET"), params())).json()) as {
    hasReads: boolean;
    numbered: number;
    players: NumberSummary[];
  };
const putVotes = (body: unknown) => numbersRoute.PUT(req("PUT", body), params());
const patchPlayer = (id: string, body: unknown) => playerRoute.PATCH(req("PATCH", body), params(id));
const findList = async (playerId: string) =>
  (await (await findRoute.GET(req("GET", undefined, `?player=${playerId}`), params())).json()) as FindList;

beforeEach(async () => {
  tommy = await repo.createPlayer("Tommy");
  rory = await repo.createPlayer("Rory N");
  return async () => {
    await repo.deletePlayer(tommy.id);
    await repo.deletePlayer(rory.id);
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
    const res = await playersRoute.POST(req("POST", { name: "Nick", team: "BBQ", number: "14" }));
    const { player } = (await res.json()) as { player: Player };
    expect(player).toMatchObject({ name: "Nick", team: "BBQ", number: "14" });
    await repo.deletePlayer(player.id);
  });
});

describe("numbers read on tracks", () => {
  it("come in with the tracking and list each numbered player's tracks", async () => {
    expect((await summary()).players).toEqual([]);
    await patchPlayer(tommy.id, { number: "31" });
    await patchPlayer(rory.id, { number: "34" });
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
    await patchPlayer(rory.id, { number: "34" });
    const list = await findList(tommy.id);
    const byNumber = list.candidates.filter((c) => c.via === "number");
    expect(byNumber.map((c) => c.trackId).sort((a, b) => a - b)).toEqual([16, 19]);
    expect(byNumber.every((c) => c.likely && c.number?.read === "31")).toBe(true);
    expect(list.candidates.map((c) => c.trackId)).not.toContain(3);
  });

  it("can be added after import in place of a track's own, and taken off again", async () => {
    await patchPlayer(rory.id, { number: "34" });
    const ryans = async () => (await summary()).players.find((p) => p.playerId === rory.id);
    const ryanNumberTracks = async () =>
      (await findList(rory.id)).candidates.filter((c) => c.via === "number").map((c) => c.trackId);
    expect(await ryans()).toMatchObject({ tracks: 1 });

    // Read again as #16: track 3 no longer says Rory's number.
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
