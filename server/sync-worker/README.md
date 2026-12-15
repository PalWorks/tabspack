# The TabsPack sync worker

Written 2026-12-13T14:55:02+00:00 for task T-719. Updated 2026-12-14T20:12:52+00:00 for task
T-723: the inbox (migration `0003_inbox.sql`, four routes, three vars), not yet
deployed. `npm run sync:deploy` applies the migration before it deploys.
Updated 2026-12-15T02:42:39+00:00 after the audit of T-723: the inbox counts against the account
(`MAX_ACCOUNT_COMMAND_BYTES`, 413 `account_quota`), sending is limited to 120
commands per account per hour (429 `rate_limited`), and an expired command is
deleted on the account's next inbox request instead of waiting for the cron.
No migration: the limit reuses `rate_events`.

**Deployed 2026-12-13** (updated 2026-12-13T17:22:38+00:00). The worker runs at
`tabspack-sync.palworks.ai` with its D1 database, R2 bucket, both secrets and
the hourly cron. Checked live: an unknown route answers 404, `/v1/devices`
without a token 401, the extension's preflight 204, and `POST /v1/auth/start`
sends a real code email. The unit suite (`test/unit/sync-worker.test.ts`) runs
it in node against SQLite, an in-memory R2 and a fake Resend, and
`scripts/e2e-sync.mjs` drove two profiles against `wrangler dev`. The first
sign-in from a real extension against the deployed worker is MANUAL-CHECKS
row 7, not yet done.

Each TabsPack install that signs in to sync uploads one encrypted record of
its own open tabs here, and reads the records of the other installs on the same
account. Since T-723 an install can also leave a sealed command (open these
addresses, close these tabs) in another install's inbox, which that install
reads, applies and marks done. The worker stores opaque bytes: it never
parses, merges or decrypts a record, a device label or a command. Encryption
happens only in the extension.

## The contract

`docs/SYNC.md` is the contract between the extension and this worker. Its
Table S1 lists every route, status and error code, Table S2 the limits, and
section 4 the storage, including the exact SQL the migrations in `migrations/`
produce.
If this worker has to differ, change `docs/SYNC.md` first, in the same commit.

## What it is made of

| | |
|---|---|
| Worker | `tabspack-sync`, on the account pinned in `wrangler.toml` |
| Hostname | `tabspack-sync.palworks.ai`, a Cloudflare custom domain created by `wrangler deploy` |
| D1 | `tabspack-sync`, binding `DB`: accounts, tokens, codes, rate counters, join requests, one row per device, and the inbox of sealed commands (`commands`) |
| R2 | binding `RECORDS`: one object per device, key `<accountId>/<deviceId>` |
| Secrets | `RESEND_API_KEY` (a Resend sending_access key for `palworks.ai`) and `CODE_PEPPER` (random, 32 bytes or more) |
| Vars | the Table S2 limits (including the inbox's `MAX_COMMAND_BYTES`, `INBOX_MAX_PENDING`, `COMMAND_TTL_DAYS` and `MAX_ACCOUNT_COMMAND_BYTES`) and `SYNC_MAIL_FROM`, the sign-in sender, apart from the support sender |
| Cron | hourly at 17 minutes past: purges devices unseen for `STALE_DAYS` (with the commands they sent or received), expired codes, expired join requests, expired commands (pending after `COMMAND_TTL_DAYS`, done after 7 days) and rate events older than two days. Every inbox route also deletes its own account's expired commands first, so the cron only sweeps accounts nobody reads |

Codes are stored as a peppered SHA-256, tokens as SHA-256, and IP addresses
only as peppered hashes inside rate counters that the cron deletes after two
days.

## First-time setup

From the repository root, logged in with `npx wrangler login`:

```
npx wrangler d1 create tabspack-sync          # prints the database id
npx wrangler r2 bucket create tabspack-sync   # or any bucket name you choose
```

Then create `server/sync-worker/.env`, which is never committed:

```
CLOUDFLARE_ACCOUNT_ID=<from npx wrangler whoami>
SYNC_D1_ID=<the database id printed above>
SYNC_R2_BUCKET=<the bucket name>
```

These are not credentials, but this repository is public and there is no
reason to publish which account anything runs on, so `wrangler.toml` carries
`__PLACEHOLDER__` values and the deploy script fills them in.

Set the two secrets once; they survive every deploy. Each command prompts for
the value, so it never lands in shell history:

```
npx wrangler secret put RESEND_API_KEY --name tabspack-sync
npx wrangler secret put CODE_PEPPER --name tabspack-sync
npx wrangler secret put HEALTH_WEBHOOK_URL --name tabspack-sync   # optional: failures go to the "TP: System Health" Chat space, ADR-066
```

`SYNC_MAIL_FROM` in `wrangler.toml` must be a sender Resend accepts for the
domain. Changing `CODE_PEPPER` later ends codes in flight and resets the rate
counters; tokens are unaffected.

## Deploying

```
npm run sync:deploy     # applies pending D1 migrations, then deploys
npm run sync:check      # the same render, then wrangler deploy --dry-run; applies nothing
```

**Not `wrangler deploy` directly.** `scripts/deploy-sync.mjs` renders the ids
from `.env` into `wrangler.generated.toml`, runs wrangler with it, and deletes
it whether or not the run worked.

A schema change is a new file in `migrations/`, never an edit to one already
applied, and a change to `docs/SYNC.md` section 4 first.

## Check it after deploying

```
curl -i https://tabspack-sync.palworks.ai/v1/devices
```

`401` with `{"error":"unauthorized"}`. Anything else (an HTML page, a 200)
means the host serves something other than this worker. After the T-723
deploy, `curl -i https://tabspack-sync.palworks.ai/v1/inbox` answers the same
401: the route exists and wants a token. Locally, `node scripts/e2e-sync.mjs`
applies all three migrations under `wrangler dev` and copies and moves tabs
between two Chromium profiles through the inbox. Then sign in from a
real install and confirm the code mail arrives.

## How many use it

```
npm run sync:tally
```

Prints three numbers and nothing else: accounts, devices seen in the last 7
days, devices seen in the last 30 days. It reads `CLOUDFLARE_ACCOUNT_ID` and
`SYNC_D1_ID` from `.env`, runs one `COUNT(*)` query through
`wrangler d1 execute --remote --json`, and prints no id and no email.
