import { describe, expect, it } from "vitest";
import { parseYouTubeUrl } from "./youtube";

describe("parseYouTubeUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ", 0],
    ["https://youtu.be/dQw4w9WgXcQ", "dQw4w9WgXcQ", 0],
    ["https://youtu.be/dQw4w9WgXcQ?t=90", "dQw4w9WgXcQ", 90],
    ["https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s", "dQw4w9WgXcQ", 90],
    ["https://www.youtube.com/embed/dQw4w9WgXcQ?start=12", "dQw4w9WgXcQ", 12],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ", 0],
    ["https://www.youtube.com/live/dQw4w9WgXcQ?t=1h0m5s", "dQw4w9WgXcQ", 3605],
    ["youtube.com/watch?v=dQw4w9WgXcQ&list=PL123", "dQw4w9WgXcQ", 0],
    ["dQw4w9WgXcQ", "dQw4w9WgXcQ", 0],
  ])("parses %s", (input, videoId, startSec) => {
    expect(parseYouTubeUrl(input)).toEqual({ videoId, startSec });
  });

  it.each(["", "not a url", "https://vimeo.com/12345", "https://youtube.com/watch?v=short", "https://youtube.com/"])(
    "rejects %j",
    (input) => {
      expect(parseYouTubeUrl(input)).toBeNull();
    },
  );
});
