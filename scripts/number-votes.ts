import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

// Jersey number reads -> per-track votes for PUT /api/films/<id>/tracking/numbers (README "Jersey numbers").
// Each READS.csv has one read per player box: n,t,x,y,w,h,read,conf (t file seconds, box normalized top-left
// x,y,w,h as in the tracker's chunks; conf optional). Several files add up. Each read goes to the track whose
// box overlaps it most (IoU at least --iou) in the tracker's frame at that time.
//   npx tsx scripts/number-votes.ts --result RESULT_DIR [--iou 0.5] [--conf 0] -o VOTES.json READS.csv...
const { values, positionals } = parseArgs({
  options: {
    result: { type: "string" },
    iou: { type: "string", default: "0.5" },
    conf: { type: "string", default: "0" },
    out: { type: "string", short: "o" },
  },
  allowPositionals: true,
});
if (!values.result || !values.out || positionals.length === 0) {
  console.error("usage: npx tsx scripts/number-votes.ts --result RESULT_DIR -o VOTES.json READS.csv...");
  process.exit(1);
}
type Box = [number, number, number, number];
interface Frame {
  t: number;
  dets: { track_id: number; box: Box }[];
}
const frames: Frame[] = [];
const chunkDir = join(values.result, "chunks");
for (const f of readdirSync(chunkDir).filter((f) => f.endsWith(".json.gz")).sort()) {
  frames.push(...(JSON.parse(gunzipSync(readFileSync(join(chunkDir, f))).toString("utf8")) as { frames: Frame[] }).frames);
}
frames.sort((a, b) => a.t - b.t);

const iou = (a: Box, b: Box) => {
  const iw = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const ih = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const i = iw * ih;
  const u = a[2] * a[3] + b[2] * b[3] - i;
  return u > 0 ? i / u : 0;
};
/** The tracker's frame within 20 ms of t. */
const frameAt = (t: number): Frame | null => {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  const near = [frames[lo - 1], frames[lo]].filter((f): f is Frame => !!f && Math.abs(f.t - t) < 0.02);
  return near.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0] ?? null;
};

/** CSV rows (quoted fields may hold commas and line breaks). */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") endCell();
    else if (c === "\n") {
      endCell();
      rows.push(row);
      row = [];
    } else if (c !== "\r") cell += c;
  }
  if (cell || row.length) {
    endCell();
    rows.push(row);
  }
  return rows;
}

const votes: Record<string, Record<string, number>> = {};
const stats = { reads: 0, kept: 0, lowConf: 0, noFrame: 0, noTrack: 0 };
for (const file of positionals) {
  const [head, ...rows] = csvRows(readFileSync(file, "utf8"));
  const col = (name: string) => head!.indexOf(name);
  const [ti, xi, yi, wi, hi, ri, ci] = ["t", "x", "y", "w", "h", "read", "conf"].map(col);
  for (const r of rows) {
    if (r.length < head!.length) continue;
    stats.reads++;
    const read = r[ri!]!.trim();
    if (!/^\d{1,2}$/.test(read)) continue;
    if (ci! >= 0 && Number(r[ci!]) < Number(values.conf)) {
      stats.lowConf++;
      continue;
    }
    const frame = frameAt(Number(r[ti!]));
    if (!frame) {
      stats.noFrame++;
      continue;
    }
    const box: Box = [Number(r[xi!]), Number(r[yi!]), Number(r[wi!]), Number(r[hi!])];
    let best: { iou: number; track: number } | null = null;
    for (const d of frame.dets) {
      const v = iou(box, d.box);
      if (!best || v > best.iou) best = { iou: v, track: d.track_id };
    }
    if (!best || best.iou < Number(values.iou)) {
      stats.noTrack++;
      continue;
    }
    const v = (votes[String(best.track)] ??= {});
    v[read] = (v[read] ?? 0) + 1;
    stats.kept++;
  }
}
writeFileSync(values.out, JSON.stringify(votes));
console.log({ ...stats, tracks: Object.keys(votes).length }, `wrote ${values.out}`);
