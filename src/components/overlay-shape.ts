import { storedSetting } from "./stored-setting";

/** How the tracking overlay draws people: their outline (when the tracker made one) or a box. */
export type OverlayShape = "outlines" | "boxes";

export const overlayShapeSetting = storedSetting<OverlayShape>(
  "film-room:overlay-shape",
  (raw) => (raw === "boxes" ? "boxes" : "outlines"),
  (shape) => (shape === "outlines" ? null : shape),
);
