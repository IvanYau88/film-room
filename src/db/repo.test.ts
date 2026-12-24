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

it("starts analytics at the linked time and rejects updates without a matching run", async () => {
  const film = await repo.createFilm({title:"Timed",youtubeId:"testgame123",filmedOn:"2026-11-09"},465);
  const saved = await repo.getAnalytics(film.id);
  expect(saved?.review).toMatchObject({start:465,season:"2026"});
  expect(await repo.saveAnalytics(film.id, randomUUID(),1,saved!.review)).toBe(false);
  await repo.deleteFilm(film.id);
  expect(await repo.getAnalytics(film.id)).toBeNull();
});

it("keeps a newer load of a run when an older one, already dropped from the cache, fails", async () => {
  const loads: { resolve: (rows: unknown[]) => void; reject: (e: Error) => void }[] = [];
  const db = { select: () => ({ from: () => ({ where: () => new Promise((resolve, reject) => loads.push({ resolve, reject })) }) }) };
  const slow = createRepo(db as unknown as DbHandle["db"]);
  const id = randomUUID();
  const older = slow.getTrackEnds(id);
  // Enough other runs to push the first one out while it is still loading.
  for (let k = 0; k < 20; k++) void slow.getTrackEnds(randomUUID());
  const before = loads.length;
  const newer = slow.getTrackEnds(id);
  expect(loads).toHaveLength(before + 1);
  loads[0]!.reject(new Error("connection lost"));
  await expect(older).rejects.toThrow("connection lost");
  loads.slice(1).forEach((l) => l.resolve([{ tracks: [] }]));
  await newer;
  await slow.getTrackEnds(id);
  expect(loads).toHaveLength(before + 1);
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

    const renamed = await repo.renamePlayer(created.id, "Zedd");
    expect(renamed).toMatchObject({ name: "Zedd", slug: "zed" });
    expect(await repo.getPlayerBySlug("zed")).toMatchObject({ name: "Zedd" });

    expect(await repo.deletePlayer(created.id)).toBe(true);
    expect(await repo.getPlayerBySlug("zed")).toBeNull();
  });

  it("rejects duplicate names regardless of case", async () => {
    await expect(repo.createPlayer("joel")).rejects.toThrow();
  });

  it("keeps other teams' players apart: same names allowed, never linked to an account", async () => {
    const cormac = await repo.createPlayer("Joel", "Colorado");
    expect(cormac).toMatchObject({ name: "Joel", team: "Colorado", slug: "colorado-joel" });
    expect((await repo.getPlayerBySlug("joel"))!.team).toBeUndefined();
    await expect(repo.createPlayer("JOEL", "Colorado")).rejects.toThrow();
    const account = (await repo.createAccount({ username: "teamcheck", passwordHash: "hash", role: "player" }))!;
    expect(await repo.linkAccount(account.id, cormac.id)).toBeNull();
    await repo.removeFromTeam(account.id);
    expect(await repo.deletePlayer(cormac.id)).toBe(true);
  });

  it("stores the teams playing in a film, none meaning our team only", async () => {
    const film = await repo.createFilm({ title: "teams", youtubeId: "abcdefghijk", filmedOn: "2026-03-29" });
    expect(film.teams).toBeUndefined();
    expect((await repo.updateFilm(film.id, { teams: ["Colorado", "Carleton"] }))!.teams).toEqual(["Colorado", "Carleton"]);
    expect((await repo.updateFilm(film.id, { teams: [] }))!.teams).toBeUndefined();
    await repo.deleteFilm(film.id);
  });

  it("renames a player, refusing a name another player has", async () => {
    const rory = (await repo.getPlayerBySlug("rory"))!;
    expect(await repo.renamePlayer(rory.id, " Rory B ")).toEqual({ ...rory, name: "Rory B" });
    await expect(repo.renamePlayer(rory.id, "JOEL")).rejects.toThrow();
    expect(await repo.renamePlayer(rory.id, "Rory")).toEqual(rory);
    expect(await repo.renamePlayer(randomUUID(), "Nobody")).toBeNull();
  });
});

describe("accounts", () => {
  const make = (username: string, role: "coach" | "player" | null = null) => repo.createAccount({ username, passwordHash: "hash", role });

  it("are unique by username and never hand out the hash except for sign-in", async () => {
    const a = (await make("alice"))!;
    expect(a).toEqual({ id: a.id, username: "alice", role: null, playerId: null, admin: false, sessionVersion: 1 });
    expect(await make("alice")).toBeNull();
    expect(await repo.findAccountForSignIn("alice")).toEqual({ account: a, passwordHash: "hash" });
    expect(await repo.findAccountForSignIn("nobody")).toBeNull();
    expect(await repo.getPasswordHash(a.id)).toBe("hash");
  });

  it("join the team: an invite never demotes a coach, the coach code promotes anyone", async () => {
    const b = (await make("bob"))!;
    expect((await repo.joinTeam(b.id, "player"))?.role).toBe("player");
    const joel = (await repo.getPlayerBySlug("joel"))!;
    await repo.linkAccount(b.id, joel.id);
    // The team's first coach is its admin, so a new team always has one.
    expect(await repo.joinTeam(b.id, "coach")).toMatchObject({ role: "coach", playerId: null, admin: true });
    expect((await repo.joinTeam(b.id, "player"))?.role).toBe("coach");
  });

  it("admins: later coaches join as plain coaches, an admin makes them admins, and the last admin stays one", async () => {
    const g = (await make("gina"))!;
    expect(await repo.joinTeam(g.id, "coach")).toMatchObject({ role: "coach", admin: false });
    const bob = (await repo.findAccountForSignIn("bob"))!.account;
    expect(await repo.setAdmin(bob.id, false)).toBeNull();
    expect(await repo.setAdmin(g.id, true)).toMatchObject({ admin: true, sessionVersion: g.sessionVersion });
    expect(await repo.setAdmin(bob.id, false)).toMatchObject({ admin: false });
    expect(await repo.setAdmin(g.id, false)).toBeNull();
    // Only a coach can be an admin, and taking an admin off the team ends it.
    const h = (await make("hank", "player"))!;
    expect(await repo.setAdmin(h.id, true)).toBeNull();
    expect(await repo.setAdmin(bob.id, true)).toMatchObject({ admin: true });
    expect(await repo.removeFromTeam(g.id)).toBe(true);
    expect(await repo.getAccount(g.id)).toMatchObject({ role: null, admin: false });
    expect((await repo.joinTeam(g.id, "coach"))?.admin).toBe(false);
    await repo.removeFromTeam(g.id);
    await repo.removeFromTeam(h.id);
  });

  it("link one account per roster player, only for player accounts, and unlink when the player is deleted", async () => {
    const zed = await repo.createPlayer("Zed2");
    const c = (await make("carol", "player"))!;
    const d = (await make("dave", "player"))!;
    const coach = (await make("erin", "coach"))!;
    expect((await repo.linkAccount(c.id, zed.id))?.playerId).toBe(zed.id);
    await expect(repo.linkAccount(d.id, zed.id)).rejects.toThrow();
    expect(await repo.linkAccount(coach.id, zed.id)).toBeNull();
    expect(await repo.linkAccount(randomUUID(), zed.id)).toBeNull();
    await repo.deletePlayer(zed.id);
    expect((await repo.getAccount(c.id))?.playerId).toBeNull();
  });

  it("list the team for the coach, coaches first, without waiting accounts", async () => {
    const team = await repo.listTeamAccounts();
    expect(team.map((a) => [a.username, a.role])).toEqual([
      ["bob", "coach"],
      ["erin", "coach"],
      ["carol", "player"],
      ["dave", "player"],
    ]);
    expect(team.every((a) => a.player === null)).toBe(true);
    const rory = (await repo.getPlayerBySlug("rory"))!;
    const dave = team.find((a) => a.username === "dave")!;
    await repo.linkAccount(dave.id, rory.id);
    expect((await repo.listTeamAccounts()).find((a) => a.id === dave.id)?.player).toEqual({ id: rory.id, name: "Rory" });
  });

  it("end every session on a password change or removal from the team", async () => {
    const f = (await make("frank", "player"))!;
    expect(await repo.setPassword(f.id, "reset-hash")).toMatchObject({ sessionVersion: 2 });
    expect(await repo.getPasswordHash(f.id)).toBe("reset-hash");
    expect(await repo.setPassword(f.id, "own-hash")).toMatchObject({ sessionVersion: 3 });
    expect(await repo.removeFromTeam(f.id)).toBe(true);
    expect(await repo.getAccount(f.id)).toMatchObject({ role: null, playerId: null, sessionVersion: 4 });
    expect(await repo.removeFromTeam(f.id)).toBe(false);
    expect(await repo.setPassword(randomUUID(), "x")).toBeNull();
  });
});

describe("team invite", () => {
  it("holds one code at a time", async () => {
    expect(await repo.getInviteCode()).toBeNull();
    await repo.setInviteCode("AAAABBBBCCCC");
    await repo.setInviteCode("DDDDEEEEFFFF");
    expect(await repo.getInviteCode()).toBe("DDDDEEEEFFFF");
    await repo.deleteInviteCode();
    expect(await repo.getInviteCode()).toBeNull();
  });
});

describe("clips and per-player pages", () => {
  it("shows a player only their accepted clips, grouped newest film first", async () => {
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const rory = (await repo.getPlayerBySlug("rory"))!;
    const older = await repo.createFilm({ title: "Older", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-08-01" });
    const newer = await repo.createFilm({ title: "Newer", youtubeId: "bbbbbbbbbbb", filmedOn: "2026-09-01" });

    await repo.createClip(older.id, { startSec: 50, endSec: 60, tag: "positive", playerIds: [joel.id] });
    await repo.createClip(newer.id, { startSec: 90, endSec: 99, tag: "negative", playerIds: [joel.id, rory.id] });
    await repo.createClip(newer.id, { startSec: 10, endSec: 20, tag: "coaching", playerIds: [joel.id] });
    await repo.createClip(newer.id, { startSec: 30, endSec: 40, tag: "coaching", playerIds: [joel.id], status: "pending" });

    const joshClips = await repo.listPlayerClips(joel.id);
    expect(joshClips.map((c) => [c.film.title, c.startSec])).toEqual([
      ["Newer", 10],
      ["Newer", 90],
      ["Older", 50],
    ]);
    expect(joshClips[1]!.playerIds.sort()).toEqual([joel.id, rory.id].sort());
    expect(await repo.listPlayerClips(rory.id)).toHaveLength(1);

    const counts = await repo.acceptedClipCounts();
    expect(counts[joel.id]).toBe(3);
    // Pending clips do not count; the latest film is the newer one.
    expect((await repo.acceptedClipMix())[joel.id]).toEqual({ total: 3, positive: 1, negative: 1, coaching: 1, lastFilmedOn: "2026-09-01" });
    // The films list counts accepted clips and the drafts still to review.
    const listed = await repo.listFilms();
    expect(listed.find((f) => f.id === newer.id)).toMatchObject({ clipCount: 2, pendingCount: 1 });
    expect(listed.find((f) => f.id === older.id)).toMatchObject({ clipCount: 1, pendingCount: 0 });
  });

  it("accepting a pending clip makes it appear; updating players replaces them", async () => {
    const otis = (await repo.getPlayerBySlug("otis"))!;
    const kofi = (await repo.getPlayerBySlug("kofi"))!;
    const film = await repo.createFilm({ title: "F", youtubeId: "ccccccccccc", filmedOn: "2026-09-02" });
    const clip = await repo.createClip(film.id, {
      startSec: 5, endSec: 12, tag: "positive", status: "pending", source: "voice",
      playerIds: [otis.id], unresolved: [{ mention: "Dave", reason: "unknown", candidateIds: [] }],
    });
    expect(await repo.listPlayerClips(otis.id)).toHaveLength(0);

    const accepted = await repo.updateClip(clip.id, { status: "accepted", playerIds: [kofi.id], unresolved: [] });
    expect(accepted).toMatchObject({ status: "accepted", playerIds: [kofi.id], unresolved: [] });
    expect(await repo.listPlayerClips(otis.id)).toHaveLength(0);
    expect(await repo.listPlayerClips(kofi.id)).toHaveLength(1);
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

  it("keeps a clip's players when a stale screen also sends one taken off the roster", async () => {
    const film = await repo.createFilm({ title: "stale", youtubeId: "stalescreen", filmedOn: "2026-03-29" });
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const gone = await repo.createPlayer("Gone Soon");
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "coaching", playerIds: [joel.id, gone.id] });
    await repo.deletePlayer(gone.id);

    const saved = await repo.updateClip(clip.id, { note: "new", playerIds: [joel.id, gone.id] });
    expect(saved).toMatchObject({ note: "new", playerIds: [joel.id] });
    const made = await repo.createClip(film.id, { startSec: 6, endSec: 9, tag: "coaching", playerIds: [joel.id, gone.id] });
    expect(made.playerIds).toEqual([joel.id]);
  });

  it("changes nothing on a clip when saving its players fails", async () => {
    const film = await repo.createFilm({ title: "failed save", youtubeId: "failed_save", filmedOn: "2026-03-29" });
    const joel = (await repo.getPlayerBySlug("joel"))!;
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 5, tag: "coaching", note: "old", playerIds: [joel.id] });

    await expect(repo.updateClip(clip.id, { note: "new", playerIds: ["not-a-player-id"] })).rejects.toThrow();
    expect(await repo.getClip(clip.id)).toMatchObject({ note: "old", playerIds: [joel.id] });
    await expect(repo.createClip(film.id, { startSec: 6, endSec: 9, tag: "coaching", playerIds: ["not-a-player-id"] })).rejects.toThrow();
    expect(await repo.listFilmClips(film.id)).toHaveLength(1);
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

  it("saves strokes on the clip in the order drawn, outside clip lists; saving one again is harmless", async () => {
    const film = await repo.createFilm({ title: "P", youtubeId: "ggggggggggg", filmedOn: "2026-09-06" });
    const clip = await repo.createClip(film.id, { startSec: 1, endSec: 9, tag: "coaching" });
    const first = stroke({ tool: "highlighter", color: "yellow", frozen: true, points: [[0.5, 0.5, 0]] });
    const second = stroke();
    expect(await repo.saveStroke(clip.id, first)).toBe("saved");
    expect(await repo.saveStroke(clip.id, second)).toBe("saved");
    expect(await repo.saveStroke(clip.id, first)).toBe("saved");
    expect((await repo.listStrokes(clip.id))).toEqual([first, second]);
    expect((await repo.listFilmClips(film.id))[0]).not.toHaveProperty("strokes");
  });

  it("refuses a stroke for a missing clip, an id used on another clip, or past the limit", async () => {
    const film = await repo.createFilm({ title: "Q", youtubeId: "hhhhhhhhhhh", filmedOn: "2026-09-07" });
    const a = await repo.createClip(film.id, { startSec: 1, endSec: 9, tag: "coaching" });
    const b = await repo.createClip(film.id, { startSec: 10, endSec: 19, tag: "coaching" });
    const s = stroke();
    expect(await repo.saveStroke(randomUUID(), stroke())).toBe("no-clip");
    expect(await repo.saveStroke(a.id, s)).toBe("saved");
    expect(await repo.saveStroke(b.id, s)).toBe("taken");
    // Filled to the limit in one insert: a save per stroke is 300 transactions, past the time limit on a busy machine.
    await handle.db.insert(clipStrokes).values(Array.from({ length: MAX_CLIP_STROKES - 1 }, () => ({ ...stroke(), clipId: b.id })));
    expect(await repo.saveStroke(b.id, stroke())).toBe("saved");
    expect(await repo.saveStroke(b.id, stroke())).toBe("full");
    expect((await repo.listStrokes(b.id))).toHaveLength(MAX_CLIP_STROKES);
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
    expect((await repo.listStrokes(a.id))).toEqual([s1]);

    expect(await repo.clearStrokes(a.id)).toBe(true);
    expect((await repo.listStrokes(a.id))).toEqual([]);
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
    const paxton = (await repo.getPlayerBySlug("paxton"))!;
    const film = await repo.createFilm({ title: "S", youtubeId: "fffffffffff", filmedOn: "2026-09-05" });
    const first = await repo.createClip(film.id, { startSec: 1, endSec: 6, tag: "positive", note: "Nice", playerIds: [paxton.id] });

    expect(await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id))).toBeNull();

    const content = { strengths: [{ text: "Nice.", clipIds: [first.id] }], recurringIssues: [], coachingPoints: [] };
    await repo.saveSummary(paxton.id, content, "fake", await repo.listPlayerClips(paxton.id));
    let summary = await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id));
    expect(summary).toMatchObject({ stale: false, clipCount: 1, model: "fake", content });

    await repo.updateClip(first.id, { coachNote: "Private: ask about the injury" });
    summary = await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id));
    expect(summary!.stale).toBe(false);

    await repo.updateClip(first.id, { note: "Nice cut" });
    summary = await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id));
    expect(summary!.stale).toBe(true);

    await repo.saveSummary(paxton.id, content, "fake", await repo.listPlayerClips(paxton.id));
    expect((await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id)))!.stale).toBe(false);

    const second = await repo.createClip(film.id, { startSec: 20, endSec: 26, tag: "negative", playerIds: [paxton.id] });
    expect((await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id)))!.stale).toBe(true);
    await repo.saveSummary(paxton.id, content, "fake", await repo.listPlayerClips(paxton.id));
    await repo.deleteClip(second.id);
    expect((await repo.getSummary(paxton.id, await repo.listPlayerClips(paxton.id)))!.stale).toBe(true);
  });
});

describe("practice sections", () => {
  it("replaces a film's sections, keeps them in order, and drops them with the film", async () => {
    const film = await repo.createFilm({ title: "Sections", youtubeId: "dQw4w9WgXcQ", filmedOn: "2026-11-11" });
    expect(await repo.listSections(film.id)).toEqual([]);
    const saved = await repo.setSections(film.id, [
      { startSec: 690, endSec: 1030, kind: "endzone" },
      { startSec: 0, endSec: 690, kind: "zone" },
    ]);
    expect(saved.map((s) => s.kind)).toEqual(["zone", "endzone"]);
    expect(await repo.setSections(film.id, [{ startSec: 1030, endSec: 1708, kind: "scrim" }])).toEqual([
      { startSec: 1030, endSec: 1708, kind: "scrim" },
    ]);
    await repo.deleteFilm(film.id);
    expect(await repo.listSections(film.id)).toEqual([]);
  });

  it("keeps one check per frame, replacing it when checked again, and drops checks with the film", async () => {
    const film = await repo.createFilm({ title: "Checks", youtubeId: "dQw4w9WgXcQ", filmedOn: "2026-11-11" });
    const box: [number, number, number, number] = [0.1, 0.2, 0.02, 0.05];
    await repo.saveDetectorCheck(film.id, { t: 30.5, boxes: [box], unsure: [], added: 1, removed: 0 });
    await repo.saveDetectorCheck(film.id, { t: 12, boxes: [], unsure: [box], added: 0, removed: 2 });
    const again = await repo.saveDetectorCheck(film.id, { t: 30.5, boxes: [box, box], unsure: [], added: 2, removed: 1 });
    expect(again.map((c) => [c.t, c.boxes.length, c.unsure.length, c.added, c.removed])).toEqual([
      [12, 0, 1, 0, 2],
      [30.5, 2, 0, 2, 1],
    ]);
    expect(await repo.deleteDetectorCheck(film.id, again[0]!.id)).toBe(true);
    expect(await repo.deleteDetectorCheck(film.id, again[0]!.id)).toBe(false);
    await repo.deleteFilm(film.id);
    expect(await repo.listDetectorChecks(film.id)).toEqual([]);
  });
});

describe("stat log", () => {
  it("keeps one log per film, replaces it on save, and drops it with the film", async () => {
    const film = await repo.createFilm({ title: "Logged game", youtubeId: "dQw4w9WgXcQ", filmedOn: "2026-10-10" });
    const player = await repo.createPlayer("Log Player");
    const game = { key: "k", date: "2026-10-10 10:59", tournament: "", opponent: "Rivals", points: [{ ours: 1, theirs: 0, start: "O" as const, line: ["Log"], seconds: 60, events: [] }] };
    expect(await repo.getStatLog(film.id)).toBeNull();
    await repo.saveStatLog(film.id, { game, team: "", names: { Log: player.id }, spans: [null] });
    await repo.saveStatLog(film.id, { game, team: "", names: { Log: player.id }, spans: [{ startSec: 10, endSec: 80 }] });
    expect(await repo.getStatLog(film.id)).toEqual({ game, team: "", names: { Log: player.id }, spans: [{ startSec: 10, endSec: 80 }] });
    await repo.deleteStatLog(film.id);
    expect(await repo.getStatLog(film.id)).toBeNull();
    await repo.saveStatLog(film.id, { game, team: "Others", names: {}, spans: [null] });
    await repo.deleteFilm(film.id);
    expect(await repo.getStatLog(film.id)).toBeNull();
  });
});

describe("goals", () => {
  it("keeps the coach's goals in film order, changes and removes them, and drops them with the film", async () => {
    const film = await repo.createFilm({ title: "Goals", youtubeId: "dQw4w9WgXcQ", filmedOn: "2026-11-11" });
    const scorer = await repo.createPlayer("Goal Scorer");
    const thrower = await repo.createPlayer("Goal Thrower");
    expect(await repo.listGoals(film.id)).toEqual([]);
    await repo.saveGoal(film.id, { atSec: 501.8, verdict: "goal", source: "pull", scorerId: scorer.id, assistId: thrower.id, team: "us" });
    const saved = await repo.saveGoal(film.id, { atSec: 240, verdict: "not_goal", source: "cut", scorerId: null, assistId: null, team: null });
    expect(saved).not.toBe(false);
    const [notGoal, goal] = saved as Exclude<typeof saved, false>;
    expect([notGoal!.atSec, notGoal!.verdict, goal!.atSec, goal!.scorerId, goal!.team]).toEqual([240, "not_goal", 501.8, scorer.id, "us"]);
    const changed = await repo.saveGoal(film.id, { ...goal!, atSec: 499.5, assistId: null });
    expect((changed as Exclude<typeof changed, false>).map((g) => [g.atSec, g.assistId])).toEqual([[240, null], [499.5, null]]);
    expect(await repo.saveGoal(film.id, { ...goal!, id: randomUUID() })).toBe(false);
    expect(await repo.deleteGoal(film.id, notGoal!.id)).toBe(true);
    expect(await repo.deleteGoal(film.id, notGoal!.id)).toBe(false);
    await repo.deleteFilm(film.id);
    expect(await repo.listGoals(film.id)).toEqual([]);
  });

  it("keeps a goal in the score when its scorer leaves the roster", async () => {
    const film = await repo.createFilm({ title: "Goals roster", youtubeId: "dQw4w9WgXcQ", filmedOn: "2026-11-11" });
    const scorer = await repo.createPlayer("Leaving Scorer");
    await repo.saveGoal(film.id, { atSec: 10, verdict: "goal", source: "added", scorerId: scorer.id, assistId: null, team: "us" });
    await repo.deletePlayer(scorer.id);
    expect((await repo.listGoals(film.id)).map((g) => [g.verdict, g.scorerId])).toEqual([["goal", null]]);
    await repo.deleteFilm(film.id);
  });
});
