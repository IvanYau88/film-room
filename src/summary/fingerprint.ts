import { createHash } from "node:crypto";
import type { Clip } from "@/lib/types";

/**
 * Identifies the exact set of clips, and the parts of them a summary is written from (times, tag and
 * note; never the coach note). Adding, deleting or changing one of those marks a summary stale.
 */
export function clipsFingerprint(clips: Pick<Clip, "id" | "startSec" | "endSec" | "tag" | "note">[]): string {
  const rows = clips.map((c) => [c.id, c.startSec, c.endSec, c.tag, c.note].join("|")).sort();
  return createHash("sha256").update(rows.join("\n")).digest("hex");
}
