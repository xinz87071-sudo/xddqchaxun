# Release and Edge Cache

## Atomic release

The release utility creates a candidate from the pushed Git commit, starts the SQLite backup service, builds the frontend and standalone Node API, removes all development dependencies with `npm prune --omit=dev`, switches `/srv/wendingtai/current` atomically, restarts the service, and restores the previous release if the local health check fails. Persistent state is always the existing `/srv/wendingtai/runtime` directory and is never packaged or overwritten. The production unit runs `dist-server/index.mjs`; Vite is never a production process.

The first cutover must install the versioned service unit and point the active Nginx or Caddy static root at `/srv/wendingtai/current/dist`. Install and validate the selected proxy configuration first; do not run both proxies.

## Daily full collection

When installed with `--install-service`, the release also installs and enables
`wendingtai-daily-collection.timer`. It triggers every day at **02:00 Beijing
time** (`Asia/Shanghai`, `Persistent=true`) and runs the two full updates in
order: all existing alliance power first, then all existing alliance members.
The member collector keeps its existing China-date boundary stop condition.
The timer does not use a random delay. It uses the persistent runtime and
bounded concurrency from `/etc/wendingtai/wendingtai.env`; credentials are
loaded by the existing server-side account pool and are never passed as
command-line arguments. The timer and manual full-update entry points share
`/srv/wendingtai/runtime/locks/daily-collection.lock` through `flock`, so a
crash releases the lock automatically and concurrent starts cannot overlap.

Inspect the schedule without starting a collection:

```bash
systemctl is-enabled wendingtai-daily-collection.timer
systemctl is-active wendingtai-daily-collection.timer
systemctl list-timers wendingtai-daily-collection.timer --all
systemctl status wendingtai-daily-collection.service
```

The service is oneshot and should normally be `inactive` between runs. Manual
full-update buttons are rejected while it is active. To remove the schedule:

```bash
sudo systemctl disable --now wendingtai-daily-collection.timer
sudo rm /etc/systemd/system/wendingtai-daily-collection.service
sudo rm /etc/systemd/system/wendingtai-daily-collection.timer
sudo systemctl daemon-reload
```

```powershell
node deploy/scripts/release.mjs --host <host> --user <user> --dry-run
node deploy/scripts/release.mjs --host <host> --user <user> --install-service
```

The utility requires a clean, already-pushed checkout, a known SSH host key, SSH key or agent authentication, and non-interactive `sudo` permission for the backup and service operations. It intentionally has no password, token, Cookie, or login-material option.

The backup service keeps the seven newest `backup-*` snapshots by default. Set
`WENDINGTAI_BACKUP_RETENTION_COUNT` in the server environment to change the
count. Manual migration snapshots such as `pre-import-*` and
`pre-final-switch-*` are not removed by this policy.

The server retains the requested number of recent candidate directories plus the active and immediate rollback versions. Cleanup is restricted to generated `release-*` directories below `/srv/wendingtai/releases`; persistent runtime data is outside that boundary.

## Cloudflare HTML cache

Import or reproduce `cloudflare/cache-rules.json` as a Cache Rule. It caches only browser navigations that accept HTML for 60 seconds at the edge while forcing browser revalidation. `/api/`, `/local-data/`, `/local-admin/`, and `/healthz` are explicitly excluded.

After publishing a release, purge the HTML URLs or the zone cache. Do not add API or role-dependent local-data responses to this rule.
