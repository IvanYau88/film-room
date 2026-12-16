import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { steadyStart, trailingVelocity } from "./links";
import { prepareRun, readChunk, MAX_CHUNK_UNPACKED_BYTES, TrackingImportError, uploadSource, type TrackingSource } from "./import";
import { TrackingSchemaError } from "./schema";
import { resolveThrows, throwDraft } from "./throws";

// Header and first chunk of the worker's run on the RX 7800 XT (shared with the tracker's tests).
const DIR = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- edited freely to break it on purpose
type Json = any;
const realHeader = (): Json => JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
const realChunk = () => readFileSync(new URL("0000.json.gz", DIR));

/** The real run, cut down to its first chunk (only that one is in the fixtures). */
function source(edit?: (header: Json) => void, chunk: () => Buffer = realChunk): TrackingSource {
  const header = realHeader();
  header.chunks.items = header.chunks.items.slice(0, 1);
  edit?.(header);
  return { header: async () => header, chunk: async () => chunk() };
}

/** Another job's result, as a re-track would deliver: the same footage, a different job id. */
const anotherJob = () =>
  source(
    (header) => {
      header.job.id = "trk_another_job";
    },
    () => gzipSync(JSON.stringify({ ...JSON.parse(gunzipSync(realChunk()).toString("utf8")), job_id: "trk_another_job" })),
  );

describe("prepareRun with the drone's motion", () => {
  it("takes a pan out of each track's end positions and velocity", async () => {
    // The same run, filmed while the drone pans left: each frame is the last one moved right by a small
    // share of the frame width. On the ground nothing changes, so with the pan taken out the ends match.
    const PAN = 0.0002;
    const original = JSON.parse(gunzipSync(realChunk()).toString("utf8")) as Json;
    const panned = JSON.parse(JSON.stringify(original)) as Json;
    panned.frames.forEach((f: Json, k: number) => {
      f.cam = [1, 0, PAN, 0, 1, 0, 0, 0];
      for (const d of f.dets) d.box[0] = Math.min(d.box[0] + PAN * k, 1 - d.box[2]);
    });
    const plain = await prepareRun(source());
    const moved = await prepareRun(
      source(
        (h) => {
          h.pipeline.camera_motion = { method: "sparse-flow-homography", version: 1, max_side_px: 960 };
        },
        () => gzipSync(JSON.stringify(panned)),
      ),
    );
    const byId = new Map(plain.tracks.map((t) => [t.trackId, t]));
    const cx = (b: number[]) => b[0]! + b[2]! / 2;
    const pairs = moved.tracks.flatMap((a) => moved.tracks.filter((b) => b.firstT > a.lastT).map((b) => [a, b] as const));
    let checked = 0;
    for (const m of moved.tracks) {
      const p = byId.get(m.trackId)!;
      expect(m.firstShot).toBe(0);
      expect(m.lastShot).toBe(0);
      if (p.lastVel && m.lastVelSteady) {
        expect(m.lastVelSteady[0]).toBeCloseTo(p.lastVel[0], 3);
        // In the frame the pan shows as motion to the right that the player never made.
        expect(m.lastVel![0]).toBeGreaterThan(p.lastVel[0]);
        checked += 1;
      }
    }
    // Carried into A's last frame, B's start sits where it was on the ground relative to A.
    for (const [a, b] of pairs.slice(0, 40)) {
      const pa = byId.get(a.trackId)!;
      const pb = byId.get(b.trackId)!;
      if (cx(a.lastBox) + 1e-9 >= 1 - a.lastBox[2] || cx(b.firstBox) + 1e-9 >= 1 - b.firstBox[2]) continue;
      expect(steadyStart(a, b)![0] - cx(a.lastBox)).toBeCloseTo(cx(pb.firstBox) - cx(pa.lastBox), 6);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("records no ground positions for a run without camera motion", async () => {
    const run = await prepareRun(source());
    expect(run.tracks.every((t) => t.firstCam === undefined && t.lastShot === undefined)).toBe(true);
  });
});

describe("prepareRun", () => {
  it("checks the header and chunks and records each track's first and last box", async () => {
    const run = await prepareRun(source());
    expect(run).toMatchObject({ width: 1920, height: 1080, jobId: realHeader().job.id, sceneCuts: [21.154] });
    expect(run.chunks).toHaveLength(1);
    const frames = readChunk(run.chunks[0]!.data);
    expect(frames.length).toBeGreaterThan(100);
    const first = frames[0]!.dets[0]!;
    const ends = run.tracks.find((t) => t.trackId === first.track_id)!;
    expect(ends.firstT).toBe(frames[0]!.t);
    expect(ends.firstBox).toEqual(first.box);
    expect(ends.lastT).toBeGreaterThan(ends.firstT);
    expect(run.header).not.toHaveProperty("chunks");
  });

  it("records how fast each track was moving at its end", async () => {
    const run = await prepareRun(source());
    const frames = readChunk((await prepareRun(source())).chunks[0]!.data);
    const withVel = run.tracks.filter((t) => t.lastVel);
    expect(withVel.length).toBeGreaterThan(0);
    for (const t of withVel) {
      const samples = frames.flatMap((f) =>
        f.dets.filter((d) => d.track_id === t.trackId).map((d) => [f.t, d.box[0] + d.box[2] / 2, d.box[1] + d.box[3] / 2] as const),
      );
      const [vx, vy] = trailingVelocity(samples)!;
      expect(t.lastVel![0]).toBeCloseTo(vx, 9);
      expect(t.lastVel![1]).toBeCloseTo(vy, 9);
      // Walking pace, in frame widths per second, not a jump between two tracks or a unit mix-up.
      expect(Math.hypot(vx, vy)).toBeLessThan(0.5);
    }
  });

  it("records how each track looks and keeps the thumbnails, for an appearance method it knows", async () => {
    const appearance = { method: "region-lab-lda", version: 1, dims: 2, min_box_h_px: 14, sample_every_sec: 0.5, min_samples: 3 };
    const withLooks = (method = appearance) => (h: Json) => {
      h.pipeline.appearance = method;
      h.tracks = h.tracks.map((t: Json, i: number) => ({ ...t, appearance: i === 0 ? { vector: [1.5, -2], samples: 9 } : null }));
    };
    const firstId = realHeader().tracks[0].track_id;
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const chunkWithThumb = () => {
      const chunk = JSON.parse(gunzipSync(realChunk()).toString("utf8"));
      chunk.thumbs = [{ track_id: firstId, jpeg: jpeg.toString("base64") }];
      return gzipSync(JSON.stringify(chunk));
    };
    const run = await prepareRun(source(withLooks(), chunkWithThumb));
    expect(run.tracks.find((t) => t.trackId === firstId)?.look).toEqual([1.5, -2]);
    expect(run.tracks.filter((t) => t.look)).toHaveLength(1);
    expect(run.thumbs).toEqual([{ trackId: firstId, data: jpeg }]);
    // Stored chunks keep only the frames.
    expect(JSON.parse(gunzipSync(run.chunks[0]!.data).toString("utf8"))).not.toHaveProperty("thumbs");
    // A method this app cannot compare is ignored rather than mixed in.
    const other = await prepareRun(source(withLooks({ ...appearance, method: "osnet" })));
    expect(other.tracks.some((t) => t.look)).toBe(false);
  });

  it("refuses a chunk that is not gzipped JSON, or one that breaks the schema", async () => {
    await expect(prepareRun(source(undefined, () => Buffer.from("nope")))).rejects.toThrow(TrackingImportError);
    await expect(prepareRun(source(undefined, () => gzipSync("{}")))).rejects.toThrow(TrackingSchemaError);
    await expect(prepareRun(source((h) => (h.schema_version = 2)))).rejects.toThrow(/newer than this app supports/);
  });
});

describe("uploadSource", () => {
  /** The real header cut down to `n` chunks. */
  const header = (n: number) => {
    const h = realHeader();
    h.chunks.items = h.chunks.items.slice(0, n);
    return h;
  };

  it("feeds a staged upload through the same checks as any import", async () => {
    const run = await prepareRun(uploadSource(header(1), async (i) => (i === 0 ? realChunk() : null)));
    expect(run.chunks).toHaveLength(1);
    expect(run.jobId).toBe(realHeader().job.id);
  });

  it("names a chunk that never arrived, and refuses a broken one", async () => {
    await expect(prepareRun(uploadSource(header(2), async (i) => (i === 0 ? realChunk() : null)))).rejects.toThrow(
      new TrackingImportError("chunks/0001.json.gz was not uploaded"),
    );
    await expect(prepareRun(uploadSource(header(1), async () => Buffer.from("nope")))).rejects.toThrow(
      "chunks/0000.json.gz is not gzipped JSON",
    );
    await expect(prepareRun(uploadSource(header(1), async () => gzipSync("{}")))).rejects.toThrow(
      new TrackingSchemaError('chunks/0000.json.gz: Not a tracking file: expected schema "film-room.tracking.chunk", got undefined'),
    );
    // The real chunk 0 sent again as chunk 1 (a file picked twice) is caught by its index.
    await expect(prepareRun(uploadSource(header(2), async () => realChunk()))).rejects.toThrow(
      "chunks/0001.json.gz holds chunk 0 instead",
    );
  });

  it("refuses a chunk that unpacks to far more than any real one", async () => {
    // 80 MB of zeros packs to about 80 KB: small enough to upload, too big to unpack.
    const bomb = gzipSync(Buffer.alloc(MAX_CHUNK_UNPACKED_BYTES + 16 * 1024 * 1024));
    await expect(prepareRun(uploadSource(header(1), async () => bomb))).rejects.toThrow("chunks/0000.json.gz unpacks to more than 64 MB");
  });
});

describe("tracking storage", () => {
  let handle: DbHandle;
  let repo: Repo;

  beforeAll(async () => {
    handle = await connectPglite();
    await migrateAndSeed(handle);
    repo = createRepo(handle.db);
  }, 60_000);

  afterAll(async () => {
    await handle.close();
  });

  it("reads overlapping windows without sharing mutable frames or using the previous run's data", async () => {
    const film = await repo.createFilm({ title: "Overlap", youtubeId: "overlap0000", filmedOn: "2026-10-26" });
    const base = await prepareRun(source());
    const chunk = (index: number, startT: number, endT: number, times: number[]) => ({
      index, startT, endT, data: gzipSync(JSON.stringify({ frames: times.map((t, i) => ({ i, t, dets: [] })) })),
    });
    const run = await repo.saveTrackingRun(film.id, {
      ...base, chunks: [chunk(0, 465, 469, [465, 468]), chunk(1, 469, 480, [469, 473]), chunk(2, 490, 495, [490])],
    });
    const [first, second] = await Promise.all([
      repo.trackingFrames(run.id, 465, 469),
      repo.trackingFrames(run.id, 469, 490),
    ]);
    expect(first.map((f) => f.t)).toEqual([465, 468, 469]);
    expect(second.map((f) => f.t)).toEqual([469, 473, 490]);
    first[2]!.t = 0;
    expect((await repo.trackingFrames(run.id, 469, 469))[0]?.t).toBe(469);
    expect(await repo.trackingFrames(run.id, 480, 489)).toEqual([]);
    const next = await repo.saveTrackingRun(film.id, { ...base, chunks: [chunk(0, 465, 470, [466])] });
    expect((await repo.trackingFrames(next.id, 465, 490)).map((f) => f.t)).toEqual([466]);
    await repo.deleteFilm(film.id);
  });

  it("stores a run, reads frames back by time, and labels tracks over time ranges", async () => {
    const film = await repo.createFilm({ title: "10-26 practice", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const rory = (await repo.getPlayerBySlug("rory"))!;
    expect(await repo.getTrackingRun(film.id)).toBeNull();

    const run = await repo.saveTrackingRun(film.id, await prepareRun(source()));
    expect(await repo.getTrackingRun(film.id)).toMatchObject({ id: run.id, trackCount: run.trackCount });
    expect(await repo.setTrackingOffset(film.id, 899)).toMatchObject({ youtubeOffsetSec: 899 });

    const frames = await repo.trackingFrames(run.id, 2, 3);
    expect(frames.length).toBeGreaterThan(10);
    expect(frames.every((f) => f.t >= 2 && f.t <= 3)).toBe(true);
    expect(await repo.trackingFrames(run.id, 20, 30)).toEqual([]);

    const trackId = frames[0]!.dets[0]!.track_id;
    await repo.setTrackLabel(run.id, trackId, { startT: 0, endT: 10 }, joel.id);
    const labels = await repo.setTrackLabel(run.id, trackId, { startT: 6, endT: 10 }, rory.id);
    expect(labels.map((l) => [l.playerId, l.startT, l.endT])).toEqual([
      [joel.id, 0, 6],
      [rory.id, 6, 10],
    ]);
    expect(await repo.setTrackLabel(run.id, trackId, { startT: 0, endT: 10 }, null)).toEqual([]);

    // Importing another tracking replaces the run; the name moves to the box in the same place (`carryNames`).
    // Deleting the film removes everything.
    await repo.setTrackLabel(run.id, trackId, { startT: 0, endT: 10 }, joel.id);
    const again = await repo.saveTrackingRun(film.id, await prepareRun(anotherJob()));
    expect(again.id).not.toBe(run.id);
    expect(again.carriedNames).toEqual({ carried: 1, unmatched: 0 });
    expect((await repo.listTrackLabels(again.id)).map((l) => l.playerId)).toEqual([joel.id]);
    expect(await repo.listTrackLabels(run.id)).toEqual([]);
    await repo.deleteFilm(film.id);
    expect(await repo.getTrackingRun(film.id)).toBeNull();
  });

  it("works out the run's summary for a run stored before summaries, once", async () => {
    const film = await repo.createFilm({ title: "Old run", youtubeId: "oldrun00000", filmedOn: "2026-10-26" });
    const run = await repo.saveTrackingRun(film.id, await prepareRun(source()));
    await handle.db.execute(sql`update tracking_runs set summary = null where id = ${run.id}`);
    expect(await repo.getTrackingRun(film.id)).toEqual(run);
    const stored = (await handle.db.execute(sql`select summary from tracking_runs where id = ${run.id}`)) as unknown as {
      rows: Array<{ summary: { trackCount: number } }>;
    };
    expect(stored.rows[0]!.summary.trackCount).toBe(run.trackCount);
    await repo.deleteFilm(film.id);
  });

  it("hides tracks as not a player, restores them, and moves the marks to another tracking of the film", async () => {
    const film = await repo.createFilm({ title: "Hidden", youtubeId: "hidden00000", filmedOn: "2026-10-26" });
    const run = await repo.saveTrackingRun(film.id, await prepareRun(source()));
    expect(run.hiddenTracks).toEqual([]);
    expect(await repo.setTrackHidden(run.id, 5, true)).toEqual([5]);
    expect(await repo.setTrackHidden(run.id, 2, true)).toEqual([2, 5]);
    expect(await repo.setTrackHidden(run.id, 2, true)).toEqual([2, 5]);
    expect((await repo.getTrackingRun(film.id))!.hiddenTracks).toEqual([2, 5]);
    expect(await repo.setTrackHidden(run.id, 5, false)).toEqual([2]);
    const again = await repo.saveTrackingRun(film.id, await prepareRun(anotherJob()));
    expect(again.hiddenTracks).toEqual([2]);
    await repo.deleteFilm(film.id);
  });

  it("stages a browser upload apart from the film's run until it is finished", async () => {
    const film = await repo.createFilm({ title: "upload", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
    const other = await repo.createFilm({ title: "other", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
    const existing = await repo.saveTrackingRun(film.id, await prepareRun(source()));
    const header = realHeader();
    header.chunks.items = header.chunks.items.slice(0, 2);
    const uploadId = await repo.startTrackingUpload(film.id, header, [0, 1]);
    expect(await repo.trackingUploadChunkIndexes(film.id, uploadId)).toEqual([0, 1]);
    expect(await repo.trackingUploadChunkIndexes(other.id, uploadId)).toBeNull();

    // Sending a chunk again replaces it.
    await repo.putTrackingUploadChunk(uploadId, 0, Buffer.from("first try"));
    await repo.putTrackingUploadChunk(uploadId, 0, realChunk());
    expect(await repo.getTrackingUploadChunk(uploadId, 0)).toEqual(realChunk());
    expect(await repo.getTrackingUploadChunk(uploadId, 1)).toBeNull();

    // Half-finished: finishing fails and the film keeps its run.
    const staged = (await repo.getTrackingUploadHeader(film.id, uploadId))!;
    expect(staged).toEqual(header);
    const finish = () => prepareRun(uploadSource(staged, (i) => repo.getTrackingUploadChunk(uploadId, i)));
    await expect(finish()).rejects.toThrow("chunks/0001.json.gz was not uploaded");
    expect(await repo.getTrackingRun(film.id)).toMatchObject({ id: existing.id });

    // A newer upload for the film discards this one; deleting the film removes its uploads.
    const newer = await repo.startTrackingUpload(film.id, header, [0, 1]);
    expect(await repo.getTrackingUploadHeader(film.id, uploadId)).toBeNull();
    expect(await repo.getTrackingUploadChunk(uploadId, 0)).toBeNull();
    expect(await repo.deleteTrackingUpload(other.id, newer)).toBe(false);
    await repo.deleteFilm(film.id);
    expect(await repo.getTrackingUploadHeader(film.id, newer)).toBeNull();
    await repo.deleteFilm(other.id);
  });

  it("discards uploads left unfinished for a day when the next one starts", async () => {
    const [stale, fresh, next] = await Promise.all(
      ["stale", "fresh", "next"].map((title) => repo.createFilm({ title, youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" })),
    );
    const staleUpload = await repo.startTrackingUpload(stale!.id, realHeader(), [0]);
    const freshUpload = await repo.startTrackingUpload(fresh!.id, realHeader(), [0]);
    await handle.db.execute(sql`update tracking_uploads set created_at = now() - interval '25 hours' where id = ${staleUpload}`);
    await repo.startTrackingUpload(next!.id, realHeader(), [0]);
    expect(await repo.getTrackingUploadHeader(stale!.id, staleUpload)).toBeNull();
    expect(await repo.getTrackingUploadHeader(fresh!.id, freshUpload)).not.toBeNull();
    for (const film of [stale, fresh, next]) await repo.deleteFilm(film!.id);
  });

  it("finishes an upload into a run like an import", async () => {
    const film = await repo.createFilm({ title: "finish", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
    const header = realHeader();
    header.chunks.items = header.chunks.items.slice(0, 1);
    const uploadId = await repo.startTrackingUpload(film.id, header, [0]);
    await repo.putTrackingUploadChunk(uploadId, 0, realChunk());
    const staged = (await repo.getTrackingUploadHeader(film.id, uploadId))!;
    const prepared = await prepareRun(uploadSource(staged, (i) => repo.getTrackingUploadChunk(uploadId, i)));
    const run = await repo.saveTrackingRun(film.id, prepared);
    expect(run).toMatchObject({ jobId: header.job.id, trackCount: prepared.tracks.length });
    expect((await repo.trackingFrames(run.id, 2, 3)).length).toBeGreaterThan(10);
    expect(await repo.deleteTrackingUpload(film.id, uploadId)).toBe(true);
    await repo.deleteFilm(film.id);
  });

  it("keeps the disc flights and drafts each throw between named players once", async () => {
    // The flight the disc finder found in this clip at 15:05 (file time 5.9 s), cut down to three points.
    const flight = {
      flight_id: 1,
      first_t: 5.933,
      last_t: 7.267,
      points: [
        { t: 5.933, xy: [0.3563, 0.3424] },
        { t: 6.6, xy: [0.45, 0.335] },
        { t: 7.267, xy: [0.5334, 0.3607] },
      ],
      speed: 0.237,
      thrower_track_id: 12,
      receiver_track_id: 9,
      estimate: true,
    };
    const disc = { method: "motion", version: 1, params: {}, candidates: 196, flights: [flight] };
    const film = await repo.createFilm({ title: "throws", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
    const run = await repo.saveTrackingRun(film.id, await prepareRun(source((h) => (h.disc = disc))));
    expect(run.throwCount).toBe(1);
    expect(run.discTracked).toBe(true);
    await repo.setTrackingOffset(film.id, 899.13);
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const rory = (await repo.getPlayerBySlug("rory"))!;
    const names = new Map((await repo.listPlayers()).map((p) => [p.id, p.name]));

    const throwsNow = async () => {
      const { flights } = await repo.getDiscFlights(run.id);
      return resolveThrows(flights, 899.13, await repo.listTrackLabels(run.id));
    };
    await repo.setTrackLabel(run.id, 12, { startT: 0, endT: 45 }, joel.id);
    expect(throwDraft((await throwsNow())[0]!, names)).toBeNull();
    await repo.setTrackLabel(run.id, 9, { startT: 0, endT: 45 }, rory.id);
    const draft = throwDraft((await throwsNow())[0]!, names)!;
    expect(draft).toMatchObject({ note: "Joel to Rory", playerIds: [joel.id, rory.id] });

    const [clip] = await repo.draftThrows(film.id, run.id, [draft]);
    expect(clip).toMatchObject({ status: "pending", source: "tracking", tag: "coaching", note: "Joel to Rory" });
    expect(clip!.startSec).toBeCloseTo(903.063);
    // A dismissed draft is not drafted again.
    await repo.deleteClip(clip!.id);
    expect(await repo.draftThrows(film.id, run.id, [draft])).toEqual([]);
    expect((await repo.getDiscFlights(run.id)).drafted).toEqual([1]);
    await repo.deleteFilm(film.id);
  });
});
