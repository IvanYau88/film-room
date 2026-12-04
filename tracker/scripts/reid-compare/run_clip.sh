#!/usr/bin/env bash
# Train the reid-clip model on every named film but 10-21 with `tracker reid-train --backbone clip`, check it on
# 10-21, fit the app's link numbers on 10-21, and write CLIP looks into every film's result for upload.
# Run in a folder holding run<F>-reid.zip and names-<F>.json for each film and the tracker code in tracker/.
set -uo pipefail
D=$(pwd)
T=tracker/scripts/cuda.sh
log() { echo "== $*"; }
declare -A DRIVE=([1021]=1pUF5xDSwSye7BIZ2vMyk_sIirQmsoKSg [1026]=1KmT31CvujYTbDNN9yvcdy4wRPDj_8n11
  [1028]=1PqpxBi0xWl8__82HfpTb1ZTzzubjJ2wl [1102]=1ft9dV8XFjrtAzpdkoBlgUvGiB8vcgtIy [1104]=1cByMw0M94gCsQqN1b1_4R17Prz4bXQ04
  [1109]=1MqrLBEEwMwLfwYUuTRZ6yb_fDpghqC-7 [1111]=1k83aG96KIE1jPqdCcpRoZKhINKJnKAHQ [1114]=1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl)
FILMS="1021 1026 1028 1102 1104 1109 1111 1114"
log setup
bash $T setup >/dev/null && bash $T setup-clip || exit 1
mkdir -p videos runs out
for f in $FILMS; do
  [[ -s videos/$f.webm ]] || curl -sL -o videos/$f.webm "https://drive.usercontent.google.com/download?id=${DRIVE[$f]}&export=download&confirm=t"
  [[ -d runs/run$f-reid ]] || python3 -m zipfile -e run$f-reid.zip runs/
done
PY="tracker/scripts/uv.sh run --no-sync python"
ok=()
for f in $FILMS; do
  want=$(python3 -c "import json;print(json.load(open('runs/run$f-reid/header.json'))['video']['sha256'])")
  got=$(sha256sum videos/$f.webm | cut -d' ' -f1)
  if [[ "$want" == "$got" ]]; then ok+=($f); else log "$f: the Drive video is not the one its run was tracked from, left out"; fi
done
log "films with their own video: ${ok[*]}"
args=()
for f in "${ok[@]}"; do [[ $f == 1021 ]] || args+=(--film "$D/runs/run$f-reid" "$D/videos/$f.webm" "$D/names-$f.json"); done
log "train on ${#args[@]} / 4 films"
bash $T reid-train --backbone clip "${args[@]}" -o "$D/reid-clip.pt" || exit 1
for f in "${ok[@]}"; do
  bash $T reid "$D/runs/run$f-reid" --video "$D/videos/$f.webm" --model "$D/reid-clip.pt" -o "$D/out/run$f-clip" || log "$f: reid failed"
done
log "10-21 (held out): before, after"
$PY "$D/tracker/scripts/reid-compare/eval_header.py" "$D/runs/run1021-reid" "$D/names-1021.json"
$PY "$D/tracker/scripts/reid-compare/eval_header.py" "$D/out/run1021-clip" "$D/names-1021.json"
log "link numbers fitted on 10-21: reid-cnn in use (check), then reid-clip"
[[ -f reid.pt ]] && $PY "$D/tracker/scripts/reid-compare/fit_looks.py" "$D/runs/run1021-reid" "$D/videos/1021.webm" "$D/names-1021.json" "$D/reid.pt"
$PY "$D/tracker/scripts/reid-compare/fit_looks.py" "$D/runs/run1021-reid" "$D/videos/1021.webm" "$D/names-1021.json" "$D/reid-clip.pt"
cp reid-clip.pt out/ && python3 -m zipfile -c clip-results.zip out/*
ls -la clip-results.zip
log DONE
