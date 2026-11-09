"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Stroke } from "@/pen/strokes";

/** How long playing a clip waits for its drawings. */
const PLAY_WAIT_MS = 1500;
/** A drawings request still not answered after this is given up, so playing the clip again retries. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Clips' drawings, fetched once per clip when it is first played (clip lists carry none). Once loaded,
 * this copy is the one to trust: only the screen holding it changes it.
 */
export function useClipStrokes(onError: (message: string) => void) {
  const [strokes, setStrokes] = useState<ReadonlyMap<string, Stroke[]>>(() => new Map());
  const requests = useRef(new Map<string, Promise<void>>());
  const errorRef = useRef(onError);
  useEffect(() => {
    errorRef.current = onError;
  });

  /**
   * Resolves once the clip's drawings are in, or failed, or after `PLAY_WAIT_MS`, whichever comes first:
   * playback waits a moment so a drawing on the clip's first frame is usually in place, but never longer.
   * Drawings that come later still show. A request that fails or stalls is dropped, so the next call retries.
   */
  const load = useCallback((clipId: string): Promise<void> => {
    let request = requests.current.get(clipId);
    if (!request) {
      request = api<{ strokes?: unknown }>(`/api/clips/${clipId}/strokes`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        .then(({ strokes: list }) => {
          if (!Array.isArray(list)) throw new Error("the server sent no drawings");
          setStrokes((m) => new Map(m).set(clipId, list as Stroke[]));
        })
        .catch((e: unknown) => {
          requests.current.delete(clipId);
          const why = e instanceof Error && e.name === "TimeoutError" ? "the request timed out" : e instanceof Error ? e.message : "something went wrong";
          errorRef.current(`Could not load the clip's drawings: ${why}. Play the clip again to retry.`);
        });
      requests.current.set(clipId, request);
    }
    return Promise.race([request, new Promise<void>((resolve) => setTimeout(resolve, PLAY_WAIT_MS))]);
  }, []);

  /** Changes a loaded clip's drawings; a clip not loaded yet is left alone. */
  const update = useCallback(
    (clipId: string, change: (list: Stroke[]) => Stroke[]) =>
      setStrokes((m) => {
        const list = m.get(clipId);
        return list ? new Map(m).set(clipId, change(list)) : m;
      }),
    [],
  );

  return { strokes, load, update };
}
