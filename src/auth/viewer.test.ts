import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import type { Player } from "@/lib/types";
import type { Stroke } from "@/pen/strokes";
import { makeAccount } from "@/test/accounts";
import { resolveAuthConfig } from "./config";
import { accountSession } from "./session";
import { clipForPlayer, loadClipStrokes, loadPlayerPage, resolveSession, type Account, type Viewer } from "./viewer";

let handle: DbHandle;
let repo: Repo;
let joel: Player;
let rory: Player;
let swingId: string;
let draftId: string;
let ryanOnlyId: string;

const prodConfig = resolveAuthConfig({ NODE_ENV: "production", AUTH_SECRET: "s".repeat(40) });
const devConfig = resolveAuthConfig({ NODE_ENV: "development" });

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  joel = (await repo.getPlayerBySlug("joel"))!;
  rory = (await repo.getPlayerBySlug("rory"))!;

  const film = await repo.createFilm({ title: "Regionals", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-04" });
  const swing = await repo.createClip(film.id, {
    startSec: 10,
    endSec: 20,
    tag: "negative",
    note: "Late on the swing",
    coachNote: "Talk to him about effort",
    transcript: "joel late on the swing, talk to him about effort",
    playerIds: [joel.id, rory.id],
  });
  const ryanOnly = await repo.createClip(film.id, { startSec: 30, endSec: 40, tag: "positive", note: "Great D", playerIds: [rory.id] });
  const draft = await repo.createClip(film.id, { startSec: 50, endSec: 60, tag: "coaching", note: "Pending draft", playerIds: [joel.id], status: "pending" });
  await repo.saveStroke(swing.id, { ...SWING_STROKE });
  await repo.saveStroke(draft.id, { ...SWING_STROKE, id: DRAFT_STROKE_ID });
  [swingId, draftId, ryanOnlyId] = [swing.id, draft.id, ryanOnly.id];
  await repo.saveSummary(joel.id, { strengths: [], recurringIssues: [], coachingPoints: [] }, "test-model", await repo.listPlayerClips(joel.id));
}, 60_000);

const SWING_STROKE: Stroke = {
  id: "5a1b0c3e-0000-4000-8000-000000000001",
  tool: "highlighter",
  color: "yellow",
  atSec: 12,
  frozen: true,
  points: [
    [0.2, 0.3, 0],
    [0.4, 0.5, 0],
  ],
};
const DRAFT_STROKE_ID = "5a1b0c3e-0000-4000-8000-000000000002";

afterAll(async () => {
  await handle.close();
});

describe("who is signed in", () => {
  const resolve = async (account: { id: string; sessionVersion: number }) => resolveSession(accountSession(account), prodConfig, repo);

  it("lets admins, coaches and linked players in, fresh on every request", async () => {
    const coach = await makeAccount(repo, "coach-a", "coach");
    expect(await resolve(coach)).toMatchObject({ viewer: { role: "coach", admin: false, accountId: coach.id, username: "coach-a" }, waitingFor: null });
    const admin = await makeAccount(repo, "admin-a", "admin");
    expect(await resolve(admin)).toMatchObject({ viewer: { role: "coach", admin: true, viewingAsCoach: false } });
    // Made a plain coach (another admin keeps the team's), the same session has a coach's rights at its next request.
    await makeAccount(repo, "admin-b", "admin");
    expect(await repo.setAdmin(admin.id, false)).not.toBeNull();
    expect(await resolve(admin)).toMatchObject({ viewer: { role: "coach", admin: false } });
    const player = await makeAccount(repo, "joel-a", "player", joel.id);
    expect(await resolve(player)).toMatchObject({ viewer: { role: "player", player: { id: joel.id } }, waitingFor: null });
  });

  it("keeps an account off the team on the waiting page: before an invite, and before the coach links a name", async () => {
    const stranger = await makeAccount(repo, "stranger-a", null);
    expect(await resolve(stranger)).toMatchObject({ account: { id: stranger.id }, viewer: null, waitingFor: "invite" });
    const joined = await makeAccount(repo, "new-a", "player");
    expect(await resolve(joined)).toMatchObject({ viewer: null, waitingFor: "roster" });
    await repo.linkAccount(joined.id, rory.id);
    expect((await resolve(joined))?.viewer).toMatchObject({ role: "player", player: { id: rory.id } });
    await repo.linkAccount(joined.id, null);
    expect(await resolve(joined)).toMatchObject({ viewer: null, waitingFor: "roster" });
  });

  it("drops sessions from before a password change or removal, and of deleted roster players' links", async () => {
    const zed = await repo.createPlayer("Zed");
    const account = await makeAccount(repo, "zed-a", "player", zed.id);
    expect((await resolve(account))?.viewer).not.toBeNull();
    const changed = (await repo.setPassword(account.id, "new-hash"))!;
    expect(await resolve(account)).toBeNull();
    expect((await resolve(changed))?.viewer).not.toBeNull();
    await repo.deletePlayer(zed.id);
    expect(await resolve(changed)).toMatchObject({ viewer: null, waitingFor: "roster" });
    expect(await repo.removeFromTeam(account.id)).toBe(true);
    expect(await resolve(changed)).toBeNull();
    expect(await resolve((await repo.getAccount(account.id))!)).toMatchObject({ viewer: null, waitingFor: "invite" });
    expect(await resolveSession({ kind: "account", accountId: "0b5a3c1e-8a1b-4c55-9a51-0e5d6f0b1a2c", version: 1 }, prodConfig, repo)).toBeNull();
  });

  it("gives an admin looking at the coach's view exactly a coach's rights, and nobody else anything", async () => {
    const admin = await makeAccount(repo, "admin-view", "admin");
    const coach = await makeAccount(repo, "coach-view", "coach");
    const asCoach = (account: Account) => resolveSession(accountSession(account), prodConfig, repo, { asCoach: true });
    expect((await asCoach(admin))?.viewer).toMatchObject({ role: "coach", admin: false, viewingAsCoach: true });
    expect((await asCoach(coach))?.viewer).toMatchObject({ role: "coach", admin: false, viewingAsCoach: false });
  });

  it("honours development sessions only with development sign-in on", async () => {
    expect(await resolveSession({ kind: "dev-coach" }, devConfig, repo)).toEqual({
      account: null,
      viewer: { role: "coach", admin: false, viewingAsCoach: false, accountId: null, username: null },
      waitingFor: null,
    });
    expect((await resolveSession({ kind: "dev-admin" }, devConfig, repo))?.viewer).toMatchObject({ role: "coach", admin: true });
    expect(await resolveSession({ kind: "dev-admin" }, prodConfig, repo)).toBeNull();
    expect((await resolveSession({ kind: "dev-player", playerId: joel.id }, devConfig, repo))?.viewer).toMatchObject({ role: "player", player: { id: joel.id } });
    expect(await resolveSession({ kind: "dev-coach" }, prodConfig, repo)).toBeNull();
    expect(await resolveSession({ kind: "dev-player", playerId: joel.id }, prodConfig, repo)).toBeNull();
  });
});

describe("player pages", () => {
  const asJosh = (): Viewer => ({ role: "player", accountId: null, username: "joel", player: joel });
  const coach: Viewer = { role: "coach", admin: false, viewingAsCoach: false, accountId: null, username: "coach" };

  it("are not found for another player", async () => {
    expect(await loadPlayerPage(asJosh(), "rory", repo)).toBeNull();
    expect(await loadPlayerPage(asJosh(), "nobody", repo)).toBeNull();
  });

  it("give a player their accepted clips without coach notes, transcripts or teammates", async () => {
    const page = (await loadPlayerPage(asJosh(), "joel", repo))!;
    expect(page.coach).toBe(false);
    expect(page.roster).toEqual([joel]);
    expect(page.summary).not.toBeNull();
    expect(page.clips).toHaveLength(1);
    const sent = JSON.stringify(page);
    expect(sent).toContain("Late on the swing");
    expect(sent).not.toContain("effort");
    expect(sent).not.toContain(rory.id);
    expect(sent).not.toContain("rory@example.com");
    expect(sent).not.toContain("Pending draft");
    expect(page.clips[0]).toMatchObject({ coachNote: "", transcript: null, unresolved: [], playerIds: [joel.id] });
  });

  it("load a clip's drawings for a player only on an accepted clip they are in, and leave them off the page", async () => {
    expect(await loadClipStrokes(asJosh(), swingId, repo)).toEqual([SWING_STROKE]);
    expect(await loadClipStrokes(asJosh(), draftId, repo)).toBeNull();
    expect(await loadClipStrokes(asJosh(), ryanOnlyId, repo)).toBeNull();
    expect(await loadClipStrokes(asJosh(), "5a1b0c3e-0000-4000-8000-0000000000ff", repo)).toBeNull();
    expect(await loadClipStrokes(coach, draftId, repo)).toEqual([{ ...SWING_STROKE, id: DRAFT_STROKE_ID }]);
    const page = JSON.stringify(await loadPlayerPage(asJosh(), "joel", repo));
    expect(page).not.toContain(SWING_STROKE.id);
  });

  it("build the player's copy of a stroke field by field", async () => {
    const store = { getClip: (id: string) => repo.getClip(id), listStrokes: async () => [{ ...SWING_STROKE, secret: "x" }] };
    const [sent] = (await loadClipStrokes(asJosh(), swingId, store))!;
    expect(sent).toEqual(SWING_STROKE);
  });

  it("give the coach everything, coach notes included", async () => {
    const page = (await loadPlayerPage(coach, "joel", repo))!;
    expect(page.coach).toBe(true);
    expect(page.clips[0]).toMatchObject({ coachNote: "Talk to him about effort", playerIds: expect.arrayContaining([joel.id, rory.id]) });
    expect(page.roster.length).toBeGreaterThan(2);
    expect(await loadPlayerPage(coach, "rory", repo)).not.toBeNull();
  });

  it("give the coach the numbers from the names so far, and never a player", async () => {
    // Tracking is on, but no film here has a tracking run yet: the coach gets an empty list.
    expect((await loadPlayerPage(coach, "joel", repo, { tracking: true }))!.soFar).toEqual([]);
    expect((await loadPlayerPage(coach, "joel", repo))!.soFar).toBeUndefined();
    expect(await loadPlayerPage(asJosh(), "joel", repo, { tracking: true })).not.toHaveProperty("soFar");
  });

  it("keep summary staleness from the real clips", async () => {
    const page = (await loadPlayerPage(asJosh(), "joel", repo))!;
    expect(page.summary!.stale).toBe(false);
  });

  it("build the player's copy of a clip field by field", async () => {
    const [clip] = await repo.listPlayerClips(joel.id);
    const withExtra = { ...clip!, secret: "x" } as typeof clip & { secret: string };
    expect(clipForPlayer(withExtra, joel.id)).not.toHaveProperty("secret");
  });
});
