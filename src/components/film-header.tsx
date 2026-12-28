"use client";

import { useRouter } from "next/navigation";
import { filmName, longDay } from "@/lib/film-title";
import { ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { filmTeams, OUR_TEAM } from "@/lib/teams";
import type { Film } from "@/lib/types";
import { youtubeWatchUrl } from "@/lib/youtube";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** `teams`: the other teams on the roster, offered as teams playing in the film. `children`: the screen's own buttons, at the end of the line. */
export function FilmHeader({ film, teams = [], onChange, children }: { film: Film; teams?: string[]; onChange: (film: Film) => void; children?: ReactNode }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(film.title);
  const [date, setDate] = useState(film.filmedOn);
  const [playing, setPlaying] = useState<string[]>(filmTeams(film));
  const toggle = (team: string) =>
    setPlaying((p) => (p.includes(team) ? p.filter((t) => t !== team) : [...p, team]));
  const [error, setError] = useState<string | null>(null);

  function cancel() {
    setTitle(film.title);
    setDate(film.filmedOn);
    setPlaying(filmTeams(film));
    setError(null);
    setEditing(false);
  }

  async function save() {
    setError(null);
    try {
      const { film: updated } = await api<{ film: Film }>(`/api/films/${film.id}`, {
        method: "PATCH",
        body: { title, filmedOn: date, ...(teams.length ? { teams: playing.length === 1 && playing[0] === OUR_TEAM ? [] : playing } : {}) },
      });
      onChange(updated);
      setEditing(false);
      // The names offered for naming come from the server, by the teams playing.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    }
  }

  async function remove() {
    if (!confirm(`Delete "${film.title}" and all of its clips? This cannot be undone.`)) return;
    try {
      await api(`/api/films/${film.id}`, { method: "DELETE" });
      router.push("/");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete");
    }
  }

  if (editing) {
    return (
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Film title" maxLength={200} required />
          <Input className="sm:w-44" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Film date" required />
        </div>
        {teams.length > 0 && (
          <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <legend className="mb-1 text-muted-foreground">Teams playing (offered when naming players)</legend>
            {[OUR_TEAM, ...teams].map((team) => (
              <label key={team || "ours"} className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={playing.includes(team)} onChange={() => toggle(team)} />
                {team || "Our team"}
              </label>
            ))}
          </fieldset>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={teams.length > 0 && playing.length === 0}>Save</Button>
          <Button variant="outline" type="button" onClick={cancel}>Cancel</Button>
          <Button variant="destructive" type="button" className="ml-auto" onClick={remove}>Delete film</Button>
        </div>
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      </form>
    );
  }

  const named = filmName(film.title, film.filmedOn);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4">
        <h1 className="text-lg leading-6 font-semibold">{named.fromTitle ? named.kind : film.title}</h1>
        <p className="flex flex-wrap items-center gap-x-3 text-[0.8125rem] leading-6 text-muted-foreground">
          <span>{longDay(named.playedOn)}</span>
          {film.teams?.length ? <span>{film.teams.map((t) => t || "Our team").join(" vs ")}</span> : null}
          <a className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground" href={youtubeWatchUrl(film.youtubeId)} target="_blank" rel="noreferrer">
            Open on YouTube
            <ExternalLink aria-hidden className="size-3.5" />
          </a>
          <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setEditing(true)}>
            Edit film
          </button>
        </p>
      </div>
      {children}
    </div>
  );
}
