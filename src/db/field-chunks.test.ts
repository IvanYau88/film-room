import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fieldSignature } from "@/tracking/field-cache";
import { carryFieldWindow, loadFieldWindow, loadInPlay, loadOffField, windowInPlay } from "@/tracking/field-load";
import { prepareRun, type TrackingSource } from "@/tracking/import";
import { offFieldTracks, trackInPlay } from "@/tracking/in-play";
import { connectPglite, migrateAndSeed, type DbHandle } from "./connect";
import { createRepo, type Repo } from "./repo";
import { trackingFieldChunks, trackingFieldRuns } from "./schema";

/** Field chunks in the database: what the loaders store, read back, and drop (`src/tracking/field-cache.ts`). */

const DIR = new URL("../../tracker/tests/fixtures/schema/real-run/", import.meta.url);
const CHUNKS = 12;

/** The real run's first chunk again and again, each 10 s later: two minutes of film from one stored chunk. */
const source: TrackingSource = {
  header: async () => {
    const header = JSON.parse(readFileSync(new URL("header.json", DIR), "utf8"));
    const first = header.chunks.items[0];
    header.chunks.items = Array.from({ length: CHUNKS }, (_, k) => ({ ...first, index: k, start_t: first.start_t + 10 * k, end_t: first.end_t + 10 * k }));
    header.scene_cuts = [61.5];
    return header;
  },
  chunk: async (index) => {
    const chunk = JSON.parse(gunzipSync(readFileSync(new URL("0000.json.gz", DIR))).toString("utf8"));
    const shift = (t: number) => Math.round((t + 10 * index) * 1000) / 1000;
    return gzipSync(JSON.stringify({ ...chunk, index, start_t: shift(chunk.start_t), end_t: shift(chunk.end_t), frames: chunk.frames.map((f: { t: number }) => ({ ...f, t: shift(f.t) })) }));
  },
};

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

const rows = (runId: string) => handle.db.select().from(trackingFieldChunks).where(eq(trackingFieldChunks.runId, runId));

describe("field chunks", () => {
  it("are worked out once, read back the same, made again when an anchor changes and dropped with the film", async () => {
    const film = await repo.createFilm({ title: "Field chunks", youtubeId: "CfXeNYzfYZM", filmedOn: "2026-11-28" });
    const saved = await repo.saveTrackingRun(film.id, await prepareRun(source));
    // The run's timeline is kept at import: a field request never reads the whole film for it.
    expect((await handle.db.select().from(trackingFieldRuns).where(eq(trackingFieldRuns.runId, saved.id)))[0]?.timeline).toEqual({ regular: true, signature: fieldSignature() });
    await repo.addFieldAnchor(saved.id, { t: 5, field: "wfdf", points: [], homography: [100, 0, 0, 0, 37, 0, 0, 0, 1] });
    await repo.addFieldAnchor(saved.id, { t: 90, field: "usau", points: [], homography: [109, 1, 0, 0, 36, 0, 0, 0, 1] });
    const run = (await repo.getTrackingRun(film.id))!;

    const same = async (fromT: number, toT: number) => expect(await loadFieldWindow(repo, run, fromT, toT)).toEqual(await carryFieldWindow(repo, run, fromT, toT));
    await same(30, 45);
    const first = await rows(saved.id);
    expect(first.length).toBe(CHUNKS);
    await same(30, 45);
    await same(85, 100);
    expect(await rows(saved.id)).toEqual(first);

    const named = new Set([1, 2, 3]);
    const fromChunks = await loadInPlay(repo, run, 40, 48, named);
    const wide = await carryFieldWindow(repo, run, 10, 78);
    const judged = windowInPlay(wide, run, { named });
    expect(fromChunks).toEqual(new Map(wide.frames.flatMap((f, k) => (judged[k] && f.t >= 40 && f.t <= 48 ? [[f.t, judged[k]!] as const] : []))));

    const whole = await carryFieldWindow(repo, run, 0, Number.MAX_SAFE_INTEGER);
    const off = offFieldTracks(trackInPlay(whole.frames, windowInPlay(whole, run)));
    expect(await loadOffField(repo, run)).toEqual(off);
    const stored = (await handle.db.select().from(trackingFieldRuns).where(eq(trackingFieldRuns.runId, saved.id)))[0]!;
    expect(new Set(stored.offField)).toEqual(off);
    expect(stored.offFieldKey).not.toBeNull();

    // Editing the first anchor replaces it: the chunks it reaches get another key, the ones past its 90 s keep theirs.
    const [early] = await repo.listFieldAnchors(saved.id);
    await repo.addFieldAnchor(saved.id, { t: 6, field: "wfdf", points: [], homography: [101, 0, 0, 0, 37, 0, 0, 0, 1] }, early!.id);
    await same(30, 45);
    const after = await rows(saved.id);
    const keyOf = (list: typeof first, index: number) => list.find((r) => r.index === index)?.key;
    expect(keyOf(after, 2)).not.toBe(keyOf(first, 2));
    expect(keyOf(after, 10)).toBe(keyOf(first, 10));
    expect(keyOf(after, 11)).toBe(keyOf(first, 11));

    await repo.deleteFilm(film.id);
    expect(await rows(saved.id)).toEqual([]);
    expect(await handle.db.select().from(trackingFieldRuns).where(eq(trackingFieldRuns.runId, saved.id))).toEqual([]);
  });
});
