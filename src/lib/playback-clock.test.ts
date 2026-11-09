import { describe, expect, it } from "vitest";
import { MAX_RUN_ON_SEC, PlaybackClock } from "./playback-clock";

describe("PlaybackClock", () => {
  it("runs on smoothly between the player's quarter-second reports", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 1, 1000);
    expect(c.timeAt(1000)).toBeCloseTo(10);
    // Read every animation frame: the player still says 10, the clock moves on.
    c.observe(10, true, 1, 1100);
    expect(c.timeAt(1100)).toBeCloseTo(10.1);
    c.observe(10, true, 1, 1200);
    expect(c.timeAt(1200)).toBeCloseTo(10.2);
    c.observe(10.25, true, 1, 1250);
    expect(c.timeAt(1300)).toBeCloseTo(10.3);
  });

  it("stamps a report when it changed, not when it was read again", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 1, 0);
    c.observe(10, true, 1, 200);
    expect(c.timeAt(200)).toBeCloseTo(10.2);
  });

  it("follows the playback rate", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 0.5, 0);
    expect(c.timeAt(200)).toBeCloseTo(10.1);
  });

  it("holds still while paused", () => {
    const c = new PlaybackClock();
    c.observe(10, false, 1, 0);
    expect(c.timeAt(5000)).toBe(10);
  });

  it("does not run far ahead of a stalled player", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 1, 0);
    expect(c.timeAt(5000)).toBeCloseTo(10 + MAX_RUN_ON_SEC);
  });

  it("waits for a slightly late report instead of stepping back", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 1, 0);
    expect(c.timeAt(300)).toBeCloseTo(10.3);
    c.observe(10.2, true, 1, 300);
    expect(c.timeAt(300)).toBeCloseTo(10.3);
    // The report says 10.2 at 300 ms, so at 400 ms the picture is at 10.3: the clock was there already.
    expect(c.timeAt(400)).toBeCloseTo(10.3);
    expect(c.timeAt(500)).toBeCloseTo(10.4);
  });

  it("jumps on a seek, forwards or back", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 1, 0);
    c.timeAt(100);
    c.observe(4, true, 1, 120);
    expect(c.timeAt(120)).toBe(4);
    c.observe(40, true, 1, 200);
    expect(c.timeAt(200)).toBe(40);
  });

  it("jumps back on a paused seek", () => {
    const c = new PlaybackClock();
    c.observe(10, true, 1, 0);
    c.timeAt(200);
    c.observe(10.1, false, 1, 210);
    expect(c.timeAt(210)).toBe(10.1);
  });
});
