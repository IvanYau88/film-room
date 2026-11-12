import { describe, expect, it } from "vitest";
import { buildOverlayFrames, contentRect, frameAt } from "./overlay";

describe("buildOverlayFrames", () => {
  it("moves frames to YouTube time and attaches labels, suggestions and team estimates", () => {
    const frames = [
      {
        i: 30,
        t: 1,
        dets: [
          { track_id: 1, box: [0.1, 0.1, 0.01, 0.03] as [number, number, number, number], conf: 0.9 },
          { track_id: 2, box: [0.5, 0.5, 0.01, 0.03] as [number, number, number, number], conf: null, interp: true as const },
        ],
      },
    ];
    const labels = [{ id: "a", trackId: 1, playerId: "josh", startT: 0, endT: 5 }];
    const suggestions = new Map([[2, { playerId: "ryan", fromTrackId: 7, confidence: 0.95 }]]);
    const tracks = [
      { trackId: 1, firstT: 0, lastT: 5, firstBox: [0, 0, 0, 0], lastBox: [0, 0, 0, 0], team: "A" as const },
    ] as Parameters<typeof buildOverlayFrames>[4];
    const [f] = buildOverlayFrames(frames, -4.5, labels, suggestions, tracks);
    expect(f!.t).toBe(-3.5);
    expect(f!.boxes[0]).toMatchObject({ trackId: 1, playerId: "josh", suggestion: null, team: "A", interp: false });
    expect(f!.boxes[1]).toMatchObject({ trackId: 2, playerId: null, suggestion: { playerId: "ryan" }, team: null, interp: true });
  });

  it("leaves out tracks the coach marked as not a player", () => {
    const frames = [
      {
        i: 30,
        t: 1,
        dets: [
          { track_id: 1, box: [0.1, 0.1, 0.01, 0.03] as [number, number, number, number], conf: 0.9 },
          { track_id: 2, box: [0.5, 0.5, 0.01, 0.03] as [number, number, number, number], conf: 0.9 },
        ],
      },
    ];
    const [f] = buildOverlayFrames(frames, 0, [], new Map(), [], [2]);
    expect(f!.boxes.map((b) => b.trackId)).toEqual([1]);
  });
});

describe("frameAt", () => {
  const frames = [0, 0.067, 0.133].map((t) => ({ t, boxes: [] }));
  it("picks the nearest frame within the gap", () => {
    expect(frameAt(frames, 0.07, 0.05)?.t).toBe(0.067);
    expect(frameAt(frames, 0.5, 0.05)).toBeNull();
    expect(frameAt([], 0, 1)).toBeNull();
  });
});

describe("contentRect", () => {
  it("fills a 16:9 player with 16:9 footage and letterboxes or pillarboxes the rest", () => {
    expect(contentRect(1920, 1080)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    const portrait = contentRect(1080, 1920);
    expect(portrait.h).toBe(1);
    expect(portrait.w).toBeCloseTo(0.316, 3);
    expect(portrait.x).toBeCloseTo((1 - portrait.w) / 2);
    const wide = contentRect(2400, 1000);
    expect(wide.w).toBe(1);
    expect(wide.y).toBeGreaterThan(0);
  });
});
