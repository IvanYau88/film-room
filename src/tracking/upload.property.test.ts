import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chunkFileName, TrackingUploadError, TrackingUploadOutcomeUnknownError, uploadTrackingFolder, type UploadFile } from "./upload";

// Property test for a bug fixed in uploading a tracking result from the browser: the rule the fix set, for any
// way the server or the connection may answer.

const FILM = "3c1b7a52-6f0e-4d1e-9a0e-2b9d5c7e8f10";
const UPLOAD = "9b2f0c4e-1d3a-4c5b-8e7f-a1b2c3d4e5f6";
const base = `/api/films/${FILM}/tracking/uploads`;
const finishPath = `${base}/${UPLOAD}`;
const CHUNK_ATTEMPTS = 3;

function resultFolder(chunks: number): UploadFile[] {
  const header = JSON.stringify({ schema: "film-room.tracking", chunks: { items: [...Array(chunks).keys()].map((index) => ({ index })) } });
  return [
    { path: "result/header.json", file: new Blob([header]) },
    ...[...Array(chunks).keys()].map((i) => ({ path: `result/${chunkFileName(i)}`, file: new Blob([new Uint8Array([0x1f, 0x8b, i])]) })),
  ];
}

/** How one request is answered: done, refused, failing on the server, or never answered. */
type Answer = "ok" | 400 | 413 | 422 | 500 | 503 | 504 | "lost";
const answer = fc.oneof({ weight: 4, arbitrary: fc.constant<Answer>("ok") }, { weight: 3, arbitrary: fc.constantFrom<Answer>(400, 413, 422, 500, 503, 504, "lost") });
const definite = (a: Answer) => a === "ok" || (typeof a === "number" && a < 500);

describe("uploading a tracking result", () => {
  // 59d75b8 (review, "Retry only chunk uploads and flag lost finish outcomes"): only chunks are sent again, and
  // when the answer to finishing is lost the run may have been saved, so it is neither sent again nor discarded,
  // and the coach is told to reload instead of being told the film's tracking is unchanged.
  it("sends the header and the finish once, retries only chunks, and discards only an upload that surely failed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 6 }), fc.array(answer, { maxLength: 30 }), async (chunks, answers) => {
        const calls: { method: string; path: string; answer: Answer | null }[] = [];
        let next = 0;
        const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const method = init?.method ?? "GET";
          const path = String(input);
          if (method === "DELETE") {
            calls.push({ method, path, answer: null });
            return new Response(null, { status: 204 });
          }
          const a = answers[next++] ?? "ok";
          calls.push({ method, path, answer: a });
          if (a === "lost") throw new TypeError("Failed to fetch");
          if (a !== "ok") return Response.json({ error: `refused (${a})` }, { status: a });
          if (path === base) return Response.json({ uploadId: UPLOAD });
          if (path === finishPath) return Response.json({ run: { id: "run-1" } });
          return new Response(null, { status: 204 });
        };
        const outcome = await uploadTrackingFolder(FILM, resultFolder(chunks), { fetch: fetch as typeof globalThis.fetch }).then(
          (run) => ({ run }),
          (error: unknown) => ({ error }),
        );

        const header = calls.filter((c) => c.path === base);
        const finish = calls.filter((c) => c.method === "POST" && c.path === finishPath);
        const discard = calls.filter((c) => c.method === "DELETE");
        expect(header).toHaveLength(1);
        expect(finish.length).toBeLessThanOrEqual(1);
        expect(discard.length).toBeLessThanOrEqual(1);
        for (let i = 0; i < chunks; i++) {
          const tries = calls.filter((c) => c.path === `${base}/${UPLOAD}/chunks/${i}`);
          expect(tries.length).toBeLessThanOrEqual(CHUNK_ATTEMPTS);
          // Sent again only after a failure that may pass, never after it was taken or refused.
          tries.slice(0, -1).forEach((t) => expect(definite(t.answer!)).toBe(false));
          if (finish.length) expect(tries.at(-1)?.answer).toBe("ok");
        }

        if (header[0]!.answer !== "ok") {
          expect(calls).toHaveLength(1);
          expect(outcome).toEqual({ error: expect.any(TrackingUploadError) });
          return;
        }
        const finished = finish[0]?.answer ?? null;
        if (finished === "ok") {
          expect(outcome).toEqual({ run: { id: "run-1" } });
          expect(discard).toEqual([]);
        } else if (finished !== null && !definite(finished)) {
          expect("error" in outcome && outcome.error instanceof TrackingUploadOutcomeUnknownError).toBe(true);
          expect(discard).toEqual([]);
        } else {
          expect("error" in outcome && outcome.error instanceof TrackingUploadError && !(outcome.error instanceof TrackingUploadOutcomeUnknownError)).toBe(true);
          expect(discard).toEqual([{ method: "DELETE", path: finishPath, answer: null }]);
          expect(calls.at(-1)?.method).toBe("DELETE");
        }
      }),
      { numRuns: 200 },
    );
  });
});
