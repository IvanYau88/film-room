import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { prepareRun } from "@/tracking/import";
import type { FindList } from "@/tracking/types";

/** "Find all" and track thumbnails as the coach's browser calls them (access is covered by `src/app/access.test.ts`). */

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

const find = await import("./[id]/tracking/find/route");
const thumbs = await import("./[id]/tracking/thumbs/[trackId]/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const DIR = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
let handle: DbHandle;
let repo: Repo;
let coach: Account;
let filmId: string;
let runId: string;
let josh: string;

/**
 * The real run's first 10 s, with looks and a cut at 5.5 s: track 16 (0 to 5.3 s) is Josh; in the next
 * shot 21 (6.8 to 8.5 s) and 23 (8.7 to 9.7 s) look like him, and so does 22, on screen with 21; everyone
 * else looks nothing like him.
 */
async function newRun() {
  const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  header.scene_cuts = [5.5];
  header.pipeline.appearance = { method: "region-lab-lda", version: 1, dims: 2, min_box_h_px: 14, sample_every_sec: 0.5, min_samples: 3 };
  const looks: Record<number, number[]> = { 16: [0, 0], 21: [0.3, 0], 22: [0.2, 0.3], 23: [0, 0.3] };
  for (const t of header.tracks) t.appearance = { vector: looks[t.track_id] ?? [8, 8], samples: 10 };
  const chunk = JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", DIR))).toString("utf8"));
  chunk.thumbs = [{ track_id: 21, jpeg: JPEG.toString("base64") }];
  const data = gzipSync(JSON.stringify(chunk));
  const film = await repo.createFilm({ title: "find route", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  const run = await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  await repo.setTrackLabel(run.id, 16, { startT: 0, endT: 5.272 }, josh);
  return { filmId: film.id, runId: run.id };
}

const get = async () => {
  const res = await find.GET(new Request(`http://localhost/api/x?player=${josh}`), { params: Promise.resolve({ id: filmId }) });
  return { status: res.status, body: (await res.json()) as FindList };
};
const answer = (accept: number[], reject: number[]) =>
  find.POST(new Request("http://localhost/api/x", { method: "POST", body: JSON.stringify({ playerId: josh, accept, reject }) }), {
    params: Promise.resolve({ id: filmId }),
  });
const thumb = (trackId: string, run = runId) =>
  thumbs.GET(new Request(`http://localhost/api/x?run=${run}`), { params: Promise.resolve({ id: filmId, trackId }) });

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  coach = await makeAccount(repo, "coach", "coach");
  josh = (await repo.getPlayerBySlug("josh"))!.id;
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  state.jar.set(SESSION_COOKIE, sessionToken(coach, SECRET));
  ({ filmId, runId } = await newRun());
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
  };
});

describe("find route", () => {
  it("lists the player's likely tracks, a lookalike on screen with a likelier one marked as such", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ runId, playerId: josh, namedTracks: 1, noLook: false });
    const rows = new Map(body.candidates.map((c) => [c.trackId, c]));
    expect([...rows.keys()].sort()).toEqual([21, 22, 23]);
    const [a, b] = [rows.get(21)!, rows.get(22)!];
    expect(a.conflictsWith === null ? b.conflictsWith : a.conflictsWith).toBe(a.conflictsWith === null ? 21 : 22);
  });

  it("names the accepted tracks, remembers the rejected ones and lists what is left", async () => {
    const res = await answer([21], [23]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as FindList;
    expect(body.namedTracks).toBe(2);
    expect(body.candidates.map((c) => c.trackId)).not.toContain(21);
    expect(body.candidates.map((c) => c.trackId)).not.toContain(23);
    expect((await repo.listTrackLabels(runId)).filter((l) => l.playerId === josh).map((l) => l.trackId)).toEqual([16, 21]);
    expect((await repo.listTrackRejections(runId)).get(josh)).toEqual(new Set([23]));
  });

  it("refuses two tracks on screen together, a track that is not in the run, and a track marked Not a player", async () => {
    expect((await answer([21, 22], [])).status).toBe(409);
    expect((await answer([999], [])).status).toBe(404);
    expect((await answer([21], [21])).status).toBe(400);
    await repo.setTrackHidden(runId, 23, true);
    expect((await answer([23], [])).status).toBe(404);
    expect((await get()).body.candidates.map((c) => c.trackId)).not.toContain(23);
    expect((await repo.listTrackLabels(runId)).filter((l) => l.playerId === josh)).toHaveLength(1);
  });

  it("refuses a track the coach has since named as someone else, and keeps that name", async () => {
    const andy = (await repo.getPlayerBySlug("andy"))!.id;
    await repo.setTrackLabel(runId, 21, { startT: 6.807, endT: 8.475 }, andy);
    expect((await answer([21], [])).status).toBe(409);
    const labels = await repo.listTrackLabels(runId);
    expect(labels.filter((l) => l.trackId === 21).map((l) => l.playerId)).toEqual([andy]);
  });

  it("only clashes with the time the player's other names cover, not their tracks' whole span", async () => {
    // Track 1 runs the whole 21 s, but is Josh only from between the shots until just after 21 starts.
    await repo.setTrackLabel(runId, 1, { startT: 5.6, endT: 7 }, josh);
    expect((await answer([21], [])).status).toBe(409);
    expect((await answer([23], [])).status).toBe(200);
  });

  it("serves a track's thumbnail for the current run only", async () => {
    const res = await thumb("21");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);
    expect((await thumb("16")).status).toBe(404);
    expect((await thumb("21", "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await thumb("abc")).status).toBe(404);
  });
});
