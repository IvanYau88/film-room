# Tracker invariants

What the tracker's code takes for granted, where that is relied on, and how far each rule was checked.
The tests are `tracker/tests/test_property_*.py`, run with the rest by `npm run tracker:test`.

"Proved" means checked for every case of the finite domain named, or by an argument written down here.
"Held over N cases" means no counterexample among N generated inputs, which is evidence and not a proof.
The inputs are the same every run; set `TRACKER_PROPERTY_SEED=1` to try others.
A COUNTEREXAMPLE test is a strict `xfail`: it starts failing the day the code is fixed, and the fix then drops the mark.
A failing property prints its case and the numpy generator that builds it again.

## The result files (`output.py`)

Relied on by the app's upload, which checks the same rules and refuses the whole result when one breaks (`src/tracking/schema.ts`), and by the player, which fetches chunks by time.

1. The chunks hold every frame once, in order, and the header's chunk list gives their numbers, times and box counts.
   Held over 10 results (windows starting anywhere, chunks of 1, 7, 10 and 60 s, with and without empty frames).
2. A frame is in the chunk that covers its time.
   Proved for chunks of a whole number of seconds, by this argument.
   The first chunk starts at a whole multiple `base` of the length, and no frame is earlier.
   A frame time `t` and `base` are both multiples of the spacing of floating point numbers at `t`, and `t - base` is no larger than `t`, so the subtraction is exact.
   Python's `//` rounds the true quotient down, so an exact difference lands in the right chunk.
   COUNTEREXAMPLE for a fraction of a second, see `test_chunks_of_a_fraction_of_a_second_hold_their_frames`: with 0.1 s chunks a frame at 0.3 s goes in the chunk that ends at 0.3 s.
   The length is 10 s by default and no command or request option changes it, so no real result is affected.
3. Frame times increase strictly after rounding to a millisecond.
   Proved by argument for frames more than 1 ms apart: rounding keeps order, and two times round to the same millisecond only when they are at most 1 ms apart.
   The app would refuse a result with two processed frames closer than that; nothing checks for it earlier.
4. A written box is inside the picture, whatever the detector gave.
   Held over 2,000 boxes, many of them hanging over an edge.
   Left plus width (and top plus height) can reach 1.0001, because the two are rounded apart; the app allows 0.001.
5. A track is on at most one box per frame, and every id in a frame or a flight is a track of the header.
   Held in every result the tests write (items 1, 14 and 15) and in the frames and flights of item 17.
   This is what makes a name the coach gives stick to one person at a time.

## Scene cuts (`scenes.py`)

Relied on by everything that follows a person or the disc: gaps are never bridged across a cut.

6. A pan is never a cut, and a jump in steady footage is one cut, on the frame that starts the new shot.
   Held over 150 pans and 150 jumps of flat grey pictures, getting brighter and getting darker.
   Real footage is not flat grey, so this checks the rule and not how well it finds real cuts.

## Tracks (`tracking.py`, `postprocess.py`, `crossings.py`, `shirts.py`, `field_filter.py`)

Relied on by each later step, and by the app through item 5.

7. The tracker gives each box in a frame its own id, or none, in the order the boxes came in.
   Held over 6 runs of 20 frames.
8. Joining broken tracks never puts one track in two places at once, never crosses a cut, and never loses a frame somebody was in.
   Held over 100 crowded films of one to three shots.
   A player boxed twice becomes one track, and two people side by side stay two: held over 200 cases each.
9. Filled-in boxes lie between the real ones on either side, at processed frames, and only in gaps under the limit.
   Held over 200 tracks.
   A gap of exactly the limit (1.0 s) is filled or not depending on how the difference of the two times rounds.
10. After the last step ids are 1 to N in order of appearance.
    Held over 100 films.
11. Cutting a track loses no box, and each side of a swap keeps its own looks and shirt samples.
    Held over 50 crossings and 50 shirt changes.
12. A player whose id swaps at every crossing is cut at every one.
    COUNTEREXAMPLE, see `test_a_player_who_swaps_twice_is_cut_twice`: `split_swaps` lists the crossings once, with the ids from before any cut, so what is left after the first cut is never looked at again.
    Its comment says the tail "is checked anew", and it is not.
    After a cut, no later swap involving either player is looked at, whoever it is with, and the wrong name is carried on from there.
    The test has the same two players swapping again, and each of them swapping with a third.
    Not fixed here: a fix changes the tracks of real films, which must be measured first (`npm run naming:check`).
13. Tagging somebody as off the field removes nobody, and doing it again changes nothing.
    Held over 20 crowds with each profile.
    A half-hidden player in the middle of a stack is not tagged: held over 40 stacks.

The tracker sets no limit on how many people it tracks.
Who is in play, and at most how many, is decided by the app (`src/tracking/in-play.ts`).

## Passes over a finished result (`look_stitch.py`, `retag.py`, `masks.py`)

Relied on by the coach's work, which the app moves to the new result by track id or by box.

14. After tracks are linked by looks, every throw and swap check names the joined track, no track that is gone is named, and only pieces of one person are joined.
    Held over 10 results whose looks are clear; how often real looks are clear is a measurement, not an invariant.
15. `tracker retag` changes only the tags, keeps ground tags, and a second run changes nothing.
    Held over 10 results.
16. No mask window reaches across a cut or is longer than the limit.
    Held over 150 films of one to four shots, and joining windows never crosses a cut over 300 more.
17. Moving boxes to other ids happens whole or not at all, never puts an id on two boxes of a frame, and throws and swap checks follow the boxes.
    Held over 100 films with up to four rounds of moves.
    Was broken for swap checks, which went on naming a track that was gone (`test_masks.py`).
    A check on a crossing where the masks changed who is who is dropped, because they answered it.

## The disc (`disc.py`, `release.py`)

Relied on by throw drafts, thrower suggestions and the stats counted from them.

18. A flight has every processed frame from its first to its last sighting once, in order, inside one shot, at a speed a disc flies.
    Held over 200 films full of noise.
19. At most three flights at once: a bigger burst is the camera moving, and all of it is dropped.
    Held over 100 bursts, with faint flights counted before they are dropped.
20. Throwers are at most three real tracks, best first, their shares adding to no more than one, and the first is the thrower.
    Held over 200 cases.
21. The disc is followed back and forward only along its own path, and frames are filled only near it.
    Held over 100 and 150 throws.

## Stopping and carrying on (`detcache.py`)

Relied on by every long run on a computer that sleeps, restarts or crashes.

22. A run stopped at any moment and started again gives the detections of a run that never stopped.
    Proved for one two-frame recording, cut at every byte of its file.
    That the rest of the result is then the same too is checked on one whole stopped run (`test_pipeline.py`), not proved.
23. Saved detections of another video, window or setting stop the run and are left as they were.
    Held over 15 changed settings.
24. A recording answers for the frame it is asked about, for any part of its window and any `detect_every`.
    Held over 30 recordings.

## Tiles (`tiling.py`)

Relied on by detection: a pixel in no tile is a person nobody can find.

25. Every pixel is in a tile, and tiles start no further apart than the overlap asks.
    Proved for every side from 1 to 6,144 px, the tile sizes 64, 384, 512, 576, 640 and 704, and overlaps of 0, 0.2, 0.25, 0.3 and 0.6.
26. A person seen in several tiles comes out as one box.
    Held over 60 pictures.

## Jobs, the GPU and money (`jobs/`, `gpu.py`, `config.py`)

Relied on by the service, which must never leave a job running, the GPU held or a bill growing.

27. Any state a job reports is reached through allowed steps, and never through a finished one.
    Proved for all 64 pairs of states.
28. A job always ends in a finished state, a process that started is cleaned up, and the job is in the cost log once.
    Held over 15 scripted jobs, some of which fail to start.
29. A job estimated over the cost cap never starts, and one that passes the cap is stopped at the next look.
    Held over the same 15 jobs.
    It can pass the cap by what the time between two looks costs.
30. The settings that limit something are real limits.
    Was broken: `TRACKER_MAX_USD_PER_JOB=nan` switched the cap off without a word, and a negative `TRACKER_RETENTION_DAYS` deleted jobs as soon as they finished.
    Such values are now refused when the service starts (`test_config.py`).
    `0` for the retention, the upload limit or the Ollama interval still means the default, not zero.
31. The cost log stays readable when a write is cut short.
    Proved for a two-line log, cut at every byte of its last line.
32. The GPU lease has at most one holder, only the live id releases it, and it runs out by itself.
    Proved for two holders taking, renewing, releasing and waiting in 5 s steps with a 10 s lease, over every state those steps reach, in one process.
    The states include a lease that ran out with its file still on disk, as when its holder died.
    That two processes cannot write at once rests on the lock file and is not covered here.
    No lease outlasts five minutes: held over 20 lengths, from negative to a billion seconds.
33. Past the gate the lease is free, Ollama has nothing loaded and the tracker holds the activity lock; while it waits it does not.
    Held over 25 runs of 4 frames, with the lease and Ollama changing in between and somebody taking the lease as the tracker takes the lock.
    This is for `exclusive` sharing with Ollama asked before every frame.
    By default Ollama is asked every 5 s, so a model loaded in between shares the GPU until the next look.

## Files and addresses (`api.py`, `config.py`, `agent.py`)

Relied on for safety: the service reads and writes files for whoever holds its token.

34. An upload is stored whole inside its job's own folder, or refused with nothing left behind.
    Held over 30 names and sizes around the limit.
    Was broken for a file named `..`, which gave a server error instead of being stored under a plain name (`test_api.py`).
35. Only a file inside the media folders can be tracked by path.
    Held over 200 paths made of `..`, `.` and folders with similar names; links to other folders are not covered.
36. The helper's token never crosses plain http to another computer.
    Held over 200 addresses.
37. A helper asks the site only for job kinds the site knows.
    Proved for every list of up to three kinds, known and unknown.

## Training and scoring (`finetune.py`, `reid.py`, `disc_label.py`, `disc_net.py`)

Relied on by every decision to change a model: a wrong rule here gives a better-looking number and no error.

38. No shot is both trained on and tested on.
    Held over 200 sets of films.
    A film of a single shot is split in time instead, which is weaker.
39. A box counts for one person at most, small people match more loosely than tall ones, and boxes on people nobody could judge change nothing.
    Held over 200, 200 and 150 frames.
40. The threshold chosen keeps within the false boxes allowed, or is 1.0 when none does.
    Held over 100 sets.
41. A guessed name never puts a player on two tracks at once, and never goes against the coach's "not them".
    Held over 100 films.
42. The mouse wheel turns the way it was turned, and the sign test is the share of coin flips as bad.
    Proved for all 65,536 turns, and for up to 12 changed tracks.

## Fixes with no property

These tracker fixes set no rule that generated inputs could check.

- `74cb99c`, `5d54faa`, `246136a`: which packages CI and the setup scripts install.
- `cab5f92`: memory used while training.
- `7534657`: the name of a model file.
- `1495130`: a folder made before writing into it; `test_reid.py` has the one case.
- `654f39f`: how a helper is started.
- `b8bed79`: finding a window in a file with no seek index has had a property test since `452f928`.
