"use client";

import type { ReactNode } from "react";
import { PEN_COLOR_NAMES, PEN_COLORS, type PenColor, type PenTool } from "@/pen/strokes";
import { Button } from "@/components/ui/button";

const icon = "size-5";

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

function RingIcon() {
  return (
    <svg viewBox="0 0 24 24" className={icon} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="5" r="2" />
      <path d="M12 9v7" />
      <path d="M8.5 13.2C5.3 13.8 3 15.1 3 16.7 3 19 7 20.5 12 20.5s9-1.5 9-3.8c0-1.6-2.3-2.9-5.5-3.5" />
    </svg>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" className={icon} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 20C5 12 10 7 19 6" />
      <path d="M14 2.5L19.5 6 15.5 11" />
    </svg>
  );
}

function AreaIcon() {
  return (
    <svg viewBox="0 0 24 24" className={icon} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 8c3-5 12-5 14 0s1 11-5 11S2 13 5 8z" fill="currentColor" fillOpacity=".35" />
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

/** How to draw with the tools that are not simply a line. */
const TOOL_HINTS: Partial<Record<PenTool, string>> = {
  ring: "Tap a player's feet for a ring, or drag outwards for a bigger one.",
  arrow: "Drag along the run or the throw. The arrow points where you stop.",
  area: "Draw around the space to shade it.",
};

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
        tool === value ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted"
      }`}
    >
      {glyph}
    </button>
  );

  return (
    <div role="toolbar" aria-label="Drawing tools" className="space-y-1.5 panel rounded-xl p-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <Button variant="outline" size="icon" type="button" className="size-10" onClick={onTogglePlay} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause (Space)" : "Play (Space)"}>
          <PlayPauseIcon playing={playing} />
        </Button>
        <div className="inline-flex rounded-lg border border-border p-px">
          {segment("pen", "Pen", <PenIcon />)}
          {segment("highlighter", "Highlighter", <HighlighterIcon />)}
          {segment("ring", "Ring", <RingIcon />)}
          {segment("arrow", "Arrow", <ArrowIcon />)}
          {segment("area", "Shaded area", <AreaIcon />)}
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
                color === c ? "ring-2 ring-foreground ring-offset-2 ring-offset-card" : "hover:ring-2 hover:ring-border"
              }`}
            >
              <span className="size-6 rounded-full border border-black/25" style={{ background: PEN_COLORS[c] }} />
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="icon" type="button" className="size-10" onClick={onUndo} disabled={count === 0} aria-label="Undo the last drawing" title="Undo (Ctrl+Z)">
            <UndoIcon />
          </Button>
          <Button variant="destructive" size="icon" type="button" className="size-10" onClick={onClear} disabled={count === 0} aria-label="Clear the clip's drawings" title="Clear the clip's drawings">
            <TrashIcon />
          </Button>
          <Button variant="outline" type="button" onClick={onDone} title="Stop drawing (D)">
            Done
          </Button>
        </div>
      </div>
      <p className={`px-1 text-sm ${canDraw ? "text-muted-foreground" : "font-medium text-coaching"}`} aria-live="polite">
        {canDraw && TOOL_HINTS[tool] ? `${TOOL_HINTS[tool]} ` : ""}
        {status}
      </p>
    </div>
  );
}
