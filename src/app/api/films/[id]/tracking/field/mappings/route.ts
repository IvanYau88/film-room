import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import type { Mat3 } from "@/tracking/field";
import { IN_PLAY_CONTEXT_SEC, loadFieldWindow, loadPlayWindow, playIn } from "@/tracking/field-load";
import type { LiveMappings } from "@/tracking/field-live";
import { shirtGroups } from "@/tracking/game-setup";
import { onlyInPlay } from "@/tracking/in-play";
import { buildOverlayFrames, packOverlayFrames } from "@/tracking/overlay";
import { sides, trackTeams } from "@/tracking/teams";
import { requireCoach, trackedRun } from "@/tracking/server";
import { toFileTime } from "@/tracking/schema";
import { HttpError, route, type Ctx, secondsWindow } from "../../../../../_lib";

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
  const { from, to } = secondsWindow(req, MAX_WINDOW_SEC);
  const url = new URL(req.url);
  const repo = await getRepo();
  const run = await trackedRun(repo, id);
  const offset = run.youtubeOffsetSec;
  const rings = url.searchParams.get("rings") === "1";
  if (rings && to - from > 30) throw new HttpError(400, "Rings need a window of at most 30 seconds.");
  const start = toFileTime(from, offset), end = toFileTime(to, offset);
  // The rings reuse the mapping's frames, judged with the film either side of them (the sideline's comings and goings).
  const playing = rings ? loadPlayWindow(repo, run, start, end, IN_PLAY_CONTEXT_SEC) : null;
  const [window, header, tracks, labels] = await Promise.all([
    playing ?? loadFieldWindow(repo, run, Math.max(0, start), end),
    repo.getTrackingHeader(run.id),
    rings ? repo.getTrackEnds(run.id) : [],
    rings ? repo.listTrackLabels(run.id) : [],
  ]);
  const { frames, mappings } = window;
  const index = new Map(window.anchors.map((a, k) => [a.id, k]));
  const body: LiveMappings = {
    t: frames.map((f) => Math.round((f.t + offset) * 1000) / 1000),
    h: mappings.map((m) => (m ? round(m.homography) : null)),
    a: mappings.map((m) => (m ? (index.get(m.anchorId) ?? -1) : -1)),
    anchors: window.anchors.map(({ id: anchorId, field, size }) => ({ id: anchorId, field, size })),
    colors: Object.fromEntries(shirtGroups(header).map((g) => [g.label, g.color])),
  };
  const play = await playing;
  if (!play) return NextResponse.json(body);
  const teams = trackTeams(tracks, labels, run.opponentTracks);
  // No name suggestions here: the rings show who is who, the naming is done on the review screen.
  const inPlay = playIn(play, run, {
    named: new Set(labels.map((l) => l.trackId)),
    teams: sides(teams, run.opponentTracks),
  });
  const visible = onlyInPlay(frames, inPlay);
  const shirts = tracks.map((t) => ({ ...t, team: teams.get(t.trackId) ?? null }));
  const overlay = buildOverlayFrames(visible, offset, labels, new Map(), shirts, run.hiddenTracks, run.opponentTracks);
  return NextResponse.json({ ...body, runId: run.id, overlay: packOverlayFrames(overlay) });
});
