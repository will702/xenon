# Releasing to Cloudflare

From a clean `main` whose CI is green.

## Before

1. Note the running version: `wrangler deployments status`.
2. Note the database bookmark: `wrangler d1 time-travel info xenon`.
3. Export the database to a file outside the repository: `wrangler d1 export xenon --remote --output <file>`. It holds user data, so keep it private.

## Release

1. `npm ci && npm run build`
2. `wrangler d1 migrations apply DB --remote`. Migrations only add, so the running version keeps working. Apply them before deploying.
3. `wrangler deploy`
4. `wrangler secret put XENON_FEATURES` with the whole list, comma separated. The value replaces the old one.

## Check

- `GET /api/health` answers `{"ok":true}`.
- `XENON_URL=https://<address> npm run e2e` passes. It makes one guest workspace with sample data.
- `wrangler tail` through one five-minute Cron run shows no errors.
- After turning on `webhooks`: add a real destination in Connect and press **Send test**.
- After turning on `tickets`: send one ticket to a test tracker.

## Going back

`wrangler rollback <version>` and put the old `XENON_FEATURES` back. New tables and columns can stay. Restoring the database loses what was written since the bookmark, so do it only if the data itself is wrong.
