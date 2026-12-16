import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { anchorField, type Mat3 } from "@/tracking/field";
import { IN_PLAY_CONTEXT_SEC, loadFieldWindow } from "@/tracking/field-load";
import type { LiveMappings } from "@/tracking/field-live";
import { shirtGroups } from "@/tracking/game-setup";
import { inPlayByFrame, onlyInPlay } from "@/tracking/in-play";
import { buildOverlayFrames, packOverlayFrames } from "@/tracking/overlay";
import { sides, trackTeams } from "@/tracking/teams";
import { requireCoach } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/** Longest stretch one request may ask for, in seconds. */
const MAX_WINDOW_SEC = 60;

const round = (h: Mat3) => h.map((v) => Number(v.toPrecision(7))) as unknown as Mat3;

/**
 * Every processed frame's field mapping between ?from and ?to (YouTube seconds), so the field lines can be
 * drawn while the video plays and the Game view's rings lie flat on the grass. Accepted anchors only, as everywhere the field is read.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > MAX_WINDOW_SEC) {
    throw new HttpError(400, `from and to must be seconds, at most ${MAX_WINDOW_SEC} apart`);
  }
  const repo = await getRepo();
  const run = await repo.getTrackingRun(id);
  if (!run) throw new HttpError(404, "This film has no tracking");
  const offset = run.youtubeOffsetSec;
  const rings = url.searchParams.get("rings") === "1";
  if (rings && to - from > 30) throw new HttpError(400, "Rings need a window of at most 30 seconds.");
  const start = toFileTime(from, offset), end = toFileTime(to, offset);
  const pad = rings ? IN_PLAY_CONTEXT_SEC : 0;
  const [window, header, tracks, labels] = await Promise.all([
    loadFieldWindow(repo, run, Math.max(0, start - pad), end + pad),
    repo.getTrackingHeader(run.id),
    rings ? repo.getTrackEnds(run.id) : [],
    rings ? repo.listTrackLabels(run.id) : [],
  ]);
  // Reuse the mapping's frames for the rings. Keep the sideline context off the wire and skip name suggestions.
  const first = window.frames.findIndex((f) => f.t >= start);
  const past = window.frames.findIndex((f) => f.t > end);
  const lo = first < 0 ? window.frames.length : first;
  const hi = past < 0 ? window.frames.length : past;
  const frames = window.frames.slice(lo, hi);
  const mappings = window.mappings.slice(lo, hi);
  const index = new Map(window.anchors.map((a, k) => [a.id, k]));
  const body: LiveMappings = {
    t: frames.map((f) => Math.round((f.t + offset) * 1000) / 1000),
    h: mappings.map((m) => (m ? round(m.homography) : null)),
    a: mappings.map((m) => (m ? (index.get(m.anchorId) ?? -1) : -1)),
    anchors: window.anchors.map(({ id: anchorId, field, size }) => ({ id: anchorId, field, size })),
    colors: Object.fromEntries(shirtGroups(header).map((g) => [g.label, g.color])),
  };
  if (!rings) return NextResponse.json(body);
  const fields = new Map(window.anchors.map((a) => [a.id, anchorField(a)]));
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  const inPlay = inPlayByFrame(window.frames, window.mappings, (m) => fields.get(m.anchorId) ?? null, {
    hidden: new Set(run.hiddenTracks),
    named: new Set(labels.map((l) => l.trackId)),
    sceneCuts: run.sceneCuts,
    teams: sides(teams, run.opponentTracks),
  });
  const visible = onlyInPlay(frames, inPlay.slice(lo, hi));
  const shirts = tracks.map((t) => ({ ...t, team: teams.get(t.trackId) ?? null }));
  const overlay = buildOverlayFrames(visible, offset, labels, new Map(), shirts, run.hiddenTracks, run.opponentTracks);
  return NextResponse.json({ ...body, runId: run.id, overlay: packOverlayFrames(overlay) });
});
