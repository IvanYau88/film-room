import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import { prepareRun, readChunk, TrackingImportError, type TrackingSource } from "./import";
import { TrackingSchemaError } from "./schema";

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

  it("refuses a chunk that is not gzipped JSON, or one that breaks the schema", async () => {
    await expect(prepareRun(source(undefined, () => Buffer.from("nope")))).rejects.toThrow(TrackingImportError);
    await expect(prepareRun(source(undefined, () => gzipSync("{}")))).rejects.toThrow(TrackingSchemaError);
    await expect(prepareRun(source((h) => (h.schema_version = 2)))).rejects.toThrow(/newer than this app supports/);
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

  it("stores a run, reads frames back by time, and labels tracks over time ranges", async () => {
    const film = await repo.createFilm({ title: "10-26 practice", youtubeId: "n12f7Z8FtZE", filmedOn: "2026-10-26" });
    const josh = (await repo.getPlayerBySlug("josh"))!;
    const ryan = (await repo.getPlayerBySlug("ryan"))!;
    expect(await repo.getTrackingRun(film.id)).toBeNull();

    const run = await repo.saveTrackingRun(film.id, await prepareRun(source()));
    expect(await repo.getTrackingRun(film.id)).toMatchObject({ id: run.id, trackCount: run.trackCount });
    expect(await repo.setTrackingOffset(film.id, 899)).toMatchObject({ youtubeOffsetSec: 899 });

    const frames = await repo.trackingFrames(run.id, 2, 3);
    expect(frames.length).toBeGreaterThan(10);
    expect(frames.every((f) => f.t >= 2 && f.t <= 3)).toBe(true);
    expect(await repo.trackingFrames(run.id, 20, 30)).toEqual([]);

    const trackId = frames[0]!.dets[0]!.track_id;
    await repo.setTrackLabel(run.id, trackId, { startT: 0, endT: 10 }, josh.id);
    const labels = await repo.setTrackLabel(run.id, trackId, { startT: 6, endT: 10 }, ryan.id);
    expect(labels.map((l) => [l.playerId, l.startT, l.endT])).toEqual([
      [josh.id, 0, 6],
      [ryan.id, 6, 10],
    ]);
    expect(await repo.setTrackLabel(run.id, trackId, { startT: 0, endT: 10 }, null)).toEqual([]);

    // Importing again replaces the run and its labels; deleting the film removes everything.
    await repo.setTrackLabel(run.id, trackId, { startT: 0, endT: 10 }, josh.id);
    const again = await repo.saveTrackingRun(film.id, await prepareRun(source()));
    expect(again.id).not.toBe(run.id);
    expect(await repo.listTrackLabels(again.id)).toEqual([]);
    expect(await repo.listTrackLabels(run.id)).toEqual([]);
    await repo.deleteFilm(film.id);
    expect(await repo.getTrackingRun(film.id)).toBeNull();
  });
});
