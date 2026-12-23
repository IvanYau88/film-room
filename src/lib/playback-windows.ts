/**
 * Which window of the film to load while it plays. Call it every animation frame with the time playing: `ask` runs
 * for the window playing and the next one only when playback enters another window, so a window that could not be
 * loaded is asked for again on the next one or on coming back to it, never on every frame (a server that is down
 * was asked 60 times a second). Returns the start of the window playing.
 */
export function onEnterWindow(windowSec: number, ask: (start: number) => void): (t: number) => number {
  let at = NaN;
  return (t) => {
    const start = Math.floor(t / windowSec) * windowSec;
    if (start !== at) {
      at = start;
      ask(start);
      ask(start + windowSec);
    }
    return start;
  };
}

/** Drop all but the `keep` windows nearest the one playing, and say which went. */
export function dropFarWindows(windows: Map<number, unknown>, playing: number, keep: number): number[] {
  const far = [...windows.keys()].sort((a, b) => Math.abs(a - playing) - Math.abs(b - playing)).slice(keep);
  for (const k of far) windows.delete(k);
  return far;
}
