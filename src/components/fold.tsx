"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { storedSetting, useStoredSetting, type StoredSetting } from "./stored-setting";

/**
 * A review panel that folds away: the title (and any buttons beside it) stay in the summary line, the rest
 * folds. Open by default; `useFoldMemory` remembers each panel's state per browser by `id`. Buttons and
 * checkboxes in `actions` work without folding the panel (a click on a control activates the control, not
 * the summary).
 */
export function Fold({
  id,
  label,
  title,
  actions,
  className = "",
  children,
}: {
  /** Names the panel in the per-browser memory (`data-fold`). */
  id: string;
  label: string;
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details open data-fold={id} aria-label={label} className={`panel group/fold rounded-xl p-3 ${className}`}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-baseline gap-2">
          <ChevronRight aria-hidden className="size-4 shrink-0 self-center text-muted-foreground transition-transform group-open/fold:rotate-90" />
          {title}
        </span>
        {actions && <span className="flex flex-wrap items-center gap-2">{actions}</span>}
      </summary>
      {children}
    </details>
  );
}

const foldKey = (id: string) => `film-room:fold:${id}`;

/**
 * Remembers, per browser, which panels the coach folded: every `details[data-fold]` inside `root`, including
 * panels that appear later (tracking loads, a tab is opened). Panels the coach never folded start open.
 */
export function useFoldMemory(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const read = (id: string): boolean | null => {
      try {
        const saved = localStorage.getItem(foldKey(id));
        return saved === null ? null : saved === "1";
      } catch {
        return null;
      }
    };
    const restore = (d: HTMLDetailsElement) => {
      if (d.dataset.foldRestored) return;
      d.dataset.foldRestored = "1";
      const open = read(d.dataset.fold!) ?? true;
      if (d.open !== open) d.open = open;
    };
    const restoreAll = () => el.querySelectorAll<HTMLDetailsElement>("details[data-fold]").forEach(restore);
    // `toggle` does not bubble; a capturing listener on the root still hears every panel's.
    const onToggle = (e: Event) => {
      const d = e.target as HTMLElement;
      if (!(d instanceof HTMLDetailsElement) || !d.dataset.fold || !d.dataset.foldRestored) return;
      try {
        localStorage.setItem(foldKey(d.dataset.fold), d.open ? "1" : "0");
      } catch {
        // Blocked storage: the panel just is not remembered.
      }
    };
    restoreAll();
    const observer = new MutationObserver(restoreAll);
    observer.observe(el, { childList: true, subtree: true });
    el.addEventListener("toggle", onToggle, true);
    return () => {
      observer.disconnect();
      el.removeEventListener("toggle", onToggle, true);
    };
  }, [root]);
}

const MIN_LIST = 120;
const DEFAULT_LIST = 288;
const LIST_STEP = 48;
const heights = new Map<string, StoredSetting<number>>();
function heightSetting(id: string) {
  let s = heights.get(id);
  if (!s) {
    s = storedSetting<number>(
      `film-room:list-height:${id}`,
      (raw) => {
        const n = raw === null ? NaN : Number(raw);
        return Number.isFinite(n) && n >= MIN_LIST ? Math.round(n) : DEFAULT_LIST;
      },
      (h) => String(h),
    );
    heights.set(id, s);
  }
  return s;
}

/**
 * A scrolling list with a handle under it: drag the handle (or focus it and use the arrow keys) to show more
 * or less of the list; double-click resets. The height is remembered per browser by `id`.
 */
export function ResizableList({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const setting = heightSetting(id);
  const [height, setHeight] = useStoredSetting(setting, DEFAULT_LIST);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ y: number; height: number } | null>(null);
  const clamp = (h: number) => Math.round(Math.max(MIN_LIST, Math.min(h, 4000)));

  return (
    <div>
      <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: height }}>
        {children}
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Resize the ${label} list`}
        aria-valuenow={height}
        aria-valuemin={MIN_LIST}
        title="Drag to show more of the list. Double-click to reset."
        tabIndex={0}
        className="group/grip flex h-4 cursor-row-resize touch-none select-none items-center justify-center rounded"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { y: e.clientY, height };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (start.current) setHeight(clamp(start.current.height + e.clientY - start.current.y));
        }}
        onPointerUp={() => {
          start.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDragging(false);
        }}
        onDoubleClick={() => setHeight(DEFAULT_LIST)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setHeight(clamp(height + (e.key === "ArrowDown" ? LIST_STEP : -LIST_STEP)));
        }}
      >
        <span
          aria-hidden
          className={`block h-1 w-12 rounded-full transition-colors ${
            dragging ? "bg-primary" : "bg-border group-hover/grip:bg-primary group-focus-visible/grip:bg-primary"
          }`}
        />
      </div>
    </div>
  );
}
