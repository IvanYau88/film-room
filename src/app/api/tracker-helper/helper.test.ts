import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { trackingHelper, trackingRequests } from "@/db/schema";
import { MAX_UPLOAD_PART_BYTES } from "@/tracking/upload";
import { makeAccount, sessionToken } from "@/test/accounts";
import { throwsMissing, trackingSummary } from "@/components/tracking-summary";

/**
 * "Track this film" from the coach's click to the helper's delivery, through the routes as each of them
 * calls them (who may call what is `src/app/access.test.ts`).
 */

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

const requestRoute = await import("../films/[id]/tracking/request/route");
const browserUploadRoute = await import("../films/[id]/tracking/uploads/route");
const runRoute = await import("../films/[id]/tracking/route");
const claimRoute = await import("./claim/route");
const progressRoute = await import("./requests/[id]/progress/route");
const failRoute = await import("./requests/[id]/fail/route");
const startRoute = await import("./requests/[id]/upload/route");
const finishRoute = await import("./requests/[id]/upload/[uploadId]/route");
const chunkRoute = await import("./requests/[id]/upload/[uploadId]/chunks/[index]/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const TOKEN = "helper-token-helper-token-helper-token-0123";
const FIXTURE = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);

let handle: DbHandle;
let repo: Repo;
let filmId: string;
const header = JSON.parse(readFileSync(new URL("header.json", FIXTURE), "utf8"));
header.chunks.items = header.chunks.items.slice(0, 1);
header.sync.youtube_offset_sec = 12.5;
const chunk = readFileSync(new URL("0000.json.gz", FIXTURE));

const coachCall = (method: "GET" | "POST" | "DELETE", film = filmId, body?: unknown) =>
  requestRoute[method](
    new Request("http://localhost/api/x", { method, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }),
    { params: Promise.resolve({ id: film }) },
  );

const helper = (body?: BodyInit | object, claim?: string): RequestInit => ({
  method: "POST",
  headers: { Authorization: `Bearer ${TOKEN}`, ...(claim ? { "X-Helper-Claim": claim } : {}), "Content-Type": "application/json" },
  body: body === undefined || typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit | undefined) : JSON.stringify(body),
});
const reqOf = (init: RequestInit) => new Request("http://localhost/api/x", init);
const claimNext = async () => (await (await claimRoute.POST(reqOf(helper()))).json()).request as { id: string; claim: string; filmId: string; youtubeId: string; hasRun: boolean; includeThrows: boolean } | null;
const report = (c: { id: string; claim: string }, stage: string, progress: number | null, message: string | null = null) =>
  progressRoute.POST(reqOf(helper({ stage, progress, message }, c.claim)), { params: Promise.resolve({ id: c.id }) });
const start = (c: { id: string; claim: string }, body: unknown = header) =>
  startRoute.POST(reqOf(helper(JSON.stringify(body), c.claim)), { params: Promise.resolve({ id: c.id }) });
const putChunk = (c: { id: string; claim: string }, uploadId: string, index: number, data: Buffer) =>
  chunkRoute.PUT(reqOf({ ...helper(new Uint8Array(data), c.claim), method: "PUT" }), { params: Promise.resolve({ id: c.id, uploadId, index: String(index) }) });
const finish = (c: { id: string; claim: string }, uploadId: string) =>
  finishRoute.POST(reqOf(helper(undefined, c.claim)), { params: Promise.resolve({ id: c.id, uploadId }) });
const fail = (c: { id: string; claim: string }, reason: string) =>
  failRoute.POST(reqOf(helper({ reason }, c.claim)), { params: Promise.resolve({ id: c.id }) });

/** Deliver a good result as the helper does; returns the finish response. */
async function deliver(c: { id: string; claim: string }) {
  const started = await start(c);
  expect(started.status).toBe(201);
  const { uploadId } = await started.json();
  expect((await putChunk(c, uploadId, 0, chunk)).status).toBe(204);
  return finish(c, uploadId);
}

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  const coach = await makeAccount(repo, "coach", "coach");
  state.jar.set(SESSION_COOKIE, sessionToken(coach, SECRET));
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  vi.stubEnv("TRACKER_HELPER_TOKEN", TOKEN);
  await handle.db.delete(trackingRequests);
  filmId = (await repo.createFilm({ title: `Film ${randomUUID()}`, youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-01" })).id;
  return () => vi.unstubAllEnvs();
});

describe("Track this film", () => {
  it("queues a request, once, and the helper sees it", async () => {
    expect((await (await coachCall("GET")).json())).toEqual({ request: null, helperOnline: false });
    const first = await coachCall("POST");
    expect(first.status).toBe(201);
    const queued = (await first.json()).request;
    expect(queued).toMatchObject({ status: "queued", progress: null, stalled: false });
    const again = await coachCall("POST");
    expect(again.status).toBe(200);
    expect((await again.json()).request.id).toBe(queued.id);

    const claimed = await claimNext();
    expect(claimed).toMatchObject({ id: queued.id, filmId, youtubeId: "aaaaaaaaaaa", hasRun: false });
    expect(await claimNext()).toBeNull();
    expect(await (await coachCall("GET")).json()).toMatchObject({ helperOnline: true, request: { id: queued.id, status: "downloading" } });
  });

  it("queues players only by default, and with throws when the coach ticks Include throws", async () => {
    const plain = (await (await coachCall("POST")).json()).request;
    expect(plain.includeThrows).toBe(false);
    expect(await claimNext()).toMatchObject({ includeThrows: false });
    await coachCall("DELETE");

    const withThrows = await coachCall("POST", filmId, { includeThrows: true });
    expect(withThrows.status).toBe(201);
    expect((await withThrows.json()).request.includeThrows).toBe(true);
    expect(await (await coachCall("GET")).json()).toMatchObject({ request: { includeThrows: true } });
    expect(await claimNext()).toMatchObject({ includeThrows: true });
    await coachCall("DELETE");
  });

  it("refuses an Include throws that is not a yes or no, or a body that is not JSON", async () => {
    expect((await coachCall("POST", filmId, { includeThrows: "yes" })).status).toBe(400);
    expect((await coachCall("POST", filmId, { includeThrows: true, extra: 1 })).status).toBe(400);
    expect((await coachCall("POST", filmId, "not json")).status).toBe(400);
  });

  it("refuses to queue when the helper is not set up, and for a film that is not there", async () => {
    vi.stubEnv("TRACKER_HELPER_TOKEN", "");
    expect((await coachCall("POST")).status).toBe(503);
    vi.stubEnv("TRACKER_HELPER_TOKEN", "short");
    expect((await (await coachCall("POST")).json()).error).toMatch(/at least 32/);
    vi.stubEnv("TRACKER_HELPER_TOKEN", TOKEN);
    expect((await coachCall("POST", randomUUID())).status).toBe(404);
  });

  it("hands requests out oldest first, one film at a time", async () => {
    const other = (await repo.createFilm({ title: "Other", youtubeId: "bbbbbbbbbbb", filmedOn: "2026-10-02" })).id;
    await coachCall("POST");
    await coachCall("POST", other);
    expect((await claimNext())?.filmId).toBe(filmId);
    expect((await claimNext())?.filmId).toBe(other);
    expect(await claimNext()).toBeNull();
  });

  it("shows progress, and delivers a checked result with the sync offset at 0", async () => {
    await coachCall("POST");
    const c = (await claimNext())!;
    for (const [stage, progress, message] of [["downloading", 0.5, null], ["tracking", 0.45, "waiting for the graphics card"]] as const) {
      expect((await report(c, stage, progress, message)).status).toBe(200);
      expect((await (await coachCall("GET")).json()).request).toMatchObject({ status: stage, progress, message });
    }
    const done = await deliver(c);
    expect(done.status).toBe(201);
    expect((await (await coachCall("GET")).json()).request).toMatchObject({ status: "ready", progress: 1, error: null });
    const run = (await repo.getTrackingRun(filmId))!;
    expect(run.youtubeOffsetSec).toBe(0);
    expect(run.trackCount).toBeGreaterThan(0);
    // A new request for the same film is a "Track again": the old one is dropped, the run stays until delivery.
    expect((await coachCall("POST")).status).toBe(201);
    expect((await repo.getTrackingRun(filmId))!.id).toBe(run.id);
    expect(await claimNext()).toMatchObject({ filmId, hasRun: true });
  });

  it("flags a throws request delivered by a helper that never looked for the disc", async () => {
    expect(header.disc).toBeUndefined();
    await coachCall("POST", filmId, { includeThrows: true });
    const c = (await claimNext())!;
    expect((await deliver(c)).status).toBe(201);
    const state = await (await coachCall("GET")).json();
    expect(state.request).toMatchObject({ status: "ready", includeThrows: true });
    const run = (await repo.getTrackingRun(filmId))!;
    expect(run.discTracked).toBe(false);
    expect(throwsMissing(state.request, run)).toBe(true);
    expect(trackingSummary(run, state.request, run.id)).toBe(`Ready, ${run.trackCount} tracks, throws not included`);

    // Once the coach removes that run, its Ready goes with it, so a run from elsewhere is not blamed on the helper.
    expect((await runRoute.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), { params: Promise.resolve({ id: filmId }) })).status).toBe(204);
    expect((await (await coachCall("GET")).json()).request).toBeNull();
  });

  it("replaces the run only on success: a cancelled, failed or broken delivery leaves it", async () => {
    await coachCall("POST");
    await deliver((await claimNext())!);
    const before = (await repo.getTrackingRun(filmId))!.id;
    const nameIt = async () => repo.getTrackingRun(filmId).then((r) => r!.id);

    // Cancelled while tracking: the helper's next report and delivery are refused, and nothing is saved.
    await coachCall("POST");
    const c = (await claimNext())!;
    expect((await coachCall("DELETE")).status).toBe(200);
    expect((await (await coachCall("GET")).json()).request.status).toBe("cancelled");
    expect((await report(c, "tracking", 0.9)).status).toBe(409);
    expect((await start(c)).status).toBe(409);
    expect(await nameIt()).toBe(before);

    // Cancelled while uploading.
    await coachCall("POST");
    const c2 = (await claimNext())!;
    const { uploadId } = await (await start(c2)).json();
    expect((await putChunk(c2, uploadId, 0, chunk)).status).toBe(204);
    await coachCall("DELETE");
    expect((await putChunk(c2, uploadId, 0, chunk)).status).toBe(409);
    expect((await finish(c2, uploadId)).status).toBe(409);
    expect(await nameIt()).toBe(before);

    // A broken result (a listed chunk never sent) is refused with the reason; the request stays open.
    await coachCall("POST");
    const c3 = (await claimNext())!;
    const started = await (await start(c3)).json();
    const missing = await finish(c3, started.uploadId);
    expect(missing.status).toBe(422);
    expect((await missing.json()).error).toMatch(/0000\.json\.gz/);
    expect((await (await coachCall("GET")).json()).request.status).toBe("uploading");
    expect(await nameIt()).toBe(before);

    // The helper gives up with a reason the coach reads.
    expect((await fail(c3, "yt-dlp could not download the film: Video unavailable")).status).toBe(200);
    expect((await (await coachCall("GET")).json()).request).toMatchObject({ status: "failed", error: "yt-dlp could not download the film: Video unavailable" });
    expect((await progressRoute.POST(reqOf(helper({ stage: "tracking", progress: 0.1 }, c3.claim)), { params: Promise.resolve({ id: c3.id }) })).status).toBe(409);
    expect(await nameIt()).toBe(before);
    // The staged upload went with it, and the film can be queued again.
    expect(await repo.getTrackingUploadHeader(filmId, started.uploadId)).toBeNull();
    expect((await coachCall("POST")).status).toBe(201);
  });

  it("refuses a bad part: a non-gzip chunk, an unlisted chunk, an oversized body, a header that is not a result", async () => {
    await coachCall("POST");
    const c = (await claimNext())!;
    const bad = await start(c, { not: "a header" });
    expect(bad.status).toBe(422);
    const { uploadId } = await (await start(c)).json();
    expect((await putChunk(c, uploadId, 0, Buffer.from("not gzip"))).status).toBe(422);
    expect((await putChunk(c, uploadId, 7, chunk)).status).toBe(422);
    expect((await putChunk(c, uploadId, 0, Buffer.alloc(MAX_UPLOAD_PART_BYTES + 1, 1))).status).toBe(413);
    expect((await putChunk(c, uploadId, 0, chunk)).status).toBe(204);
  });

  it("lets only the helper that holds the claim report, and a replacement takes over a request gone quiet", async () => {
    await coachCall("POST");
    const old = (await claimNext())!;
    expect((await report({ id: old.id, claim: randomUUID() }, "tracking", 0.2)).status).toBe(409);
    expect((await report({ id: old.id, claim: "not-a-uuid" }, "tracking", 0.2)).status).toBe(409);
    // Not yet quiet: nobody takes it over.
    expect(await claimNext()).toBeNull();
    await handle.db.execute(sql`update tracking_requests set updated_at = now() - interval '11 minutes'`);
    expect((await (await coachCall("GET")).json()).request).toMatchObject({ status: "downloading", stalled: true });
    const next = (await claimNext())!;
    expect(next.id).toBe(old.id);
    expect(next.claim).not.toBe(old.claim);
    expect((await report(old, "tracking", 0.9)).status).toBe(409);
    expect((await report(next, "downloading", 0)).status).toBe(200);
    expect((await (await coachCall("GET")).json()).request.stalled).toBe(false);
  });

  it("counts the helper online while it works on a request, not only when it asks for work", async () => {
    await coachCall("POST");
    const c = (await claimNext())!;
    await handle.db.update(trackingHelper).set({ seenAt: new Date(Date.now() - 2 * 60_000) });
    expect((await (await coachCall("GET")).json()).helperOnline).toBe(false);
    expect((await report(c, "tracking", 0.45)).status).toBe(200);
    expect((await (await coachCall("GET")).json()).helperOnline).toBe(true);
  });

  it("refuses the coach's browser upload while the helper is working on the film, so neither wipes the other's parts", async () => {
    const browserStart = () =>
      browserUploadRoute.POST(new Request("http://localhost/api/x", { method: "POST", body: JSON.stringify(header) }), {
        params: Promise.resolve({ id: filmId }),
      });
    await coachCall("POST");
    const c = (await claimNext())!;
    const { uploadId } = await (await start(c)).json();
    expect((await browserStart()).status).toBe(409);
    expect((await putChunk(c, uploadId, 0, chunk)).status).toBe(204);
    expect((await finish(c, uploadId)).status).toBe(201);
    expect((await browserStart()).status).toBe(201);
  });

  it("refuses to remove the film's tracking while a request is queued or running, so a Track again keeps it", async () => {
    const removeRun = () => runRoute.DELETE(new Request("http://localhost/api/x", { method: "DELETE" }), { params: Promise.resolve({ id: filmId }) });
    await coachCall("POST");
    await deliver((await claimNext())!);
    const run = (await repo.getTrackingRun(filmId))!;
    await coachCall("POST");
    const queued = await removeRun();
    expect(queued.status).toBe(409);
    expect((await queued.json()).error).toMatch(/cancel its request/);
    const c = (await claimNext())!;
    expect((await report(c, "tracking", 0.45)).status).toBe(200);
    expect((await removeRun()).status).toBe(409);
    expect((await repo.getTrackingRun(filmId))!.id).toBe(run.id);
    expect((await coachCall("DELETE")).status).toBe(200);
    expect((await removeRun()).status).toBe(204);
    expect(await repo.getTrackingRun(filmId)).toBeNull();
  });

  it("validates a progress report", async () => {
    await coachCall("POST");
    const c = (await claimNext())!;
    expect((await report(c, "ready", 1)).status).toBe(400);
    expect((await report(c, "tracking", 1.5)).status).toBe(400);
    expect((await report(c, "tracking", null)).status).toBe(200);
  });

  it("cancels only an active request", async () => {
    expect((await coachCall("DELETE")).status).toBe(409);
    await coachCall("POST");
    expect((await coachCall("DELETE")).status).toBe(200);
    expect((await coachCall("DELETE")).status).toBe(409);
    expect(await claimNext()).toBeNull();
  });
});
