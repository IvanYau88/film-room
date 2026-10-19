import type { ChunkWord } from "./chunker";

/** Messages between the main thread and the Whisper Web Worker. */
export type WorkerRequest =
  | { type: "load"; model: string }
  | { type: "transcribe"; id: number; samples: Float32Array };

export type WorkerResponse =
  | { type: "progress"; percent: number | null }
  | { type: "ready" }
  | { type: "result"; id: number; words: ChunkWord[] }
  | { type: "error"; id?: number; message: string };
