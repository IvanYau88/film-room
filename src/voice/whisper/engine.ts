import type { ChunkWord } from "./chunker";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import type { WhisperEngine } from "./session";

/** Runs Whisper in a Web Worker so model inference never blocks the page or the video. */
export function createWorkerEngine(model: string): WhisperEngine {
  const worker = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
  const post = (message: WorkerRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer);

  let nextId = 0;
  const pending = new Map<number, { resolve: (words: ChunkWord[]) => void; reject: (e: Error) => void }>();
  let loading: { resolve: () => void; reject: (e: Error) => void; onProgress: (percent: number | null) => void } | undefined;
  let loaded: Promise<void> | undefined;

  const failAll = (error: Error) => {
    loading?.reject(error);
    loading = undefined;
    loaded = undefined;
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };

  worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
    if (data.type === "progress") loading?.onProgress(data.percent);
    else if (data.type === "ready") {
      loading?.resolve();
      loading = undefined;
    } else if (data.type === "result") {
      pending.get(data.id)?.resolve(data.words);
      pending.delete(data.id);
    } else if (data.id !== undefined) {
      pending.get(data.id)?.reject(new Error(data.message));
      pending.delete(data.id);
    } else failAll(new Error(data.message));
  };
  worker.onerror = (e) => failAll(new Error(e.message || "The speech worker crashed"));

  return {
    load(onProgress) {
      loaded ??= new Promise<void>((resolve, reject) => {
        loading = { resolve, reject, onProgress };
        post({ type: "load", model });
      });
      if (loading) loading.onProgress = onProgress;
      return loaded;
    },
    transcribe(samples) {
      const id = nextId++;
      return new Promise<ChunkWord[]>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        post({ type: "transcribe", id, samples }, [samples.buffer]);
      });
    },
    dispose() {
      worker.terminate();
      failAll(new Error("Speech recognition was stopped"));
    },
  };
}
