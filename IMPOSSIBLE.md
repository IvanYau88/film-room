# Approaches that failed

Every approach tried toward the naming goal that did not improve the naming check (`npm run naming:check`, README "Scoring the tracking"), with the setup and the check's numbers, so it can be rerun when a new model or tracker comes out.
Goal: on the BBQ vs Dreadnought film, (a) at least 90% of the BBQ players' named player-seconds named right at (b) 5 or fewer clicks a point, with (c) 2% or fewer wrong.

Baseline (2026-12-03, main 8f3c079), first version of the check: (a) 32.0%, (b) 25.0 clicks a point to name everything, (c) 0.00%, (d) 48.0% throw ends right.
Second version (the check runs the app's own "Name everyone here", `proposeMoment`, and the coach starts each point with it), same main: (a) 24.5%, (b) 26.5, (c) 0.56%, (d) 25.5%.

Data: `Film Room/bbq/` (naming, throws and players exports from the live site; the tracker result `bbq-result-v2`; number reads in `bbq-numbers-kit.tar`, `out/ocr.csv` with `out/meta.csv` from GLM-OCR and `parseq_reads.b64` from the fine-tuned PARSeq, turned into votes with `scripts/number-votes.ts`).

| Date | Approach | Setup | (a) | (b) | (c) | (d) | Why it failed | Rerun with |
|---|---|---|---|---|---|---|---|---|
| 2026-12-03 | Find all, looks only (the app as it was) | check v1, `--find 2,4`: 2 clicks a point first, then rounds of Find all with Yes to here | 30.2% | 24.0 | 0.00% | 39.8% | Teammates share a shirt, so looks (clothing colour and height) do not tell them apart: the first row was someone else in 26 of 34 lists, 16 of them a track the coach never named. | `--find 2,4` after a looks or re-id model that separates teammates |
| 2026-12-03 | Find all with every number read, the app's rule (lone digit at margin 3) | check v1, `--find 2,4 --votes` PARSeq + GLM-OCR reads | 33.5% | 25.4 | 0.00% | 48.0% | Lone digits are half of a two-digit number: by the app's rule 99 named tracks read right and 106 wrong. | with a reader that reads both digits |
| 2026-12-03 | Find all with lone digits dropped | check v1, `--find 2,4`, votes without lone digits a roster number contains | 36.6% | 24.1 | 1.36% | 62.2% | Raised wrong names (0.00% to 1.36%): a number row names its whole track, past where the coach's name ends. | after names stop at likely swaps |
| 2026-12-03 | Only the team's tracks offered (oracle: every track the coach did not name hidden) | check v1 | 30.9% | 15.0 | 2.67% | 35.7% | An upper bound for team separation alone: clicks to finish drop, but 5 clicks a point still names a third. One click has to name many people. | |
| 2026-12-03 | SigLIP2 crop embeddings as the look (mean per track, PCA to 64, unit length) | check v2 + skip list, numbers on, `--links` lookSame/lookDiff refit on track-to-earlier-player distances (-0.34/0.35, 0.16/0.17); looks from `bbq-numbers-kit/out/emb_siglip2.npy` | 41.1% | 21.4 | 0.00% | 60.2% | Below the old 16-number looks with numbers (45.3%), though held-out nearest-player is 83% of tracks (85% of time) against chance 4.5%. Sets are mostly the sideline and unmarked opponents, and early points have few named players to compare to. With every track the coach did not name hidden (an oracle): 49.7% against 52.4% with the old looks. | after sets keep the sideline out (field mapping), with the per-film look metric (`look-metric.ts`) checked for 64-number looks |
| 2026-12-03 | Sideline and opponents kept out perfectly (oracle), old looks + numbers | check v2 + skip list, every track the coach did not name hidden | 52.4% | 11.2 | 0.95% | 74.5% | An upper bound for keeping people off the field and the other team out of sets: clicks to finish halve, but 5 clicks a point still name half. Wrong names rise to 0.95% (whole tracks past the coach's names). | |
| 2026-12-03 | Sideline cut at a looser share: off the field when in play on under 35% or 50% of mapped frames (0.1 tied 0.2) | check v3, `--field field-bbq.json`, `offFieldTracks(..., share)` | 46.6% / 47.1% | 17.6 / 17.8 | 0.00% | 64.3% | Players who stand at the line between pulls and stoppages fall out of sets too. 0.2 shipped (52.0%). | |

## Selective mask propagation (`tracker masks`)

Scored with `tracker score-names` on the 10-21 practice (`Film Room/runs/run1021`, the coach's names `runs-1130/names/names-1021.json`: 915 tracks, 115 named, 60,181 named boxes), not the naming check: the pass changes track ids, and the BBQ names belong to one run.

| Date | Approach | Setup | IDF1 | Switches | Purity | Why it failed | Rerun with |
|---|---|---|---|---|---|---|---|
| 2026-12-04 | SAM 2.1 small on gap windows (a track ends, another starts within 3 s and 5 heights, never across a cut), claims applied when sure | branch `tracker-masks` 2026-12-04, RTX 4090, 119 windows run (160 planned, 41 no clear seed), 480 s in the model, 11 min in all | 0.828 to 0.856 | 30 to 37 | 1.000 to 0.990 | 66 windows renamed tracks; of the 12 changes that touch two named tracks, 8 joined the right player and 4 the wrong one. Wrong joins cost more than the right ones save: switches and wrong names both rose. Most changes (71) were on tracks the coach never named. The ceiling was low anyway: of 99 places a named player moves to a new track, about 65 are at scene cuts and 14 are gaps over 3 s, which masks cannot follow. | a stricter verdict (the mask held longer, or SAM's own object score), or SAM 3; check that wrong joins fall before right ones do |

