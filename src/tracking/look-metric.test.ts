import { describe, expect, it } from "vitest";
import type { TrackEnds, TrackLabel } from "./labels";
import { DEFAULT_LINKS } from "./links";
import { DEFAULT_LOOK_METRIC, evaluateLooks, fitTransform, learnLooks, lookSamples, shotAt, symmetricEigen } from "./look-metric";

/** A seeded uniform generator, so the synthetic looks are the same on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
}

/**
 * Players told apart by small differences in dims 0-3, while dims 4-15 swing a lot with each shot's light
 * (the same for everyone in a shot, plus noise): Euclidean distance mostly measures the light.
 */
function film(players = 8, shots = 6, seed = 1) {
  const r = rng(seed);
  const ids = Array.from({ length: players }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`.slice(-36));
  const base = ids.map(() => Array.from({ length: 16 }, (_, j) => (j < 4 ? gauss(r) : 0)));
  const tracks: TrackEnds[] = [];
  const labels: TrackLabel[] = [];
  const sceneCuts = Array.from({ length: shots - 1 }, (_, k) => (k + 1) * 60);
  let trackId = 1;
  for (let shot = 0; shot < shots; shot++) {
    const light = Array.from({ length: 16 }, (_, j) => (j < 4 ? 0 : 3 * gauss(r)));
    ids.forEach((playerId, p) => {
      const look = base[p]!.map((v, j) => v + light[j]! + (j < 4 ? 0.25 : 1.2) * gauss(r));
      const firstT = shot * 60 + 5;
      const lastT = firstT + 40;
      tracks.push({ trackId, firstT, lastT, firstBox: [0, 0, 0.1, 0.1], lastBox: [0, 0, 0.1, 0.1], team: null, look });
      labels.push({ id: `l${trackId}`, trackId, playerId, startT: firstT, endT: lastT });
      trackId++;
    });
  }
  return { tracks, labels, sceneCuts };
}

describe("look metric", () => {
  it("finds the shot a time is in", () => {
    expect(shotAt([10, 20], 5)).toBe(0);
    expect(shotAt([10, 20], 10)).toBe(1);
    expect(shotAt([10, 20], 25)).toBe(2);
  });

  it("decomposes a symmetric matrix", () => {
    const a = [
      [4, 1, 0],
      [1, 3, 1],
      [0, 1, 2],
    ];
    const { values, vectors } = symmetricEigen(a);
    for (let k = 0; k < 3; k++) {
      for (let i = 0; i < 3; i++) {
        const av = a[i]!.reduce((s, v, j) => s + v * vectors[j]![k]!, 0);
        expect(av).toBeCloseTo(values[k]! * vectors[i]![k]!, 8);
      }
    }
  });

  it("learns from the coach's names when the light swamps the raw looks", () => {
    const { tracks, labels, sceneCuts } = film();
    const out = learnLooks(tracks, labels, sceneCuts);
    expect(out.baseline!.queries).toBeGreaterThanOrEqual(40);
    expect(out.used).toBe(true);
    expect(out.learned!.hits).toBeGreaterThan(out.baseline!.hits);
    // Distances are re-modelled in the new units, the same player closer than two different ones.
    expect(out.params.lookSame.mean).toBeLessThan(out.params.lookDiff.mean);
    expect(out.params.endLookMaxDistance).toBeGreaterThan(Math.exp(out.params.lookSame.mean));
    expect(out.tracks[0]!.look).not.toEqual(tracks[0]!.look);
  });

  it("leaves everything alone with too few names", () => {
    const { tracks, labels, sceneCuts } = film(3, 3);
    const out = learnLooks(tracks, labels, sceneCuts);
    expect(out.used).toBe(false);
    expect(out.tracks).toBe(tracks);
    expect(out.params).toBe(DEFAULT_LINKS);
  });

  it("keeps the raw looks when they already tell players apart", () => {
    // No light swing: Euclidean is already right nearly every time, so there is nothing to gain.
    const r = rng(7);
    const { tracks, labels, sceneCuts } = film();
    const ids = [...new Set(labels.map((l) => l.playerId))];
    const base = new Map(ids.map((id) => [id, Array.from({ length: 16 }, () => 3 * gauss(r))]));
    const clean = tracks.map((t) => {
      const p = labels.find((l) => l.trackId === t.trackId)!.playerId;
      return { ...t, look: base.get(p)!.map((v) => v + 0.3 * gauss(r)) };
    });
    const out = learnLooks(clean, labels, sceneCuts);
    expect(out.baseline!.hits).toBe(out.baseline!.queries);
    expect(out.used).toBe(false);
  });

  it("scores held-out shots against looks from the other shots only", () => {
    const { tracks, labels, sceneCuts } = film(4, 2);
    const samples = lookSamples(tracks, labels, sceneCuts);
    expect(samples).toHaveLength(8);
    const e = evaluateLooks(samples, () => null);
    expect(e.queries).toBe(8);
    expect(fitTransform(samples.slice(0, 3))).toBeNull();
  });
});

describe("fitTransform with lda", () => {
  it("stretches the looks apart along the way two players differ, and leaves the app's whitening alone without it", () => {
    const samples = [
      ...[0, 1, 2].map((k) => ({ playerId: "a", shot: k, look: [0 + k * 0.1, 0, k * 0.05] })),
      ...[0, 1, 2].map((k) => ({ playerId: "b", shot: k, look: [1 + k * 0.1, 0.02 * k, 0] })),
      ...[0, 1, 2].map((k) => ({ playerId: "c", shot: k, look: [0.5, 1 + k * 0.1, 0.03 * k] })),
      ...[0, 1, 2].map((k) => ({ playerId: "d", shot: k, look: [0.2 * k, 0.5, 1] })),
    ];
    const plain = fitTransform(samples, { ...DEFAULT_LOOK_METRIC, minPlayers: 2 })!;
    expect(fitTransform(samples, { ...DEFAULT_LOOK_METRIC, minPlayers: 2, lda: null })).toEqual(plain);
    const stretched = fitTransform(samples, { ...DEFAULT_LOOK_METRIC, minPlayers: 2, lda: 0.5 })!;
    expect(stretched).not.toEqual(plain);
    expect(stretched.flat().every(Number.isFinite)).toBe(true);
  });
});
