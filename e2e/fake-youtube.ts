import type { Page } from "@playwright/test";

/**
 * A stand-in for YouTube's iframe API, for tests that need the video to have started: everything drawn on
 * the picture (tracking boxes, field marks) waits for a frame of the video itself, and the real embed is
 * blocked in these tests. The player keeps a clock (playing advances it, seeking and pausing set it) and
 * reports the same states as YouTube, so the app drives it exactly as it drives the real one.
 * Call it before `page.goto`; a page route wins over the context's block of YouTube.
 */
export async function fakeYouTube(page: Page, durationSec = 600) {
  await page.route("https://www.youtube.com/iframe_api", (route) =>
    route.fulfill({ contentType: "text/javascript", body: script(durationSec) }),
  );
}

/** One fake player as a test sees it: muted is the magnifier's second embed. */
export interface FakePlayer {
  muted: boolean;
  state: number;
  time: number;
}

/** The page's fake players, oldest first. */
export function fakePlayers(page: Page): Promise<FakePlayer[]> {
  return page.evaluate(() =>
    (window.fakeYouTubePlayers ?? []).map((p) => ({ muted: p.muted, state: p.getPlayerState(), time: p.getCurrentTime() })),
  );
}

declare global {
  interface Window {
    fakeYouTubePlayers?: Array<{ muted: boolean; getPlayerState(): number; getCurrentTime(): number }>;
  }
}

const script = (duration: number) => `
(() => {
  const State = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  class Player {
    constructor(mount, options) {
      this.options = options;
      this.state = State.UNSTARTED;
      this.time = 0;
      this.rate = 1;
      this.muted = false;
      this.last = performance.now();
      (window.fakeYouTubePlayers ??= []).push(this);
      // An iframe like the real embed, so the wheel and clicks over the picture behave as they do on YouTube.
      // It keeps its first, empty document and the picture is its own background: a srcdoc or src would be a
      // navigation, and Playwright sometimes never sees it finish, so the page never counts as network-idle.
      const frame = document.createElement("iframe");
      frame.dataset.fakeYoutube = "";
      frame.style.cssText = "width:100%;height:100%;border:0;display:block;background:linear-gradient(135deg,#1f3a1f,#2f4f2f)";
      mount.replaceWith(frame);
      this.frame = frame;
      this.timer = setInterval(() => this.advance(), 50);
      setTimeout(() => options.events?.onReady?.({ target: this }), 0);
    }
    advance() {
      const now = performance.now();
      if (this.state === State.PLAYING) this.time = Math.min(${duration}, this.time + ((now - this.last) / 1000) * this.rate);
      this.last = now;
    }
    set(state) {
      this.advance();
      if (this.state === state) return;
      this.state = state;
      setTimeout(() => this.options.events?.onStateChange?.({ target: this, data: state }), 0);
    }
    playVideo() { this.set(State.PLAYING); }
    pauseVideo() { this.set(State.PAUSED); }
    seekTo(t) {
      this.advance();
      this.time = Math.max(0, Math.min(${duration}, t));
      // As on YouTube, seeking a video that has not started plays it.
      if (this.state === State.UNSTARTED || this.state === State.CUED) this.set(State.PLAYING);
    }
    cueVideoById(id) { this.time = typeof id === "object" ? (id.startSeconds ?? 0) : 0; this.set(State.CUED); }
    loadVideoById(id) { this.time = typeof id === "object" ? (id.startSeconds ?? 0) : 0; this.set(State.PLAYING); }
    getCurrentTime() { this.advance(); return this.time; }
    getDuration() { return ${duration}; }
    getPlayerState() { return this.state; }
    getPlaybackRate() { return this.rate; }
    setPlaybackRate(r) { this.rate = r; }
    mute() { this.muted = true; }
    destroy() {
      clearInterval(this.timer);
      this.frame.remove();
      window.fakeYouTubePlayers = window.fakeYouTubePlayers.filter((p) => p !== this);
    }
  }
  window.YT = { Player, PlayerState: State };
  window.onYouTubeIframeAPIReady?.();
})();
`;
