import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectPglite, migrateAndSeed, type DbHandle } from "@/db/connect";
import { createRepo, type Repo } from "@/db/repo";
import type { Player } from "@/lib/types";
import type { Stroke } from "@/pen/strokes";
import { resolveAuthConfig } from "./config";
import { clipForPlayer, isTeamEmail, loadClipStrokes, loadPlayerPage, resolveViewer, type Viewer } from "./viewer";

let handle: DbHandle;
let repo: Repo;
let josh: Player;
let ryan: Player;
let swingId: string;
let draftId: string;
let ryanOnlyId: string;

const prodConfig = resolveAuthConfig({
  NODE_ENV: "production",
  SUPABASE_URL: "https://abc.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "k",
  AUTH_SECRET: "s".repeat(40),
  COACH_EMAILS: "coach@example.com",
});
const devConfig = resolveAuthConfig({ NODE_ENV: "development" });

beforeAll(async () => {
  handle = await connectPglite();
  await migrateAndSeed(handle);
  repo = createRepo(handle.db);
  josh = (await repo.getPlayerBySlug("josh"))!;
  ryan = (await repo.getPlayerBySlug("ryan"))!;
  await repo.updatePlayer(josh.id, { email: "josh@example.com" });
  await repo.updatePlayer(ryan.id, { email: "ryan@example.com" });

  const film = await repo.createFilm({ title: "Regionals", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-04" });
  const swing = await repo.createClip(film.id, {
    startSec: 10,
    endSec: 20,
    tag: "negative",
    note: "Late on the swing",
    coachNote: "Talk to him about effort",
    transcript: "josh late on the swing, talk to him about effort",
    playerIds: [josh.id, ryan.id],
  });
  const ryanOnly = await repo.createClip(film.id, { startSec: 30, endSec: 40, tag: "positive", note: "Great D", playerIds: [ryan.id] });
  const draft = await repo.createClip(film.id, { startSec: 50, endSec: 60, tag: "coaching", note: "Pending draft", playerIds: [josh.id], status: "pending" });
  await repo.saveStroke(swing.id, { ...SWING_STROKE });
  await repo.saveStroke(draft.id, { ...SWING_STROKE, id: DRAFT_STROKE_ID });
  [swingId, draftId, ryanOnlyId] = [swing.id, draft.id, ryanOnly.id];
  await repo.saveSummary(josh.id, { strengths: [], recurringIssues: [], coachingPoints: [] }, "test-model", await repo.listPlayerClips(josh.id));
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
  it("makes coach emails coaches and linked emails players, fresh on every request", async () => {
    expect(await resolveViewer({ kind: "email", email: "coach@example.com" }, prodConfig, repo)).toEqual({ role: "coach", email: "coach@example.com" });
    expect(await resolveViewer({ kind: "email", email: "josh@example.com" }, prodConfig, repo)).toMatchObject({ role: "player", player: { id: josh.id } });
    expect(await resolveViewer({ kind: "email", email: "stranger@example.com" }, prodConfig, repo)).toBeNull();
    expect(await isTeamEmail("coach@example.com", prodConfig, repo)).toBe(true);
    expect(await isTeamEmail("josh@example.com", prodConfig, repo)).toBe(true);
    expect(await isTeamEmail("stranger@example.com", prodConfig, repo)).toBe(false);
  });

  it("signs a player out of the team when the coach unlinks their email", async () => {
    const zed = await repo.createPlayer("Zed");
    await repo.updatePlayer(zed.id, { email: "zed@example.com" });
    expect(await resolveViewer({ kind: "email", email: "zed@example.com" }, prodConfig, repo)).not.toBeNull();
    await repo.updatePlayer(zed.id, { email: null });
    expect(await resolveViewer({ kind: "email", email: "zed@example.com" }, prodConfig, repo)).toBeNull();
    await repo.deletePlayer(zed.id);
  });

  it("honours development sessions only with development sign-in on", async () => {
    expect(await resolveViewer({ kind: "dev-coach" }, devConfig, repo)).toEqual({ role: "coach", email: null });
    expect(await resolveViewer({ kind: "dev-player", playerId: josh.id }, devConfig, repo)).toMatchObject({ role: "player", player: { id: josh.id } });
    expect(await resolveViewer({ kind: "dev-coach" }, prodConfig, repo)).toBeNull();
    expect(await resolveViewer({ kind: "dev-player", playerId: josh.id }, prodConfig, repo)).toBeNull();
  });
});

describe("player pages", () => {
  const asJosh = (): Viewer => ({ role: "player", email: "josh@example.com", player: josh });
  const coach: Viewer = { role: "coach", email: "coach@example.com" };

  it("are not found for another player", async () => {
    expect(await loadPlayerPage(asJosh(), "ryan", repo)).toBeNull();
    expect(await loadPlayerPage(asJosh(), "nobody", repo)).toBeNull();
  });

  it("give a player their accepted clips without coach notes, transcripts or teammates", async () => {
    const page = (await loadPlayerPage(asJosh(), "josh", repo))!;
    expect(page.coach).toBe(false);
    expect(page.roster).toEqual([josh]);
    expect(page.summary).not.toBeNull();
    expect(page.clips).toHaveLength(1);
    const sent = JSON.stringify(page);
    expect(sent).toContain("Late on the swing");
    expect(sent).not.toContain("effort");
    expect(sent).not.toContain(ryan.id);
    expect(sent).not.toContain("ryan@example.com");
    expect(sent).not.toContain("Pending draft");
    expect(page.clips[0]).toMatchObject({ coachNote: "", transcript: null, unresolved: [], playerIds: [josh.id] });
  });

  it("load a clip's drawings for a player only on an accepted clip they are in, and leave them off the page", async () => {
    expect(await loadClipStrokes(asJosh(), swingId, repo)).toEqual([SWING_STROKE]);
    expect(await loadClipStrokes(asJosh(), draftId, repo)).toBeNull();
    expect(await loadClipStrokes(asJosh(), ryanOnlyId, repo)).toBeNull();
    expect(await loadClipStrokes(asJosh(), "5a1b0c3e-0000-4000-8000-0000000000ff", repo)).toBeNull();
    expect(await loadClipStrokes(coach, draftId, repo)).toEqual([{ ...SWING_STROKE, id: DRAFT_STROKE_ID }]);
    const page = JSON.stringify(await loadPlayerPage(asJosh(), "josh", repo));
    expect(page).not.toContain(SWING_STROKE.id);
  });

  it("build the player's copy of a stroke field by field", async () => {
    const store = { getClip: (id: string) => repo.getClip(id), listStrokes: async () => [{ ...SWING_STROKE, secret: "x" }] };
    const [sent] = (await loadClipStrokes(asJosh(), swingId, store))!;
    expect(sent).toEqual(SWING_STROKE);
  });

  it("give the coach everything, coach notes included", async () => {
    const page = (await loadPlayerPage(coach, "josh", repo))!;
    expect(page.coach).toBe(true);
    expect(page.clips[0]).toMatchObject({ coachNote: "Talk to him about effort", playerIds: expect.arrayContaining([josh.id, ryan.id]) });
    expect(page.roster.length).toBeGreaterThan(2);
    expect(await loadPlayerPage(coach, "ryan", repo)).not.toBeNull();
  });

  it("keep summary staleness from the real clips", async () => {
    const page = (await loadPlayerPage(asJosh(), "josh", repo))!;
    expect(page.summary!.stale).toBe(false);
  });

  it("build the player's copy of a clip field by field", async () => {
    const [clip] = await repo.listPlayerClips(josh.id);
    const withExtra = { ...clip!, secret: "x" } as typeof clip & { secret: string };
    expect(clipForPlayer(withExtra, josh.id)).not.toHaveProperty("secret");
  });
});
