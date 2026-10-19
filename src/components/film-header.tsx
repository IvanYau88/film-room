"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Film } from "@/lib/types";
import { youtubeWatchUrl } from "@/lib/youtube";
import { btn, btnDanger, btnPrimary, field } from "./ui";

export function FilmHeader({ film, onChange }: { film: Film; onChange: (film: Film) => void }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(film.title);
  const [date, setDate] = useState(film.filmedOn);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setError(null);
    try {
      const { film: updated } = await api<{ film: Film }>(`/api/films/${film.id}`, {
        method: "PATCH",
        body: { title, filmedOn: date },
      });
      onChange(updated);
      setEditing(false);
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
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Film title" maxLength={200} required />
          <input className={`${field} sm:w-44`} type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Film date" required />
        </div>
        <div className="flex gap-2">
          <button type="submit" className={btnPrimary}>Save</button>
          <button type="button" className={btn} onClick={() => setEditing(false)}>Cancel</button>
          <button type="button" className={`${btnDanger} ml-auto`} onClick={remove}>Delete film</button>
        </div>
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      </form>
    );
  }

  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{film.title}</h1>
        <p className="mt-0.5 text-sm text-soft">
          {new Date(`${film.filmedOn}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "long" })}
          {" - "}
          <a className="underline underline-offset-2 hover:text-ink" href={youtubeWatchUrl(film.youtubeId)} target="_blank" rel="noreferrer">
            Open on YouTube
          </a>
        </p>
      </div>
      <button type="button" className={btn} onClick={() => setEditing(true)}>Edit</button>
    </div>
  );
}
