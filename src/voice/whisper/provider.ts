import type { SpeechProvider } from "../provider";
import { startPcmCapture } from "./capture";
import { createWorkerEngine } from "./engine";
import { WhisperSession, type WhisperEngine } from "./session";

/** One worker and model per page, kept across start and stop so a second recording starts at once. */
let shared: { model: string; engine: WhisperEngine } | undefined;

function engineFor(model: string): WhisperEngine {
  if (shared?.model !== model) {
    shared?.engine.dispose();
    shared = { model, engine: createWorkerEngine(model) };
  }
  return shared.engine;
}

/** Why in-browser speech recognition cannot run here, or null when it can. */
export function whisperUnsupportedReason(): string | null {
  if (typeof window === "undefined") return null;
  const missing =
    typeof Worker === "undefined" ||
    typeof WebAssembly === "undefined" ||
    typeof AudioContext === "undefined" ||
    typeof AudioWorkletNode === "undefined" ||
    !navigator.mediaDevices?.getUserMedia;
  return missing
    ? "In-browser speech recognition is not supported in this browser. Use a recent Chrome, Edge, Firefox or Safari, or type your notes instead."
    : null;
}

export function createWhisperProvider(model: string): SpeechProvider {
  return {
    id: "whisper",
    label: "In-browser Whisper",
    unsupportedReason: whisperUnsupportedReason,
    async start({ stream, getVideoTime, handlers, signal }) {
      const engine = engineFor(model);
      // Stopping while the model is still downloading abandons this worker; the browser keeps the files it already cached.
      const abandon = () => {
        engine.dispose();
        if (shared?.engine === engine) shared = undefined;
      };
      signal.addEventListener("abort", abandon, { once: true });
      try {
        handlers.onLoading(null);
        await engine.load(handlers.onLoading);
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");

        const session = new WhisperSession({ engine, getVideoTime, handlers });
        const capture = await startPcmCapture(stream, (pcm) => session.pushPcm(pcm));
        if (signal.aborted) {
          capture.stop();
          throw new DOMException("Aborted", "AbortError");
        }
        signal.removeEventListener("abort", abandon);
        handlers.onListening();
        return {
          async stop() {
            capture.stop();
            await session.finish();
          },
        };
      } catch (e) {
        signal.removeEventListener("abort", abandon);
        throw e;
      }
    },
  };
}
