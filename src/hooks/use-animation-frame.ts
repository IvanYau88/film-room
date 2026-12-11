"use client";

import { useEffect, type DependencyList } from "react";

/** One run of a frame loop: called every animation frame with its timestamp, and `stop` when the run ends. */
export type FrameLoop = ((ms: number) => void) | { frame: (ms: number) => void; stop: () => void };

/**
 * A loop on the browser's animation frames, for drawing that follows the video clock. `start` sets up one run and
 * returns its frame callback (or null when there is nothing to draw yet); a change in `deps` ends the run and starts
 * another. The next frame is asked for before the callback runs, so one failing frame does not stop the loop.
 */
export function useAnimationFrameEffect(start: () => FrameLoop | null, deps: DependencyList): void {
  useEffect(
    () => {
      const loop = start();
      if (!loop) return;
      const frame = typeof loop === "function" ? loop : loop.frame;
      let id = requestAnimationFrame(function tick(ms) {
        id = requestAnimationFrame(tick);
        frame(ms);
      });
      return () => {
        cancelAnimationFrame(id);
        if (typeof loop !== "function") loop.stop();
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the call site's `deps` are checked against `start` there (additionalEffectHooks)
    deps,
  );
}
