"use client";

import { ChevronLeft, ChevronRight, Ellipsis, Fullscreen, Pause, RectangleHorizontal } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useApi } from "@/hooks/use-load";
import type { AgentEvent } from "@/agent/types";
import { api } from "@/lib/api";
import { readyDrafts } from "@/lib/ready-drafts";
import { filterClips, NO_FILTER, type ClipFilter } from "@/lib/clip-filter";
import { SavedClipFilter } from "./saved-clip-filter";
import { withPlayer } from "@/lib/bulk-players";
import { BulkPlayersBar } from "./bulk-players";
import { useCountedTitle } from "./use-counted-title";
import { FilmPlayersSummary } from "./film-players";
import { clipsCsv, csvFileName } from "@/lib/clips-csv";
import { filmName } from "@/lib/film-title";
import { filmTeams, isOurs, ourTeamOnly, rosterFor } from "@/lib/teams";
import { clampSideWidth, minSideWidth, parseSideWidth, SIDE_DEFAULT, sideWidthFor } from "@/lib/side-width";
import { pointSpans } from "@/lib/timeline";
import { loadOverlayFrames } from "./overlay-frames";
import { completeMark, formatTime } from "@/lib/clip-range";
import type { Clip, Film, Player } from "@/lib/types";
import type { PenColor, PenTool, Stroke } from "@/pen/strokes";
import type { SpeechConfig } from "@/voice/config";
import { useVoiceAgent, type TurnResult } from "@/voice/use-voice-agent";
import { ClipCard } from "./clip-card";
import { ClipEditor, type ClipFormValue, type ClipPatch } from "./clip-editor";
import { FilmHeader } from "./film-header";
import { FollowView } from "./follow-view";
import { PenIcon, PenToolbar } from "./pen-toolbar";
import { StrokeLayer } from "./stroke-layer";
import { Timeline } from "./timeline";
import { FindAll } from "./find-all";
import { TrackIdentify, type LabelScope } from "./track-identify";
import { FieldOverlay, type AnchorDraft } from "./field-overlay";
import { FieldPanel, type FieldInfo } from "./field-panel";
import { TrackingOverlay } from "./tracking-overlay";
import { ThrowsPanel } from "./throws-panel";
import { GoalsPanel, type GoalDraft } from "./goals-panel";
import { ScoringPanel } from "./scoring-panel";
import { TrackingPanel, type TrackingState } from "./tracking-panel";
import { useClipStrokes } from "@/hooks/use-clip-strokes";
import { WorkloadPanel } from "./workload-panel";
import { FieldMap } from "./field-map";
import { GameHud, GameRings } from "./game-view";
import type { Followed } from "@/tracking/field-map";
import { NamingProgressPanel } from "./naming-progress";
import { Analytics } from "./analytics";
import type { AnalyticsData } from "@/tracking/analytics";
import { StatsSoFarPanel } from "./stats-so-far";
import { CutsPanel, type CutDraft } from "./cuts-panel";
import { TacticsPanel } from "./tactics-panel";
import { CrossingsPanel } from "./crossings-panel";
import { SectionsPanel } from "./sections-panel";
import { ReviewTabs, type ReviewTab, type TabInfo } from "./review-tabs";
import { VideoZoom } from "./video-zoom";
import { MainFollow } from "./main-follow";
import { useFoldMemory } from "./fold";
import { SideDivider } from "./side-divider";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { CheckOverlay, DetectorTrainingPanel, draftResult, startCheck, type CheckDraft } from "./check-frame";
import type { DetectorCheck } from "@/tracking/detector-checks";
import type { Section } from "@/lib/sections";
import type { FilmGoal } from "@/lib/goals";
import { shotsOf } from "@/tracking/workload";
import { shotIndexAt, shotStarts } from "@/tracking/shots";
import type { LikelySwap } from "@/tracking/swaps";
import type { Area } from "@/tracking/area-hide";
import { prefetchLikely } from "./likely-cache";
import { Loupe } from "./loupe";
import { GameSetup } from "./game-setup";
import { StatLogPanel } from "./stat-log-panel";
import { MeetTeam } from "./meet-team";
import { NumbersPanel } from "./numbers-panel";
import { NameMoment } from "./name-moment";
import { currentItem, NamePlayers, QueueCard, type QueueState } from "./name-queue";
import type { OddName } from "@/tracking/odd-names";
import type { QueueItem } from "@/tracking/queue";
import type { Throw } from "@/tracking/throws";
import type { OverlayBox } from "@/tracking/types";
import { SpeedControl, useSpeed } from "./speed-control";
import { saveFile, textDataUrl } from "./save-file";
import { MicButton, VoicePanel } from "./voice-panel";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";
import { PlayIcon } from "@/components/tags";
import { Button } from "@/components/ui/button";
import { Key } from "@/components/ui/key";
import { NativeSelect } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { cn } from "@/lib/utils";

interface Props {
  film: Film;
  initialClips: Clip[];
  roster: Player[];
  /** Other teams on the roster, to pick which teams play in this film. */
  teams?: string[];
  speech: SpeechConfig;
  /** Present only while tracking is enabled on the server; without it the screen works as before. */
  tracking?: TrackingState;
  /**
   * An admin also names players on the video, sets up the field and sees the tracker's own panels. A coach
   * sees the names, the map, the stats and the throws that work gives them, and changes none of it.
   */
  admin: boolean;
}

const NO_STROKES: Stroke[] = [];
const NO_SECTIONS: Section[] = [];
const NO_THROWS: Throw[] = [];
const NO_GOALS: FilmGoal[] = [];
const NO_CHECKS: DetectorCheck[] = [];

/** The column beside the film may be scrolled down its clips when something new opens at its top. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

const byStart = (a: Clip, b: Clip) => a.startSec - b.startSec || a.createdAt.localeCompare(b.createdAt);

/** Seconds into a shot to pause at: past the cut, where the drone has settled and tracks have started. */
const SHOT_SETTLE_SEC = 3;

// Per-browser review settings (`stored-setting.ts`).
/** Theater: the video spans the window, with every panel below it. Off by default: film, panels and timeline share the window. */
const theaterSetting = storedSetting<boolean>("film-room:theater", (raw) => raw === "1", (on) => (on ? "1" : "0"));
/** The tab the coach last opened. */
const tabSetting = storedSetting<ReviewTab | null>("film-room:review-tab", (raw) => (raw as ReviewTab | null) ?? null, (t) => t);
/** The width of the panel column beside the video (theater off, desktop). */
const sideWidthSetting = storedSetting<number>("film-room:side-width", parseSideWidth, (w) => String(w));

export function ReviewClient({ film: initialFilm, initialClips, roster, teams = [], speech, tracking: initialTracking, admin }: Props) {
  const playerRef = useRef<PlayerHandle>(null);
  const [film, setFilm] = useState(initialFilm);
  // Names just given, shown before the server's boxes come back (`TrackingOverlay`).
  // The panel's magnifier is loaded at the first pick and kept while the video stays paused.
  const [panelLoupe, setPanelLoupe] = useState(false);
  const [pendingNames, setPendingNames] = useState<{ untilVersion: number; names: ReadonlyMap<number, string | null> } | null>(null);
  // "Name everyone here": its proposed names, shown on the boxes until confirmed, and the row being looked at.
  const [momentNames, setMomentNames] = useState<ReadonlyMap<number, string> | null>(null);
  const [momentFocus, setMomentFocus] = useState<number | null>(null);
  const [clips, setClips] = useState(initialClips);
  const [nowSec, setNowSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  // Nothing is drawn over YouTube's poster image: boxes and lines wait for the video's first frame.
  const [started, setStarted] = useState(false);
  // Theater off (the default): the video, the clips and other panels in a column beside it that the coach can
  // widen, the timeline under both. Theater on: the video spans the window and everything is below it.
  const [theater] = useStoredSetting(theaterSetting, false);
  const speed = useSpeed();
  const toggleTheater = useCallback(() => theaterSetting.set(!theaterSetting.get()), []);
  const [tabChoice, setTab] = useStoredSetting(tabSetting, null);
  const [storedSideWidth, setSideWidth] = useStoredSetting(sideWidthSetting, SIDE_DEFAULT);
  const [layoutWidth, setLayoutWidth] = useState<number | undefined>(undefined);
  const [viewportHeight, setViewportHeight] = useState<number | undefined>(undefined);
  const [resizing, setResizing] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = layoutRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setLayoutWidth(entry!.contentRect.width));
    observer.observe(el);
    const onResize = () => setViewportHeight(window.innerHeight);
    onResize();
    window.addEventListener("resize", onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);
  const sideWidth = sideWidthFor(storedSideWidth, layoutWidth, viewportHeight);

  const [tracking, setTracking] = useState(initialTracking);
  const [showTracking, setShowTracking] = useState(true);
  // Follow one player on the main video (`MainFollow`): the embed and its overlays zoom onto them.
  const [followId, setFollowId] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const getStage = useCallback(() => stageRef.current, []);
  // Sideline people are left off the video where the field is mapped (`in-play.ts`), unless the coach asks.
  const [showOffField, setShowOffField] = useState(false);
  const [picked, setPicked] = useState<{ box: OverlayBox; atSec: number } | null>(null);
  const [labelVersion, setLabelVersion] = useState(0);
  /** Practice sections of this film (`src/lib/sections.ts`), read once the screen opens. */
  const sectionsLoad = useApi<{ sections: Section[] }>(`/api/films/${film.id}/sections`);
  const sections = sectionsLoad.data?.sections ?? NO_SECTIONS;
  /** Goals the coach marked (`src/lib/goals.ts`). */
  const goalsLoad = useApi<{ goals: FilmGoal[] }>(`/api/films/${film.id}/goals`);
  const goals = goalsLoad.data?.goals ?? NO_GOALS;

  // A line after an action; `actions` are quick fixes for it (Undo, "Other team instead").
  const [notice, setNotice] = useState<{
    text: string;
    box?: OverlayBox;
    atSec?: number;
    findPlayerId?: string;
    actions?: { label: string; run: () => void }[];
    /** Stays as the naming queue moves on (the answer to an Undo). */
    keep?: boolean;
  } | null>(null);
  // "Find all of <name>": the player being looked for, and the track a row of that list is showing.
  const [finding, setFinding] = useState<string | null>(null);
  const [shownTrack, setShownTrack] = useState<number | null>(null);
  const [followClip, setFollowClip] = useState<Clip | null>(null);
  // The coach's copy of the original file, for follow-crop. Chosen per visit; it never leaves the device.
  const [reviewFile, setReviewFile] = useState<File | null>(null);
  const [durationSec, setDurationSec] = useState(film.durationSec ?? 0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [composer, setComposer] = useState<{ start: number; end: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activity, setActivity] = useState<Array<{ id: number; event: AgentEvent }>>([]);
  const activityId = useRef(0);
  const savedDuration = useRef(film.durationSec !== null);
  const [drawing, setDrawing] = useState(false);
  const [penTool, setPenTool] = useState<PenTool>("pen");
  const [penColor, setPenColor] = useState<PenColor>("yellow");
  const { strokes, load: loadStrokes, update: setClipStrokes } = useClipStrokes(setError);
  const strokeQueue = useRef<Promise<void>>(Promise.resolve());
  // Bumped each time a clip is played from its card, so its paused-frame drawings pause again.
  const [playPass, setPlayPass] = useState(0);

  const getTime = useCallback(() => playerRef.current?.getTime() ?? 0, []);

  const showEvents = useCallback((events: AgentEvent[]) => {
    const fresh = events.map((event) => ({ id: ++activityId.current, event }));
    setActivity((a) => [...fresh.reverse(), ...a].slice(0, 4));
  }, []);

  const onTurn = useCallback(
    ({ events, clips: next }: TurnResult) => {
      setClips(next);
      showEvents(events);
    },
    [showEvents],
  );

  const voice = useVoiceAgent({ filmId: film.id, roster, speech, getVideoTime: getTime, onTurn });
  const { status: voiceStatus, start: startVoice, stop: stopVoice } = voice;
  const toggleVoice = useCallback(
    () => (voiceStatus === "idle" ? void startVoice() : stopVoice()),
    [voiceStatus, startVoice, stopVoice],
  );

  const providers = useMemo(
    () => [
      { id: "whisper" as const, label: "In-browser Whisper (free)" },
      ...(speech.deepgramAvailable ? [{ id: "deepgram" as const, label: "Deepgram" }] : []),
    ],
    [speech.deepgramAvailable],
  );

  const pending = useMemo(() => clips.filter((c) => c.status === "pending").sort(byStart), [clips]);
  // "(2) Practice - Film Room" in the tab while drafts wait.
  useCountedTitle(pending.length);
  const ready = useMemo(() => readyDrafts(pending), [pending]);
  const accepted = useMemo(() => clips.filter((c) => c.status === "accepted").sort(byStart), [clips]);
  // The saved list narrowed to one kind and/or player (the CSV still has every clip).
  const [savedFilter, setSavedFilter] = useState<ClipFilter>(NO_FILTER);
  const shownSaved = useMemo(() => filterClips(accepted, savedFilter), [accepted, savedFilter]);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const saveGoal = async (goal: GoalDraft): Promise<boolean> =>
    (await run(async () => {
      goalsLoad.set(await api<{ goals: FilmGoal[] }>(`/api/films/${film.id}/goals`, { method: "PUT", body: goal }));
      return true;
    })) ?? false;

  const deleteGoal = (goal: FilmGoal) =>
    run(async () => {
      goalsLoad.set(await api<{ goals: FilmGoal[] }>(`/api/films/${film.id}/goals?id=${goal.id}`, { method: "DELETE" }));
    });

  const saveSections = (next: Section[]) =>
    run(async () => {
      sectionsLoad.set(await api<{ sections: Section[] }>(`/api/films/${film.id}/sections`, { method: "PUT", body: { sections: next } }));
    });

  // Frames checked for training the person detector (`check-frame.tsx`), and the frame being checked.
  const hasRun = Boolean(initialTracking?.run);
  const checksLoad = useApi<{ checks: DetectorCheck[] }>(hasRun && admin ? `/api/films/${film.id}/tracking/checks` : null);
  const checks = checksLoad.data?.checks ?? NO_CHECKS;
  const [checkDraft, setCheckDraft] = useState<CheckDraft | null>(null);
  const saveCheck = () =>
    run(async () => {
      if (!checkDraft) return;
      checksLoad.set(await api<{ checks: DetectorCheck[] }>(`/api/films/${film.id}/tracking/checks`, { method: "PUT", body: draftResult(checkDraft) }));
      setCheckDraft(null);
    });
  const deleteCheck = (c: DetectorCheck) =>
    run(async () => {
      checksLoad.set(await api<{ checks: DetectorCheck[] }>(`/api/films/${film.id}/tracking/checks?id=${c.id}`, { method: "DELETE" }));
    });

  const replace = (clip: Clip) => setClips((cs) => cs.map((c) => (c.id === clip.id ? clip : c)));

  // A clip plays once its drawings are in (or after a short wait), so a drawing on its first frame still pauses there.
  const playSeq = useRef(0);
  const playClip = useCallback(
    (clip: Clip) => {
      setActiveId(clip.id);
      setPlayPass((n) => n + 1);
      const seq = ++playSeq.current;
      void loadStrokes(clip.id).then(() => {
        if (seq === playSeq.current) playerRef.current?.playClip({ start: clip.startSec, end: clip.endSec });
      });
    },
    [loadStrokes],
  );

  const saveClip = (clip: Clip, patch: ClipPatch) =>
    run(async () => {
      const { clip: updated } = await api<{ clip: Clip }>(`/api/clips/${clip.id}`, { method: "PATCH", body: patch });
      replace(updated);
    });

  const acceptClip = (clip: Clip) => saveClip(clip, { status: "accepted", unresolved: [] });

  /** Accept every draft with no name left to settle, one request each; stops at the first that fails. */
  const acceptReady = (ready: readonly Clip[]) =>
    run(async () => {
      for (const clip of ready) {
        const { clip: updated } = await api<{ clip: Clip }>(`/api/clips/${clip.id}`, { method: "PATCH", body: { status: "accepted", unresolved: [] } });
        replace(updated);
      }
    });

  // Selecting saved clips to add or remove a player on all of them at once.
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const toggleSelected = (clip: Clip) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(clip.id)) next.delete(clip.id);
      else next.add(clip.id);
      return next;
    });
  const bulkPlayer = (playerId: string, add: boolean) =>
    run(async () => {
      for (const clip of clips.filter((c) => selected?.has(c.id))) {
        const playerIds = withPlayer(clip.playerIds, playerId, add);
        if (!playerIds) continue;
        const { clip: updated } = await api<{ clip: Clip }>(`/api/clips/${clip.id}`, { method: "PATCH", body: { playerIds } });
        replace(updated);
      }
    });

  const deleteClip = (clip: Clip) => {
    if (clip.status === "accepted" && !window.confirm("Delete this clip? This cannot be undone.")) return;
    run(async () => {
      await api(`/api/clips/${clip.id}`, { method: "DELETE" });
      setClips((cs) => cs.filter((c) => c.id !== clip.id));
      setActiveId((id) => (id === clip.id ? null : id));
    });
  };

  // A copy of a saved clip, opened in its editor, for a second lesson from the same play. Drawings stay on the original.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const duplicateClip = (c: Clip) =>
    run(async () => {
      const { clip } = await api<{ clip: Clip }>(`/api/films/${film.id}/clips`, {
        body: { startSec: c.startSec, endSec: c.endSec, tag: c.tag, note: c.note, coachNote: c.coachNote, status: "accepted", playerIds: c.playerIds },
      });
      setClips((cs) => [...cs, clip]);
      setCopiedId(clip.id);
    });

  const createClip = (value: ClipFormValue) =>
    run(async () => {
      const { clip } = await api<{ clip: Clip }>(`/api/films/${film.id}/clips`, { body: value });
      setClips((cs) => [...cs, clip]);
      setComposer(null);
      setMarkStart(null);
    });

  const activeClip = useMemo(() => {
    const clip = clips.find((c) => c.id === activeId);
    return clip && nowSec >= clip.startSec - 1 && nowSec <= clip.endSec + 1 ? clip : null;
  }, [clips, activeId, nowSec]);

  const names = useMemo(() => new Map(roster.map((p) => [p.id, p.name])), [roster]);
  // Drone shots in YouTube time, for previous/next shot ([ and ]).
  const shotRunInfo = tracking?.run ?? null;
  const shots = useMemo(
    () => (shotRunInfo ? shotStarts(shotRunInfo.sceneCuts, shotRunInfo.trackedSpan, shotRunInfo.youtubeOffsetSec) : []),
    [shotRunInfo],
  );

  // Drawing is on the clip being reviewed (played from its card or the timeline), once its drawings are in.
  const activeStrokes = activeClip ? strokes.get(activeClip.id) : undefined;
  const drawClip = activeClip && activeStrokes ? activeClip : null;
  const strokesOf = (clip: Clip) => strokes.get(clip.id) ?? [];

  /** Strokes are saved one request at a time, in the order drawn, so an undo never overtakes its save. */
  const queueStrokeSave = (request: () => Promise<unknown>, undo: () => void, what: string) => {
    strokeQueue.current = strokeQueue.current.then(async () => {
      try {
        await request();
      } catch (e) {
        undo();
        setError(`${what}: ${e instanceof Error ? e.message : "something went wrong"}`);
      }
    });
  };

  const addStroke = (clip: Clip, stroke: Stroke) => {
    setClipStrokes(clip.id, (list) => [...list, stroke]);
    const { id, ...body } = stroke;
    queueStrokeSave(
      () => api(`/api/clips/${clip.id}/strokes/${id}`, { method: "PUT", body }),
      () => setClipStrokes(clip.id, (list) => list.filter((s) => s.id !== id)),
      "Could not save the drawing",
    );
  };

  const undoStroke = (clip: Clip) => {
    const list = strokesOf(clip);
    const last = list[list.length - 1];
    if (!last) return;
    setClipStrokes(clip.id, (l) => l.filter((s) => s.id !== last.id));
    queueStrokeSave(
      () => api(`/api/clips/${clip.id}/strokes/${last.id}`, { method: "DELETE" }),
      () => setClipStrokes(clip.id, (l) => [...l, last]),
      "Could not undo the drawing",
    );
  };

  const clearStrokes = (clip: Clip) => {
    const list = strokesOf(clip);
    if (!list.length || !window.confirm(`Clear ${list.length === 1 ? "the drawing" : `all ${list.length} drawings`} on this clip?`)) return;
    setClipStrokes(clip.id, () => []);
    queueStrokeSave(
      () => api(`/api/clips/${clip.id}/strokes`, { method: "DELETE" }),
      () => setClipStrokes(clip.id, () => list),
      "Could not clear the drawings",
    );
  };

  const toggleDrawing = useCallback(() => setDrawing((d) => !d), []);
  const undoRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    undoRef.current = drawing && drawClip ? () => undoStroke(drawClip) : null;
  });

  const addPlayerToClip = async (clip: Clip, playerId: string) => {
    if (clip.playerIds.includes(playerId)) return;
    const { clip: updated } = await api<{ clip: Clip }>(`/api/clips/${clip.id}`, {
      method: "PATCH",
      body: { playerIds: [...clip.playerIds, playerId] },
    });
    replace(updated);
  };

  // A box that already has a name: one click adds that player to the clip being reviewed.
  const onPickBox = (box: OverlayBox, atSec: number) => {
    if (box.playerId && activeClip) {
      const name = names.get(box.playerId) ?? "Player";
      const already = activeClip.playerIds.includes(box.playerId);
      void run(async () => {
        await addPlayerToClip(activeClip, box.playerId!);
        setPicked(null);
        setNotice({ text: already ? `${name} is already in this clip.` : `Added ${name} to the clip.`, box, atSec });
      });
      return;
    }
    setNotice(null);
    setShownTrack(null);
    setPicked({ box, atSec });
    setPanelLoupe(true);
  };

  const findAll = (playerId: string) => {
    setPicked(null);
    setNotice(null);
    setFinding(playerId);
  };

  const showTrack = (trackId: number, atSec: number) => {
    const player = playerRef.current;
    if (!player) return;
    player.pauseAt(atSec);
    setShowTracking(true);
    setShownTrack(trackId);
  };

  const onNamedInBulk = useCallback(() => setLabelVersion((v) => v + 1), []);

  // "Not them" to the name the panel offers first: remembered for the track, then the question is asked again
  // with that name left out.
  const notThem = (playerId: string) => {
    if (!picked) return;
    const { box } = picked;
    void run(async () => {
      await api(`/api/films/${film.id}/tracking/moment`, { method: "POST", body: { names: [], notThem: [{ trackId: box.trackId, playerId }] } });
      setNotice({ text: `Not ${names.get(playerId) ?? "them"}: they will not be offered for this person again.` });
      setLabelVersion((v) => v + 1);
      const item = currentItem(queueRef.current);
      if (item?.trackId === box.trackId) reviewItem(item);
      else setPicked(null);
    });
  };

  const assignTrack = (playerId: string | null, scope: LabelScope, addToClip: boolean) => {
    if (!picked) return;
    const { box, atSec } = picked;
    // Show the name at once and close the panel; the server's boxes replace it when they arrive.
    setPendingNames((p) => ({
      untilVersion: labelVersion + 1,
      names: new Map(p && p.untilVersion > labelVersion ? p.names : []).set(box.trackId, playerId),
    }));
    setPicked(null);
    const name = playerId ? names.get(playerId) : null;
    setNotice({
      text: name ? `Named ${name} at ${formatTime(atSec)}${addToClip ? ", added to the clip" : ""}.` : `Cleared the name at ${formatTime(atSec)}.`,
      findPlayerId: playerId ?? undefined,
    });
    // "Name players": naming the item's box answers it; once the name is saved, the queue moves on.
    const item = currentItem(queueRef.current);
    const answers = item?.trackId === box.trackId ? item : null;
    if (answers?.kind === "check" && playerId) confirmOdd(box.trackId, playerId);
    void run(async () => {
      try {
        const res = await api<{ cleared: Array<{ trackId: number; startT: number; endT: number }>; trimmed: boolean }>(
          `/api/films/${film.id}/tracking/labels`,
          { method: "PUT", body: { trackId: box.trackId, playerId, scope, atSec } },
        );
        // A player is on one box at a time: say where the name moved from, or where it stopped short.
        const moved = res.cleared.map((c) => `${formatTime(c.startT)} to ${formatTime(c.endT)}`);
        if (name && (moved.length || res.trimmed)) {
          setNotice({
            text: [
              `Named ${name}.`,
              moved.length ? `Took ${name} off the other box (${moved.join(", ")}).` : "",
              res.trimmed ? `Named only up to where ${name} is on another box.` : "",
            ]
              .filter(Boolean)
              .join(" "),
            findPlayerId: playerId ?? undefined,
          });
        }
        if (answers) {
          const counts = answers.kind === "check" ? { checked: 1 } : { named: playerId ? 1 : 0 };
          void refreshQueue(counts, playerId && answers.kind === "name" ? box.trackId : undefined);
        }
        if (addToClip && playerId && activeClip) await addPlayerToClip(activeClip, playerId);
      } catch (e) {
        setNotice(null);
        throw e;
      } finally {
        setLabelVersion((v) => v + 1);
      }
    });
  };

  // Load the "Likely" lists of everyone unnamed in the paused frame, so the panel opens with them.
  const preloadLikely = useCallback(
    (boxes: OverlayBox[]) => {
      const ids = boxes.filter((b) => !b.playerId && !b.opponent && !b.suggestion?.alternative).map((b) => b.trackId);
      if (ids.length) prefetchLikely(film.id, labelVersion, ids);
    },
    [film.id, labelVersion],
  );

  const hideTrack = () => {
    if (!picked || !tracking?.run) return;
    const { trackId } = picked.box;
    const answers = currentItem(queueRef.current)?.trackId === trackId;
    void run(async () => {
      const res = await api<{ hiddenTracks: number[] }>(`/api/films/${film.id}/tracking/hidden`, {
        method: "PUT",
        body: { trackId, hidden: true },
      });
      if (answers) void refreshQueue({});
      setPicked(null);
      setTracking((t) => (t?.run ? { ...t, run: { ...t.run, hiddenTracks: res.hiddenTracks } } : t));
      setLabelVersion((v) => v + 1);
      setNotice({
        text: "Marked as not a player for the whole film.",
        actions: [
          { label: "Undo", run: () => restoreTracks([trackId], false) },
          { label: "Other team instead", run: () => restoreTracks([trackId], true) },
        ],
      });
    });
  };

  // Undo "Not a player" (one box, or everyone a "Hide area" caught): back on screen, as a player or as the other team.
  const restoreTracks = (trackIds: number[], asOpponent: boolean) => {
    if (!tracking?.run || trackIds.length === 0) return;
    void run(async () => {
      const ids = trackIds.slice(0, 500);
      const res = await api<{ hiddenTracks: number[] }>(`/api/films/${film.id}/tracking/hidden`, {
        method: "PUT",
        body: { trackIds: ids, hidden: false },
      });
      const opp = asOpponent
        ? await api<{ opponentTracks: number[] }>(`/api/films/${film.id}/tracking/opponents`, {
            method: "PUT",
            body: { trackIds: ids, opponent: true },
          })
        : null;
      setTracking((t) =>
        t?.run ? { ...t, run: { ...t.run, hiddenTracks: res.hiddenTracks, opponentTracks: opp?.opponentTracks ?? t.run.opponentTracks } } : t,
      );
      setLabelVersion((v) => v + 1);
      void refreshQueue({});
      setNotice({
        text: asOpponent
          ? "Back on screen, marked as the other team."
          : ids.length === 1
            ? "Back on screen as a player."
            : `${ids.length} people back on screen.`,
        keep: true,
      });
    });
  };

  const markOpponent = (opponent: boolean) => {
    if (!picked || !tracking?.run) return;
    const { trackId } = picked.box;
    const answers = currentItem(queueRef.current)?.trackId === trackId;
    void run(async () => {
      const res = await api<{ opponentTracks: number[] }>(`/api/films/${film.id}/tracking/opponents`, {
        method: "PUT",
        body: { trackIds: [trackId], opponent },
      });
      if (answers) void refreshQueue({});
      setPicked(null);
      setTracking((t) => (t?.run ? { ...t, run: { ...t.run, opponentTracks: res.opponentTracks } } : t));
      setLabelVersion((v) => v + 1);
      setNotice({
        text: opponent ? "Marked as the other team." : "No longer marked as the other team.",
        actions: opponent ? [{ label: "Undo", run: () => unmarkOpponent(trackId) }] : undefined,
      });
    });
  };

  const unmarkOpponent = (trackId: number) => {
    if (!tracking?.run) return;
    void run(async () => {
      const res = await api<{ opponentTracks: number[] }>(`/api/films/${film.id}/tracking/opponents`, {
        method: "PUT",
        body: { trackIds: [trackId], opponent: false },
      });
      setTracking((t) => (t?.run ? { ...t, run: { ...t.run, opponentTracks: res.opponentTracks } } : t));
      setLabelVersion((v) => v + 1);
      void refreshQueue({});
      setNotice({ text: "No longer marked as the other team.", keep: true });
    });
  };

  // A likely swap: each track gets the other's name (or loses it, if the other had none), from just after the
  // crossing ("after": the names before it were right) or up to it ("before": the names after it were right).
  const swapNames = async (s: LikelySwap, side: "after" | "before") => {
    for (const [trackId, playerId] of [
      [s.a, s.playerB],
      [s.b, s.playerA],
    ] as const) {
      await api(`/api/films/${film.id}/tracking/labels`, {
        method: "PUT",
        body: { trackId, playerId, scope: side === "after" ? "from" : "until", atSec: s.checkT },
      });
    }
    setLabelVersion((v) => v + 1);
  };

  const clearNameScope = async (trackId: number, scope: "track" | "from" | "until", atSec: number) => {
    await api(`/api/films/${film.id}/tracking/labels`, { method: "PUT", body: { trackId, playerId: null, scope, atSec } });
    setLabelVersion((v) => v + 1);
  };

  // "Name players": go to an item, pause on it and open its box (the panel shows it magnified).
  const reviewItem = (item: { trackId: number; startT: number; endT: number }) => {
    const at = Math.min(item.startT + 0.5, (item.startT + item.endT) / 2);
    playerRef.current?.pauseAt(at);
    setShowTracking(true);
    // An answer that can be undone ("Not a player" by mistake) stays on screen as the queue moves on.
    setNotice((n) => (n?.actions || n?.keep ? n : null));
    void loadOverlayFrames(`/api/films/${film.id}/tracking/frames?from=${at - 0.5}&to=${at + 0.5}`)
      .then(({ frames }) => {
        const near = [...frames].sort((a, b) => Math.abs(a.t - at) - Math.abs(b.t - at));
        for (const f of near) {
          const box = f.boxes.find((b) => b.trackId === item.trackId);
          if (box) {
            setPicked({ box, atSec: f.t });
            setPanelLoupe(true);
            return;
          }
        }
      })
      .catch(() => {});
  };
  // "Name players" state: the queue, the item shown, the answers in this sitting.
  const [queue, setQueue] = useState<QueueState | null>(null);
  // The queue as of the latest answer: handlers that run after an await read it, not a stale render's.
  const queueRef = useRef<QueueState | null>(null);
  const putQueue = (q: QueueState | null) => {
    queueRef.current = q;
    setQueue(q);
  };
  const [queueBusy, setQueueBusy] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const queueItem = currentItem(queue);
  /** Fetch the queue again (after an answer changed the names) and show its first item. */
  const refreshQueue = async (counts: { named?: number; checked?: number }, after?: number, fresh = false) => {
    const prev = fresh ? null : queueRef.current;
    if (!fresh && !prev) return;
    const base: QueueState = prev ?? {
      items: [],
      at: 0,
      remaining: 0,
      remainingSec: 0,
      likelyOpponents: { trackIds: [], seconds: 0 },
      named: 0,
      checked: 0,
      skipped: [],
      loading: true,
    };
    const counted = { ...base, named: base.named + (counts.named ?? 0), checked: base.checked + (counts.checked ?? 0) };
    putQueue({ ...counted, loading: true });
    setQueueError(null);
    try {
      const q = new URLSearchParams();
      if (after !== undefined) q.set("after", String(after));
      if (counted.skipped.length) q.set("skip", counted.skipped.slice(-500).join(","));
      const res = await api<{ items: QueueItem[]; remaining: number; remainingSec: number; likelyOpponents: QueueState["likelyOpponents"] }>(
        `/api/films/${film.id}/tracking/queue?${q}`,
      );
      // Stopped while it loaded.
      if (!fresh && !queueRef.current) return;
      putQueue({
        ...counted,
        items: res.items,
        at: 0,
        remaining: res.remaining,
        remainingSec: res.remainingSec,
        likelyOpponents: res.likelyOpponents,
        loading: false,
      });
      if (res.items[0]) reviewItem(res.items[0]);
      else setPicked(null);
    } catch (e) {
      putQueue({ ...counted, loading: false });
      setQueueError(e instanceof Error ? e.message : "Could not load who to name next");
    }
  };
  const startQueue = () => {
    setQueueBusy(true);
    void refreshQueue({}, undefined, true).finally(() => setQueueBusy(false));
  };
  /** Go to the next item already listed (nothing changed on the server), or fetch more at the end. */
  const nextItem = (counts: { checked?: number } = {}, skip?: number) => {
    const q = queueRef.current;
    if (!q) return;
    const skipped = skip === undefined ? q.skipped : [...q.skipped, skip];
    const at = q.at + 1;
    const next = { ...q, at, skipped, checked: q.checked + (counts.checked ?? 0) };
    if (q.items[at]) {
      putQueue(next);
      reviewItem(q.items[at]);
    } else {
      putQueue(next);
      void refreshQueue({});
    }
  };
  // "Mark likely other team": every unnamed track the guess is very sure of, at once (and undo for that batch).
  const [lastBatch, setLastBatch] = useState<number[] | null>(null);
  const markLikelyOpponents = async (trackIds: number[], opponent: boolean) => {
    setQueueBusy(true);
    setQueueError(null);
    try {
      let marks: number[] = [];
      for (let i = 0; i < trackIds.length; i += 500) {
        const res = await api<{ opponentTracks: number[] }>(`/api/films/${film.id}/tracking/opponents`, {
          method: "PUT",
          body: { trackIds: trackIds.slice(i, i + 500), opponent },
        });
        marks = res.opponentTracks;
      }
      setTracking((t) => (t?.run ? { ...t, run: { ...t.run, opponentTracks: marks } } : t));
      setLastBatch(opponent ? trackIds : null);
      setLabelVersion((v) => v + 1);
      await refreshQueue({});
    } catch (e) {
      setQueueError(e instanceof Error ? e.message : "Could not mark them");
    } finally {
      setQueueBusy(false);
    }
  };
  const skipItem = () => {
    const item = currentItem(queueRef.current);
    if (item) nextItem({}, item.trackId);
  };
  // Remember a "Check names" answer, so the check does not ask about it again.
  const confirmOdd = (trackId: number, playerId: string) => {
    void api(`/api/films/${film.id}/tracking/odd-names`, { body: { trackId, playerId } }).catch(() => {});
  };
  const looksRight = (o: OddName) => {
    confirmOdd(o.trackId, o.playerId);
    nextItem({ checked: 1 });
  };
  // Rename (or clear) just the suspect stretch, then the next one.
  const renameOdd = (o: OddName, playerId: string | null) => {
    const [scope, atSec]: ["track" | "from" | "until", number] =
      o.fromTrackStart && o.toTrackEnd ? ["track", o.startT] : o.toTrackEnd ? ["from", o.startT] : ["until", o.endT];
    setQueueBusy(true);
    setQueueError(null);
    void api(`/api/films/${film.id}/tracking/labels`, { method: "PUT", body: { trackId: o.trackId, playerId, scope, atSec } })
      .then(() => {
        if (playerId) confirmOdd(o.trackId, playerId);
        setPicked(null);
        setLabelVersion((v) => v + 1);
        return refreshQueue({ checked: 1 });
      })
      .catch((e: unknown) => setQueueError(e instanceof Error ? e.message : "Could not change the name"))
      .finally(() => setQueueBusy(false));
  };
  // Load the "Likely" lists of the next few people in the queue, so each opens with them.
  useEffect(() => {
    if (!queue || queue.loading) return;
    const ids = queue.items
      .slice(queue.at, queue.at + 5)
      .filter((i) => i.kind === "name")
      .map((i) => i.trackId);
    if (ids.length) prefetchLikely(film.id, labelVersion, ids);
  }, [queue, labelVersion, film.id]);

  // "Hide area": everyone unnamed in the dragged area is "Not a player" at once (far background, another field).
  const hideArea = (boxes: OverlayBox[], area: Area, atSec: number) => {
    if (!tracking?.run) return;
    void run(async () => {
      const before = new Set(tracking.run!.hiddenTracks);
      const res = await api<{ hiddenTracks: number[]; count: number }>(`/api/films/${film.id}/tracking/hidden`, {
        method: "PUT",
        body: { area, atSec, trackIds: boxes.map((b) => b.trackId) },
      });
      const n = res.count;
      const newlyHidden = res.hiddenTracks.filter((t) => !before.has(t));
      setPicked(null);
      setTracking((t) => (t?.run ? { ...t, run: { ...t.run, hiddenTracks: res.hiddenTracks } } : t));
      setLabelVersion((v) => v + 1);
      setNotice({
        text: `Hid ${n} ${n === 1 ? "person" : "people"} standing there over this shot, as the drone moves. Restore any one from "Show hidden" in Player tracking.`,
        actions: newlyHidden.length ? [{ label: "Undo", run: () => restoreTracks(newlyHidden, false) }] : undefined,
      });
    });
  };

  // Throws depend on the run, its offset and the names given so far; a change of any refetches them.
  const coachRun = tracking?.run ?? null;
  const throwsKey = coachRun && coachRun.throwCount > 0 ? `${coachRun.id}:${coachRun.youtubeOffsetSec}:${labelVersion}` : null;
  const throwsLoad = useApi<{ throws: Throw[]; drafted: number[] }>(throwsKey ? `/api/films/${film.id}/tracking/throws` : null, {
    version: throwsKey ?? "",
    failure: "Could not load throws",
    keep: true,
  });
  const throws = throwsLoad.data ?? null;

  // Field mapping: anchors per run and offset (anchor times are on the YouTube clock).
  const fieldKey = coachRun ? `${coachRun.id}:${coachRun.youtubeOffsetSec}` : null;
  const [anchorDraft, setAnchorDraft] = useState<AnchorDraft | null>(null);
  const [showFieldLines, setShowFieldLines] = useState(false);
  // A venue-matching proposal whose lines are shown on its frame, before it is accepted.
  const [fieldPreview, setFieldPreview] = useState<{ id: string; t: number } | null>(null);
  const [fieldVersion, setFieldVersion] = useState(0);
  const fieldLoad = useApi<FieldInfo>(fieldKey ? `/api/films/${film.id}/tracking/field` : null, {
    version: fieldKey ?? "",
    failure: "Could not load the field",
  });
  const field = fieldLoad.data ?? null;
  const anchored = !!field?.anchors.some((a) => !a.proposed);
  // Placing field marks or checking a frame is its own work on the video.
  const canGame = coachRun !== null && !anchorDraft && !checkDraft;
  // The Game view: the same player over the whole screen, with rings, the live map and a player's card.
  const [gameView, setGameView] = useState(false);
  const [gameRings, setGameRings] = useState(true);
  const [gamePlayer, setGamePlayer] = useState<Followed | null>(null);
  const gameRef = useRef<HTMLDivElement>(null);
  const openGame = () => {
    setDrawing(false);
    setFollowId(null);
    setGameView(true);
    // Where the browser refuses (an iPhone), the view still fills the window.
    gameRef.current?.requestFullscreen?.().catch(() => undefined);
  };
  const closeGame = () => {
    setGameView(false);
    if (document.fullscreenElement === gameRef.current) void document.exitFullscreen();
  };
  useEffect(() => {
    // Esc leaves full screen without a key press reaching the page.
    const onChange = () => {
      if (!document.fullscreenElement) setGameView(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const gameKey = useEffectEvent(() => {
    if (gameView) closeGame();
    else if (canGame) openGame();
  });
  // The banner shows an action's error, else a failed load's.
  const shownError = error ?? throwsLoad.error ?? fieldLoad.error;
  const landmarkLabels = useMemo(
    () => {
      const f = field?.fields.find((x) => x.id === anchorDraft?.field);
      return new Map([...(f?.landmarks ?? []), ...(f?.features ?? [])].map((l) => [l.id as string, l.label]));
    },
    [field, anchorDraft?.field],
  );
  const placeMark = (at: [number, number]) => {
    setAnchorDraft((d) => {
      if (d?.tracing) {
        const feature = d.tracing;
        const has = d.traces.some((tr) => tr.feature === feature);
        const traces = has
          ? d.traces.map((tr) => (tr.feature === feature ? { ...tr, image: [...tr.image, at] } : tr))
          : [...d.traces, { feature, image: [at] }];
        return { ...d, traces };
      }
      if (!d?.next) return d;
      const points = [...d.points.filter((p) => p.landmark !== d.next), { landmark: d.next, image: at }];
      const order = field?.fields.find((f) => f.id === d.field)?.landmarks.map((l) => l.id) ?? [];
      // The next unplaced mark after this one, in the panel's order, so clicking along a line feels natural.
      const from = order.indexOf(d.next);
      const rotated = [...order.slice(from + 1), ...order.slice(0, from + 1)];
      const next = rotated.find((id) => !points.some((p) => p.landmark === id)) ?? null;
      return { ...d, points, next };
    });
  };

  const moveMark = (landmark: string, at: [number, number]) => {
    setAnchorDraft((d) => (d ? { ...d, points: d.points.map((p) => (p.landmark === landmark ? { ...p, image: at } : p)) } : d));
  };

  const goToThrow = (t: Throw) => {
    const player = playerRef.current;
    if (!player) return;
    // A moment before the release (or, if the tracker did not find it, the first disc point), when the
    // thrower still holds the disc.
    player.pauseAt(Math.max(0, (t.releaseSec ?? t.startSec) - 0.3));
    setShowTracking(true);
    setNotice({
      text: admin
        ? "Paused on the release: click the thrower's and the receiver's boxes to name them."
        : "Paused on the release.",
    });
  };

  const draftThrows = () =>
    run(async () => {
      const res = await api<{ clips: Clip[]; drafted: number[] }>(`/api/films/${film.id}/tracking/throws`, { body: {} });
      setClips((cs) => [...cs, ...res.clips]);
      if (throwsLoad.data) throwsLoad.set({ ...throwsLoad.data, drafted: res.drafted });
      setNotice({ text: res.clips.length ? `Drafted ${res.clips.length} throw clip${res.clips.length === 1 ? "" : "s"} for review.` : "No new throws to draft." });
    });

  const pickThrower = (t: Throw, pick: number | { playerId: string } | null) =>
    run(async () => {
      const res = await api<{ throws: Throw[]; drafted: number[] }>(`/api/films/${film.id}/tracking/throws`, {
        method: "PUT",
        body: typeof pick === "object" && pick !== null ? { flightId: t.flightId, thrower: pick } : { flightId: t.flightId, trackId: pick },
      });
      throwsLoad.set(res);
    });

  const pickReceiver = (t: Throw, receiver: { playerId: string } | "incomplete" | null) =>
    run(async () => {
      const res = await api<{ throws: Throw[]; drafted: number[] }>(`/api/films/${film.id}/tracking/throws`, {
        method: "PUT",
        body: { flightId: t.flightId, receiver },
      });
      throwsLoad.set(res);
    });

  const markIn = useCallback(() => setMarkStart(getTime()), [getTime]);
  const markOut = useCallback(() => {
    const range = completeMark(markStart, getTime(), durationSec || null);
    setComposer({ start: range.start, end: range.end });
  }, [markStart, getTime, durationSec]);

  // The drone shot being watched, for the cuts panel.
  const currentShot = useMemo(() => {
    if (!shots.length || !shotRunInfo) return null;
    const k = shotIndexAt(shots, nowSec);
    const end = shots[k + 1] ?? shotRunInfo.trackedSpan[1] + shotRunInfo.youtubeOffsetSec;
    return { start: shots[k]!, end };
  }, [shots, nowSec, shotRunInfo]);

  /** A cut drafted as a pending clip for the player who made it. */
  const draftCut = useCallback(
    async (d: CutDraft) => {
      const { clip } = await api<{ clip: Clip }>(`/api/films/${film.id}/clips`, {
        body: { startSec: d.startSec, endSec: d.endSec, tag: "coaching", note: d.note, status: "pending", playerIds: d.playerIds },
      });
      setClips((cs) => [...cs, clip]);
    },
    [film.id],
  );

  /** Pause a few seconds into the previous or next drone shot, past the cut. */
  const jumpShot = useCallback(
    (step: 1 | -1) => {
      const k = shotIndexAt(shots, getTime());
      const to = shots[Math.min(shots.length - 1, Math.max(0, k + step))];
      if (to !== undefined) playerRef.current?.pauseAt(to + SHOT_SETTLE_SEC);
    },
    [shots, getTime],
  );

  // Hotkeys never fire while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]")) return;
      if (undoRef.current && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undoRef.current();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // The timeline handles its own arrow keys when focused.
      if (el.getAttribute("role") === "slider" && e.key.startsWith("Arrow")) return;
      if (e.key === "g" || e.key === "G" || (gameView && e.key === "Escape")) {
        gameKey();
        return;
      }
      // Marking, drawing and the layout are out of sight in the Game view; playing and seeking still work.
      if (gameView && /^[semdt]$/i.test(e.key)) return;
      if (e.key === "s" || e.key === "S") markIn();
      else if (e.key === "e" || e.key === "E") markOut();
      else if (e.key === "m" || e.key === "M") toggleVoice();
      else if (e.key === "d" || e.key === "D") toggleDrawing();
      else if (e.key === "t" || e.key === "T") toggleTheater();
      else if ((e.key === "[" || e.key === "]") && shots.length > 1) jumpShot(e.key === "]" ? 1 : -1);
      else if (e.key === " " && !el.closest("button, a")) {
        e.preventDefault();
        playerRef.current?.toggle();
      } else if (e.key === "ArrowLeft") playerRef.current?.seekTo(Math.max(0, getTime() - 5));
      else if (e.key === "ArrowRight") playerRef.current?.seekTo(getTime() + 5);
      else return;
      if (e.key.startsWith("Arrow")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [markIn, markOut, toggleVoice, toggleDrawing, getTime, shots, jumpShot, toggleTheater, gameView]);

  const onReady = useCallback(
    (duration: number) => {
      setDurationSec(duration);
      if (!savedDuration.current && duration > 0) {
        savedDuration.current = true;
        api(`/api/films/${film.id}`, { method: "PATCH", body: { durationSec: duration } }).catch(() => {
          savedDuration.current = false;
        });
      }
    },
    [film.id],
  );

  const book = useApi<AnalyticsData>(coachRun ? `/api/films/${film.id}/tracking/analytics` : null, {
    version: `${coachRun?.id}:${labelVersion}`,
    keep: true,
  });
  // Unnamed stretches carry the admin's working label (L1, D3); names already show from the tracks.
  const tags = useMemo(() => {
    const tags: Record<number, string> = {};
    if (admin && book.data && book.data.runId === coachRun?.id) {
      for (const [key, kit] of Object.entries(book.data.kits)) if (!kit.named) tags[Number(key)] = kit.code;
    }
    return tags;
  }, [book.data, coachRun, admin]);

  const points = useMemo(() => pointSpans(goals, sections, filmTeams(film), durationSec), [goals, sections, film, durationSec]);
  const throwTimes = useMemo(() => (throws?.throws ?? NO_THROWS).map((t) => t.releaseSec ?? t.startSec), [throws]);

  const rangeLabel = (r: { start: number; end: number }) => `${formatTime(r.start)} - ${formatTime(r.end)}`;

  const tabList: TabInfo[] = [
    { key: "clips" as const, label: "Clips", badge: pending.length ? String(pending.length) : undefined, badgeTitle: "Drafts waiting for you", due: true },
    ...(tracking && admin ? [{ key: "name" as const, label: "Name" }] : []),
    ...(tracking?.run ? [{
            key: "throws" as const,
            label: "Throws",
            // How many the coach has checked of the tracker's suggestions.
            badge: throws?.throws.length
              ? `${throws.throws.filter((t) => t.throwerPicked || t.receiverPicked).length}/${throws.throws.length}`
              : undefined,
            badgeTitle: "Throws you have checked, of the ones the tracker found",
          }] : []),
    ...(tracking?.run && field ? [{ key: "map" as const, label: "Map" }] : []),
    ...(tracking?.run ? [{ key: "stats" as const, label: "Stats" }] : []),
    ...(tracking?.run && field && admin ? [{ key: "field" as const, label: "Field" }] : []),
    { key: "practice" as const, label: "Practice" },
    ];
  // The tab the coach chose, while it is offered; else the clips.
  const tab: ReviewTab = tabList.some((t) => t.key === tabChoice) ? tabChoice! : tabList[0]!.key;
  // Each panel stays folded or open as the coach left it, per browser (`fold.tsx`).
  useFoldMemory(layoutRef);

  const composerPane = composer ? (
    <section ref={intoView} aria-label="New clip" className="panel panel-focus scroll-mt-14 rounded-xl p-3 max-lg:scroll-mt-[55dvh]">
            <h2 className="mb-2 text-base font-semibold">New clip {rangeLabel(composer)}</h2>
            <ClipEditor
              initial={{ startSec: composer.start, endSec: composer.end, tag: "coaching", note: "", coachNote: "", playerIds: [] }}
              roster={roster}
              getTime={getTime}
              saveLabel="Add clip"
              busy={busy}
              onSave={createClip}
              onCancel={() => {
                setComposer(null);
                setMarkStart(null);
              }}
            />
          </section>
  ) : null;

  // Rows run to the column's edges; the headings and filters keep its padding.
  const clipsPane = (
    <>
      {pending.length > 0 && (
        <section aria-label="Drafts to review">
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 pb-2">
            <h2 className="text-[0.9375rem] font-semibold">
              To review <span className="tnum font-normal text-muted-foreground">{pending.length}</span>
            </h2>
            {ready.length >= 2 && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={busy}
                onClick={() => void acceptReady(ready)}
                title="Accept every draft whose names are all settled; drafts with a name to check stay here"
              >
                Accept {ready.length === pending.length ? "all" : `${ready.length} ready`}
              </Button>
            )}
          </div>
          <ul className="-mx-4">
            {pending.map((c) => (
              <ClipCard
                key={c.id}
                clip={c}
                roster={roster}
                active={c.id === activeId}
                busy={busy}
                getTime={getTime}
                onPlay={playClip}
                onAccept={acceptClip}
                onSave={saveClip}
                onDelete={deleteClip}
              />
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Saved clips">
        <div className="flex min-h-9 flex-wrap items-center gap-2 pb-3">
          <h2 className="mr-auto text-[0.9375rem] font-semibold">
            Clips{" "}
            <span className="tnum font-normal text-muted-foreground">
              {shownSaved.length === accepted.length ? accepted.length : `${shownSaved.length} of ${accepted.length}`}
            </span>
          </h2>
          {accepted.length > 0 && (
            <SavedClipFilter clips={accepted} roster={roster} value={savedFilter} onChange={setSavedFilter}>
              <Menu
                trigger={
                  <Button variant="ghost" size="icon" type="button" className="-mr-2" aria-label="More for these clips">
                    <Ellipsis aria-hidden />
                  </Button>
                }
              >
                {accepted.length > 1 && !selected && <MenuItem onSelect={() => setSelected(new Set())}>Select clips</MenuItem>}
                <MenuItem onSelect={() => saveFile(csvFileName(filmName(film.title, film.filmedOn).display), textDataUrl(clipsCsv(accepted, roster, film.youtubeId), "text/csv"))}>
                  Download CSV
                </MenuItem>
              </Menu>
            </SavedClipFilter>
          )}
        </div>
        {selected && <BulkPlayersBar count={selected.size} roster={roster} busy={busy} onApply={bulkPlayer} onDone={() => setSelected(null)} />}
        {accepted.length === 0 ? (
          <p className="empty rounded-lg p-4 text-sm">
            No clips yet. Press S at the start of a play and E at the end, or turn on voice tagging and talk about what you see.
          </p>
        ) : (
          <>
            {shownSaved.length === 0 && <p className="empty rounded-lg p-4 text-sm">No saved clips match. Clear the filter to see them all.</p>}
            <ul className="-mx-4 border-b border-border">
              {shownSaved.map((c) => (
                <ClipCard
                  key={c.id}
                  clip={c}
                  roster={roster}
                  active={c.id === activeId}
                  busy={busy}
                  getTime={getTime}
                  onPlay={playClip}
                  onSave={saveClip}
                  onDelete={deleteClip}
                  onDuplicate={duplicateClip}
                  editOnMount={c.id === copiedId}
                  selected={selected?.has(c.id)}
                  onToggleSelect={selected ? toggleSelected : undefined}
                  onFollow={tracking?.run ? (clip) => setFollowClip(clip) : undefined}
                />
              ))}
            </ul>
          </>
        )}
        <FilmPlayersSummary clips={clips} roster={roster} />
      </section>
    </>
  );

  // Everything about the film: in the column beside the video, or below it in theater mode and on narrow screens.
  const sidePanels = (
    <>
      {/* Beside the video the column scrolls on its own; the tabs stay at its top. */}
      <ReviewTabs tabs={tabList} tab={tab} onTab={setTab} className={theater ? "-mx-4 sm:-mx-6" : "-mx-4 sm:-mx-6 lg:sticky lg:top-0 lg:z-20 lg:mx-0 lg:bg-card"} />
      <div className={cn("flat space-y-4", !theater && "lg:px-4 lg:pb-6")}>
      {composerPane}
      {notice && (
        <p role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
          {notice.text}
          {notice.box && notice.atSec !== undefined && (
            <button
              type="button"
              className="font-medium text-primary underline"
              onClick={() => {
                setPicked({ box: notice.box!, atSec: notice.atSec! });
                setNotice(null);
              }}
            >
              Wrong player? Rename the track
            </button>
          )}
          {notice.findPlayerId && tracking?.run && (
            <button type="button" className="font-medium text-primary underline" onClick={() => findAll(notice.findPlayerId!)}>
              Find all of {names.get(notice.findPlayerId) ?? "them"}
            </button>
          )}
          {notice.actions?.map((a) => (
            <Button variant="outline" key={a.label} type="button" disabled={busy} onClick={a.run}>
              {a.label}
            </Button>
          ))}
        </p>
      )}

      {/* The picked person magnified from the paused video. Kept loaded while paused, so picking the next
          box only moves the zoom (`Loupe`); hidden when nobody is picked. */}
      {((panelLoupe && tracking?.run && !playing) || queueItem) && (
        <div className={picked || queueItem ? "mb-2 flex flex-wrap items-stretch gap-3" : "hidden"}>
          {panelLoupe && tracking?.run && !playing && (
            <Loupe
              videoId={film.youtubeId}
              atSec={nowSec}
              box={picked?.box.box ?? null}
              className="relative aspect-video w-full max-w-md rounded-xl border border-border"
            />
          )}
          {queueItem && (
            <QueueCard
              item={queueItem}
              names={names}
              busy={queueBusy || busy}
              onLooksRight={looksRight}
              onRename={renameOdd}
              onSkip={skipItem}
              onOpponent={() => markOpponent(true)}
              onShow={() => reviewItem(queueItem)}
            />
          )}
        </div>
      )}
      {picked && (
        <TrackIdentify
          livePicture={panelLoupe}
          key={`${picked.box.trackId}-${picked.atSec}`}
          filmId={film.id}
          likelyVersion={labelVersion}
          runId={tracking?.run?.id}
          box={picked.box}
          atSec={picked.atSec}
          roster={roster}
          clip={activeClip}
          busy={busy}
          onAssign={assignTrack}
          onFindAll={findAll}
          onHide={hideTrack}
          onOpponent={markOpponent}
          onCancel={() => setPicked(null)}
          onNotThem={notThem}
          focusFilter={!queueItem}
        />
      )}

      {finding && tracking?.run && (
        <FindAll
          key={finding}
          filmId={film.id}
          playerId={finding}
          name={names.get(finding) ?? "this player"}
          roster={roster}
          onShow={showTrack}
          onNamed={onNamedInBulk}
          onClose={() => {
            setFinding(null);
            setShownTrack(null);
          }}
        />
      )}

      <div hidden={tab !== "clips"} data-tab="clips" role="tabpanel" className="flat space-y-4">
        {clipsPane}
      </div>
      {/* Not mounted for a coach: its panels load what only an admin may read, even while the tab is hidden. */}
      {admin && (
        <div hidden={tab !== "name"} data-tab="name" role="tabpanel" className="flat space-y-4">
          {tracking?.run && (
            <NamePlayers
              state={queue}
              busy={queueBusy}
              error={queueError}
              onStart={startQueue}
              onStop={() => putQueue(null)}
              onMarkLikely={(ids) => void markLikelyOpponents(ids, true)}
              undoCount={lastBatch?.length ?? 0}
              onUndoLikely={() => lastBatch && void markLikelyOpponents(lastBatch, false)}
            />
          )}

          {tracking?.run && <MeetTeam filmId={film.id} roster={rosterFor(roster, film)} onShow={showTrack} onNamed={onNamedInBulk} />}

          {tracking?.run && (
            <GameSetup
              filmId={film.id}
              runId={tracking.run.id}
              onOpponents={(ids) => {
                setTracking((t) => (t?.run ? { ...t, run: { ...t.run, opponentTracks: ids } } : t));
                setLabelVersion((v) => v + 1);
              }}
              onHidden={(ids) => {
                setPicked(null);
                setTracking((t) => (t?.run ? { ...t, run: { ...t.run, hiddenTracks: ids } } : t));
                setLabelVersion((v) => v + 1);
              }}
            />
          )}

          {tracking?.run && (
            <StatLogPanel
              filmId={film.id}
              roster={roster}
              teams={filmTeams(film)}
              version={labelVersion}
              getTime={getTime}
              onGo={(t) => playerRef.current?.pauseAt(t)}
              onChanged={() => setLabelVersion((v) => v + 1)}
            />
          )}

          {tracking?.run && (
            <NumbersPanel filmId={film.id} roster={roster} version={labelVersion} onFindAll={findAll} />
          )}

          {tracking?.run && (
            <NameMoment
              filmId={film.id}
              roster={roster}
              onGo={(t) => playerRef.current?.pauseAt(t)}
              onPreview={setMomentNames}
              onFocus={setMomentFocus}
              onNamed={() => setLabelVersion((v) => v + 1)}
              getTime={getTime}
              keys={!queueItem && !picked}
            />
          )}

          {tracking?.run && (
            <NamingProgressPanel
              filmId={film.id}
              roster={roster}
              version={labelVersion}
              sections={sections}
              onGo={(t) => playerRef.current?.pauseAt(t)}
            />
          )}

          {tracking?.run && <StatsSoFarPanel filmId={film.id} roster={roster} version={labelVersion} />}

          {tracking?.run && (
            <CrossingsPanel
              filmId={film.id}
              shot={currentShot}
              names={names}
              onGo={(t) => playerRef.current?.pauseAt(Math.max(0, t))}
              onSwap={swapNames}
              onNamesChanged={() => setLabelVersion((v) => v + 1)}
              labelVersion={labelVersion}
              onClearScope={clearNameScope}
            />
          )}

          {tracking && (
            <TrackingPanel
              filmId={film.id}
              state={tracking}
              show={showTracking}
              onShow={setShowTracking}
              showOffField={showOffField}
              onShowOffField={setShowOffField}
              onChange={(next) => {
                setTracking(next);
                // A "Track this film" request moving along changes neither the run nor its names.
                if (next.run === tracking?.run) return;
                setPicked(null);
                setLabelVersion((v) => v + 1);
              }}
            />
          )}

          {tracking?.run && (
            <DetectorTrainingPanel
              filmId={film.id}
              checks={checks}
              draft={checkDraft}
              paused={!playing}
              busy={busy}
              onCheck={() =>
                run(async () => {
                  const t = getTime();
                  const near = checks.find((c) => Math.abs(c.t - t) < 0.1);
                  // Unsure areas drawn on the nearest checked frame of this shot start this one too (often the
                  // same background people); a click takes one away.
                  const inShot = currentShot ? checks.filter((c) => c.t >= currentShot.start && c.t < currentShot.end && c !== near) : [];
                  const previous = inShot.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
                  const draft = await startCheck(film.id, tracking.run!, t, near, near ? undefined : previous);
                  if (!draft) throw new Error("No tracking frame here to check");
                  playerRef.current?.pauseAt(draft.t);
                  setCheckDraft(draft);
                })
              }
              onSave={() => void saveCheck()}
              onCancel={() => setCheckDraft(null)}
              onDelete={(c) => void deleteCheck(c)}
              onGo={(t) => playerRef.current?.pauseAt(t)}
            />
          )}
        </div>
      )}
      <div hidden={tab !== "throws"} data-tab="throws" role="tabpanel" className="flat space-y-4">
        {tracking?.run && (
          <GoalsPanel
            filmId={film.id}
            roster={rosterFor(roster, film)}
            teams={filmTeams(film)}
            sections={sections}
            goals={goals}
            throws={throws?.throws ?? []}
            span={[tracking.run.trackedSpan[0] + tracking.run.youtubeOffsetSec, tracking.run.trackedSpan[1] + tracking.run.youtubeOffsetSec]}
            cuts={tracking.run.sceneCuts
              .filter((c) => c > tracking.run!.trackedSpan[0] && c < tracking.run!.trackedSpan[1])
              .map((c) => c + tracking.run!.youtubeOffsetSec)}
            mapped={Boolean(field?.anchors.length)}
            nowSec={nowSec}
            busy={busy}
            canMark={admin}
            onGo={(t) => playerRef.current?.pauseAt(t)}
            onSave={saveGoal}
            onDelete={(g) => void deleteGoal(g)}
          />
        )}
        {throws && throws.throws.length > 0 && (
          <ThrowsPanel
            throws={throws.throws}
            drafted={throws.drafted}
            roster={roster}
            durationSec={durationSec || undefined}
            busy={busy}
            onGo={goToThrow}
            onPickThrower={pickThrower}
            onPickReceiver={pickReceiver}
            onPlay={(t) => playerRef.current?.playClip({ start: Math.max(0, t.startSec - 1), end: t.endSec + 1 })}
            onDraft={draftThrows}
            canNameBoxes={admin}
          />
        )}

        {tracking?.run && admin && (
          <CutsPanel
            filmId={film.id}
            shot={currentShot}
            names={names}
            onGo={(t) => playerRef.current?.pauseAt(Math.max(0, t))}
            onDraft={draftCut}
          />
        )}
        {tracking?.run && admin && (
          <TacticsPanel
            key={tracking.run.id}
            filmId={film.id}
            shots={shotsOf(tracking.run.sceneCuts, tracking.run.trackedSpan, tracking.run.youtubeOffsetSec, 0)}
            shot={currentShot}
            names={names}
            twoTeams={tracking.run.opponentTracks.length > 0}
            onGo={(t) => playerRef.current?.pauseAt(Math.max(0, t))}
          />
        )}
      </div>
      <div hidden={tab !== "map"} data-tab="map" role="tabpanel" className="flat space-y-4">
        {/* Mounted only while open: it reads the player every animation frame. */}
        {tracking?.run && field && tab === "map" && (
          <FieldMap
            filmId={film.id}
            run={tracking.run}
            roster={roster}
            player={playerRef}
            version={`${labelVersion}:${fieldVersion}`}
          />
        )}
      </div>
      <div hidden={tab !== "stats"} data-tab="stats" role="tabpanel" className="flat space-y-4">
        {tab === "stats" && coachRun && (
          <div data-analytics>
          {book.error ? <p role="alert">{book.error}</p> : book.data && book.data.runId !== coachRun.id ?
            <p>Tracking changed. Reload the film to see the latest review.</p> : !book.data || (throwsLoad.loading && !throws) ?
            <p>Loading game log…</p> :
            <Analytics key={coachRun.id} run={coachRun} film={film} roster={rosterFor(roster,film)} data={book.data}
              onSave={book.set} reload={book.reload} admin={admin} throws={throws?.throws ?? []} goals={goals}
              sections={sections} version={fieldVersion + ":" + labelVersion}
              anchored={anchored} now={nowSec}
              onPlay={(start,end) => {setShowTracking(true); playerRef.current?.playClip({start,end});}}
              onTab={setTab} onNamed={() => setLabelVersion((v) => v + 1)}
              onThrows={throwsLoad.set} onGoals={(g) => goalsLoad.set({ goals: g })} />}
          </div>
        )}
        <ScoringPanel
          goals={goals}
          sections={sections}
          roster={rosterFor(roster, film).filter((p) => !ourTeamOnly(film) || isOurs(p))}
          teams={filmTeams(film)}
          canMark={admin}
        />
        {tracking?.run && field && (
          <WorkloadPanel
            key={tracking.run.id}
            filmId={film.id}
            shots={shotsOf(tracking.run.sceneCuts, tracking.run.trackedSpan, tracking.run.youtubeOffsetSec)}
            roster={roster}
            anchored={field.anchors.length > 0}
            anchorTimes={field.anchors.map((a) => a.t + tracking.run!.youtubeOffsetSec)}
            sections={sections}
            throws={throws?.throws ?? []}
            ourTeamOnly={ourTeamOnly(film)}
            admin={admin}
            onGo={(t) => playerRef.current?.pauseAt(t)}
          />
        )}
      </div>
      {admin && (
        <div hidden={tab !== "field"} data-tab="field" role="tabpanel" className="flat space-y-4">
          {tracking?.run && field && (
            <FieldPanel
              filmId={film.id}
              info={field}
              roster={roster}
              nowSec={nowSec}
              range={activeClip ? { start: activeClip.startSec, end: activeClip.endSec } : null}
              draft={anchorDraft}
              showLines={showFieldLines}
              onShowLines={setShowFieldLines}
              onDraft={(d) => {
                if (d && !anchorDraft) playerRef.current?.pauseAt(d.t);
                setAnchorDraft(d);
              }}
              onAnchors={(anchors) => {
                if (fieldLoad.data) fieldLoad.set({ ...fieldLoad.data, anchors });
                setFieldVersion((v) => v + 1);
              }}
              onGo={(t) => playerRef.current?.pauseAt(t)}
              preview={fieldPreview?.id ?? null}
              onPreview={(a) => {
                setFieldPreview(a ? { id: a.id, t: a.t } : null);
                if (a) {
                  playerRef.current?.pauseAt(a.t);
                  setShowFieldLines(true);
                }
              }}
            />
          )}
        </div>
      )}
      <div hidden={tab !== "practice"} data-tab="practice" role="tabpanel" className="flat space-y-4">
        <SectionsPanel
          sections={sections}
          nowSec={nowSec}
          durationSec={film.durationSec ?? null}
          busy={busy}
          onSave={saveSections}
          onGo={(t) => playerRef.current?.pauseAt(t)}
        />

        <VoicePanel
          status={voice.status}
          error={voice.error}
          interim={voice.interim}
          loadPercent={voice.loadPercent}
          processing={voice.processing}
          heard={voice.heard}
          activity={activity}
          roster={roster}
          provider={voice.provider}
          providers={providers}
          unsupported={voice.unsupported}
          onSelectProvider={voice.selectProvider}
          onToggle={toggleVoice}
          onSendText={voice.sendText}
          onDismissError={voice.clearError}
        />

        <details className="hidden text-sm text-muted-foreground lg:block">
          <summary className="cursor-pointer font-medium text-foreground">Keyboard shortcuts</summary>
          <p className="mt-1">
            S mark start, E mark end and add a clip, M toggle voice, D draw on the clip (Ctrl+Z undoes a drawing), T theater mode, Space
            play or pause, Left and Right skip 5 seconds.
          </p>
        </details>
      </div>
      </div>
    </>
  );

  return (
    <div
      ref={layoutRef}
      data-bay={theater ? undefined : ""}
      className={cn(
        "flex flex-col gap-4",
        // The editing layout: film, panels and timeline fill the window, and each column scrolls by itself.
        !theater && "lg:grid lg:h-full lg:min-h-[35rem] lg:grid-cols-[minmax(0,1fr)_auto_var(--side-width)] lg:grid-rows-[minmax(0,1fr)_auto] lg:gap-0",
        resizing && "select-none [&_iframe]:pointer-events-none",
      )}
      style={theater ? undefined : ({ "--side-width": `${sideWidth}px` } as React.CSSProperties)}
    >
      {/* Stacked, its parts join the page's own column, so the video stays in view over everything below it. */}
      <div className={cn("contents", !theater && "lg:relative lg:flex lg:min-h-0 lg:flex-col lg:gap-3 lg:overflow-y-auto lg:py-3 lg:pr-1 lg:pl-4")}>
        <FilmHeader film={film} teams={teams} onChange={setFilm}>
          <Button
            variant={theater ? "default" : "ghost"}
            type="button"
            className="max-lg:hidden"
            aria-pressed={theater}
            onClick={toggleTheater}
            title={theater ? "Back to the video with the panels beside it (T)" : "Theater mode: a bigger video, with the panels below it (T)"}
          >
            <RectangleHorizontal aria-hidden />
            Theater
            <Key on={theater}>T</Key>
          </Button>
          {coachRun && (
            <Button variant="outline" type="button" disabled={!canGame} onClick={openGame} title="Game view: full screen, with rings under the players, a live map and player cards (G)">
              <Fullscreen aria-hidden />
              Game view
              <Key>G</Key>
            </Button>
          )}
        </FilmHeader>

        <div
          className={cn(
            "sticky top-0 -mx-4 space-y-2 px-4 pb-2 sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:p-0",
            gameView ? "z-50" : "sticky-bar z-20",
            !theater && "lg:flex lg:min-h-96 lg:flex-1 lg:flex-col lg:gap-3 lg:space-y-0",
          )}
        >
          {/* Pinned, the video stays at most half the window tall, so the naming panel and clips below it
              still scroll into view on a short window. */}
          <div
            ref={gameRef}
            role={gameView ? "region" : undefined}
            aria-label={gameView ? "Game view" : undefined}
            data-theme={gameView ? "dark" : undefined}
            className={
              gameView
                ? "fixed inset-0 z-50 m-0! flex flex-col overflow-y-auto bg-black text-foreground lg:justify-center"
                : theater
                ? // Out of the page column to (nearly) the window's width, on black like YouTube's theater mode.
                  "mx-auto max-w-[calc(50vh*16/9)] lg:mx-[calc(50%-50vw+0.5rem)] lg:max-w-none lg:rounded-lg lg:bg-black"
                : // As big as the space left between the title and the buttons, in either direction.
                  "mx-auto max-w-[calc(50vh*16/9)] lg:mx-0 lg:grid lg:min-h-0 lg:max-w-none lg:flex-1 lg:place-items-center lg:[container-type:size]"
            }
          >
            <div className={gameView ? "mx-auto w-full shrink-0 lg:max-w-[calc(100dvh*16/9)]" : theater ? "lg:mx-auto lg:max-w-[calc((100dvh-10rem)*16/9)]" : "lg:w-[min(100cqw,177.78cqh)]"}>
            <YouTubePlayer
              ref={playerRef}
              videoId={film.youtubeId}
              stageRef={stageRef}
              rate={speed}
              front={
                // Placing a field anchor: zoom in on the marks (`VideoZoom`); it takes over from following.
                anchorDraft ? (
                  <VideoZoom key="anchor" getStage={getStage} hint="Scroll to zoom in on the marks" />
                ) : gameView ? null : followId && tracking?.run ? (
                  <MainFollow
                    filmId={film.id}
                    run={tracking.run}
                    playerId={followId}
                    name={names.get(followId) ?? "Player"}
                    player={playerRef}
                    getStage={getStage}
                    version={labelVersion}
                  />
                ) : tracking?.run && showTracking && started && !drawing && !checkDraft ? (
                  // Naming players: scroll over a player to zoom in on them.
                  <VideoZoom
                    key="naming"
                    getStage={getStage}
                    hint={playing ? null : "Scroll over a player to zoom in"}
                  />
                ) : null
              }
              onReady={onReady}
              onTick={(t, isPlaying, hasStarted) => {
                setNowSec(t);
                setPlaying(isPlaying);
                setStarted(hasStarted);
              }}
            >
              {tracking?.run && checkDraft && (
                <CheckOverlay
                  run={tracking.run}
                  draft={checkDraft}
                  onChange={setCheckDraft}
                  onRestore={(ids) => {
                    restoreTracks(ids, false);
                    const back = new Set(ids);
                    setCheckDraft(
                      (d) =>
                        d && {
                          ...d,
                          tracker: d.tracker.map((x) =>
                            x.why === "hidden" && x.trackId != null && back.has(x.trackId) ? { ...x, why: undefined } : x,
                          ),
                        },
                    );
                  }}
                  onShowNotInPlay={() => {
                    setShowOffField(true);
                    setCheckDraft((d) => d && { ...d, tracker: d.tracker.map((x) => (x.why === "not-in-play" ? { ...x, why: undefined } : x)) });
                  }}
                />
              )}
              {admin && tracking?.run && field && started && !drawing && !checkDraft && !gameView && (
                <FieldOverlay
                  filmId={film.id}
                  run={tracking.run}
                  nowSec={nowSec}
                  paused={!playing}
                  player={playerRef}
                  showLines={showFieldLines}
                  version={fieldVersion}
                  preview={fieldPreview}
                  draft={anchorDraft}
                  landmarkLabels={landmarkLabels}
                  onClick={placeMark}
                  onMove={moveMark}
                />
              )}
              {gameView && gameRings && coachRun && started && (
                <GameRings
                  filmId={film.id}
                  run={coachRun}
                  roster={roster}
                  player={playerRef}
                  throws={throws?.throws ?? NO_THROWS}
                  version={`${labelVersion}:${fieldVersion}`}
                  chosen={gamePlayer}
                  onChoose={setGamePlayer}
                />
              )}
              {tracking?.run && showTracking && started && !drawing && !anchorDraft && !checkDraft && !gameView && (
                <TrackingOverlay
                  tags={tags}
                  showOffField={showOffField}
                  fieldVersion={fieldVersion}
                  filmId={film.id}
                  run={tracking.run}
                  roster={roster}
                  nowSec={nowSec}
                  paused={!playing}
                  player={playerRef}
                  selectedTrack={picked?.box.trackId ?? null}
                  spotlight={finding && shownTrack !== null ? { trackId: shownTrack, name: names.get(finding) ?? "Them" } : null}
                  version={labelVersion}
                  throws={throws?.throws ?? []}
                  onSelect={admin ? onPickBox : undefined}
                  onHideArea={admin ? hideArea : undefined}
                  pending={momentNames ? { untilVersion: Infinity, names: momentNames } : pendingNames}
                  onPausedFrame={admin ? preloadLikely : undefined}
                  videoId={admin ? film.youtubeId : undefined}
                  focusTrack={momentFocus ?? queueItem?.trackId ?? null}
                />
              )}
              <StrokeLayer
                player={playerRef}
                strokes={activeStrokes ?? NO_STROKES}
                pass={`${activeClip?.id}:${playPass}`}
                pen={drawing && drawClip ? { tool: penTool, color: penColor, onStroke: (s) => addStroke(drawClip, s) } : null}
              />
            </YouTubePlayer>
          </div>
          {gameView && coachRun && (
            <GameHud
              filmId={film.id}
              film={film}
              run={coachRun}
              roster={rosterFor(roster, film)}
              player={playerRef}
              throws={throws?.throws ?? NO_THROWS}
              version={`${labelVersion}:${fieldVersion}`}
              chosen={gamePlayer}
              onChoose={setGamePlayer}
              goals={goals}
              sections={sections}
              book={book.data?.runId === coachRun.id ? book.data : undefined}
              anchored={anchored}
              nowSec={nowSec}
              rings={gameRings}
              onRings={setGameRings}
              onClose={closeGame}
            />
          )}
          </div>
          {/* One row that scrolls sideways on a phone, with what is used mid-play first. */}
          <div className="@container">
            <div className="flex items-center gap-2 max-lg:-mx-4 max-lg:overflow-x-auto max-lg:px-4 max-lg:[scrollbar-width:none] max-lg:*:shrink-0 lg:flex-wrap">
              <Button variant="ghost" size="icon" type="button" className="text-foreground max-lg:-order-2" onClick={() => playerRef.current?.toggle()} aria-label={playing ? "Pause" : "Play"} title="Play or pause (Space)">
                {playing ? <Pause aria-hidden fill="currentColor" strokeWidth={0} /> : <PlayIcon className="size-4" />}
              </Button>
              <span className="tnum font-mono text-[0.8125rem] whitespace-nowrap text-muted-foreground">
                <span className="font-medium text-foreground">{formatTime(nowSec)}</span>
                {durationSec > 0 && ` / ${formatTime(durationSec)}`}
              </span>
              {shots.length > 1 && (
                <span className="flex items-center">
                  <Button variant="ghost" size="icon" type="button" onClick={() => jumpShot(-1)} title="Previous drone shot ([)" aria-label="Previous shot">
                    <ChevronLeft aria-hidden />
                  </Button>
                  <span className="tnum text-[0.8125rem] whitespace-nowrap text-muted-foreground">
                    Shot {shotIndexAt(shots, nowSec) + 1}/{shots.length}
                  </span>
                  <Button variant="ghost" size="icon" type="button" onClick={() => jumpShot(1)} title="Next drone shot (])" aria-label="Next shot">
                    <ChevronRight aria-hidden />
                  </Button>
                </span>
              )}
              <SpeedControl />
              <span className="flex-1" />
              {markStart !== null && <span className="tnum font-mono text-[0.8125rem] text-muted-foreground">In at {formatTime(markStart)}</span>}
              {tracking?.run && (
                // Follow a player on the main video; in a game, only our team is offered.
                <NativeSelect
                  aria-label="Follow a player"
                  title="Zoom the video onto one player as it plays; it zooms back out while they are off the field"
                  className={cn("w-auto max-w-44 text-sm", followId && "border-ring")}
                  value={followId ?? ""}
                  onChange={(e) => setFollowId(e.target.value || null)}
                >
                  <option value="">{followId ? "Stop following" : "Follow a player…"}</option>
                  {roster
                    .filter((p) => !ourTeamOnly(film) || isOurs(p))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        Follow {p.name}
                      </option>
                    ))}
                </NativeSelect>
              )}
              <Button variant={drawing ? "default" : "outline"} type="button" aria-pressed={drawing} onClick={toggleDrawing} title="Draw on the clip (D)">
                <PenIcon className="size-4" />
                Draw
                <Key on={drawing}>D</Key>
              </Button>
              <Button variant="outline" type="button" onClick={markIn} title="Mark start (S)">
                Mark start
                <Key>S</Key>
              </Button>
              <Button variant={markStart !== null ? "default" : "outline"} type="button" onClick={markOut} title="Mark end and add a clip (E)">
                Mark end
                <Key on={markStart !== null}>E</Key>
              </Button>
              <span className="max-lg:-order-1">
                <MicButton status={voice.status} loadPercent={voice.loadPercent} disabled={voice.unsupported !== null} onToggle={toggleVoice} compact />
              </span>
            </div>
          </div>
          {drawing && (
            <PenToolbar
              tool={penTool}
              color={penColor}
              playing={playing}
              count={drawClip ? strokesOf(drawClip).length : 0}
              canDraw={drawClip !== null}
              status={
                drawClip
                  ? `Drawing on the clip at ${rangeLabel({ start: drawClip.startSec, end: drawClip.endSec })}. A drawing made while paused holds its frame on replay.`
                  : activeClip
                    ? "Waiting for the clip's drawings. If they do not come, play the clip again."
                    : "Play a clip first, from its card or the timeline, to draw on it."
              }
              onTool={setPenTool}
              onColor={setPenColor}
              onTogglePlay={() => playerRef.current?.toggle()}
              onUndo={() => drawClip && undoStroke(drawClip)}
              onClear={() => drawClip && clearStrokes(drawClip)}
              onDone={() => setDrawing(false)}
            />
          )}
        </div>

        {followClip && tracking?.run && (
          <FollowView
            key={followClip.id}
            filmId={film.id}
            youtubeId={film.youtubeId}
            run={tracking.run}
            clip={clips.find((c) => c.id === followClip.id) ?? followClip}
            roster={roster}
            file={reviewFile}
            onPickFile={setReviewFile}
            throws={throws?.throws ?? []}
            onClose={() => setFollowClip(null)}
          />
        )}

        {shownError && (
          <p role="alert" className="rounded-lg bg-negative-bg p-2.5 text-sm text-negative">
            {shownError}
          </p>
        )}
      </div>

      <Timeline
        durationSec={durationSec}
        nowSec={nowSec}
        clips={clips}
        activeId={activeId}
        markStart={markStart}
        points={points}
        throwTimes={throwTimes}
        onSeek={(s) => playerRef.current?.seekTo(s)}
        onPlayClip={(clip) => {
          playClip(clip);
          document.getElementById(`clip-${clip.id}`)?.scrollIntoView({ block: "nearest" });
        }}
        className={cn("-mx-4 border-y border-border sm:-mx-6 lg:mx-0 lg:border-b-0", !theater && "lg:col-span-3 lg:row-start-2")}
      />

      {theater ? (
        sidePanels
      ) : (
        <>
          <SideDivider
            layout={layoutRef}
            width={sideWidth}
            min={minSideWidth(layoutWidth, viewportHeight)}
            max={clampSideWidth(Infinity, layoutWidth)}
            onChange={setSideWidth}
            onDragging={setResizing}
          />
          <aside aria-label="Review panels" className="min-w-0 space-y-4 lg:relative lg:col-start-3 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:bg-card">
            {sidePanels}
          </aside>
        </>
      )}
    </div>
  );
}
