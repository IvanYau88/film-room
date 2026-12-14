import { defineConfig, devices } from "@playwright/test";

// End-to-end smoke run (e2e/, README "End-to-end check"): seeds its own embedded database, starts `next dev`
// on it with development sign-in, mock LLM and tracking on, and drives the real pages in Chromium.
// PLAYWRIGHT_CHROME=/path/to/chrome uses an installed Chrome instead of Playwright's download.
const PORT = 3100;
const chrome = process.env.PLAYWRIGHT_CHROME;

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "test-results/e2e-report" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    // The coach's time zone, not the server's (UTC in CI): a date formatted on both sides then differs, which
    // is how a hydration mismatch shows up for real users.
    timezoneId: "America/Chicago",
    locale: "en-US",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, ...(chrome ? { launchOptions: { executablePath: chrome } } : {}) } }],
  webServer: {
    command: `npx tsx e2e/seed.ts && npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/sign-in`,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      PGLITE_DIR: ".data/e2e",
      LLM_PROVIDER: "mock",
      TRACKING_ENABLED: "true",
      // Turns the helper on, so the Team page shows its helper keys (seeded with a time on them).
      TRACKER_HELPER_TOKEN: "e2e-helper-token-only-for-the-local-test-run",
      AUTH_SECRET: "",
      // The mock mailer, whatever .env.local says: the run reads its emails and must never send real ones.
      EMAIL_PROVIDER: "mock",
      RESEND_API_KEY: "",
      APP_URL: `http://localhost:${PORT}`,
      DATABASE_URL: "",
      NEXT_TELEMETRY_DISABLED: "1",
      // The server in UTC, as on Vercel, and the browser in Chicago (`timezoneId` above).
      TZ: "UTC",
    },
  },
});
