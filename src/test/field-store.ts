import type { Repo } from "@/db/repo";
import type { FieldAnchor } from "@/tracking/field";
import type { ChunkFrames, RunTimeline, StoredFieldChunk } from "@/tracking/field-cache";
import type { TrackingFrame } from "@/tracking/schema";

/** What the field loaders read and write of a run (`src/tracking/field-load.ts`), kept in memory. */
export interface FieldStore {
  repo: Repo;
  /** A run id of its own: the loaders remember a run's timeline by its id. */
  runId: string;
  /** The run's anchors; a test changes them in place, as the coach's clicks change the table. */
  anchors: FieldAnchor[];
  /** Stored chunks whose frames were read, one count per chunk each time. */
  chunksRead: number;
  /** Field chunks written. */
  chunksStored: number;
  /** Forget everything stored but the frames and anchors, as for a run imported before field chunks were kept. */
  forget(): void;
  /** Store this timeline for the run in place of any, as code before or after this one could have. */
  keepTimeline(found: RunTimeline): void;
}

let runs = 0;

/**
 * A run in memory: its frames cut into stored chunks of `chunkSec`, its anchors, and whatever the loaders
 * store. Chunks are found by their window, as the database finds them.
 */
export function fieldStore(frames: readonly TrackingFrame[], anchors: FieldAnchor[], chunkSec = 10): FieldStore {
  const chunks: ChunkFrames[] = [];
  for (const f of frames) {
    const index = Math.floor(f.t / chunkSec);
    while (chunks.length <= index) chunks.push({ index: chunks.length, startT: chunks.length * chunkSec, endT: (chunks.length + 1) * chunkSec, frames: [] });
    chunks[index]!.frames.push(f);
  }
  let field = new Map<number, { key: string; maps: Buffer; feet: Buffer }>();
  let timeline: RunTimeline | null = null;
  let offField: { key: string; tracks: number[] } | null = null;
  const overlapping = (fromT: number, toT: number) => chunks.filter((c) => c.endT > fromT && c.startT <= toT);
  const store: FieldStore = {
    runId: `run-${++runs}`,
    anchors,
    chunksRead: 0,
    chunksStored: 0,
    forget() {
      field = new Map();
      timeline = null;
      offField = null;
    },
    keepTimeline(found) {
      timeline = found;
    },
    repo: {
      listFieldAnchors: async () => [...store.anchors],
      trackingChunkFrames: async (_run: string, fromT: number, toT: number) => {
        const found = overlapping(fromT, toT);
        store.chunksRead += found.length;
        return found;
      },
      trackingFrames: async (run: string, fromT: number, toT: number) =>
        (await store.repo.trackingChunkFrames(run, fromT, toT)).flatMap((c) => c.frames).filter((f) => f.t >= fromT && f.t <= toT),
      eachTrackingChunk: async (_run: string, each: (chunk: ChunkFrames) => void) => {
        store.chunksRead += chunks.length;
        chunks.forEach(each);
      },
      fieldChunks: async (_run: string, fromT: number, toT: number, part: "maps" | "feet"): Promise<StoredFieldChunk[]> =>
        overlapping(fromT, toT).map(({ index, startT, endT }) => ({ index, startT, endT, key: field.get(index)?.key ?? null, data: field.get(index)?.[part] ?? null })),
      saveFieldChunks: async (_run: string, rows: ReadonlyArray<{ index: number; key: string; maps: Buffer; feet: Buffer }>) => {
        store.chunksStored += rows.length;
        for (const { index, ...row } of rows) field.set(index, row);
      },
      fieldTimeline: async () => timeline,
      saveFieldTimeline: async (_run: string, found: RunTimeline) => {
        timeline = found;
      },
      storedOffField: async () => offField,
      saveOffField: async (_run: string, key: string, tracks: number[]) => {
        offField = { key, tracks };
      },
    } as unknown as Repo,
  };
  return store;
}
