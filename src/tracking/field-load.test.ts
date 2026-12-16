import { describe, expect, it, vi } from "vitest";
import type { Repo } from "@/db/repo";
import { apply, FIELDS, invert, landmarkAt, type FieldAnchor, type LandmarkId, type Mat3 } from "./field";
import { IN_PLAY_CONTEXT_SEC, loadFieldWindow, loadInPlay, projectFieldLines, windowField } from "./field-load";
import type { TrackingFrame } from "./schema";
import type { TrackingRunInfo } from "./types";

const FIELD_TO_IMAGE: Mat3 = [0.006, 0.004, 0.2, -0.0005, 0.012, 0.25, 0.0004, 0.006, 1];
const CORNERS: LandmarkId[] = ["A-goal-1", "A-goal-2", "B-goal-1", "B-goal-2"];

const anchor = (id: string, t: number, field: "wfdf" | "usau" = "wfdf"): FieldAnchor => ({
  id,
  t,
  field,
  points: CORNERS.map((landmark) => ({ landmark, image: apply(FIELD_TO_IMAGE, landmarkAt(FIELDS[field], landmark))! })),
});

const frames: TrackingFrame[] = Array.from({ length: 300 }, (_, k) => ({ i: k, t: k / 15, dets: [], cam: k ? [1, 0, 0, 0, 1, 0, 0, 0] : null }));

function fakeRepo(anchors: FieldAnchor[]): Repo {
  return {
    listFieldAnchors: async () => anchors,
    trackingFrames: async (_run: string, from: number, to: number) => frames.filter((f) => f.t >= from && f.t <= to),
  } as unknown as Repo;
}

const run = { id: "run", sceneCuts: [10], cameraMotion: true } as TrackingRunInfo;

describe("loadFieldWindow", () => {
  it("reads just the requested frames for rings until an anchor is accepted", async () => {
    const repo = fakeRepo([{ ...anchor("trial", 1), proposed: true }]);
    const read = vi.spyOn(repo, "trackingFrames");
    const w = await loadFieldWindow(repo, run, 5, 8, IN_PLAY_CONTEXT_SEC);
    expect(read).toHaveBeenCalledExactlyOnceWith(run.id, 5, 8);
    expect(w.anchors).toEqual([]);
    expect(w.mappings.every((m) => m === null)).toBe(true);
    expect(w.frames).toEqual(frames.filter((f) => f.t >= 5 && f.t <= 8));
  });

  it("uses a single read for both the overlay and the mapped sideline check", async () => {
    const repo = fakeRepo([anchor("a", 1)]);
    const read = vi.spyOn(repo, "trackingFrames");
    const list = vi.spyOn(repo, "listFieldAnchors");
    const view = await loadInPlay(repo, run, 5, 8, new Set());
    expect(read).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(view.frames).toEqual(frames.filter((f) => f.t >= 5 && f.t <= 8));
    expect(view.inPlay?.has(5)).toBe(true);
    expect(view.inPlay?.has(1)).toBe(false);
  });

  it("reaches into the window from an anchor outside it, and not across a cut", async () => {
    const w = await loadFieldWindow(fakeRepo([anchor("a", 1)]), run, 5, 15);
    expect(w.frames[0]!.t).toBeGreaterThanOrEqual(5);
    expect(w.frames.at(-1)!.t).toBeLessThanOrEqual(15);
    const before = w.mappings.filter((_, k) => w.frames[k]!.t < 10);
    const after = w.mappings.filter((_, k) => w.frames[k]!.t >= 10);
    expect(before.every((m) => m?.anchorId === "a")).toBe(true);
    expect(after.every((m) => m === null)).toBe(true);
  });

  it("picks the field the window was anchored on", async () => {
    const w = await loadFieldWindow(fakeRepo([anchor("u", 12, "usau")]), run, 11, 13);
    expect(windowField(w).id).toBe("usau");
  });
});

describe("projectFieldLines", () => {
  it("draws the goal lines where they are in the picture", () => {
    const mapping = { homography: invert(FIELD_TO_IMAGE)!, anchorId: "a", carrySec: 0 };
    const lines = projectFieldLines(mapping, FIELDS.wfdf);
    expect(lines.length).toBeGreaterThan(20);
    const goal = apply(FIELD_TO_IMAGE, [18, 10])!;
    const nearest = Math.min(...lines.flatMap(([a, b]) => [a, b]).map((p) => Math.hypot(p[0] - goal[0], p[1] - goal[1])));
    expect(nearest).toBeLessThan(0.05);
  });
});
