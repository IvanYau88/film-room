import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";

/** The stroke routes as the coach's browser calls them (access is covered by `src/app/access.test.ts`). */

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

const one = await import("./[id]/strokes/[strokeId]/route");
const all = await import("./[id]/strokes/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
let handle: DbHandle;
let repo: Repo;
let clipId: string;

const ctx = (id: string, strokeId?: string) => ({ params: Promise.resolve({ id, strokeId: strokeId ?? "" }) });
const put = (id: string, strokeId: string, body: unknown) =>
  one.PUT(new Request("http://localhost/api/x", { method: "PUT", body: JSON.stringify(body) }), ctx(id, strokeId));
const del = (id: string, strokeId: string) => one.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), ctx(id, strokeId));

const live = { tool: "pen", color: "red", atSec: 12.5, frozen: false, points: [[0.1, 0.2, 0], [0.3, 0.4, 0.5]] };

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  const film = await repo.createFilm({ title: "Pool play", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-01" });
  clipId = (await repo.createClip(film.id, { startSec: 10, endSec: 20, tag: "coaching" })).id;
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("COACH_EMAILS", "coach@example.com");
  state.jar.set(SESSION_COOKIE, createSessionToken({ kind: "email", email: "coach@example.com" }, SECRET));
  return () => vi.unstubAllEnvs();
});

describe("stroke routes", () => {
  it("save a stroke once, however often it is sent", async () => {
    const id = randomUUID();
    expect((await put(clipId, id, live)).status).toBe(204);
    expect((await put(clipId, id, live)).status).toBe(204);
    expect((await repo.getClip(clipId))!.strokes.filter((s) => s.id === id)).toEqual([{ id, ...live }]);
  });

  it("store a paused-frame stroke with no time along the line", async () => {
    const id = randomUUID();
    expect((await put(clipId, id, { ...live, frozen: true })).status).toBe(204);
    const saved = (await repo.getClip(clipId))!.strokes.find((s) => s.id === id)!;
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

  it("undo one stroke and clear the rest", async () => {
    const id = randomUUID();
    await put(clipId, id, live);
    expect((await del(clipId, id)).status).toBe(204);
    expect((await del(clipId, id)).status).toBe(404);
    expect((await all.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), ctx(clipId))).status).toBe(204);
    expect((await repo.getClip(clipId))!.strokes).toEqual([]);
    expect((await all.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), ctx(randomUUID()))).status).toBe(404);
  });
});
