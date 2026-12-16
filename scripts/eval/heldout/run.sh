#!/usr/bin/env bash
# The held-out game on a rented machine: convert, track, then print what to label. Run again after every push to
# this branch; finished steps are skipped. Needs VIDEO (the film) and TRACKER (a checkout set up by cuda.sh).
set -uo pipefail
# Straight to the instance log: a pipe would hold lines back until it fills.
[ -w /proc/1/fd/1 ] && exec > /proc/1/fd/1 2>&1
log(){ echo "FR $(date +%H:%M:%S) $*"; }
W=/workspace START=180 LEN=480
if [ ! -s $W/clip.ok ]; then
  log "converting"
  ffmpeg -v error -y -ss $START -t $LEN -i "$VIDEO" -an -fps_mode passthrough -pix_fmt yuv420p -c:v h264_nvenc -preset p5 -rc vbr -cq 15 -b:v 0 $W/clip.mp4 2>&1 | tail -3
  if [ "${PIPESTATUS[0]}" != 0 ]; then
    log "no GPU encoder, using the processor"
    ffmpeg -v error -y -ss $START -t $LEN -i "$VIDEO" -an -fps_mode passthrough -pix_fmt yuv420p -c:v libx264 -preset veryfast -crf 14 $W/clip.mp4 2>&1 | tail -3
  fi
  ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,nb_frames,duration,start_time -of csv=p=0 $W/clip.mp4 | tee $W/clip.ok
  log "converted $(du -h $W/clip.mp4 | cut -f1)"
fi
if [ ! -f $W/track.ok ]; then
  log "tracking"; pkill -f "film_room_tracker|cuda.sh track"; sleep 5; nvidia-smi --query-gpu=memory.used --format=csv,noheader; rm -rf $W/out
  ( while sleep 60; do log "track: $(tr '\r' '\n' < $W/track.log | tail -1 | cut -c1-160)"; done ) & P=$!
  bash "$TRACKER/scripts/cuda.sh" track $W/clip.mp4 -o $W/out --youtube-id yv3wWQ39r0U --offset $START --profile drone-day --variant large \
    --set tracker.process_fps=30 --set tiling.min_scale=1.0 --set disc.enabled=true --end 300 --fresh > $W/track.log 2>&1 && touch $W/track.ok
  kill $P; tail -3 $W/track.log | cut -c1-300
fi
[ -f $W/track.ok ] || { log "tracking failed"; tail -15 $W/track.log | cut -c1-300; exit 1; }
R="$(dirname "$(find $W/out -name header.json | head -1)")"
log "RESULT $R $(ls "$R/chunks" | wc -l) chunks"
python3 scripts/eval/heldout/prep.py "$R" $W/naming.json
