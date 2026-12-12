<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Film Room

Ultimate frisbee film review: Next.js App Router, Drizzle on Postgres (Supabase in production), a LangGraph voice agent, in-browser Whisper speech-to-text (Deepgram optional).
`README.md` has setup, env vars, Supabase and Vercel deploy steps; `.env.example` lists every variable.

- Checks: `npm run lint`, `npm run typecheck`, `npm test` (all must stay clean). Before committing, run the `verify` skill (`.claude/skills/verify`: the checks, `npm run e2e` on the real pages, a look at the screenshots) and the `REVIEW.md` items whose trigger matches the diff.
- Local dev needs no database or keys: leave `DATABASE_URL` unset (embedded PGlite in `.data/`) and set `LLM_PROVIDER=mock`.
- Schema lives in `src/db/schema.ts`, with its SQL in `drizzle/` (`npm run db:generate`; CI fails if it is stale).
  Migrations run before the new code is live, so never drop or rename what the running code uses in the same deploy (README "Database changes", `src/db/migrations.test.ts`).
  Row level security on every table (`src/db/rls.test.ts`) and no prepared statements (lint) are enforced; connection options live in `poolConfigFor` (`src/db/connect.ts`).
- Pure logic with colocated tests: `src/lib/` (clip ranges, roster matching, video clock, playback clock), `src/agent/` (graph, segmentation, commands), `src/summary/`, `src/voice/` (speech providers, Whisper chunking), `src/pen/` (stroke timing, freeze-frame replay, canvas drawing).
- Speech providers implement `SpeechProvider` (`src/voice/provider.ts`) and hand the hook final words already on the video clock; the agent never sees provider details. Whisper runs in a Web Worker behind the `WhisperEngine` interface, which tests fake.
- The agent graph is `src/agent/graph.ts`.
  The LLM is only reached through `LlmClient` (`src/llm/`), so tests pass a fake (lint refuses an SDK import elsewhere).
- Drafted clips are stored as `pending` and only count on player pages once the reviewer accepts them. Names the agent cannot resolve go in `clips.unresolved`; never guess them.
- Player tracking worker: `tracker/` (Python 3.12, its own uv project; `tracker/README.md`).
  It runs natively on Windows for the AMD GPU (`tracker/scripts/windows.sh` from WSL), or on Linux with an NVIDIA GPU (`tracker/scripts/cuda.sh`), and is never imported by the app.
  The tracking result schema lives in `src/tracking/schema.ts`; `npm run tracking:schema` regenerates the JSON Schemas in `tracker/src/film_room_tracker/schema/` (CI fails if they are stale).
  Tracker tests use a fake detector on synthetic videos; keep GPU and PyTorch out of the default test run.
  People who are off the field (bench, bags, another field) are tagged, never dropped: `src/film_room_tracker/field_filter.py` (ground brightness for night, plus box-only stray and crowd rules, tuned on one venue) sets an optional `off_field: {reason}` on the track in tracking v1.
  The app hides tagged tracks like a coach's "Not a player" (`TrackEnds.offField` seeds `hidden_tracks` on import) and lists them under Show hidden; `tracker retag RESULT_DIR` re-applies the box-only rules to a finished result with no video or GPU, and a new upload keeps the coach's names: as is for the same tracking, by box overlap for a newer one (`src/tracking/carry.ts`).
  A day profile must set `field.ground = false`; README "Off-field people".
- Team login (README "Team login"): username and password accounts in our own `accounts` table (scrypt, `src/auth/passwords.ts`), no email ever sent. An account joins through the coach's invite (player, then linked to a roster name on the Team page) or `COACH_SETUP_CODE` (coach); a coach may also be an admin (`accounts.admin`, README "Admins"), who alone does the tracking's work and chooses admins; role and session version are resolved per request in `src/auth/server.ts`, and anything not on the team sees only `/waiting`.
  Every API route starts with `coachOnly()` or `adminOnly()` (or tracking's `requireAdmin()`, or `requireCoach()` for what a coach sees of tracking, `requireSignedIn()` for the drawings read under "Pen layer", or `requireAccount()` for joining and changing your password) and every page with `coachPage()`/`pageViewer()`/`pageSignedIn()`; `src/app/access.test.ts` checks every route and page as signed out, not on the team, player, coach and admin, so a new one without its check fails there.
  Anything sent to a player goes through `loadPlayerPage`/`clipForPlayer`/`loadClipStrokes` (`src/auth/viewer.ts`); never send a player coach notes, transcripts, other players or tracking data, and never feed `coachNote` to the summary.
  Locally, with `AUTH_SECRET` unset, `/sign-in` also offers a development "sign in as" for the coach or any player.
- Tracking in the app is coach-only and off by default (`TRACKING_ENABLED`; `src/tracking/config.ts`, `server.ts`).
  Every tracking route calls `requireAdmin()` from `src/tracking/server.ts` first, except the reads a coach's review screen makes (frames, field, map, metrics, reading and drafting throws), which call `requireCoach()`; never read tracking data from a player-facing page, except `loadClipFollow` (`src/auth/viewer.ts`): a player's "Follow me" gets only their own named boxes for their own accepted clip (`GET /api/clips/[id]/follow`); the follow view itself is the YouTube embed scaled inside a clipped frame (`src/components/follow-frame.tsx`, `src/tracking/follow.ts`).
  Every import goes through `prepareRun` with a `TrackingSource` (`src/tracking/import.ts`). The hosted site gets runs by browser upload (`src/tracking/upload.ts`), staged one part per request because Vercel caps a request body at 4.5 MB; never send a whole run in one request. Label logic (time-ranged labels) is pure in `src/tracking/labels.ts`; break suggestions in `links.ts` (likelihood model, one player per track, "Name? A or B"; its numbers are `DEFAULT_LINKS`, fitted on the 45 s drone clip, and it needs `TrackEnds.lastVel`, recorded by `prepareRun`; with camera motion recorded, `prepareRun` also keeps each end's shot and camera chain, and `steadyStart` carries a new track's start into the old track's last frame through the drone's motion between them, never across a shot); the follow-crop camera in `src/tracking/follow.ts`; throws (disc flights to named players and draft clips) in `src/tracking/throws.ts`; goals in `goals.ts` (where a point ended in a goal, found from the next pull because the tracker cannot tell a catch from a drop; an admin marks each one and coaches read them, kept in `film_goals`; scored against the coach's goal times with `scripts/eval/goals-survey.ts`).
  The tracker follows each flight back to the release in the pixels (`tracker/src/film_room_tracker/release.py`) and ranks `thrower_candidates` (optional, additive `tracking-v1`); an admin picks one in the throws panel (`PUT .../tracking/throws`, kept in `tracking_runs.thrower_picks`), never applied automatically.
  Receivers are the closest box (often a defender); an admin sets the real one from the roster or marks it incomplete (`tracking_runs.receiver_picks`, same PUT).
  Names stay across the film through looks (README "Find all of Name", tracker README "Appearance"): the tracker writes each track's optional `appearance` (16 numbers of clothing colour and height, plus `first`/`last` for its ends) and chunk `thumbs`; `tracker looks` adds them to an older result on the CPU.
  The app compares looks only for `APPEARANCE_METHOD`, `REID_METHOD` and `REID_CLIP_METHOD` (`src/tracking/schema.ts`), each with its own link numbers (`linkParamsFor`), replaced by a retrained model's own (`pipeline.appearance.links`, fitted on a held-out film by `tracker reid-train --holdout`, which also refuses a model worse than `--baseline`); `links.ts` weighs them in every suggestion and for candidates after cuts or long gaps, and `src/tracking/find.ts` ranks one player's tracks jointly for "Find all".
  Both skip hidden tracks and the coach's "Not them" answers (`track_rejections`), and name nothing without the coach's click.
  A game's UltiAnalytics stat log (README "Stat log", `src/tracking/stat-log.ts`, `film_stat_logs`): the admin maps its names to the roster and its points to the film (by the names already given, never the log's times); its lines narrow every name list through `rejectionsWithLines` (`stat-log-load.ts`), which a new route that offers names must call too.
  Game film setup (`src/tracking/game-setup.ts`): the other team marked by the tracker's shirt groups, and sideline people hidden from the mapped field lines.
  A player is on one box at a time: the labels PUT moves or trims names (`exclusiveName`, `src/tracking/conflict-fix.ts`); old clashes are settled by looks (`proposeFix`, `.../tracking/conflicts` POST).
  Jersey numbers (README "Jersey numbers"): `players.number`, per-track number votes (`TrackEnds.jersey`, or `tracking_runs.jersey_votes` added after import, read through `withJersey`); `src/tracking/numbers.ts` turns them into "Find all" candidates, never names.
  "Meet the team" (`src/tracking/meet.ts`, `.../tracking/meet`) groups the film's looks for the coach to name a group at a time before naming point by point.
  "Name everyone here" (`proposeMoment` in `src/tracking/moment.ts` around `solveMoment` in `solver.ts`, `.../tracking/moment`) proposes one player per unnamed person at the busiest moment, by looks and roster numbers (`rosterNumber`), for the coach to confirm as a set; measure naming changes with `npm run naming:check` (`src/tracking/check.ts`: player-seconds named right at 5 clicks a point, wrong names, throws; the goal is the main team's naming, scored on the 10-21 practice against `scripts/naming-check.baseline-1021.json`, with other teams' game film (BBQ) against `scripts/naming-check.baseline.json`; a change that raises wrong names does not ship) and record failed approaches in `IMPOSSIBLE.md`.
- Field mapping (README "Field mapping"): coach-clicked anchors (`field_anchors`) give a frame-to-field homography, carried through a shot by the tracker's per-frame camera motion (`cam`, `pipeline.camera_motion`; `tracker/src/film_room_tracker/camera.py`) in `carryAnchors` (`src/tracking/field.ts`), never across a cut or a null `cam`; numbers in `src/tracking/field-metrics.ts`, loading in `field-load.ts`; a soccer-paint anchor stores its pitch size (`field_anchors.size`, typed or `measurePitch`); an anchor from traced paint (`traces`) stores the homography fitted by `fitAnchor` (`field-fit.ts`), which `carryAnchors` uses as is.
  Who is in play (`src/tracking/in-play.ts`, README "Who is in play"): per frame from the mapped feet, at most 14; the overlay (`offField` on boxes, `loadInPlay`), the field numbers (`onlyInPlay`) and "Name everyone here" (`offFieldTracks`, `loadOffField`) leave the sideline out, and unmapped frames count everyone.
  Venue matching (`tracker venue-match`, `venue.py`) uploads proposed anchors (`field_anchors.proposed`): they map nothing until the coach accepts them, so every field loader must leave them out (`loadFieldWindow` does). Anchors survive a new upload of the same video (`insertRun` copies them by video SHA-256).
- Track this film: the coach's request (`tracking_requests`, `src/app/api/films/[id]/tracking/request`) is worked by the helper `tracker agent` (`tracker/src/film_room_tracker/agent.py`) on the coach's PC, which only calls out to `/api/tracker-helper/*`.
  Those routes are opened by `TRACKER_HELPER_TOKEN` or an admin-made helper key (Team page, `helper_keys`, hash only) (`requireHelper` in `src/tracking/server.ts`), never a session, and open nothing else; new ones must be covered in `src/app/access.test.ts`.
  Results arrive through the same staged, checked path as the browser upload (`src/tracking/staging.ts`), and a request replaces a film's run only when it finishes (`finishTrackingRequest`).
  The helper never tracks on a CPU: it checks the GPU first and names the device in the job.
  It also works "field" requests (`tracking_requests.kind`, Fill in this film: venue matching on the CPU, proposals to `/api/tracker-helper/requests/[id]/field`), handed only to helpers whose claim lists `kinds`.
- Pen layer (README "Drawing on clips"): strokes belong to a clip (`clip_strokes`), points are fractions of the 16:9 player box and times are on the video clock.
  Clip lists never carry strokes; a screen loads a clip's strokes when it is played (`GET /api/clips/[id]/strokes`, `src/components/use-clip-strokes.ts`).
  That GET and the follow route above are the only team API routes a player may call; access goes through `loadClipStrokes` (`src/auth/viewer.ts`).
  The canvas sits over the YouTube iframe (`src/components/stroke-layer.tsx`) and reads the player every animation frame through `PlaybackClock`, since the embed reports time only about 4 times a second.
- Out of scope for v1 (planned follow-ups): video upload and export.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
