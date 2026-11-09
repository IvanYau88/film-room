"use client";

import type { ReactNode } from "react";
import { PEN_COLOR_NAMES, PEN_COLORS, type PenColor, type PenTool } from "@/pen/strokes";
import { btn } from "./ui";

const icon = "size-5";
const iconBtn =
  "inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50";

export function PenIcon({ className = icon }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z" />
      <path d="M14.5 6.5l3 3" />
    </svg>
  );
}

function HighlighterIcon() {
  return (
    <svg viewBox="0 0 24 24" className={icon} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 15l-3 3h-3l1.5-1.5" />
      <path d="M9 15l-2-2 9-9 4 4-9 9z" />
      <path d="M13 21h8" opacity=".5" />
    </svg>
  );
}

function UndoIcon() {
  return (
    <svg viewBox="0 0 24 24" className={icon} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" className={icon} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
    </svg>
  );
}

function PlayPauseIcon({ playing }: { playing: boolean }) {
  return playing ? (
    <svg viewBox="0 0 24 24" className={icon} fill="currentColor" aria-hidden>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className={icon} fill="currentColor" aria-hidden>
      <path d="M7 4.5v15l12.5-7.5z" />
    </svg>
  );
}

const COLOR_LABELS: Record<PenColor, string> = { yellow: "Yellow", red: "Red", blue: "Blue", white: "White" };

interface Props {
  tool: PenTool;
  color: PenColor;
  playing: boolean;
  /** Strokes on the clip being drawn on (undo and clear act on them). */
  count: number;
  /** What the coach is drawing on, or why they cannot draw yet. */
  status: string;
  canDraw: boolean;
  onTool: (tool: PenTool) => void;
  onColor: (color: PenColor) => void;
  onTogglePlay: () => void;
  onUndo: () => void;
  onClear: () => void;
  onDone: () => void;
}

/**
 * The coach's drawing tools under the video. The drawing layer covers YouTube's own controls while it is
 * on, so play and pause are here too.
 */
export function PenToolbar({ tool, color, playing, count, status, canDraw, onTool, onColor, onTogglePlay, onUndo, onClear, onDone }: Props) {
  const segment = (value: PenTool, label: string, glyph: ReactNode) => (
    <button
      type="button"
      aria-pressed={tool === value}
      title={label}
      aria-label={label}
      onClick={() => onTool(value)}
      className={`inline-flex size-10 items-center justify-center rounded-md transition-colors ${
        tool === value ? "bg-turf text-turf-ink" : "text-ink hover:bg-surface-2"
      }`}
    >
      {glyph}
    </button>
  );

  return (
    <div role="toolbar" aria-label="Drawing tools" className="space-y-1.5 rounded-xl border border-line bg-surface p-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <button type="button" className={iconBtn} onClick={onTogglePlay} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause (Space)" : "Play (Space)"}>
          <PlayPauseIcon playing={playing} />
        </button>
        <div className="inline-flex rounded-lg border border-line p-px">
          {segment("pen", "Pen", <PenIcon />)}
          {segment("highlighter", "Highlighter", <HighlighterIcon />)}
        </div>
        <div className="inline-flex items-center gap-1" role="radiogroup" aria-label="Colour">
          {PEN_COLOR_NAMES.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={COLOR_LABELS[c]}
              title={COLOR_LABELS[c]}
              onClick={() => onColor(c)}
              className={`inline-flex size-9 items-center justify-center rounded-full transition-shadow ${
                color === c ? "ring-2 ring-ink ring-offset-2 ring-offset-surface" : "hover:ring-2 hover:ring-line"
              }`}
            >
              <span className="size-6 rounded-full border border-black/25" style={{ background: PEN_COLORS[c] }} />
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className={iconBtn} onClick={onUndo} disabled={count === 0} aria-label="Undo the last drawing" title="Undo (Ctrl+Z)">
            <UndoIcon />
          </button>
          <button type="button" className={`${iconBtn} text-negative`} onClick={onClear} disabled={count === 0} aria-label="Clear the clip's drawings" title="Clear the clip's drawings">
            <TrashIcon />
          </button>
          <button type="button" className={btn} onClick={onDone} title="Stop drawing (D)">
            Done
          </button>
        </div>
      </div>
      <p className={`px-1 text-sm ${canDraw ? "text-soft" : "font-medium text-coaching"}`} aria-live="polite">
        {status}
      </p>
    </div>
  );
}
