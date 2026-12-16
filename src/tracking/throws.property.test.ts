import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { possessionFromFlights } from "./cuts";
import type { TrackLabel } from "./labels";
import type { TrackingDiscFlight } from "./schema";
import { discAt, NEXT_THROW_MAX_SEC, resolveThrows, type ThrowerPick } from "./throws";

// Property tests for bugs fixed in throws: each states the rule the fix set, for any flights the tracker may send
// and any picks the coach may have made.

const trackId = fc.integer({ min: 0, max: 6 });
const unit = fc.double({ min: 0, max: 1, noNaN: true });

const flight = fc.record({
  // Tenths of a second after the flight before ends (before it, for a negative gap), so a next throw lands either
  // side of the 8 s limit often. Tenths, so two flights never start a rounding error apart.
  gap: fc.oneof(fc.integer({ min: -20, max: 120 }), fc.integer({ min: 74, max: 82 })),
  len: fc.integer({ min: 2, max: 40 }),
  // Sightings between the first and the last, in hundredths of the flight; none at all for a flight sent broken.
  between: fc.uniqueArray(fc.integer({ min: 1, max: 99 }), { maxLength: 6 }),
  xy: fc.array(fc.tuple(unit, unit, fc.boolean()), { minLength: 8, maxLength: 8 }),
  broken: fc.constantFrom(false, false, false, true),
  thrower: fc.option(trackId),
  receiver: fc.option(trackId),
  others: fc.option(fc.uniqueArray(trackId, { maxLength: 2 })),
  release: fc.option(fc.integer({ min: 0, max: 5 })),
});

const flights = fc.array(flight, { maxLength: 8 }).map((list) => {
  let ended = 0;
  return list.map((f, k): TrackingDiscFlight => {
    const first = Math.max(0, ended + f.gap);
    ended = first + f.len;
    const first_t = first / 10;
    const last_t = ended / 10;
    // The tracker's shortlist starts with its own thrower.
    const shortlist = f.thrower === null || f.others === null ? null : [f.thrower, ...f.others.filter((id) => id !== f.thrower)];
    return {
      flight_id: k + 1,
      first_t,
      last_t,
      points: f.broken
        ? []
        : [0, ...[...f.between].sort((a, b) => a - b), 100].map((at, n) => {
            const [x, y, interp] = f.xy[n]!;
            return { t: at === 100 ? last_t : first_t + ((last_t - first_t) * at) / 100, xy: [x, y] as [number, number], interp };
          }),
      thrower_track_id: f.thrower,
      receiver_track_id: f.receiver,
      ...(shortlist ? { thrower_candidates: shortlist.map((id, n) => ({ track_id: id, p: 0.6 / (n + 1) })) } : {}),
      ...(f.release === null ? {} : { release: { t: first_t - f.release / 10, xy: [0.5, 0.5] as [number, number] } }),
    } as TrackingDiscFlight;
  });
});

/** Tracks 0 to 6; the coach has named some of them for the whole film. */
const names = fc.subarray([0, 1, 2, 3, 4, 5, 6]).map((ids) => ids.map((id): TrackLabel => ({ id: `l${id}`, trackId: id, playerId: `p${id}`, startT: -10, endT: 1000 })));
const hidden = fc.subarray([0, 1, 2, 3, 4, 5, 6]);
const throwerPicks = fc.dictionary(fc.integer({ min: 1, max: 8 }).map(String), fc.oneof(trackId, fc.constant({ playerId: "roster" })), { maxKeys: 4 }) as fc.Arbitrary<Record<string, ThrowerPick>>;
const receiverPicks = fc.dictionary(fc.integer({ min: 1, max: 8 }).map(String), fc.option(fc.constantFrom("p1", "p2", "roster")), { maxKeys: 4 });

describe("who threw and who caught", () => {
  // ae1f57b (review): a thrower marked Not a player left the throw to the next candidate; it is left unassigned.
  // With c16e210's rule: only the tracker's first or a candidate the coach picked is the thrower.
  it("never shows a hidden track, and never makes up a thrower the tracker or the coach did not choose", () => {
    fc.assert(
      fc.property(flights, names, throwerPicks, hidden, receiverPicks, (fs, labels, picks, notPlayers, caught) => {
        const gone = new Set(notPlayers);
        for (const t of resolveThrows(fs, 0, labels, picks, notPlayers, caught)) {
          const f = fs.find((x) => x.flight_id === t.flightId)!;
          const pick = picks[String(f.flight_id)];
          for (const id of [t.thrower.trackId, t.receiver.trackId, ...t.throwerCandidates.map((c) => c.trackId)]) {
            if (id !== null) expect(gone.has(id)).toBe(false);
          }
          const offered = (f.thrower_candidates ?? []).map((c) => c.track_id).filter((id) => !gone.has(id));
          expect(t.throwerCandidates.map((c) => c.trackId)).toEqual(offered);
          if (typeof pick === "object") {
            expect(t.thrower).toEqual({ trackId: null, playerId: pick.playerId });
          } else if (typeof pick === "number" && offered.includes(pick)) {
            expect(t.thrower.trackId).toBe(pick);
          } else {
            expect(t.thrower.trackId).toBe(f.thrower_track_id !== null && gone.has(f.thrower_track_id) ? null : f.thrower_track_id);
          }
          if (t.thrower.trackId !== null) expect(t.thrower.playerId).toBe(labels.find((l) => l.trackId === t.thrower.trackId)?.playerId ?? null);
        }
      }),
    );
  });

  // 516144d: a throw marked incomplete offered the next thrower as its receiver, and the wait for the next throw
  // was measured to its first sighting, not its release.
  it("offers the next thrower only for a caught throw followed within 8 s, measured to the next release", () => {
    fc.assert(
      fc.property(flights, names, throwerPicks, hidden, receiverPicks, (fs, labels, picks, notPlayers, caught) => {
        const throws = resolveThrows(fs, 0, labels, picks, notPlayers, caught);
        throws.forEach((t, k) => {
          const next = throws[k + 1];
          if (k > 0) expect(t.startSec).toBeGreaterThanOrEqual(throws[k - 1]!.startSec);
          const soon = next !== undefined && (next.releaseSec ?? next.startSec) - t.endSec <= NEXT_THROW_MAX_SEC;
          expect(t.nextThrower).toBe(!t.incomplete && soon ? next.thrower.playerId : null);
          expect(t.incomplete).toBe(t.receiverPicked && t.receiver.playerId === null);
        });
      }),
    );
  });
});

describe("the disc on the video", () => {
  // 516144d: a flight with no points crashed the overlay.
  it("is drawn only during a flight, inside that flight's own points, and never crashes on a flight without points", () => {
    // A moment in one of the flights, or any moment at all.
    const moment = fc.oneof(fc.tuple(fc.nat(), unit), fc.double({ min: -5, max: 70, noNaN: true }));
    fc.assert(
      fc.property(flights, moment, (fs, at) => {
        const throws = resolveThrows(fs, 0, []);
        const inFlight = typeof at === "number" || throws.length === 0 ? null : throws[at[0] % throws.length]!;
        const t = typeof at === "number" ? at : inFlight ? inFlight.startSec + (inFlight.endSec - inFlight.startSec) * at[1] : 0;
        const disc = discAt(throws, t);
        const live = throws.filter((th) => th.startSec <= t && t <= th.endSec && th.points.length > 0);
        if (!disc) {
          expect(live).toEqual([]);
          return;
        }
        const th = throws.find((x) => x.flightId === disc.flightId)!;
        expect(live).toContain(th);
        const xs = th.points.map((p) => p.xy[0]);
        const ys = th.points.map((p) => p.xy[1]);
        for (const [x, y] of [disc.xy, ...disc.trail]) {
          expect(x).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-9);
          expect(x).toBeLessThanOrEqual(Math.max(...xs) + 1e-9);
          expect(y).toBeGreaterThanOrEqual(Math.min(...ys) - 1e-9);
          expect(y).toBeLessThanOrEqual(Math.max(...ys) + 1e-9);
        }
      }),
    );
  });
});

describe("who held the disc", () => {
  // 516144d: track id 0 was read as "no track", so its throws and catches gave nobody the disc.
  it("credits every thrower and receiver the flights name, track 0 included, and the coach's picked track instead", () => {
    const trackPicks = fc.dictionary(fc.integer({ min: 1, max: 8 }).map(String), fc.oneof(trackId, fc.constant({ playerId: "roster" })), { maxKeys: 4 });
    fc.assert(
      fc.property(flights, trackPicks, (fs, picks) => {
        const held = possessionFromFlights(fs, picks);
        const expected = fs.flatMap((f) => {
          const pick = picks[String(f.flight_id)];
          const thrower = typeof pick === "object" ? null : (pick ?? f.thrower_track_id);
          const release = f.release?.t ?? f.first_t;
          return [...(thrower === null ? [] : [[thrower, release]]), ...(f.receiver_track_id === null ? [] : [[f.receiver_track_id, f.last_t + 4]])];
        });
        expect(held.map((h) => [h.trackId, h.toT])).toEqual(expected);
        for (const h of held) expect(h.toT).toBeGreaterThan(h.fromT);
      }),
    );
  });
});
