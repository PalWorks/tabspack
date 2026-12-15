# Sync: the contract between the extension and the sync server

Written 2026-12-13T14:45:16+00:00 for task T-719 (cross-browser sync, first release). Updated 2026-12-13T18:50:24+00:00 for task T-720 (sync without a passphrase, ADR-053): the passphrase is gone, the first device makes the data key, and every further device is approved on a device that already syncs. The extension (`src/core/sync/`) and the server (`server/sync-worker/`) are built against this file. If either side needs something different, change this file first, in the same commit. Updated 2026-12-14T20:12:52+00:00 for tasks T-723 and T-724 (ADR-059, ADR-060): computer and profile names inside the encrypted label, and an inbox through which one device copies or moves tabs to another. Updated 2026-12-15T02:42:39+00:00 after the audit of T-723, T-724 and T-726: a move is confirmed by the count of its address rising in the target's record, the background and the pages take turns through a lease, commands carry their time inside the seal, a `rename` command keeps a computer's profiles together, and the server caps an account's waiting commands and how fast it sends them. Updated 2026-12-15T03:55:50+00:00 after the owner's review: a tab parked by a suspender is sent as its page and closed by the address its source holds (section 6). Updated 2026-12-15T19:35:42+00:00 after the 1.3.0 audit (T-732, ADR-067): code attempts are counted in one statement and verify is limited per IP; addresses without an account may use at most 80% of the daily mail cap; Start fresh emails the account address; after Start fresh elsewhere a device asks to join only when the person presses Ask to join; the inbox run takes a Web Lock; empty accounts are purged; and both workers post failures to a health Chat space (T-731, ADR-066).

The first release let a person see the open tabs of their other browsers and devices and open them here, through the existing import preview. Since T-723 a person can also copy or move tabs between any windows of any of their devices: one device leaves an encrypted command in another device's inbox, and that device applies it. There is no billing.

## 1. Shape

Each install writes only its own record: an encrypted copy of its open tabs. The server stores opaque blobs and never merges, parses or reads them. Nothing is decrypted anywhere but in the extension. Since T-723 an install may also leave an encrypted command in another install's inbox (open these addresses, close these tabs); the target reads it, applies it, marks it done and uploads its record again, which is how the sender sees the result.

```
 install A ──PUT own record──▶ ┌──────────────┐ ◀──PUT own record── install B
                               │ sync worker  │
 install A ◀─GET B's record──  │ D1: index    │  ──GET A's record─▶ install B
                               │ R2: records  │
 install A ──POST command────▶ │ D1: inbox    │ ──GET inbox, done─▶ install B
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
| `POST /v1/auth/verify` | none | `{"email","code","deviceId"}` | 200 `{"token","accountId","isNew"}`. Creates the account on first verify. Sets the token's `fresh_until` to now + 10 min | 400 `bad_request`; 401 `invalid_code` (a wrong code counts an attempt, counted in the same statement that checks the code, so guesses sent in parallel each count; the 5th attempt or expiry invalidates the code); 429 `rate_limited` with `retryAfter` after 30 verifies from one IP in an hour; 409 `device_cap` when this deviceId is new and the account already has `DEVICE_CAP` devices |
| `POST /v1/auth/reauth` | token | `{"code"}` (sent with `/v1/auth/start` to the account email) | 200 `{"ok":true}`, sets `fresh_until` = now + 10 min | 401 `invalid_code` |
| `GET /v1/keys` | token | | 200 `{"keyId"}` | 404 `no_key` |
| `PUT /v1/keys` | token | `{"keyId","replaces"}` | 201 when there was no key. 200 when replacing (only Start fresh does, right after a reset, so in practice it is 201) | 400 `bad_request`; 403 `reauth_required` when a key exists and the token is not fresh; 409 `key_mismatch` when `replaces` is not the current keyId |
| `POST /v1/join` | token | `{"pub"}`: base64url of a raw uncompressed P-256 public key (65 bytes, first byte 4) | 201 `{"joinId","expiresAt"}`. One pending request per device: a new one replaces this device's old one. Lives `JOIN_TTL` | 400 `bad_request`; 429 `too_many_requests` when the account already has `JOIN_MAX_PENDING` pending requests from other devices; 429 `rate_limited` with `retryAfter` past `JOIN_PER_HOUR` creates per account |
| `GET /v1/join` | token | | 200 `{"requests":[{"joinId","deviceId","pub","createdAt","expiresAt"}]}`: the account's pending, unexpired requests, without the caller's own | |
| `POST /v1/join/:joinId/approve` | token | `{"keyId","grant"}` (grant: section 5) | 200 `{"ok":true}`. The grant is stored on the request | 400 `bad_request`; 403 `same_device` when the caller is the requesting device; 404 `not_found` when the request is unknown, in another account, expired, or no longer pending; 409 `key_mismatch` when `keyId` is not the account's current keyId |
| `GET /v1/join/:joinId` | token | | 200 `{"status":"pending"}`, or `{"status":"approved","keyId","grant"}` (the request is deleted once this is read), or `{"status":"denied"}` (also deleted once read) | 404 `not_found` when expired, unknown, or not the caller's own request |
| `DELETE /v1/join/:joinId` | token | | 200 `{"ok":true}`. The requesting device cancels (the request is deleted). Another device of the account denies (the requester reads `denied` once) | 404 `not_found` |
| `GET /v1/devices` | token | | 200 `{"self","cap","devices":[{"deviceId","keyId","counter","size","label","updatedAt","lastSeenAt"}]}`. Times are epoch ms; `label` is a base64url envelope (section 5) | 401 |
| `PUT /v1/devices/:id` | token | body: the record envelope, `application/octet-stream`. Headers `X-Key-Id`, `X-Counter`, `X-Label` (base64url label envelope) | 200 `{"ok":true}` | 403 `not_your_device` (a token writes only its own deviceId); 409 `key_mismatch`; 409 `stale_counter` (counter not greater than the stored one); 413 `too_large` (over `MAX_RECORD_BYTES`); 413 `account_quota` (account total over `MAX_ACCOUNT_BYTES`); 503 `storage_unavailable` (R2 put failed, index unchanged) |
| `GET /v1/devices/:id` | token | | 200 the record envelope, with `X-Key-Id` and `X-Counter` headers | 404 when the device is not in this account or has no record |
| `DELETE /v1/devices/:id` | token | | 200 `{"ok":true}`. Own id: sign out (record, index row and own token deleted). Another id: that device's record, index row and tokens deleted. Either way its join request and every command it sent or was sent are deleted too | 404 |
| `DELETE /v1/account/data` | token | | 200 `{"ok":true}`. Reset sync, which Start fresh uses: deletes the key, every record and index row, every join request and every command. Tokens stay, so devices remain signed in and ask to be approved again. When a key existed, the account address is then sent a short notice that sync was started fresh from one of its browsers (best effort, counted against `MAIL_DAILY_CAP`, never failing the reset) | 403 `reauth_required` when a key exists and the token is not fresh |
| `POST /v1/devices/:id/inbox` | token | `{"commandId","keyId","blob"}`. `commandId`: 22 characters of base64url (16 random bytes) chosen by the sender. `blob`: base64url of a command envelope (section 5), without padding | 201 `{"ok":true}`. Stored for `:id`, pending, for `COMMAND_TTL_DAYS` | 400 `bad_request` (any field missing or malformed, a blob no byte string encodes to, a body that is not JSON); 404 `not_found` (`:id` is not a device of this account); 409 `key_mismatch` (`keyId` is not the account's current key, or the account has none); 409 `duplicate` (the `commandId` exists); 413 `too_large` (the blob decodes to more than `MAX_COMMAND_BYTES`, or the declared body length is beyond what such a blob could need); 413 `account_quota` (the account's pending command blobs and this one together would be over `MAX_ACCOUNT_COMMAND_BYTES`); 429 `inbox_full` (`:id` already has `INBOX_MAX_PENDING` pending commands); 429 `rate_limited` with `retryAfter` seconds (the account already sent `COMMANDS_PER_HOUR` commands in the last hour) |
| `GET /v1/inbox` | token | | 200 `{"commands":[{"commandId","senderDeviceId","keyId","blob","createdAt"}]}`: the caller's own pending, unexpired commands, oldest first, at most 50 | |
| `POST /v1/inbox/:commandId/done` | token | | 200 `{"ok":true}`. Only the target may. The blob is deleted at once; the row stays 7 days so the sender can read the status. Saying done again is 200, because the first answer may have been lost | 404 `not_found` (unknown, another account's, not addressed to the caller, or expired) |
| `GET /v1/outbox?ids=<id>,<id>` | token | 1 to 50 command ids, comma separated | 200 `{"commands":[{"commandId","status"}]}`, status `pending` or `done`, for the caller's own sent, unexpired commands. Ids it did not send, expired ones and ones deleted with their target are left out, not refused | 400 `bad_request` (no ids, more than 50, or one that is not 22 characters of base64url) |

Every authenticated request updates the token's and the device's `last_seen_at`. A missing, unknown or revoked token returns 401 `unauthorized` on every route. The four inbox routes first delete the caller's account's expired commands (`expires_at` reached), blob and row, so an expired command is gone rather than hidden.

### Table S2: Limits (wrangler vars, not code)

| Var | Default | Meaning |
|---|---|---|
| `DEVICE_CAP` | 10 | Devices per account |
| `MAX_RECORD_BYTES` | 5000000 | One record envelope |
| `MAX_ACCOUNT_BYTES` | 50000000 | Sum of an account's records |
| `STALE_DAYS` | 180 | A device not seen for this long is purged by the hourly cron |
| `MAIL_DAILY_CAP` | 500 | Sign-in emails per UTC day, across all accounts. Addresses with no account may use at most 80% of it (`NEW_ADDRESS_MAIL_SHARE`, in code), so a flood of random addresses cannot lock existing users out; below that share known and unknown addresses get the same answer |
| `MAX_COMMAND_BYTES` | 262144 | One command envelope, decoded (ADR-060: 256 KB) |
| `INBOX_MAX_PENDING` | 200 | Pending commands one device may have waiting |
| `COMMAND_TTL_DAYS` | 14 | How long a pending command lives |
| `MAX_ACCOUNT_COMMAND_BYTES` | 10000000 | Sum of an account's pending command blobs, apart from `MAX_ACCOUNT_BYTES`; a done command keeps no blob and counts nothing |

Join limits, fixed in code: `JOIN_TTL` 15 minutes; `JOIN_MAX_PENDING` 5 pending requests per account; `JOIN_PER_HOUR` 30 requests created per account per hour.

Inbox limits, fixed in code: a done command is kept 7 days after it was done (`COMMAND_DONE_DAYS`), with its blob already deleted; `GET /v1/inbox` answers at most 50 commands at a time; `GET /v1/outbox` takes at most 50 ids; an account sends at most 120 commands an hour (`COMMANDS_PER_HOUR`, counted in `rate_events` under a peppered hash of the account id, like the join limit; only commands stored count). With the 7 day keep, that bounds an account's done rows, which hold only metadata.

Sign-in rate limits, fixed in code: 1 code per email per 60 s, 5 per email per UTC day, 20 starts per IP per hour, 30 verifies per IP per hour (`VERIFY_IP_PER_HOUR`, a peppered hash of the IP in `rate_events`). Codes are 6 digits, valid 10 minutes, at most 5 attempts, counted atomically.

## 4. Server storage

- D1 holds the index, accounts, tokens, codes and rate counters. R2 holds records under key `<accountId>/<deviceId>`. Write order on PUT: R2 first, then the index row, so the index never points at a missing object.
- Codes are stored as `SHA-256(code + ":" + email + ":" + CODE_PEPPER)`, where `CODE_PEPPER` is a secret. Tokens are 32 random bytes, base64url, stored as SHA-256. Emails are lowercased and trimmed.
- Sign-in mail is sent through Resend from a sender address of its own (`SYNC_MAIL_FROM`), not the support sender. `RESEND_API_KEY` and `CODE_PEPPER` are Cloudflare secrets, never in the repository.
- An hourly cron (17 minutes past) purges devices unseen for `STALE_DAYS` (record, index row, tokens, join requests and commands sent or received) and deletes expired codes, expired join requests, expired commands (pending ones `COMMAND_TTL_DAYS` after they were sent, done ones 7 days after they were done; both are written into `expires_at`) and old rate events, and accounts older than a day with no device and no token. A failed run, a storage error, a refused or failed sign-in mail, missing mail secrets and a used-up mail cap post to the "TP: System Health" Google Chat space (secret `HEALTH_WEBHOOK_URL`, thread `tabspack-health`), one alert of a kind an hour, carrying only the kind, a fixed sentence and a status or error class, never an address, email, id or error message (ADR-066). Every inbox route also deletes its own account's expired commands before it answers, so the cron only sweeps accounts that make no inbox request; there an expired row can wait for the next run, at most an hour.
- Commands (T-723) are rows in D1, not R2 objects: one is at most 256 KB, and a row is deleted with a statement in the same batch as everything else a removal deletes. `size` is the decoded byte count of the blob, which the worker computes from the base64url length without decoding it. The blob is set to the empty string when the command is marked done.
- The schema below is the result of `migrations/0001_init.sql`, `migrations/0002_join.sql` and `migrations/0003_inbox.sql`. Migration 0002 (T-720) adds `joins`, drops the passphrase columns from `accounts`, and clears every account's key and every record row, so the accounts that existed before it start over (there were no real users yet).

```sql
CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
  key_id TEXT, key_updated_at INTEGER);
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
CREATE TABLE joins (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, device_id TEXT NOT NULL, pub TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  key_id TEXT, grant_blob TEXT, UNIQUE (account_id, device_id));
CREATE INDEX joins_account ON joins (account_id, status, expires_at);
CREATE TABLE commands (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, target_device_id TEXT NOT NULL,
  sender_device_id TEXT NOT NULL, key_id TEXT NOT NULL, blob TEXT NOT NULL, size INTEGER NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', done_at INTEGER);
CREATE INDEX commands_target ON commands (account_id, target_device_id, status);
CREATE INDEX commands_sender ON commands (account_id, sender_device_id);
```

The verify step creates the `devices` row with `last_seen_at` and no record, which is what the device cap counts.

## 5. Encryption

All of this happens in the extension, with WebCrypto only. No library. Nobody types or remembers a secret (ADR-053).

- **Data key.** One random AES-GCM 256 key per account, identified by `keyId` (16 random bytes, base64url). The first device to find the account without a key (`GET /v1/keys` answers `no_key`) generates it, registers its id with `PUT /v1/keys`, and keeps the key. It is kept in IndexedDB (database `tabspack-sync`, store `keys`, id `data`) as an **extractable** `CryptoKey`, because a device that already syncs must be able to hand it to a new one. The raw bytes never leave the extension unencrypted and never reach the server. Sign out and Start fresh delete it.
- **Joining.** A new device generates an ECDH P-256 key pair, keeps it in IndexedDB (id `join`, the private key non-extractable) so a closed popup does not lose it, and sends the public key with `POST /v1/join`. A device that already syncs lists requests with `GET /v1/join`, and the person presses Approve there. That device builds the grant and sends it with `POST /v1/join/:joinId/approve`. The new device reads it with `GET /v1/join/:joinId`, opens it, keeps the data key (extractable, as above), and deletes the key pair.
- **Grant:** `base64url(ephemeralPub(65) || iv(12) || AES-GCM(raw data key))`. The approving device generates a fresh ephemeral P-256 key pair per grant. The AES-GCM key is HKDF-SHA256 over the ECDH shared secret of the approver's ephemeral private key and the joiner's public key, with an empty salt and info `tabspack-sync/v1|grant`. Additional data: `tabspack-sync/v1|grant|<accountId>|<joinerDeviceId>|<keyId>`. A grant moved to another device, account or key fails to open.
- **Match number.** Both devices show `String(u16(SHA-256(raw joiner pub)[0..2]) % 100).padStart(2, "0")`, where `u16` reads the first two bytes big endian. The new device computes it from its own public key, the approving device from the public key the server handed it. The person approves only when the two numbers match, which is what catches a server that swapped in its own public key (section 7).
- **Key mismatch.** When the account's `keyId` differs from the one held locally (somebody pressed Start fresh on another device), the device deletes its key, stops uploading and shows the `rejoin` step: it asks to be approved again only when the person presses Ask to join (then it makes the key if the account has none, or starts a join request). It never joins on its own, so whoever pressed Start fresh cannot collect the other devices' tabs by approving requests nobody made (ADR-067). A device left out of one device list keeps its seen counter, so a server cannot roll it back by hiding it once. Records under another keyId show as "Can't read this device".
- **Start fresh** (no other device to hand): `DELETE /v1/account/data` with a fresh token (the sign in just done gives one for 10 minutes; otherwise a new code through `/v1/auth/reauth`), then a new data key and `PUT /v1/keys`. Nothing durable is lost, because every device holds its own tabs and uploads them again once approved.
- **Envelope**, used for records, labels and commands:

```
"TPS1" (4 bytes) | version u8 = 1 | flags u8 (bit 0: gzip) | keyId length u8 | keyId (utf-8) | iv (12) | ciphertext with tag
```

- **Additional data**, binding each envelope to where it belongs: `tabspack-sync/v1|<kind>|<accountId>|<deviceId>|<keyId>|<counter>`, where `kind` is `record` or `label`. A record served under the wrong device, key or counter fails to decrypt. For kind `command` (T-723) it is `tabspack-sync/v1|command|<accountId>|<targetDeviceId>|<keyId>|<commandId>`: a command moved to another device, another account, another key or another id fails to open.
- **Record plaintext:** gzip (`CompressionStream`) of a TabsPack file (`stringify(toFile(session))`, the same text a snapshot stores), without any `favIconUrl` (ADR-055: the reading device draws icons from its own local cache), and with `openedAt` and `openedAtExact` where this device knows them. **Label plaintext:** JSON `{"name","computer","profile","browser","os","extensionVersion"}`, not compressed. `computer` and `profile` (ADR-059, T-724) are the names the person gave this browser profile, defaulting to "<OS> computer" (for example "Linux computer") and "Default"; `name` equals `computer`, so a reader from before T-724 still shows something sensible. A label without `computer` reads as computer = `name`, and one without `profile` as profile = "Default".
- **Command plaintext** (T-723, ADR-060): JSON, gzipped (envelope flag bit 0) when it is longer than 1024 bytes. Three shapes, version 1, and anything else is refused whole:
  - `{"v":1,"op":"open","window":{"w":2,"firstUrl":"…","count":12} | "new","tabs":[{"url","title","pinned"}],"createdAt":…}`: open these tabs in the target's window at position `w` (0 based, in the target's own capture, the order its record lists windows) as the sender last saw it, or in a new window.
  - `{"v":1,"op":"close","tabs":[{"w":0,"t":5,"url":"…","keep":1}],"createdAt":…}`: close the tab at window `w`, position `t` (both 0 based, in the target's capture) if it still shows `url`. `keep`, optional, is sent when a move's copy went to the same device as its source: close only if at least `keep` tabs with `url` stay open on the device, across all its windows, after every close in the command. A reader from before it ignores it.
  - `{"v":1,"op":"rename","from":"Desk","to":"Office","createdAt":…}` (ADR-059, amended): another browser profile on the same computer renamed the computer.
  - `createdAt`: epoch ms when the sender made the command, inside the seal so the server cannot change it. Every command sent since the audit carries it. The target refuses a command made more than 14 days ago (the move lifetime, and the window in which applied ids are remembered) or more than a day ahead of its own clock, as unreadable. A command without it, sent before the audit, is judged by the server's `createdAt` for it instead, which is trusted only that far: within those 14 days a replay is caught by the applied ids anyway.
  - Limits the reader enforces: 1 to 5000 tabs, addresses up to 32768 characters, titles cut at 2048, `w`, `t`, `count`, `keep` and `createdAt` non-negative integers, and `from` and `to` non-empty, up to 200 characters.
- **Counter:** starts at 1 and goes up by one on every upload. The client remembers the highest counter seen per remote device and refuses a lower one (rollback).
- **Key id mismatch:** when the account's `keyId` (from `GET /v1/keys`) differs from the one held locally, the device stops uploading and asks to be approved again (above).

## 6. Client behaviour

- **Capture:** the sync engine takes its own capture with `collectSession(adapter, { scope: "all_windows", includeIncognito: false })`. It never reads the recovery copy and does not depend on the recovery copy setting.
- **When it uploads:** a tab change schedules alarm `tabspack-sync` 30 s later. When it fires:
  - Not signed in, no key, or no host permission: stop.
  - Signature unchanged since the last upload: stop.
  - Less than 5 minutes since the last upload: re-arm the alarm for the remaining time (the trailing upload).
  - Otherwise: upload, counter + 1.
- **When it reads:** other devices are fetched only when the popup or the manager opens. The last list is cached in `storage.local`, with decrypted labels and its fetch time, and shown at once, then refreshed.
- **Opening tabs:** a remote record is decrypted and gunzipped, then passed to `loadPack` exactly like an imported file, including URL scheme filtering. Open here goes to the import preview. Nothing opens a tab without it (DOMAIN business rule 4), except a copy or move the person asked for (below).
- **Names (T-724, ADR-059):** `setDeviceNames(adapter, {computer, profile})` in `src/core/sync/names.ts` stores both in `syncState`, sets `deviceName` to the computer, marks the naming card answered (`namesConfirmed`) and uploads at once, so the new label is sealed and sent without waiting for a tab change. An empty name keeps the current one; control characters are removed and each name is cut at 80 characters. `deviceNames(adapter)` answers the names in force (defaults filled in) and whether the card was answered; `setNamesConfirmed(adapter)` records a dismissal. `knownComputers(cache)` lists the computer names from the cached labels. `renameDevice` renames the computer. Before a name is given the label uses `deviceName` if a page set one, else "<OS> computer", and "Default".
  - A computer name is stored per browser profile, so `setDeviceNames` that changes the computer from a name the person gave (`syncState.computer` was not empty) also sends `{"op":"rename","from","to"}` to every other device whose label names `from` as its computer, from a fresh device list. The first naming sends none: two computers both still called "Linux computer" by default are not one computer. A device receiving a `rename` applies it only while its own computer is still `from`: it keeps its profile name, leaves its naming card's answer as it was, and uploads at once. Anything else is ignored. Best effort: a profile offline for more than 14 days keeps the old name.
- **Copy and move (T-723, ADR-060):** `transferTabs(adapter, picks, destination, move)` in `src/core/transfer.ts`. Positions `w` and `t` are 0 based in the capture a record is made from; for this browser `localWindows` in `src/core/sync/inbox.ts` gives the same order with live tab ids. `THIS_BROWSER` (`"this"`) or this device's own sync device id names this browser; a pick with a `tabId` is always this browser's.
  - This browser to this browser: a copy creates new tabs asleep through the restore engine (`restoreSession` with `intoWindow`, which adds no new active tab to a window that has one, or a new window); a move is `tabs.move` through `adapter.moveTabs`, which keeps each tab as it is. Both answer an Undo.
  - Another device to this browser: the copy is created here asleep; for a move, a `close` naming only the tabs that opened here is then sent to the source.
  - This browser, or another device, to another device: one `open` to the target, which counts as pending. An address no browser may open (by the same `judgeUrl` rules, with `file:` left to the target) is refused before sending. For a move, a pending move is kept in `syncMoves`.
  - A move needs the target's record: it is read when the move is sent, and if it cannot be read nothing is sent (`not_found`, `transport` or `not_ready`). For each address the `open` carries, the move keeps a **baseline**, the tabs with that address in the record then plus the copies earlier pending moves to the same target still wait for, and **sent**, how many tabs with it the `open` carried.
  - A move never removes a source before its copy is confirmed: the target has marked the `open` done (`GET /v1/outbox`) **and**, in the target's own record read after that, the tabs with the address number at least baseline + sent. So a target that already had the address open, a target that is the source itself, an address the target refused, and a command it could not read confirm nothing. Then a source tab here is closed only if it still shows the address sent; a source on another device is sent a `close`, with `keep` set to sent when that device is also the target, so the close never takes the copy. Tabs not yet confirmed keep waiting. A pending move whose command is gone from the outbox, or that is not confirmed within 14 days, is dropped and its source left as it is, with `lastError` set to `{code: "move_expired", tabs}`.
  - A tab parked by a suspender (ADR-023) is sent as the page it stands for, never as the suspender's page, which no other browser could open. The pick carries both (`TabPick.url`, the page, and `sourceUrl`, the address the source holds): the `open`, the baseline and sent count the page, and every close, local or by command, matches the address the source really holds, so the parked tab is the one that closes. Such a close carries no `keep`, because a copy under another address can never be the tab it closes. Added 2026-12-15T03:55:50+00:00, owner review; the command shapes are unchanged.
  - What counting cannot tell apart: a refused copy while the person opens the same address on the target by hand in the same minutes reads as the copy. Counting earlier moves into the baseline means a second move of an address to a target whose first copy has already arrived but is not yet confirmed waits and expires with its source open rather than closing early.
  - A `close` owed to a remote source is saved in the move (`closing`, with a fresh command id) before it is sent, and sent again under that id until the server has it; the server's `duplicate` then counts as sent, so a close goes out once whatever happens to a run.
  - Undo is offered only when every change happened inside this browser.
- **Inbox (T-723):** alarm `tabspack-sync-inbox`, periodic every 5 minutes while signed in with the key (created when the key arrives, when the worker starts and after each upload; cleared on sign out, on a 401 and on a key mismatch), and `pollInboxOnOpen(adapter)` whenever a TabsPack page opens.
  - **One run at a time.** A poll, `checkMoves` on its own, and `takeInboxNotices` first take the Web Lock `tabspack-sync-inbox` (`navigator.locks.request` with `ifAvailable`), which the service worker and the pages share and which is released when a run ends or dies; a run that does not get it does nothing (`busy`). Only where Web Locks are missing do they fall back to a lease, `syncInbox.lease = {owner, expires}`: free or expired, it is written with a random owner and an expiry 2 minutes on, read back after 20 ms, and the run goes ahead only if its owner is still there. Storage has no compare-and-set; two runs that both found it free both write, and both then read the same last writer. A run that does not get it does nothing (`busy` in the poll's result) and the next alarm or page looks again. A poll renews the lease with every command it saves, and lets it go when it ends.
  - Each poll, for each pending command, oldest first:
  - A command id already applied is only marked done again (its first `done` was lost).
  - A command that does not open (another key, tampered, unknown version or shape), or that is too old by its `createdAt` (section 5), is remembered, marked done and counted as unreadable. Nothing it named is opened or closed, and a move that waits on it confirms nothing.
  - `rename`: remembered, then applied as in Names above, then marked done. It makes no notice.
  - `open`: the window is the one at position `w` in this device's current capture when its first address and tab count still match, else the first window whose first address matches, else a new window. Tabs are created asleep through the restore engine, with its URL scheme filtering and no duplicate skipping; what it refuses is kept as a notice.
  - `close`: a tab is closed only if the address at that window and position still matches, or the same address appears exactly once in that window. Everything else is left alone and counted (`notFound`). Positions are resolved against one snapshot before anything closes.
  - The command id is remembered (`syncInbox.applied`, 14 days), then marked done; a `close` is remembered before it is applied at all, so a run that dies halfway leaves tabs open rather than closing anything twice. After any change the device uploads at once, past the 5 minute gap, so the sender sees it. Then this device's own pending moves are checked, under the same lease.
  - What each applied command did is kept as a notice (`syncInbox.notices`, the last 20) until a page reads it with `takeInboxNotices` or `pollInboxOnOpen`.
- **Error states,** each with a next step:
  - Offline: the last list, with "as of" and its time.
  - 401: Sign in again.
  - A record that fails to decrypt or has an unknown version: "Can't read this device" on that row only.
  - 409 `device_cap`: Remove a device to add this one.
  - 413 `too_large`: too many tabs to sync from this device, with the count.
  - Join request denied on the other device: say so, with a button to ask again.
  - Join request expired (15 minutes): a new request is made at once, with a new number.
  - 429 `too_many_requests` on join: too many browsers are waiting; approve or deny them on a device that syncs.
  - Key mismatch: approve this browser again.
- **Also, as built (2026-12-13):**
  - Requests use `redirect: "error"`, so a token never follows a redirect.
  - An empty capture is never uploaded.
  - The page uploads once right after the key is made or received, rather than waiting for a tab change.
  - On `stale_counter` the engine catches up to the server's counter and retries once.
  - Opening the popup or the manager also calls `GET /v1/keys`; `no_key` counts as a key mismatch.
- **Joining, as the client does it (T-720):**
  - After sign in: `GET /v1/keys`. `no_key`: make the key, `PUT /v1/keys`, upload at once. A key matching the local one: syncing. Anything else: the join flow.
  - The join flow shows "Approve this browser" (or "Approve this browser again" after a key mismatch) with the two digit number, and polls `GET /v1/join/:joinId` every 3 s while a TabsPack page is open, and once every time one opens.
  - The approving side calls `GET /v1/join` every time the popup or the manager opens, and on Refresh, and shows one banner per request with the number, Approve and Not me. Not me is `DELETE /v1/join/:joinId`.
  - After each successful background upload the worker also calls `GET /v1/join` and puts a dot on the toolbar badge while requests are waiting, and clears it when none are. It leaves the badge alone while the recovery offer of ADR-049 is showing it.
  - Sign out refuses while offline, so no record is left on the server without a token to delete it.
  - Server side: malformed input is 400 `bad_request`; deviceId is 1 to 128 characters of `[A-Za-z0-9_-]`; Reset keeps bare device rows for devices still holding tokens; rate buckets store peppered hashes, never raw IPs or emails.
- **Storage keys:** `syncState` (accountId, deviceId, deviceName, email, keyId, lastUploadAt, lastSignature, counter, seenCounters, lastError, and since T-724 computer, profile and namesConfirmed), `syncToken`, `syncCache`, `syncJoin` (this device's join request: joinId, expiresAt, its public key, and whether it was denied), `syncBadge` (whether the join dot is on the badge), and since T-723 `syncMoves` (pending moves: commandId, targetDeviceId, createdAt, openDone, baseline and sent per address, a `closing` close saved before it is sent, and the source tabs, by tab id and address here or by position and address on another device, with `sentUrl`, the address the `open` carried, when it differs: a parked tab) and `syncInbox` (applied command ids with when, the notices, and the lease). All in `storage.local`, through the adapter. Sign out and a 401 delete `syncMoves` and `syncInbox`; Start fresh deletes them; removing a device drops the pending moves that wait on it or would close tabs on it. Both are written only while a token is held, so a run that met a 401 halfway does not write them back. A move check saves its list together with any move a transfer recorded while it ran. A move recorded before the audit has no baseline: it is never confirmed, and expires with its source left open.

## 7. What the server can see

The email address, random account, device and key ids, record sizes, counters and timestamps; while a browser is joining, its public key, the approving device's ephemeral public key, when the request was made and approved, and the grant ciphertext; and for each command (T-723), which device sent it to which, its size, when it was sent and done, and whether it is pending or done, but not whether it opens or closes tabs or renames a computer, nor how many tabs; and how many commands each account sends an hour, which the rate limit counts. It cannot see tab URLs, titles, device, computer or profile names, browsers or operating systems, and it never holds the data key or anything it could derive the data key from: there is no passphrase to guess.

What it could try instead is to stand in the middle of a join: hand the approving device its own public key in place of the new device's, and so receive the data key. The match number is the defence. The approving device shows the number of the public key it was given, the new device shows the number of its own, and the person approves only when they match. A server that swapped the key gets past that check only if its key happens to give the same number, a 1 in 100 chance per attempt, and every attempt is a request the person sees and can refuse with Not me.
