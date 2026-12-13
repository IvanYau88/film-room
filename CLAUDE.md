# Film Room

Ultimate frisbee film review: Next.js App Router, Drizzle on Postgres, a Python GPU tracker in `tracker/`.
This Next.js is newer than your training data: read `node_modules/next/dist/docs/` before using an API.
Background for each area is in `AGENTS.md` and `README.md`; read the section for what you touch.

## Verify every change

1. `npm run lint && npm run typecheck && npm test` must be clean, with no new suppressions.
2. Any change under `src/`: `npm run e2e` (set `PLAYWRIGHT_CHROME` to an installed Chrome if Playwright has none).
3. Open `test-results/e2e/shots/*.png` for every screen you touched: wrapping, overlap, empty states, dark theme.
4. A new screen, tab or panel gets a visit in `e2e/smoke.spec.ts`.
5. Naming or tracking logic: `npm run naming:check`; more wrong names does not ship.
   Log dead ends in `IMPOSSIBLE.md`.
6. After merge, open the changed screen on the live site and read the console.
7. Local dev needs no keys: leave `DATABASE_URL` unset and set `LLM_PROVIDER=mock`.

## Judgment a linter cannot make

- A player sees only their own accepted clips: never coach notes, transcripts, other players or tracking data.
- The app proposes and the coach decides: nothing is named, picked or mapped without the coach's click.
- Words on screen are the coach's words: no track ids, "homography", raw errors or HTTP codes.
- Check numbers against real film, not just tests: a top speed over about 10 m/s is a tracking jump.
- Migrations run before the new code is live: never drop or rename what the running code uses in the same deploy.
- If a fix needs a timer, a retry or a comment defending a workaround, find the event or state you are missing.
- Comments say why, never what.
- After three failed rounds on the same check, stop and report; never loosen the check.
- A test is fair before it decides anything (README "Fair tests"): held-out film first, no answers the app would not have yet, both scorings, the conditions the idea needs, more than one film or game.
