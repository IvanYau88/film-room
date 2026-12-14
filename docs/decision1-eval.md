# Gemini Decision 1 for naming tracks: evaluation

Decision (2026-12-11): do not add Gemini Decision 1 to naming.
It is worse than the app's own field check and look model on both questions it was asked, and it does not help on the tracks the app cannot name.
The dead end is logged in `IMPOSSIBLE.md`.

## Setup

Script: `scripts/eval/decision1-labels.ts`, read-only against the live database.
Film: 11-11 practice, 2,087 tracks, 2,086 with a picture strip.
Sample: 200 tracks, `--seed 1`: 60 the coach marked "Not a player" and 140 named to one of 19 players.
Truth: the coach's own names and "Not a player" marks.
Each request held 20 strips: one reference strip per player (their longest named track, sent as `player_01` and so on, never a name) and the strip to judge.
Two questions per request: "is this a player on the field" (yes or no) and "which player is this" (one of the 19, or none of these).
The app's answers on the same tracks: the field check from the coach's field anchors, and the look model with the judged track's own names taken away.

To rerun the scores from the saved answers, with nothing sent:

```bash
npx tsx --env-file=.env.local scripts/eval/decision1-labels.ts --film "11 11"
```

The saved answers and `results.json` are in `.data/decision1/<run id>/`, which git ignores.

## Is this a player on the field

| | Right overall | Of its "Not a player" calls, right | Coach's "Not a player" marks found |
|---|---|---|---|
| App's field check | 95.5% | 93.2% | 91.7% |
| Gemini | 86.0% | 77.6% | 75.0% |

Gemini at each confidence threshold:

| Confidence at least | Tracks answered | Right | "Not a player" calls right | Coach's marks found |
|---|---|---|---|---|
| 0.5 | 100.0% | 86.0% | 77.6% | 75.0% |
| 0.7 | 56.5% | 97.3% | 100.0% | 26.7% |
| 0.8 | 30.0% | 98.3% | 100.0% | 6.7% |
| 0.9 | 3.0% | 100.0% | none | 0.0% |

When Gemini is confident, its "Not a player" calls are right, but it is confident about too few to matter.

## Which player is this

Best guess right, on the 140 named tracks: Gemini 47.1%, app 67.1%.

| Confidence at least | Gemini answers | Gemini right | App answers | App right | Gemini names a "Not a player" track |
|---|---|---|---|---|---|
| 0.5 | 46.4% | 61.5% | 68.6% | 97.9% | 28.3% |
| 0.7 | 30.0% | 71.4% | 65.0% | 98.9% | 13.3% |
| 0.8 | 23.6% | 81.8% | 64.3% | 100.0% | 11.7% |
| 0.9 | 13.6% | 89.5% | 62.1% | 100.0% | 3.3% |

Clicks saved per named track, by the replay's click model (a right suggestion saves one click, a wrong one costs a "Not them"):

| Confidence at least | Gemini | App |
|---|---|---|
| 0.5 | 0.11 | 0.66 |
| 0.7 | 0.13 | 0.64 |
| 0.8 | 0.15 | 0.64 |
| 0.9 | 0.11 | 0.62 |

## Where the app has no confident pick

Could Gemini fill the gap the app leaves?
These are only the named tracks where the app gives no pick at that confidence, scored from the saved answers with nothing sent.

| Confidence at least | Tracks without an app pick | Gemini answers confidently | Of those, right |
|---|---|---|---|
| 0.5 | 44 | 20 (45.5%) | 12 (60.0%) |
| 0.7 | 49 | 15 (30.6%) | 9 (60.0%) |
| 0.8 | 50 | 12 (24.0%) | 7 (58.3%) |
| 0.9 | 53 | 6 (11.3%) | 4 (66.7%) |

At 0.8, Gemini would offer 12 names on these 50 tracks, 7 right and 5 wrong.
By the click model that saves 7 clicks and costs 5, a net of 2 clicks over 50 tracks.
That is not worth a second system.

## Cost and speed

Each request was about 11,550 input tokens, nearly all of it pictures.
Median answer time was 0.9 s, the slowest 4.7 s.
A whole film (2,086 strips) would cost about $2.40 on a paid key, or take about 9 hours on the free tier's 50,000 tokens a minute.

## Caveat

The coach's labels were made with the app's suggestions on screen, so some agree with the app by construction.
That flatters the app somewhat, but the gaps above are too large for it to close them.

## Why it failed

The strips are 64 px tall and 24 to 216 px wide, holding three pictures, so a person can be as little as 8 px wide.
At that size teammates in the same shirt are hard to tell apart.
Rerun if the tracker keeps strips at a size a person can be recognised in.
