const DEFAULT_APP_DIR = '/srv/wendingtai'
const DEFAULT_KEEP_RELEASES = 5

export function parseReleaseArguments(argv, environment = process.env) {
  const options = {
    host: environment.WENDINGTAI_DEPLOY_HOST || '',
    user: environment.WENDINGTAI_DEPLOY_USER || '',
    appDir: environment.WENDINGTAI_DEPLOY_APP_DIR || DEFAULT_APP_DIR,
    installService: false,
    skipBackup: false,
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
    else throw new Error(`Unknown release option: ${argument}`)
    index += 1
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
releases_dir="$app_dir/releases"
runtime_dir="$app_dir/runtime"
python_venv="$app_dir/venv"
release_id="release-$(date -u +%Y%m%dT%H%M%SZ)-$commit"
release_dir="$releases_dir/$release_id"
next_link="$app_dir/.current-next"

wait_for_health() {
  for attempt in $(seq 1 120); do
    if node "$release_dir/deploy/scripts/check_health.mjs" http://127.0.0.1:5199/healthz >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

if [ ! -d "$runtime_dir" ]; then
  echo "Persistent runtime directory is missing: $runtime_dir" >&2
  exit 1
fi
if [ ! -r "$archive_path" ]; then
  echo "Release archive is missing: $archive_path" >&2
  exit 1
fi

mkdir -p "$releases_dir"
current_path="$app_dir/current"
previous_release=''
if [ -L "$current_path" ] && [ -e "$current_path" ]; then
  previous_release="$(readlink -f "$current_path")"
elif [ -d "$current_path" ]; then
  legacy_dir="$releases_dir/legacy-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$current_path" "$legacy_dir"
  ln -s "$legacy_dir" "$current_path"
  previous_release="$legacy_dir"
else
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
  ln -s "$legacy_dir" "$current_path"
  previous_release="$legacy_dir"
fi

mkdir -p "$release_dir"
release_activated=0
cleanup_candidate() {
  rm -f "$archive_path"
  if [ "$release_activated" != '1' ] && [ -d "$release_dir" ]; then rm -rf -- "$release_dir"; fi
}
trap cleanup_candidate EXIT
tar -xzf "$archive_path" -C "$release_dir"
# The service resolves XDDQ_RUNTIME_ROOT to the persistent runtime directory.
# Keep that state intact while updating only the versioned runtime scripts from
# the candidate release, then link the candidate back to the persistent root.
sudo -n mkdir -p "$runtime_dir/scripts"
sudo -n cp -a "$release_dir/runtime/scripts/." "$runtime_dir/scripts/"
rm -rf -- "$release_dir/runtime"
ln -s "$runtime_dir" "$release_dir/runtime"
printf '%s\n' "$commit" > "$release_dir/.release-commit"

(
  cd "$release_dir"
  npm ci
  npm run build
  npm prune --omit=dev
  python3 -m venv "$python_venv"
  "$python_venv/bin/python" -m pip install --disable-pip-version-check --requirement "$release_dir/requirements.txt"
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
  if ! sudo -n systemctl start wendingtai-backup.service </dev/null >/dev/null 2>&1; then
    echo 'SQLite backup failed; release was not switched.' >&2
    exit 1
  fi
fi
if [ -e "$next_link" ] || [ -L "$next_link" ]; then rm -f -- "$next_link"; fi
ln -s "$release_dir" "$next_link"
mv -Tf "$next_link" "$app_dir/current"

if ! sudo -n systemctl restart wendingtai.service </dev/null >/dev/null 2>&1; then
  if [ -e "$next_link" ] || [ -L "$next_link" ]; then rm -f -- "$next_link"; fi
  ln -s "$previous_release" "$next_link"
  mv -Tf "$next_link" "$app_dir/current"
  sudo -n systemctl restart wendingtai.service </dev/null >/dev/null 2>&1 || true
  echo 'Service restart failed. Previous release was restored.' >&2
  exit 1
fi

if ! wait_for_health; then
  if [ -e "$next_link" ] || [ -L "$next_link" ]; then rm -f -- "$next_link"; fi
  ln -s "$previous_release" "$next_link"
  mv -Tf "$next_link" "$app_dir/current"
  sudo -n systemctl restart wendingtai.service </dev/null >/dev/null 2>&1 || true
  wait_for_health || true
  echo 'Health check failed. Previous release was restored.' >&2
  exit 1
fi

if [ "$install_service" = '1' ]; then
  sudo -n systemctl enable --now wendingtai-daily-collection.timer
fi

release_activated=1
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
