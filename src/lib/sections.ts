/**
 * Practice sections: stretches of a film the coach labels (scrim, zone, end zone, other drills, breaks), in
 * YouTube seconds so they belong to the film and survive a new tracking. Workload counts by them, the naming
 * and cut panels show them, and they are the labels stack and zone tagging will learn from.
 */
export const SECTION_KINDS = ["scrim", "zone", "endzone", "drill", "break"] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

export const SECTION_LABELS: Record<SectionKind, string> = {
  scrim: "Scrim",
  zone: "Zone",
  endzone: "End zone",
  drill: "Drill",
  break: "Break",
};

export interface Section {
  startSec: number;
  endSec: number;
  kind: SectionKind;
}

/** Shorter than this after trimming, and a section is dropped. */
const MIN_SEC = 1;

/** The list with `next` placed: whatever it overlaps is trimmed or split around it. Sorted by start. */
export function placeSection(list: readonly Section[], next: Section): Section[] {
  const out: Section[] = [];
  for (const s of list) {
    if (s.endSec <= next.startSec || s.startSec >= next.endSec) {
      out.push(s);
      continue;
    }
    if (s.startSec < next.startSec) out.push({ ...s, endSec: next.startSec });
    if (s.endSec > next.endSec) out.push({ ...s, startSec: next.endSec });
  }
  out.push(next);
  return out.filter((s) => s.endSec - s.startSec >= MIN_SEC).sort((a, b) => a.startSec - b.startSec);
}

/** The section covering most of [from, to], if any covers part of it. */
export function sectionOver(list: readonly Section[], from: number, to: number): Section | undefined {
  let best: Section | undefined;
  let most = 0;
  for (const s of list) {
    const overlap = Math.min(s.endSec, to) - Math.max(s.startSec, from);
    if (overlap > most) {
      most = overlap;
      best = s;
    }
  }
  return best;
}
