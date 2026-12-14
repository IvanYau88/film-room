"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/clip-range";
import { OUR_TEAM, teamOf } from "@/lib/teams";
import type { Player } from "@/lib/types";
import {
  logNames,
  parseUltiAnalytics,
  proposeNames,
  proposePointShots,
  type LogGame,
  type OffLineName,
  type PointSpan,
  type SavedLog,
  type Shot,
  type StatCheckRow,
} from "@/tracking/stat-log";
import { Fold, ResizableList } from "./fold";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";

interface Loaded {
  log: SavedLog | null;
  shots: Shot[];
  offLine?: OffLineName[];
  statCheck?: StatCheckRow[];
}

interface Props {
  filmId: string;
  roster: Player[];
  /** The teams playing in the film (`filmTeams`): the log is one of theirs. */
  teams: string[];
  /** Changes when names change, so the checks are read again. */
  version: number;
  getTime: () => number;
  onGo: (sec: number) => void;
  /** The log was saved or removed: the names offered change. */
  onChanged: () => void;
}

const gameLabel = (g: LogGame) => `${g.date.split(" ")[0] ?? g.date} vs ${g.opponent || "?"}${g.tournament ? ` (${g.tournament})` : ""}`;

/** The team's number in an UltiAnalytics link (`.../app/#/4774200731500544/players`), or the number itself. */
export function ultiTeam(link: string): string | null {
  return /(\d{6,20})/.exec(link)?.[1] ?? null;
}

/**
 * The stat log from UltiAnalytics (README "Stat log"): the admin loads the team's stats, picks the game, checks
 * each name against the roster and each point against the film, and saves. Then the 7 on the line narrow the
 * names offered in each point, names in points the player sat out are listed, and throws and catches the film and
 * the log disagree on are listed. Nothing is named here.
 */
export function StatLogPanel({ filmId, roster, teams, version, getTime, onGo, onChanged }: Props) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [games, setGames] = useState<LogGame[] | null>(null);
  const [draft, setDraft] = useState<SavedLog | null>(null);
  const [reload, setReload] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [team, setTeam] = useState(teams.includes(OUR_TEAM) ? OUR_TEAM : (teams[0] ?? OUR_TEAM));
  const logTeam = draft?.team ?? team;
  const ours = useMemo(() => roster.filter((p) => teamOf(p) === logTeam), [roster, logTeam]);
  const names = new Map(roster.map((p) => [p.id, p.name]));

  useEffect(() => {
    let cancelled = false;
    api<Loaded>(`/api/films/${filmId}/tracking/stat-log`)
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not read the stat log"));
    return () => {
      cancelled = true;
    };
  }, [filmId, version, reload]);

  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const read = (csv: string) => {
    const found = parseUltiAnalytics(csv);
    if (!found.length) throw new Error("No games in this file.");
    setGames(found);
    pick(found[0]!);
  };

  const pick = (game: LogGame, forTeam = logTeam) => {
    const names = proposeNames(logNames(game), roster.filter((p) => teamOf(p) === forTeam));
    setDraft({ game, team: forTeam, names, spans: proposePointShots(game.points, data?.shots ?? [], names) });
  };

  const fromLink = () =>
    act(async () => {
      const team = ultiTeam(link);
      if (!team) throw new Error("Paste the team's UltiAnalytics link, the one with a long number in it.");
      const { csv } = await api<{ csv: string }>(`/api/films/${filmId}/tracking/stat-log/ultianalytics?team=${team}`);
      read(csv);
    });

  const fromFile = (file: File) => act(async () => read(await file.text()));

  const save = () =>
    act(async () => {
      if (!draft) return;
      await api(`/api/films/${filmId}/tracking/stat-log`, { method: "PUT", body: draft });
      setDraft(null);
      setGames(null);
      setReload((r) => r + 1);
      onChanged();
    });

  const remove = () =>
    act(async () => {
      await api(`/api/films/${filmId}/tracking/stat-log`, { method: "DELETE" });
      setReload((r) => r + 1);
      onChanged();
    });

  const shots = data?.shots ?? [];
  const setSpan = (i: number, span: PointSpan) => draft && setDraft({ ...draft, spans: draft.spans.map((s, k) => (k === i ? span : s)) });
  /** Point i starts or ends at the paused frame; a new start runs to the end of its shot until its end is set. */
  const markHere = (i: number, edge: "start" | "end") => {
    if (!draft) return;
    const now = getTime();
    const span = draft.spans[i] ?? null;
    const shotEnd = shots.find((s) => s.startSec <= now && now < s.endSec)?.endSec ?? now + 60;
    if (edge === "start") setSpan(i, { startSec: now, endSec: span && span.endSec > now ? span.endSec : shotEnd });
    else if (span && now > span.startSec) setSpan(i, { startSec: span.startSec, endSec: now });
  };

  const saved = data?.log ?? null;
  const onFilm = saved ? saved.spans.filter(Boolean).length : 0;
  const unmatched = draft ? Object.values(draft.names).filter((v) => v === null).length : 0;

  return (
    <Fold
      id="stat-log"
      label="Stat log"
      title={
        <h2 className="text-base font-semibold">
          Stat log{" "}
          {saved && (
            <span className="font-normal text-muted-foreground">
              ({gameLabel(saved.game)}, {onFilm} of {saved.game.points.length} points on the film)
            </span>
          )}
        </h2>
      }
      actions={
        saved &&
        !draft && (
          <span className="flex flex-wrap gap-2">
            <Button variant="outline" type="button" disabled={busy} onClick={() => setDraft(saved)}>
              Change
            </Button>
            <Button variant="outline" type="button" disabled={busy} onClick={() => void remove()}>
              Remove
            </Button>
          </span>
        )
      }
    >
      {error && (
        <p className="mt-1 text-sm text-negative" role="alert">
          {error}
        </p>
      )}

      {!saved && !draft && (
        <>
          <p className="mt-1 text-xs text-muted-foreground">
            For a game kept in UltiAnalytics: its lines help name players. In each point, the names offered are only the 7
            on the line. Paste the team&apos;s link, or download the stats there (Download, then &ldquo;raw
            statistics in CSV format&rdquo;) and choose the file.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              aria-label="UltiAnalytics team link"
              placeholder="https://www.ultianalytics.com/app/#/…/players"
              className="min-w-0 flex-1 basis-60"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <Button type="button" disabled={busy || !link.trim()} onClick={() => void fromLink()}>
              Load
            </Button>
            <Button variant="outline" type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
              Choose stats file
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              hidden
              aria-label="Stats file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void fromFile(f);
              }}
            />
          </div>
        </>
      )}

      {draft && (
        <div className="mt-2 space-y-3">
          {teams.length > 1 && (
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span>Whose stats</span>
              <NativeSelect
                className="w-auto"
                value={draft.team}
                onChange={(e) => {
                  setTeam(e.target.value);
                  pick(draft.game, e.target.value);
                }}
              >
                {teams.map((t) => (
                  <option key={t} value={t}>
                    {t || "Our team"}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
          {games && games.length > 1 && (
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span>Game</span>
              <NativeSelect className="w-auto" value={draft.game.key} onChange={(e) => pick(games.find((g) => g.key === e.target.value)!)}>
                {games.map((g) => (
                  <option key={g.key} value={g.key}>
                    {gameLabel(g)}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}

          <section aria-label="Names">
            <h3 className="text-sm font-medium">Who is who</h3>
            <p className="text-xs text-muted-foreground">
              Check each name. A point with a name left unmatched still counts, but its line rules nobody out.
              {unmatched > 0 && ` ${unmatched} not matched yet.`}
            </p>
            <ul className="mt-1 grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-x-3 gap-y-1 text-sm">
              {Object.keys(draft.names).map((n) => (
                <li key={n}>
                  <label className="flex items-center gap-2">
                    <span className="w-20 truncate" title={n}>
                      {n}
                    </span>
                    <NativeSelect
                      className="min-w-0 flex-1 px-2"
                      aria-label={`${n} on the roster`}
                      value={draft.names[n] ?? ""}
                      onChange={(e) => setDraft({ ...draft, names: { ...draft.names, [n]: e.target.value || null } })}
                    >
                      <option value="">Not on the roster</option>
                      {ours.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </label>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label="Points">
            <h3 className="text-sm font-medium">Where each point is</h3>
            <p className="text-xs text-muted-foreground">
              Each point goes with the shot whose named players match its line, where enough are named. Check them, pick
              the shot for the others, or pause where a point starts and ends and mark it. A point left off the film
              changes nothing.
            </p>
            <Button
              variant="outline"
              type="button"
              className="mt-1"
              onClick={() => setDraft({ ...draft, spans: proposePointShots(draft.game.points, shots, draft.names) })}
            >
              Place points from the names
            </Button>
            <ResizableList id="stat-log-points" label="points">
              <ol className="divide-y divide-border text-sm">
                {draft.game.points.map((p, i) => {
                  const span = draft.spans[i] ?? null;
                  return (
                    <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                      <span className="tnum w-24 shrink-0">
                        {i + 1}. {p.ours}-{p.theirs} {p.start === "O" ? "O" : "D"}
                      </span>
                      <span className="order-last min-w-0 basis-full truncate text-xs text-muted-foreground" title={p.line.join(", ")}>
                        {p.line.join(", ")}
                      </span>
                      {span && (
                        <button type="button" className="tnum font-mono text-xs text-primary underline" onClick={() => onGo(span.startSec)}>
                          {formatTime(span.startSec)}–{formatTime(span.endSec)}
                        </button>
                      )}
                      <NativeSelect
                        className="w-auto px-2 text-xs"
                        aria-label={`Shot for point ${i + 1}`}
                        value={span ? String(shots.findIndex((s) => s.startSec === span.startSec && s.endSec === span.endSec)) : ""}
                        onChange={(e) => {
                          const shot = shots[Number(e.target.value)];
                          setSpan(i, e.target.value === "" || !shot ? null : { startSec: shot.startSec, endSec: shot.endSec });
                        }}
                      >
                        <option value="">Not on the film</option>
                        <option value="-1" disabled hidden>
                          Marked by hand
                        </option>
                        {shots.map((s, k) => (
                          <option key={k} value={k}>
                            Shot {k + 1} at {formatTime(s.startSec)}
                          </option>
                        ))}
                      </NativeSelect>
                      <Button variant="outline" type="button" className="min-h-9 px-2.5" onClick={() => markHere(i, "start")}>
                        Starts here
                      </Button>
                      {span && (
                        <Button variant="outline" type="button" className="min-h-9 px-2.5" onClick={() => markHere(i, "end")}>
                          Ends here
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ol>
            </ResizableList>
          </section>

          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => void save()}>
              Save
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setGames(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {saved && !draft && (
        <div className="mt-1 space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">
            In the {onFilm} {onFilm === 1 ? "point" : "points"} on the film, the names offered are only the 7 on the line.
          </p>
          <section aria-label="Not on the line">
            <h3 className="font-medium">
              Named where the log says they sat out <span className="font-normal text-muted-foreground">({data?.offLine?.length ?? 0})</span>
            </h3>
            {data?.offLine?.length ? (
              <ResizableList id="stat-log-off-line" label="names">
                <ul className="divide-y divide-border">
                  {data.offLine.map((o) => (
                    <li key={`${o.trackId}:${o.startSec}`} className="flex flex-wrap items-center gap-x-3 py-1.5">
                      <button type="button" className="tnum font-mono text-primary underline" onClick={() => onGo(o.startSec)}>
                        {formatTime(o.startSec)}
                      </button>
                      <span className="min-w-0 flex-1">
                        {names.get(o.playerId) ?? "Unknown"} <span className="text-muted-foreground">in point {o.point} ({o.score})</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </ResizableList>
            ) : (
              <p className="text-xs text-muted-foreground">None: every name is on its point&apos;s line.</p>
            )}
          </section>
          <section aria-label="Log against film">
            <h3 className="font-medium">
              Throws and catches that differ <span className="font-normal text-muted-foreground">({data?.statCheck?.length ?? 0})</span>
            </h3>
            {data?.statCheck?.length ? (
              <>
                <p className="text-xs text-muted-foreground">
                  In the points on the film. Fewer on the film usually means throws not named yet; more can be a wrong name.
                </p>
                <table className="mt-1 w-full text-xs">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="py-1 font-medium">Player</th>
                      <th className="py-1 text-right font-medium">Throws (log / film)</th>
                      <th className="py-1 text-right font-medium">Catches (log / film)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.statCheck.map((r) => (
                      <tr key={r.playerId} className="border-t border-border">
                        <td className="py-1">{names.get(r.playerId) ?? "Unknown"}</td>
                        <td className="tnum py-1 text-right">
                          {r.log.throws} / {r.film.throws}
                        </td>
                        <td className="tnum py-1 text-right">
                          {r.log.catches} / {r.film.catches}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">None: the film and the log agree.</p>
            )}
          </section>
        </div>
      )}
    </Fold>
  );
}
