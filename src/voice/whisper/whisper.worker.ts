/// <reference lib="webworker" />
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import { spreadWords, WHISPER_SAMPLE_RATE, type ChunkWord } from "./chunker";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const send = (message: WorkerResponse) => scope.postMessage(message);

env.allowLocalModels = false;

let asr: Promise<AutomaticSpeechRecognitionPipeline> | undefined;

function load(model: string) {
  asr ??= pipeline("automatic-speech-recognition", model, {
    dtype: "q8",
    progress_callback: (info) => {
      if (info.status === "progress_total") send({ type: "progress", percent: Math.round(info.progress) });
    },
  }).then((p) => {
    send({ type: "ready" });
    return p;
  });
  asr.catch((e: unknown) => {
    asr = undefined;
    console.error(e);
    send({ type: "error", message: "Could not load the speech model. Check your connection and try again, or type your notes." });
  });
}

type AsrChunk = { text: string; timestamp: [number, number | null] };

async function transcribe(samples: Float32Array): Promise<ChunkWord[]> {
  const run = await asr;
  if (!run) throw new Error("The speech model is not loaded");
  const durationSec = samples.length / WHISPER_SAMPLE_RATE;
  try {
    const out = await run(samples, { return_timestamps: "word" });
    const chunks = ((Array.isArray(out) ? out[0] : out)?.chunks ?? []) as AsrChunk[];
    return chunks.map(({ text, timestamp: [start, end] }) => ({ text, start, end: end ?? Math.min(start + 0.3, durationSec) }));
  } catch {
    // Models without word alignment (for example Moonshine) still give text.
    const out = await run(samples);
    return spreadWords((Array.isArray(out) ? out[0] : out)?.text ?? "", durationSec);
  }
}

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (msg.type === "load") load(msg.model);
  else {
    transcribe(msg.samples).then(
      (words) => send({ type: "result", id: msg.id, words }),
      (e: unknown) => send({ type: "error", id: msg.id, message: e instanceof Error ? e.message : "Transcription failed" }),
    );
  }
};
