/** Drone shots as start times, for moving between them on the review screen. */

/** Each shot's start in YouTube time: the tracked span's start, then every cut inside it. */
export function shotStarts(sceneCuts: readonly number[], span: readonly [number, number], offset: number): number[] {
  return [span[0], ...sceneCuts.filter((c) => c > span[0] && c < span[1])].map((t) => t + offset);
}

/** The shot `t` is in (0 before the first). */
export function shotIndexAt(starts: readonly number[], t: number): number {
  let k = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i]! <= t + 1e-6) k = i;
  return k;
}
