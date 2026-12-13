#!/usr/bin/env bash
# A second held-out film for the naming check: reid-clip trained with the default recipe on every named film but
# 10-21 and HOLDOUT (default 11-11), scored on HOLDOUT (`--holdout`), and HOLDOUT's tracks given the new model's
# looks (`tracker reid`), so `scripts/naming-looks.ts` can put them in its naming export. The model in use was
# trained on 11-11, so its naming-check numbers flatter the looks; this one never saw it. Same inputs.txt as
# run_recipes.sh. Copy back models/holdout-<film>.pt, results/holdout-<film>.json and looks-<film>/header.json.
#   HOLDOUT=1111 bash run_holdout.sh inputs.txt
set -uo pipefail
INPUTS=${1:?inputs.txt}
H=${HOLDOUT:-1111}
D=$(pwd)
log() { echo "== $(date +%H:%M:%S) $*"; }
get() { curl -sL --retry 3 -o "$2" "https://drive.usercontent.google.com/download?id=$1&export=download&confirm=t"; }
declare -A VIDEO=([1021]=1pUF5xDSwSye7BIZ2vMyk_sIirQmsoKSg [1026]=1KmT31CvujYTbDNN9yvcdy4wRPDj_8n11
  [1028]=1PqpxBi0xWl8__82HfpTb1ZTzzubjJ2wl [1102]=1ft9dV8XFjrtAzpdkoBlgUvGiB8vcgtIy [1104]=1cByMw0M94gCsQqN1b1_4R17Prz4bXQ04
  [1109]=1MqrLBEEwMwLfwYUuTRZ6yb_fDpghqC-7 [1111]=1k83aG96KIE1jPqdCcpRoZKhINKJnKAHQ [1114]=1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl)
mkdir -p videos runs models results pieces
FILMS=()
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
[[ " ${ok[*]} " == *" $H "* ]] || { log "$H is needed as the held-out film"; exit 1; }
args=()
for f in "${ok[@]}"; do [[ $f == 1021 || $f == "$H" ]] || args+=(--film "$D/runs/run$f-reid" "$D/videos/$f.webm" "$D/names-$f.json"); done
log "train on ${#args[@]} / 4 films, hold out $H"
bash $T reid-train --backbone clip --recipe v1 --seed 0 "${args[@]}" \
  --holdout "$D/runs/run$H-reid" "$D/videos/$H.webm" "$D/names-$H.json" \
  -o "$D/models/holdout-$H.pt" > "results/holdout-$H.json" || { log "training failed"; exit 1; }
python3 -c "import json;h=json.load(open('results/holdout-$H.json'))['holdout'];print('RESULT', h['tracks'], 'tracks, right first', h['right_first'], 'surest 90%:', h['right_at']['90'])"
bash $T reid "$D/runs/run$H-reid" --video "$D/videos/$H.webm" --model "$D/models/holdout-$H.pt" -o "$D/looks-$H" || exit 1
log DONE
