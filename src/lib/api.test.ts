import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

const respond = (body: BodyInit | null, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api", () => {
  it("returns the JSON of a successful response, and nothing for 204", async () => {
    respond(JSON.stringify({ strokes: [] }));
    expect(await api("/x")).toEqual({ strokes: [] });
    respond(null, 204);
    expect(await api("/x")).toBeUndefined();
  });

  it("rejects a successful response whose body is cut off or unreadable", async () => {
    respond('{"strokes": [[0.1, 0.2');
    await expect(api("/x")).rejects.toThrow();
    const broken = new ReadableStream({ start: (c) => c.error(new DOMException("signal timed out", "TimeoutError")) });
    respond(broken);
    await expect(api("/x")).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("says the site could not be reached in plain words, and keeps an abort an abort", async () => {
    const failing = (e: unknown) => vi.stubGlobal("fetch", vi.fn(() => Promise.reject(e)));
    failing(new TypeError("Failed to fetch"));
    await expect(api("/x")).rejects.toThrow("Could not reach Film Room. Check your connection and try again");
    failing(new DOMException("The user aborted a request.", "AbortError"));
    await expect(api("/x")).rejects.toMatchObject({ name: "AbortError" });
  });

  it("carries the server's message on an error, or a generic one when the body is not JSON", async () => {
    respond(JSON.stringify({ error: "Clip not found" }), 404);
    await expect(api("/x")).rejects.toThrow("Clip not found");
    respond("<html>Bad gateway</html>", 502);
    await expect(api("/x")).rejects.toThrow(/^Something went wrong$/);
  });
});
