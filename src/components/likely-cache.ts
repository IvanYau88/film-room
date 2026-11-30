import { api } from "@/lib/api";

/**
 * The "Likely" shortlist of each track, kept per film and set of names (`version` changes whenever a name
 * does), so the "Who is this?" panel has it at once: the page loads it for everyone on screen when it pauses.
 */
const cache = new Map<string, Promise<string[]>>();
const KEEP = 400;

const key = (filmId: string, version: number, trackId: number) => `${filmId}:${version}:${trackId}`;

function remember(k: string, p: Promise<string[]>): Promise<string[]> {
  cache.set(k, p);
  while (cache.size > KEEP) cache.delete(cache.keys().next().value!);
  return p;
}

/** One track's shortlist, from the cache or the server. */
export function likelyFor(filmId: string, version: number, trackId: number): Promise<string[]> {
  const k = key(filmId, version, trackId);
  const hit = cache.get(k);
  if (hit) return hit;
  const p = api<{ players: string[] }>(`/api/films/${filmId}/tracking/likely?track=${trackId}`)
    .then((r) => r.players)
    .catch((e: unknown) => {
      cache.delete(k);
      throw e;
    });
  return remember(k, p);
}

/** Load the shortlists of several tracks in one request (those not already loaded or loading). */
export function prefetchLikely(filmId: string, version: number, trackIds: readonly number[]): void {
  const wanted = [...new Set(trackIds)].filter((t) => !cache.has(key(filmId, version, t))).slice(0, 40);
  if (wanted.length === 0) return;
  const batch = api<{ byTrack: Record<string, string[]> }>(`/api/films/${filmId}/tracking/likely?tracks=${wanted.join(",")}`);
  for (const t of wanted) {
    const k = key(filmId, version, t);
    const p = batch
      .then((r) => r.byTrack[t] ?? [])
      .catch((e: unknown) => {
        cache.delete(k);
        throw e;
      });
    p.catch(() => {}); // nobody may ask for this track; a failure is retried when someone does
    remember(k, p);
  }
  batch.catch(() => {});
}

/** Each named player's picture track on the film (`.../player-photos`), per set of names. */
const photos = new Map<string, Promise<{ runId: string; photos: Record<string, number> }>>();

export function photosFor(filmId: string, version: number): Promise<{ runId: string; photos: Record<string, number> }> {
  const k = `${filmId}:${version}`;
  const hit = photos.get(k);
  if (hit) return hit;
  const p = api<{ runId: string; photos: Record<string, number> }>(`/api/films/${filmId}/tracking/player-photos`).catch((e: unknown) => {
    photos.delete(k);
    throw e;
  });
  photos.set(k, p);
  while (photos.size > 8) photos.delete(photos.keys().next().value!);
  return p;
}
