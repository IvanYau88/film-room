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
