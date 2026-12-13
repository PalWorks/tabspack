# Sync: the contract between the extension and the sync server

Written 2026-12-13T14:45:16+00:00 for task T-719 (cross-browser sync, first release). The extension (`src/core/sync/`) and the server (`server/sync-worker/`) are built against this file. If either side needs something different, change this file first, in the same commit.

The first release lets a person see the open tabs of their other browsers and devices and open them here, through the existing import preview. It has no send-to-device and no billing. Both come later, each in its own pull request.

## 1. Shape

Each install writes only its own record: an encrypted copy of its open tabs. The server stores opaque blobs and never merges, parses or reads them. Nothing is decrypted anywhere but in the extension.

```
 install A ──PUT own record──▶ ┌──────────────┐ ◀──PUT own record── install B
                               │ sync worker  │
 install A ◀─GET B's record──  │ D1: index    │  ──GET A's record─▶ install B
                               │ R2: records  │
                               └──────────────┘
```

## 2. Host and permission

- Origin: `https://tabspack-sync.palworks.ai`. Checked unused on 2026-12-13 (no DNS record).
- The extension declares it in `SYNC_ORIGIN` in `src/core/sync/transport.ts`, exactly as `export const SYNC_ORIGIN = "https://tabspack-sync.palworks.ai";`. `scripts/lint.mjs` reads it from there and checks it against both manifests' `optional_host_permissions` and `server/sync-worker/wrangler.toml`.
- It is an optional host permission, requested only when the person presses Sign in. On Firefox the request also asks for the data collection categories `browsingActivity` and `personallyIdentifyingInfo`. Firefox 115 to 139 reject the `data_collection` key: retry without it in the same click, as the support pane does.
- `fetch` to this origin happens only in `src/core/sync/transport.ts`, the second and last file allowed to make a request. Every request uses `credentials: "omit"`, `referrerPolicy: "no-referrer"`, `cache: "no-store"`, and a timeout.
- A default install holds no sync permission and makes no sync request until sign-in.

## 3. HTTP API

All bodies are JSON unless stated. Authenticated routes take `Authorization: Bearer <token>`. Errors are `{"error": "<code>"}` with the status below. Unknown routes return 404 `{"error":"not_found"}`.

### Table S1: Routes

| Method and path | Auth | Request | Success | Errors |
|---|---|---|---|---|
| `POST /v1/auth/start` | none | `{"email"}` | 200 `{"ok":true}`, the same for known and unknown emails | 400 `bad_email`; 429 `rate_limited` with `retryAfter` seconds; 503 `mail_unavailable` (Resend failed or the daily mail cap was reached: no code is stored) |
| `POST /v1/auth/verify` | none | `{"email","code","deviceId"}` | 200 `{"token","accountId","isNew"}`. Creates the account on first verify. Sets the token's `fresh_until` to now + 10 min | 400 `bad_request`; 401 `invalid_code` (a wrong code counts an attempt; the 5th wrong attempt or expiry invalidates the code); 409 `device_cap` when this deviceId is new and the account already has `DEVICE_CAP` devices |
| `POST /v1/auth/reauth` | token | `{"code"}` (sent with `/v1/auth/start` to the account email) | 200 `{"ok":true}`, sets `fresh_until` = now + 10 min | 401 `invalid_code` |
| `GET /v1/keys` | token | | 200 `{"keyId","salt","wrapped","iterations"}` (base64url) | 404 `no_key` |
| `PUT /v1/keys` | token | `{"keyId","salt","wrapped","iterations","replaces"}` | 201 when there was no key. 200 when replacing | 403 `reauth_required` when a key exists and the token is not fresh; 409 `key_mismatch` when `replaces` is not the current keyId |
| `GET /v1/devices` | token | | 200 `{"self","cap","devices":[{"deviceId","keyId","counter","size","label","updatedAt","lastSeenAt"}]}`. Times are epoch ms; `label` is a base64url envelope (section 5) | 401 |
| `PUT /v1/devices/:id` | token | body: the record envelope, `application/octet-stream`. Headers `X-Key-Id`, `X-Counter`, `X-Label` (base64url label envelope) | 200 `{"ok":true}` | 403 `not_your_device` (a token writes only its own deviceId); 409 `key_mismatch`; 409 `stale_counter` (counter not greater than the stored one); 413 `too_large` (over `MAX_RECORD_BYTES`); 413 `account_quota` (account total over `MAX_ACCOUNT_BYTES`); 503 `storage_unavailable` (R2 put failed, index unchanged) |
| `GET /v1/devices/:id` | token | | 200 the record envelope, with `X-Key-Id` and `X-Counter` headers | 404 when the device is not in this account or has no record |
| `DELETE /v1/devices/:id` | token | | 200 `{"ok":true}`. Own id: sign out (record, index row and own token deleted). Another id: that device's record, index row and tokens deleted | 404 |
| `DELETE /v1/account/data` | token | | 200 `{"ok":true}`. Reset sync: deletes the key and every record and index row. Tokens stay, so devices remain signed in and are asked for a new passphrase | 403 `reauth_required` |

Every authenticated request updates the token's and the device's `last_seen_at`. A missing, unknown or revoked token returns 401 `unauthorized` on every route.

### Table S2: Limits (wrangler vars, not code)

| Var | Default | Meaning |
|---|---|---|
| `DEVICE_CAP` | 10 | Devices per account |
| `MAX_RECORD_BYTES` | 5000000 | One record envelope |
| `MAX_ACCOUNT_BYTES` | 50000000 | Sum of an account's records |
| `STALE_DAYS` | 180 | A device not seen for this long is purged by the daily cron |
| `MAIL_DAILY_CAP` | 500 | Sign-in emails per UTC day, across all accounts |

Sign-in rate limits, fixed in code: 1 code per email per 60 s, 5 per email per UTC day, 20 starts per IP per hour. Codes are 6 digits, valid 10 minutes, at most 5 attempts.

## 4. Server storage

- D1 holds the index, accounts, tokens, codes and rate counters. R2 holds records under key `<accountId>/<deviceId>`. Write order on PUT: R2 first, then the index row, so the index never points at a missing object.
- Codes are stored as `SHA-256(code + ":" + email + ":" + CODE_PEPPER)`, where `CODE_PEPPER` is a secret. Tokens are 32 random bytes, base64url, stored as SHA-256. Emails are lowercased and trimmed.
- Sign-in mail is sent through Resend from a sender address of its own (`SYNC_MAIL_FROM`), not the support sender. `RESEND_API_KEY` and `CODE_PEPPER` are Cloudflare secrets, never in the repository.
- A daily cron purges devices unseen for `STALE_DAYS` (record, index row and tokens) and deletes expired codes and old rate events.

```sql
CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
  key_id TEXT, key_salt TEXT, key_wrapped TEXT, key_iterations INTEGER, key_updated_at INTEGER);
CREATE TABLE codes (id INTEGER PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0);
CREATE INDEX codes_email ON codes (email, created_at);
CREATE TABLE tokens (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, fresh_until INTEGER NOT NULL DEFAULT 0);
CREATE INDEX tokens_account ON tokens (account_id, device_id);
CREATE TABLE devices (account_id TEXT NOT NULL, device_id TEXT NOT NULL, key_id TEXT, counter INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0, label TEXT, updated_at INTEGER, last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, device_id));
CREATE TABLE rate_events (bucket TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX rate_events_bucket ON rate_events (bucket, at);
CREATE TABLE mail_daily (day TEXT PRIMARY KEY, count INTEGER NOT NULL);
```

The verify step creates the `devices` row with `last_seen_at` and no record, which is what the device cap counts.

## 5. Encryption

All of this happens in the extension, with WebCrypto only. No library.

- **Key derivation.** Passphrase of at least 12 characters, normalised NFKC. PBKDF2-HMAC-SHA256, 600,000 iterations, 16 random bytes of salt per account. The result is a key-encryption key (AES-GCM 256).
- **Data key.** One random AES-GCM 256 key per account, identified by `keyId` (16 random bytes, base64url). It is wrapped by the key-encryption key: `wrapped = base64url(iv(12) || AES-GCM(raw data key))`, with additional data `tabspack-sync/v1|key|<accountId>|<keyId>`. After unwrapping, the data key is imported as a non-extractable `CryptoKey` and kept in IndexedDB (database `tabspack-sync`, store `keys`). The raw bytes are never stored. Sign out and Reset delete it.
- **Wrong passphrase.** An AES-GCM failure on unwrap. Show it, store nothing.
- **Key replacement** (changing the passphrase): the client first unwraps the current key with the current passphrase, then needs a fresh token (`/v1/auth/reauth`), then sends `PUT /v1/keys` with `replaces`.
- **Envelope**, used for records and labels:

```
"TPS1" (4 bytes) | version u8 = 1 | flags u8 (bit 0: gzip) | keyId length u8 | keyId (utf-8) | iv (12) | ciphertext with tag
```

- **Additional data**, binding each envelope to where it belongs: `tabspack-sync/v1|<kind>|<accountId>|<deviceId>|<keyId>|<counter>`, where `kind` is `record` or `label`. A record served under the wrong device, key or counter fails to decrypt.
- **Record plaintext:** gzip (`CompressionStream`) of a TabsPack file (`stringify(toFile(session))`, the same text a snapshot stores). **Label plaintext:** JSON `{"name","browser","os","extensionVersion"}`, not compressed.
- **Counter:** starts at 1 and goes up by one on every upload. The client remembers the highest counter seen per remote device and refuses a lower one (rollback).
- **Key id mismatch:** when the account's `keyId` (from `GET /v1/keys`) differs from the one held locally, the device stops uploading and asks for the passphrase again. Records under another keyId show as "Can't read this device".

## 6. Client behaviour

- **Capture:** the sync engine takes its own capture with `collectSession(adapter, { scope: "all_windows", includeIncognito: false })`. It never reads the recovery copy and does not depend on the recovery copy setting.
- **When it uploads:** a tab change schedules alarm `tabspack-sync` 30 s later. When it fires:
  - Not signed in, no key, or no host permission: stop.
  - Signature unchanged since the last upload: stop.
  - Less than 5 minutes since the last upload: re-arm the alarm for the remaining time (the trailing upload).
  - Otherwise: upload, counter + 1.
- **When it reads:** other devices are fetched only when the popup or the manager opens. The last list is cached in `storage.local`, with decrypted labels and its fetch time, and shown at once, then refreshed.
- **Opening tabs:** a remote record is decrypted and gunzipped, then passed to `loadPack` exactly like an imported file, including URL scheme filtering. Open here goes to the import preview. Nothing opens a tab without it (DOMAIN business rule 4).
- **Error states,** each with a next step:
  - Offline: the last list, with "as of" and its time.
  - 401: Sign in again.
  - A record that fails to decrypt or has an unknown version: "Can't read this device" on that row only.
  - 409 `device_cap`: Remove a device to add this one.
  - 413 `too_large`: too many tabs to sync from this device, with the count.
  - Wrong passphrase: retry.
  - Key mismatch: enter your passphrase to keep syncing.
- **Also, as built (2026-12-13):**
  - Requests use `redirect: "error"`, so a token never follows a redirect.
  - An empty capture is never uploaded.
  - The page uploads once right after the passphrase is set, rather than waiting for a tab change.
  - On `stale_counter` the engine catches up to the server's counter and retries once.
  - Opening the popup or the manager also calls `GET /v1/keys`; `no_key` counts as a key mismatch.
  - Sign out refuses while offline, so no record is left on the server without a token to delete it.
  - Server side: malformed input is 400 `bad_request`; deviceId is 1 to 128 characters of `[A-Za-z0-9_-]`; Reset keeps bare device rows for devices still holding tokens; rate buckets store peppered hashes, never raw IPs or emails.
- **Storage keys:** `syncState` (accountId, deviceId, deviceName, email, keyId, lastUploadAt, lastSignature, counter, seenCounters, lastError), `syncToken`, `syncCache`. All in `storage.local`, through the adapter.

## 7. What the server can see

The email address, random account, device and key ids, record sizes, counters and timestamps. It cannot see tab URLs, titles, device names, browsers or operating systems. Whoever holds the database can attempt to guess passphrases offline against the wrapped key, which is why the 12-character minimum and the 600,000 iterations exist.
