import { describe, expect, it } from "vitest";
import { draftResult } from "@/components/check-frame";
import { boxFromCorners, trainingLabels } from "./detector-checks";

describe("detector checks", () => {
  it("turns a drag into a box inside the picture, and ignores a click", () => {
    expect(boxFromCorners([0.5, 0.6], [0.4, 0.5])).toEqual([0.4, 0.5, expect.closeTo(0.1), expect.closeTo(0.1)]);
    expect(boxFromCorners([0.95, 0.5], [1.2, 0.6])).toEqual([0.95, 0.5, expect.closeTo(0.05), expect.closeTo(0.1)]);
    expect(boxFromCorners([0.5, 0.5], [0.501, 0.5])).toBeNull();
  });

  it("saves the kept and added boxes, counting both", () => {
    const b = (x: number): [number, number, number, number] => [x, 0.5, 0.02, 0.05];
    const r = draftResult({ t: 10, tracker: [{ box: b(0.1), removed: false }, { box: b(0.2), removed: true }], added: [b(0.3)] });
    expect(r).toEqual({ t: 10, boxes: [b(0.1), b(0.3)], added: 1, removed: 1 });
  });

  it("writes the labels on the tracked video's clock", () => {
    const labels = trainingLabels("abc", { width: 1920, height: 1080, durationSec: 100 }, [{ id: "1", t: 12.5, boxes: [], added: 0, removed: 0 }], 2);
    expect(labels).toMatchObject({ format: "film-room-detector-labels", version: 1, youtubeId: "abc", frames: [{ t: 10.5, boxes: [] }] });
  });
});
