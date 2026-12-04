"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { loadOverlayFrames } from "./overlay-frames";
import { formatTime } from "@/lib/clip-range";
import { boxFromCorners, hiddenReasons, type CheckBox, type DetectorCheck, type HiddenReason } from "@/tracking/detector-checks";
import { contentRect, frameAt } from "@/tracking/overlay";
import type { TrackingRunInfo } from "@/tracking/types";
import { btn, btnPrimary } from "./ui";

/**
 * A frame being checked: the tracker's boxes (each kept, removed, or unsure), the boxes the coach added, and the
 * areas the coach drew as unsure (someone too far or dark to tell).
 */
export interface CheckDraft {
  t: number;
  /** `why`: the video leaves this person out (`hiddenReasons`); the checker still shows them, drawn grey. */
  tracker: { box: CheckBox; removed: boolean; unsure?: boolean; trackId?: number; why?: HiddenReason }[];
  added: CheckBox[];
  unsure?: CheckBox[];
}

/**
 * Load the tracking frame nearest t (YouTube time), every person in it, as a draft to check. `carry` is a checked
 * frame from the same shot whose unsure areas start this draft too, since the same background people tend to stay.
 */
export async function startCheck(
  filmId: string,
  run: TrackingRunInfo,
  t: number,
  existing?: DetectorCheck,
  carry?: DetectorCheck,
): Promise<CheckDraft | null> {
  // Everyone the tracker found (?all=1), and what the video shows of them, to mark who it leaves out.
  const window = `from=${t - 0.5}&to=${t + 0.5}`;
  const [{ frames }, shownFrames] = await Promise.all([
    loadOverlayFrames(`/api/films/${filmId}/tracking/frames?${window}&all=1`),
    loadOverlayFrames(`/api/films/${filmId}/tracking/frames?${window}`).then(
      (r) => r.frames,
      () => [],
    ),
  ]);
  const frame = frameAt(frames, t, 0.75 / run.processFps + 0.05);
  if (!frame) return null;
  const shown = shownFrames.find((f) => Math.abs(f.t - frame.t) < 1e-3) ?? null;
  const why = hiddenReasons(frame.boxes, shown?.boxes ?? null);
  const tracker = frame.boxes.map((b) => ({ box: b.box as CheckBox, removed: false, trackId: b.trackId, why: why.get(b.trackId) }));
  if (!existing) return { t: frame.t, tracker, added: [], unsure: carriedUnsure(carry, tracker.map((x) => x.box)) };
  // Checking again: the saved boxes the tracker also has stay kept (or unsure), the rest of the tracker's are
  // removed, and saved boxes the tracker does not have were added (or drawn as unsure).
  const same = (a: CheckBox, b: CheckBox) => a.every((v, k) => Math.abs(v - b[k]!) < 1e-3);
  const unsure = existing.unsure ?? [];
  return {
    t: frame.t,
    tracker: tracker.map((x) => {
      const isUnsure = unsure.some((b) => same(b, x.box));
      return { ...x, unsure: isUnsure, removed: !isUnsure && !existing.boxes.some((b) => same(b, x.box)) };
    }),
    added: existing.boxes.filter((b) => !tracker.some((x) => same(b, x.box))),
    unsure: unsure.filter((b) => !tracker.some((x) => same(b, x.box))),
  };
}

/**
 * The unsure areas of a nearby checked frame worth starting a new check with: the ones larger than a single
 * person (drawn over background people), not those that were one of that frame's own tracker boxes.
 */
export function carriedUnsure(carry: DetectorCheck | undefined, here: readonly CheckBox[]): CheckBox[] {
  if (!carry) return [];
  const same = (a: CheckBox, b: CheckBox) => a.every((v, k) => Math.abs(v - b[k]!) < 1e-3);
  const biggest = Math.max(0, ...carry.boxes.map((b) => b[2] * b[3]), ...here.map((b) => b[2] * b[3]));
  return carry.unsure.filter((u) => u[2] * u[3] > Math.max(biggest, 0.0004) * 2 && !here.some((b) => same(b, u)));
}

/**
 * Removes every box whose centre is inside `area` (tracker boxes are marked removed, added ones dropped). A
 * right click without a drag is a tiny area: it removes the boxes under the pointer.
 */
export function sweepRemove(d: CheckDraft, area: CheckBox): CheckDraft {
  const click = area[2] < 0.004 && area[3] < 0.004;
  const inside = (b: CheckBox) => {
    if (click) return area[0] >= b[0] && area[0] <= b[0] + b[2] && area[1] >= b[1] && area[1] <= b[1] + b[3];
    const cx = b[0] + b[2] / 2;
    const cy = b[1] + b[3] / 2;
    return cx >= area[0] && cx <= area[0] + area[2] && cy >= area[1] && cy <= area[1] + area[3];
  };
  return {
    ...d,
    tracker: d.tracker.map((x) => (inside(x.box) ? { ...x, removed: true, unsure: false } : x)),
    added: d.added.filter((b) => !inside(b)),
    unsure: (d.unsure ?? []).filter((b) => !inside(b)),
  };
}

/** A tracker box clicked: a click toggles "not a person", a Shift+click toggles "unsure"; the two exclude each other. */
export function clickBox<T extends { removed: boolean; unsure?: boolean }>(x: T, shift: boolean): T {
  if (shift) return { ...x, removed: false, unsure: !x.unsure };
  return { ...x, removed: !x.removed, unsure: false };
}

/** What a draft saves: every person's box, the unsure ones, and how many were added and removed. */
export function draftResult(d: CheckDraft): Omit<DetectorCheck, "id"> {
  const kept = d.tracker.filter((x) => !x.removed && !x.unsure).map((x) => x.box);
  const unsure = [...d.tracker.filter((x) => x.unsure).map((x) => x.box), ...(d.unsure ?? [])];
  return {
    t: d.t,
    boxes: [...kept, ...d.added],
    unsure,
    added: d.added.length,
    removed: d.tracker.filter((x) => x.removed).length,
  };
}

/**
 * The frame being checked, over the paused video: click a box that is not a person to remove it (click again to
 * keep it), drag around a person the tracker missed to add them, click an added box to take it away. Shift marks
 * what cannot be told: Shift+click a box, or Shift+drag around a speck, and training skips it.
 */
const WHY: Record<HiddenReason, string> = {
  hidden: "hidden on the video as not a player or off the field",
  "not-in-play": "left off the video here: off the field by the field lines",
};

export function CheckOverlay({
  run,
  draft,
  onChange,
  onRestore,
  onShowNotInPlay,
}: {
  run: TrackingRunInfo;
  draft: CheckDraft;
  onChange: (d: CheckDraft) => void;
  /** Put people the coach or the tracker hid back on the video (undo Not a player). */
  onRestore?: (trackIds: number[]) => void;
  /** Show people the field mapping puts off the field (Player tracking, "Show people off the field"). */
  onShowNotInPlay?: () => void;
}) {
  const hiddenIds = [...new Set(draft.tracker.flatMap((x) => (x.why === "hidden" && x.trackId != null ? [x.trackId] : [])))];
  const notInPlay = draft.tracker.filter((x) => x.why === "not-in-play").length;
  const rect = contentRect(run.width, run.height);
  // Left drag draws a missed person (with Shift, an unsure one); right drag sweeps an area and removes every box
  // centred in it.
  const [drag, setDrag] = useState<{ from: [number, number]; to: [number, number]; remove: boolean; unsure: boolean } | null>(
    null,
  );
  const at = (e: React.PointerEvent<HTMLDivElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const style = (b: CheckBox) => ({ left: `${b[0] * 100}%`, top: `${b[1] * 100}%`, width: `${b[2] * 100}%`, height: `${b[3] * 100}%` });
  const preview = drag ? boxFromCorners(drag.from, drag.to, drag.remove ? 0 : undefined) : null;

  return (
    <div className="absolute inset-0 z-10" aria-label="Checking this frame">
      <div
        className="absolute cursor-crosshair touch-none"
        style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDownCapture={(e) => {
          // A right press starts a sweep from anywhere, boxes included.
          if (e.button !== 2) return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = at(e);
          setDrag({ from: p, to: p, remove: true, unsure: false });
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.target !== e.currentTarget) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = at(e);
          setDrag({ from: p, to: p, remove: false, unsure: e.shiftKey });
        }}
        onPointerMove={(e) => drag && setDrag({ ...drag, to: at(e) })}
        onPointerUp={() => {
          const box = preview;
          const sweep = drag?.remove;
          const unsure = drag?.unsure;
          setDrag(null);
          if (!box) return;
          if (sweep) onChange(sweepRemove(draft, box));
          else if (unsure) onChange({ ...draft, unsure: [...(draft.unsure ?? []), box] });
          else onChange({ ...draft, added: [...draft.added, box] });
        }}
      >
        {draft.tracker.map((x, k) => (
          <button
            key={`t${k}`}
            type="button"
            aria-label={
              x.unsure
                ? "Unsure: Shift+click to undo"
                : x.removed
                  ? "Removed box: keep it after all"
                  : x.why
                    ? `Not a person: remove this box (${WHY[x.why]})`
                    : "Not a person: remove this box"
            }
            title={x.why && !x.removed && !x.unsure ? `Found by the tracker, ${WHY[x.why]}` : undefined}
            aria-pressed={x.removed}
            className={`absolute rounded-[2px] border-2 ${
              x.unsure
                ? "border-dotted border-amber-400 bg-amber-400/20"
                : x.removed
                  ? "border-dashed border-negative bg-negative/20"
                  : x.why
                    ? "border-dashed border-zinc-300/80 bg-zinc-400/10"
                    : "border-white/90"
            }`}
            style={{ ...style(x.box), minWidth: 10, minHeight: 14 }}
            onClick={(e) => onChange({ ...draft, tracker: draft.tracker.map((y, j) => (j === k ? clickBox(y, e.shiftKey) : y)) })}
          />
        ))}
        {onRestore &&
          draft.tracker.map((x, k) =>
            // One hidden person back on the video as a player, right on their box (the note's button puts back all).
            x.why === "hidden" && x.trackId != null && !x.removed && !x.unsure ? (
              <button
                key={`r${k}`}
                type="button"
                aria-label={`Restore as a player: track ${x.trackId}`}
                title="Put this person back on the video as a player, so they can be named"
                className="absolute z-10 -translate-y-full whitespace-nowrap rounded-[3px] bg-zinc-200 px-1.5 py-0.5 text-[11px] font-medium leading-none text-zinc-900 shadow hover:bg-white"
                style={{ left: `${x.box[0] * 100}%`, top: `calc(${x.box[1] * 100}% - 2px)` }}
                onClick={() => onRestore([x.trackId!])}
              >
                Restore
              </button>
            ) : null,
          )}
        {draft.added.map((b, k) => (
          <button
            key={`a${k}`}
            type="button"
            aria-label="Added person: remove"
            className="absolute rounded-[2px] border-2 border-positive bg-positive/15"
            style={style(b)}
            onClick={() => onChange({ ...draft, added: draft.added.filter((_, j) => j !== k) })}
          />
        ))}
        {(draft.unsure ?? []).map((b, k) => (
          <button
            key={`u${k}`}
            type="button"
            aria-label="Unsure area: remove"
            className="absolute rounded-[2px] border-2 border-dotted border-amber-400 bg-amber-400/20"
            style={style(b)}
            onClick={() => onChange({ ...draft, unsure: (draft.unsure ?? []).filter((_, j) => j !== k) })}
          />
        ))}
        {preview && (
          <span
            className={`pointer-events-none absolute border-2 border-dashed ${
              drag?.remove ? "border-negative bg-negative/10" : drag?.unsure ? "border-amber-400" : "border-positive"
            }`}
            style={style(preview)}
          />
        )}
      </div>
      <p className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-2 py-1 text-xs text-white">
        Drag around anyone without a box. Click a box that is not a person, or right-drag over several. Can&apos;t tell?
        Shift+click it, or Shift+drag around it.
      </p>
      {(hiddenIds.length > 0 || notInPlay > 0) && (
        <div className="absolute bottom-2 left-2 right-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-black/75 px-2 py-1 text-xs text-white sm:right-auto">
          <span>
            Grey dashed boxes: the tracker found them, but the video leaves them out
            {hiddenIds.length > 0 && notInPlay > 0
              ? ` (${hiddenIds.length} hidden, ${notInPlay} off the field here)`
              : hiddenIds.length > 0
                ? " (hidden as not a player or off the field)"
                : " (off the field here, by the field lines)"}
            . Training counts them as people unless you remove them.
          </span>
          {hiddenIds.length > 0 && onRestore && (
            <button type="button" className="underline hover:text-positive" onClick={() => onRestore(hiddenIds)}>
              Put {hiddenIds.length === 1 ? "them" : `all ${hiddenIds.length}`} back on the video
            </button>
          )}
          {notInPlay > 0 && onShowNotInPlay && (
            <button type="button" className="underline hover:text-positive" onClick={onShowNotInPlay}>
              Show people off the field
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Training the person detector: the frames checked so far, and the buttons to check this frame and to download
 * the labels for `tracker finetune` (tracker README, "Fine-tuning the detector").
 */
export function DetectorTrainingPanel({
  filmId,
  checks,
  draft,
  paused,
  busy,
  onCheck,
  onSave,
  onCancel,
  onDelete,
  onGo,
}: {
  filmId: string;
  checks: DetectorCheck[];
  draft: CheckDraft | null;
  paused: boolean;
  busy: boolean;
  onCheck: () => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: (c: DetectorCheck) => void;
  onGo: (t: number) => void;
}) {
  const [suggested, setSuggested] = useState<{ t: number; signals: number }[]>([]);
  // Read again after each check, so a checked moment drops off the list.
  useEffect(() => {
    let cancelled = false;
    api<{ frames: { t: number; signals: number }[] }>(`/api/films/${filmId}/tracking/checks/suggest`)
      .then((r) => !cancelled && setSuggested(r.frames))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [filmId, checks.length]);
  const added = checks.reduce((s, c) => s + c.added, 0);
  const removed = checks.reduce((s, c) => s + c.removed, 0);
  const people = draft ? draftResult(draft) : null;
  return (
    <details data-fold="train-detector" className="glass rounded-xl p-3 text-sm">
      <summary className="cursor-pointer font-semibold text-ink">
        Train the detector{" "}
        <span className="font-normal text-soft">
          ({checks.length} frame{checks.length === 1 ? "" : "s"} checked)
        </span>
      </summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-soft">
          Pause on a frame and check it: box anyone the tracker missed, remove boxes that are not people (bags, cones,
          shadows). Box everyone on or next to your field, the bench and sideline too; Shift+drag far background people
          (other fields, the stands) as unsure, so the score is about the people the tracker needs. If you cannot tell whether a far speck is a person, mark it unsure
          (Shift+click, or Shift+drag) instead of guessing; training skips it. A Shift+drag over background people is
          drawn again on your next check in the same shot; click it away if it no longer fits. About 100 frames per night, from different shots, lights and
          distances, make a useful set; a few frames from every shot beat many from one. Checked frames from several
          nights let the new detector be tested on a night it never saw.
        </p>
        {draft && people ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {formatTime(draft.t)}: {people.boxes.length} people ({people.added} added, {people.removed} removed
              {people.unsure.length ? `, ${people.unsure.length} unsure` : ""})
            </span>
            <button type="button" className={btnPrimary} disabled={busy} onClick={onSave}>
              Frame checked
            </button>
            <button type="button" className={btn} onClick={onCancel}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnPrimary} disabled={busy || !paused} onClick={onCheck} title={paused ? undefined : "Pause first"}>
              Check this frame
            </button>
            {checks.length > 0 && (
              <a className={btn} href={`/api/films/${filmId}/tracking/checks/export`} download>
                Download labels
              </a>
            )}
          </div>
        )}
        {!draft && suggested.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs text-soft">
              Suggested frames, where the tracker lost someone or a box flickered. They teach the detector the most:
            </p>
            <ul className="flex flex-wrap gap-1.5 text-xs" aria-label="Suggested frames">
              {suggested.map((f) => (
                <li key={f.t}>
                  <button
                    type="button"
                    className="rounded-md border border-line px-1.5 py-1 font-mono text-accent hover:border-accent"
                    onClick={() => onGo(f.t)}
                    title={`${f.signals} track ${f.signals === 1 ? "start, end or flicker" : "starts, ends and flickers"} nearby`}
                  >
                    {formatTime(f.t)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {checks.length > 0 && (
          <>
            <p className="text-xs text-soft">
              So far {added} missed {added === 1 ? "person" : "people"} added and {removed} false {removed === 1 ? "box" : "boxes"} removed.
            </p>
            <ul className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto text-xs" aria-label="Checked frames">
              {checks.map((c) => (
                <li key={c.id} className="flex items-center gap-1 rounded-md border border-line px-1.5 py-1">
                  <button type="button" className="tnum font-mono text-accent underline" onClick={() => onGo(c.t)}>
                    {formatTime(c.t)}
                  </button>
                  <span className="text-soft">
                    +{c.added} −{c.removed}
                  </span>
                  <button type="button" className="text-soft hover:text-negative" aria-label={`Remove the check at ${formatTime(c.t)}`} onClick={() => onDelete(c)}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
