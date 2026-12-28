import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakePlayers, fakeYouTube } from "./fake-youtube";

// The pages a coach uses, signed in as the development coach on the seeded film (e2e/seed.ts). Each page must
// render with no console error (a hydration mismatch is one: it re-renders the page and drops the theme), keep
// the theme, and fit the window. Screenshots land in test-results/e2e/ for a look by eye.

const seed = JSON.parse(readFileSync(new URL(".seed.json", import.meta.url), "utf8")) as {
  filmId: string;
  playerId: string;
  playerSlug: string;
  twiceName: string;
  numberedName: string;
  numberedId: string;
};

// YouTube is not part of the app: the embed is blocked, so the run needs no network and never flakes on it.
const OFFSITE = /youtube\.com|ytimg\.com|googlevideo\.com|doubleclick\.net|google\.com/;

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    // Blocked offsite requests are reported as failed loads; nothing of ours.
    if (/Failed to load resource|net::ERR_FAILED|ERR_BLOCKED/.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}

/** Every page's requests still waiting for an answer, counted from the test's start (`beforeEach`). */
const inFlight = new WeakMap<Page, Set<unknown>>();

function countRequests(page: Page) {
  const pending = new Set<unknown>();
  inFlight.set(page, pending);
  page.on("request", (r) => pending.add(r));
  page.on("requestfinished", (r) => pending.delete(r));
  page.on("requestfailed", (r) => pending.delete(r));
}

/**
 * The page is loaded and no request has been open for half a second: Playwright's "networkidle", counted from
 * the requests themselves. Its own also waits for every frame to report idle, and an empty frame added late
 * (the magnifier's second player) sometimes never does on CI, so that wait never ended.
 */
async function networkQuiet(page: Page, quietMs = 500) {
  await page.waitForLoadState("load");
  const pending = inFlight.get(page)!;
  await new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (pending.size > 0) return;
      timer = setTimeout(() => {
        page.off("request", check);
        page.off("requestfinished", check);
        page.off("requestfailed", check);
        resolve();
      }, quietMs);
    };
    page.on("request", check);
    page.on("requestfinished", check);
    page.on("requestfailed", check);
    check();
  });
}

async function settle(page: Page) {
  await networkQuiet(page);
  await page.waitForTimeout(500);
}

async function checkPage(page: Page, name: string) {
  await settle(page);
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(theme, "the theme set before paint is still on <html> after hydration").toMatch(/^(light|dark)$/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "nothing wider than the window").toBeLessThanOrEqual(1);
  // On a wide screen a `data-bay` page fits the window: its columns scroll, not the page.
  const below = await page.evaluate(() =>
    innerWidth >= 1024 && document.querySelector("[data-bay]") ? document.documentElement.scrollHeight - innerHeight : 0,
  );
  expect(below, "the page itself does not scroll").toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/e2e/shots/${name}.png`, fullPage: true });
}

/** Opens one of the page's menus and picks from it. */
async function pick(page: Page, menu: Locator, item: string) {
  await menu.click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

const accountMenu = (page: Page) => page.getByRole("banner").getByRole("button", { name: /^Account menu/ });

test.beforeEach(async ({ page, context }) => {
  countRequests(page);
  await context.route(OFFSITE, (route) => route.abort());
  const res = await page.request.post("/api/auth/dev", { data: { as: "admin" } });
  expect(res.ok()).toBe(true);
});

test("film list", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Films" })).toBeVisible();
  // The title "11 9 practice" reads as a practice on Nov 9, not the day it was added.
  await expect(page.getByRole("link", { name: /Practice/ })).toContainText("9");
  // The voice draft is still waiting: the card and the line above the list say so.
  await expect(page.locator("[data-pending]")).toHaveText("1 draft to review");
  await expect(page.locator("[data-to-review]")).toHaveText("1 film has drafts to review");
  await checkPage(page, "films");
  expect(errors).toEqual([]);
});

test("review screen and every tab", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await expect(page.getByRole("heading", { name: "Practice" })).toBeVisible();
  await expect(page.getByText("November 9, 2026")).toBeVisible();
  await checkPage(page, "review");
  for (const tab of await page.getByRole("tab").all()) {
    // The tab's word only: a count like "0/20" must not end up in the file name.
    const label = ((await tab.textContent()) ?? "").trim().match(/^[A-Za-z]+/)?.[0] ?? "tab";
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await checkPage(page, `review-${label.toLowerCase()}`);
  }
  expect(errors).toEqual([]);
});

test("game stats keep a cutoff and a manual play across reloads, and a goal there is a goal mark", async ({page}) => {
  const errors=watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab",{name:"Stats"}).click();
  const panel=page.locator("[data-analytics]");
  await expect(panel.getByRole("heading",{name:"Game analytics"})).toBeVisible();
  await panel.getByRole("button",{name:/Add at/}).click();
  await panel.getByLabel("Throwing team").selectOption("A");
  await panel.getByRole("combobox",{name:"Outcome",exact:true}).selectOption("goal");
  await panel.getByRole("button",{name:"Save play"}).click();
  await expect(panel.getByText("1 – 0",{exact:true})).toBeVisible();
  const marks=await (await page.request.get(`/api/films/${seed.filmId}/goals`)).json();
  expect(marks.goals.filter((g:{source:string})=>g.source==="added")).toHaveLength(1);
  await panel.getByText("Game start, direction and season").click();
  await panel.getByRole("textbox",{name:"Game start",exact:true}).fill("0:05");
  await panel.getByRole("button",{name:"Save settings"}).click();
  await expect(panel.getByText(/Provisional from 0:05/)).toBeVisible();
  await page.reload();
  await settle(page);
  await page.getByRole("tab",{name:"Stats"}).click();
  await expect(panel.getByText(/Provisional from 0:05/)).toBeVisible();
  await expect(panel.getByText("0 – 0",{exact:true})).toBeVisible();
  await checkPage(page,"analytics-cutoff");
  // Leave the goals as the later tests expect them.
  for (const g of marks.goals.filter((g:{source:string})=>g.source==="added")) await page.request.delete(`/api/films/${seed.filmId}/goals?id=${g.id}`);
  expect(errors).toEqual([]);
});

test("matching a shirt number in game stats names the track, as the Name tab does", async ({ page }) => {
  const errors = watchErrors(page);
  const kits = async () => (await (await page.request.get(`/api/films/${seed.filmId}/tracking/analytics`)).json()).kits as Record<string, { code: string; named: string | null; jersey: string | null }>;
  // A track nobody named and with no number read, and a player named nowhere, so no other test's names move.
  const [trackId, kit] = Object.entries(await kits()).find(([, k]) => !k.named && !k.jersey)!;
  const roster = (await (await page.request.get("/api/players")).json()).players as { id: string; name: string }[];
  const named = new Set(Object.values(await kits()).map((k) => k.named));
  const player = roster.filter((p) => !named.has(p.id) && p.id !== seed.numberedId).at(-1)!;
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: "Stats" }).click();
  const panel = page.locator("[data-analytics]");
  await panel.getByText("Match a number to the roster").click();
  await panel.getByLabel("Temporary number").selectOption(kit.code);
  await panel.getByLabel("Roster name").selectOption({ label: player.name });
  await panel.getByRole("button", { name: "Save name" }).click();
  await expect(panel.getByLabel("Temporary number")).toContainText(`${kit.code} · ${player.name}`);
  expect((await kits())[trackId]!.named).not.toBeNull();
  // Take the name back off, as the later naming tests expect the seeded names only.
  await panel.getByLabel("Roster name").selectOption("");
  await panel.getByRole("button", { name: "Save name" }).click();
  await expect(panel.getByLabel("Temporary number")).not.toContainText(`${kit.code} · ${player.name}`);
  expect(errors).toEqual([]);
});

test("an admin finds the goals, marks one, and it counts in Stats", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Throws/ }).click();
  const goals = page.locator('[data-fold="goals"]');
  await goals.getByRole("button", { name: "Find goals" }).click();
  await expect(goals.getByRole("button", { name: "Find goals again" })).toBeVisible();
  await expect(goals.getByRole("alert")).toHaveCount(0);
  await goals.getByRole("button", { name: /^Add a goal at / }).click();
  await goals.getByLabel("Scored by").selectOption({ label: "Adeola" });
  await goals.getByRole("button", { name: "Mark goal" }).click();
  await expect(goals.getByRole("listitem").filter({ hasText: "Adeola" })).toHaveCount(1);
  await checkPage(page, "admin-goals");
  await page.getByRole("tab", { name: /^Stats/ }).click();
  await expect(page.locator('[data-fold="scoring"]').getByRole("row", { name: /Adeola\s*1\s*0/ })).toBeVisible();
  await checkPage(page, "admin-scoring");
  await page.getByRole("tab", { name: /^Throws/ }).click();
  await goals.getByRole("listitem").filter({ hasText: "Adeola" }).getByRole("button", { name: "Remove" }).click();
  await expect(goals.getByText("Adeola")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("review layout: clips and panels beside the video, theater puts them below, the divider resizes", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const video = page.locator("[data-youtube-player]").first();
  const panels = page.getByRole("complementary", { name: "Review panels" });
  const tabs = page.getByRole("tablist", { name: "Review panels" });
  const clips = page.getByRole("region", { name: "Saved clips" });

  // Default: the clips and the other tabs are in a column to the right of the video, the timeline under both.
  await expect(panels).toBeVisible();
  await expect(panels.getByRole("tablist")).toBeVisible();
  const videoBox = (await video.boundingBox())!;
  expect((await panels.boundingBox())!.x, "panels start right of the video").toBeGreaterThan(videoBox.x + videoBox.width);
  await expect(page.getByRole("tab", { name: /^Clips/ })).toHaveAttribute("aria-selected", "true");
  expect((await clips.boundingBox())!.x, "clips sit beside the video").toBeGreaterThan(videoBox.x + videoBox.width);

  // The divider widens the column by dragging, and the width survives a reload.
  const divider = page.getByRole("separator", { name: "Resize the panels beside the video" });
  const before = (await panels.boundingBox())!.width;
  const grip = (await divider.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 120, grip.y + 200, { steps: 6 });
  await page.mouse.up();
  const wider = (await panels.boundingBox())!.width;
  expect(wider, "dragging left widens the column").toBeGreaterThan(before + 100);
  // Arrow keys move it too.
  await divider.focus();
  await page.keyboard.press("ArrowRight");
  expect((await panels.boundingBox())!.width).toBeLessThan(wider);
  await page.reload();
  await settle(page);
  expect(Math.abs((await panels.boundingBox())!.width - (wider - 24)), "the width is remembered").toBeLessThanOrEqual(2);
  await checkPage(page, "review-sidebar");

  // The open tab is remembered across a reload.
  const last = page.getByRole("tab").last();
  const lastLabel = ((await last.textContent()) ?? "").trim();
  await last.click();
  await page.reload();
  await settle(page);
  await expect(page.getByRole("tab", { name: lastLabel })).toHaveAttribute("aria-selected", "true");

  // Theater: everything moves under the video; T or the button switches back.
  await page.getByRole("button", { name: /^Theater/ }).click();
  await expect(panels).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^Clips/ })).toBeVisible();
  const theaterVideo = (await video.boundingBox())!;
  expect((await tabs.boundingBox())!.y, "tabs sit below the video").toBeGreaterThan(theaterVideo.y + theaterVideo.height);
  await checkPage(page, "review-theater");
  await page.keyboard.press("t");
  await expect(panels).toBeVisible();

  // On a phone everything stacks: video, clips, then the tabs, nothing wider than the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  const phoneVideo = (await video.boundingBox())!;
  expect((await tabs.boundingBox())!.y, "tabs below the video on a phone").toBeGreaterThan(phoneVideo.y + phoneVideo.height);
  await expect(divider).toBeHidden();
  // The video stays in view while the clips scroll under it.
  await page.getByRole("tab", { name: /^Clips/ }).click();
  await clips.getByRole("listitem").last().scrollIntoViewIfNeeded();
  expect((await video.boundingBox())!.y, "the video sticks to the top").toBeGreaterThanOrEqual(0);
  await checkPage(page, "review-phone");
  expect(errors).toEqual([]);
});

test("the timeline shows the points, clips and throws, seeks where it is clicked and plays a clip", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page, 45);
  const goal = await page.request.put(`/api/films/${seed.filmId}/goals`, { data: { atSec: 15, verdict: "goal", source: "added", scorerId: null, assistId: null, team: null } });
  expect(goal.ok()).toBe(true);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline.getByText("Point 2")).toBeVisible();
  await expect(timeline.getByText("Throws")).toBeVisible();
  const track = timeline.getByRole("slider", { name: "Film timeline" });
  const box = (await track.boundingBox())!;
  // On the ruler, clear of the clips.
  await track.click({ position: { x: box.width / 2, y: 8 } });
  await expect.poll(async () => (await fakePlayers(page)).find((p) => !p.muted)!.time).toBeGreaterThanOrEqual(22);
  await timeline.getByRole("button", { name: "Clip 0:30 to 0:34" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Face the thrower" })).toHaveAttribute("aria-current", "true");
  await expect.poll(async () => (await fakePlayers(page)).find((p) => !p.muted)!.time).toBeGreaterThanOrEqual(30);
  await checkPage(page, "review-timeline");
  const { goals } = (await (await page.request.get(`/api/films/${seed.filmId}/goals`)).json()) as { goals: { id: string }[] };
  expect((await page.request.delete(`/api/films/${seed.filmId}/goals?id=${goals[0]!.id}`)).ok()).toBe(true);
  expect(errors).toEqual([]);
});

test("panels fold and stay folded; the throws list resizes and stays that size", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Throws/ }).click();
  const throws = page.locator('details[data-fold="throws"]');
  await expect(throws).toHaveAttribute("open", "");

  // Drag the handle under the list down: the list may show more, and keeps that after a reload.
  const list = throws.locator(".overflow-y-auto").first();
  const maxHeight = () => list.evaluate((el) => parseFloat((el as HTMLElement).style.maxHeight));
  const before = await maxHeight();
  const grip = (await page.getByRole("separator", { name: "Resize the throws list" }).boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 200, { steps: 6 });
  await page.mouse.up();
  const taller = await maxHeight();
  expect(taller, "dragging down lets the list grow").toBeGreaterThan(before + 150);

  // Folding the panel by its title is remembered too.
  await throws.locator("summary h2").click();
  await expect(throws).not.toHaveAttribute("open", "");
  await page.reload();
  await settle(page);
  await expect(page.getByRole("tab", { name: /^Throws/ })).toHaveAttribute("aria-selected", "true");
  await expect(throws).not.toHaveAttribute("open", "");
  await throws.locator("summary h2").click();
  await expect(throws).toHaveAttribute("open", "");
  expect(await maxHeight()).toBe(taller);

  // A control in a panel's title line works without folding the panel.
  await page.getByRole("tab", { name: /^Field/ }).click();
  const field = page.locator('details[data-fold="field"]');
  await expect(field).toHaveAttribute("open", "");
  await field.getByRole("checkbox", { name: "Show field lines" }).click();
  await expect(field).toHaveAttribute("open", "");
  await checkPage(page, "review-folds");
  expect(errors).toEqual([]);
});

test("review layout fills a wide window, with the video no taller than the window", async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 2000, height: 993 });
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const video = (await page.locator("[data-youtube-player]").first().boundingBox())!;
  const panels = (await page.getByRole("complementary", { name: "Review panels" }).boundingBox())!;
  expect(video.x, "the layout starts near the window's left edge").toBeLessThan(60);
  expect(panels.x + panels.width, "the panel column reaches near the right edge").toBeGreaterThan(2000 - 60);
  const buttons = (await page.getByRole("button", { name: /^Mark start/ }).boundingBox())!;
  expect(video.y + video.height, "the whole video is in view").toBeLessThanOrEqual(993);
  expect(buttons.y + buttons.height, "and so are the buttons under it").toBeLessThanOrEqual(993);
  await checkPage(page, "review-wide");
  expect(errors).toEqual([]);
});

test("download a film's clips as a spreadsheet", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const download = page.waitForEvent("download");
  await page.getByRole("region", { name: "Saved clips" }).getByRole("button", { name: "More for these clips" }).click();
  await page.getByRole("menuitem", { name: "Download CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/ clips\.csv$/);
  const csv = readFileSync(await file.path(), "utf8");
  expect(csv).toContain("Start,End,Seconds,Kind,Players,Note,Coach note,Link");
  expect(csv).toContain("Good cut");
  expect(csv).toContain("Face the thrower");
  expect(errors).toEqual([]);
});

test("narrow the saved clips to one kind or player", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const saved = page.getByRole("region", { name: "Saved clips" });
  await saved.getByRole("group", { name: "Show saved clips" }).getByRole("button", { name: "Coaching point" }).click();
  await expect(saved.getByRole("heading", { name: "Clips 1 of 2" })).toBeVisible();
  await expect(saved.getByText("Face the thrower")).toBeVisible();
  await expect(saved.getByText("Good cut")).toHaveCount(0);
  await checkPage(page, "review-saved-filter");
  await saved.getByRole("button", { name: "Clear" }).click();
  await expect(saved.getByText("Good cut")).toBeVisible();
  await saved.getByRole("combobox", { name: "Saved clips with player" }).selectOption({ index: 1 });
  await expect(saved.getByRole("heading", { name: "Clips 2" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("who is in this film's clips, and who has none yet", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const box = page.getByRole("region", { name: "Players in this film" });
  await expect(box.locator("[data-with-clips]")).toHaveText(/^Adeola 2$/);
  await box.getByText(/^No clips yet: \d+ players$/).click();
  await expect(box.locator("[data-without-clips]")).toContainText(seed.numberedName);
  await expect(box.locator("[data-without-clips]")).not.toContainText("Adeola");
  await checkPage(page, "review-film-players");
  expect(errors).toEqual([]);
});

test("mark end is the highlighted step only after a start is marked", async ({ page }) => {
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const end = page.getByRole("button", { name: /^Mark end/ });
  await expect(end).not.toHaveAttribute("data-variant", "default");
  await page.getByRole("button", { name: /^Mark start/ }).click();
  await expect(end).toHaveAttribute("data-variant", "default");
});

test("team page", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/players");
  await expect(page.getByRole("heading", { name: "Tracking helpers" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Team", exact: true })).toBeVisible();
  // Each card: clips, the latest film with one, and the mix of kinds (one positive, one coaching point).
  const cards = page.getByRole("listitem");
  const clipped = cards.filter({ hasText: "2 clips" });
  await expect(clipped).toContainText("last Nov 9");
  await expect(clipped.locator("[data-clip-mix]")).toHaveAttribute("aria-label", "1 positive, 0 negative, 1 coaching point");
  await checkPage(page, "team");
  // Most clips puts them first; longest without puts them last, and the choice survives a reload.
  const order = page.getByRole("group", { name: "Order players by" });
  await order.getByRole("button", { name: "Most clips" }).click();
  await expect(cards.first()).toContainText("2 clips");
  await order.getByRole("button", { name: "Longest without" }).click();
  await expect(cards.first()).toContainText("0 clips");
  await page.reload();
  await expect(order.getByRole("button", { name: "Longest without" })).toHaveAttribute("aria-pressed", "true");
  // Every film's clips in one spreadsheet.
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download all clips (CSV)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^team clips \d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync(await file.path(), "utf8");
  expect(csv).toContain("Film,Date,Start,End,Seconds,Kind,Players,Note,Coach note,Link");
  expect(csv).toContain("Good cut");
  // Find a player: part of the name, any case, leaves only them.
  const name = (await clipped.locator("span").first().textContent())!;
  const find = page.getByRole("searchbox", { name: "Find a player" });
  await find.fill(name.slice(0, 4).toLowerCase());
  await expect(cards.filter({ hasText: name })).toHaveCount(1);
  await expect(page.locator("a[href^='/players/']")).toHaveCount(1);
  await checkPage(page, "team-search");
  await find.fill("zzz");
  await expect(page.getByText("No players match “zzz”.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("player page", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  // Nothing played in this browser yet: both clips are new.
  await expect(page.locator("[data-new]")).toHaveCount(2);
  await expect(page.locator("[data-new-count]")).toHaveText(/^2 new clips/);
  await expect(page.locator("[data-watched]")).toHaveText("0 of 2 watched");
  await checkPage(page, "player");
  // Only new keeps the clips that were new when it was turned on, even once one is played.
  await page.getByRole("button", { name: "Only new" }).click();
  await page.getByRole("button", { name: /^Play clip 0:01/ }).click();
  await expect(page.locator("[data-watched]")).toHaveText("1 of 2 watched");
  await expect(page.getByText("Good cut")).toBeVisible();
  await page.getByRole("button", { name: "Only new" }).click();
  // Play all goes through the clips in page order; Next moves on, Stop ends the run.
  await page.getByRole("button", { name: "Play all (2)" }).click();
  await expect(page.getByText(/^Clip 1 of 2: /)).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/^Clip 2 of 2: /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
  // Both have been played now, and stay so after a reload.
  await expect(page.locator("[data-new]")).toHaveCount(0);
  await checkPage(page, "player-play-all");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Play all (2)" })).toBeVisible();
  const loop = page.getByRole("button", { name: "Loop clip" });
  await loop.click();
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await loop.click();
  // The kind filter: coaching points only, then back to all.
  const kinds = page.getByRole("group", { name: "Show clips" });
  await kinds.getByRole("button", { name: /^Coaching point/ }).click();
  await expect(page.getByText("Face the thrower")).toBeVisible();
  await expect(page.getByText("Good cut")).toHaveCount(0);
  await checkPage(page, "player-filter");
  await kinds.getByRole("button", { name: /^All/ }).click();
  await expect(page.getByText("Good cut")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Good cut")).toBeVisible();
  await expect(page.locator("[data-new]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a coach rings a player, draws an arrow and shades an area, and the player sees them", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page, 45);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("region", { name: "Timeline" }).getByRole("button", { name: "Clip 0:30 to 0:34" }).click();
  const clipId = (await page.locator("[id^=clip-]", { hasText: "Face the thrower" }).getAttribute("id"))!.slice("clip-".length);
  await page.getByRole("button", { name: /^Draw/ }).click();
  const tools = page.getByRole("toolbar", { name: "Drawing tools" });
  await expect(tools.getByText("Drawing on the clip at")).toBeVisible();
  await tools.getByRole("button", { name: "Pause", exact: true }).click();
  const area = page.getByRole("application", { name: /^Drawing area/ });
  const box = (await area.boundingBox())!;
  const drag = async (points: [number, number][]) => {
    const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const;
    await page.mouse.move(...at(points[0]!));
    await page.mouse.down();
    for (const p of points.slice(1)) await page.mouse.move(...at(p), { steps: 8 });
    await page.mouse.up();
  };
  await tools.getByRole("button", { name: "Ring" }).click();
  await drag([[0.3, 0.6]]);
  await drag([[0.45, 0.4], [0.5, 0.4]]);
  await tools.getByRole("button", { name: "Arrow" }).click();
  await tools.getByRole("radio", { name: "Blue" }).click();
  await drag([[0.3, 0.6], [0.4, 0.75], [0.6, 0.7]]);
  // A tap is no arrow.
  await drag([[0.8, 0.8]]);
  await tools.getByRole("button", { name: "Shaded area" }).click();
  await tools.getByRole("radio", { name: "Red" }).click();
  await drag([[0.65, 0.3], [0.85, 0.35], [0.8, 0.6], [0.62, 0.55]]);
  await checkPage(page, "review-drawing");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkPage(page, "review-drawing-phone");
  await page.setViewportSize({ width: 1440, height: 900 });

  expect((await page.request.post("/api/auth/dev", { data: { as: "player", playerId: seed.playerId } })).ok()).toBe(true);
  const { strokes } = (await (await page.request.get(`/api/clips/${clipId}/strokes`)).json()) as { strokes: { tool: string; frozen: boolean }[] };
  expect(strokes.map((s) => s.tool)).toEqual(["ring", "ring", "arrow", "area"]);
  expect(strokes.every((s) => s.frozen)).toBe(true);
  await page.goto(`/players/${seed.playerSlug}?clip=${clipId}`);
  await expect(page.getByText("Paused on a drawing")).toBeVisible();
  await page.screenshot({ path: "test-results/e2e/shots/player-drawing.png" });

  expect((await page.request.post("/api/auth/dev", { data: { as: "admin" } })).ok()).toBe(true);
  expect((await page.request.delete(`/api/clips/${clipId}/strokes`)).ok()).toBe(true);
  expect(errors).toEqual([]);
});

test("a player follows themselves in a clip", async ({ page }) => {
  const errors = watchErrors(page);
  expect((await page.request.post("/api/auth/dev", { data: { as: "player", playerId: seed.playerId } })).ok()).toBe(true);
  await page.goto(`/players/${seed.playerSlug}`);
  await page.getByRole("button", { name: "Follow me" }).first().click();
  // The follow view's own controls, in place of the player.
  await expect(page.getByRole("button", { name: "Restart" })).toBeVisible();
  await checkPage(page, "player-follow-me");
  expect(errors).toEqual([]);
});

test("a copied clip link opens the player page on that clip", async ({ page, context }) => {
  const errors = watchErrors(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await fakeYouTube(page);
  await page.goto(`/players/${seed.playerSlug}`);
  await settle(page);
  const card = page.locator("[id^=clip-]", { hasText: "Face the thrower" });
  await card.getByRole("button", { name: "Copy link" }).click();
  await expect(card.getByRole("button", { name: "Link copied" })).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const id = (await card.getAttribute("id"))!.slice("clip-".length);
  expect(link).toBe(`${new URL(page.url()).origin}/players/${seed.playerSlug}?clip=${id}`);
  await page.goto(link);
  await expect(page.getByText("Tap a clip to play it here.")).toHaveCount(0);
  await expect(page.getByText(/ - 0:30/)).toBeVisible();
  // Once the player is ready, the clip loads into it from its start (0:30).
  await expect.poll(async () => (await fakePlayers(page)).find((p) => !p.muted)?.time ?? 0).toBeGreaterThanOrEqual(30);
  await checkPage(page, "player-clip-link");
  expect(errors).toEqual([]);
});

test("slow motion: the speed is remembered for the review screen too", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  const speed = page.getByRole("group", { name: "Speed" });
  await expect(speed.getByRole("button", { name: "1×" })).toHaveAttribute("aria-pressed", "true");
  await speed.getByRole("button", { name: "0.5×" }).click();
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await expect(page.getByRole("group", { name: "Speed" }).getByRole("button", { name: "0.5×" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "Speed" }).getByRole("button", { name: "1×" }).click();
  expect(errors).toEqual([]);
});

test("on a phone: Next and Previous clip buttons, and swiping under the video", async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/players/${seed.playerSlug}`);
  const steps = page.getByRole("group", { name: "Clip by clip" });
  await steps.getByRole("button", { name: "Next clip" }).click();
  await expect(page.getByText(/ - 0:01/)).toBeVisible();
  await checkPage(page, "player-phone");
  // Swipe left under the video: the next clip.
  await page.locator("[data-youtube-player]").evaluate((video) => {
    const bar = video.parentElement!.parentElement!;
    const touch = (x: number) => new Touch({ identifier: 1, target: bar, clientX: x, clientY: 600 });
    bar.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(300)], changedTouches: [touch(300)] }));
    bar.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [touch(120)] }));
  });
  await expect(page.getByText(/ - 0:30/)).toBeVisible();
  await steps.getByRole("button", { name: "Previous clip" }).click();
  await expect(page.getByText(/ - 0:01/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("print a player's clip sheet, grouped by kind", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  await page.getByRole("link", { name: "Print sheet" }).click();
  await expect(page).toHaveURL(new RegExp(`/players/${seed.playerSlug}/print$`));
  await expect(page.getByRole("region", { name: "Positive" })).toContainText("Good cut");
  await expect(page.getByRole("region", { name: "Coaching point" })).toContainText("Face the thrower");
  await expect(page.getByRole("button", { name: "Print" })).toBeVisible();
  // On paper: no top bar, no buttons.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
  await expect(accountMenu(page)).toBeHidden();
  await checkPage(page, "player-print");
  await page.emulateMedia({ media: "screen" });
  expect(errors).toEqual([]);
});

test("player page keys: N and P move through the clips", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  await expect(page.locator("[data-keys]")).toBeVisible();
  // The keys work once the page has hydrated.
  await settle(page);
  await page.keyboard.press("n");
  await expect(page.getByText(/ - 0:01/)).toBeVisible();
  await page.keyboard.press("n");
  await expect(page.getByText(/ - 0:30/)).toBeVisible();
  // Past the end stays on the last clip.
  await page.keyboard.press("n");
  await expect(page.getByText(/ - 0:30/)).toBeVisible();
  await page.keyboard.press("p");
  await expect(page.getByText(/ - 0:01/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("the tab icon is there for every visitor, so no page logs a missing favicon", async ({ page, context }) => {
  await context.clearCookies();
  await page.goto("/sign-in");
  const icons = await page.locator('head link[rel="icon"], head link[rel="apple-touch-icon"]').evaluateAll((links) => links.map((l) => (l as HTMLLinkElement).href));
  expect(icons.some((href) => href.includes("/icon.svg"))).toBe(true);
  // Browsers that skip the link tags still ask for /favicon.ico.
  for (const href of [...icons, "/favicon.ico"]) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }
});

test("theme switch survives a reload", async ({ page }) => {
  await page.goto("/players");
  await settle(page);
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole("button", { name: /Switch to (light|dark) theme/ }).click();
  const after = before === "dark" ? "light" : "dark";
  await expect(page.locator("html")).toHaveAttribute("data-theme", after);
  await page.reload();
  await settle(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", after);
});

// Before "Name everyone here": its set now names the track wearing #7 from the number read.
// Before the other naming tests, which name most of the seeded film's people: this one needs people still to name.
test("name a track with the keyboard only: S skips, Enter takes the first name", async ({ page }) => {
  const errors = watchErrors(page);
  // The queue as the panel will get it, and which people in it have a name to offer (a suggestion or a likely
  // player): the ones before the first such person are skipped with S.
  const { items } = (await (await page.request.get(`/api/films/${seed.filmId}/tracking/queue`)).json()) as {
    items: { kind: string; trackId: number; suggestion: unknown }[];
  };
  const ids = items.slice(0, 40).map((i) => i.trackId);
  const { byTrack } = (await (await page.request.get(`/api/films/${seed.filmId}/tracking/likely?tracks=${ids.join(",")}`)).json()) as {
    byTrack: Record<string, string[]>;
  };
  const skips = items.findIndex((i) => i.kind === "name" && (i.suggestion || byTrack[i.trackId]?.length));
  expect(skips, "the seeded film has someone to skip before a person with a name offered").toBeGreaterThan(0);

  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Name players", exact: true }).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("region", { name: "Who is this?" });
  const status = page.getByRole("status").filter({ hasText: "This sitting:" });
  await expect(panel).toBeVisible();
  await expect(status).toContainText("0 named");
  await expect(page.getByLabel("Keys")).toContainText("skip");
  await checkPage(page, "name-keys");

  // S skips to the next person, and is not the review screen's "Mark start".
  for (let k = 0; k < skips; k++) {
    await expect(panel).toHaveAttribute("data-track", String(items[k]!.trackId));
    await page.keyboard.press("s");
  }
  await expect(panel).toHaveAttribute("data-track", String(items[skips]!.trackId));
  await expect(page.getByRole("button", { name: /^Mark end/ })).not.toHaveAttribute("data-variant", "default");

  // Enter names them with the first name offered.
  await expect(panel.getByRole("group", { name: /Suggested names|Likely players/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(status).toContainText("1 named");
  expect(errors).toEqual([]);

  // Take the name back, so the naming tests after this one start from the seeded film.
  const named = items[skips]!.trackId;
  const undo = await page.request.put(`/api/films/${seed.filmId}/tracking/labels`, { data: { trackId: named, playerId: null, scope: "track", atSec: 0 } });
  expect(undo.ok()).toBe(true);
});

test("name by number: a player's number read on a track opens their Find all", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const list = page.getByRole("list", { name: "Players by number" });
  await expect(list).toContainText("#7");
  await expect(list).toContainText(seed.numberedName);
  await checkPage(page, "name-by-number");
  await list.getByRole("button", { name: "Check" }).click();
  await expect(page.getByText("#7 read 4 times")).toBeVisible();
  await checkPage(page, "name-by-number-find");
  expect(errors).toEqual([]);
});

test("name everyone here proposes a set and confirms it", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  await page.getByRole("button", { name: "Name everyone here" }).click();
  const first = page.getByRole("combobox", { name: "Person 1", exact: true });
  await expect(first).toBeVisible();
  await checkPage(page, "name-everyone-here");
  // Name person 1 by hand and confirm: the panel moves on to the next moment.
  const option = await first.locator("optgroup option").first().getAttribute("value");
  await first.selectOption(option!);
  await page.getByRole("button", { name: "Confirm all" }).click();
  await expect(page.getByText(/named this sitting/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("name everyone on the frame the coach chose (a roll call)", async ({ page }) => {
  const errors = watchErrors(page);
  // The busiest moment, then a frame of the coach's own a moment later: the set is proposed there.
  const busiest = await (await page.request.get(`/api/films/${seed.filmId}/tracking/moment`)).json();
  expect(busiest.atSec).not.toBeNull();
  const mine = await (await page.request.get(`/api/films/${seed.filmId}/tracking/moment?at=${busiest.atSec + 0.5}`)).json();
  expect(mine.atSec).toBeCloseTo(busiest.atSec + 0.5, 5);
  expect(mine.tracks.length).toBeGreaterThan(0);
  // Long after the film ends, nobody is on screen.
  const empty = await (await page.request.get(`/api/films/${seed.filmId}/tracking/moment?at=99999`)).json();
  expect(empty.atSec).toBeNull();
  expect((await page.request.get(`/api/films/${seed.filmId}/tracking/moment?at=-1`)).status()).toBe(400);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  await expect(page.getByRole("button", { name: "On this frame" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("same name on two boxes is settled in one click", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  // The panel says there is a clash before it is opened.
  const summary = page.locator("summary", { hasText: "Crossings" });
  await expect(summary).toContainText("1 name on two boxes");
  const load = page.getByRole("button", { name: "Same name on two boxes" });
  await expect(async () => {
    if (!(await load.isVisible())) await summary.click();
    await expect(load).toBeVisible({ timeout: 1000 });
  }).toPass();
  await load.click();
  const list = page.getByRole("list", { name: "Same name on two boxes" });
  await expect(list.getByText(`${seed.twiceName} on two boxes`)).toBeVisible();
  await checkPage(page, "name-clashes");
  await list.getByRole("button", { name: /^Keep box from/ }).first().click();
  await expect(page.getByText("No player is named on two boxes at once.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("likely swaps name the players, never a track number", async ({ page }) => {
  const errors = watchErrors(page);
  // One side of the seeded crossing named, the other left unnamed, whatever earlier tests named.
  const label = (trackId: number, playerId: string | null) =>
    page.request.put(`/api/films/${seed.filmId}/tracking/labels`, { data: { trackId, playerId, scope: "track", atSec: 0 } });
  expect((await label(15, null)).ok()).toBe(true);
  expect((await label(13, seed.numberedId)).ok()).toBe(true);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const summary = page.locator("summary", { hasText: "Crossings" });
  const load = page.getByRole("button", { name: "Likely swaps in the film" });
  await expect(async () => {
    if (!(await load.isVisible())) await summary.click();
    await expect(load).toBeVisible({ timeout: 1000 });
  }).toPass();
  await load.click();
  const list = page.getByRole("list", { name: "Likely swaps" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).not.toContainText(/track \d/i);
  await expect(list).toContainText(`${seed.numberedName} × unnamed player`);
  await checkPage(page, "likely-swaps");
  expect((await label(13, null)).ok()).toBe(true);
  expect(errors).toEqual([]);
});

test("game film: the other team is marked by shirt colour in one click", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const summary = page.locator("summary", { hasText: "Game film: other team and sidelines" });
  const mark = page.getByRole("button", { name: "Other team" }).first();
  await expect(async () => {
    if (!(await mark.isVisible())) await summary.click();
    await expect(mark).toBeVisible({ timeout: 1000 });
  }).toPass();
  await checkPage(page, "game-setup");
  await mark.click();
  await expect(page.getByRole("status").filter({ hasText: /as the other team/ })).toBeVisible();
  // The choice holds after a reload: that shirt still says it is the other team, with Undo beside it.
  await page.reload();
  await settle(page);
  const setup = page.locator('details:has(summary:text("Game film: other team and sidelines"))');
  // Open the panel only if it is folded (asked of the panel itself, not of text that may still be loading).
  await expect(async () => {
    if (!(await setup.evaluate((d) => (d as HTMLDetailsElement).open))) await summary.click();
    await expect(setup.getByText("the other team", { exact: true })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(setup.getByRole("button", { name: "Other team" })).toBeDisabled();
  await setup.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Took the other-team mark off/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("people off the field: the tracking says who is in play, and the coach can show them", async ({ page }) => {
  const errors = watchErrors(page);
  // Every box sent to the overlay says whether that person is on the field at that moment (the seed maps it).
  const res = await page.request.get(`/api/films/${seed.filmId}/tracking/frames?from=0&to=10`);
  expect(res.ok()).toBe(true);
  const packed = (await res.json()) as { frames: [number, number[][]][] };
  const boxes = packed.frames.flatMap(([, b]) => b);
  expect(boxes.length).toBeGreaterThan(0);
  expect(boxes.every((b) => b.length === 8 && (b[7] === 0 || b[7] === 1))).toBe(true);

  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const show = page.getByRole("checkbox", { name: "Show people off the field" });
  // Open Player tracking only if it is folded (asked of the panel, not of a checkbox that may still be loading).
  const panel = page.locator('details[data-fold="player-tracking"]');
  await expect(async () => {
    if (!(await panel.evaluate((d) => (d as HTMLDetailsElement).open))) await panel.locator("summary").first().click();
    await expect(show).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(show).not.toBeChecked();
  await show.check();
  await expect(show).toBeChecked();
  expect(errors).toEqual([]);
});

test("checking a frame: people the video hides show as grey boxes, and can be put back one by one", async ({ page }) => {
  const errors = watchErrors(page);
  // Hide someone in the first frame, as "Not a player" does.
  const res = await page.request.get(`/api/films/${seed.filmId}/tracking/frames?from=0&to=0.5&all=1`);
  const packed = (await res.json()) as { frames: [number, number[][]][] };
  const trackId = packed.frames[0]![1][0]![0]!;
  const hide = await page.request.put(`/api/films/${seed.filmId}/tracking/hidden`, { data: { trackId, hidden: true } });
  expect(hide.ok()).toBe(true);

  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const panel = page.locator('details[data-fold="train-detector"]');
  const check = page.getByRole("button", { name: "Check this frame" });
  await expect(async () => {
    if (!(await panel.evaluate((d) => (d as HTMLDetailsElement).open))) await panel.locator("summary").first().click();
    await expect(check).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await check.click();
  const overlay = page.getByLabel("Checking this frame");
  await expect(overlay.getByRole("button", { name: /hidden on the video as not a player/ }).first()).toBeVisible();
  await checkPage(page, "check-frame-hidden");
  // Restore right on the box puts that one person back (the note's button puts back everyone hidden here).
  const restore = overlay.getByRole("button", { name: `Restore as a player: track ${trackId}` });
  await expect(overlay.getByRole("button", { name: /back on the video/ })).toBeVisible();
  await restore.click();
  await expect(page.getByRole("status").filter({ hasText: /back on screen as a player/i })).toBeVisible();
  await expect(overlay.getByRole("button", { name: /hidden on the video as not a player/ })).toHaveCount(0);
  await expect(restore).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(errors).toEqual([]);
});

test("follow a player on the main video, and stop", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const picker = page.getByRole("combobox", { name: "Follow a player" });
  await expect(picker).toBeVisible();
  const option = await picker.locator("option").nth(1).getAttribute("value");
  await picker.selectOption(option!);
  const label = page.locator("[data-youtube-player]").getByRole("status");
  await expect(label).toContainText(/Following|off the field|not in this shot/);
  // The embed and its overlays are laid out large to be zoomed (`EMBED_SCALE`).
  const stage = page.locator("[data-youtube-player] > div").first();
  await expect(stage).toHaveAttribute("style", /width: 300%/);
  await checkPage(page, "follow-main-video");
  await picker.selectOption({ label: "Stop following" });
  await expect(label).toHaveCount(0);
  await expect(stage).not.toHaveAttribute("style", /width: 300%/);
  expect(errors).toEqual([]);
});

test("players are drawn as their outlines, or as boxes when the coach picks boxes", async ({ page }) => {
  const errors = watchErrors(page);
  // Outlines are sent only when asked for: each box then carries its outline after the 8 numbers.
  const res = await page.request.get(`/api/films/${seed.filmId}/tracking/frames?from=0&to=5&outlines=1`);
  const packed = (await res.json()) as { frames: [number, (number | string)[][]][] };
  expect(packed.frames.flatMap(([, b]) => b).some((b) => b.length === 9 && typeof b[8] === "string")).toBe(true);

  // The overlay itself draws over the YouTube player, which never starts here (offsite is blocked): its
  // outlines are covered by `outline-layer.test.ts`. The coach's choice lives in the Player tracking panel.
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const draw = page.getByRole("combobox", { name: "Draw players as" });
  const panel = page.locator('details[data-fold="player-tracking"]');
  await expect(async () => {
    if (!(await panel.evaluate((d) => (d as HTMLDetailsElement).open))) await panel.locator("summary").first().click();
    await expect(draw).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(draw).toHaveValue("outlines");
  await checkPage(page, "draw-players-as");
  await draw.selectOption("boxes");
  // The choice is remembered.
  await page.reload();
  await settle(page);
  await expect(page.getByRole("combobox", { name: "Draw players as" })).toHaveValue("boxes");
  expect(errors).toEqual([]);
});

test("a slip of Not a player is undone in one click, or turned into the other team", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  await page.getByRole("button", { name: "Name players", exact: true }).click();
  const notPlayer = page.getByRole("button", { name: "Not a player", exact: true });
  const notice = page.getByRole("status").filter({ hasText: "Marked as not a player" });

  await notPlayer.click();
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Back on screen as a player." })).toBeVisible();

  await notPlayer.click();
  await expect(notice).toBeVisible();
  await checkPage(page, "not-a-player-undo");
  await notice.getByRole("button", { name: "Other team instead" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Back on screen, marked as the other team." })).toBeVisible();
  expect(errors).toEqual([]);
});

/** The film's Name tab with its "Stats so far" panel open. */
async function openStatsSoFar(page: Page) {
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const panel = page.locator("[data-fold=stats-so-far]");
  await panel.evaluate((d) => ((d as HTMLDetailsElement).open = true));
  return panel;
}

test("stats from the names so far on the film's Name tab", async ({ page }) => {
  const errors = watchErrors(page);
  const panel = await openStatsSoFar(page);
  await expect(panel).toContainText(/from the names so far \((\d+%|under 1%) named\)/);
  await expect(panel.getByRole("row", { name: /Player Clips Throws Catches/ })).toBeVisible();
  await expect(panel.getByRole("row")).not.toHaveCount(1);
  await checkPage(page, "stats-so-far");
  await panel.screenshot({ path: "test-results/e2e/shots/stats-so-far-panel.png" });
  expect(errors).toEqual([]);
});

test("stats from the names so far before anything is named", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route(`**/api/films/${seed.filmId}/tracking/stats-so-far`, (route) => route.fulfill({ json: { namedPct: 0, players: [] } }));
  const empty = await openStatsSoFar(page);
  await expect(empty).toContainText("from the names so far (0% named)");
  await expect(empty).toContainText("Nothing named yet.");
  await checkPage(page, "stats-so-far-empty");
  await empty.screenshot({ path: "test-results/e2e/shots/stats-so-far-empty-panel.png" });
  expect(errors).toEqual([]);
});

test("stats from the names so far on the coach's view of a player page", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  const mine = page.getByRole("region", { name: "Stats so far" });
  await expect(mine).toContainText(/\d+ clips?, \d+ throws?, \d+ catch(es)?/);
  await expect(mine).toContainText("from the names so far");
  await checkPage(page, "player-stats-so-far");
  expect(errors).toEqual([]);
});

test("tactics: a shot's stacks, lanes and open players on the Throws tab", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Throws/ }).click();
  const panel = page.locator('details[data-fold="tactics"]');
  await panel.getByRole("button", { name: "Whole film" }).click();
  // The practice fixture has few throws, so either answer is right; what matters is that it answers.
  await expect(panel.getByRole("list", { name: "Tactics" }).or(panel.getByText("Nothing to show:"))).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await checkPage(page, "tactics");
  expect(errors).toEqual([]);
});

test("the map shows everyone on a diagram of the field, in their team's colours", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Map/ }).click();
  const map = page.locator("[data-field-map]");
  await expect(map.getByRole("img", { name: /^Field map: [1-9]\d* players/ })).toBeVisible();
  expect(await map.locator("[data-player]").count()).toBeGreaterThan(0);
  // The disc is shown between throws too (the first throw starts half a second in).
  await expect(map.locator("[data-disc]")).toHaveCount(1);
  await expect(map).toContainText("Marking (within 5 m)");
  await checkPage(page, "field-map");
  // Clicking a dot follows that player (a ring, and their path once they have moved); clicking again stops.
  await map.locator("[data-player]").first().click();
  await expect(map.locator("[data-followed]")).toHaveCount(1);
  await map.getByRole("button", { name: "+5 s" }).click();
  await checkPage(page, "field-map-follow");
  const download = page.waitForEvent("download");
  await map.getByRole("button", { name: "Save image" }).click();
  expect((await download).suggestedFilename()).toMatch(/^field-map-\d+m\d{2}s\.png$/);
  await map.locator("[data-followed]").click();
  await expect(map.locator("[data-followed]")).toHaveCount(0);
  // Rotate turns the map a quarter turn (the field stands upright), and the film remembers it with the colours.
  const svg = map.locator("svg[role=img]");
  const aspect = async () => {
    const [, , w, h] = ((await svg.getAttribute("viewBox")) ?? "").split(" ").map(Number);
    return w! / h!;
  };
  expect(await aspect()).toBeGreaterThan(1);
  await map.getByRole("button", { name: /Rotate 90/ }).click();
  await expect.poll(aspect).toBeLessThan(1);
  await map.getByText("Colours", { exact: true }).click();
  await map.getByLabel("Disc colour").selectOption("yellow");
  await expect(map.locator("[data-disc] circle")).toHaveAttribute("data-colour", "#facc15");
  await checkPage(page, "field-map-colours");
  await page.reload();
  await settle(page);
  await page.getByRole("tab", { name: /^Map/ }).click();
  await expect(map.getByRole("button", { name: /Rotate 90/ })).toContainText("90°");
  await expect(map.locator("[data-disc] circle")).toHaveAttribute("data-colour", "#facc15");
  await checkPage(page, "field-map-rotated");
  expect(errors).toEqual([]);
});

test("the Game view puts rings, the live map and a player's card over the film", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page);
  const cards: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/field/metrics?cards=1")) cards.push(r.url()); });
  // A game for this test, so the score shows; a practice again at the end.
  const setTeams = async (teams: string[]) => expect((await page.request.patch(`/api/films/${seed.filmId}`, { data: { teams } })).ok()).toBe(true);
  await setTeams(["", "Zoo"]);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  // Space plays and pauses, so the video shows a frame of its own.
  await page.keyboard.press(" ");
  await expect.poll(async () => (await fakePlayers(page))[0]?.state).toBe(1);
  await page.keyboard.press(" ");
  await page.getByRole("button", { name: /^Game view/ }).click();
  const game = page.getByRole("region", { name: "Game view" });
  await expect(game).toBeVisible();
  await settle(page);
  const rings = game.locator("[data-ring]");
  await expect(rings.first()).toBeVisible();
  // Everyone's part of the field is coloured on the live map.
  await expect(game.locator("[data-zone]").first()).toBeVisible();
  await expect(game.getByLabel("Field control")).toContainText(/\d+%/);
  await expect(game.getByRole("table", { name: "Team shape" })).toContainText("Width");
  await expect(game.getByLabel("Score")).toHaveText(/Our team 0\s*–\s*Zoo 0/);
  expect(cards).toHaveLength(0);
  await checkPage(page, "game-view");
  // Clicking a player on the video opens their card, and marks them on the map too.
  await rings.filter({ has: page.locator("text") }).first().locator("rect").click();
  const card = game.getByRole("region", { name: "Player card" });
  await expect(card).toContainText("Distance");
  await expect(card).not.toContainText(/track/i);
  await expect(card.getByRole("button", { name: "So far" })).toHaveAttribute("aria-pressed", "true");
  await expect(card).toContainText("Net thrown");
  await card.getByRole("button", { name: "Whole film" }).click();
  await expect(card.getByRole("img", { name: /^Heat map/ })).toBeVisible();
  await expect(game.locator("[data-field-map] [data-followed]")).toHaveCount(1);
  await checkPage(page, "game-view-card");
  await card.getByRole("button", { name: "Throws" }).click();
  await expect(card.getByRole("img", { name: /throws on the field$/ })).toBeVisible();
  await checkPage(page, "game-view-card-throws");
  expect(cards.length).toBeGreaterThan(0);
  const requests = cards.length;
  await card.getByRole("button", { name: "So far" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(card.getByRole("button", { name: "So far" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowLeft");
  expect(cards).toHaveLength(requests);
  await game.getByRole("button", { name: "Hide rings" }).click();
  await expect(rings).toHaveCount(0);
  await game.getByRole("button", { name: "Hide map" }).click();
  await expect(game.locator("[data-field-map]")).toHaveCount(0);
  await game.getByRole("button", { name: "Close", exact: true }).click();
  await expect(game).toHaveCount(0);
  // The film is as it was: the same player, not loaded again.
  expect((await fakePlayers(page)).filter((p) => !p.muted)).toHaveLength(1);
  await page.keyboard.press("g");
  await expect(game).toBeVisible();
  await page.keyboard.press("g");
  await expect(game).toHaveCount(0);
  await setTeams([]);
  expect(errors).toEqual([]);
});

test("on a phone with no full screen the Game view still fills the window, its panels under the video", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page);
  // As on an iPhone, where only a video itself can go full screen.
  await page.addInitScript(() => Object.defineProperty(Element.prototype, "requestFullscreen", { value: undefined }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("button", { name: /^Game view/ }).click();
  const game = page.getByRole("region", { name: "Game view" });
  await settle(page);
  await expect(game.locator("[data-zone]").first()).toBeVisible();
  expect(await game.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await game.locator("[data-field-map] [data-player]").first().click();
  await expect(game.getByRole("region", { name: "Player card" })).toContainText("Distance");
  await checkPage(page, "game-view-phone");
  expect(errors).toEqual([]);
});

test("following a player on the map fades everyone else, and the map's parts switch on and off", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Map/ }).click();
  const map = page.locator("[data-field-map]");
  const dots = map.locator("[data-player]");
  await expect(dots.first()).toBeVisible();
  const total = await dots.count();
  expect(total).toBeGreaterThan(1);
  await expect(map.locator("[data-faded]")).toHaveCount(0);
  await dots.first().click();
  await expect(map.locator("[data-followed]")).toHaveCount(1);
  await expect(map.locator("[data-faded]")).toHaveCount(total - 1);
  await checkPage(page, "field-map-focus");
  // Everyone else can be hidden instead, and the choice is kept.
  await map.getByText("Show on the map", { exact: true }).click();
  await map.getByLabel("Others while following").selectOption("hide");
  await expect(dots).toHaveCount(1);
  await map.locator("[data-followed]").click();
  await expect(dots).toHaveCount(total);
  // Switching parts off.
  await map.getByRole("checkbox", { name: "Disc", exact: true }).uncheck();
  await expect(map.locator("[data-disc]")).toHaveCount(0);
  await map.getByRole("checkbox", { name: "Marking lines" }).uncheck();
  await expect(map.locator("[data-mark-pair]")).toHaveCount(0);
  await expect(map).not.toContainText("Marking (within 5 m)");
  await map.getByRole("checkbox", { name: "Names" }).uncheck();
  await expect(map.locator("[data-player] text")).toHaveCount(0);
  await map.getByLabel("Dot size").selectOption("large");
  await checkPage(page, "field-map-layers");
  await page.reload();
  await settle(page);
  await page.getByRole("tab", { name: /^Map/ }).click();
  await expect(dots.first()).toBeVisible();
  await expect(map.locator("[data-disc]")).toHaveCount(0);
  await map.getByText("Show on the map", { exact: true }).click();
  await expect(map.getByLabel("Others while following")).toHaveValue("hide");
  await map.getByRole("button", { name: "Show everything" }).click();
  await expect(map.locator("[data-disc]")).toHaveCount(1);
  await expect(map.getByLabel("Others while following")).toHaveValue("fade");
  expect(errors).toEqual([]);
});

test("distances and speeds are in US units, and the top bar switches them to metric", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Stats/ }).click();
  const workload = page.locator('[data-tab="stats"]');
  await expect(workload).toContainText(/fast run is \d+ mph/);
  const units = page.getByRole("group", { name: "Units" });
  await expect(units.getByRole("button", { name: "yd" })).toHaveAttribute("aria-pressed", "true");
  await units.getByRole("button", { name: "m", exact: true }).click();
  await expect(workload).toContainText(/fast run is \d+ km\/h/);
  await page.reload();
  await settle(page);
  await page.getByRole("tab", { name: /^Stats/ }).click();
  await expect(workload).toContainText(/fast run is \d+ km\/h/);
  await expect(units.getByRole("button", { name: "m", exact: true })).toHaveAttribute("aria-pressed", "true");
  await checkPage(page, "units-metric");
  expect(errors).toEqual([]);
});

test("zoom in on the video while placing a field anchor, and back out", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Field/ }).click();
  await page.getByRole("button", { name: "Anchor this frame" }).click();
  const stage = page.locator("[data-youtube-player] > div").first();
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  await expect(zoomIn).toBeVisible();
  await expect(stage).not.toHaveAttribute("style", /scale/);

  // The wheel zooms around the pointer; the buttons zoom from the centre.
  const box = (await page.locator("[data-youtube-player]").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.wheel(0, -300);
  await expect(stage).toHaveAttribute("style", /scale/);
  await zoomIn.click();
  await expect(page.locator("[data-youtube-player]")).toContainText(/\dx/);
  await checkPage(page, "anchor-zoom");
  await page.getByRole("button", { name: "Whole picture" }).click();
  await expect(stage).not.toHaveAttribute("style", /scale/);

  // Zoomed in, cancelling the anchor puts the whole picture back.
  await zoomIn.click();
  await expect(stage).toHaveAttribute("style", /scale/);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(zoomIn).toHaveCount(0);
  await expect(stage).not.toHaveAttribute("style", /scale/);
  expect(errors).toEqual([]);
});

test("adjust the field lines by dragging one mark, without placing the others again", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Field/ }).click();
  const panel = page.locator('[data-tab="field"]');
  const anchors = panel.getByRole("listitem");
  const before = await anchors.count();

  // "Adjust here" starts an anchor on this frame with every mark in the picture placed from the lines.
  await page.getByRole("button", { name: "Adjust here" }).click();
  const marks = page.getByRole("button", { name: /^Move / });
  await expect(marks.first()).toBeVisible();
  expect(await marks.count()).toBeGreaterThanOrEqual(4);
  // The panel says what to do; nothing over the picture covers the marks along its edges.
  await expect(page.locator("[data-youtube-player]").getByRole("status")).toHaveCount(0);

  // Drag one mark: it follows the pointer and stays where it is let go; the others do not move.
  const mark = page.getByRole("button", { name: "Move End A brick mark" });
  const other = page.getByRole("button", { name: /^Move Centre of the field/ });
  const otherAt = await other.boundingBox();
  const from = (await mark.boundingBox())!;
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  await page.mouse.move(fx, fy);
  await page.mouse.down();
  await page.mouse.move(fx + 30, fy + 20, { steps: 5 });
  await page.mouse.up();
  const to = (await mark.boundingBox())!;
  expect(to.x - from.x).toBeCloseTo(30, -1);
  expect(to.y - from.y).toBeCloseTo(20, -1);
  expect(await other.boundingBox()).toEqual(otherAt);
  await checkPage(page, "anchor-drag");

  // Saving keeps the other marks where the lines had them and adds the anchor; remove it again.
  await panel.getByRole("button", { name: /^Save anchor/ }).click();
  await expect(anchors).toHaveCount(before + 1);
  await expect(marks).toHaveCount(0);
  const added = anchors.filter({ hasText: "marks" }).first();
  await added.getByRole("button", { name: "Remove" }).click();
  await expect(anchors).toHaveCount(before);
  expect(errors).toEqual([]);
});

test("dragging or clicking a placed mark never places the next one", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Field/ }).click();
  await page.getByRole("button", { name: "Anchor this frame" }).click();
  const hint = page.getByRole("status").filter({ hasText: /^Click: / });
  const marks = page.getByRole("button", { name: /^Move / });

  // Place the first mark once the picture takes clicks; the hint moves on to the second mark.
  await expect(hint).toBeVisible();
  const box = (await page.locator("[data-youtube-player]").boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await expect(marks).toHaveCount(1);
  const waiting = await hint.textContent();

  // Dragging the placed mark moves it, and the second mark still waits.
  const from = (await marks.first().boundingBox())!;
  const fx = from.x + from.width / 2;
  const fy = from.y + from.height / 2;
  await page.mouse.move(fx, fy);
  await page.mouse.down();
  await page.mouse.move(fx + 40, fy + 30, { steps: 5 });
  await page.mouse.up();
  await expect(marks).toHaveCount(1);
  await expect(hint).toHaveText(waiting!);
  const to = (await marks.first().boundingBox())!;
  expect(to.x - from.x).toBeCloseTo(40, -1);

  // A plain click on it places nothing either.
  await marks.first().click();
  await expect(marks).toHaveCount(1);
  await expect(hint).toHaveText(waiting!);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(errors).toEqual([]);
});

test("the magnifier shows the picked player on the paused frame", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const main = async () => (await fakePlayers(page)).find((p) => !p.muted);
  await page.keyboard.press(" ");
  await expect.poll(async () => (await main())?.time ?? 0).toBeGreaterThan(0.3);
  await page.keyboard.press(" ");
  await expect.poll(async () => (await main())?.state).toBe(2);
  await page.getByRole("button", { name: /track \d+$/ }).first().click();
  // The magnifier is a second, muted embed. YouTube starts playing a video seeked before it has played, so it has to
  // end up paused, on the main video's frame.
  await expect
    .poll(async () => {
      const players = await fakePlayers(page);
      const video = players.find((p) => !p.muted);
      const loupe = players.find((p) => p.muted);
      return video && loupe ? { paused: loupe.state === 2, sameFrame: Math.abs(loupe.time - video.time) < 0.1 } : null;
    })
    .toEqual({ paused: true, sameFrame: true });
  await checkPage(page, "magnifier");
  expect(errors).toEqual([]);
});

test("zoom in on a player with the scroll wheel while naming, and back out", async ({ page }) => {
  const errors = watchErrors(page);
  await fakeYouTube(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  // Start the video and pause it: the players' boxes are drawn on a started, paused video.
  await page.keyboard.press(" ");
  await page.waitForTimeout(600);
  await page.keyboard.press(" ");
  const player = page.locator("[data-youtube-player]").first();
  const stage = player.locator("> div").first();
  const box = page.getByRole("button", { name: /track \d+$/ }).first();
  await expect(box).toBeVisible();
  await expect(player.getByText("Scroll over a player to zoom in")).toBeVisible();
  await expect(stage).not.toHaveAttribute("style", /scale/);

  // The wheel over a player zooms in around them; the boxes zoom with the picture and stay clickable.
  const at = (await box.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.wheel(0, -300);
  await expect(stage).toHaveAttribute("style", /scale/);
  await expect(player).toContainText(/\dx/);
  const bigger = (await box.boundingBox())!;
  expect(bigger.height).toBeGreaterThan(at.height);
  await checkPage(page, "naming-zoom");
  await box.click();
  await expect(box).toHaveAttribute("aria-pressed", "true");

  // Zoomed in, the wheel works anywhere on the picture, not only over a player.
  const frame = (await player.boundingBox())!;
  await page.mouse.move(frame.x + 12, frame.y + frame.height / 2);
  await page.mouse.wheel(0, 300);
  await page.mouse.wheel(0, 300);
  await page.mouse.wheel(0, 300);
  await expect(stage).not.toHaveAttribute("style", /scale/);

  // At the whole picture the wheel is YouTube's again, so a tick past it scrolls the page: find the player again.
  await box.scrollIntoViewIfNeeded();
  const back = (await box.boundingBox())!;
  await page.mouse.move(back.x + back.width / 2, back.y + back.height / 2);
  await page.mouse.wheel(0, -300);
  await expect(stage).toHaveAttribute("style", /scale/);
  await page.getByRole("button", { name: "Whole picture" }).click();
  await expect(stage).not.toHaveAttribute("style", /scale/);
  expect(errors).toEqual([]);
});

// Last, since it adds clips to the film: two drafts with every name settled are accepted in one click, and the
// voice draft with a name to check stays.
test("accept every ready draft at once", async ({ page }) => {
  const errors = watchErrors(page);
  for (const [startSec, note] of [[40, "Nice huck"], [50, "Good mark"]] as const) {
    const res = await page.request.post(`/api/films/${seed.filmId}/clips`, {
      data: { startSec, endSec: startSec + 5, tag: "positive", note, status: "pending", playerIds: [seed.playerId] },
    });
    expect(res.ok()).toBe(true);
  }
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const drafts = page.getByRole("region", { name: "Drafts to review" });
  await expect(drafts.getByText("Nice huck")).toBeVisible();
  await checkPage(page, "review-accept-ready");
  await expect(page).toHaveTitle(/^\(3\) /);
  await drafts.getByRole("button", { name: "Accept 2 ready" }).click();
  await expect(page).toHaveTitle(/^\(1\) /);
  const saved = page.getByRole("region", { name: "Saved clips" });
  await expect(saved.getByText("Nice huck")).toBeVisible();
  await expect(saved.getByText("Good mark")).toBeVisible();
  await expect(drafts.getByText("Late on the mark")).toBeVisible();
  await expect(drafts.getByRole("button", { name: /^Accept \d/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

// After the test above, which gives the player 4 clips: two more bring the search box in.
test("search a player's clips by note", async ({ page }) => {
  const errors = watchErrors(page);
  for (const [startSec, note] of [[60, "Break mark huck"], [70, "Stack spacing"]] as const) {
    const res = await page.request.post(`/api/films/${seed.filmId}/clips`, {
      data: { startSec, endSec: startSec + 5, tag: "coaching", note, status: "accepted", playerIds: [seed.playerId] },
    });
    expect(res.ok()).toBe(true);
  }
  await page.goto(`/players/${seed.playerSlug}`);
  const search = page.getByRole("searchbox", { name: "Search clips" });
  await search.fill("huck");
  await expect(page.getByText("Nice huck")).toBeVisible();
  await expect(page.getByText("Break mark huck")).toBeVisible();
  await expect(page.getByText("Good cut")).toHaveCount(0);
  await checkPage(page, "player-search");
  await search.fill("zzz");
  await expect(page.getByText("No clips match “zzz”.")).toBeVisible();
  await search.fill("");
  await expect(page.getByText("Good cut")).toBeVisible();
  expect(errors).toEqual([]);
});

test("duplicate a clip and tag the copy differently", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const saved = page.getByRole("region", { name: "Saved clips" });
  const before = await saved.getByRole("listitem").count();
  await saved.getByRole("listitem").filter({ hasText: "Good cut" }).getByRole("button", { name: "Duplicate" }).click();
  await expect(saved.getByRole("listitem")).toHaveCount(before + 1);
  // The copy opens in its editor.
  const note = saved.getByRole("textbox", { name: "Note", exact: true });
  await expect(note).toHaveValue("Good cut");
  await note.fill("Good cut, then clear out");
  await saved.getByRole("button", { name: "Save" }).click();
  await expect(saved.getByText("Good cut, then clear out")).toBeVisible();
  await expect(saved.getByText("Good cut", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("nudge a clip's start and end a second at a time", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const card = page.getByRole("region", { name: "Saved clips" }).getByRole("listitem").filter({ hasText: "Face the thrower" });
  await card.getByRole("button", { name: "Edit" }).click();
  await card.getByRole("button", { name: "Start 1 second earlier" }).click();
  await card.getByRole("button", { name: "End 1 second later" }).click();
  await card.getByRole("button", { name: "End 1 second later" }).click();
  await expect(card.getByRole("textbox", { name: "Start" })).toHaveValue("0:29");
  await expect(card.getByRole("textbox", { name: "End" })).toHaveValue("0:36");
  await checkPage(page, "review-nudge");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByRole("button", { name: /^Play clip 0:29 - 0:36/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("add a player to several clips at once, and take them off again", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const saved = page.getByRole("region", { name: "Saved clips" });
  await pick(page, saved.getByRole("button", { name: "More for these clips" }), "Select clips");
  // Picked by note, and the first of each: earlier tests may have moved a clip or left a copy of one.
  const box = (note: string) => saved.getByRole("listitem").filter({ hasText: note }).first().getByRole("checkbox", { name: /^Select clip/ });
  await box("Good cut").check();
  await box("Face the thrower").check();
  const bar = saved.getByRole("group", { name: "Selected clips" });
  await expect(bar).toContainText("2 clips selected");
  await bar.getByRole("combobox", { name: "Player for selected clips" }).selectOption({ label: seed.numberedName });
  await bar.getByRole("button", { name: "Add to selected" }).click();
  await expect(saved.getByRole("listitem").filter({ hasText: seed.numberedName })).toHaveCount(2);
  await checkPage(page, "review-bulk-players");
  await bar.getByRole("button", { name: "Remove from selected" }).click();
  await expect(saved.getByRole("listitem").filter({ hasText: seed.numberedName })).toHaveCount(0);
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(saved.getByRole("checkbox")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the Team page flags a player whose clips are all corrections", async ({ page }) => {
  const errors = watchErrors(page);
  for (const startSec of [80, 90, 100]) {
    const res = await page.request.post(`/api/films/${seed.filmId}/clips`, {
      data: { startSec, endSec: startSec + 4, tag: "coaching", note: "Mark the break side", status: "accepted", playerIds: [seed.numberedId] },
    });
    expect(res.ok()).toBe(true);
  }
  await page.goto("/players");
  const card = page.getByRole("listitem").filter({ hasText: seed.numberedName });
  await expect(card.locator("[data-needs-positive]")).toHaveText("No positive clips yet");
  // Only them: everyone else has a positive clip or too few clips.
  await expect(page.locator("[data-needs-positive]")).toHaveCount(1);
  await checkPage(page, "team-balance");
  expect(errors).toEqual([]);
});

test("films nobody has reviewed yet are marked and can go first", async ({ page }) => {
  const errors = watchErrors(page);
  const res = await page.request.post("/api/films", { data: { url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", title: "Scrimmage", filmedOn: "2026-10-01" } });
  expect(res.ok()).toBe(true);
  await page.goto("/");
  const cards = page.getByRole("listitem");
  await expect(cards.filter({ hasText: "Scrimmage" }).locator("[data-unreviewed]")).toHaveText("Not reviewed yet");
  // Newest first puts the October film last; Not reviewed first brings it to the front.
  await expect(cards.last()).toContainText("Scrimmage");
  await page.getByRole("button", { name: "Not reviewed first (1)" }).click();
  await expect(cards.first()).toContainText("Scrimmage");
  await checkPage(page, "films-unreviewed");
  expect(errors).toEqual([]);
});

test("on a phone the top bar fits: nothing overlaps", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const boxes = await Promise.all(
    [page.getByRole("link", { name: "Film Room" }), page.getByRole("link", { name: "Films" }), page.getByRole("link", { name: "Team" }), accountMenu(page), page.getByRole("button", { name: /theme/i })].map(
      async (l) => (await l.first().boundingBox())!,
    ),
  );
  for (let a = 0; a < boxes.length; a++) {
    expect(boxes[a]!.x + boxes[a]!.width).toBeLessThanOrEqual(360);
    for (let b = a + 1; b < boxes.length; b++) {
      const [p, q] = [boxes[a]!, boxes[b]!];
      const overlap = p.x < q.x + q.width - 1 && q.x < p.x + p.width - 1 && p.y < q.y + q.height - 1 && q.y < p.y + p.height - 1;
      expect(overlap, `items ${a} and ${b} overlap`).toBe(false);
    }
  }
  await expect(page.getByRole("group", { name: "Units" })).toBeHidden();
  await checkPage(page, "header-phone");
  // The account page is where a password is changed, so a phone reaches it from the header too.
  await pick(page, accountMenu(page), "Account");
  await expect(page).toHaveURL("/account");
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
  await expect(accountMenu(page)).toHaveAttribute("aria-current", "page");
  await checkPage(page, "account-phone");
  await pick(page, accountMenu(page), "Sign out");
  await expect(page).toHaveURL(/\/sign-in/);
  await page.goto("/");
  await expect(page, "signed out, not only sent to the sign-in page").toHaveURL(/\/sign-in/);
});

test("the top bar names the account page at phone and desktop width, in both themes", async ({ page }) => {
  const errors = watchErrors(page);
  for (const theme of ["dark", "light"] as const) {
    await page.addInitScript((t) => localStorage.setItem("film-room-theme", t), theme);
    for (const [label, width] of [["phone", 360], ["desktop", 1440]] as const) {
      await page.setViewportSize({ width, height: 780 });
      await page.goto("/players");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(accountMenu(page)).toBeVisible();
      await settle(page);
      await page.locator("header").screenshot({ path: `test-results/e2e/shots/header-${label}-${theme}.png` });
    }
  }
  expect(errors).toEqual([]);
});

test("a film added with tracking ticked is queued for the helper right away", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await settle(page);
  const auto = page.getByRole("checkbox", { name: "Track players and throws as soon as a film is added" });
  await auto.check();
  await page.getByLabel("Paste a YouTube link to review a film").fill("https://www.youtube.com/watch?v=aqz-KE-bpKQ");
  await page.getByText("Title and date (optional)").click();
  await page.getByLabel("Film title").fill("Auto tracked scrimmage");
  await page.getByRole("button", { name: "Start review" }).click();
  await page.waitForURL(/\/films\/[0-9a-f-]{36}$/);
  const filmId = page.url().split("/").pop()!;
  const state = await (await page.request.get(`/api/films/${filmId}/tracking/request`)).json();
  expect(state.request).not.toBeNull();
  expect(state.request.includeThrows).toBe(true);
  // The choice is remembered for the next film.
  await page.goto("/");
  await settle(page);
  await expect(auto).toBeChecked();
  await auto.uncheck();
  expect(errors).toEqual([]);
});

/** Requests the server refused: a screen must not ask for what the one signed in may not have. */
function watchRefused(page: Page): string[] {
  const refused: string[] = [];
  page.on("response", (r) => {
    if (r.status() === 403) refused.push(`${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return refused;
}

test("a coach sees the film, names, map, stats and throws, without the tracking's setup", async ({ page }) => {
  const errors = watchErrors(page);
  const refused = watchRefused(page);
  expect((await page.request.post("/api/auth/dev", { data: { as: "coach" } })).ok()).toBe(true);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Films" })).toBeVisible();
  await expect(page.getByText("Track players as soon as a film is added")).toHaveCount(0);
  await expect(page.getByText(/% named/)).toHaveCount(0);
  await accountMenu(page).click();
  await expect(page.getByRole("menuitem", { name: "Account" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "View as coach" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await checkPage(page, "coach-films");
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  const tabs = (await page.getByRole("tab").allTextContents()).map((t) => t.trim().match(/^[A-Za-z]+/)?.[0]);
  expect(tabs).not.toContain("Name");
  expect(tabs).not.toContain("Field");
  expect(tabs).toEqual(expect.arrayContaining(["Throws", "Map", "Stats"]));
  // The names show on the paused video, with nothing to click to name anyone.
  await expect(page.getByText("Click a player to name them")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Who is this\?/ })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Follow a player" })).toBeVisible();
  await checkPage(page, "coach-review");
  for (const name of ["Throws", "Map", "Stats"]) {
    await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
    await checkPage(page, `coach-review-${name.toLowerCase()}`);
  }
  // Nothing points a coach at naming or field setup, which only an admin can do.
  for (const name of ["Throws", "Stats"]) {
    await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
    const panel = page.locator(`[data-tab="${name.toLowerCase()}"]`);
    await expect(panel).toBeVisible();
    await expect(panel).not.toContainText(/Name the players|click a box|track \d|Field tab|anchor/);
    await expect(panel.locator('[title*="Field tab"]')).toHaveCount(0);
  }
  await page.getByRole("tab", { name: /^Map/ }).click();
  await expect(page.locator("[data-field-map]").getByRole("img", { name: /^Field map: [1-9]\d* players/ })).toBeVisible();
  // The Game view is for watching, so a coach has it too.
  await page.getByRole("button", { name: /^Game view/ }).click();
  await expect(page.getByRole("region", { name: "Game view" }).locator("[data-zone]").first()).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  // Correcting who threw and caught each throw is getting the film ready too: a coach reads the throws.
  await page.getByRole("tab", { name: /^Throws/ }).click();
  const throwList = page.locator('[data-fold="throws"]');
  await expect(throwList.getByRole("listitem").first()).toBeVisible();
  await expect(throwList.getByRole("combobox")).toHaveCount(0);
  await expect(throwList.getByRole("button", { name: /\?$/ })).toHaveCount(0);
  // Goals: a coach reads them; finding and marking them is getting the film ready, an admin's work.
  await page.getByRole("tab", { name: /^Throws/ }).click();
  const goals = page.locator('[data-fold="goals"]');
  await expect(goals).toContainText("No goals marked in this film yet.");
  await expect(goals.getByRole("button")).toHaveCount(0);
  await page.getByRole("tab", { name: /^Stats/ }).click();
  await expect(page.locator('[data-fold="scoring"]')).toContainText("Goals show here once an admin marks them.");
  // The Team page: the admins are marked, and a coach cannot reset or remove one.
  await page.goto("/players");
  const admin = page.getByRole("listitem").filter({ hasText: "Admin" });
  await expect(page.getByRole("button", { name: "Make admin" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tracking helpers" })).toHaveCount(0);
  if ((await admin.count()) > 0) await expect(admin.getByRole("button", { name: "Reset password" })).toHaveCount(0);
  await checkPage(page, "coach-team");
  expect(refused).toEqual([]);
  expect(errors).toEqual([]);
});

test("an admin sees the app as a coach does, and goes back", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await expect(page.getByRole("tab", { name: /^Name/ })).toBeVisible();
  await pick(page, accountMenu(page), "View as coach");
  const banner = page.getByRole("status").filter({ hasText: "You are seeing Film Room as a coach sees it." });
  await expect(banner).toBeVisible();
  await expect(page.getByRole("tab", { name: /^Name/ })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^Map/ })).toBeVisible();
  await checkPage(page, "admin-as-coach");
  // It lasts across pages until the admin goes back.
  await page.goto("/");
  await expect(banner).toBeVisible();
  await banner.getByRole("button", { name: "Back to admin view" }).click();
  await expect(banner).toHaveCount(0);
  await accountMenu(page).click();
  await expect(page.getByRole("menuitem", { name: "View as coach" })).toBeVisible();
  await page.goto(`/films/${seed.filmId}`);
  await expect(page.getByRole("tab", { name: /^Name/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("an admin sees a player's page as the player does, without marking anything watched", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  await page.getByRole("link", { name: "View as player" }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/players/${seed.playerSlug}` && url.search === "?view=player");
  const banner = page.getByRole("status").filter({ hasText: /page as .* sees it\./ });
  await expect(banner).toBeVisible();
  await expect(page.getByText("Good cut", { exact: true })).toBeVisible();
  // Other tests add clips to this player, so the count is read, not assumed.
  const watched = page.locator("[data-watched]");
  await expect(watched).toHaveText(/^0 of \d+ watched$/);
  const before = await watched.textContent();
  await checkPage(page, "admin-as-player");
  await page.getByRole("button", { name: /^Play clip/ }).first().click();
  // The clip is playing (the line under the video names it), and still nothing counts as watched.
  await expect(page.getByText("Tap a clip to play it here.")).toHaveCount(0);
  await expect(watched).toHaveText(before!);
  await banner.getByRole("link", { name: "Back to your view" }).click();
  await expect(page.getByRole("link", { name: "View as player" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("edit roster and account pages", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/roster");
  await expect(page.getByRole("heading", { name: "Edit roster" })).toBeVisible();
  await checkPage(page, "roster");
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
  await expect(page.getByText("This is a development sign-in")).toBeVisible();
  await checkPage(page, "account");
  expect(errors).toEqual([]);
});

test("signed out: the sign-in page and an invite link that no longer works", async ({ page, context }) => {
  const errors = watchErrors(page);
  await context.clearCookies();
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in as the admin" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in as a coach" })).toBeVisible();
  await checkPage(page, "sign-in");
  await page.goto("/join/not-a-current-code");
  await expect(page.getByRole("heading", { name: "Join the team" })).toBeVisible();
  await expect(page.getByText("This invite link is not working any more. Ask your coach for the current one.")).toBeVisible();
  await checkPage(page, "join-old-link");
  expect(errors).toEqual([]);
});

test("an admin loads a game's stat log, lines it up with the film and removes it", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const panel = page.locator("[data-fold=stat-log]");
  await panel.evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await checkPage(page, "stat-log-empty");
  await panel.screenshot({ path: "test-results/e2e/shots/stat-log-empty-panel.png" });
  // A game logged with seven of the roster's first names, two points, the first with two throws.
  const { players } = (await (await page.request.get("/api/players")).json()) as { players: { name: string; team?: string | null }[] };
  const line = players.filter((p) => !p.team).slice(0, 7).map((p) => p.name.split(" ")[0]!);
  const cols = "Date/Time,Tournamemnt,Opponent,Point Elapsed Seconds,Line,Our Score - End of Point,Their Score - End of Point,Event Type,Action,Passer,Receiver,Defender,Hang Time (secs),Player 0,Player 1,Player 2,Player 3,Player 4,Player 5,Player 6,Elapsed Time (secs)";
  const row = (secs: number, o: string, ours: number, theirs: number, action: string, passer: string, receiver: string, t: number) =>
    `2026-10-10 10:59,Fall,Rivals,${secs},${o},${ours},${theirs},Offense,${action},${passer},${receiver},,,${line.join(",")},${t}`;
  const csv = [cols, row(20, "O", 1, 0, "Catch", line[0]!, line[1]!, 3), row(20, "O", 1, 0, "Goal", line[1]!, line[2]!, 6), row(15, "D", 1, 1, "Throwaway", line[3]!, "Anonymous", 40)].join("\n");
  await panel.getByLabel("Stats file").setInputFiles({ name: "stats.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(panel.getByRole("region", { name: "Names" })).toBeVisible();
  await expect(panel.getByLabel(`${line[0]} on the roster`)).not.toHaveValue("");
  await panel.getByRole("listitem").filter({ hasText: "1. 1-0" }).getByRole("button", { name: "Starts here" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "1. 1-0" }).getByRole("button", { name: /^0:00–/ })).toBeVisible();
  await checkPage(page, "stat-log-draft");
  await panel.screenshot({ path: "test-results/e2e/shots/stat-log-draft-panel.png" });
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByRole("heading", { name: /Stat log \(2026-10-10 vs Rivals \(Fall\), 1 of 2 points on the film\)/ })).toBeVisible();
  await expect(panel.getByRole("region", { name: "Not on the line" })).toBeVisible();
  await checkPage(page, "stat-log-saved");
  await panel.screenshot({ path: "test-results/e2e/shots/stat-log-saved-panel.png" });
  await panel.getByRole("button", { name: "Remove" }).click();
  await expect(panel.getByLabel("UltiAnalytics team link")).toBeVisible();
  expect(errors).toEqual([]);
});

test("an admin meets the team: the film's looks in groups, named a group at a time", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/films/${seed.filmId}`);
  await settle(page);
  await page.getByRole("tab", { name: /^Name/ }).click();
  const panel = page.locator("[data-fold=meet-team]");
  await panel.evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await panel.getByRole("spinbutton").fill("3");
  await panel.getByRole("button", { name: "Show the groups" }).click();
  const group = panel.getByRole("group", { name: "Group" });
  await expect(group.or(panel.getByText(/Nothing to group|Every group answered/))).toBeVisible();
  await panel.screenshot({ path: "test-results/e2e/shots/meet-team-empty-panel.png" });
  // The seed's tracking has no looks to group: a group as a film with looks gives one.
  const at = (trackId: number, firstT: number) => ({ trackId, firstT, lastT: firstT + 12 });
  await page.route(`**/api/films/${seed.filmId}/tracking/meet?groups=*`, (route) =>
    route.fulfill({ json: { runId: "r", groups: [[at(2, 1), at(3, 14), at(4, 30)], [at(5, 2)]] } }),
  );
  await panel.getByRole("button", { name: "Group again" }).click();
  await expect(group).toBeVisible();
  await expect(group.getByRole("button", { name: "Name 3" })).toBeDisabled();
  await group.getByLabel("Track 3 is them").uncheck();
  await group.getByLabel("Who most of them are").selectOption({ index: 1 });
  await expect(group.getByRole("button", { name: "Name 2" })).toBeEnabled();
  await checkPage(page, "meet-team");
  await panel.screenshot({ path: "test-results/e2e/shots/meet-team-panel.png" });
  await group.getByRole("button", { name: "Skip this group" }).click();
  await expect(panel.getByText(/group 2 of 2/)).toBeVisible();
  expect(errors).toEqual([]);
});

/** The last email the mock mailer "sent" to `to` about `subject`, once it has gone out (after the answer). */
async function mailTo(page: Page, to: string, subject: RegExp): Promise<string> {
  let text = "";
  await expect
    .poll(async () => {
      const res = await page.request.get("/api/auth/dev/mail");
      const mail = res.ok() ? ((await res.json()) as { to: string; subject: string; text: string }) : null;
      text = mail && mail.to === to && subject.test(mail.subject) ? mail.text : "";
      return text;
    })
    .not.toBe("");
  return text;
}

const tokenIn = (text: string, path: string) => new RegExp(`/${path}\\?token=([\\w.-]+)`).exec(text)![1]!;

test("forgot password: confirm an email, get a reset link, set a new password and sign in with it", async ({ page, context }) => {
  const errors = watchErrors(page);
  const username = `reset-${Date.now()}`;
  const firstEmail = `${username}@old.example.com`;
  const email = `${username}@example.com`;
  await context.clearCookies();

  // A new account with an email: it waits for an invite, and its email waits to be confirmed.
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill("first password");
  await page.getByLabel(/^Email/).fill(firstEmail);
  await checkPage(page, "sign-up-email");
  await page.getByRole("button", { name: "Create account", exact: true }).last().click();
  await expect(page).toHaveURL("/waiting");
  await checkPage(page, "waiting");
  const firstConfirm = tokenIn(await mailTo(page, firstEmail, /Confirm your email/), "verify-email");

  // On the account page the email is changed, with the account's password; the new one needs confirming.
  await page.goto("/account");
  await expect(page.getByText("Not confirmed yet: open the link we emailed to confirm it.")).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Your password", { exact: true }).fill("first password");
  await page.getByRole("button", { name: "Save email" }).click();
  await expect(page.getByRole("status")).toHaveText("We emailed a link to confirm it. Open it within a day.");
  await expect(page.getByRole("button", { name: "Send the link again" })).toBeVisible();
  await checkPage(page, "account-email-sent");

  const confirm = tokenIn(await mailTo(page, email, /Confirm your email/), "verify-email");
  await page.goto(`/verify-email?token=${firstConfirm}`);
  await expect(page.getByText("This link is for an email the account no longer uses.")).toBeVisible();
  await page.goto(`/verify-email?token=${confirm}`);
  await expect(page.getByText(`Use ${email} for password reset links?`)).toBeVisible();
  await checkPage(page, "verify-email");
  await page.getByRole("button", { name: "Confirm email" }).click();
  await expect(page.getByRole("status")).toHaveText(/Email confirmed/);
  await page.reload();
  await expect(page.getByText(`${email} is confirmed.`)).toBeVisible();

  await page.goto("/account");
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(email);
  await expect(page.getByText("Confirmed: a forgotten password can be reset by email.")).toBeVisible();
  await checkPage(page, "account-email");

  // Signed out, the account asks for a reset by its username.
  await context.clearCookies();
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL("/forgot-password");
  await checkPage(page, "forgot-password");
  await page.getByLabel("Username or email").fill(username);
  await page.getByRole("button", { name: "Send a reset link" }).click();
  await expect(page.getByRole("status")).toHaveText("If that account has a confirmed email, a reset link is on its way. It works for 30 minutes.");
  await checkPage(page, "forgot-password-sent");

  const reset = tokenIn(await mailTo(page, email, /Reset your Film Room password/), "reset-password");
  await page.goto(`/reset-password?token=${reset}`);
  await checkPage(page, "reset-password");
  await page.getByLabel("New password", { exact: true }).fill("second password");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByRole("status")).toHaveText(/Password changed/);
  await page.getByRole("link", { name: "Sign in" }).last().click();
  await expect(page).toHaveURL("/sign-in");

  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill("first password");
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page.getByRole("alert").filter({ hasText: "Wrong username or password" })).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill("second password");
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page).toHaveURL("/waiting");

  // The used link only offers a new one.
  await page.goto(`/reset-password?token=${reset}`);
  await expect(page.getByText("This link has expired or was already used.")).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);
  await checkPage(page, "reset-password-used");

  // The same pages in the light theme.
  await page.addInitScript(() => localStorage.setItem("film-room-theme", "light"));
  for (const [path, name] of [
    ["/account", "account-email"],
    [`/verify-email?token=${confirm}`, "verify-email-done"],
    [`/reset-password?token=${reset}`, "reset-password-used"],
  ] as const) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await checkPage(page, `${name}-light`);
  }
  await context.clearCookies();
  await page.goto("/forgot-password");
  await checkPage(page, "forgot-password-light");
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Create account" }).click();
  await checkPage(page, "sign-up-email-light");

  // Taking the email off: reset links stop, and the account page says how to add one.
  await page.getByRole("button", { name: "Sign in", exact: true }).first().click();
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password", { exact: true }).fill("second password");
  await page.getByRole("button", { name: "Sign in", exact: true }).last().click();
  await expect(page).toHaveURL("/waiting");
  await page.goto("/account");
  await page.getByLabel("Your password", { exact: true }).fill("second password");
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
  await expect(page.getByText("Add one to reset your password by email if you forget it. Nobody else sees it.")).toBeVisible();
  expect(errors).toEqual([]);
});
