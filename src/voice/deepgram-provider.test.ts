// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deepgramProvider } from "./deepgram-provider";

/** Deepgram's side of the socket: it answers CloseStream with the words it still held, then closes. */
class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static last: FakeSocket;
  static made = 0;
  readyState = 0;
  sent: unknown[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  constructor() {
    super();
    FakeSocket.last = this;
    FakeSocket.made++;
    setTimeout(() => {
      if (this.readyState !== 0) return;
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    }, 30);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    setTimeout(() => {
      this.onclose?.();
      this.dispatchEvent(new Event("close"));
    });
  }
  say(word: string) {
    const words = [{ word, start: 0, end: 0.5 }];
    this.onmessage?.({ data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: word, words }] } }) });
  }
}

/** Holds the audio since its last chunk until it is stopped, as the browser's recorder does. */
class FakeRecorder {
  static isTypeSupported = () => true;
  state = "inactive";
  ondataavailable?: (e: { data: Blob }) => void;
  onstop?: () => void;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob(["last"]) });
      this.onstop?.();
    });
  }
}

beforeEach(() => {
  FakeSocket.made = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ token: "t" })));
});
afterEach(() => vi.unstubAllGlobals());

const start = (words: string[], onEnded = vi.fn(), signal = new AbortController().signal) => {
  const handlers = {
    onLoading: vi.fn(),
    onListening: vi.fn(),
    onWords: (w: Array<{ text: string }>) => words.push(...w.map((x) => x.text)),
    onInterim: vi.fn(),
    onUtteranceEnd: vi.fn(),
    onError: vi.fn(),
    onEnded,
  };
  return deepgramProvider.start({ stream: {} as MediaStream, keyterms: [], getVideoTime: () => 5, handlers, signal });
};

describe("deepgramProvider", () => {
  it("delivers the words still being transcribed when stopped, and only then resolves", async () => {
    const words: string[] = [];
    const onEnded = vi.fn();
    const session = await start(words, onEnded);
    const socket = FakeSocket.last;
    socket.say("Joel");
    let done = false;
    const stopping = session.stop().then(() => (done = true));
    await vi.waitFor(() => expect(socket.sent.at(-1)).toBe('{"type":"CloseStream"}'));
    // The recorder's last audio goes out before the stream is closed.
    expect(socket.sent.at(-2)).toBeInstanceOf(Blob);
    expect(done).toBe(false);
    socket.say("scored");
    socket.close();
    await stopping;
    expect(words).toEqual(["Joel", "scored"]);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it("does not hold the words back when Deepgram never answers", async () => {
    vi.useFakeTimers();
    try {
      const starting = start([]);
      await vi.advanceTimersByTimeAsync(50);
      const session = await starting;
      let done = false;
      void session.stop().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(4000);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(done).toBe(true);
      expect(FakeSocket.last.readyState).toBe(FakeSocket.CLOSED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a connection still opening when listening is cancelled", async () => {
    const cancel = new AbortController();
    const starting = start([], vi.fn(), cancel.signal);
    await vi.waitFor(() => expect(FakeSocket.made).toBe(1), { interval: 1 });
    cancel.abort();
    await expect(starting).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeSocket.last.readyState).toBe(FakeSocket.CLOSED);
  });

  it("says so when the connection drops by itself", async () => {
    const onEnded = vi.fn();
    const session = await start([], onEnded);
    FakeSocket.last.close();
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalledOnce());
    await session.stop();
  });
});
