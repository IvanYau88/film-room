import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clearSpans, exclusiveName } from "./conflict-fix";
import { MIN_CONFLICT_SEC, nameConflicts } from "./conflicts";
import { planLabel, type TrackLabel } from "./labels";
import { likelySwaps, type SwapCheck } from "./swaps";

// Property tests for bugs fixed around one player named on two boxes at once: each states the rule the fix set,
// for any names the coach may have given.

const TRACKS = [1, 2, 3, 4];
const FILM_SEC = 60;
let nextId = 0;

/** Names a stretch of one track (or clears it, with null) the way the database does (`labelTrack`). */
function setName(labels: TrackLabel[], trackId: number, range: { startT: number; endT: number }, playerId: string | null): TrackLabel[] {
  const c = planLabel(labels.filter((l) => l.trackId === trackId), range, playerId);
  const kept = labels
    .filter((l) => !c.remove.includes(l.id))
    .map((l) => {
      const u = c.update.find((x) => x.id === l.id);
      return u ? { ...l, startT: u.startT, endT: u.endT } : l;
    });
  return [...kept, ...c.add.map((a) => ({ id: `l${nextId++}`, trackId, ...a }))];
}

const edit = fc.record({
  trackId: fc.constantFrom(...TRACKS),
  start: fc.double({ min: 0, max: FILM_SEC - 1, noNaN: true }),
  len: fc.double({ min: 0.1, max: 30, noNaN: true }),
  player: fc.constantFrom("p1", "p2", "p3", null),
});
type Edit = { trackId: number; start: number; len: number; player: string | null };
const rangeOf = (e: Edit) => ({ startT: e.start, endT: Math.min(FILM_SEC, e.start + e.len) });

/** Names as old films have them: each track one name at a time, but a player may sit on two tracks at once. */
const anyNames = fc.array(edit, { maxLength: 14 }).map((edits) => edits.reduce<TrackLabel[]>((labels, e) => setName(labels, e.trackId, rangeOf(e), e.player), []));
const hiddenTracks = fc.subarray(TRACKS).map((ids) => new Set(ids));

const overlapSec = (a: { startT: number; endT: number }, b: { startT: number; endT: number }) => Math.min(a.endT, b.endT) - Math.max(a.startT, b.startT);

describe("same name on two boxes", () => {
  // 6ec5e42: a player on two boxes at the same moment is always a mistake. Every such place is listed, hidden
  // boxes never, and nothing else.
  it("lists exactly the pairs of visible tracks that carry one player together for half a second or more", () => {
    fc.assert(
      fc.property(anyNames, hiddenTracks, (labels, hidden) => {
        const expected = new Set<string>();
        for (const a of labels) {
          for (const b of labels) {
            if (a.playerId !== b.playerId || a.trackId >= b.trackId || hidden.has(a.trackId) || hidden.has(b.trackId)) continue;
            if (overlapSec(a, b) >= MIN_CONFLICT_SEC) expected.add(`${a.playerId}:${a.trackId}:${b.trackId}`);
          }
        }
        const found = nameConflicts(labels, hidden);
        expect(new Set(found.map((c) => `${c.playerId}:${Math.min(c.older, c.newer)}:${Math.max(c.older, c.newer)}`))).toEqual(expected);
        expect(found.length).toBe(expected.size);
        for (const [k, c] of found.entries()) {
          expect(c.endT - c.startT).toBeGreaterThanOrEqual(MIN_CONFLICT_SEC);
          if (k > 0) expect(c.startT).toBeGreaterThanOrEqual(found[k - 1]!.startT);
        }
      }),
    );
  });

  // 215e487: settling a clash takes the name off one box only while both carry it, and the clash is gone.
  it("is settled by clearing either box over the clash, without touching any other name", () => {
    fc.assert(
      fc.property(anyNames, fc.boolean(), (labels, olderLoses) => {
        const before = nameConflicts(labels);
        for (const c of before) {
          const loser = olderLoses ? c.older : c.newer;
          const spans = clearSpans(labels, loser, c.playerId, c.startT, c.endT);
          const after = spans.reduce((ls, s) => setName(ls, s.trackId, s, null), labels);
          const left = nameConflicts(after);
          expect(left.filter((x) => x.playerId === c.playerId && [x.older, x.newer].includes(c.older) && [x.older, x.newer].includes(c.newer))).toEqual([]);
          expect(left.length).toBeLessThan(before.length);
          const untouched = (l: TrackLabel) => l.trackId !== loser || l.playerId !== c.playerId;
          expect(after.filter(untouched)).toEqual(labels.filter(untouched));
        }
      }),
    );
  });
});

describe("naming a box", () => {
  const naming = fc.record({
    trackId: fc.constantFrom(...TRACKS),
    player: fc.constantFrom("p1", "p2", "p3"),
    a: fc.double({ min: 0, max: FILM_SEC, noNaN: true }),
    b: fc.double({ min: 0, max: FILM_SEC, noNaN: true }),
    look: fc.double({ min: 0, max: 1, noNaN: true }),
  });

  // 215e487: a new name never leaves the player on a second box at the same moment. Where the coach is looking
  // the name moves here; elsewhere the new name stops short.
  it("never leaves the player on another visible box during the new name, and keeps the moment the coach looked at", () => {
    fc.assert(
      fc.property(anyNames, hiddenTracks, naming, (labels, hidden, n) => {
        const wanted = { startT: Math.min(n.a, n.b), endT: Math.max(n.a, n.b) };
        const at = wanted.startT + (wanted.endT - wanted.startT) * n.look;
        const { range, clears } = exclusiveName(labels, hidden, n.trackId, n.player, wanted, at);
        expect(range.startT).toBeGreaterThanOrEqual(wanted.startT);
        expect(range.endT).toBeLessThanOrEqual(wanted.endT);
        expect(range.startT).toBeLessThanOrEqual(at);
        expect(range.endT).toBeGreaterThanOrEqual(at);
        for (const s of clears) {
          expect(s.trackId).not.toBe(n.trackId);
          expect(hidden.has(s.trackId)).toBe(false);
        }
        const cleared = clears.reduce((ls, s) => setName(ls, s.trackId, s, null), labels);
        const after = setName(cleared, n.trackId, range, n.player);
        const others = after.filter((l) => l.playerId === n.player && l.trackId !== n.trackId && !hidden.has(l.trackId));
        for (const l of others) expect(overlapSec(l, range)).toBeLessThanOrEqual(1e-9);
        // Only the player's own name moves: every other name is as it was, or cut by the new name on this track.
        const elsewhere = (l: TrackLabel) => l.trackId !== n.trackId && l.playerId !== n.player;
        expect(after.filter(elsewhere)).toEqual(labels.filter(elsewhere));
      }),
    );
  });
});

describe("likely swaps", () => {
  const span = { firstT: 0, lastT: FILM_SEC };
  /** The labels route: name a track from or until a moment, the player on one box at a time. */
  function put(labels: TrackLabel[], trackId: number, playerId: string | null, scope: "track" | "from" | "until", at: number): TrackLabel[] {
    const wanted = { startT: scope === "from" ? at : span.firstT, endT: scope === "until" ? at : span.lastT };
    if (!playerId) return setName(labels, trackId, wanted, null);
    const { range, clears } = exclusiveName(labels, new Set(), trackId, playerId, wanted, at);
    return setName(clears.reduce((ls, s) => setName(ls, s.trackId, s, null), labels), trackId, range, playerId);
  }
  /** Names given through the app: a player is on one box at a time. */
  const names = fc
    .array(fc.record({ trackId: fc.constantFrom(...TRACKS), player: fc.constantFrom("p1", "p2", "p3", null), scope: fc.constantFrom("track" as const, "from" as const, "until" as const), at: fc.double({ min: 0, max: FILM_SEC, noNaN: true }) }), { maxLength: 10 })
    .map((edits) => edits.reduce<TrackLabel[]>((labels, e) => put(labels, e.trackId, e.player, e.scope, e.at), []));
  const check = fc.record({ start_t: fc.double({ min: 2, max: 50, noNaN: true }), len: fc.double({ min: 0.2, max: 4, noNaN: true }), ratio: fc.double({ min: 0.01, max: 1, noNaN: true }) });

  /** The names as the database lists them. */
  const listed = (labels: TrackLabel[]) => [...labels].sort((x, y) => x.trackId - y.trackId || x.startT - y.startT);
  const checksOf = (c: { start_t: number; len: number; ratio: number }): SwapCheck[] => [{ a: 1, b: 2, start_t: c.start_t, end_t: c.start_t + c.len, ratio: c.ratio }];
  /** What the panel's Swap after and Swap before buttons send: each track takes the other's name at the check moment. */
  function swapped(labels: TrackLabel[], swap: { a: number; b: number; playerA: string | null; playerB: string | null; checkT: number }, side: "after" | "before") {
    let after = labels;
    for (const [trackId, playerId] of [[swap.a, swap.playerB], [swap.b, swap.playerA]] as const) {
      after = put(after, trackId, playerId, side === "after" ? "from" : "until", swap.checkT);
    }
    return after;
  }
  const nameAt = (labels: TrackLabel[], trackId: number, t: number) => labels.find((l) => l.trackId === trackId && l.startT < t && t < l.endT)?.playerId ?? null;

  // 215e487 for the Likely swaps buttons (94f4465): each track takes the other's name on one side of the
  // crossing only, through the same naming that keeps a player on one box at a time.
  it("swapped by the coach trade the names on that side of the crossing, with nobody on two boxes", () => {
    fc.assert(
      fc.property(names, check, fc.constantFrom("after" as const, "before" as const), (labels, c, side) => {
        const [swap] = likelySwaps(checksOf(c), listed(labels));
        if (!swap) return;
        const after = swapped(labels, swap, side);
        expect(nameConflicts(after)).toEqual([]);
        const [changed, kept] = side === "after" ? [swap.checkT + 0.01, swap.checkT - 0.01] : [swap.checkT - 0.01, swap.checkT + 0.01];
        expect(nameAt(after, swap.a, changed)).toBe(swap.playerB);
        expect(nameAt(after, swap.b, changed)).toBe(swap.playerA);
        for (const id of [swap.a, swap.b]) expect(nameAt(after, id, kept)).toBe(nameAt(labels, id, kept));
      }),
    );
  });

  // Found by this property: the buttons swap the names exactly at the check moment, where the old name ends and the
  // new one starts, and reading the first of the two (the old one) there listed the row again after a reload.
  // The check moment goes to the page in YouTube time and back, so it can also come back a rounding off.
  it("swapped by the coach are not listed again", () => {
    const example: [TrackLabel[], { start_t: number; len: number; ratio: number }, "after" | "before", number] = [
      [
        { id: "a", trackId: 1, startT: 0, endT: 60, playerId: "p3" },
        { id: "b", trackId: 2, startT: 0, endT: 60, playerId: "p1" },
      ],
      { start_t: 2, len: 0.2, ratio: 0.01 },
      "after",
      0,
    ];
    const offset = fc.double({ min: -100, max: 100, noNaN: true });
    fc.assert(
      fc.property(names, check, fc.constantFrom("after" as const, "before" as const), offset, (labels, c, side, offsetSec) => {
        const [swap] = likelySwaps(checksOf(c), listed(labels));
        if (!swap) return;
        const checkT = swap.checkT + offsetSec - offsetSec;
        expect(likelySwaps(checksOf(c), listed(swapped(labels, { ...swap, checkT }, side)))).toEqual([]);
      }),
      { examples: [example] },
    );
  });
});
