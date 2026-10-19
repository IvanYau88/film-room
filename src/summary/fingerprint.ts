import { createHash } from "node:crypto";
import type { Clip } from "@/lib/types";

/**
 * Identifies the exact set of clips (and their content) a summary was written
 * from. Any add, delete or edit changes it, which is what marks a summary stale.
 */
export function clipsFingerprint(clips: Pick<Clip, "id" | "startSec" | "endSec" | "tag" | "note" | "updatedAt">[]): string {
  const rows = clips
    .map((c) => [c.id, c.startSec, c.endSec, c.tag, c.note, c.updatedAt].join("|"))
    .sort();
  return createHash("sha256").update(rows.join("\n")).digest("hex");
}
