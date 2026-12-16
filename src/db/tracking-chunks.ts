/** Compressed frames are immutable for the lifetime of a run. Share only these bytes, never a viewer's overlay. */
type Load = (runId: string, indexes: number[]) => Promise<{ index: number; data: Buffer }[]>;

export function createChunkReader(load: Load, maxBytes = 32 * 1024 * 1024) {
  const ready = new Map<string, Buffer>();
  const pending = new Map<string, Promise<Buffer | undefined>>();
  let bytes = 0;

  function keep(key: string, data: Buffer) {
    if (data.length > maxBytes) return;
    ready.set(key, data);
    bytes += data.length;
    while (bytes > maxBytes || ready.size > 1024) {
      const oldest = ready.keys().next().value!;
      bytes -= ready.get(oldest)!.length;
      ready.delete(oldest);
    }
  }

  return async (runId: string, indexes: number[]) => {
    const key = (i: number) => `${runId}:${i}`;
    const missing = indexes.filter((i) => !ready.has(key(i)) && !pending.has(key(i)));
    if (missing.length) {
      // Adjacent requests can overlap while the first query is still running.
      const batch = load(runId, missing).then((rows) => new Map(rows.map((r) => [r.index, r.data])));
      for (const i of missing) {
        const id = key(i);
        const read = batch.then((rows) => {
          const data = rows.get(i);
          if (data) keep(id, data);
          return data;
        }).finally(() => pending.delete(id));
        pending.set(id, read);
      }
    }
    return Promise.all(indexes.map((i) => {
      const id = key(i);
      const data = ready.get(id);
      if (!data) return pending.get(id)!;
      ready.delete(id);
      ready.set(id, data);
      return data;
    }));
  };
}
