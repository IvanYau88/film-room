"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import type { Player } from "@/lib/types";
import type { AnchorPoint, FieldAnchor, FieldId, FieldSpec, Landmark, PitchFit, PitchSize } from "@/tracking/field";
import { MIN_CIRCLE_CLICKS, MIN_LINE_CLICKS, type FeatureId } from "@/tracking/field-fit";
import type { PlayerMetrics, TeamMetrics } from "@/tracking/field-metrics";
import type { AnchorDraft } from "./field-overlay";
import { Fold } from "./fold";
import { FieldFill } from "./field-fill";
import { FieldGaps } from "./field-gaps";
import { VenueProposals } from "./venue-proposals";
import { distanceUnit, formatArea, formatDistance, formatSpeed, fromMetres, toMetres, type Units } from "@/lib/units";
import { useUnits } from "./units";
import { Button } from "@/components/ui/button";

export interface FieldInfo {
  anchors: FieldAnchor[];
  cameraMotion: boolean;
  fields: (FieldSpec & { landmarks: Landmark[]; features: { id: FeatureId; label: string; kind: "line" | "circle" }[] })[];
}

interface Metrics {
  mappedShare: number;
  players: (PlayerMetrics & { playerId: string | null })[];
  teams: Record<"A" | "B", TeamMetrics>;
}

interface Props {
  filmId: string;
  info: FieldInfo;
  roster: Player[];
  nowSec: number;
  /** The clip being played, measured by default; otherwise the minute up to the playhead (the first minute near the start). */
  range: { start: number; end: number } | null;
  draft: AnchorDraft | null;
  showLines: boolean;
  onShowLines: (show: boolean) => void;
  onDraft: (draft: AnchorDraft | null) => void;
  onAnchors: (anchors: FieldAnchor[]) => void;
  onGo: (t: number) => void;
  /** The proposed anchor whose lines are being shown, if any. */
  preview: string | null;
  onPreview: (anchor: FieldAnchor | null) => void;
}

function pitchNotice(p: PitchFit, units: Units): string {
  const u = (m: number) => fromMetres(m, units).toFixed(0);
  const side = (v: number, fit: PitchFit["measured"]["length"], pm: number | null) =>
    fit === "measured" ? `${u(v)} ± ${u(Math.max(1, pm ?? 0))}` : fit === "loose" ? `about ${u(v)}` : u(v);
  const size = `${side(p.size.length, p.measured.length, p.plusMinusM.length)} x ${side(p.size.width, p.measured.width, p.plusMinusM.width)} ${distanceUnit(units)}`;
  const fits = [p.measured.length, p.measured.width];
  if (fits.includes("given")) return `Pitch set to ${size}.`;
  if (fits.every((f) => f === "measured")) return `Pitch measured from the clicks: ${size}.`;
  const guessed = (["length", "width"] as const).filter((s) => p.measured[s] === "default");
  const loose = (["length", "width"] as const).filter((s) => p.measured[s] === "loose");
  const parts = [`Pitch ${size}.`];
  if (loose.length) parts.push(`The clicks hold the ${loose.join(" and ")} only loosely: add a corner or a mark at the far end, or type the size.`);
  if (guessed.length) parts.push(`The ${guessed.join(" and ")} is the usual one; type the size if you know it.`);
  return parts.join(" ");
}

const fmt = (x: number | null | undefined, digits = 0, unit = "") => (x === null || x === undefined ? "-" : `${x.toFixed(digits)}${unit}`);

/** Place players on the field: anchor frames by clicking field marks, check the lines, read the numbers (coach-only). */
export function FieldPanel({
  filmId,
  info,
  roster,
  nowSec,
  range,
  draft,
  showLines,
  onShowLines,
  onDraft,
  onAnchors,
  onGo,
  preview,
  onPreview,
}: Props) {
  const [units] = useUnits();
  const [fieldId, setFieldId] = useState<FieldId>(info.anchors.at(-1)?.field ?? "usau");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Soccer pitch size as typed, metres; blank sides are measured from the clicks. */
  const [pitch, setPitch] = useState({ length: "", width: "" });
  const [metrics, setMetrics] = useState<{ range: { start: number; end: number }; m: Metrics } | null>(null);
  const names = new Map(roster.map((p) => [p.id, p.name]));
  const anchors = info.anchors.filter((a) => !a.proposed);
  const proposed = info.anchors.filter((a) => a.proposed);
  const field = info.fields.find((f) => f.id === (draft?.field ?? fieldId)) ?? info.fields[0]!;
  const measure = range ?? { start: Math.max(0, nowSec - 60), end: Math.max(nowSec, 60) };

  const firstMark = (id: FieldId) => {
    const marks = info.fields.find((f) => f.id === id)?.landmarks ?? [];
    // An anchor starts on the first landmark in the list; the coach can pick another before clicking.
    return marks[0]?.id ?? null;
  };

  const start = () => {
    setError(null);
    setNotice(null);
    onDraft({ t: nowSec, field: fieldId, points: [], next: firstMark(fieldId), traces: [], tracing: null });
  };

  // Start an anchor on this frame with every mark where the lines put them now, to drag the ones that are off.
  const adjustHere = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const at = Math.round(nowSec * 10) / 10;
      const v = await api<{ mapped: boolean; marks?: AnchorPoint[]; field?: FieldId; size?: PitchSize | null }>(
        `/api/films/${filmId}/tracking/field/view?at=${at}`,
      );
      if (!v.mapped || !v.marks || !v.field) {
        setError("No field lines here to adjust: anchor this frame instead");
        return;
      }
      onDraft({ t: nowSec, field: v.field, size: v.size ?? null, points: v.marks, next: null, traces: [], tracing: null });
      setNotice(
        v.marks.length < 4
          ? `Only ${v.marks.length} field mark${v.marks.length === 1 ? " is" : "s are"} in the picture here; an anchor needs 4. Trace a line, or adjust where more marks show.`
          : "Every mark in the picture is placed where the lines put it. Drag the ones that are off onto their spot, then save.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the field lines");
    } finally {
      setBusy(false);
    }
  };

  // Reopen a saved anchor at its frame to move a mark; saving replaces it.
  const edit = (a: FieldAnchor) => {
    setError(null);
    setNotice("Drag a mark to move it, then save: the anchor is replaced.");
    onGo(a.t);
    onDraft({
      t: a.t,
      field: a.field,
      size: a.size ?? null,
      points: a.points,
      next: null,
      traces: a.traces ?? [],
      tracing: null,
      replaces: a.id,
    });
  };

  const typedSize = () => {
    const length = Number(pitch.length);
    const width = Number(pitch.width);
    // Typed in the coach's units; stored in metres.
    return pitch.length && pitch.width && Number.isFinite(length) && Number.isFinite(width)
      ? { length: toMetres(length, units), width: toMetres(width, units) }
      : null;
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const soccer = field.kind === "soccer";
      const res = await api<{ anchors: FieldAnchor[]; pitch: PitchFit | null }>(`/api/films/${filmId}/tracking/field`, {
        body: {
          t: draft.t,
          field: draft.field,
          points: draft.points,
          traces: draft.traces.filter((tr) => tr.image.length > 0),
          size: soccer ? (typedSize() ?? draft.size ?? null) : null,
          ...(draft.replaces ? { replaces: draft.replaces } : {}),
        },
      });
      onAnchors(res.anchors);
      setNotice(res.pitch ? pitchNotice(res.pitch, units) : null);
      onDraft(null);
      onShowLines(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the anchor");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: FieldAnchor) => {
    setBusy(true);
    try {
      const res = await api<{ anchors: FieldAnchor[] }>(`/api/films/${filmId}/tracking/field?anchor=${a.id}`, { method: "DELETE" });
      onAnchors(res.anchors);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove the anchor");
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const m = await api<Metrics>(`/api/films/${filmId}/tracking/field/metrics?from=${measure.start}&to=${measure.end}`);
      setMetrics({ range: measure, m });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not measure");
    } finally {
      setBusy(false);
    }
  };

  const who = (p: Metrics["players"][number]) => (p.playerId ? (names.get(p.playerId) ?? "Unknown") : `track ${p.trackId}`);

  return (
    <Fold
      id="field"
      label="Field"
      title={
        <h2 className="text-base font-semibold">
          Field <span className="font-normal text-muted-foreground">({anchors.length} anchor{anchors.length === 1 ? "" : "s"}{proposed.length ? `, ${proposed.length} proposed` : ""})</span>
        </h2>
      }
      actions={
        <label className="flex items-center gap-1 text-sm">
          <input type="checkbox" checked={showLines} onChange={(e) => onShowLines(e.target.checked)} disabled={!!draft} />
          Show field lines
        </label>
      }
    >
      <p className="mt-1 text-xs text-muted-foreground">
        Pause where the field marks are clear and anchor that frame by clicking at least 4 of them (more lets a wrong click
        be caught).{" "}
        {info.cameraMotion
          ? "The drone's motion carries the anchor through the rest of the flight; anchor again after a cut, or where the lines drift off the paint."
          : "This tracking has no record of the drone's motion, so an anchor holds only while the drone hovers still: anchor each hover."}
      </p>

      {draft ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="tnum font-mono">{formatTime(draft.t)}</span>
            <select
              className="rounded border border-border bg-transparent px-1 py-0.5"
              value={draft.field}
              onChange={(e) => {
                const id = e.target.value as FieldId;
                setFieldId(id);
                // Marks differ between an ultimate field and a soccer pitch, so the clicks start over.
                onDraft({ ...draft, field: id, points: [], next: firstMark(id), traces: [], tracing: null });
              }}
              aria-label="Field size"
            >
              {info.fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          {field.kind === "soccer" && (
            <div className="flex flex-wrap items-center gap-1 text-xs">
              <span>Pitch</span>
              <input
                className="w-14 rounded border border-border bg-transparent px-1 py-0.5"
                inputMode="decimal"
                placeholder="length"
                aria-label={`Pitch length in ${units === "us" ? "yards" : "metres"}`}
                value={pitch.length}
                onChange={(e) => setPitch({ ...pitch, length: e.target.value })}
              />
              <span>x</span>
              <input
                className="w-14 rounded border border-border bg-transparent px-1 py-0.5"
                inputMode="decimal"
                placeholder="width"
                aria-label={`Pitch width in ${units === "us" ? "yards" : "metres"}`}
                value={pitch.width}
                onChange={(e) => setPitch({ ...pitch, width: e.target.value })}
              />
              <span className="text-muted-foreground">{distanceUnit(units)}. Leave blank to measure it from the clicks.</span>
            </div>
          )}
          <ul className="flex flex-wrap gap-1 text-xs">
            {field.landmarks.map((l) => {
              const placed = draft.points.some((p) => p.landmark === l.id);
              const on = draft.next === l.id;
              return (
                <li key={l.id}>
                  <button
                    type="button"
                    title={l.label}
                    aria-pressed={on}
                    className={`rounded border px-1.5 py-0.5 ${on ? "border-primary bg-primary/20" : placed ? "border-sky-400" : "border-border"}`}
                    onClick={() =>
                      placed
                        ? onDraft({ ...draft, points: draft.points.filter((p) => p.landmark !== l.id), next: l.id, tracing: null })
                        : onDraft({ ...draft, next: l.id, tracing: null })
                    }
                  >
                    {placed ? "✓ " : ""}
                    {l.label}
                  </button>
                </li>
              );
            })}
          </ul>
          <details className="text-xs" open={draft.traces.length > 0}>
            <summary className="cursor-pointer text-muted-foreground">
              Trace lines and curves ({draft.traces.filter((tr) => tr.image.length > 0).length}): when fewer than 4 marks are in view
            </summary>
            <p className="mt-1 text-muted-foreground">
              Pick a painted line or curve, then click anywhere along it on the video: {MIN_LINE_CLICKS}+ points on a line,{" "}
              {MIN_CIRCLE_CLICKS}+ on a curve (spread out). Lines, curves and marks are fitted together.
            </p>
            <ul className="mt-1 flex flex-wrap gap-1">
              {field.features.map((f) => {
                const tr = draft.traces.find((x) => x.feature === f.id);
                const n = tr?.image.length ?? 0;
                const on = draft.tracing === f.id;
                return (
                  <li key={f.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      className={`rounded border px-1.5 py-0.5 ${on ? "border-primary bg-primary/20" : n > 0 ? "border-amber-400" : "border-border"}`}
                      onClick={() =>
                        on && n > 0
                          ? onDraft({ ...draft, traces: draft.traces.filter((x) => x.feature !== f.id), tracing: null })
                          : onDraft({ ...draft, tracing: f.id, next: null })
                      }
                      title={on && n > 0 ? "Click again to clear this line" : f.label}
                    >
                      {n > 0 ? `${n} · ` : ""}
                      {f.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
          <p className="text-xs text-muted-foreground">
            Click a placed mark to take it back. End A and {field.kind === "soccer" ? "side" : "sideline"} 1 can be either side, as long
            as the clicks agree.
            {field.kind === "soccer" &&
              " To measure the pitch, click 5 or more marks including a box, the circle or a spot, plus a corner or the halfway line."}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
             
              disabled={busy || (draft.points.length < 4 && !draft.traces.some((tr) => tr.image.length > 0))}
              onClick={save}
            >
              {draft.replaces ? "Save changes" : "Save anchor"} ({draft.points.length} marks
              {draft.traces.length > 0 ? `, ${draft.traces.length} lines` : ""})
            </Button>
            <Button variant="outline"
              type="button"
             
              onClick={() => {
                setError(null);
                onDraft(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            className="rounded border border-border bg-transparent px-1 py-0.5 text-sm"
            value={fieldId}
            onChange={(e) => setFieldId(e.target.value as FieldId)}
            aria-label="Field size"
          >
            {info.fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <Button variant="outline" type="button" onClick={start}>
            Anchor this frame
          </Button>
          {anchors.length > 0 && (
            <Button variant="outline"
              type="button"
             
              disabled={busy}
              onClick={adjustHere}
              title="Start an anchor here with the marks where the lines put them now, and drag the ones that are off"
            >
              Adjust here
            </Button>
          )}
        </div>
      )}

      {notice && <p className="mt-2 text-xs text-muted-foreground">{notice}</p>}

      {error && (
        <p className="mt-2 text-sm text-negative" role="alert">
          {error}
        </p>
      )}

      {anchors.length > 0 && (
        <ul className="mt-2 max-h-40 divide-y divide-border overflow-y-auto text-sm">
          {anchors.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-1.5">
              <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(a.t)} title="Go to this anchor">
                {formatTime(a.t)}
              </button>
              <span className="text-muted-foreground">
                {a.points.length ? `${a.points.length} marks` : "venue match"}
                {a.traces?.length ? `, ${a.traces.length} lines` : ""}, {a.field.toUpperCase()}
                {a.size
                  ? ` ${fromMetres(a.size.length, units).toFixed(0)} x ${fromMetres(a.size.width, units).toFixed(0)} ${distanceUnit(units)}`
                  : ""}
              </span>
              <a
                className="ml-auto text-xs text-muted-foreground underline"
                href={`/api/films/${filmId}/tracking/field/venue?anchor=${a.id}`}
                download
                title="Save this anchor for venue matching: tracker venue-save makes the venue file from it and the video"
              >
                Save as venue
              </a>
              {a.points.length > 0 && (
                <button type="button" className="text-xs text-muted-foreground underline" disabled={busy} onClick={() => edit(a)}>
                  Edit
                </button>
              )}
              <button type="button" className="text-xs text-muted-foreground underline" disabled={busy} onClick={() => remove(a)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}


      {info.anchors.length > 0 && (
        <FieldGaps filmId={filmId} anchorsKey={info.anchors.map((a) => `${a.id}${a.proposed ? "?" : ""}`).join(",")} onGo={onGo} />
      )}

      <FieldFill filmId={filmId} anchorCount={anchors.length} onAnchors={onAnchors} />

      <VenueProposals
        filmId={filmId}
        proposals={proposed}
        preview={preview}
        busy={busy}
        onBusy={setBusy}
        onError={setError}
        onAnchors={onAnchors}
        onPreview={onPreview}
      />

      <div className="mt-3 border-t border-border pt-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" type="button" disabled={busy || anchors.length === 0} onClick={run}>
            Measure {range ? "this clip" : "this minute"}
          </Button>
          <span className="tnum font-mono text-xs text-muted-foreground">
            {formatTime(measure.start)} - {formatTime(measure.end)}
          </span>
        </div>
        {metrics && (
          <div className="mt-2 space-y-2 text-sm">
            <p className="text-xs text-muted-foreground">
              {Math.round(metrics.m.mappedShare * 100)}% of {formatTime(metrics.range.start)} - {formatTime(metrics.range.end)} was on
              the field map. Teams are the tracker&apos;s shirt-colour guess (A lighter, B darker). Estimates.
            </p>
            <table className="w-full text-left">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="font-normal">Team</th>
                  <th className="font-normal">Field held</th>
                  <th className="font-normal">Spread</th>
                  <th className="font-normal">Nearest opponent</th>
                </tr>
              </thead>
              <tbody className="tnum">
                {(["A", "B"] as const).map((team) => {
                  const t = metrics.m.teams[team];
                  return (
                    <tr key={team}>
                      <td>{team}</td>
                      <td>{fmt(t.controlShare === null ? null : t.controlShare * 100, 0, "%")}</td>
                      <td>{t.spacingM2 === null || t.spacingM2 === undefined ? "-" : formatArea(t.spacingM2, units)}</td>
                      <td>{t.openSpaceM === null || t.openSpaceM === undefined ? "-" : formatDistance(t.openSpaceM, units, 1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <table className="w-full text-left">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="font-normal">Player</th>
                  <th className="font-normal">Team</th>
                  <th className="font-normal">Distance</th>
                  <th className="font-normal">Top speed</th>
                </tr>
              </thead>
              <tbody className="tnum">
                {metrics.m.players
                  .filter((p) => p.mappedSec >= 2)
                  .slice(0, 14)
                  .map((p) => (
                    <tr key={p.trackId}>
                      <td>{who(p)}</td>
                      <td>{p.team ?? "-"}</td>
                      <td>{p.distanceM === null || p.distanceM === undefined ? "-" : formatDistance(p.distanceM, units)}</td>
                      <td>{p.topSpeedMs === null || p.topSpeedMs === undefined ? "-" : formatSpeed(p.topSpeedMs, units)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Fold>
  );
}
