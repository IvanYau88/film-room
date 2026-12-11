#!/usr/bin/env bash
# Compare training recipes for reid-clip (`tracker reid-train --recipe`): each recipe trained with each seed on
# every named film but 10-21, scored on 10-21 (`--holdout`), then compared track by track (sign test).
# Needs nothing uploaded by hand: inputs.txt lists Google Drive file ids (anyone with the link) as
#   tracker <id>              a tar.gz of the tracker folder
#   run <film> <id>           run<film>-reid.zip (the tracker's result for that film), or in pieces as
#   part <film> <nn> <id>     its nn-th piece (`split -b 7000000 -d -a 2`; Drive's connector takes ~7 MB a file)
#   names <film> <id>         names-<film>.json (the app's naming export)
# and the films' videos come from the ids below. Prints one RESULT line per run and a SUMMARY at the end.
#   RECIPES="v1 v3" SEEDS="0 1" bash run_recipes.sh inputs.txt
set -uo pipefail
INPUTS=${1:?inputs.txt}
RECIPES=${RECIPES:-"v1 v3"}
SEEDS=${SEEDS:-"0 1"}
D=$(pwd)
log() { echo "== $(date +%H:%M:%S) $*"; }
get() { curl -sL --retry 3 -o "$2" "https://drive.usercontent.google.com/download?id=$1&export=download&confirm=t"; }
declare -A VIDEO=([1021]=1pUF5xDSwSye7BIZ2vMyk_sIirQmsoKSg [1026]=1KmT31CvujYTbDNN9yvcdy4wRPDj_8n11
  [1028]=1PqpxBi0xWl8__82HfpTb1ZTzzubjJ2wl [1102]=1ft9dV8XFjrtAzpdkoBlgUvGiB8vcgtIy [1104]=1cByMw0M94gCsQqN1b1_4R17Prz4bXQ04
  [1109]=1MqrLBEEwMwLfwYUuTRZ6yb_fDpghqC-7 [1111]=1k83aG96KIE1jPqdCcpRoZKhINKJnKAHQ [1114]=1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl)
mkdir -p videos runs models results
FILMS=()
mkdir -p pieces
while read -r kind a b c; do
  case $kind in
    tracker) [[ -d tracker ]] || { get "$a" tracker.tar.gz && tar -xzf tracker.tar.gz; } ;;
    run) FILMS+=("$a"); [[ -s run$a-reid.zip ]] || get "$b" "run$a-reid.zip" ;;
    part) [[ " ${FILMS[*]} " == *" $a "* ]] || FILMS+=("$a"); [[ -s pieces/run$a-reid.zip.part$b ]] || get "$c" "pieces/run$a-reid.zip.part$b" ;;
    names) [[ -s names-$a.json ]] || get "$b" "names-$a.json" ;;
  esac
done < "$INPUTS"
for f in "${FILMS[@]}"; do
  [[ -s run$f-reid.zip ]] || cat pieces/run$f-reid.zip.part* > "run$f-reid.zip"
  [[ -d runs/run$f-reid ]] || python3 -m zipfile -e "run$f-reid.zip" runs/ || { log "$f: run$f-reid.zip is not a whole zip"; exit 1; }
done
T=tracker/scripts/cuda.sh
log setup
bash $T setup >/dev/null && bash $T setup-clip >/dev/null || exit 1
ok=()
for f in "${FILMS[@]}"; do
  [[ -s videos/$f.webm ]] || get "${VIDEO[$f]}" "videos/$f.webm"
  want=$(python3 -c "import json;print(json.load(open('runs/run$f-reid/header.json'))['video']['sha256'])")
  got=$(sha256sum "videos/$f.webm" | cut -d' ' -f1)
  if [[ "$want" == "$got" ]]; then ok+=("$f"); else log "$f: the Drive video is not the one its run was tracked from, left out"; fi
done
log "films with their own video: ${ok[*]}"
[[ " ${ok[*]} " == *" 1021 "* ]] || { log "10-21 is needed as the held-out film"; exit 1; }
args=()
for f in "${ok[@]}"; do [[ $f == 1021 ]] || args+=(--film "$D/runs/run$f-reid" "$D/videos/$f.webm" "$D/names-$f.json"); done
for r in $RECIPES; do
  for s in $SEEDS; do
    log "train $r seed $s"
    bash $T reid-train --backbone clip --recipe "$r" --seed "$s" "${args[@]}" \
      --holdout "$D/runs/run1021-reid" "$D/videos/1021.webm" "$D/names-1021.json" \
      -o "$D/models/$r-$s.pt" > "results/$r-$s.json" || { log "$r seed $s failed"; continue; }
    python3 -c "import json,sys;h=json.load(open('results/$r-$s.json'))['holdout'];print('RESULT $r seed $s', h['tracks'], 'tracks, right first', h['right_first'], 'surest 90%:', h['right_at']['90'])"
  done
done
python3 - "$RECIPES" "$SEEDS" <<'PY'
import json, math, sys
recipes, seeds = sys.argv[1].split(), sys.argv[2].split()
per = {r: [json.load(open(f"results/{r}-{s}.json"))["holdout"]["per_track"] for s in seeds] for r in recipes}
def votes(r):  # a track counts right for a recipe when most of its seeds got it right
    tracks = set().union(*per[r])
    return {t: sum(p.get(t, False) for p in per[r]) / len(per[r]) for t in tracks}
base = votes(recipes[0])
for r in recipes:
    v = votes(r)
    mean = sum(v.values()) / len(v)
    won = sum(1 for t in v if v[t] > base.get(t, 0))
    lost = sum(1 for t in v if v[t] < base.get(t, 0))
    n = won + lost
    tail = lambda k: sum(math.comb(n, j) for j in range(k, n + 1)) / 2**n if n else 1.0  # noqa: E731
    print(f"SUMMARY {r}: right first {100 * mean:.1f}% over {len(seeds)} seeds; against {recipes[0]}: better on {won} tracks, worse on {lost} (one-sided p better {tail(won):.3f}, worse {tail(lost):.3f})")
PY
log DONE
