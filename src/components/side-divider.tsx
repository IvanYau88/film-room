"use client";

import { useRef, useState, type RefObject } from "react";
import { clampSideWidth, SIDE_DEFAULT, SIDE_STEP } from "@/lib/side-width";

/**
 * The line between the video and the right-hand column: drag it, or focus it and use the arrow keys, to give
 * either side more room; double-click puts it back. Desktop only (the column stacks under the video below `lg`).
 */
export function SideDivider({
  layout,
  width,
  min,
  max,
  onChange,
  onDragging,
}: {
  /** The grid holding video, divider and column; the column's right edge is its right edge. */
  layout: RefObject<HTMLElement | null>;
  width: number;
  /** The narrowest and widest the column can be in the layout now (the video is held to the window's height). */
  min: number;
  max: number;
  onChange: (width: number) => void;
  /** While dragging, the page stops the YouTube frame from swallowing the pointer. */
  onDragging: (dragging: boolean) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; width: number } | null>(null);
  const layoutWidth = () => layout.current?.getBoundingClientRect().width;

  const finish = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    start.current = null;
    setDragging(false);
    onDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panels beside the video"
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      title="Drag to resize. Double-click to reset."
      tabIndex={0}
      className="group relative hidden w-3 cursor-col-resize touch-none select-none self-stretch rounded-full outline-offset-0 lg:block"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width };
        setDragging(true);
        onDragging(true);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        // Dragging left widens the column on the right.
        onChange(Math.max(min, clampSideWidth(start.current.width + start.current.x - e.clientX, layoutWidth())));
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onChange(clampSideWidth(SIDE_DEFAULT, layoutWidth()))}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? SIDE_STEP : e.key === "ArrowRight" ? -SIDE_STEP : 0;
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          onChange(e.key === "Home" ? max : min);
        } else if (step) {
          e.preventDefault();
          onChange(Math.max(min, clampSideWidth(width + step, layoutWidth())));
        }
      }}
    >
      <span
        aria-hidden
        className={`absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${
          dragging ? "bg-primary" : "bg-border group-hover:bg-primary group-focus-visible:bg-primary"
        }`}
      />
      {/* The grip stays in view while the page scrolls. */}
      <span
        aria-hidden
        className={`sticky top-[50dvh] mx-auto block h-10 w-1.5 rounded-full transition-colors ${
          dragging ? "bg-primary" : "bg-border group-hover:bg-primary group-focus-visible:bg-primary"
        }`}
      />
    </div>
  );
}
