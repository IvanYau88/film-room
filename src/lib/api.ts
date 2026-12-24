/**
 * Small fetch wrapper: JSON in, JSON out, errors carry the server's message. A successful response whose
 * body cannot be read or parsed (cut off, timed out) rejects too.
 */
export async function api<T = unknown>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const res = await fetch(path, {
    signal: init?.signal,
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  }).catch((e: unknown) => {
    // The browser's own words for no connection are "Failed to fetch"; an abort or a timeout stays what it is.
    throw e instanceof TypeError ? new Error("Could not reach Film Room. Check your connection and try again") : e;
  });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "Something went wrong");
  }
  return (await res.json()) as T;
}
