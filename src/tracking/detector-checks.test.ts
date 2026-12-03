import { describe, expect, it } from "vitest";
import { carriedUnsure, clickBox, draftResult, sweepRemove } from "@/components/check-frame";
import { boxFromCorners, hiddenReasons, suggestCheckFrames, trainingLabels, type SuggestTrack } from "./detector-checks";

describe("detector checks", () => {
  it("turns a drag into a box inside the picture, and ignores a click", () => {
    expect(boxFromCorners([0.5, 0.6], [0.4, 0.5])).toEqual([0.4, 0.5, expect.closeTo(0.1), expect.closeTo(0.1)]);
    expect(boxFromCorners([0.95, 0.5], [1.2, 0.6])).toEqual([0.95, 0.5, expect.closeTo(0.05), expect.closeTo(0.1)]);
    expect(boxFromCorners([0.5, 0.5], [0.501, 0.5])).toBeNull();
  });

  it("saves the kept and added boxes, counting both", () => {
    const b = (x: number): [number, number, number, number] => [x, 0.5, 0.02, 0.05];
    const r = draftResult({
      t: 10,
      tracker: [
        { box: b(0.1), removed: false },
        { box: b(0.2), removed: true },
        { box: b(0.4), removed: false, unsure: true },
      ],
      added: [b(0.3)],
      unsure: [b(0.9)],
    });
    expect(r).toEqual({ t: 10, boxes: [b(0.1), b(0.3)], unsure: [b(0.4), b(0.9)], added: 1, removed: 1 });
  });

  it("a click toggles not a person, a Shift+click unsure, never both", () => {
    const x = { removed: false };
    expect(clickBox(x, false)).toEqual({ removed: true, unsure: false });
    expect(clickBox(x, true)).toEqual({ removed: false, unsure: true });
    expect(clickBox({ removed: true }, true)).toEqual({ removed: false, unsure: true });
    expect(clickBox({ removed: false, unsure: true }, false)).toEqual({ removed: true, unsure: false });
  });

  it("a right-drag sweep removes every box centred in it", () => {
    const b = (x: number): [number, number, number, number] => [x, 0.5, 0.02, 0.05];
    const d = sweepRemove(
      { t: 1, tracker: [{ box: b(0.1), removed: false }, { box: b(0.5), removed: false }], added: [b(0.12), b(0.6)] },
      [0.05, 0.4, 0.1, 0.3],
    );
    expect(d.tracker.map((x) => x.removed)).toEqual([true, false]);
    expect(d.added).toEqual([b(0.6)]);
    // A right click on a box removes just that box.
    const one = sweepRemove({ t: 1, tracker: [{ box: b(0.5), removed: false }], added: [] }, [0.51, 0.52, 0, 0]);
    expect(one.tracker[0]!.removed).toBe(true);
  });

  it("carries a nearby check's big unsure areas, not its single unsure boxes", () => {
    const person: [number, number, number, number] = [0.5, 0.5, 0.01, 0.03];
    const background: [number, number, number, number] = [0, 0, 1, 0.15];
    const carry = { id: "1", t: 5, boxes: [person], unsure: [background, [0.7, 0.1, 0.01, 0.02] as [number, number, number, number]], added: 0, removed: 0 };
    expect(carriedUnsure(carry, [person])).toEqual([background]);
    expect(carriedUnsure(undefined, [person])).toEqual([]);
  });

  it("writes the labels on the tracked video's clock", () => {
    const labels = trainingLabels(
      "abc",
      { width: 1920, height: 1080, durationSec: 100 },
      [
        { id: "1", t: 12.5, boxes: [], unsure: [[0.1, 0.1, 0.01, 0.02]], added: 0, removed: 0 },
        { id: "2", t: 52, boxes: [], unsure: [], added: 0, removed: 0 },
      ],
      2,
      [30, 45],
    );
    expect(labels).toMatchObject({
      format: "film-room-detector-labels",
      version: 1,
      youtubeId: "abc",
      frames: [
        { t: 10.5, shot: 0, boxes: [], unsure: [[0.1, 0.1, 0.01, 0.02]] },
        { t: 50, shot: 2, boxes: [], unsure: [] },
      ],
    });
  });
});

describe("suggestCheckFrames", () => {
  const mid: [number, number, number, number] = [0.5, 0.5, 0.02, 0.05];
  const edge: [number, number, number, number] = [0.99, 0.5, 0.01, 0.05];
  const track = (trackId: number, firstT: number, lastT: number, firstBox = mid, lastBox = mid): SuggestTrack => ({
    trackId,
    firstT,
    lastT,
    firstBox,
    lastBox,
  });

  it("picks the moments with the most tracks starting, ending or flickering mid-shot, spread out", () => {
    const tracks = [
      track(1, 0, 20), // ends mid-shot at 20
      track(2, 20.5, 50), // starts at 20.5, right after: a lost player
      track(3, 21, 21.5), // a flicker at 21
      track(4, 35, 40, edge, edge), // walks in and out at the edge: not a sign
      track(5, 59.5, 80), // starts at the cut at 60
      track(6, 70, 90), // starts at 70
      track(7, 5, 6), // flicker, hidden
    ];
    const picked = suggestCheckFrames(tracks, [60], [0, 100], new Set([7]), []);
    // 20.5 has the end at 20 and the flicker at 21.25 within a second; 20 and 21.25 are then too close to pick.
    expect(picked[0]).toMatchObject({ t: 20.5, signals: 3 });
    expect(picked.map((p) => p.t)).toEqual([20.5, 50, 70, 80, 90]);
  });

  it("caps each shot, keeps away from checked frames and leaves out what include refuses", () => {
    const tracks = Array.from({ length: 10 }, (_, k) => track(k + 1, 5 + k * 5, 7.5 + k * 5));
    const all = suggestCheckFrames(tracks, [], [0, 100], new Set(), [], { perShot: 3 });
    expect(all).toHaveLength(3);
    expect(suggestCheckFrames(tracks, [], [0, 100], new Set(), [all[0]!.t], { perShot: 3 }).map((p) => p.t)).not.toContain(all[0]!.t);
    expect(suggestCheckFrames(tracks, [], [0, 100], new Set(), [], { include: (t) => t > 30 }).every((p) => p.t > 30)).toBe(true);
  });
});

describe("hiddenReasons", () => {
  it("marks tracks the overlay drops as hidden and those it flags off the field as not in play", () => {
    const all = [{ trackId: 1 }, { trackId: 2 }, { trackId: 3 }];
    const shown = [{ trackId: 1 }, { trackId: 3, offField: true }];
    expect([...hiddenReasons(all, shown)]).toEqual([
      [2, "hidden"],
      [3, "not-in-play"],
    ]);
  });

  it("marks nothing without an overlay frame to compare with", () => {
    expect(hiddenReasons([{ trackId: 1 }], null).size).toBe(0);
  });
});
