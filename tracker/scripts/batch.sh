#!/usr/bin/env bash
# Track several films in one rented-GPU session (after `scripts/cuda.sh setup`), disc on, one result folder each.
#   tracker/scripts/batch.sh films.txt [OUT_DIR]
# films.txt has one film per line, `name|source|profile` (no profile: day or night, from the film); blank lines
# and # comments are skipped:
#   11-14-scrim|1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl|drone-day
#   10-21-practice|videos/10-21.webm|drone-night
# A source is a path on this machine or a Google Drive file id. Drive files are fetched with gdown, which only
# reaches files shared as "Anyone with the link"; otherwise upload the file (Jupyter's Upload) and give its path.
# Use the file the film's YouTube video was downloaded as, so the result sits on the same clock as the embed.
# A film that fails is reported and the rest carry on; run the script again to retry it (finished films are
# skipped, a stopped one carries on from its saved detections). Each result is packed as OUT_DIR/NAME.tar.gz
# to download from Jupyter; unpack it and pick the folder with Upload result folder on the film's review screen.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
list="${1:?usage: batch.sh films.txt [OUT_DIR]}"
out="${2:-out}"
mkdir -p "$out" "$out/videos"

failed=()
while IFS='|' read -r name source profile || [[ -n "${name:-}" ]]; do
  name="$(echo "${name:-}" | xargs)"
  [[ -z "$name" || "$name" == \#* ]] && continue
  source="$(echo "${source:-}" | xargs)"
  profile="$(echo "${profile:-auto}" | xargs)"
  [[ -z "$profile" ]] && profile=auto

  if [[ -f "$out/$name.tar.gz" ]]; then
    echo "== $name: done already ($out/$name.tar.gz)"
    continue
  fi

  video="$source"
  if [[ ! -f "$video" ]]; then
    video="$out/videos/$name.video"
    if [[ ! -s "$video" ]]; then
      echo "== $name: fetching Drive file $source"
      command -v gdown >/dev/null || pip install -q gdown
      if ! gdown --quiet "$source" -O "$video"; then
        echo "!! $name: could not fetch $source (is it shared as 'Anyone with the link'?)"
        rm -f "$video"; failed+=("$name"); continue
      fi
    fi
  fi

  echo "== $name: tracking with $profile"
  if "$here/cuda.sh" track "$video" -o "$out/$name" --profile "$profile" --set disc.enabled=true; then
    tar -czf "$out/$name.tar.gz" -C "$out" "$name"
    echo "== $name: $out/$name.tar.gz"
  else
    echo "!! $name: tracking failed"; failed+=("$name")
  fi
done < "$list"

if ((${#failed[@]})); then
  echo "failed: ${failed[*]} (run again to retry)"
  exit 1
fi
echo "all done: results in $out/*.tar.gz"
