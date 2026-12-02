import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// The pages a coach uses, signed in as the development coach on the seeded film (e2e/seed.ts). Each page must
// render with no console error (a hydration mismatch is one: it re-renders the page and drops the theme), keep
// the theme, and fit the window. Screenshots land in test-results/e2e/ for a look by eye.

const seed = JSON.parse(readFileSync(new URL(".seed.json", import.meta.url), "utf8")) as {
  filmId: string;
  playerSlug: string;
  twiceName: string;
  numberedName: string;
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

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
}

async function checkPage(page: Page, name: string) {
  await settle(page);
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  expect(theme, "the theme set before paint is still on <html> after hydration").toMatch(/^(light|dark)$/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "nothing wider than the window").toBeLessThanOrEqual(1);
  await page.screenshot({ path: `test-results/e2e/shots/${name}.png`, fullPage: true });
}

test.beforeEach(async ({ page, context }) => {
  await context.route(OFFSITE, (route) => route.abort());
  const res = await page.request.post("/api/auth/dev", { data: { as: "coach" } });
  expect(res.ok()).toBe(true);
});

test("film list", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Films" })).toBeVisible();
  // The title "11 9 practice" reads as a practice on Nov 9, not the day it was added.
  await expect(page.getByRole("link", { name: /Practice/ })).toContainText("9");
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
    const label = ((await tab.textContent()) ?? "").trim().split(/\s/)[0]!;
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await checkPage(page, `review-${label.toLowerCase()}`);
  }
  expect(errors).toEqual([]);
});

test("team page", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/players");
  await expect(page.getByRole("heading", { name: "Team", exact: true })).toBeVisible();
  await checkPage(page, "team");
  expect(errors).toEqual([]);
});

test("player page", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(`/players/${seed.playerSlug}`);
  await checkPage(page, "player");
  expect(errors).toEqual([]);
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
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Took the other-team mark off/ })).toBeVisible();
  expect(errors).toEqual([]);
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
