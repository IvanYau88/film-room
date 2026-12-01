import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { trackingRequests } from "@/db/schema";
import { makeAccount, sessionToken } from "@/test/accounts";
import type { Mat3 } from "@/tracking/field";
import { prepareRun } from "@/tracking/import";

/** Fill in this film: the coach's click, the helper's claim (new helpers only) and its proposals coming back. */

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

const fillRoute = await import("../films/[id]/tracking/field/fill/route");
const requestRoute = await import("../films/[id]/tracking/request/route");
const claimRoute = await import("./claim/route");
const fieldRoute = await import("./requests/[id]/field/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const TOKEN = "helper-token-helper-token-helper-token-0123";
const FIXTURE = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
const OFFSET = 12.5;
const TOP_DOWN: Mat3 = [100, 0, 0, 0, 37, 0, 0, 0, 1];

let handle: DbHandle;
let repo: Repo;
let filmId: string;
let runId: string;

const ctx = () => ({ params: Promise.resolve({ id: filmId }) });
const coach = (method: "GET" | "POST" | "DELETE") => fillRoute[method](new Request("http://localhost/api/x", { method }), ctx());
const helperInit = (body: unknown, claim?: string): RequestInit => ({
  method: "POST",
  headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...(claim ? { "X-Helper-Claim": claim } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const claim = async (body?: unknown) =>
  (await (await claimRoute.POST(new Request("http://localhost/api/x", helperInit(body)))).json()).request;

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  state.repo = Promise.resolve(repo);
  const account = await makeAccount(repo, "coach", "coach");
  state.jar.set(SESSION_COOKIE, sessionToken(account, SECRET));
}, 60_000);

afterAll(async () => {
  await handle.close();
});

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  vi.stubEnv("TRACKER_HELPER_TOKEN", TOKEN);
  await handle.db.delete(trackingRequests);
  filmId = (await repo.createFilm({ title: `Film ${randomUUID()}`, youtubeId: "bbbbbbbbbbb", filmedOn: "2026-10-28" })).id;
  const header = JSON.parse(readFileSync(new URL("header.json", FIXTURE), "utf8"));
  header.chunks.items = header.chunks.items.slice(0, 1);
  const data = readFileSync(new URL("0000.json.gz", FIXTURE));
  runId = (await repo.saveTrackingRun(filmId, await prepareRun({ header: async () => header, chunk: async () => data }))).id;
  await repo.setTrackingOffset(filmId, OFFSET);
  return () => vi.unstubAllEnvs();
});

describe("Fill in this film", () => {
  it("needs an anchor first", async () => {
    expect((await coach("POST")).status).toBe(422);
  });

  it("goes only to helpers that can do it, with the anchors and shots in YouTube time, and its proposals come back", async () => {
    await repo.addFieldAnchor(runId, { t: 3, field: "wfdf", points: [], size: null, traces: null, homography: TOP_DOWN });
    expect((await coach("POST")).status).toBe(201);
    // An older helper (no kinds) never gets it: it would track the film instead.
    expect(await claim()).toBeNull();
    const got = await claim({ kinds: ["track", "field"] });
    expect(got).toMatchObject({ kind: "field", youtubeId: "bbbbbbbbbbb" });
    expect(got.field.anchors).toEqual([
      expect.objectContaining({ t: 3 + OFFSET, field: "wfdf", length: 100, width: 37, homography: TOP_DOWN }),
    ]);
    expect(got.field.start).toBeGreaterThanOrEqual(OFFSET);

    // While it runs, Track this film waits.
    const busy = await requestRoute.POST(new Request("http://localhost/api/x", { method: "POST" }), ctx());
    expect(busy.status).toBe(409);

    const proposal = { t: 6 + OFFSET, venue: "Film 3 s", field: "wfdf", size: null, homography: TOP_DOWN, inliers: 120, alignment: 0.6 };
    const done = await fieldRoute.POST(
      new Request("http://localhost/api/x", helperInit({ stretches: 2, proposals: [proposal] }, got.claim)),
      { params: Promise.resolve({ id: got.id }) },
    );
    expect(done.status).toBe(200);
    const anchors = await repo.listFieldAnchors(runId);
    expect(anchors.map((a) => [a.t, a.proposed ?? false])).toEqual([
      [3, false],
      [6, true],
    ]);
    const after = await (await coach("GET")).json();
    expect(after.request).toMatchObject({ kind: "field", status: "ready", message: "1 of 2 stretches of flight matched" });
    // Track this film is free again, and its own status never shows the fill-in.
    const track = await (await requestRoute.GET(new Request("http://localhost/api/x"), ctx())).json();
    expect(track.request).toBeNull();

    // A second delivery on the same claim is refused.
    const again = await fieldRoute.POST(
      new Request("http://localhost/api/x", helperInit({ stretches: 2, proposals: [] }, got.claim)),
      { params: Promise.resolve({ id: got.id }) },
    );
    expect(again.status).toBe(409);
  });
});
