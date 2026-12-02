---
name: verify
description: Run before committing any Film Room change. Proves the change works by running it, not only by unit tests - the checks, the end-to-end smoke run on the real pages, and a look at the screenshots of every screen the change touches.
---

# Verify a Film Room change

Unit tests pass while pages break (a hydration error that dropped the theme, a label wrapping onto two lines).
Run the change the way the coach will, and read `REVIEW.md` for the checks the diff triggers.

## 1. Checks (always)

```bash
npx tsc --noEmit && npx eslint . && npx vitest run
```

Tracker changes also: `cd tracker && .venv/bin/ruff check && .venv/bin/ruff format --check && .venv/bin/pytest -q`
(or `npm run tracker:lint && npm run tracker:test`).

## 2. End-to-end smoke run (any change under `src/`)

```bash
npm run e2e
```

It seeds its own database (`e2e/seed.ts` into `.data/e2e`), starts `next dev` on port 3100 with development
sign-in, and drives the film list, the review screen and every tab, the Team page and a player page in Chromium,
with the browser in Chicago time and the server in UTC. A page fails on any console error (hydration mismatches
included), a missing `data-theme`, or anything wider than the window.

- Playwright's own Chromium download is blocked in some sandboxes: point it at an installed Chrome with
  `PLAYWRIGHT_CHROME=/usr/bin/google-chrome npm run e2e`.
- The run cannot share a machine with another `next dev` in this folder; stop it first.

## 3. Look at the screenshots

`test-results/e2e/shots/*.png` holds every page and tab. Open the ones for the screens the change touches and
check them by eye: text wrapping, overlap, empty states, the dark theme. In CI they are the `e2e` artifact.

A new screen or tab: add it to `e2e/smoke.spec.ts` (and anything it needs to `e2e/seed.ts`) so it is checked
from now on.

## 4. After merging: the live site

Once the deploy finishes (about 4 to 5 minutes), open the changed screen on https://film-room-six.vercel.app in
a browser, check the console for errors, and look at it.

## When something keeps failing

Fix and rerun. After three rounds on the same failure, stop and tell the user what fails and what was tried,
rather than loosening the check.
