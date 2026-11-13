const DEFAULT_APP_DIR = '/srv/wendingtai'
const DEFAULT_KEEP_RELEASES = 5

export function parseReleaseArguments(argv, environment = process.env) {
  const options = {
    host: environment.WENDINGTAI_DEPLOY_HOST || '',
    user: environment.WENDINGTAI_DEPLOY_USER || '',
    appDir: environment.WENDINGTAI_DEPLOY_APP_DIR || DEFAULT_APP_DIR,
    installService: false,
    skipBackup: false,
    backupInvocation: '',
    dryRun: false,
    keepReleases: DEFAULT_KEEP_RELEASES,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') return { help: true }
    if (argument === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (argument === '--install-service') {
      options.installService = true
      continue
    }
    if (argument === '--skip-backup') {
      options.skipBackup = true
      continue
    }
    const value = argv[index + 1]
    if (argument === '--host') options.host = value || ''
    else if (argument === '--user') options.user = value || ''
    else if (argument === '--app-dir') options.appDir = value || ''
    else if (argument === '--keep-releases') options.keepReleases = Number(value)
    else if (argument === '--backup-invocation') {
      if (!/^[a-f0-9]{32}$/i.test(value || '')) {
        throw new Error('--backup-invocation must be a 32-character hexadecimal systemd InvocationID.')
      }
      options.backupInvocation = value
    }
    else throw new Error(`Unknown release option: ${argument}`)
    index += 1
  }

  if (options.skipBackup && options.backupInvocation) {
    throw new Error('--backup-invocation cannot be combined with --skip-backup.')
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(options.host)) {
    throw new Error('A hostname or IP is required through --host or WENDINGTAI_DEPLOY_HOST.')
  }
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(options.user)) {
    throw new Error('An SSH user is required through --user or WENDINGTAI_DEPLOY_USER.')
  }
  if (!/^\/[A-Za-z0-9_./-]+$/.test(options.appDir) || options.appDir.includes('..')) {
    throw new Error('The application directory must be an absolute normalized POSIX path.')
  }
  if (!Number.isInteger(options.keepReleases) || options.keepReleases < 2 || options.keepReleases > 20) {
    throw new Error('--keep-releases must be an integer between 2 and 20.')
  }
  return options
}

export function remoteArchivePath(commit) {
  if (!/^[a-f0-9]{7,64}$/i.test(commit)) throw new Error('Commit must be a Git object ID.')
  return `/tmp/wendingtai-release-${commit}.tar.gz`
}

export const REMOTE_RELEASE_SCRIPT = String.raw`set -euo pipefail

app_dir="$1"
archive_path="$2"
commit="$3"
keep_releases="$4"
install_service="$5"
skip_backup="$6"
backup_invocation=''
if [ "$#" -ge 7 ]; then backup_invocation="$7"; fi
releases_dir="$app_dir/releases"
runtime_dir="$app_dir/runtime"
python_venv="$app_dir/venv"
release_id="release-$(date -u +%Y%m%dT%H%M%SZ)-$commit"
release_dir="$releases_dir/$release_id"
next_link="$app_dir/.current-next"
snapshot_dir="$app_dir/code-backups/$release_id"
scripts_next_dir="$runtime_dir/.scripts-next-$release_id"
scripts_previous_dir="$runtime_dir/.scripts-previous-$release_id"

release_activated=0
candidate_created=0
initial_current_kind='absent'
initial_current_link=''
initial_current_inode=''
legacy_dir=''
previous_release=''
legacy_current_moved=0
current_mutation_started=0
shared_scripts_change_started=0
web_stop_started=0
timer_state_saved=0
daily_timer_active=0
jiuyou_timer_active=0
supreme_timer_present=0
supreme_timer_active=0

wait_for_health() {
  health_release="$1"
  for attempt in $(seq 1 120); do
    if node "$health_release/deploy/scripts/check_health.mjs" http://127.0.0.1:5199/healthz >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

systemd_property() {
  sudo -n systemctl show --property="$1" --value "$2" </dev/null
}

restore_timers() {
  [ "$timer_state_saved" = '1' ] || return 0
  timer_restore_failed=0
  if [ "$daily_timer_active" = '1' ]; then
    if ! sudo -n systemctl start wendingtai-daily-collection.timer </dev/null; then timer_restore_failed=1; fi
  else
    if ! sudo -n systemctl stop wendingtai-daily-collection.timer </dev/null; then timer_restore_failed=1; fi
  fi
  if [ "$jiuyou_timer_active" = '1' ]; then
    if ! sudo -n systemctl start wendingtai-jiuyou-pool.timer </dev/null; then timer_restore_failed=1; fi
  else
    if ! sudo -n systemctl stop wendingtai-jiuyou-pool.timer </dev/null; then timer_restore_failed=1; fi
  fi
  if [ "$supreme_timer_present" = '1' ]; then
    if [ "$supreme_timer_active" = '1' ]; then
      if ! sudo -n systemctl start wendingtai-supreme-daily.timer </dev/null; then timer_restore_failed=1; fi
    else
      if ! sudo -n systemctl stop wendingtai-supreme-daily.timer </dev/null; then timer_restore_failed=1; fi
    fi
  fi
  return "$timer_restore_failed"
}

restore_shared_scripts() {
  if sudo -n test -d "$scripts_previous_dir" </dev/null; then
    sudo -n rm -rf -- "$runtime_dir/scripts"
    sudo -n mv -- "$scripts_previous_dir" "$runtime_dir/scripts"
  elif [ -d "$snapshot_dir/runtime-scripts" ]; then
    sudo -n rm -rf -- "$runtime_dir/scripts"
    sudo -n cp -a "$snapshot_dir/runtime-scripts" "$runtime_dir/scripts"
  else
    echo 'Cannot restore shared runtime/scripts: neither the held directory nor its snapshot exists.' >&2
    return 1
  fi
  sudo -n rm -rf -- "$scripts_next_dir"
}

restore_current() {
  rm -f -- "$next_link"
  case "$initial_current_kind" in
    symlink)
      ln -s "$initial_current_link" "$next_link"
      mv -Tf "$next_link" "$current_path"
      ;;
    directory)
      rm -f -- "$current_path"
      if [ -d "$legacy_dir" ]; then mv -- "$legacy_dir" "$current_path"; fi
      legacy_current_moved=0
      previous_release="$current_path"
      ;;
    absent)
      rm -f -- "$current_path"
      ;;
  esac
}

finish_release() {
  result=$?
  trap - EXIT
  if [ "$result" -ne 0 ]; then
    set +e
    if [ "$release_activated" = '1' ]; then
      echo 'Release is healthy and active; post-activation cleanup failed, so the live release was left untouched.' >&2
      exit "$result"
    fi
    rollback_failed=0
    web_stopped_for_rollback=0
    scripts_restored=1
    current_restored=1
    if [ "$web_stop_started" = '1' ]; then
      if sudo -n systemctl stop wendingtai.service </dev/null >/dev/null 2>&1; then
        web_stopped_for_rollback=1
      else
        rollback_failed=1
        echo 'Rollback could not stop the candidate service; shared files were left untouched.' >&2
      fi
    fi
    if [ "$shared_scripts_change_started" = '1' ]; then
      if [ "$web_stop_started" = '1' ] && [ "$web_stopped_for_rollback" != '1' ]; then
        scripts_restored=0
      elif ! restore_shared_scripts; then
        scripts_restored=0
        rollback_failed=1
        echo 'Rollback could not restore shared runtime/scripts completely.' >&2
      fi
    fi
    if [ "$current_mutation_started" = '1' ]; then
      if ! restore_current; then
        current_restored=0
        rollback_failed=1
        echo 'Rollback could not restore the previous current target.' >&2
      fi
    fi
    if [ "$web_stop_started" = '1' ]; then
      if [ "$web_stopped_for_rollback" = '1' ] && [ "$scripts_restored" = '1' ] && [ "$current_restored" = '1' ]; then
        if ! sudo -n systemctl start wendingtai.service </dev/null >/dev/null 2>&1; then
          rollback_failed=1
          echo 'Rollback could not start wendingtai.service.' >&2
        elif [ -n "$previous_release" ] && ! wait_for_health "$previous_release"; then
          rollback_failed=1
          echo 'Rollback restored the previous release, but its health check did not pass.' >&2
        fi
      fi
    fi
    if ! restore_timers; then
      rollback_failed=1
      echo 'Rollback could not restore one or more collection timer states.' >&2
    fi
    if [ -L "$current_path" ]; then
      if ! rollback_current_target="$(readlink -f "$current_path" 2>/dev/null)"; then
        rollback_failed=1
        echo 'Rollback could not verify the current target; candidate release was retained.' >&2
      elif [ "$rollback_current_target" = "$release_dir" ]; then
        rollback_failed=1
        echo 'Current still points to the candidate; candidate release was retained.' >&2
      fi
    fi
    if [ "$rollback_failed" = '0' ]; then
      sudo -n rm -rf -- "$scripts_next_dir" >/dev/null 2>&1
      rm -f -- "$next_link" "$archive_path"
      if [ "$candidate_created" = '1' ] && [ "$release_activated" != '1' ]; then
        rm -rf -- "$release_dir"
      fi
    else
      echo "Rollback artifacts were preserved for recovery: $release_dir and $snapshot_dir." >&2
    fi
    exit "$result"
  fi
  rm -f -- "$archive_path"
}

if ! sudo -n test -d "$runtime_dir" </dev/null; then
  echo "Persistent runtime directory is missing: $runtime_dir" >&2
  exit 1
fi
if [ ! -r "$archive_path" ]; then
  echo "Release archive is missing: $archive_path" >&2
  exit 1
fi
if [ -n "$backup_invocation" ] && [[ ! "$backup_invocation" =~ ^[a-fA-F0-9]{32}$ ]]; then
  echo 'Backup InvocationID must be 32 hexadecimal characters.' >&2
  exit 1
fi
if [ "$skip_backup" = '1' ] && [ -n "$backup_invocation" ]; then
  echo '--backup-invocation cannot be combined with --skip-backup.' >&2
  exit 1
fi

current_path="$app_dir/current"
trap finish_release EXIT
mkdir -p "$releases_dir"
if [ -L "$current_path" ]; then
  initial_current_kind='symlink'
  initial_current_link="$(readlink "$current_path")"
  previous_release="$(readlink -f "$current_path")"
elif [ -d "$current_path" ]; then
  initial_current_kind='directory'
  previous_release="$current_path"
  initial_current_inode="$(stat -c '%d:%i' "$current_path")"
fi

assert_current_unchanged() {
  case "$initial_current_kind" in
    symlink)
      [ -L "$current_path" ] &&
        [ "$(readlink "$current_path")" = "$initial_current_link" ] &&
        [ "$(readlink -f "$current_path")" = "$previous_release" ]
      ;;
    directory)
      [ -d "$current_path" ] && [ ! -L "$current_path" ] &&
        [ "$(stat -c '%d:%i' "$current_path")" = "$initial_current_inode" ]
      ;;
    absent)
      [ ! -e "$current_path" ] && [ ! -L "$current_path" ]
      ;;
  esac
}

mkdir -p "$release_dir"
candidate_created=1
tar -xzf "$archive_path" -C "$release_dir"
printf '%s\n' "$commit" > "$release_dir/.release-commit"

if [ ! -d "$release_dir/runtime/scripts" ]; then
  echo 'Candidate runtime/scripts is missing; shared scripts were not changed.' >&2
  exit 1
fi

(
  cd "$release_dir"
  npm ci
  npm run build
  npm prune --omit=dev
)

if [ "$install_service" = '1' ]; then
  sudo -n install -m 0644 "$release_dir/deploy/systemd/wendingtai-backup.service" /etc/systemd/system/wendingtai-backup.service </dev/null
  sudo -n install -m 0644 "$release_dir/deploy/systemd/wendingtai.service" /etc/systemd/system/wendingtai.service </dev/null
  sudo -n install -m 0644 "$release_dir/deploy/systemd/wendingtai-daily-collection.service" /etc/systemd/system/wendingtai-daily-collection.service </dev/null
  sudo -n install -m 0644 "$release_dir/deploy/systemd/wendingtai-daily-collection.timer" /etc/systemd/system/wendingtai-daily-collection.timer </dev/null
  sudo -n install -m 0644 "$release_dir/deploy/systemd/wendingtai-jiuyou-pool.service" /etc/systemd/system/wendingtai-jiuyou-pool.service </dev/null
  sudo -n install -m 0644 "$release_dir/deploy/systemd/wendingtai-jiuyou-pool.timer" /etc/systemd/system/wendingtai-jiuyou-pool.timer </dev/null
  sudo -n systemctl daemon-reload </dev/null >/dev/null 2>&1
fi

if [ "$skip_backup" != '1' ]; then
  if [ -n "$backup_invocation" ]; then
    backup_id="$(systemd_property InvocationID wendingtai-backup.service)" || {
      echo 'Could not read the backup service InvocationID.' >&2
      exit 1
    }
    if [ "$backup_id" != "$backup_invocation" ]; then
      echo 'The backup service InvocationID does not match --backup-invocation.' >&2
      exit 1
    fi
  else
    if ! sudo -n systemctl start wendingtai-backup.service </dev/null >/dev/null 2>&1; then
      echo 'SQLite backup failed; release was not switched.' >&2
      exit 1
    fi
    backup_invocation="$(systemd_property InvocationID wendingtai-backup.service)" || {
      echo 'Could not verify the completed SQLite backup InvocationID.' >&2
      exit 1
    }
    if [[ ! "$backup_invocation" =~ ^[a-fA-F0-9]{32}$ ]]; then
      echo 'The backup service returned an invalid InvocationID.' >&2
      exit 1
    fi
  fi

  backup_wait_attempt=0
  while :; do
    backup_state="$(systemd_property ActiveState wendingtai-backup.service)" || {
      echo 'Could not read the backup service ActiveState.' >&2
      exit 1
    }
    case "$backup_state" in
      activating|active)
        if [ "$backup_wait_attempt" -ge 86400 ]; then
          echo 'SQLite backup did not finish within 24 hours.' >&2
          exit 1
        fi
        backup_wait_attempt=$((backup_wait_attempt + 1))
        sleep 1
        ;;
      *) break ;;
    esac
  done

  completed_backup_id="$(systemd_property InvocationID wendingtai-backup.service)" || {
    echo 'Could not verify the final SQLite backup InvocationID.' >&2
    exit 1
  }
  backup_result="$(systemd_property Result wendingtai-backup.service)" || {
    echo 'Could not verify the SQLite backup result.' >&2
    exit 1
  }
  backup_status="$(systemd_property ExecMainStatus wendingtai-backup.service)" || {
    echo 'Could not verify the SQLite backup exit status.' >&2
    exit 1
  }
  if [ "$completed_backup_id" != "$backup_invocation" ] || [ "$backup_result" != 'success' ] || [ "$backup_status" != '0' ]; then
    echo 'SQLite backup did not finish successfully with the expected InvocationID; release was not switched.' >&2
    exit 1
  fi
fi

read_timer_state() {
  timer_state="$(systemd_property ActiveState "$1")" || return 1
  case "$timer_state" in
    active|activating) printf '1' ;;
    inactive|failed) printf '0' ;;
    *) echo "Cannot safely determine timer state for $1: $timer_state" >&2; return 1 ;;
  esac
}

optional_unit_present() {
  unit_load_state="$(systemd_property LoadState "$1")" || return 1
  case "$unit_load_state" in
    loaded) printf '1' ;;
    not-found) printf '0' ;;
    *) echo "Cannot safely determine load state for $1: $unit_load_state" >&2; return 1 ;;
  esac
}

daily_timer_active="$(read_timer_state wendingtai-daily-collection.timer)" || {
  echo 'Could not record the daily collection timer state.' >&2
  exit 1
}
jiuyou_timer_active="$(read_timer_state wendingtai-jiuyou-pool.timer)" || {
  echo 'Could not record the Jiuyou timer state.' >&2
  exit 1
}
supreme_timer_present="$(optional_unit_present wendingtai-supreme-daily.timer)" || {
  echo 'Could not determine whether the Supreme daily timer is installed.' >&2
  exit 1
}
if [ "$supreme_timer_present" = '1' ]; then
  supreme_timer_active="$(read_timer_state wendingtai-supreme-daily.timer)" || {
    echo 'Could not record the Supreme daily timer state.' >&2
    exit 1
  }
fi
timer_state_saved=1
sudo -n systemctl stop wendingtai-daily-collection.timer </dev/null
sudo -n systemctl stop wendingtai-jiuyou-pool.timer </dev/null
if [ "$supreme_timer_present" = '1' ]; then
  sudo -n systemctl stop wendingtai-supreme-daily.timer </dev/null
fi

verify_stopped_timer() {
  stopped_state="$(systemd_property ActiveState "$1")" || return 1
  case "$stopped_state" in
    inactive|failed) return 0 ;;
    *) echo "Timer $1 did not stop (ActiveState=$stopped_state)." >&2; return 1 ;;
  esac
}
verify_stopped_timer wendingtai-daily-collection.timer || {
  echo 'Could not confirm that the daily collection timer is stopped.' >&2
  exit 1
}
verify_stopped_timer wendingtai-jiuyou-pool.timer || {
  echo 'Could not confirm that the Jiuyou timer is stopped.' >&2
  exit 1
}
if [ "$supreme_timer_present" = '1' ]; then
  verify_stopped_timer wendingtai-supreme-daily.timer || {
    echo 'Could not confirm that the Supreme daily timer is stopped.' >&2
    exit 1
  }
fi

check_collector_inactive() {
  collector_state="$(systemd_property ActiveState "$1")" || return 1
  case "$collector_state" in
    inactive|failed) return 0 ;;
    *) echo "Collector service $1 is busy (ActiveState=$collector_state)." >&2; return 2 ;;
  esac
}
service_user="$(systemd_property User wendingtai.service)" || {
  echo 'Could not determine the web service user; website was not stopped.' >&2
  exit 1
}
if [ -z "$service_user" ]; then service_user='root'; fi
assert_collector_idle() {
  check_collector_inactive wendingtai-daily-collection.service || {
    echo 'Daily collector workload is active or could not be checked.' >&2
    return 1
  }
  check_collector_inactive wendingtai-jiuyou-pool.service || {
    echo 'Jiuyou workload is active or could not be checked.' >&2
    return 1
  }
  supreme_service_present="$(optional_unit_present wendingtai-supreme-daily.service)" || {
    echo 'Could not determine whether the Supreme daily service is installed.' >&2
    return 1
  }
  if [ "$supreme_service_present" = '1' ]; then
    check_collector_inactive wendingtai-supreme-daily.service || {
      echo 'Supreme daily workload is active or could not be checked.' >&2
      return 1
    }
  fi
  pgrep_status="$(sudo -n sh -c 'pgrep -u "$1" -f "$2" >/dev/null 2>&1; result=$?; printf "%s" "$result"; [ "$result" -le 1 ]' \
    sh "$service_user" '(^|[ /])python[0-9.]*( |$)')" || {
    echo 'Could not confirm there are no service-user Python processes.' >&2
    return 1
  }
  if [ "$pgrep_status" = '0' ]; then
    echo "A Python process is still running as service user $service_user." >&2
    return 1
  elif [ "$pgrep_status" != '1' ]; then
    echo "Could not confirm there are no service-user Python processes (pgrep exit=$pgrep_status)." >&2
    return 1
  fi
  return 0
}
assert_collector_idle || {
  echo 'Collector workload is active or could not be checked; website was not stopped.' >&2
  exit 1
}

(
  cd "$release_dir"
  python3 -m venv "$python_venv"
  "$python_venv/bin/python" -m pip install --disable-pip-version-check --requirement "$release_dir/requirements.txt"
)

if ! sudo -n test -d "$runtime_dir/scripts" </dev/null; then
  echo 'Persistent runtime/scripts is missing; release was not switched.' >&2
  exit 1
fi
if [ "$skip_backup" != '1' ]; then
  sudo -n mkdir -p "$snapshot_dir"
  if [ -e "$snapshot_dir/runtime-scripts" ]; then
    echo 'A runtime/scripts rollback snapshot already exists for this release ID; refusing to overwrite it.' >&2
    exit 1
  fi
  sudo -n cp -a "$runtime_dir/scripts" "$snapshot_dir/runtime-scripts"
fi
sudo -n cp -a "$release_dir/runtime/scripts" "$scripts_next_dir"

# Recheck after pip and snapshot preparation; a new process could still start
# between this observation and systemctl stop, so stop remains fail-closed on error.
assert_collector_idle || {
  echo 'Collector workload started during preparation; website was not stopped.' >&2
  exit 1
}
if ! assert_current_unchanged; then
  echo 'The current release target changed during preparation; website was not stopped.' >&2
  exit 1
fi

web_stop_started=1
sudo -n systemctl stop wendingtai.service </dev/null
shared_scripts_change_started=1
sudo -n mv -- "$runtime_dir/scripts" "$scripts_previous_dir"
sudo -n mv -- "$scripts_next_dir" "$runtime_dir/scripts"

rm -rf -- "$release_dir/runtime"
ln -s "$runtime_dir" "$release_dir/runtime"

if [ "$initial_current_kind" = 'directory' ]; then
  legacy_dir="$releases_dir/legacy-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$current_path" "$legacy_dir"
  legacy_current_moved=1
  current_mutation_started=1
  previous_release="$legacy_dir"
elif [ "$initial_current_kind" = 'absent' ]; then
  legacy_dir="$releases_dir/legacy-$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$legacy_dir"
  (
    cd "$app_dir"
    tar \
      --exclude='./runtime' \
      --exclude='./releases' \
      --exclude='./current' \
      --exclude='./.current-next' \
      -cf - .
  ) | (
    cd "$legacy_dir"
    tar -xf -
  )
  ln -s "$runtime_dir" "$legacy_dir/runtime"
  previous_release="$legacy_dir"
fi

if [ -e "$next_link" ] || [ -L "$next_link" ]; then rm -f -- "$next_link"; fi
current_mutation_started=1
ln -s "$release_dir" "$next_link"
mv -Tf "$next_link" "$app_dir/current"

if ! sudo -n systemctl start wendingtai.service </dev/null >/dev/null 2>&1; then
  echo 'Service start failed. Previous release, scripts, and timers will be restored.' >&2
  exit 1
fi

if ! wait_for_health "$release_dir"; then
  echo 'Health check failed. Previous release, scripts, and timers will be restored.' >&2
  exit 1
fi

if ! restore_timers; then
  echo 'Could not restore collection timer states after the release.' >&2
  exit 1
fi

if [ "$install_service" = '1' ]; then
  sudo -n systemctl enable --now wendingtai-daily-collection.timer
fi

release_activated=1
sudo -n rm -rf -- "$scripts_previous_dir"
current_release="$(readlink -f "$app_dir/current")"
retained=0
while IFS= read -r release_name; do
  candidate="$releases_dir/$release_name"
  if [ "$candidate" = "$current_release" ] || [ "$candidate" = "$previous_release" ]; then
    retained=$((retained + 1))
    continue
  fi
  if [ "$retained" -lt "$keep_releases" ]; then
    retained=$((retained + 1))
    continue
  fi
  rm -rf -- "$candidate"
done < <(find "$releases_dir" -mindepth 1 -maxdepth 1 -type d -name 'release-*' -printf '%f\n' | sort -r)

rm -f "$archive_path"
printf 'Released %s. Previous release: %s. Retained candidates: %s.\n' "$release_id" "$previous_release" "$keep_releases"
trap - EXIT
`
