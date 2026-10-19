const ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export interface ParsedYouTubeUrl {
  videoId: string;
  /** Start offset from a `t=` / `start=` parameter, in seconds. */
  startSec: number;
}

function parseTimeParam(value: string | null): number {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!match || !match[0]) return 0;
  const [, h, m, s] = match;
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
}

/** Accepts watch, youtu.be, shorts, embed, live and bare 11-character ids. */
export function parseYouTubeUrl(input: string): ParsedYouTubeUrl | null {
  const raw = input.trim();
  if (!raw) return null;
  if (ID_PATTERN.test(raw)) return { videoId: raw, startSec: 0 };

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^(www|m|music)\./, "");
  let videoId: string | null = null;

  if (host === "youtu.be") {
    videoId = url.pathname.split("/")[1] ?? null;
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") {
      videoId = url.searchParams.get("v");
    } else {
      const match = /^\/(?:embed|shorts|live|v)\/([^/?]+)/.exec(url.pathname);
      videoId = match?.[1] ?? null;
    }
  }

  if (!videoId || !ID_PATTERN.test(videoId)) return null;
  const startSec = parseTimeParam(url.searchParams.get("t") ?? url.searchParams.get("start"));
  return { videoId, startSec };
}

export function youtubeWatchUrl(videoId: string, startSec = 0): string {
  const t = startSec > 0 ? `&t=${Math.floor(startSec)}s` : "";
  return `https://www.youtube.com/watch?v=${videoId}${t}`;
}

export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
}
