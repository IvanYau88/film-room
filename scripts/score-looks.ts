// How well a film's looks tell its named players apart, from a naming export
// (GET /api/films/<id>/tracking/naming-export), with no database. For the held-out test film: run it after
// each `tracker reid` with a model that never saw that film, and compare with the last score.
//   npx tsx scripts/score-looks.ts export.json
// For each named track, its player is ranked by look against every player's median look in the other shots
// (`evaluateLooks`): right first and in the top three, the same measure as the tracker README's 76%.
import { readFileSync } from "node:fs";
import type { TrackEnds, TrackLabel } from "../src/tracking/labels";
import { lookDistance, medianLook } from "../src/tracking/links";
import { evaluateLooks, lookSamples } from "../src/tracking/look-metric";

const file = process.argv[2];
if (!file) {
  console.error("usage: npx tsx scripts/score-looks.ts EXPORT.json");
  process.exit(1);
}
const doc = JSON.parse(readFileSync(file, "utf8")) as {
  sceneCuts: number[];
  hidden: number[];
  tracks: TrackEnds[];
  labels: TrackLabel[];
  appearanceMethod?: string | null;
};
const hidden = new Set(doc.hidden);
const samples = lookSamples(
  doc.tracks.filter((t) => !hidden.has(t.trackId)),
  doc.labels.filter((l) => !hidden.has(l.trackId)),
  doc.sceneCuts,
);
const first = evaluateLooks(samples, () => null);

// Top three, by the same leave-one-shot-out ranking.
let top3 = 0;
let queries = 0;
for (const shot of new Set(samples.map((s) => s.shot))) {
  const others = new Map<string, number[][]>();
  for (const s of samples) if (s.shot !== shot) others.set(s.playerId, [...(others.get(s.playerId) ?? []), s.look]);
  const players = [...others].map(([id, looks]) => [id, medianLook(looks)!] as const);
  if (players.length < 2) continue;
  for (const s of samples) {
    if (s.shot !== shot || !others.has(s.playerId)) continue;
    const d = new Map(players.map(([id, look]) => [id, lookDistance(s.look, look)!]));
    const own = d.get(s.playerId)!;
    queries++;
    if ([...d.values()].filter((v) => v < own).length < 3) top3++;
  }
}
const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : "n/a");
console.log(
  JSON.stringify({
    looks: doc.appearanceMethod ?? "colour",
    namedTracks: samples.length,
    players: new Set(samples.map((s) => s.playerId)).size,
    rightFirst: pct(first.hits, first.queries),
    topThree: pct(top3, queries),
    meanRank: first.meanRank && Number(first.meanRank.toFixed(2)),
  }),
);
