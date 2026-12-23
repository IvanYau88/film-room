import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { trackingRequests } from "@/db/schema";
import { makeAccount } from "@/test/accounts";
import { handle, openDatabase, repo, req, saveRun, SECRET, signInAs } from "@/test/routes";
import type { Mat3 } from "@/tracking/field";

/** Fill in this film: the coach's click, the helper's claim (new helpers only) and its proposals coming back. */

vi.mock("next/headers", () => import("@/test/routes"));
vi.mock("@/db", () => import("@/test/routes"));

const fillRoute = await import("../films/[id]/tracking/field/fill/route");
const requestRoute = await import("../films/[id]/tracking/request/route");
const claimRoute = await import("./claim/route");
const fieldRoute = await import("./requests/[id]/field/route");

const TOKEN = "helper-token-helper-token-helper-token-0123";
const OFFSET = 12.5;
const TOP_DOWN: Mat3 = [100, 0, 0, 0, 37, 0, 0, 0, 1];

let filmId: string;
let runId: string;

const ctx = () => ({ params: Promise.resolve({ id: filmId }) });
const coach = (method: "GET" | "POST" | "DELETE") => fillRoute[method](req(method), ctx());
const helperInit = (body: unknown, claim?: string): RequestInit => ({
  method: "POST",
  headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...(claim ? { "X-Helper-Claim": claim } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const claim = async (body?: unknown) =>
  (await (await claimRoute.POST(new Request("http://localhost/api/x", helperInit(body)))).json()).request;

openDatabase();
beforeAll(async () => signInAs(await makeAccount(repo, "coach", "admin")));

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("TRACKING_ENABLED", "true");
  vi.stubEnv("TRACKER_HELPER_TOKEN", TOKEN);
  await handle.db.delete(trackingRequests);
  filmId = (await repo.createFilm({ title: `Film ${randomUUID()}`, youtubeId: "bbbbbbbbbbb", filmedOn: "2026-10-28" })).id;
  runId = (await saveRun(filmId)).id;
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
    const busy = await requestRoute.POST(req("POST"), ctx());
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
    const track = await (await requestRoute.GET(req("GET"), ctx())).json();
    expect(track.request).toBeNull();

    // A second delivery on the same claim is refused.
    const again = await fieldRoute.POST(
      new Request("http://localhost/api/x", helperInit({ stretches: 2, proposals: [] }, got.claim)),
      { params: Promise.resolve({ id: got.id }) },
    );
    expect(again.status).toBe(409);
  });
});
