import { api } from "@/lib/api";
import { VideoClockLog } from "@/lib/video-clock";
import { buildDeepgramUrl, parseDeepgramMessage, toVideoWords } from "./deepgram";
import type { SpeechProvider } from "./provider";

const CLOCK_SAMPLE_MS = 250;

function pickMimeType(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return candidates.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
}

/** Streams the microphone to Deepgram and reports each final word on the video clock. */
export const deepgramProvider: SpeechProvider = {
  id: "deepgram",
  label: "Deepgram",
  unsupportedReason: () =>
    typeof window !== "undefined" && (typeof MediaRecorder === "undefined" || typeof WebSocket === "undefined")
      ? "This browser cannot stream audio to Deepgram. Use a recent Chrome, Edge, Firefox or Safari, or type your notes instead."
      : null,

  async start({ stream, keyterms, getVideoTime, handlers, signal }) {
    handlers.onLoading(null);
    const { token } = await api<{ token: string }>("/api/voice/token", { method: "POST", body: {} });
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(buildDeepgramUrl(keyterms), ["bearer", token]);
      const clock = new VideoClockLog();
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      let t0 = 0;
      let sampler: ReturnType<typeof setInterval> | undefined;
      let opened = false;
      let stopped = false;
      const sample = () => clock.add((performance.now() - t0) / 1000, getVideoTime());

      const close = () => {
        stopped = true;
        clearInterval(sampler);
        if (recorder.state !== "inactive") recorder.stop();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "CloseStream" }));
          ws.close();
        }
      };
      signal.addEventListener("abort", () => {
        close();
        if (!opened) reject(new DOMException("Aborted", "AbortError"));
      });

      ws.onopen = () => {
        opened = true;
        t0 = performance.now();
        sample();
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(e.data);
        };
        recorder.start(CLOCK_SAMPLE_MS);
        sampler = setInterval(() => {
          sample();
          clock.prune((performance.now() - t0) / 1000 - 60);
        }, CLOCK_SAMPLE_MS);
        handlers.onListening();
        resolve({
          stop: async () => {
            if (!stopped) close();
          },
        });
      };
      ws.onmessage = (msg) => {
        if (stopped || typeof msg.data !== "string") return;
        const event = parseDeepgramMessage(msg.data);
        if (event.type === "final") {
          handlers.onWords(toVideoWords(event.words, clock));
          handlers.onInterim("");
        } else if (event.type === "interim") handlers.onInterim(event.transcript);
        else if (event.type === "utteranceEnd") handlers.onUtteranceEnd();
      };
      ws.onerror = () => {
        if (opened) handlers.onError("Lost the connection to speech-to-text.");
      };
      ws.onclose = () => {
        if (!opened) reject(new Error("Could not connect to speech-to-text."));
        else if (!stopped) {
          close();
          handlers.onEnded();
        }
      };
    });
  },
};
