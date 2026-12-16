/** Loads a film's tracking, field anchors and names from files into what the tactics code reads (lab use). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { anchorField, carryAnchors, type FieldAnchor } from "../../src/tracking/field";
import { inPlayByFrame, onlyInPlay } from "../../src/tracking/in-play";
import type { TrackEnds, TrackLabel } from "../../src/tracking/labels";
import type { TrackingFrame } from "../../src/tracking/schema";
import { trackTeams } from "../../src/tracking/teams";

export function loadFilm(resultDir: string, fieldFile: string, namingFile: string, useHidden = true, oursIs: "A" | "B" | null = null) {
  const header = JSON.parse(readFileSync(join(resultDir, "header.json"), "utf8"));
  const naming = JSON.parse(readFileSync(namingFile, "utf8")) as { tracks: TrackEnds[]; labels: TrackLabel[]; hidden: number[] };
  const frames: TrackingFrame[] = [];
  for (const f of readdirSync(join(resultDir, "chunks")).sort()) {
    frames.push(...(JSON.parse(gunzipSync(readFileSync(join(resultDir, "chunks", f))).toString()).frames as TrackingFrame[]));
  }
  const anchors = (JSON.parse(readFileSync(fieldFile, "utf8")).anchors as FieldAnchor[]).filter((a) => !a.proposed);
  const mappings = carryAnchors(frames, anchors, { sceneCuts: header.scene_cuts });
  const fields = new Map(anchors.map((a) => [a.id, anchorField(a)]));
  const hidden = new Set(useHidden ? naming.hidden : []);
  const names = new Set(naming.labels.map((l) => l.trackId));
  const teams = new Map([...trackTeams(naming.tracks, naming.labels, [])].map(([id, t]) => [id, oursIs && names.has(id) ? oursIs : t]));
  const inPlay = inPlayByFrame(frames, mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden,
    named: new Set(naming.labels.map((l) => l.trackId)),
    sceneCuts: header.scene_cuts,
    teams,
  });
  return {
    header, naming, anchors, mappings, hidden, inPlay,
    frames: onlyInPlay(frames, inPlay),
    field: anchorField(anchors[0]!),
    teams,
    cuts: header.scene_cuts as number[],
  };
}

import { fieldPaths, readThrows } from "../../src/tracking/possession-read";
import { holdsOf, pointsOf, possessionInPoint } from "../../src/tracking/possession";
export function readFilm(resultDir: string, fieldFile: string, namingFile: string, breaks: number[] = [], oursIs: "A" | "B" | null = null) {
  const d = loadFilm(resultDir, fieldFile, namingFile, false, oursIs);
  const { teams } = d;
  const paths = fieldPaths(d.frames, d.mappings, d.field);
  const throws = readThrows({ flights: d.header.disc.flights, frames: d.frames, mappings: d.mappings, field: d.field, teams, paths, aspect: d.header.video.width / d.header.video.height });
  const points = pointsOf(throws, [...d.cuts, ...breaks]);
  const calls = new Map(points.flatMap((p) => possessionInPoint(p)).map((c) => [c.flightId, c]));
  return { ...d, teams, paths, throws, points, calls, holds: points.flatMap((p) => holdsOf(p, calls)) };
}
