#!/usr/bin/env bash
# Run the isolated Zone-1 Jiuyou union-power collector without changing the web app.
set -euo pipefail

BASE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_ROOT=${XDDQ_LOCAL_RUNTIME_ROOT:-/srv/wendingtai/runtime}
INPUT_CSV=${XDDQ_ZONE1_INPUT_CSV:-"$BASE_DIR/一战区九幽参赛妖盟_20260801.csv"}
OUTPUT_CSV=${XDDQ_ZONE1_OUTPUT_CSV:-"$BASE_DIR/outputs/一战区九幽妖盟战力.csv"}

mkdir -p "$BASE_DIR/outputs"
export XDDQ_LOCAL_RUNTIME_ROOT="$RUNTIME_ROOT"
exec "$BASE_DIR/.venv/bin/python" "$BASE_DIR/collect_zone1_jiuyou_power.py" \
  --input-csv "$INPUT_CSV" \
  --out-csv "$OUTPUT_CSV" \
  --pool-size "${XDDQ_ZONE1_POOL_SIZE:-8}" \
  --concurrency "${XDDQ_ZONE1_CONCURRENCY:-8}" \
  --no-sdk-refresh
