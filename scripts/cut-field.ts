import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { apply, carryAnchors, feet, type FieldAnchor } from "../src/tracking/field";
import { readChunk } from "../src/tracking/import";
import type { TrackingFrame } from "../src/tracking/schema";

// Diagnostic, not the app: does a named player's place on the field carry over a scene cut? Each shot is mapped
// from its own field anchors (a mapping never crosses a cut), so a player's feet in the last mapped frame before a
// cut and the first one after are compared in metres. A pause in the drone's recording (a new flight) moves
// everyone; a pan the tracker took for a cut would leave them where they were.
//   npx tsx scripts/cut-field.ts --dir "<Film Room>/bbq" --film bbq --result "<Film Room>/bbq/bbq-result-v2/bbq-max-v2"
const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const dir = arg("--dir")!;
const film = arg("--film") ?? "bbq";
const result = arg("--result")!;
const naming = JSON.parse(readFileSync(join(dir, `naming-${film}.json`), "utf8")) as {
  sceneCuts: number[];
  labels: { trackId: number; playerId: string; startT: number; endT: number }[];
};
const header = JSON.parse(readFileSync(join(result, "header.json"), "utf8")) as {
  sync?: { youtube_offset_sec?: number };
  pipeline?: { camera_motion?: unknown };
};
const offset = header.sync?.youtube_offset_sec ?? 0;
const { anchors } = JSON.parse(readFileSync(join(dir, `field-${film}.json`), "utf8")) as { anchors: FieldAnchor[] };
const accepted = anchors.filter((a) => !a.proposed).map((a) => ({ ...a, t: a.t - offset }));
const chunkDir = join(result, "chunks");
const frames: TrackingFrame[] = readdirSync(chunkDir)
  .filter((f) => f.endsWith(".json.gz"))
  .sort()
  .flatMap((f) => readChunk(readFileSync(join(chunkDir, f))));
const cuts = [...naming.sceneCuts].sort((a, b) => a - b);
const maps = carryAnchors(frames, accepted, { sceneCuts: cuts, assumeStill: !header.pipeline?.camera_motion });

const playerAt = (trackId: number, t: number) => naming.labels.find((l) => l.trackId === trackId && l.startT <= t && t <= l.endT)?.playerId;
/** Each named player's field position in one frame. */
const positions = (k: number) => {
  const m = maps[k];
  const out = new Map<string, [number, number]>();
  if (!m) return out;
  for (const d of frames[k]!.dets) {
    const p = playerAt(d.track_id, frames[k]!.t);
    const xy = p ? apply(m.homography, feet(d.box)) : null;
    if (p && xy) out.set(p, xy);
  }
  return out;
};
const WINDOW = 3;
const all: number[] = [];
let mappedBoth = 0;
for (const c of cuts) {
  // Last mapped frame within WINDOW s before the cut and first within WINDOW s after.
  let before = -1;
  let after = -1;
  for (let k = 0; k < frames.length; k++) {
    const t = frames[k]!.t;
    if (t < c && t >= c - WINDOW && maps[k]) before = k;
    if (t >= c && t <= c + WINDOW && maps[k] && after < 0) after = k;
  }
  if (before < 0 || after < 0) {
    console.log(`cut ${c.toFixed(2)}: not mapped on ${before < 0 ? "the shot before" : "the shot after"}`);
    continue;
  }
  mappedBoth++;
  const a = positions(before);
  const b = positions(after);
  const moved = [...a].filter(([p]) => b.has(p)).map(([p, xy]) => Math.hypot(xy[0] - b.get(p)![0], xy[1] - b.get(p)![1]));
  all.push(...moved);
  const med = moved.length ? [...moved].sort((x, y) => x - y)[moved.length >> 1]! : NaN;
  console.log(
    `cut ${c.toFixed(2)}: ${(frames[after]!.t - frames[before]!.t).toFixed(2)} s apart, named ${a.size} before / ${b.size} after, ${moved.length} on both: median move ${med.toFixed(1)} m (${moved.map((m) => m.toFixed(0)).join(" ")})`,
  );
}
all.sort((x, y) => x - y);
console.log(
  `${cuts.length} cuts, ${mappedBoth} mapped on both sides; ${all.length} named players on both sides: median move ${all[all.length >> 1]?.toFixed(1)} m, under 3 m ${all.filter((m) => m < 3).length}`,
);
