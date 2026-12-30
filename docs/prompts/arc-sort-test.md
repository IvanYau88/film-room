Goal: find out if ARC-SORT (https://github.com/Athlitix/arcsort) follows players better than BoT-SORT, the tracker Film Room uses now, so coaches spend less time fixing broken or swapped tracks.

Work in https://github.com/IvanYau88/film-room on a new branch from `dev`, on this PC. Read `CLAUDE.md` and the "Tuning on the coach's names" and "Fair tests" sections first.

For each film you need the video, the tracking result the names were given on, and the names file:
- 10-21: `1021.webm`, `run1021`, `names-1021.json`
- 11-11: its video, `run1111`, `naming-11-11.json`
If any aren't on this PC, stop and give Ryan the exact list to ask Ivan for. Don't use the live site.

Run both trackers on the same saved player detections, with every other setting the same. Use ARC-SORT's `sportsmot` preset without its appearance model.

Keep ARC-SORT only if, on both films:
- switches go down and IDF1 goes up
- purity doesn't drop, and coverage drops by no more than 0.005
- a full run takes no more than 10% longer
If it fails on the first film, stop there and report.

It's finished when:
- a table shows those numbers and times for each tracker and film you ran
- you've checked at least 10 disagreements by eye across the films you ran, with times and which tracker was right
- you've said whether scoring on names given to BoT-SORT's tracks favors BoT-SORT
- the repo's checks pass, BoT-SORT is still the default, and a "don't keep" is logged in `IMPOSSIBLE.md`

Limits:
- Don't tune on these two films or change the player detector, because the test would no longer be fair.
- Work on copies, and leave the live site and the coaches' names alone.
- Keep names, video and pictures out of the repo and pull requests, because they're private. Use track numbers and times.
- Don't merge or push to `dev` or `main`. Ivan decides.

How you get there is up to you. End with "keep" or "don't keep", what you ran, and what you didn't check.
