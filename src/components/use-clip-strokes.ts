"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Stroke } from "@/pen/strokes";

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

  /** Resolves once the clip's drawings are loaded, or failed to load (a later call tries again). */
  const load = useCallback((clipId: string): Promise<void> => {
    const pending = requests.current.get(clipId);
    if (pending) return pending;
    const request = api<{ strokes: Stroke[] }>(`/api/clips/${clipId}/strokes`).then(
      ({ strokes: list }) => setStrokes((m) => new Map(m).set(clipId, list)),
      (e: unknown) => {
        requests.current.delete(clipId);
        errorRef.current(`Could not load the clip's drawings: ${e instanceof Error ? e.message : "something went wrong"}`);
      },
    );
    requests.current.set(clipId, request);
    return request;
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
