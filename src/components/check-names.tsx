"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { OddName } from "@/tracking/odd-names";
import { btn, btnPrimary } from "./ui";

interface Props {
  filmId: string;
  names: ReadonlyMap<string, string>;
  /** Go to the suspect: pause on it and open its box in "Who is this?" (with the magnifier). */
  onReview: (o: OddName) => void;
  /** Give the stretch another name, or none. */
  onRename: (o: OddName, playerId: string | null) => Promise<void>;
}

/**
 * "Check names": the named tracks that look more like another player (`odd-names.ts`), one at a time. Each
 * opens on the video with the box picked; Looks right, It's <look-alike>, Not <name> or Skip moves to the next.
 */
export function CheckNames({ filmId, names, onReview, onRename }: Props) {
  const [list, setList] = useState<OddName[] | null>(null);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fixed, setFixed] = useState(0);
  const name = (id: string) => names.get(id) ?? "Unknown";

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { odd } = await api<{ odd: OddName[] }>(`/api/films/${filmId}/tracking/odd-names`);
      setList(odd);
      setAt(0);
      setFixed(0);
      if (odd[0]) onReview(odd[0]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the names to check");
    } finally {
      setBusy(false);
    }
  };
  const next = () => {
    const k = at + 1;
    setAt(k);
    if (list?.[k]) onReview(list[k]);
  };
  const rename = (o: OddName, playerId: string | null) => {
    setBusy(true);
    setError(null);
    void onRename(o, playerId)
      .then(() => {
        setFixed((n) => n + 1);
        next();
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not change the name"))
      .finally(() => setBusy(false));
  };

  const o = list?.[at];
  return (
    <details className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-ink">Check names</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-soft">
          Named stretches that look more like another player than like the player&rsquo;s other names on this film, oddest
          first. Each opens on the video with the magnifier; many are fine (similar clothes, or a track that swapped part-way).
        </p>
        <button type="button" className={btn} disabled={busy} onClick={() => void start()}>
          {list ? "Start again" : "Check names on this film"}
        </button>
        {list && list.length === 0 && <p className="text-soft">Nothing looks out of place.</p>}
        {list && list.length > 0 && !o && (
          <p className="text-positive" role="status">
            Done: {list.length} checked, {fixed} changed.
          </p>
        )}
        {o && (
          <div className="space-y-2 rounded-lg border border-coaching/60 p-2" aria-live="polite">
            <p>
              <span className="text-soft">
                {at + 1} of {list!.length} &middot; {formatTime(o.startT)} &middot; track {o.trackId}
              </span>
              <br />
              <span className="font-medium">Named {name(o.playerId)}</span>, looks more like{" "}
              <span className="font-medium">{name(o.likePlayerId)}</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={btnPrimary} disabled={busy} onClick={next}>
                Looks right
              </button>
              <button type="button" className={btn} disabled={busy} onClick={() => rename(o, o.likePlayerId)}>
                It&rsquo;s {name(o.likePlayerId)}
              </button>
              <button type="button" className={btn} disabled={busy} onClick={() => rename(o, null)}>
                Not {name(o.playerId)}
              </button>
              <button type="button" className={btn} disabled={busy} onClick={() => onReview(o)}>
                Show again
              </button>
            </div>
            <p className="text-xs text-soft">
              Someone else? Pick them in &ldquo;Who is this?&rdquo; below, then press Looks right to go on.
            </p>
          </div>
        )}
        {error && (
          <p className="text-negative" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
