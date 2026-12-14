# Labeling roadmap: toward a mostly named film

This is a plan for a teammate to pick up.
The end state: upload a practice, let the helper track it, and come back to a film that is mostly named, with a short list of tracks to check.
The repo's own goal stands (top of `IMPOSSIBLE.md`): for the main team, at least 90% of named player-seconds named right, at 5 or fewer clicks a point, with 2% or fewer wrong.

## Where we are

Measured by the naming check (`npm run naming:check`, README "Scoring the tracking" and "Fair tests"), the held-out films name about 18% to 35% of player time at 5 clicks a point, with wrong names kept low.
The 10-21 practice, the film no re-id model trains on, sits near 30% at that budget.
`IMPOSSIBLE.md` records every idea that did not move the check, with its numbers.

Nearly every dead end there fails for the same reason: teammates at practice wear the same shirts and appear 25 to 75 px tall, so nothing we measure from them tells them apart.
Look-model backbones, look margins, SAM masks at crossings, a sureness bar for picks, sure-and-maybe sets, attendance lists and ending names at likely swaps were all measured and did not pass.
An outside model (Gemini Decision 1) on the 64 px track strips scored 47.1% best-guess against the app's 67.1% (`docs/decision1-eval.md`).

So the plan is: first get evidence that tells teammates apart, then automate in steps that each pass a measured gate.
More automation on top of the same evidence only makes wrong names faster.

## Outside review of the 11-14 scrim

An outside AI review (GPT-6.3 Astra) labeled the 11-14 scrim offline and wrote no changes.
Its useful findings:

- Possible identity swaps inside named tracks, around track 1623 (23:48 to 24:09), track 353 and track 1228.
  These rest on one or two sampled frames each, so they are leads to check, not findings.
- 92 jersey number readings on that film, self-rated, most on the light-shirt side.
  The roster had no numbers entered for that team.
- 126 proposed name ranges, 103 of which need both a start and an end, which the app cannot save today.

Its roadmap mostly describes features that already exist (Find all, Meet the team, Name everyone here, Crossings, Swap here, Same name on two boxes, off-field hiding, stat-log lines, cross-film re-id).
Its proposal to name automatically above a confidence bar conflicts with `CLAUDE.md` ("nothing is named, picked or mapped without the coach's click") and with the sureness results in `IMPOSSIBLE.md`.
Its targets (90% coverage, 98% precision, under 5 minutes per film) are not backed by measurements.

## Stage 0: measure identity, not only names

Today the check scores names against the coach's names, but it cannot count identity switches inside a track (tracker README says the same).

Work:
- Build a small hand-checked identity answer key on the two held-out films (10-21 and 11-11): for a few shots, who each box is, frame by frame through crossings.
- Store it beside the existing naming exports, and add switch counts and IDF1 to the naming check's report.
- Check the outside review's 11-14 conflicts in the existing Crossings and Check names lists first, and record how many the app already flags.

Gate: none.
Every later stage is judged against this key and the naming check.

## Stage 1: make today's labeling quicker

Work:
- Name a stretch with both ends at once.
  The labels endpoint takes only `track`, `from` and `until` (`src/app/api/films/[id]/tracking/labels/route.ts`), while `planLabel` in `src/tracking/labels.ts` already handles any range.
  Add a range scope and a UI that sets start and end together, so fixing a swap and back is two clicks.
- Make the swap pass routine: after naming a shot, offer Crossings and Same name on two boxes for that shot instead of leaving them to be found.
- Show three views of a long track (start, middle, end) before a whole-track name is confirmed.

Gate: admin minutes and clicks per film fall on the held-out films, and wrong names do not rise in the naming check.

## Stage 2: better evidence (the real unlock)

Partly off the computer:
- Numbered pinnies at practice, large and high-contrast, front and back.
- Each point recorded as one continuous shot, since most identity breaks on 10-21 happen at scene cuts (tracker README, "Masks at crossings").
- 4K source, and a steady, slightly side-on drone position so numbers face the camera.

In code:
- Read jersey numbers inside the tracker from full-resolution frames, not from thumbnails.
  Today number reads come from a separate reader file (README "Jersey numbers").
- Split a track where its number reads change from one roster number to another.
- For tracks the app is unsure of only, test full-resolution crops with a number reader or a vision model, scored on the answer key.
  `IMPOSSIBLE.md` notes drone numbers are often too small to read, so this may not pay off.

Gate: on a new numbered practice, wrong names stay at or below today's rate and named coverage at 5 clicks a point rises clearly above the current range.

## Stage 3: learn from every practice

Only once Stage 2 passes:
- Retrain the re-id model on human-confirmed names only, kept apart from automatic and AI-reviewed ones, so it does not learn its own mistakes.
- Keep per-player profiles across films: numbers, outfits and confirmed looks.

Gate: each new practice needs measurably fewer clicks than the one before.

## Stage 4: near-autonomous

Only once Stages 2 and 3 pass:
- Background processing after upload: track, read numbers, and draft every name the app is sure of.
- One-click acceptance of sure drafts, with an audit trail of who or what made each change and an undo per batch.
- Naming with no click at all only if a held-out film shows about 98% precision, and only as a deliberate change to the rule in `CLAUDE.md`.
- An AI reviewer for the leftovers only if it beats the app on the answer key, at an acceptable cost per film.

## What not to do

- Name automatically without a click before Stage 4's evidence exists.
- Put an AI agent in production as a supervisor, or let one use a person's admin login.
- Build an attendance screen, make Find all the first step, or train more look-model backbones on the same evidence: each was measured in `IMPOSSIBLE.md`.
- Adopt targets that the naming check has not measured.

## How to judge any change

- Run the fair test (README "Fair tests", `scripts/naming-fair.ts`) on both held-out films.
- A change ships only if named coverage rises without wrong names rising.
- Log anything that fails in `IMPOSSIBLE.md` with its numbers, so it can be rerun when the evidence changes.
