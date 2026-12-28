// The real 45 s tracking fixture as an import source, shared by the end-to-end seed and the dev site's (scripts/seed-dev-site.ts).
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import type { TrackingSource } from "../src/tracking/import";

/** An oval person outline: 32 points around the box, clockwise from the top (`src/tracking/outline.ts`). */
const OVAL = Buffer.from(
  Array.from({ length: 32 }, (_, k) => {
    const a = (k / 32) * 2 * Math.PI;
    return [Math.round(127.5 + 127.5 * Math.sin(a)), Math.round(127.5 - 127.5 * Math.cos(a))];
  }).flat(),
).toString("base64");

const FIXTURE = new URL("../tracker/tests/fixtures/schema/real-run/", import.meta.url);
export const trackedFilm: TrackingSource = {
  header: async () => {
    const header = JSON.parse(readFileSync(new URL("header.json", FIXTURE), "utf8"));
    header.chunks.items = header.chunks.items.slice(0, 1); // only the first chunk is in the fixtures
    // Twenty short disc flights in the first chunk, so the Throws panel has a list to scroll.
    header.disc = {
      method: "motion",
      version: 1,
      params: {},
      candidates: 40,
      flights: Array.from({ length: 20 }, (_, i) => ({
        flight_id: i + 1,
        first_t: 0.5 + i * 0.45,
        last_t: 0.8 + i * 0.45,
        points: [
          { t: 0.5 + i * 0.45, xy: [0.3, 0.5] },
          { t: 0.8 + i * 0.45, xy: [0.6, 0.45] },
        ],
        speed: 0.8,
        thrower_track_id: null,
        receiver_track_id: null,
        estimate: true,
      })),
    };
    // A crossing that tracker reid thought swapped, for "Likely swaps in the film" (its test names track 13 itself).
    header.swap_checks = [{ a: 13, b: 15, start_t: 4, end_t: 5, ratio: 0.3 }];
    return header;
  },
  // The fixture predates person outlines: every detected box gets an oval one, as the tracker would write it.
  chunk: async () => {
    const chunk = JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", FIXTURE))).toString("utf8"));
    for (const f of chunk.frames) for (const d of f.dets) if (!d.interp) d.outline = OVAL;
    return gzipSync(JSON.stringify(chunk));
  },
};
