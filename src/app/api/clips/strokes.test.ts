import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "@/auth/viewer";
import { makeAccount } from "@/test/accounts";
import { openDatabase, repo, req, SECRET, signInAs } from "@/test/routes";

/** The clip and stroke routes as the coach's browser calls them (access is covered by `src/app/access.test.ts`). */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const one = await import("./[id]/strokes/[strokeId]/route");
const all = await import("./[id]/strokes/route");
const turn = await import("../agent/turn/route");
const clipRoute = await import("./[id]/route");
const filmRoute = await import("../films/[id]/route");
const filmClips = await import("../films/[id]/clips/route");
const playerRoute = await import("../players/[id]/route");

let clipId: string;
let coach: Account;

const ctx = (id: string, strokeId?: string) => ({ params: Promise.resolve({ id, strokeId: strokeId ?? "" }) });
const put = (id: string, strokeId: string, body: unknown) =>
  one.PUT(req("PUT", body), ctx(id, strokeId));
const del = (id: string, strokeId: string) => one.DELETE(req("DELETE"), ctx(id, strokeId));

const live = { tool: "pen", color: "red", atSec: 12.5, frozen: false, points: [[0.1, 0.2, 0], [0.3, 0.4, 0.5]] };

openDatabase(async () => {
  const film = await repo.createFilm({ title: "Pool play", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-01" });
  clipId = (await repo.createClip(film.id, { startSec: 10, endSec: 20, tag: "coaching" })).id;
  coach = await makeAccount(repo, "coach", "coach");
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  signInAs(coach);
  return () => vi.unstubAllEnvs();
});

describe("a voice turn", () => {
  it("takes a typed link, longer than any spoken word", async () => {
    vi.stubEnv("LLM_PROVIDER", "mock");
    const film = await repo.createFilm({ title: "Finals", youtubeId: "ddddddddddd", filmedOn: "2026-10-04" });
    const link = "https://www.youtube.com/watch?v=dddddddddddd&list=PLaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&index=3&t=125s";
    const words = `Joel should copy this cut ${link}`.split(" ").map((text) => ({ text, start: 5, end: 5 }));
    const res = await turn.POST(new Request("http://localhost/api/x", { method: "POST", body: JSON.stringify({ filmId: film.id, words }) }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { clips: Array<{ transcript: string }> }).clips[0]!.transcript).toContain(link);
  });
});

describe("an address with a cut-off id", () => {
  it("is not found rather than a server error", async () => {
    const send = (method: string, body?: unknown) => new Request("http://localhost/api/x", { method, body: body ? JSON.stringify(body) : undefined });
    const id = clipId.slice(0, 20);
    const answers = await Promise.all([
      clipRoute.PATCH(send("PATCH", { note: "x" }), ctx(id)),
      clipRoute.DELETE(send("DELETE"), ctx(id)),
      filmRoute.DELETE(send("DELETE"), ctx(id)),
      filmClips.GET(send("GET"), ctx(id)),
      playerRoute.DELETE(send("DELETE"), ctx(id)),
    ]);
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
  });
});

describe("stroke routes", () => {
  it("save a stroke once, however often it is sent", async () => {
    const id = randomUUID();
    expect((await put(clipId, id, live)).status).toBe(204);
    expect((await put(clipId, id, live)).status).toBe(204);
    expect((await repo.listStrokes(clipId)).filter((s) => s.id === id)).toEqual([{ id, ...live }]);
  });

  it("store a paused-frame stroke with no time along the line", async () => {
    const id = randomUUID();
    expect((await put(clipId, id, { ...live, frozen: true })).status).toBe(204);
    const saved = (await repo.listStrokes(clipId)).find((s) => s.id === id)!;
    expect(saved.points.map((p) => p[2])).toEqual([0, 0]);
  });

  it("refuse a bad stroke, an unknown clip and an id taken by another clip", async () => {
    expect((await put(clipId, randomUUID(), { ...live, color: "#123456" })).status).toBe(400);
    expect((await put(clipId, randomUUID(), { ...live, points: [] })).status).toBe(400);
    expect((await put(clipId, randomUUID(), { ...live, points: [[1.5, 0, 0]] })).status).toBe(400);
    expect((await put(clipId, "not-a-uuid", live)).status).toBe(404);
    expect((await put(randomUUID(), randomUUID(), live)).status).toBe(404);
    const film = await repo.createFilm({ title: "Other", youtubeId: "bbbbbbbbbbb", filmedOn: "2026-10-02" });
    const other = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "positive" });
    const id = randomUUID();
    await put(clipId, id, live);
    expect((await put(other.id, id, live)).status).toBe(409);
  });

  it("load a clip's strokes for the coach, and for a player only on an accepted clip they are in", async () => {
    const id = randomUUID();
    await put(clipId, id, live);
    const get = async (clip: string) => {
      const res = await all.GET(req("GET"), ctx(clip));
      return { status: res.status, body: res.status === 200 ? ((await res.json()) as { strokes: Array<{ id: string }> }) : null };
    };
    expect((await get(clipId)).body!.strokes.map((s) => s.id)).toContain(id);
    expect((await get(randomUUID())).status).toBe(404);

    const joel = (await repo.getPlayerBySlug("joel"))!;
    const rory = (await repo.getPlayerBySlug("rory"))!;
    const joshAccount = await makeAccount(repo, "joel", "player", joel.id);
    const film = await repo.createFilm({ title: "Semis", youtubeId: "ccccccccccc", filmedOn: "2026-10-03" });
    const mine = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "positive", playerIds: [joel.id] });
    const draft = await repo.createClip(film.id, { startSec: 6, endSec: 9, tag: "coaching", playerIds: [joel.id], status: "pending" });
    const theirs = await repo.createClip(film.id, { startSec: 10, endSec: 14, tag: "negative", playerIds: [rory.id] });
    for (const c of [mine, draft, theirs]) await put(c.id, randomUUID(), live);

    signInAs(joshAccount);
    const seen = await get(mine.id);
    expect(seen.status).toBe(200);
    expect(seen.body!.strokes).toEqual([{ id: expect.any(String), ...live }]);
    expect((await get(draft.id)).status).toBe(404);
    expect((await get(theirs.id)).status).toBe(404);
    expect((await get(clipId)).status).toBe(404);
  });

  it("undo one stroke and clear the rest", async () => {
    const id = randomUUID();
    await put(clipId, id, live);
    expect((await del(clipId, id)).status).toBe(204);
    expect((await del(clipId, id)).status).toBe(404);
    expect((await all.DELETE(req("DELETE"), ctx(clipId))).status).toBe(204);
    expect((await repo.listStrokes(clipId))).toEqual([]);
    expect((await all.DELETE(req("DELETE"), ctx(randomUUID()))).status).toBe(404);
  });
});
