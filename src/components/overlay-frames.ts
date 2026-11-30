import { api } from "@/lib/api";
import { unpackOverlayFrames, type PackedOverlay } from "@/tracking/overlay";
import type { OverlayFrame } from "@/tracking/types";

/** The tracked boxes of a window (`GET .../tracking/frames`), which arrive packed. */
export async function loadOverlayFrames(url: string, init?: Parameters<typeof api>[1]): Promise<{ frames: OverlayFrame[] }> {
  return { frames: unpackOverlayFrames(await api<PackedOverlay>(url, init)) };
}
