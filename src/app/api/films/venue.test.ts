import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "@/auth/session";
import type { Account } from "@/auth/viewer";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { makeAccount, sessionToken } from "@/test/accounts";
import { FIELDS, landmarks, type AnchorPoint, type FieldAnchor, type Mat3 } from "@/tracking/field";
import { loadFieldWindow } from "@/tracking/field-load";
import { unpackOverlayFrames } from "@/tracking/overlay";
import { prepareRun } from "@/tracking/import";

/** Venue matching in the app: proposals uploaded, checked by their lines, accepted or rejected. */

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

const proposalsRoute = await import("./[id]/tracking/field/proposals/route");
const venueRoute = await import("./[id]/tracking/field/venue/route");
const viewRoute = await import("./[id]/tracking/field/view/route");
const gapsRoute = await import("./[id]/tracking/field/gaps/route");
const mappingsRoute = await import("./[id]/tracking/field/mappings/route");
const fieldRoute = await import("./[id]/tracking/field/route");

const SECRET = "test-secret-test-secret-test-secret-0123";
const DIR = new URL("../../../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
const HEADER = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
let handle: DbHandle;
let repo: Repo;
let coach: Account;
let filmId: string;

/** A WFDF field seen from above, filling the frame: x across the picture is 0 to 100 m, y down is 0 to 37 m. */
const TOP_DOWN: Mat3 = [100, 0, 0, 0, 37, 0, 0, 0, 1];

const proposal = (t: number, alignment = 0.7) => ({ t, venue: "Home field", field: "wfdf", size: null, homography: TOP_DOWN, inliers: 200, alignment });
const doc = (proposals: unknown[], sha = HEADER.video.sha256) => ({ kind: "film-room-venue-proposals", version: 1, video_sha256: sha, proposals });

const params = () => ({ params: Promise.resolve({ id: filmId }) });
const req = (method: string, body?: unknown, query = "") =>
  new Request(`http://localhost/api/x${query}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const anchorsOf = async (res: Response) => ((await res.json()) as { anchors: FieldAnchor[] }).anchors;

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
  const film = await repo.createFilm({ title: "Venue", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
  await repo.saveTrackingRun(film.id, await prepareRun({ header: async () => header, chunk: async () => data }));
  filmId = film.id;
  return async () => {
    vi.unstubAllEnvs();
    await repo.deleteFilm(filmId);
  };
});

describe("adjusting an anchor", () => {
  it("places every mark in the picture where the lines put them, and saving with one moved replaces the anchor", async () => {
    const accepted = await anchorsOf(await proposalsRoute.POST(req("POST", doc([proposal(1)])), params()));
    await proposalsRoute.PUT(req("PUT", { ids: [accepted[0]!.id], accept: true }), params());
    const view = (await (await viewRoute.GET(req("GET", undefined, "?at=1"), params())).json()) as {
      mapped: boolean;
      marks: AnchorPoint[];
      field: string;
    };
    expect(view.mapped).toBe(true);
    expect(view.field).toBe("wfdf");
    // Top down, filling the frame: a mark at (x, y) metres is at (x / 100, y / 37) in the picture.
    expect(view.marks.length).toBeGreaterThanOrEqual(4);
    const at = new Map(landmarks(FIELDS.wfdf).map((l) => [l.id, l.at]));
    for (const m of view.marks) {
      expect(m.image[0]).toBeCloseTo(at.get(m.landmark)![0] / 100, 3);
      expect(m.image[1]).toBeCloseTo(at.get(m.landmark)![1] / 37, 3);
    }

    // The coach drags one mark a little and saves: the new anchor takes the old one's place.
    const moved = view.marks.map((m, k) => (k === 0 ? { ...m, image: [m.image[0] + 0.002, m.image[1]] as [number, number] } : m));
    const before = (await repo.listFieldAnchors((await repo.getTrackingRun(filmId))!.id)).filter((a) => !a.proposed);
    const res = await fieldRoute.POST(req("POST", { t: 1, field: "wfdf", points: moved, replaces: before[0]!.id }), params());
    expect(res.status).toBe(200);
    const after = (await anchorsOf(res)).filter((a) => !a.proposed);
    expect(after).toHaveLength(1);
    expect(after[0]!.id).not.toBe(before[0]!.id);
    expect(after[0]!.points[0]!.image[0]).toBeCloseTo(moved[0]!.image[0], 6);

    // Replacing an anchor that is not there adds nothing; a refused set of marks keeps the old one.
    const missing = await fieldRoute.POST(
      req("POST", { t: 1, field: "wfdf", points: moved, replaces: "00000000-0000-4000-8000-000000000000" }),
      params(),
    );
    expect(missing.status).toBe(404);
    const refused = await fieldRoute.POST(req("POST", { t: 1, field: "wfdf", points: moved.slice(0, 2), replaces: after[0]!.id }), params());
    expect(refused.status).toBe(400);
    const kept = (await repo.listFieldAnchors((await repo.getTrackingRun(filmId))!.id)).filter((a) => !a.proposed);
    expect(kept.map((a) => a.id)).toEqual([after[0]!.id]);
  });
});

describe("venue matching", () => {
  it("packs just the requested rings alongside mappings, with no names guessed or proposed anchors used", async () => {
    await proposalsRoute.POST(req("POST", doc([proposal(1)])), params());
    const read = (query: string) => mappingsRoute.GET(req("GET", undefined, query), params());
    const ordinary = await (await read("?from=1&to=3")).json();
    expect(ordinary.overlay).toBeUndefined();
    const { runId, overlay, ...live } = await (await read("?from=1&to=3&rings=1")).json();
    expect(live).toEqual(ordinary);
    expect(live.anchors).toEqual([]);
    expect(runId).toBe((await repo.getTrackingRun(filmId))!.id);
    const frames = unpackOverlayFrames(overlay);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.map((f) => Math.round(f.t * 1000) / 1000)).toEqual(live.t);
    expect(frames.flatMap((f) => f.boxes).every((b) => !b.suggestion)).toBe(true);
    expect((await read("?from=0&to=31&rings=1")).status).toBe(400);
  });

  it("keeps proposals out of the mapping until the coach accepts them", async () => {
    const res = await proposalsRoute.POST(req("POST", doc([proposal(1), proposal(5, 0.35)])), params());
    expect(res.status).toBe(200);
    const anchors = await anchorsOf(res);
    expect(anchors.map((a) => [a.proposed, a.match?.venue, a.points.length])).toEqual([
      [true, "Home field", 0],
      [true, "Home field", 0],
    ]);
    const run = (await repo.getTrackingRun(filmId))!;
    const unmapped = await loadFieldWindow(repo, run, 0.9, 1.1);
    expect(unmapped.mappings.every((m) => m === null)).toBe(true);

    // Its own lines can be checked on its frame before accepting.
    const view = (await (await viewRoute.GET(req("GET", undefined, `?at=1&anchor=${anchors[0]!.id}`), params())).json()) as {
      mapped: boolean;
      lines: unknown[];
    };
    expect(view.mapped).toBe(true);
    expect(view.lines.length).toBeGreaterThan(0);

    const accepted = await anchorsOf(await proposalsRoute.PUT(req("PUT", { ids: [anchors[0]!.id], accept: true }), params()));
    expect(accepted.map((a) => a.proposed ?? false)).toEqual([false, true]);
    const mapped = await loadFieldWindow(repo, run, 0.9, 1.1);
    expect(mapped.mappings.some((m) => m?.anchorId === anchors[0]!.id)).toBe(true);

    const left = await anchorsOf(await proposalsRoute.PUT(req("PUT", { ids: [anchors[1]!.id], accept: false }), params()));
    expect(left.map((a) => a.id)).toEqual([anchors[0]!.id]);
  });

  it("lists the unmapped stretches, with the proposals waiting in them", async () => {
    type Coverage = { mappedShare: number; gaps: { start: number; end: number; proposed: boolean }[] };
    const gaps = async () => (await (await gapsRoute.GET(req("GET"), params())).json()) as Coverage;
    const anchors = await anchorsOf(await proposalsRoute.POST(req("POST", doc([proposal(1)])), params()));
    const before = await gaps();
    expect(before.mappedShare).toBe(0);
    expect(before.gaps.length).toBeGreaterThan(0);
    expect(before.gaps.some((g) => g.proposed && g.start <= 1 && g.end >= 1)).toBe(true);

    await proposalsRoute.PUT(req("PUT", { ids: [anchors[0]!.id], accept: true }), params());
    const after = await gaps();
    expect(after.mappedShare).toBeGreaterThan(0);
    expect(after.gaps.some((g) => g.start <= 1 && g.end >= 1)).toBe(false);

    // The same mapping, frame by frame, for drawing the lines while the video plays.
    const live = (await (await mappingsRoute.GET(req("GET", undefined, "?from=0&to=3"), params())).json()) as {
      t: number[];
      h: (number[] | null)[];
      a: number[];
      anchors: { id: string }[];
    };
    expect(live.anchors.map((a) => a.id)).toEqual([anchors[0]!.id]);
    const k = live.t.findIndex((t) => Math.abs(t - 1) < 0.1);
    expect(live.h[k]).toHaveLength(9);
    expect(live.a[k]).toBe(0);
    expect((await mappingsRoute.GET(req("GET", undefined, "?from=0&to=100"), params())).status).toBe(400);
  });

  it("replaces unanswered proposals on a new upload and refuses another video's", async () => {
    await proposalsRoute.POST(req("POST", doc([proposal(1), proposal(5)])), params());
    const again = await anchorsOf(await proposalsRoute.POST(req("POST", doc([proposal(7)])), params()));
    expect(again.map((a) => a.t)).toEqual([7]);
    const wrong = await proposalsRoute.POST(req("POST", doc([proposal(1)], "0".repeat(64))), params());
    expect(wrong.status).toBe(422);
  });

  it("keeps anchors and proposals when the same video is uploaded again, and drops them for another", async () => {
    const run = (await repo.getTrackingRun(filmId))!;
    await repo.addFieldAnchor(run.id, { t: 3, field: "wfdf", points: [], size: null, traces: null, homography: TOP_DOWN });
    await proposalsRoute.POST(req("POST", doc([proposal(4)])), params());
    const reupload = async (sha: string) => {
      const header = structuredClone(HEADER);
      header.chunks.items = header.chunks.items.slice(0, 1);
      header.video.sha256 = sha;
      const data = readFileSync(new URL("0000.json.gz", DIR));
      return repo.saveTrackingRun(filmId, await prepareRun({ header: async () => header, chunk: async () => data }));
    };
    const again = await reupload(HEADER.video.sha256);
    expect((await repo.listFieldAnchors(again.id)).map((a) => [a.t, a.proposed ?? false])).toEqual([
      [3, false],
      [4, true],
    ]);
    const other = await reupload("f".repeat(64));
    expect(await repo.listFieldAnchors(other.id)).toEqual([]);
  });

  it("exports an accepted anchor for tracker venue-save, never a proposal", async () => {
    const [a] = await anchorsOf(await proposalsRoute.POST(req("POST", doc([proposal(2)])), params()));
    expect((await venueRoute.GET(req("GET", undefined, `?anchor=${a!.id}`), params())).status).toBe(404);
    await proposalsRoute.PUT(req("PUT", { ids: [a!.id], accept: true }), params());
    const res = await venueRoute.GET(req("GET", undefined, `?anchor=${a!.id}`), params());
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(await res.json()).toMatchObject({
      kind: "film-room-anchor",
      field: "wfdf",
      length: 100,
      width: 37,
      homography: TOP_DOWN,
      t: 2,
      videoSha256: HEADER.video.sha256,
    });
  });
});
