import { describe, expect, it } from "vitest";
import {
  chunkFileName,
  findHeader,
  listedChunks,
  matchChunks,
  MAX_UPLOAD_PART_BYTES,
  TrackingUploadError,
  TrackingUploadOutcomeUnknownError,
  uploadTrackingFolder,
  type UploadFile,
  type UploadProgress,
} from "./upload";

const FILM = "3c1b7a52-6f0e-4d1e-9a0e-2b9d5c7e8f10";
const UPLOAD = "9b2f0c4e-1d3a-4c5b-8e7f-a1b2c3d4e5f6";

const headerText = (indexes: number[]) =>
  JSON.stringify({
    schema: "film-room.tracking",
    chunks: { items: indexes.map((index) => ({ index })) },
  });
const file = (path: string, body: string | Uint8Array<ArrayBuffer> = "x"): UploadFile => ({
  path,
  file: new Blob([body]),
});

/** A result folder as the browser lists it when the coach picks `result`. */
function resultFolder(chunks = 3, prefix = "result/"): UploadFile[] {
  return [
    file(`${prefix}header.json`, headerText([...Array(chunks).keys()])),
    file(`${prefix}result.json.gz`),
    ...[...Array(chunks).keys()].map((i) => file(`${prefix}${chunkFileName(i)}`, new Uint8Array([0x1f, 0x8b, i]))),
  ];
}

describe("picking the job's files", () => {
  it("finds header.json at the top of the result folder, or inside the job folder above it", () => {
    expect(findHeader(resultFolder()).path).toBe("result/header.json");
    const job = [file("trk_1/job.json"), file("trk_1/upload/game.mp4"), ...resultFolder(2, "trk_1/result/")];
    expect(findHeader(job).path).toBe("trk_1/result/header.json");
  });

  it("refuses a folder without a header, or with several jobs side by side", () => {
    expect(() => findHeader([file("videos/game.mp4")])).toThrow(/no header\.json/);
    const two = [...resultFolder(1, "jobs/trk_1/result/"), ...resultFolder(1, "jobs/trk_2/result/")];
    expect(() => findHeader(two)).toThrow(/more than one tracking job/);
  });

  it("reads the chunk list, and says plainly when header.json is not a tracker header", () => {
    expect(listedChunks(headerText([0, 1, 2]))).toEqual([0, 1, 2]);
    expect(() => listedChunks("{nope")).toThrow(/not valid JSON/);
    expect(() => listedChunks(JSON.stringify({ tracks: [] }))).toThrow(/does not list its chunks/);
  });

  it("matches every listed chunk next to the header, and names the missing ones", () => {
    const files = resultFolder(3);
    const job = matchChunks(files, findHeader(files), [0, 1, 2]);
    expect(job.chunks.map((c) => [c.index, c.file.path])).toEqual([
      [0, "result/chunks/0000.json.gz"],
      [1, "result/chunks/0001.json.gz"],
      [2, "result/chunks/0002.json.gz"],
    ]);
    expect(() => matchChunks(files, findHeader(files), [0, 1, 2, 3, 4, 5, 6])).toThrow(
      "The folder is missing chunks/0003.json.gz, chunks/0004.json.gz, chunks/0005.json.gz and 1 more",
    );
  });

  it("refuses a part over the per-request limit before sending anything", () => {
    const files = resultFolder(1);
    files[2] = {
      path: files[2]!.path,
      file: new Blob([new Uint8Array(MAX_UPLOAD_PART_BYTES + 1)]),
    };
    expect(() => matchChunks(files, findHeader(files), [0])).toThrow(/chunks\/0000\.json\.gz is 4\.0 MB, over the 4\.0 MB/);
  });
});

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** A fake server: records each request; `answer` can override a response. */
function fakeServer(answer?: (call: Call, n: number) => Response | undefined) {
  const calls: Call[] = [];
  const fetch = (async (path: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? "GET", path, body: init.body };
    calls.push(call);
    const custom = answer?.(call, calls.filter((c) => c.method === call.method && c.path === call.path).length);
    if (custom) return custom;
    if (call.method === "POST" && path.endsWith("/uploads"))
      return Response.json({ uploadId: UPLOAD, chunks: 3 }, { status: 201 });
    if (call.method === "POST") return Response.json({ run: { id: "run-1", jobId: "trk_1" } }, { status: 201 });
    return new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const base = `/api/films/${FILM}/tracking/uploads`;

describe("uploadTrackingFolder", () => {
  it("sends the header, each chunk in its own request, then finishes, reporting progress", async () => {
    const { calls, fetch } = fakeServer();
    const progress: UploadProgress[] = [];
    const run = await uploadTrackingFolder(FILM, resultFolder(3), {
      fetch,
      onProgress: (p) => progress.push(p),
    });

    expect(run).toEqual({ id: "run-1", jobId: "trk_1" });
    expect(calls[0]).toEqual({
      method: "POST",
      path: base,
      body: headerText([0, 1, 2]),
    });
    expect(
      calls
        .slice(1, 4)
        .map((c) => `${c.method} ${c.path}`)
        .sort(),
    ).toEqual([0, 1, 2].map((i) => `PUT ${base}/${UPLOAD}/chunks/${i}`));
    expect(calls[1]!.body).toBeInstanceOf(Blob);
    expect(calls[4]).toMatchObject({
      method: "POST",
      path: `${base}/${UPLOAD}`,
    });
    expect(calls).toHaveLength(5);
    expect(progress).toEqual([
      { stage: "header" },
      { stage: "chunks", done: 0, total: 3 },
      { stage: "chunks", done: 1, total: 3 },
      { stage: "chunks", done: 2, total: 3 },
      { stage: "chunks", done: 3, total: 3 },
      { stage: "saving", total: 3 },
    ]);
  });

  it("checks the folder before sending anything", async () => {
    const { calls, fetch } = fakeServer();
    const files = resultFolder(3).filter((f) => !f.path.endsWith("0001.json.gz"));
    await expect(uploadTrackingFolder(FILM, files, { fetch })).rejects.toThrow(/missing chunks\/0001\.json\.gz/);
    expect(calls).toEqual([]);
  });

  it("refuses a header.json over the per-request limit before sending anything", async () => {
    const { calls, fetch } = fakeServer();
    const files = resultFolder(1);
    files[0] = { path: files[0]!.path, file: new Blob([new Uint8Array(MAX_UPLOAD_PART_BYTES + 1)]) };
    await expect(uploadTrackingFolder(FILM, files, { fetch })).rejects.toThrow(/header\.json is 4\.0 MB, over the 4\.0 MB/);
    expect(calls).toEqual([]);
  });

  it("shows the server's reason when it refuses the header, and stages nothing", async () => {
    const { calls, fetch } = fakeServer((c) =>
      c.path === base
        ? Response.json(
            {
              error: "header.json: Tracking schema version 2 is newer than this app supports",
            },
            { status: 422 },
          )
        : undefined,
    );
    await expect(uploadTrackingFolder(FILM, resultFolder(1), { fetch })).rejects.toThrow(/schema version 2 is newer/);
    expect(calls).toHaveLength(1);
  });

  it("discards the staged upload when a chunk is refused, without finishing it", async () => {
    const { calls, fetch } = fakeServer((c) =>
      c.path.endsWith("/chunks/1")
        ? Response.json({ error: "chunks/0001.json.gz is not a gzip file" }, { status: 422 })
        : undefined,
    );
    await expect(uploadTrackingFolder(FILM, resultFolder(3), { fetch })).rejects.toThrow(
      "chunks/0001.json.gz is not a gzip file",
    );
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: `${base}/${UPLOAD}`,
    });
    expect(calls.some((c) => c.method === "POST" && c.path === `${base}/${UPLOAD}`)).toBe(false);
  });

  it("says when the platform refuses a request as too large", async () => {
    const { fetch } = fakeServer((c) =>
      c.path.endsWith("/chunks/0") ? new Response("Request Entity Too Large", { status: 413 }) : undefined,
    );
    await expect(uploadTrackingFolder(FILM, resultFolder(1), { fetch })).rejects.toThrow(
      "The server refused chunks/0000.json.gz as too large (the limit is 4.0 MB per request)",
    );
  });

  it("retries a chunk after a dropped connection or a passing server error, then gives up", async () => {
    const flaky = fakeServer((c, n) => {
      if (c.path.endsWith("/chunks/0") && n === 1) throw new TypeError("Failed to fetch");
      if (c.path.endsWith("/chunks/1") && n === 1) return new Response("busy", { status: 503 });
      return undefined;
    });
    await expect(uploadTrackingFolder(FILM, resultFolder(2), { fetch: flaky.fetch })).resolves.toMatchObject({ id: "run-1" });

    const down = fakeServer((c) => {
      if (c.path.endsWith("/chunks/0")) throw new TypeError("Failed to fetch");
      return undefined;
    });
    await expect(uploadTrackingFolder(FILM, resultFolder(1), { fetch: down.fetch })).rejects.toThrow(
      "Could not send chunks/0000.json.gz: the connection failed",
    );
    expect(down.calls.filter((c) => c.path.endsWith("/chunks/0"))).toHaveLength(3);
    expect(down.calls.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("sends the header once, without retrying", async () => {
    const busy = fakeServer((c) => (c.path === base ? new Response("busy", { status: 503 }) : undefined));
    await expect(uploadTrackingFolder(FILM, resultFolder(1), { fetch: busy.fetch })).rejects.toThrow(
      "Sending header.json failed (503)",
    );
    expect(busy.calls).toHaveLength(1);

    const down = fakeServer((c) => {
      if (c.path === base) throw new TypeError("Failed to fetch");
      return undefined;
    });
    await expect(uploadTrackingFolder(FILM, resultFolder(1), { fetch: down.fetch })).rejects.toThrow(
      "Could not send header.json: the connection failed",
    );
    expect(down.calls).toHaveLength(1);
  });

  it("does not retry finishing, nor claim the tracking is unchanged, when its answer is lost", async () => {
    const finishPath = `${base}/${UPLOAD}`;
    for (const lost of [
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => new Response("Gateway Timeout", { status: 504 }),
    ]) {
      const { calls, fetch } = fakeServer((c) => (c.method === "POST" && c.path === finishPath ? lost() : undefined));
      const error = await uploadTrackingFolder(FILM, resultFolder(2), { fetch }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TrackingUploadOutcomeUnknownError);
      expect((error as Error).message).toMatch(/may or may not have replaced the film's tracking\. Reload the page/);
      expect(calls.filter((c) => c.path === finishPath)).toEqual([{ method: "POST", path: finishPath, body: undefined }]);
    }
  });

  it("discards the upload when the server refuses to finish it", async () => {
    const finishPath = `${base}/${UPLOAD}`;
    const { calls, fetch } = fakeServer((c) =>
      c.method === "POST" && c.path === finishPath
        ? Response.json({ error: "Chunk 1 has frames out of order" }, { status: 422 })
        : undefined,
    );
    const error = await uploadTrackingFolder(FILM, resultFolder(2), { fetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TrackingUploadError);
    expect(error).not.toBeInstanceOf(TrackingUploadOutcomeUnknownError);
    expect((error as Error).message).toBe("Chunk 1 has frames out of order");
    expect(calls.filter((c) => c.method === "POST" && c.path === finishPath)).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: finishPath });
  });

  it("stops and discards the upload when the coach cancels", async () => {
    const controller = new AbortController();
    const { calls, fetch } = fakeServer((c) => {
      if (c.method === "PUT") controller.abort();
      return undefined;
    });
    await expect(
      uploadTrackingFolder(FILM, resultFolder(8), {
        fetch,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(calls.filter((c) => c.method === "PUT").length).toBeLessThan(8);
    expect(calls.at(-1)).toMatchObject({
      method: "DELETE",
      path: `${base}/${UPLOAD}`,
    });
  });

  it("is a TrackingUploadError for problems with the folder", async () => {
    await expect(
      uploadTrackingFolder(FILM, [file("a.txt")], {
        fetch: fakeServer().fetch,
      }),
    ).rejects.toBeInstanceOf(TrackingUploadError);
  });
});
