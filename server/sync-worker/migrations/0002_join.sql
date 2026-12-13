-- T-720. Sync without a passphrase, docs/SYNC.md sections 4 and 5, ADR-053.
-- Adds the join requests a new device makes to be approved by one that already
-- syncs, drops the passphrase columns, and clears every account's key and every
-- record row so the accounts made before this start over. There were no real
-- users yet. Applied once by `wrangler d1 migrations apply`; never edit it after.
CREATE TABLE IF NOT EXISTS joins (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, device_id TEXT NOT NULL, pub TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  key_id TEXT, grant_blob TEXT, UNIQUE (account_id, device_id));
CREATE INDEX IF NOT EXISTS joins_account ON joins (account_id, status, expires_at);
ALTER TABLE accounts DROP COLUMN key_salt;
ALTER TABLE accounts DROP COLUMN key_wrapped;
ALTER TABLE accounts DROP COLUMN key_iterations;
UPDATE accounts SET key_id = NULL, key_updated_at = NULL;
UPDATE devices SET key_id = NULL, counter = 0, size = 0, label = NULL, updated_at = NULL;
