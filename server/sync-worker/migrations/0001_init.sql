-- T-719. The sync worker's D1 schema, exactly as docs/SYNC.md section 4 writes it.
-- Change docs/SYNC.md first, then add a new migration; never edit this one after it has been applied.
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
