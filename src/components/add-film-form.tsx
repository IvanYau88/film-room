"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { filmName } from "@/lib/film-title";
import { api } from "@/lib/api";
import type { Film } from "@/lib/types";
import { storedSetting, useStoredSetting } from "./stored-setting";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Whether a new film is sent to the tracking helper as soon as it is added, per browser. */
const autoTrackSetting = storedSetting<boolean>(
  "film-room:auto-track",
  (raw) => raw !== "0",
  (on) => (on ? "1" : "0"),
);

/** `canTrack`: the tracking helper is set up, so a new film can be queued for tracking right away. */
export function AddFilmForm({ canTrack = false }: { canTrack?: boolean }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const localToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoTrack, setAutoTrack] = useStoredSetting(autoTrackSetting, true);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { film } = await api<{ film: Film }>("/api/films", {
        body: { url, title: title.trim() || undefined, filmedOn: date || filmName(title, localToday()).playedOn },
      });
      if (canTrack && autoTrack) {
        // The film is added either way; if queueing fails, the review screen still offers "Track this film".
        await api(`/api/films/${film.id}/tracking/request`, { method: "POST", body: { includeThrows: true } }).catch(() => {
          throw new Error("Film added. Tracking could not start. Open it from the list and choose Track this film to retry.");
        });
      }
      router.push(`/films/${film.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that film");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="panel rounded-2xl p-4 sm:p-5">
      <label htmlFor="film-url" className="block text-lg font-semibold tracking-tight">
        Paste a YouTube link to review a film
      </label>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Input
          id="film-url"
         
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://www.youtube.com/watch?v=..."
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <Button type="submit" className="sm:min-w-36" disabled={busy || !url.trim()}>
          {busy ? "Adding..." : "Start review"}
        </Button>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-medium text-muted-foreground">Title and date (optional)</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_11rem]">
          <Input placeholder="Defaults to the YouTube title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Film title" maxLength={200} />
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Film date" />
        </div>
      </details>
      {canTrack && (
        <label className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={autoTrack} onChange={(e) => setAutoTrack(e.target.checked)} />
          Track players and throws automatically · Add &amp;t=7m45s to a watch link to skip warm-ups in Analytics
        </label>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-negative">
          {error}
        </p>
      )}
    </form>
  );
}
