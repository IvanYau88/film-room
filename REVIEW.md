# Review checklist

Things that broke before, or rules that are easy to break. Read the diff, then check only the items whose
trigger it matches (usually a handful). Each item says where it came from, so it can be dropped when the cause
goes away. Add an item when a bug gets past the checks; keep each one to a trigger, a check and a source.

## Risk

The highest row that matches sets the risk of the whole pull request.

| Risk | What it touches | Before it is approved |
|---|---|---|
| High | Sign-in and access (`src/auth/`, `src/app/api/auth/`), what players can see, the database (`src/db/`, `drizzle/`), secrets, `.github/`, `vercel.json`, new or updated dependencies | `/code-review` and `/security-review`; the approver reads the whole diff |
| Medium | Everything else that changes how the app or tracker behaves | `/code-review`; the approver tries it on the dev site |
| Low | Text, styling, docs, tests | `/code-review`; the approver reads the summary |

## Checks

| # | Trigger in the diff | Check | Source |
|---|---|---|---|
| 1 | A date, time, number or anything locale- or clock-dependent rendered by a component the server also renders (`toLocale*`, `Intl`, `new Date()`, `Date.now()`, `Math.random()`) | It renders the same on the server (UTC) and in the coach's browser (Chicago): fixed `timeZone`/locale, or `LocalTime` (`src/components/local-time.tsx`). A mismatch is a hydration error, which re-renders `<html>` and drops the theme. `npm run e2e` catches it on pages it visits. | PR #110: the Team page went light |
| 2 | A new `route.ts` or `page.tsx` | Its first line is the right check (`coachOnly`, `requireCoach`, `requireSignedIn`, `requireAccount`, `requireHelper`; `coachPage`, `pageViewer`, `pageSignedIn`). `src/app/access.test.ts` must cover it, and helper routes must be listed there. | AGENTS.md; PR #108 found `requests/[id]/field` missing from the helper list |
| 3 | Anything sent to a player (`src/auth/viewer.ts`, `/players/[slug]`, clip routes) | Goes through `loadPlayerPage`/`clipForPlayer`/`loadClipStrokes`/`loadClipFollow`. No coach notes, transcripts, other players or tracking data; `coachNote` never reaches the summary. | AGENTS.md |
| 4 | An upload or any request body that can grow (files, runs, proposals, exports sent back) | Stays under Vercel's 4.5 MB request cap: staged one part per request (`src/tracking/upload.ts`, `staging.ts`). | AGENTS.md |
| 5 | `src/db/schema.ts` | The SQL file and its `drizzle/meta/_journal.json` tag renamed to say what it does. (CI fails on SQL not regenerated, `rls.test.ts` on a table without RLS, lint on `.prepare()`.) | AGENTS.md (transaction pooler) |
| 6 | Code that reads `field_anchors` | Proposed anchors (`proposed`) map nothing: every loader leaves them out (`loadFieldWindow` does). | PR #99 |
| 7 | Anything drawn over the YouTube embed | Nothing before the video's first frame (`started` from `onTick`); per-frame drawing reads `PlaybackClock`, since the embed reports time only about 4 times a second. | PR #110: boxes floated over the poster image |
| 8 | Tracker code that seeks in a video (`video.py`, new readers) | Works on a file with no seek index: the helper's YouTube downloads can be MPEG-TS named `.mp4`, where a seek lands seconds late. Test with an MPEG-TS file (`tests/test_video.py`). | PR #109: Fill in this film found "no frame" at every anchor |
| 9 | `src/tracking/schema.ts` | New fields optional and additive within tracking v1. (CI fails on JSON Schemas not regenerated.) | AGENTS.md |
| 10 | Speeds, distances or anything per step in `field-metrics.ts`/`workload.ts` | Plausible on real film: top speeds under about 10 m/s. A track jumping onto another player shows up as a spike; drop such steps before smoothing. | 10/26 and 11/9: 7.5 and 8.9 m/s from track jumps |
| 11 | Tracker dependencies or CI (`pyproject.toml`, `uv.lock`, `.github/workflows/`) | CI installs with `--frozen`; `--locked` downloads AMD's Windows-only ROCm package and fails on GitHub's runners. Torch stays out of the default test run. | CI tracker job failures |
| 12 | The helper (`agent.py`) | GPU mode still checks and names the GPU. Only explicit --cpu mode uses the checksum-verified OpenCV detector. Field (`--kinds field`) jobs need no GPU. | AGENTS.md; PR #105 |
| 13 | Words the coach reads | Coach words, not internal ones: no track numbers, "homography", "anchored", raw ids or HTTP codes. Short labels with numbers and units do not wrap (`whitespace-nowrap`). | PRs #110, #111 |
| 14 | A new tab or panel | Added to `e2e/smoke.spec.ts` (and `e2e/seed.ts` if it needs data), so the smoke run visits it. A new page fails `src/app/smoke-coverage.test.ts` until it is. | Verification plan (`.claude/skills/verify`) |
| 15 | A database read that repeats (while a film plays, on a timer, on every render) or loads tracking frames | It reads only the time window and columns it needs, and the same data is not fetched again. Say in the pull request about how much one film review now reads. | PR #265: the review screen read 194 MB for a made-up 10-minute film; Supabase blocked the live site's database for data sent |
| 16 | `.github/workflows/` | The `check` job still runs lint, typecheck, tests and the generated-files check, and still reports on every pull request into `main`. A pull request runs its own copy of the workflow, so it could weaken the check that is meant to stop it. | `main` merges on `check` alone |
