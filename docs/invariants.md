# Invariants

What the code takes for granted but no test asserted, each tried against generated, adversarial inputs.
The tests are the `*.invariants.test.ts` files beside each module, run with the rest by `npx vitest run`.
A COUNTEREXAMPLE test is marked `it.fails`, with the smallest input that breaks it in a comment above it.
It keeps the suite green while the code is as it is, and starts failing ("expected to fail" no longer holds) the day the code is fixed; the fix then drops `.fails`.
"Was a counterexample" marks one that has been fixed: the same test now holds.
"Proved" means checked exhaustively over the finite domain named.
"Held" means no counterexample in the stated number of random cases per run (fast-check, a new seed each run).
Generators lean on the edges: empty lists, single frames, equal timestamps, touching and overlapping ranges, ids that collide, cuts exactly on frame times, huge and impossible log weights.
Where a counterexample test is a property, its generator was also checked to find a counterexample on its own, without the minimal example it is seeded with.

## Who is in play (`src/tracking/in-play.ts`)

Relied on by every field route through `windowInPlay` (Stats tab, Map, Game view, Tactics, cuts, throws) and by "Name everyone here" (`offFieldTracks`).

1. One answer per frame, and null exactly where the frame has no mapping or its anchor's field is unknown.
   Held over 150 films per run.
2. Only people detected in that frame, never a hidden track, never more than `maxOnField` (2, 4, 8 or 14).
   Held over 150 films per run, with and without shirts.
3. Trimming happens only above the cap; then, without shirts, named players are kept first (as many as fit), and with shirts each team keeps at most half the places.
   Held over 150 films per run.
   An odd `maxOnField` would let each side keep one more than half; no caller passes one.
4. The answer does not depend on the order of the detections in a frame.
   Held over 100 films per run.
5. At most seven of one team in play when shirts are known, as the module promises ("7 a side").
   COUNTEREXAMPLE, see `in-play.invariants.test.ts`: the per-side cap applies only when more than 14 are in play in all, so 8 of team A and none of team B are all in play, while the same 8 next to a full other side are cut to 7.

## Carrying anchors through a shot (`src/tracking/field.ts`)

Relied on by every number read on the field: `loadFieldWindow` maps every frame with `carryAnchors`, and "Hide area" follows the drag with it.

6. A frame is mapped only from an anchor in its own drone flight ("a chain never crosses a scene cut").
   Held over 300 films per run in `field.invariants.test.ts`, and with "Hide area" in `area-hide.property.test.ts`.
   Was a counterexample: a stretch took any anchor within `slack` (at least 0.2 s) of its ends, wherever the cut was, so an anchor on the first frames of a flight also mapped the flight before it, and one on the last frames the flight after.
7. One mapping (or null) per frame, never carried past the carry limit.
   Held over 300 films per run.
8. In a still shot with one anchor, every frame within the limit has the anchor's own mapping.
   Held over 200 films per run.
9. Blending a mapping with itself gives that mapping, and blending two that differ by a shift lands each ground point between them at the share the carry times give.
   Held over 200 cases each per run.
10. A point of the frame taken to the field and back lands where it was (to 1e-9), inverting twice gives the mapping back, and `solveHomography` finds the mapping again from the frame's corners.
    Held over 500 drone-like mappings each per run (any turn, 20 to 200 m across, tilted, the frame in front of the camera).

## Distance and speed (`src/tracking/field-metrics.ts`)

Relied on by the Stats tab (`fieldMetrics`) and the Game view's player cards (`cardRuns`).

11. No top speed above `MAX_SPEED_MS`, no negative distance, no more distance than `MAX_SPEED_MS` times the seconds counted, no more counted seconds than the path spans.
    Held over 400 paths per run (up to 150 samples, equal timestamps, gaps, jumps of 40 m).
    For an empty path `jumps` is -1; no caller passes one.
12. The playback readings add up to the totals: the cards end where the Stats tab is.
    Held over 300 paths per run.
13. The numbers do not depend on where the field's origin is or which way round it is (anchors clicked from either end or sideline).
    Held over 300 paths per run.
14. Two stretches with a gap of 1.3 s or more between them read the sum of their numbers (distance, seconds, top speed, fast runs), plus one jump when the step across the gap is faster than anyone runs.
    Held over 300 pairs per run.
15. The distance is the sum of theirs with any gap longer than `MAX_STEP_GAP_SEC` (0.6 s): "no distance is counted across them".
    Held over 300 pairs per run, with gaps of 0.601 to 1.3 s.
    Was a counterexample: the median of 5 in `smoothPath` reached 1.2 s, across a gap of 0.6 to 1.2 s, and counted part of the unseen step across it (up to 6 m over 20,000 random pairs).
16. Where the ground is too coarse, no speed and no fast run is read, and every counted second is coarse.
    Held over 200 paths per run.
17. Smoothing keeps every sample's time and a standing player where they stand.
    Held over 200 paths per run.
18. `hullArea` is the convex hull's area.
    Proved for every set of points on a 4 x 4 lattice (all 65,536 sets) against an independent gift wrap; held over 500 random sets for order and repeated points.
19. Field control shares the whole field between the two teams, or is null when a team is missing.
    Held over 60 line-ups per run.

## Names over time (`src/tracking/labels.ts`, `conflict-fix.ts`, `conflicts.ts`)

Relied on by every name shown or counted: `labelAt` takes the first name it finds, so two names at once on a track would make the answer depend on storage order.

20. After any series of edits each track has at most one name at any moment (names may touch at an instant), and none ends before it starts.
    Held over 400 series of up to 30 edits per run, on a 0.01 s grid with zero-length and off-grid ranges.
21. Making the same edit twice gives the same names as making it once.
    Held over 400 cases per run.
22. An edit changes nothing outside its range but slivers under 0.05 s next to it.
    Held over 400 cases per run.
23. The label route (`exclusiveName`, its clears, then the name) never leaves the player on a second visible box while the new name runs, and never names more than was asked.
    Held over 400 cases per run, hidden tracks included.
24. `nameConflicts` reports every stretch of 0.5 s or more where a player is on two visible boxes, each pair once, and nothing that is not one.
    Held over 500 label sets per run.

## Moving the coach's work to a new tracking (`src/tracking/carry.ts`, `moveCoachWork` in `src/db/repo.ts`)

The sharpest test: a re-track that found exactly the same boxes under new track ids.
README: "names, 'Not them' answers and the coach's 'Not a player' and opponent marks move by where the boxes overlap".

25. A box never gets a different player's name than the coach gave it.
    Held over 400 re-tracks per run.
26. With the same boxes, hidden marks and "Not them" answers move to the same box.
    Held over 300 re-tracks per run.
27. Exactly the coach's names come back, on no more boxes and no fewer (names on fewer than 3 boxes aside).
    COUNTEREXAMPLE, see `carry.invariants.test.ts`: a new track is named whole when one player covers 80% of it, so the stretch the coach left unnamed after "Swap here" (often the defender the track jumped to) gets our player's name.
28. Only names that carried to no box are reported as left out.
    COUNTEREXAMPLE, see `carry.invariants.test.ts`: a name carried as part of a longer run of the same player (as `planLabel` leaves after renaming part of a track to the same player) is reported as "left out, so check those players".
29. A name the coach gave is never left on a track the move marks as the other team or hides, unless the coach's own track had that mark.
    COUNTEREXAMPLE, see `carry.invariants.test.ts` and, through the real import, `src/db/repo.invariants.test.ts`: when the new tracking swaps two people at a crossing, two old tracks can each have most of their boxes on one new track, which then takes one person's opponent (or "Not a player") mark and the other's name.
    The named player's stretch is then dropped from names (`notToName`) and counted for the other team in the field numbers (`trackTeams`).
30. A track the tracker tagged as off the field, which the coach restored and named, stays visible after the move.
    COUNTEREXAMPLE, see `src/db/repo.invariants.test.ts`: only the coach's own "Not a player" marks move; the restore is not remembered, so when the new tracking tags the same box again its name is hidden with it.

## Suggestions and the point solver (`src/tracking/links.ts`, `solver.ts`)

Relied on by the break suggestions, "Find all", "Name everyone here" and the naming queue.

31. One track's posterior is a probability distribution, whatever the log weights (huge, tiny or impossible).
    Held over 500 sets of queries per run.
32. Jointly weighed posteriors are a distribution for each track.
    Held over 500 sets of queries per run.
33. Two boxes on screen together never share more than all of a player between them.
    COUNTEREXAMPLE, see `links.invariants.test.ts`: a far option below `minRunnerUp` does not join its query to the others with that player, and can still grow to 0.976 in its own cluster, next to 0.99999 on the other box (1.976 in all).
34. `suggestLabels` never offers one player alone and for sure on two boxes on screen together.
    COUNTEREXAMPLE, see `links.invariants.test.ts`: the gap in 33 reached from real tracks; tracks 3 and 5 are both offered p1, sure, from 18.5 s to 30 s.
35. `assign` returns a matching of the best total, using only positive weights.
    Proved for every matrix from 0 x 0 to 3 x 3 over {not allowed, 0, 1, 3} (all 270,763); the existing random check covers up to 6 x 6 with any weights.
36. A set from `solveMoment` gives each box a different player, never a player turned down for that box or named on another box over it, and only above the odds asked.
    Held over 500 moments per run.

## "Find all" (`src/tracking/find.ts`)

37. What "Accept all" takes (likely and not conflicting) is a set the accept route (`acceptProblem`) lets through.
    COUNTEREXAMPLE, see `find.invariants.test.ts`: the list never checks candidates against the player's own names, so a track reading the player's number while they are named on another box, or one starting less than 0.5 s before their name elsewhere ends, makes "Accept all" fail with "Tracks 1 and 2 are on screen at the same time" and name nobody.
38. The list never holds a named track, holds each track once, scores in 0 to 1, and a conflict points at a listed track.
    Held over 300 films per run.
39. Any set `acceptProblem` lets through, named whole, leaves the player on one box at a time.
    Held over 300 films per run.

## Throws (`src/tracking/throws.ts`)

Relied on by the Throws panel, the stat log and the drafted throw clips.

40. A throw carries only names the coach gave (a track's name at the release or the catch, or a pick from the roster), never a hidden track, a pick only when it is still a candidate, and the next throw's thrower never as the receiver.
    Held over 500 sets of flights per run.
41. A drafted throw clip names only the throw's own named players, starts at 0 or later and ends inside the film.
    A throw the video does not show drafts nothing.
    Held over 300 sets of flights per run.
42. A drafted throw clip never ends before it starts.
    Held over 300 sets of flights per run.
    Was a counterexample: the draft did not go through `clampRange`, and a throw outside the YouTube video (a tracked file longer than the upload) gave 68 s to 60 s on a 60 s video.
43. The disc drawn during a flight is on its path, between the flight's points.
    Held over 300 cases per run.

## Goals (`src/tracking/goals.ts`)

44. The Goals panel's windows cover the tracked span, each at most `size` long, neighbours overlapping by `overlap`, so no throw shorter than the overlap is cut.
    Proved for whole-second spans starting 0 to 12 s and ending up to 40 s, every size from 1 to 12 and every overlap below it (35,490 cases); held over 2,000 spans of any length with the panel's own sizes.
    A size not above the overlap never ends; the panel always passes 300 and 15.
45. Every window is one the field throws route accepts (at most 300 s).
    Held over 2,000 spans per run, and through the route for one film in `src/app/api/films/routes.invariants.test.ts`.
    Was a counterexample: from a start that is not a whole second, (start + 300) - start can come out above 300 in floating point, and the route answered 400.
    Windows now end on whole seconds, and the routes (`secondsWindow`) let a rounding error through, as the Workload, Tactics, Cuts and Crossings panels ask for 300 s from any start too.
46. Goal stretches come in film order, each runs forward, its likely throw is a caught one inside it, a cut stretch ends on a cut, and a mark within `GOAL_MATCH_SEC` answers it.
    Held over 500 games per run.
47. A prefilled goal never has the scorer assist themselves, and its scorer caught a throw ending within 2 s of the mark.
    Held over 500 games per run.

## Imported runs (`src/tracking/import.ts`, `schema.ts`)

48. Read back chunk by chunk in index order, a run's frames are in strictly increasing time, and each track's first and last time are right.
    Proved for chunk windows that follow one another, on a 2.5 s grid of starts with the real fixture.
    COUNTEREXAMPLE (input validation), see `import.invariants.test.ts`: nothing checks that the windows follow one another, so overlapping or backwards windows import with frames going back in time.
    The tracker never writes such windows (`write_result` cuts contiguous ones); only a hand-made or damaged upload has them.

## The two clocks (`src/tracking/schema.ts`)

49. File time to YouTube time and back comes back to within a few units of rounding.
    Held over 2,000 cases per run.
50. A moment on a cut stays in the shot it starts after the trip to the page and back.
    Held over 500 cases per run, and through the hide-area route for one film in `src/app/api/films/routes.invariants.test.ts`.
    Was a counterexample: a cut at 1 s with the offset at 3.1 s came back at 0.9999999999999996 s, so a drag on the first frame of a flight also hid a player in the flight before.
    `toFileTime` now rounds to the microsecond; anchors saved before that are rounded as they are read (`listFieldAnchors`).

## Overlay (`src/tracking/overlay.ts`)

51. Built overlay frames never show a hidden track, never a suggestion on a named box or an opponent, and mark off the field exactly the boxes not in play.
    Held over 300 scenes per run.
52. Packed for the wire and unpacked, every box comes back as it was (to a fifth of a pixel), outlines only when asked.
    Held over 300 scenes per run.
53. Boxes drawn between two frames stay between the two boxes, and on a frame are that frame's.
    Held over 300 scenes per run.

## Clips (`src/lib/clip-range.ts`)

Relied on by the clip routes, the voice drafts and the throw drafts, which save every range through `clampRange`.

54. A saved range starts at 0 or later, never ends before it starts and stays inside the film to the hundredth.
    Held over 2,000 cases per run, times before 0 included.
55. It is at least 3 s long when the film is, and saving it again gives the same range.
    Held over 3,000 cases per run, about half of them within 1 ms of 3 s long and starting on a half hundredth in the first 2 s, where the old rounding broke, and proved for every start on a 1 ms grid up to 8,000 s, for a clip marked at one instant and one exactly 3 s long.
    Was a counterexample the first generator never reached: each end was rounded after the length was checked, so 1.515 to 4.515 s came back 2.99 s long.

## Signing in (`src/auth/session.ts`, `viewer.ts`, `passwords.ts`, `src/tracking/helper-auth.ts`)

56. A session token reads back as exactly its subject under its own secret until it expires, and as nobody after or under another secret.
    Held over 300 cases each per run.
57. Any one character changed, added or taken out makes a token nobody, never someone else.
    Held over 1,000 edits per run.
58. Moving an account's session version on (either way) ends its sessions; development sign-ins count only while they are on.
    Held over 300 cases per run.
59. A password verifies against its own hash, and a changed one does not.
    Held over 40 passwords per run, for well-formed text.
    Two passwords that differ only in lone surrogates (never typed; only a JSON escape sends one) verify alike, as the UTF-8 encoding scrypt reads turns each into U+FFFD.
60. The helper routes let in exactly the configured token, however the header is spaced or cased, and nothing with extra text after it.
    Held over 1,000 headers per run; 200 new helper keys are all distinct, by key and by stored hash.
