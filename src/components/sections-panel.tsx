"use client";

import { useState } from "react";
import { formatTime } from "@/lib/clip-range";
import { placeSection, SECTION_KINDS, SECTION_LABELS, type Section, type SectionKind } from "@/lib/sections";
import { Button } from "@/components/ui/button";

interface Props {
  sections: Section[];
  /** The playhead, YouTube seconds. */
  nowSec: number;
  /** The film's length, for "to the end". */
  durationSec: number | null;
  busy: boolean;
  onSave: (sections: Section[]) => Promise<void>;
  onGo: (t: number) => void;
}

/**
 * Practice sections: press Start here, play to where it ends, pick what it was and press End here. Workload
 * and the other panels read them; nothing else changes.
 */
export function SectionsPanel({ sections, nowSec, durationSec, busy, onSave, onGo }: Props) {
  const [start, setStart] = useState<number | null>(null);
  const [kind, setKind] = useState<SectionKind>("scrim");

  const place = async (end: number) => {
    if (start === null || end <= start) return;
    await onSave(placeSection(sections, { startSec: start, endSec: end, kind }));
    setStart(null);
  };

  return (
    <details data-fold="practice-sections" className="panel rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-foreground">
        Practice sections{" "}
        <span className="font-normal text-muted-foreground">
          ({sections.length ? sections.map((s) => SECTION_LABELS[s.kind]).join(", ") : "none yet"})
        </span>
      </summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-muted-foreground">
          Label what each stretch of practice was. Workload leaves breaks out and shows each shot&apos;s section; the labels also
          teach stack and zone tagging later.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="min-h-9 rounded-lg border border-border bg-card px-2 text-sm text-foreground"
            aria-label="Section type"
            value={kind}
            onChange={(e) => setKind(e.target.value as SectionKind)}
          >
            {SECTION_KINDS.map((k) => (
              <option key={k} value={k}>
                {SECTION_LABELS[k]}
              </option>
            ))}
          </select>
          {start === null ? (
            <Button variant="outline" type="button" disabled={busy} onClick={() => setStart(nowSec)}>
              Start here ({formatTime(nowSec)})
            </Button>
          ) : (
            <>
              <span className="tnum text-muted-foreground">From {formatTime(start)}</span>
              <Button type="button" disabled={busy || nowSec <= start} onClick={() => void place(nowSec)}>
                End here ({formatTime(nowSec)})
              </Button>
              {durationSec !== null && (
                <Button variant="outline" type="button" disabled={busy} onClick={() => void place(durationSec)}>
                  To the end
                </Button>
              )}
              <Button variant="outline" type="button" onClick={() => setStart(null)}>
                Cancel
              </Button>
            </>
          )}
        </div>
        {sections.length > 0 && (
          <ul aria-label="Sections" className="space-y-1">
            {sections.map((s) => (
              <li key={`${s.startSec}-${s.kind}`} className="flex items-center gap-2">
                <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(s.startSec)}>
                  {formatTime(s.startSec)}–{formatTime(s.endSec)}
                </button>
                <span>{SECTION_LABELS[s.kind]}</span>
                <button
                  type="button"
                  className="ml-auto text-xs text-muted-foreground underline"
                  disabled={busy}
                  aria-label={`Remove ${SECTION_LABELS[s.kind]} ${formatTime(s.startSec)}`}
                  onClick={() => void onSave(sections.filter((x) => x !== s))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
