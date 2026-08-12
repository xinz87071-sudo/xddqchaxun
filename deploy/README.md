# Release and Edge Cache

## Atomic release

The release utility creates a candidate from the pushed Git commit, starts the SQLite backup service, builds the frontend and standalone Node API, removes all development dependencies with `npm prune --omit=dev`, switches `/srv/wendingtai/current` atomically, restarts the service, and restores the previous release if the local health check fails. Persistent state is always the existing `/srv/wendingtai/runtime` directory and is never packaged or overwritten. The production unit runs `dist-server/index.mjs`; Vite is never a production process.

The first cutover must install the versioned service unit and point the active Nginx or Caddy static root at `/srv/wendingtai/current/dist`. Install and validate the selected proxy configuration first; do not run both proxies.

```powershell
node deploy/scripts/release.mjs --host <host> --user <user> --dry-run
node deploy/scripts/release.mjs --host <host> --user <user> --install-service
```

The utility requires a clean, already-pushed checkout, a known SSH host key, SSH key or agent authentication, and non-interactive `sudo` permission for the backup and service operations. It intentionally has no password, token, Cookie, or login-material option.

The server retains the requested number of recent candidate directories plus the active and immediate rollback versions. Cleanup is restricted to generated `release-*` directories below `/srv/wendingtai/releases`; persistent runtime data is outside that boundary.

## Cloudflare HTML cache

Import or reproduce `cloudflare/cache-rules.json` as a Cache Rule. It caches only browser navigations that accept HTML for 60 seconds at the edge while forcing browser revalidation. `/api/`, `/local-data/`, `/local-admin/`, and `/healthz` are explicitly excluded.

After publishing a release, purge the HTML URLs or the zone cache. Do not add API or role-dependent local-data responses to this rule.
