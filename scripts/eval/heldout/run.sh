#!/usr/bin/env bash
# Run on the rented machine after tracking, with OUT (tracker output) and VIDEO set. Prints to the instance's log.
set -uo pipefail
R="$(dirname "$(find "$OUT" -name header.json | head -1)")"
echo "RESULT $R $(ls "$R/chunks" | wc -l) chunks"
python3 scripts/eval/heldout/prep.py "$R" /workspace/naming.json
