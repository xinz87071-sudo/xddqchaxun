#!/usr/bin/env bash
# Run one gated Jiuyou pool scheduler tick.
#
# The scheduler is intentionally fail-closed: a missing schedule file, or a
# schedule whose `enabled` switch is not exactly true, must not load the
# account pool or start a game login.  The Python coordinator performs the
# complete schedule validation after this inexpensive gate.
set -euo pipefail

runtime_root="${XDDQ_RUNTIME_ROOT:-/srv/wendingtai/runtime}"
scripts_root="${XDDQ_SCRIPTS_ROOT:-/srv/wendingtai/current/runtime/scripts}"
python_command="${XDDQ_PYTHON:-/srv/wendingtai/venv/bin/python}"
pool_file="${XDDQ_JIUYOU_POOL_FILE:-$runtime_root/secrets/cross_accounts.private.csv}"
config_file="${XDDQ_JIUYOU_SCHEDULE_FILE:-$runtime_root/config/jiuyou_schedule.json}"
state_dir="${XDDQ_JIUYOU_STATE_DIR:-$runtime_root/outputs/jiuyou_pool}"
lock_root="$runtime_root/locks"
lock_file="${XDDQ_COLLECTION_LOCK_FILE:-$lock_root/daily-collection.lock}"
pool_script="$scripts_root/jiuyou_pool.py"

export XDDQ_RUNTIME_ROOT="$runtime_root"

# A missing config is the documented default-disabled state.  An existing but
# unreadable config is an operator error and is reported without touching the
# account pool.
if [ ! -e "$config_file" ]; then
  echo 'Jiuyou pool schedule is disabled: no schedule configuration is installed.'
  exit 0
fi
if [ ! -r "$config_file" ]; then
  echo 'Jiuyou pool schedule configuration is not readable.' >&2
  exit 78
fi
if [ ! -x "$python_command" ]; then
  echo 'Jiuyou pool Python environment is not executable.' >&2
  exit 78
fi

# Read only the explicit switch here so a disabled schedule never opens the
# CSV or asks the coordinator to resolve accounts.  `tick` below remains the
# authoritative validator for all other schedule fields.
schedule_state="$("$python_command" - "$config_file" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding='utf-8-sig') as handle:
        config = json.load(handle)
except Exception:
    raise SystemExit(2)

if not isinstance(config, dict):
    raise SystemExit(2)
print('enabled' if config.get('enabled') is True else 'disabled')
PY
)" || {
  echo 'Jiuyou pool schedule configuration is invalid.' >&2
  exit 78
}

case "$schedule_state" in
  enabled) ;;
  disabled)
    echo 'Jiuyou pool schedule is disabled by configuration.'
    exit 0
    ;;
  *)
    echo 'Jiuyou pool schedule switch could not be evaluated.' >&2
    exit 78
    ;;
esac

for required_path in "$pool_script" "$pool_file"; do
  if [ ! -r "$required_path" ]; then
    echo "Jiuyou pool required input is missing or unreadable: $required_path" >&2
    exit 1
  fi
done

mkdir -p "$lock_root"
exec 9>"$lock_file"
if ! /usr/bin/flock -n 9; then
  echo 'Jiuyou pool skipped because another collection holds the shared lock.'
  exit 0
fi
export XDDQ_COLLECTION_LOCK_HELD=1

# The shared lock covers current collectors.  This process check also avoids
# overlapping with an older collector invocation that predates the shared
# lock.  The bracketed command names prevent pgrep from matching itself.
collector_pattern='[c]ollect_full_union_pool.py|[c]ollect_full_member_pool.py|[d]aily_update_cross_regions.py|[c]ollect_jiuyou_admin_groups.py|[j]iuyou_pool.py'
if /usr/bin/pgrep -f "$collector_pattern" >/dev/null 2>&1; then
  echo 'Jiuyou pool skipped because another collection process is running.'
  exit 0
fi

# One timer event can only cause one discovery attempt per month and
# one collection attempt per scheduled date: those markers are persisted by
# jiuyou_pool.py. Manual scope plans use the concurrent batch core; legacy
# discovery retains this inter-job delay. Failures do not replay every tick.
exec "$python_command" "$pool_script" tick \
  --pool "$pool_file" \
  --config "$config_file" \
  --state-dir "$state_dir" \
  --execute \
  --continue-on-error \
  --interval 10
