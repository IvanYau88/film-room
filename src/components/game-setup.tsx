"use client";

import { useState } from "react";
import { useApi } from "@/hooks/use-load";
import { api } from "@/lib/api";
import type { ShirtGroup, ShirtGroupInfo } from "@/tracking/game-setup";
import { formatDistance } from "@/lib/units";
import { useUnits } from "./units";
import { Button } from "@/components/ui/button";

interface Props {
  filmId: string;
  /** Changes when the film gets a new tracking run: the shirt groups are read again. */
  runId: string;
  onOpponents: (opponentTracks: number[]) => void;
  onHidden: (hiddenTracks: number[]) => void;
}

const shade = ([r, g, b]: [number, number, number]) => (0.299 * r + 0.587 * g + 0.114 * b >= 128 ? "Light" : "Dark");

/**
 * Game film in two clicks: mark the other team by shirt colour, and hide everyone standing off the mapped
 * field (`src/tracking/game-setup.ts`). Both are undone from the same panel or box by box.
 */
export function GameSetup({ filmId, runId, onOpponents, onHidden }: Props) {
  const [units] = useUnits();
  // Read again for each new tracking run; a run with no shirt groups (or a failed read) shows none.
  const setup = useApi<{ groups: ShirtGroupInfo[]; marked: ShirtGroup | null }>(`/api/films/${filmId}/tracking/opponents`, {
    version: runId ?? "",
    keep: true,
  });
  const groups = setup.data?.groups ?? (setup.error ? [] : null);
  const marked = setup.data?.marked ?? null;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = (work: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    work()
      .then(setNote)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "That did not work"))
      .finally(() => setBusy(false));
  };

  const markShirt = (g: ShirtGroupInfo, opponent: boolean) =>
    act(async () => {
      const res = await api<{ opponentTracks: number[]; count: number }>(`/api/films/${filmId}/tracking/opponents`, {
        method: "PUT",
        body: { shirt: g.label, opponent },
      });
      onOpponents(res.opponentTracks);
      if (setup.data) setup.set({ ...setup.data, marked: opponent ? g.label : null });
      const what = `${shade(g.color).toLowerCase()} shirts`;
      return opponent
        ? `Marked ${res.count} tracks in ${what} as the other team. Named players were left alone; any box marked by mistake offers "Not an opponent".`
        : `Took the other-team mark off the ${what}.`;
    });

  const hideOffField = () =>
    act(async () => {
      const res = await api<{ hiddenTracks: number[]; count: number; judged: number }>(`/api/films/${filmId}/tracking/hidden`, {
        method: "PUT",
        body: { offFieldByLines: true },
      });
      onHidden(res.hiddenTracks);
      return res.judged === 0
        ? "No one is on a mapped frame yet: anchor more of the film in the Field panel."
        : `Hid ${res.count} of ${res.judged} people on mapped frames: their feet stay outside the field lines. Restore any from "Show hidden" in Player tracking.`;
    });

  return (
    <details data-fold="game-setup" className="panel rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-foreground">Game film: other team and sidelines</summary>
      <div className="mt-2 space-y-3">
        {groups && groups.length === 2 ? (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              The tracker split shirts into two colours. Mark the other team&rsquo;s colour: their boxes are drawn faint
              and never offered a name. Unsure boxes and named players are left alone.
            </p>
            <div className="flex flex-wrap gap-2">
              {groups.map((g) => (
                <span key={g.label} className="flex items-center gap-2 rounded-lg border border-border p-1.5">
                  <span
                    aria-hidden
                    className="inline-block h-5 w-5 rounded border border-border"
                    style={{ backgroundColor: `rgb(${g.color.join(",")})` }}
                  />
                  <span>
                    {shade(g.color)} shirts <span className="text-muted-foreground">({g.tracks} tracks)</span>
                    {marked === g.label && <span className="ml-1 font-medium text-primary">the other team</span>}
                  </span>
                  {marked === g.label ? (
                    <Button variant="outline" type="button" disabled={busy} onClick={() => markShirt(g, false)}>
                      Undo
                    </Button>
                  ) : (
                    <Button variant="outline" type="button" disabled={busy || marked !== null} onClick={() => markShirt(g, true)}>
                      Other team
                    </Button>
                  )}
                </span>
              ))}
            </div>
          </div>
        ) : (
          groups && <p className="text-xs text-muted-foreground">This tracking has no shirt colours to go by.</p>
        )}
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">
            Sidelines: with the field mapped (Field panel), hide everyone whose feet stay more than {formatDistance(3, units)} outside the field
            lines, over the whole film. Goes by where people stand, so a player standing still on the field is never caught.
          </p>
          <Button variant="outline" type="button" disabled={busy} onClick={hideOffField}>
            Hide everyone off the field
          </Button>
        </div>
        {note && <p className="text-xs text-muted-foreground" role="status">{note}</p>}
        {error && <p className="text-xs text-negative" role="alert">{error}</p>}
      </div>
    </details>
  );
}
