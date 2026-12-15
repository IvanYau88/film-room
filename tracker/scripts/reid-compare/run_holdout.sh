#!/usr/bin/env bash
# A second held-out film for the naming check: reid-clip trained with the default recipe on every named film but
# 10-21 and HOLDOUT (default 11-11), scored on HOLDOUT (`--holdout`), and HOLDOUT's tracks given the new model's
# looks (`tracker reid`), so `scripts/naming-looks.ts` can put them in its naming export. The model in use was
# trained on 11-11, so its naming-check numbers flatter the looks; this one never saw it.
#
# Either on a rented GPU with run_recipes.sh's inputs.txt (Google Drive ids), or from a folder holding
# run<film>-reid.zip and names-<film>.json for each film (the Film Room folder's clip-run), on the CPU when there
# is no GPU:
#   HOLDOUT=1111 bash run_holdout.sh inputs.txt
#   bash tracker/scripts/reid-compare/run_holdout.sh "/mnt/c/Users/<you>/Documents/Film Room/clip-run"
# On the CPU it takes hours (12 epochs of CLIP ViT-B/16): leave it overnight. It works in <folder>/holdout-<film>/
# and keeps each film's crops there (`--cache`), so a second try skips cutting them from the videos, which it
# downloads from Google Drive. Bring back models/holdout-<film>.pt, results/holdout-<film>.json and
# looks-<film>/header.json.
set -uo pipefail
SRC=${1:?inputs.txt, or a folder of run zips and naming exports}
H=${HOLDOUT:-1111}
TRACKER=$(cd "$(dirname "$0")/../.." && pwd)
if [[ -d "$SRC" ]]; then
  SRC=$(cd "$SRC" && pwd)
  mkdir -p "$SRC/holdout-$H" && cd "$SRC/holdout-$H" || exit 1
fi
D=$(pwd)
log() { echo "== $(date +%H:%M:%S) $*"; }
get() { curl -sL --retry 3 -o "$2" "https://drive.usercontent.google.com/download?id=$1&export=download&confirm=t"; }
declare -A VIDEO=([1021]=1pUF5xDSwSye7BIZ2vMyk_sIirQmsoKSg [1026]=1KmT31CvujYTbDNN9yvcdy4wRPDj_8n11
  [1028]=1PqpxBi0xWl8__82HfpTb1ZTzzubjJ2wl [1102]=1ft9dV8XFjrtAzpdkoBlgUvGiB8vcgtIy [1104]=1cByMw0M94gCsQqN1b1_4R17Prz4bXQ04
  [1109]=1MqrLBEEwMwLfwYUuTRZ6yb_fDpghqC-7 [1111]=1k83aG96KIE1jPqdCcpRoZKhINKJnKAHQ [1114]=1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl)
mkdir -p videos runs models results pieces crops
FILMS=()
if [[ -d "$SRC" ]]; then
  for z in "$SRC"/run*-reid.zip; do
    f=$(basename "$z" -reid.zip)
    f=${f#run}
    FILMS+=("$f")
    [[ -e run$f-reid.zip ]] || ln -s "$z" "run$f-reid.zip"
    [[ -s names-$f.json ]] || cp "$SRC/names-$f.json" . || { log "$f: no names-$f.json beside its run"; exit 1; }
  done
else
  while read -r kind a b c; do
    case $kind in
      tracker) [[ -d tracker ]] || { get "$a" tracker.tar.gz && tar -xzf tracker.tar.gz; } ;;
      run) FILMS+=("$a"); [[ -s run$a-reid.zip ]] || get "$b" "run$a-reid.zip" ;;
      part) [[ " ${FILMS[*]} " == *" $a "* ]] || FILMS+=("$a"); [[ -s pieces/run$a-reid.zip.part$b ]] || get "$c" "pieces/run$a-reid.zip.part$b" ;;
      names) [[ -s names-$a.json ]] || get "$b" "names-$a.json" ;;
    esac
  done < "$SRC"
  # A tracker sent with the inputs wins over the copy this script sits in.
  [[ -d $D/tracker ]] && TRACKER=$D/tracker
fi
for f in "${FILMS[@]}"; do
  [[ -s run$f-reid.zip ]] || cat pieces/run$f-reid.zip.part* > "run$f-reid.zip"
  [[ -d runs/run$f-reid ]] || python3 -m zipfile -e "run$f-reid.zip" runs/ || { log "$f: run$f-reid.zip is not a whole zip"; exit 1; }
done

log setup
if command -v nvidia-smi >/dev/null && nvidia-smi >/dev/null 2>&1; then
  bash "$TRACKER/scripts/cuda.sh" setup >/dev/null && bash "$TRACKER/scripts/cuda.sh" setup-clip >/dev/null || exit 1
  tracker() { bash "$TRACKER/scripts/cuda.sh" "$@"; }
else
  # No GPU: the ml extra's PyTorch for Linux is the CPU build (pyproject.toml), and training runs on it.
  log "no GPU: training on the CPU, which takes hours"
  (cd "$TRACKER" && bash scripts/uv.sh sync --frozen --extra ml >/dev/null &&
    bash scripts/uv.sh pip install "open_clip_torch==4.2.2" "ftfy>=6.1" "regex" "huggingface_hub>=0.24" "timm>=1.0.15" "safetensors" >/dev/null) || exit 1
  tracker() { (cd "$TRACKER" && bash scripts/uv.sh run --no-sync tracker "$@"); }
fi

ok=()
for f in "${FILMS[@]}"; do
  [[ -s videos/$f.webm ]] || { log "download video $f"; get "${VIDEO[$f]}" "videos/$f.webm"; }
  want=$(python3 -c "import json;print(json.load(open('runs/run$f-reid/header.json'))['video']['sha256'])")
  got=$(sha256sum "videos/$f.webm" | cut -d' ' -f1)
  if [[ "$want" == "$got" ]]; then ok+=("$f"); else log "$f: the Drive video is not the one its run was tracked from, left out"; fi
done
[[ " ${ok[*]} " == *" $H "* ]] || { log "$H is needed as the held-out film"; exit 1; }
args=()
for f in "${ok[@]}"; do [[ $f == 1021 || $f == "$H" ]] || args+=(--film "$D/runs/run$f-reid" "$D/videos/$f.webm" "$D/names-$f.json"); done
log "train on $((${#args[@]} / 4)) films, hold out $H"
tracker reid-train --backbone clip --recipe v1 --seed 0 --cache "$D/crops" "${args[@]}" \
  --holdout "$D/runs/run$H-reid" "$D/videos/$H.webm" "$D/names-$H.json" \
  -o "$D/models/holdout-$H.pt" > "results/holdout-$H.json" || { log "training failed"; exit 1; }
python3 -c "import json;h=json.load(open('results/holdout-$H.json'))['holdout'];print('RESULT', h['tracks'], 'tracks, right first', h['right_first'], 'surest 90%:', h['right_at']['90'])"
tracker reid "$D/runs/run$H-reid" --video "$D/videos/$H.webm" --model "$D/models/holdout-$H.pt" -o "$D/looks-$H" \
  --samples "$D/looks-$H/samples.npz" || exit 1
log "DONE: $D/looks-$H/header.json"
