import { describe, expect, it } from "vitest";
import { boxesAt, buildOverlayFrames, contentRect, frameAt, packOverlayFrames, unpackOverlayFrames } from "./overlay";
import type { OverlayFrame } from "./types";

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

  it("keeps opponents on the overlay, marked and never offered a name", () => {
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
    const suggestions = new Map([
      [1, { playerId: "ryan", fromTrackId: 7, confidence: 0.95 }],
      [2, { playerId: "josh", fromTrackId: 8, confidence: 0.95 }],
    ]);
    const [f] = buildOverlayFrames(frames, 0, [], suggestions, [], [], [2]);
    expect(f!.boxes[0]).toMatchObject({ trackId: 1, opponent: false, suggestion: { playerId: "ryan" } });
    expect(f!.boxes[1]).toMatchObject({ trackId: 2, opponent: true, suggestion: null });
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

describe("boxesAt", () => {
  const box = (trackId: number, x: number) => ({
    trackId,
    box: [x, 0.5, 0.02, 0.05] as [number, number, number, number],
    interp: false,
    playerId: null,
    suggestion: null,
    team: null,
    opponent: false,
  });
  const frames = [
    { t: 10, boxes: [box(1, 0.1), box(2, 0.5)] },
    { t: 10.2, boxes: [box(1, 0.2), box(3, 0.9)] },
  ];

  it("slides each box between the frames around t", () => {
    const f = boxesAt(frames, 10.05, 0.2)!;
    expect(f.boxes.map((b) => b.trackId)).toEqual([1, 2]);
    expect(f.boxes[0]!.box[0]).toBeCloseTo(0.125);
    // Past halfway, track 2 has ended and track 3 has started.
    expect(boxesAt(frames, 10.15, 0.2)!.boxes.map((b) => b.trackId)).toEqual([1, 3]);
  });

  it("holds the nearest frame at the edges and gives nothing in a gap", () => {
    expect(boxesAt(frames, 10, 0.2)!.boxes.map((b) => b.box[0])).toEqual([0.1, 0.5]);
    expect(boxesAt(frames, 10.3, 0.2)!.boxes.map((b) => b.box[0])).toEqual([0.2, 0.9]);
    expect(boxesAt(frames, 11, 0.2)).toBeNull();
    expect(boxesAt([], 10, 0.2)).toBeNull();
  });
});

describe("packOverlayFrames", () => {
  it("round-trips frames, sending what a track keeps on every frame once", () => {
    const suggestion = { playerId: "p2", fromTrackId: 4, confidence: 0.8 };
    const frames: OverlayFrame[] = [
      {
        t: 10,
        boxes: [
          { trackId: 1, box: [0.1, 0.2, 0.03, 0.06], interp: false, playerId: "p1", suggestion: null, team: "A", opponent: false },
          { trackId: 2, box: [0.5, 0.5, 0.03, 0.06], interp: true, playerId: null, suggestion, team: "B", opponent: false },
          { trackId: 3, box: [0.7, 0.5, 0.03, 0.06], interp: false, playerId: null, suggestion: null, team: null, opponent: true },
        ],
      },
      {
        t: 10.0667,
        boxes: [
          { trackId: 1, box: [0.10001, 0.2, 0.03, 0.06], interp: false, playerId: "p1", suggestion: null, team: "A", opponent: false },
          { trackId: 2, box: [0.5, 0.5, 0.03, 0.06], interp: false, playerId: "p3", suggestion: null, team: "B", opponent: false },
        ],
      },
    ];
    const packed = packOverlayFrames(frames);
    expect(packed.players).toEqual(["p1", "p3"]);
    expect(Object.keys(packed.tracks)).toEqual(["1", "2", "3"]);
    const back = unpackOverlayFrames(JSON.parse(JSON.stringify(packed)));
    expect(back[0]).toEqual(frames[0]);
    expect(back[1]!.boxes[0]!.box[0]).toBe(0.1);
    expect(back[1]!.boxes[1]).toEqual(frames[1]!.boxes[1]);
  });
});
