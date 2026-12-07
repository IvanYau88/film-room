#!/usr/bin/env bash
# Training experiments for reid looks on a rented GPU, hands-off: inputs come from Google Drive links (see
# run_recipes.sh for inputs.txt), every film's crops are cut once into cache/, then each experiment in
# experiments.txt is trained on every named film but 10-21 and scored on 10-21 (`--holdout`). One line each:
#   <name> <backbone> <recipe> <seed> [<teacher experiment name>]
# e.g. "base clip v1 0", "pseudo clip v1 0 base" (pseudo-labels from the model the "base" line trained),
# "siglip siglip v1 0", "attn clip v1+attn 0" (also scored with the plain mean on the same network).
# Prints a RESULT line per experiment and a SUMMARY comparing each with the first, track by track.
#   bash run_experiments.sh inputs.txt experiments.txt
set -uo pipefail
INPUTS=${1:?inputs.txt}
EXPERIMENTS=${2:?experiments.txt}
D=$(pwd)
log() { echo "== $(date +%H:%M:%S) $*"; }
get() { curl -sL --retry 3 -o "$2" "https://drive.usercontent.google.com/download?id=$1&export=download&confirm=t"; }
declare -A VIDEO=([1021]=1pUF5xDSwSye7BIZ2vMyk_sIirQmsoKSg [1026]=1KmT31CvujYTbDNN9yvcdy4wRPDj_8n11
  [1028]=1PqpxBi0xWl8__82HfpTb1ZTzzubjJ2wl [1102]=1ft9dV8XFjrtAzpdkoBlgUvGiB8vcgtIy [1104]=1cByMw0M94gCsQqN1b1_4R17Prz4bXQ04
  [1109]=1MqrLBEEwMwLfwYUuTRZ6yb_fDpghqC-7 [1111]=1k83aG96KIE1jPqdCcpRoZKhINKJnKAHQ [1114]=1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl)
mkdir -p videos runs models results pieces cache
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
log "films with their own video: ${ok[*]}"
[[ " ${ok[*]} " == *" 1021 "* ]] || { log "10-21 is needed as the held-out film"; exit 1; }
args=()
for f in "${ok[@]}"; do [[ $f == 1021 ]] || args+=(--film "$D/runs/run$f-reid" "$D/videos/$f.webm" "$D/names-$f.json"); done
names=()
while read -r name backbone recipe seed teacher; do
  [[ -z "$name" || "$name" == \#* ]] && continue
  extra=()
  [[ -n "${teacher:-}" ]] && extra+=(--pseudo "$D/models/$teacher.pt")
  log "train $name: $backbone $recipe seed $seed ${teacher:+teacher $teacher}"
  bash $T reid-train --backbone "$backbone" --recipe "$recipe" --seed "$seed" --cache "$D/cache" "${extra[@]}" "${args[@]}" \
    --holdout "$D/runs/run1021-reid" "$D/videos/1021.webm" "$D/names-1021.json" \
    -o "$D/models/$name.pt" > "results/$name.json" || { log "$name failed"; continue; }
  names+=("$name")
  python3 -c "import json;r=json.load(open('results/$name.json'));h=r['holdout'];print('RESULT $name', h['tracks'], 'tracks, right first', h['right_first'], 'surest 90%:', h['right_at']['90'], 'pseudo tracks:', r.get('pseudo_tracks', '-'), *(('plain mean:', r['holdout_mean']['right_first'], 'pooling better/worse on', r['pool_changed']['won'], r['pool_changed']['lost']) if 'holdout_mean' in r else ()))"
done < "$EXPERIMENTS"
python3 - "${names[@]}" <<'PY'
import json, math, sys
names = sys.argv[1:]
per = {n: json.load(open(f"results/{n}.json"))["holdout"]["per_track"] for n in names}
base = per[names[0]]
for n in names:
    v = per[n]
    won = sum(1 for t in v if v[t] and not base.get(t, False))
    lost = sum(1 for t in v if not v[t] and base.get(t, False))
    m = won + lost
    tail = lambda k: sum(math.comb(m, j) for j in range(k, m + 1)) / 2**m if m else 1.0  # noqa: E731
    print(f"SUMMARY {n}: right first {100 * sum(v.values()) / len(v):.1f}%; against {names[0]}: better on {won}, worse on {lost} (one-sided p better {tail(won):.3f}, worse {tail(lost):.3f})")
PY
log DONE
