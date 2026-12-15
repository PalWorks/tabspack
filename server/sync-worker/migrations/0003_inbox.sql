-- T-723. The per-device inbox for copy and move between devices, docs/SYNC.md
-- sections 3 and 4, ADR-060. Each row is one command envelope, sealed in the
-- extension with the account's data key; the worker stores it as opaque text.
-- Applied once by `wrangler d1 migrations apply`; never edit it after.
CREATE TABLE IF NOT EXISTS commands (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, target_device_id TEXT NOT NULL,
  sender_device_id TEXT NOT NULL, key_id TEXT NOT NULL, blob TEXT NOT NULL, size INTEGER NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', done_at INTEGER);
CREATE INDEX IF NOT EXISTS commands_target ON commands (account_id, target_device_id, status);
CREATE INDEX IF NOT EXISTS commands_sender ON commands (account_id, sender_device_id);
