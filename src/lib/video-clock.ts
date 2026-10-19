/**
 * Maps time on the microphone stream to time on the video.
 *
 * Speech-to-text timestamps words relative to the start of the audio, but the
 * reviewer pauses, rewinds and seeks while talking. The recorder samples the
 * player's currentTime alongside the audio clock; this turns those samples
 * back into a video time for any word.
 */
export interface ClockSample {
  /** Seconds since the microphone stream started. */
  audio: number;
  /** Player currentTime at that moment. */
  video: number;
}

/** A jump bigger than this between audio and video progress is a seek, not playback. */
const SEEK_TOLERANCE = 0.75;

export class VideoClockLog {
  private samples: ClockSample[] = [];

  add(audio: number, video: number): void {
    const last = this.samples[this.samples.length - 1];
    if (last && audio < last.audio) return;
    this.samples.push({ audio, video });
  }

  get size(): number {
    return this.samples.length;
  }

  /** Drop samples older than `audio`, keeping one before it for interpolation. */
  prune(audio: number): void {
    const keepFrom = this.samples.findLastIndex((s) => s.audio <= audio);
    if (keepFrom > 0) this.samples = this.samples.slice(keepFrom);
  }

  videoTimeAt(audio: number): number {
    const samples = this.samples;
    const first = samples[0];
    const last = samples[samples.length - 1];
    if (!first || !last) return 0;
    if (audio <= first.audio) return first.video;
    if (audio >= last.audio) return last.video;

    const nextIndex = samples.findIndex((s) => s.audio >= audio);
    const next = samples[nextIndex]!;
    const prev = samples[nextIndex - 1]!;
    const audioDelta = next.audio - prev.audio;
    const videoDelta = next.video - prev.video;

    // Playing (rate 1) or paused (rate 0) between samples: interpolate.
    const isSmooth = videoDelta >= 0 && videoDelta <= audioDelta + SEEK_TOLERANCE;
    if (!isSmooth || audioDelta === 0) return prev.video;
    return prev.video + videoDelta * ((audio - prev.audio) / audioDelta);
  }
}
