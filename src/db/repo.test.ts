import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_CLIP_STROKES, type Stroke } from "@/pen/strokes";
import { connectPglite, migrateAndSeed, type DbHandle } from "./connect";
import { ROSTER_SEED } from "./roster";
import { createRepo, type Repo } from "./repo";
import { clipStrokes } from "./schema";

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

describe("roster", () => {
  it("is seeded with the 22 team members, once", async () => {
    const list = await repo.listPlayers();
    expect(list.map((p) => p.name).sort()).toEqual([...ROSTER_SEED].sort());
    await migrateAndSeed(handle);
    expect(await repo.listPlayers()).toHaveLength(22);
  });

  it("creates, renames (slug stays stable) and deletes players", async () => {
    const created = await repo.createPlayer("Zed");
    expect(created.slug).toBe("zed");
    expect((await repo.createPlayer("Zed 2")).slug).toBe("zed-2");

    const renamed = await repo.updatePlayer(created.id, { name: "Zedd" });
    expect(renamed).toMatchObject({ name: "Zedd", slug: "zed" });
    expect(await repo.getPlayerBySlug("zed")).toMatchObject({ name: "Zedd" });

    expect(await repo.deletePlayer(created.id)).toBe(true);
    expect(await repo.getPlayerBySlug("zed")).toBeNull();
  });

  it("rejects duplicate names regardless of case", async () => {
    await expect(repo.createPlayer("josh")).rejects.toThrow();
  });

  it("links one sign-in email per player, kept out of the plain roster", async () => {
    const josh = (await repo.getPlayerBySlug("josh"))!;
    const ryan = (await repo.getPlayerBySlug("ryan"))!;
    expect(await repo.updatePlayer(josh.id, { email: "josh@example.com" })).toMatchObject({ id: josh.id, email: "josh@example.com" });
    expect(await repo.getPlayerByEmail("josh@example.com")).toEqual(josh);
    await expect(repo.updatePlayer(ryan.id, { email: "josh@example.com" })).rejects.toThrow();
    expect((await repo.listRoster()).find((p) => p.id === josh.id)?.email).toBe("josh@example.com");
    expect((await repo.listPlayers()).find((p) => p.id === josh.id)).not.toHaveProperty("email");
    await repo.updatePlayer(josh.id, { email: null });
    expect(await repo.getPlayerByEmail("josh@example.com")).toBeNull();
  });
});

describe("clips and per-player pages", () => {
  it("shows a player only their accepted clips, grouped newest film first", async () => {
    const josh = (await repo.getPlayerBySlug("josh"))!;
    const ryan = (await repo.getPlayerBySlug("ryan"))!;
    const older = await repo.createFilm({ title: "Older", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-08-01" });
    const newer = await repo.createFilm({ title: "Newer", youtubeId: "bbbbbbbbbbb", filmedOn: "2026-09-01" });

    await repo.createClip(older.id, { startSec: 50, endSec: 60, tag: "positive", playerIds: [josh.id] });
    await repo.createClip(newer.id, { startSec: 90, endSec: 99, tag: "negative", playerIds: [josh.id, ryan.id] });
    await repo.createClip(newer.id, { startSec: 10, endSec: 20, tag: "coaching", playerIds: [josh.id] });
    await repo.createClip(newer.id, { startSec: 30, endSec: 40, tag: "coaching", playerIds: [josh.id], status: "pending" });

    const joshClips = await repo.listPlayerClips(josh.id);
    expect(joshClips.map((c) => [c.film.title, c.startSec])).toEqual([
      ["Newer", 10],
      ["Newer", 90],
      ["Older", 50],
    ]);
    expect(joshClips[1]!.playerIds.sort()).toEqual([josh.id, ryan.id].sort());
    expect(await repo.listPlayerClips(ryan.id)).toHaveLength(1);

    const counts = await repo.acceptedClipCounts();
    expect(counts[josh.id]).toBe(3);
  });

  it("accepting a pending clip makes it appear; updating players replaces them", async () => {
    const owen = (await repo.getPlayerBySlug("owen"))!;
    const kian = (await repo.getPlayerBySlug("kian"))!;
    const film = await repo.createFilm({ title: "F", youtubeId: "ccccccccccc", filmedOn: "2026-09-02" });
    const clip = await repo.createClip(film.id, {
      startSec: 5, endSec: 12, tag: "positive", status: "pending", source: "voice",
      playerIds: [owen.id], unresolved: [{ mention: "Dave", reason: "unknown", candidateIds: [] }],
    });
    expect(await repo.listPlayerClips(owen.id)).toHaveLength(0);

    const accepted = await repo.updateClip(clip.id, { status: "accepted", playerIds: [kian.id], unresolved: [] });
    expect(accepted).toMatchObject({ status: "accepted", playerIds: [kian.id], unresolved: [] });
    expect(await repo.listPlayerClips(owen.id)).toHaveLength(0);
    expect(await repo.listPlayerClips(kian.id)).toHaveLength(1);
  });

  it("stores a coach note apart from the player-facing note", async () => {
    const film = await repo.createFilm({ title: "N", youtubeId: "eeeeeeeeeee", filmedOn: "2026-09-04" });
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "coaching", note: "Open up the force", coachNote: "Private" });
    expect(clip).toMatchObject({ note: "Open up the force", coachNote: "Private" });
    expect(await repo.updateClip(clip.id, { coachNote: "" })).toMatchObject({ note: "Open up the force", coachNote: "" });
  });

  it("finds the latest clip, optionally only voice clips", async () => {
    const film = await repo.createFilm({ title: "L", youtubeId: "ddddddddddd", filmedOn: "2026-09-03" });
    const voice = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "positive", source: "voice" });
    const manual = await repo.createClip(film.id, { startSec: 8, endSec: 12, tag: "positive" });
    expect((await repo.latestClip(film.id))!.id).toBe(manual.id);
    expect((await repo.latestClip(film.id, { voiceOnly: true }))!.id).toBe(voice.id);
  });

  it("deleting a film removes its clips; deleting a player keeps clips but unlinks them", async () => {
    const temp = await repo.createPlayer("Temp");
    const film = await repo.createFilm({ title: "D", youtubeId: "eeeeeeeeeee", filmedOn: "2026-09-04" });
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "coaching", playerIds: [temp.id] });
    await repo.deletePlayer(temp.id);
    expect((await repo.getClip(clip.id))!.playerIds).toEqual([]);
    await repo.deleteFilm(film.id);
    expect(await repo.getClip(clip.id)).toBeNull();
  });
});

describe("strokes", () => {
  const stroke = (over: Partial<Stroke> = {}): Stroke => ({
    id: randomUUID(),
    tool: "pen",
    color: "red",
    atSec: 3,
    frozen: false,
    points: [
      [0.1, 0.2, 0],
      [0.3, 0.4, 0.25],
    ],
    ...over,
  });

  it("saves strokes with the clip in the order drawn; saving one again is harmless", async () => {
    const film = await repo.createFilm({ title: "P", youtubeId: "ggggggggggg", filmedOn: "2026-09-06" });
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 9, tag: "coaching" });
    const first = stroke({ tool: "highlighter", color: "yellow", frozen: true, points: [[0.5, 0.5, 0]] });
    const second = stroke();
    expect(await repo.saveStroke(clip.id, first)).toBe("saved");
    expect(await repo.saveStroke(clip.id, second)).toBe("saved");
    expect(await repo.saveStroke(clip.id, first)).toBe("saved");
    expect((await repo.getClip(clip.id))!.strokes).toEqual([first, second]);
    expect((await repo.listFilmClips(film.id))[0]!.strokes).toEqual([first, second]);
  });

  it("refuses a stroke for a missing clip, an id used on another clip, or past the limit", async () => {
    const film = await repo.createFilm({ title: "Q", youtubeId: "hhhhhhhhhhh", filmedOn: "2026-09-07" });
    const a = await repo.createClip(film.id, { startSec: 1, endSec: 9, tag: "coaching" });
    const b = await repo.createClip(film.id, { startSec: 10, endSec: 19, tag: "coaching" });
    const s = stroke();
    expect(await repo.saveStroke(randomUUID(), stroke())).toBe("no-clip");
    expect(await repo.saveStroke(a.id, s)).toBe("saved");
    expect(await repo.saveStroke(b.id, s)).toBe("taken");
    for (let i = 0; i < MAX_CLIP_STROKES; i++) await repo.saveStroke(b.id, stroke());
    expect(await repo.saveStroke(b.id, stroke())).toBe("full");
    expect((await repo.getClip(b.id))!.strokes).toHaveLength(MAX_CLIP_STROKES);
  });

  it("undoes one stroke, clears a clip, and goes with the clip", async () => {
    const film = await repo.createFilm({ title: "R", youtubeId: "iiiiiiiiiii", filmedOn: "2026-09-08" });
    const a = await repo.createClip(film.id, { startSec: 1, endSec: 9, tag: "coaching" });
    const b = await repo.createClip(film.id, { startSec: 10, endSec: 19, tag: "coaching" });
    const [s1, s2, s3] = [stroke(), stroke(), stroke()];
    for (const s of [s1!, s2!]) await repo.saveStroke(a.id, s);
    await repo.saveStroke(b.id, s3!);

    expect(await repo.deleteStroke(b.id, s2!.id)).toBe(false);
    expect(await repo.deleteStroke(a.id, s2!.id)).toBe(true);
    expect((await repo.getClip(a.id))!.strokes).toEqual([s1]);

    expect(await repo.clearStrokes(a.id)).toBe(true);
    expect((await repo.getClip(a.id))!.strokes).toEqual([]);
    expect(await repo.clearStrokes(randomUUID())).toBe(false);

    await repo.deleteClip(b.id);
    expect(await handle.db.select().from(clipStrokes).where(eq(clipStrokes.id, s3!.id))).toEqual([]);
  });
});

describe("schema", () => {
  it("keeps row level security on for every table (Supabase exposes public through its Data API)", async () => {
    const res = (await handle.db.execute(
      sql`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`,
    )) as unknown as { rows: Array<{ relname: string }> };
    expect(res.rows.map((r) => r.relname)).toEqual([]);
  });
});

describe("player summaries", () => {
  it("is stale as soon as what it was written from changes, but not for a coach note", async () => {
    const parker = (await repo.getPlayerBySlug("parker"))!;
    const film = await repo.createFilm({ title: "S", youtubeId: "fffffffffff", filmedOn: "2026-09-05" });
    const first = await repo.createClip(film.id, { startSec: 1, endSec: 6, tag: "positive", note: "Nice", playerIds: [parker.id] });

    expect(await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id))).toBeNull();

    const content = { strengths: [{ text: "Nice.", clipIds: [first.id] }], recurringIssues: [], coachingPoints: [] };
    await repo.saveSummary(parker.id, content, "fake", await repo.listPlayerClips(parker.id));
    let summary = await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id));
    expect(summary).toMatchObject({ stale: false, clipCount: 1, model: "fake", content });

    await repo.updateClip(first.id, { coachNote: "Private: ask about the injury" });
    summary = await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id));
    expect(summary!.stale).toBe(false);

    await repo.updateClip(first.id, { note: "Nice cut" });
    summary = await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id));
    expect(summary!.stale).toBe(true);

    await repo.saveSummary(parker.id, content, "fake", await repo.listPlayerClips(parker.id));
    expect((await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id)))!.stale).toBe(false);

    const second = await repo.createClip(film.id, { startSec: 20, endSec: 26, tag: "negative", playerIds: [parker.id] });
    expect((await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id)))!.stale).toBe(true);
    await repo.saveSummary(parker.id, content, "fake", await repo.listPlayerClips(parker.id));
    await repo.deleteClip(second.id);
    expect((await repo.getSummary(parker.id, await repo.listPlayerClips(parker.id)))!.stale).toBe(true);
  });
});
