"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { cropTransform, EMBED_SCALE, FULL_FRAME, MIN_ZOOM_SIZE, stageUiScale, zoomCropAt, type Crop } from "@/tracking/follow";
import { Button } from "@/components/ui/button";

const WHEEL_STEP = 1.25;
const BUTTON_STEP = 1.6;

function wholePicture(stage: HTMLDivElement) {
  stage.style.width = "";
  stage.style.height = "";
  stage.style.transform = "";
  stage.style.removeProperty("--ui-scale");
  stage.querySelector("iframe")?.style.removeProperty("pointer-events");
}

/**
 * Zoom on the video, to click exactly: while placing field anchors (`FieldOverlay`) and while naming players
 * (`TrackingOverlay`). The scroll wheel zooms around the pointer, a right-button drag moves around, and the
 * buttons zoom from the centre or back out. The video and everything drawn on it zoom as one layer
 * (`YouTubePlayer`'s stage), so a click still lands on the frame where it was clicked. The embed is laid out
 * `EMBED_SCALE` times larger while zoomed, so YouTube serves a sharper picture. Back to the whole picture
 * when it unmounts (the anchor is done, or naming ends).
 *
 * An iframe keeps its own wheel and pointer events, so at the whole picture only what is drawn over the
 * video (the marks layer, the players' boxes) starts a zoom, and YouTube's own clicks still work. Zoomed in,
 * the YouTube frame takes no pointer events, so the wheel and right-drag work anywhere on the picture.
 */
export function VideoZoom({
  getStage,
  hint,
}: {
  getStage: () => HTMLDivElement | null;
  /** Shown beside the buttons at the whole picture; null hides the buttons until zoomed in. */
  hint: string | null;
}) {
  const [crop, setCrop] = useState<Crop>(FULL_FRAME);
  const cropNow = useEffectEvent(() => crop);

  // The zoom on the stage: laid out large and scaled back down to show the crop.
  useEffect(() => {
    const el = getStage();
    if (!el) return;
    if (crop.size < 1) {
      el.style.width = `${EMBED_SCALE * 100}%`;
      el.style.height = `${EMBED_SCALE * 100}%`;
      el.style.transform = cropTransform(crop, 1 / EMBED_SCALE);
      el.style.setProperty("--ui-scale", String(stageUiScale(crop, 1 / EMBED_SCALE)));
      el.querySelector("iframe")?.style.setProperty("pointer-events", "none");
    } else {
      wholePicture(el);
    }
  }, [crop, getStage]);

  // Unmounting (the anchor is done, or naming ends) puts the picture back.
  useEffect(
    () => () => {
      const el = getStage();
      if (el) wholePicture(el);
    },
    [getStage],
  );

  // Wheel and right-drag on the video box (the stage's parent, which is not zoomed itself).
  useEffect(() => {
    const box = getStage()?.parentElement;
    if (!box) return;
    const at = (e: { clientX: number; clientY: number }): [number, number] => {
      const r = box.getBoundingClientRect();
      return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setCrop((c) => zoomCropAt(c, at(e), e.deltaY < 0 ? 1 / WHEEL_STEP : WHEEL_STEP));
    };
    let drag: { x: number; y: number; crop: Crop; id: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 2) return;
      e.preventDefault();
      drag = { x: e.clientX, y: e.clientY, crop: cropNow(), id: e.pointerId };
      box.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const r = box.getBoundingClientRect();
      const { crop: c } = drag;
      const x = c.x - ((e.clientX - drag.x) / r.width) * c.size;
      const y = c.y - ((e.clientY - drag.y) / r.height) * c.size;
      setCrop({ size: c.size, x: Math.min(1 - c.size, Math.max(0, x)), y: Math.min(1 - c.size, Math.max(0, y)) });
    };
    const onUp = () => {
      if (drag && box.hasPointerCapture(drag.id)) box.releasePointerCapture(drag.id);
      drag = null;
    };
    const noMenu = (e: MouseEvent) => e.preventDefault();
    box.addEventListener("wheel", onWheel, { passive: false });
    box.addEventListener("pointerdown", onDown);
    box.addEventListener("pointermove", onMove);
    box.addEventListener("pointerup", onUp);
    box.addEventListener("pointercancel", onUp);
    box.addEventListener("contextmenu", noMenu);
    return () => {
      box.removeEventListener("wheel", onWheel);
      box.removeEventListener("pointerdown", onDown);
      box.removeEventListener("pointermove", onMove);
      box.removeEventListener("pointerup", onUp);
      box.removeEventListener("pointercancel", onUp);
      box.removeEventListener("contextmenu", noMenu);
    };
  }, [getStage]);

  const zoomed = crop.size < 1;
  if (!zoomed && hint === null) return null;
  return (
    <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-lg bg-black/70 p-1 text-xs text-white">
      <span className="px-1.5" aria-live="polite">
        {zoomed ? `${(1 / crop.size).toFixed(1)}x · right-drag to move` : hint}
      </span>
      <Button variant="outline"
        type="button"
        className="min-h-8 px-2.5"
        aria-label="Zoom in"
        disabled={crop.size <= MIN_ZOOM_SIZE + 1e-6}
        onClick={() => setCrop((c) => zoomCropAt(c, [0.5, 0.5], 1 / BUTTON_STEP))}
      >
        +
      </Button>
      <Button variant="outline"
        type="button"
        className="min-h-8 px-2.5"
        aria-label="Zoom out"
        disabled={!zoomed}
        onClick={() => setCrop((c) => zoomCropAt(c, [0.5, 0.5], BUTTON_STEP))}
      >
        −
      </Button>
      {zoomed && (
        <Button variant="outline" type="button" className="min-h-8 px-2.5" onClick={() => setCrop(FULL_FRAME)}>
          Whole picture
        </Button>
      )}
    </div>
  );
}
