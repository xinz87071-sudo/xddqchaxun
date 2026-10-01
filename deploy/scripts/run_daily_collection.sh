#!/usr/bin/env bash
# Runs the complete initial three-stage collection and three bounded retry
# rounds serially while one shared lock is held. Stages cannot overlap, and
# subsequent stages are not started after the Beijing date changes.
set -uo pipefail

runtime_root="${XDDQ_RUNTIME_ROOT:-/srv/wendingtai/runtime}"
scripts_root="${XDDQ_SCRIPTS_ROOT:-$runtime_root/scripts}"
python_command="${XDDQ_PYTHON:-/usr/bin/python3}"
export XDDQ_RUNTIME_ROOT="$runtime_root"
lock_root="$runtime_root/locks"
lock_file="${XDDQ_COLLECTION_LOCK_FILE:-$lock_root/daily-collection.lock}"

mkdir -p "$lock_root"
exec 9>"$lock_file"
if ! /usr/bin/flock -n 9; then
  echo 'Daily collection skipped because another collection holds the shared lock.'
  exit 0
fi

require_bounded_integer() {
  local name="$1"
  local fallback="$2"
  local minimum="$3"
  local maximum="$4"
  local value="${!name:-$fallback}"

  if ! [[ "$value" =~ ^[0-9]+$ ]] || (( value < minimum || value > maximum )); then
    echo "Invalid $name value; expected an integer from $minimum to $maximum." >&2
    exit 64
  fi
  printf '%s' "$value"
}

union_pool_size="$(require_bounded_integer XDDQ_FULL_UNION_POOL_SIZE 6 1 12)"
validation_concurrency="$(require_bounded_integer XDDQ_FULL_POOL_VALIDATION_CONCURRENCY 4 1 12)"
member_pool_size="$(require_bounded_integer XDDQ_FULL_MEMBER_POOL_SIZE 12 1 24)"
member_attribute_window="$(require_bounded_integer XDDQ_FULL_MEMBER_ATTRIBUTE_WINDOW 3 1 4)"

union_collector="$scripts_root/collect_full_union_pool.py"
member_collector="$scripts_root/collect_full_member_pool.py"
for collector in "$union_collector" "$member_collector"; do
  if [ ! -r "$collector" ]; then
    echo "Daily collection script is missing: $collector" >&2
    exit 1
  fi
done

# The shared lock makes the timer/manual full-update boundary atomic. This
# process check also avoids older collectors that predate the shared lock.
collector_pattern='[c]ollect_full_union_pool.py|[c]ollect_full_member_pool.py|[d]aily_update_cross_regions.py|[c]ollect_jiuyou_admin_groups.py'
if /usr/bin/pgrep -f "$collector_pattern" >/dev/null 2>&1; then
  echo 'Daily collection skipped because a mutually exclusive collection is already running.'
  exit 0
fi

today="$(TZ=Asia/Shanghai date +%Y%m%d)"
result=0

echo "Starting scheduled full-union collection for Beijing date $today."
if ! /usr/bin/nice -n 10 "$python_command" "$union_collector" \
  --job-id "scheduled-full-union-$today" \
  --pool-size "$union_pool_size" \
  --validation-concurrency "$validation_concurrency" \
  --report-every 200; then
  echo 'Scheduled full-union collection finished with failures.' >&2
  result=1
fi

if [ "$(TZ=Asia/Shanghai date +%Y%m%d)" != "$today" ]; then
  echo 'Scheduled full-member collection was not started because the Beijing date changed.' >&2
  exit 1
fi

echo "Starting scheduled full-member collection for Beijing date $today."
if ! /usr/bin/nice -n 10 "$python_command" "$member_collector" \
  --job-id "scheduled-full-member-$today" \
  --pool-size "$member_pool_size" \
  --validation-concurrency "$validation_concurrency" \
  --attribute-window "$member_attribute_window" \
  --report-every-unions 200 \
  --report-every-members 1000; then
  echo 'Scheduled full-member collection finished with failures.' >&2
  result=1
fi

if [ "$(TZ=Asia/Shanghai date +%Y%m%d)" != "$today" ]; then
  echo 'Scheduled missing-level retry was not started because the Beijing date changed.' >&2
  exit 1
fi

# Run exactly one bounded second pass for members whose successful detail row
# still omitted 小世界 or 神脊. The collector builds a static one-shot plan, so
# an unlocked/missing game field is never re-queued in this process.
echo "Starting scheduled missing-level retry for Beijing date $today."
if ! /usr/bin/nice -n 10 "$python_command" "$member_collector" \
  --job-id "scheduled-missing-levels-$today" \
  --only-pending-levels \
  --pool-size "$member_pool_size" \
  --validation-concurrency "$validation_concurrency" \
  --attribute-window "$member_attribute_window" \
  --report-every-unions 200 \
  --report-every-members 1000; then
  echo 'Scheduled missing-level retry finished with request failures.' >&2
  result=1
fi

# Each retry re-reads the current day's pending set from the latest collector
# artifact/SQLite evidence; do not reuse a first-pass plan, and keep a failed
# retry visible without cancelling later same-day rounds.
for retry_round in 1 2 3; do
  if [ "$(TZ=Asia/Shanghai date +%Y%m%d)" != "$today" ]; then
    echo "Scheduled retry round $retry_round was not started because the Beijing date changed." >&2
    exit 1
  fi

  echo "Starting scheduled pending-union retry round $retry_round for Beijing date $today."
  if ! /usr/bin/nice -n 10 "$python_command" "$union_collector" \
    --job-id "scheduled-retry-union-$today-$retry_round" \
    --only-pending-today \
    --pool-size "$union_pool_size" \
    --validation-concurrency "$validation_concurrency" \
    --report-every 200; then
    echo "Scheduled pending-union retry round $retry_round finished with request failures." >&2
    result=1
  fi

  if [ "$(TZ=Asia/Shanghai date +%Y%m%d)" != "$today" ]; then
    echo "Scheduled pending-member retry round $retry_round was not started because the Beijing date changed." >&2
    exit 1
  fi

  echo "Starting scheduled pending-member retry round $retry_round for Beijing date $today."
  if ! /usr/bin/nice -n 10 "$python_command" "$member_collector" \
    --job-id "scheduled-retry-member-$today-$retry_round" \
    --only-pending-today \
    --pool-size "$member_pool_size" \
    --validation-concurrency "$validation_concurrency" \
    --attribute-window "$member_attribute_window" \
    --report-every-unions 200 \
    --report-every-members 1000; then
    echo "Scheduled pending-member retry round $retry_round finished with request failures." >&2
    result=1
  fi
done

if [ "$(TZ=Asia/Shanghai date +%Y%m%d)" != "$today" ]; then
  echo 'Scheduled retry rounds finished after the Beijing date changed.' >&2
  exit 1
fi

exit "$result"
