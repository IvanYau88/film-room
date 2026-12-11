import { describe, expect, it } from "vitest";
import type { OverlayBox } from "@/tracking/types";
import { boxesInArea } from "./tracking-overlay";

const box = (trackId: number, cx: number, cy: number, playerId: string | null = null): OverlayBox => ({
  trackId,
  box: [cx - 0.01, cy - 0.03, 0.02, 0.06],
  interp: false,
  playerId,
  suggestion: null,
  team: null,
  opponent: false,
});

describe("boxesInArea", () => {
  it("picks the unnamed people whose box centre is inside the dragged area, dragged either way", () => {
    const boxes = [box(1, 0.5, 0.3), box(2, 0.52, 0.32, "joel"), box(3, 0.8, 0.6), box(4, 0.55, 0.35)];
    expect(boxesInArea(boxes, [0.45, 0.25, 0.6, 0.4]).map((b) => b.trackId)).toEqual([1, 4]);
    expect(boxesInArea(boxes, [0.6, 0.4, 0.45, 0.25]).map((b) => b.trackId)).toEqual([1, 4]);
  });
});
