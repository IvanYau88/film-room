/**
 * Smooth video time for drawing on the video.
 *
 * The YouTube embed updates its current time only about four times a second, so read every animation
 * frame it steps. This keeps the last time the player reported (stamped when it changed, not when it
 * was read) and runs on from it at the playback rate while playing. It never runs further than a short
 * gap past the last report, so a stall does not leave it ahead of the picture, and it never steps back a
 * little when a report lands behind its estimate (it waits there instead); a real seek still jumps.
 */
export class PlaybackClock {
  private video = 0;
  private stampMs = 0;
  private playing = false;
  private rate = 1;
  private lastRaw: number | null = null;
  private lastOut = 0;

  /** Feed what the player reports now; a changed time counts as a fresh report. */
  observe(rawSec: number, playing: boolean, rate: number, nowMs: number): void {
    const fresh = rawSec !== this.lastRaw || playing !== this.playing;
    this.lastRaw = rawSec;
    this.rate = rate > 0 ? rate : 1;
    this.playing = playing;
    if (fresh) {
      this.video = rawSec;
      this.stampMs = nowMs;
    }
  }

  /** Video time at `nowMs`. */
  timeAt(nowMs: number): number {
    let t = this.video;
    if (this.playing) {
      const ahead = Math.min(MAX_RUN_ON_SEC, Math.max(0, (nowMs - this.stampMs) / 1000)) * this.rate;
      t += ahead;
      // A report just behind the estimate: hold still until it catches up rather than jump back.
      if (t < this.lastOut && this.lastOut - t < MAX_HOLD_BACK_SEC) t = this.lastOut;
    }
    this.lastOut = t;
    return t;
  }
}

/** Reports come every quarter second or so; a longer silence is a stall, not playback. */
export const MAX_RUN_ON_SEC = 0.6;
/** A report further behind the estimate than this is a seek. */
export const MAX_HOLD_BACK_SEC = 0.3;
