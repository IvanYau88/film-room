import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { labelAt, type TrackLabel } from "./labels";
import type { TrackingDiscFlight } from "./schema";
import { discAt, resolveThrows, throwDraft, type ThrowerPick } from "./throws";

// Invariants of throws (docs/invariants.md): only a name the coach gave (on the track, at that moment, or picked
// from the roster) ends up on a throw, a track hidden as "Not a player" never throws or catches, and the next
// throw's thrower is only ever offered as the receiver.

const TRACKS = [1, 2, 3, 4, 5];
const PLAYERS = ["p1", "p2", "p3"];
const sec = fc.integer({ min: 0, max: 600 }).map((v) => v / 10);
const xy = fc.tuple(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 })).map(([x, y]) => [x / 100, y / 100] as [number, number]);

const world = fc
  .record({
    flights: fc.array(
      fc.record({
        start: sec,
        len: fc.integer({ min: 0, max: 40 }).map((v) => v / 10),
        points: fc.array(xy, { minLength: 2, maxLength: 6 }),
        thrower: fc.option(fc.constantFrom(...TRACKS)),
        receiver: fc.option(fc.constantFrom(...TRACKS)),
        candidates: fc.option(fc.uniqueArray(fc.constantFrom(...TRACKS), { maxLength: 3 })),
        release: fc.option(fc.integer({ min: 0, max: 20 }).map((v) => v / 10)),
        pick: fc.option(fc.oneof(fc.constantFrom<ThrowerPick>(...TRACKS), fc.constantFrom(...PLAYERS).map((playerId): ThrowerPick => ({ playerId })))),
        receiverPick: fc.option(fc.option(fc.constantFrom(...PLAYERS)), { nil: undefined }),
      }),
      { maxLength: 8 },
    ),
    labels: fc.array(fc.record({ trackId: fc.constantFrom(...TRACKS), playerId: fc.constantFrom(...PLAYERS), a: sec, b: sec }), { maxLength: 6 }),
    hidden: fc.subarray(TRACKS),
    offset: fc.integer({ min: -3000, max: 3000 }).map((v) => v / 10),
  })
  .map(({ flights: raw, labels: rawLabels, hidden, offset }) => {
    const flights: TrackingDiscFlight[] = raw.map((f, k) => {
      const first = f.start;
      const last = f.start + f.len;
      const candidates = f.candidates?.map((track_id, j) => ({ track_id, p: 0.9 - 0.2 * j }));
      return {
        flight_id: k + 1,
        first_t: first,
        last_t: last,
        points: f.points.map((p, j) => ({ t: first + ((last - first) * j) / (f.points.length - 1), xy: p })),
        speed: 1,
        // The tracker's first candidate is its thrower, when it ranked them.
        thrower_track_id: candidates?.[0]?.track_id ?? f.thrower,
        receiver_track_id: f.receiver,
        ...(candidates ? { thrower_candidates: candidates } : {}),
        ...(f.release !== null ? { release: { t: Math.max(0, first - f.release), xy: f.points[0]! } } : {}),
        estimate: true as const,
      };
    });
    const picks: Record<string, ThrowerPick> = {};
    const receiverPicks: Record<string, string | null> = {};
    raw.forEach((f, k) => {
      if (f.pick !== null) picks[String(k + 1)] = f.pick;
      if (f.receiverPick !== undefined) receiverPicks[String(k + 1)] = f.receiverPick;
    });
    const labels: TrackLabel[] = rawLabels.map((l, k) => ({ id: `l${k}`, trackId: l.trackId, playerId: l.playerId, startT: Math.min(l.a, l.b), endT: Math.max(l.a, l.b) }));
    return { flights, labels, hidden, offset, picks, receiverPicks };
  });

describe("resolveThrows", () => {
  it("puts on a throw only names the coach gave, and never a hidden track", () => {
    fc.assert(
      fc.property(world, ({ flights, labels, hidden, offset, picks, receiverPicks }) => {
        const throws = resolveThrows(flights, offset, labels, picks, hidden, receiverPicks);
        expect(throws.map((t) => t.flightId).sort((a, b) => a - b)).toEqual(flights.map((f) => f.flight_id));
        for (const [k, t] of throws.entries()) {
          if (k > 0) expect(t.startSec).toBeGreaterThanOrEqual(throws[k - 1]!.startSec);
          const f = flights.find((x) => x.flight_id === t.flightId)!;
          expect(t.startSec).toBe(f.first_t + offset);
          const throwT = f.release?.t ?? f.first_t;
          const pick = picks[String(t.flightId)];
          // The thrower: the coach's roster pick, else a track's name at the release, and only from the coach.
          if (t.thrower.trackId !== null) expect(hidden).not.toContain(t.thrower.trackId);
          for (const c of t.throwerCandidates) {
            expect(hidden).not.toContain(c.trackId);
            expect(c.playerId).toBe(labelAt(labels, c.trackId, throwT)?.playerId ?? null);
          }
          if (typeof pick === "object") expect(t.thrower).toEqual({ trackId: null, playerId: pick.playerId });
          else expect(t.thrower.playerId).toBe(t.thrower.trackId === null ? null : (labelAt(labels, t.thrower.trackId, throwT)?.playerId ?? null));
          const validPick = typeof pick === "number" && !hidden.includes(pick) && (f.thrower_candidates ?? []).some((c) => c.track_id === pick);
          expect(t.throwerPicked).toBe(validPick || typeof pick === "object");
          if (validPick) expect(t.thrower.trackId).toBe(pick);
          // The receiver: the coach's pick (null: nobody caught it), else the nearest box's name at the catch.
          const key = String(t.flightId);
          if (key in receiverPicks) {
            expect(t.receiver).toEqual({ trackId: null, playerId: receiverPicks[key] });
            expect(t.incomplete).toBe(receiverPicks[key] === null);
          } else {
            expect(t.incomplete).toBe(false);
            if (t.receiver.trackId !== null) expect(hidden).not.toContain(t.receiver.trackId);
            expect(t.receiver.playerId).toBe(t.receiver.trackId === null ? null : (labelAt(labels, t.receiver.trackId, f.last_t)?.playerId ?? null));
          }
          if (t.incomplete) expect(t.nextThrower).toBeNull();
        }
      }),
      { numRuns: 500 },
    );
  });

  const duration = fc.option(fc.integer({ min: 1, max: 1200 }).map((v) => v / 10), { nil: undefined });
  const names = new Map([["p1", "Zed"], ["p2", "Zed 2"]]);

  it("drafts a clip naming only the throw's own named players, starting at 0 or later and ending inside the film", () => {
    fc.assert(
      fc.property(world, duration, ({ flights, labels, hidden, offset, picks, receiverPicks }, d) => {
        for (const t of resolveThrows(flights, offset, labels, picks, hidden, receiverPicks)) {
          const draft = throwDraft(t, names, d);
          if (!draft) continue;
          for (const p of draft.playerIds) {
            expect(names.has(p)).toBe(true);
            expect([t.thrower.playerId, t.receiver.playerId]).toContain(p);
          }
          expect(draft.startSec).toBeGreaterThanOrEqual(0);
          if (d !== undefined) expect(draft.endSec).toBeLessThanOrEqual(d);
        }
      }),
      { numRuns: 300 },
    );
  });

  // COUNTEREXAMPLE. A throw's draft is stored as a clip as it is (`draftThrows` in the repo calls `createClip`
  // directly), not through `clampRange` as the clip routes are, and `throwDraft` cuts its start at 0 and its end
  // at the film's end separately. A throw outside the YouTube video, which a tracked file longer than the upload
  // has, drafts a clip that ends before it starts. Minimal: a 60 s video, a throw from 70 s to 71 s between two
  // named players: the clip is 68 s to 60 s (and a throw at -1.6 s, with the file starting before the video,
  // gives 0 s to -0.1 s).
  it.fails("drafts a clip that never ends before it starts", () => {
    const minimal = (() => {
      const flight: TrackingDiscFlight = {
        flight_id: 1,
        first_t: 70,
        last_t: 71,
        points: [
          { t: 70, xy: [0.2, 0.5] },
          { t: 71, xy: [0.6, 0.5] },
        ],
        speed: 1,
        thrower_track_id: 1,
        receiver_track_id: 2,
        estimate: true,
      };
      const labels: TrackLabel[] = [
        { id: "a", trackId: 1, playerId: "p1", startT: 0, endT: 80 },
        { id: "b", trackId: 2, playerId: "p2", startT: 0, endT: 80 },
      ];
      return { flights: [flight], labels, hidden: [] as number[], offset: 0, picks: {}, receiverPicks: {} };
    })();
    fc.assert(
      fc.property(world, duration, ({ flights, labels, hidden, offset, picks, receiverPicks }, d) => {
        for (const t of resolveThrows(flights, offset, labels, picks, hidden, receiverPicks)) {
          const draft = throwDraft(t, names, d);
          if (draft) expect(draft.endSec).toBeGreaterThanOrEqual(draft.startSec);
        }
      }),
      { examples: [[minimal, 60]], numRuns: 300 },
    );
  });
});

describe("discAt", () => {
  it("puts the disc on its path: between two of the flight's points, never outside them", () => {
    fc.assert(
      fc.property(world, sec, ({ flights, labels, hidden, offset }, at) => {
        const throws = resolveThrows(flights, offset, labels, {}, hidden);
        const d = discAt(throws, at + offset);
        if (!d) return;
        const pts = throws.find((t) => t.flightId === d.flightId)!.points.map((p) => p.xy);
        const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
        expect(d.xy[0]).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-12);
        expect(d.xy[0]).toBeLessThanOrEqual(Math.max(...xs) + 1e-12);
        expect(d.xy[1]).toBeGreaterThanOrEqual(Math.min(...ys) - 1e-12);
        expect(d.xy[1]).toBeLessThanOrEqual(Math.max(...ys) + 1e-12);
        expect(d.trail.at(-1)).toEqual(d.xy);
      }),
      { numRuns: 300 },
    );
  });
});
