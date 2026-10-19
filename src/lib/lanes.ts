export interface Span {
  id: string;
  start: number;
  end: number;
}

/** Greedy lane assignment so overlapping clips stack instead of hiding each other. */
export function assignLanes(spans: Span[], maxLanes = 4): Map<string, number> {
  const lanes = new Map<string, number>();
  const laneEnds: number[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
    let lane = laneEnds.findIndex((end) => end <= span.start);
    if (lane === -1) lane = laneEnds.length;
    lane = Math.min(lane, maxLanes - 1);
    laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, span.end);
    lanes.set(span.id, lane);
  }
  return lanes;
}
