// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The TabsPack sync worker, T-719.
 *
 * Each install uploads one encrypted record of its own open tabs and reads the
 * records of the other installs on the same account. The contract is
 * `docs/SYNC.md`: every route, status and error code here is the one in its
 * Table S1, and a difference between the two is a bug in one of them.
 *
 * What this worker can see, and why it is built not to need more:
 *
 *   Records and labels arrive as opaque envelopes encrypted in the extension.
 *   The worker never parses, merges or decrypts them; it stores bytes in R2 and
 *   a few numbers about them in D1 (key id, counter, size, times). The only
 *   personal data it holds is the sign-in email address, and IP addresses only
 *   as peppered hashes inside short lived rate counters.
 *
 * What the endpoint has to survive, since it is open to the whole internet:
 *
 *   Sign-in mails a 6 digit code to any address, so it is a mail cannon unless
 *   capped. It is capped per email, per IP and globally per day, and it answers
 *   a known and an unknown address identically, so it cannot be used to find
 *   out who has an account. Codes and tokens are stored only as hashes.
 *
 * Deploy: see README.md in this directory.
 */

/* Fixed limits ------------------------------------------------------------ */

/** Sign-in rate limits. Fixed in code, not vars: docs/SYNC.md Table S2 note. */
const EMAIL_COOLDOWN_MS = 60_000;
const EMAIL_PER_DAY = 5;
const IP_PER_HOUR = 20;
/**
 * Code checks (verify) per IP an hour, right or wrong. A person types a code
 * once or twice; this only stops one address from spraying guesses.
 */
const VERIFY_IP_PER_HOUR = 30;
/**
 * The share of MAIL_DAILY_CAP an address without an account may use. The rest
 * is kept for people who already sync, so a flood of new addresses cannot lock
 * every existing user out of signing in for the day.
 */
const NEW_ADDRESS_MAIL_SHARE = 0.8;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const CODE_TTL_MS = 10 * 60_000;
const CODE_MAX_ATTEMPTS = 5;
/** How long a token counts as fresh after verify or reauth. */
const FRESH_MS = 10 * 60_000;

/** No JSON body this API takes is anywhere near this. Records are not JSON. */
const MAX_JSON_BYTES = 16_384;
/** A label envelope holds four short strings; this is generous for that. */
const MAX_LABEL_CHARS = 4_096;
/** Bounds on ids, all base64url text. */
const MAX_KEY_FIELD_CHARS = 1_024;

/** Join requests, T-720: docs/SYNC.md Table S1 and the note under Table S2. */
const JOIN_TTL_MS = 15 * 60_000;
const JOIN_MAX_PENDING = 5;
const JOIN_PER_HOUR = 30;
/** A raw uncompressed P-256 public key, base64url: 65 bytes is 87 characters. */
const JOIN_PUB_CHARS = 87;
/** ephemeralPub(65) || iv(12) || sealed key (32) || tag (16) = 125 bytes, 167 characters. */
const GRANT_CHARS = 167;
const JOIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The inbox, T-723: docs/SYNC.md Table S1 and the note under Table S2. A
 * command id is 16 random bytes chosen by the sender, base64url without
 * padding. A done command is kept for its sender to read for this long, and
 * the outbox and the inbox answer at most this many at once.
 */
const COMMAND_ID = /^[A-Za-z0-9_-]{22}$/;
const COMMAND_DONE_DAYS = 7;
const INBOX_PAGE = 50;
const OUTBOX_MAX_IDS = 50;
/**
 * Commands one account may send in an hour, counted in `rate_events` like the
 * join limit. A person moving tabs by hand sends a few; this only stops a
 * runaway or hostile client from filling the table.
 */
const COMMANDS_PER_HOUR = 120;

/** Rate events older than this are no use to any limit above. */
const RATE_EVENT_KEEP_MS = 2 * DAY_MS;

/** Table S2 defaults, used when a var is missing or not a positive number. */
const DEFAULTS = {
  DEVICE_CAP: 10,
  MAX_RECORD_BYTES: 5_000_000,
  MAX_ACCOUNT_BYTES: 50_000_000,
  STALE_DAYS: 180,
  MAIL_DAILY_CAP: 500,
  MAX_COMMAND_BYTES: 262_144,
  INBOX_MAX_PENDING: 200,
  COMMAND_TTL_DAYS: 14,
  MAX_ACCOUNT_COMMAND_BYTES: 10_000_000,
};

const B64URL = /^[A-Za-z0-9_-]+$/;
/**
 * Device ids are chosen by the client. They become half of an R2 key,
 * `<accountId>/<deviceId>`, so a slash or anything else outside base64url is
 * refused rather than escaped.
 */
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* Entry points ------------------------------------------------------------ */

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("origin");
    try {
      const response = await route(request, env, ctx);
      return withCors(response, origin);
    } catch (thrown) {
      // A thrown D1 or R2 error must not leak a stack or an internal message.
      ctx?.waitUntil?.(health(env, "storage", `${request.method} ${routeName(request)}: ${errorName(thrown)}`));
      return withCors(error(503, "storage_unavailable"), origin);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      purge(env).catch((thrown) => health(env, "purge", `hourly purge failed: ${errorName(thrown)}`)),
    );
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === "OPTIONS") return new Response(null, { status: 204 });

  if (path === "/v1/auth/start" && method === "POST") return start(request, env, ctx);
  if (path === "/v1/auth/verify" && method === "POST") return verify(request, env);

  const known =
    (path === "/v1/auth/reauth" && method === "POST") ||
    (path === "/v1/keys" && (method === "GET" || method === "PUT")) ||
    (path === "/v1/devices" && method === "GET") ||
    (/^\/v1\/devices\/[^/]+\/inbox$/.test(path) && method === "POST") ||
    (path.startsWith("/v1/devices/") && !path.endsWith("/inbox") && ["GET", "PUT", "DELETE"].includes(method)) ||
    (path === "/v1/inbox" && method === "GET") ||
    (/^\/v1\/inbox\/[^/]+\/done$/.test(path) && method === "POST") ||
    (path === "/v1/outbox" && method === "GET") ||
    (path === "/v1/account/data" && method === "DELETE") ||
    (path === "/v1/join" && (method === "GET" || method === "POST")) ||
    (/^\/v1\/join\/[^/]+$/.test(path) && (method === "GET" || method === "DELETE")) ||
    (/^\/v1\/join\/[^/]+\/approve$/.test(path) && method === "POST");
  if (!known) return error(404, "not_found");

  const auth = await authenticate(request, env);
  if (auth === null) return error(401, "unauthorized");

  if (path === "/v1/auth/reauth") return reauth(request, env, auth);
  if (path === "/v1/keys") return method === "GET" ? getKey(env, auth) : putKey(request, env, auth);
  if (path === "/v1/devices") return listDevices(env, auth);
  if (path === "/v1/inbox") return listInbox(env, auth);
  if (path === "/v1/outbox") return readOutbox(env, auth, url);
  if (path.startsWith("/v1/inbox/")) {
    const commandId = path.slice("/v1/inbox/".length, -"/done".length);
    if (!COMMAND_ID.test(commandId)) return error(404, "not_found");
    return markDone(env, auth, commandId);
  }
  if (path.endsWith("/inbox")) {
    let target;
    try {
      target = decodeURIComponent(path.slice("/v1/devices/".length, -"/inbox".length));
    } catch {
      return error(404, "not_found");
    }
    return sendCommand(request, env, auth, target);
  }
  if (path === "/v1/account/data") return resetAccount(env, auth, ctx);
  if (path === "/v1/join") return method === "POST" ? createJoin(request, env, auth) : listJoins(env, auth);
  if (path.startsWith("/v1/join/")) {
    const rest = path.slice("/v1/join/".length);
    const approving = rest.endsWith("/approve");
    const joinId = approving ? rest.slice(0, -"/approve".length) : rest;
    if (!JOIN_ID.test(joinId)) return error(404, "not_found");
    if (approving) return approveJoin(request, env, auth, joinId);
    return method === "GET" ? readJoin(env, auth, joinId) : deleteJoin(env, auth, joinId);
  }

  let id;
  try {
    id = decodeURIComponent(path.slice("/v1/devices/".length));
  } catch {
    return error(404, "not_found");
  }
  if (method === "PUT") return putRecord(request, env, auth, id);
  if (!DEVICE_ID.test(id)) return error(404, "not_found");
  if (method === "GET") return getRecord(env, auth, id);
  return removeDevice(env, auth, id);
}

/* Sign-in ----------------------------------------------------------------- */

/**
 * Mails a code. The account table is not read here until the day's mail
 * passes the share kept for existing accounts (see below), so up to then a
 * known and an unknown address take exactly the same path and get exactly the
 * same answer: the account is created at verify.
 */
async function start(request, env, ctx) {
  const body = await readJson(request);
  const email = normaliseEmail(body?.email);
  if (email === null) return error(400, "bad_email");
  if (!env.RESEND_API_KEY || !env.CODE_PEPPER || !env.SYNC_MAIL_FROM) {
    ctx?.waitUntil?.(health(env, "mail_config", "a mail secret or SYNC_MAIL_FROM is missing; nobody can sign in"));
    return error(503, "mail_unavailable");
  }

  const t = now(env);
  const ipBucket = `ip:${await sha256(`${request.headers.get("cf-connecting-ip") ?? "unknown"}:${env.CODE_PEPPER}`)}`;
  const emailBucket = `email:${await sha256(`${email}:${env.CODE_PEPPER}`)}`;

  // Per IP: every start counts, whatever happens after, so one address cannot
  // walk through a list of emails.
  const ipEvents = await env.DB.prepare(
    "SELECT COUNT(*) AS n, MIN(at) AS oldest FROM rate_events WHERE bucket = ? AND at > ?",
  )
    .bind(ipBucket, t - HOUR_MS)
    .first();
  if (Number(ipEvents?.n ?? 0) >= IP_PER_HOUR) {
    return limited(Number(ipEvents.oldest) + HOUR_MS - t);
  }
  await env.DB.prepare("INSERT INTO rate_events (bucket, at) VALUES (?, ?)").bind(ipBucket, t).run();

  // Per email: only codes actually sent count, so a Resend outage does not use
  // up somebody's day.
  // The cooldown window can straddle UTC midnight, so the scan starts at
  // whichever is earlier and only the day count is limited to today.
  const dayStart = utcDayStart(t);
  const emailEvents = await env.DB.prepare(
    "SELECT COALESCE(SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END), 0) AS n, MAX(at) AS latest " +
      "FROM rate_events WHERE bucket = ? AND at >= ?",
  )
    .bind(dayStart, emailBucket, Math.min(dayStart, t - EMAIL_COOLDOWN_MS))
    .first();
  const latest = Number(emailEvents?.latest ?? 0);
  if (latest > 0 && t - latest < EMAIL_COOLDOWN_MS) return limited(latest + EMAIL_COOLDOWN_MS - t);
  if (Number(emailEvents?.n ?? 0) >= EMAIL_PER_DAY) return limited(dayStart + DAY_MS - t);

  // The global cap bounds what an abuser can cost the sending reputation.
  const day = utcDay(t);
  const sentToday = await env.DB.prepare("SELECT count FROM mail_daily WHERE day = ?").bind(day).first("count");
  if (Number(sentToday ?? 0) >= limit(env, "MAIL_DAILY_CAP")) {
    ctx?.waitUntil?.(health(env, "mail_cap", `the daily cap of ${limit(env, "MAIL_DAILY_CAP")} sign-in codes is used up`));
    return error(503, "mail_unavailable");
  }
  // The last part of the cap is kept for addresses that already have an
  // account. Trade-off: the account table is read only once the day's mail
  // passes that share, so below it a known and an unknown address still take
  // exactly the same path; past it, an unknown address hears mail_unavailable
  // where a known one gets a code, which tells an observer the address has an
  // account, on such a day only. Accepted, because the other way a flood of
  // new addresses locks every existing user out of signing in until midnight.
  if (Number(sentToday ?? 0) >= Math.floor(limit(env, "MAIL_DAILY_CAP") * NEW_ADDRESS_MAIL_SHARE)) {
    const known = await env.DB.prepare("SELECT 1 AS x FROM accounts WHERE email = ?").bind(email).first();
    if (known === null) {
      ctx?.waitUntil?.(health(env, "mail_cap_new", "the share of sign-in codes for new addresses is used up today"));
      return error(503, "mail_unavailable");
    }
  }

  const code = sixDigits();
  const mailed = await sendCode(env, email, code);
  if (mailed !== true) {
    ctx?.waitUntil?.(health(env, "mail_failed", `Resend refused a sign-in code: ${mailed}`));
    return error(503, "mail_unavailable");
  }

  const hash = await codeHash(code, email, env);
  await env.DB.batch([
    // One live code per email: an older one stops working when a new one is sent.
    env.DB.prepare("UPDATE codes SET used = 1 WHERE email = ? AND used = 0").bind(email),
    env.DB.prepare("INSERT INTO codes (email, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(
      email,
      hash,
      t,
      t + CODE_TTL_MS,
    ),
    env.DB.prepare(
      "INSERT INTO mail_daily (day, count) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1",
    ).bind(day),
    env.DB.prepare("INSERT INTO rate_events (bucket, at) VALUES (?, ?)").bind(emailBucket, t),
  ]);
  return json({ ok: true }, 200);
}

async function verify(request, env) {
  const body = await readJson(request);
  const email = normaliseEmail(body?.email);
  const code = body?.code;
  const deviceId = body?.deviceId;
  if (email === null || typeof code !== "string" || typeof deviceId !== "string" || !DEVICE_ID.test(deviceId)) {
    return error(400, "bad_request");
  }

  // Per IP: every check counts, right or wrong, so one address cannot spray
  // guesses at codes, whatever the per-code attempt limit allows.
  const t = now(env);
  const ipBucket = `verify:${await sha256(`${request.headers.get("cf-connecting-ip") ?? "unknown"}:${env.CODE_PEPPER ?? ""}`)}`;
  const ipEvents = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM rate_events WHERE bucket = ? AND at > ?")
    .bind(ipBucket, t - HOUR_MS)
    .first();
  if (Number(ipEvents?.n ?? 0) >= VERIFY_IP_PER_HOUR) return limited(Number(ipEvents.oldest) + HOUR_MS - t);
  await env.DB.prepare("INSERT INTO rate_events (bucket, at) VALUES (?, ?)").bind(ipBucket, t).run();

  // The code first: nothing about the account, not even the device cap, is
  // answered to someone who cannot prove they own the address.
  if (!(await consumeCode(env, email, code))) return error(401, "invalid_code");

  let account = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?").bind(email).first();
  let isNew = false;
  if (account === null) {
    const id = randomId(16);
    // `OR IGNORE` because two verifies for one new address can race; the
    // second one then reads the row the first one wrote.
    const created = await env.DB.prepare("INSERT OR IGNORE INTO accounts (id, email, created_at) VALUES (?, ?, ?)")
      .bind(id, email, t)
      .run();
    isNew = Number(created.meta?.changes ?? 0) > 0;
    account = await env.DB.prepare("SELECT id FROM accounts WHERE email = ?").bind(email).first();
  }
  const accountId = account.id;

  // One statement, so two new devices signing in at once cannot both pass
  // the cap: a known device is always let in again, a new one only below it.
  const admitted = await env.DB.prepare(
    "INSERT INTO devices (account_id, device_id, last_seen_at) SELECT ?, ?, ? " +
      "WHERE EXISTS (SELECT 1 FROM devices WHERE account_id = ? AND device_id = ?) " +
      "OR (SELECT COUNT(*) FROM devices WHERE account_id = ?) < ? " +
      "ON CONFLICT (account_id, device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at",
  )
    .bind(accountId, deviceId, t, accountId, deviceId, accountId, limit(env, "DEVICE_CAP"))
    .run();
  if (Number(admitted.meta?.changes ?? 0) === 0) return error(409, "device_cap");

  const token = randomId(32);
  await env.DB.batch([
    // Signing in again on the same device leaves one token for it, not two.
    env.DB.prepare("DELETE FROM tokens WHERE account_id = ? AND device_id = ?").bind(accountId, deviceId),
    env.DB.prepare(
      "INSERT INTO tokens (token_hash, account_id, device_id, created_at, last_seen_at, fresh_until) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(await sha256(token), accountId, deviceId, t, t, t + FRESH_MS),
  ]);
  return json({ token, accountId, isNew }, 200);
}

async function reauth(request, env, auth) {
  const body = await readJson(request);
  if (body === null) return error(400, "bad_request");
  const account = await env.DB.prepare("SELECT email FROM accounts WHERE id = ?").bind(auth.accountId).first();
  if (account === null || typeof body.code !== "string") return error(401, "invalid_code");
  if (!(await consumeCode(env, account.email, body.code))) return error(401, "invalid_code");
  await env.DB.prepare("UPDATE tokens SET fresh_until = ? WHERE token_hash = ?")
    .bind(now(env) + FRESH_MS, auth.tokenHash)
    .run();
  return json({ ok: true }, 200);
}

/**
 * True when `code` is the live code for `email`. Every check counts an
 * attempt, and after the fifth wrong one, or expiry, the code is dead.
 *
 * The attempt is counted first, in one conditional statement, and the code is
 * compared only when that statement took a slot. A read-then-write count let
 * guesses sent in parallel all read the same count, so the limit held for one
 * request at a time only.
 */
async function consumeCode(env, email, code) {
  if (!env.CODE_PEPPER) return false;
  const t = now(env);
  const row = await env.DB.prepare(
    "SELECT id, code_hash, expires_at FROM codes WHERE email = ? AND used = 0 ORDER BY created_at DESC, id DESC LIMIT 1",
  )
    .bind(email)
    .first();
  if (row === null) return false;
  if (Number(row.expires_at) <= t) {
    await env.DB.prepare("UPDATE codes SET used = 1 WHERE id = ?").bind(row.id).run();
    return false;
  }
  const counted = await env.DB.prepare(
    "UPDATE codes SET attempts = attempts + 1 WHERE id = ? AND used = 0 AND attempts < ?",
  )
    .bind(row.id, CODE_MAX_ATTEMPTS)
    .run();
  if (Number(counted.meta?.changes ?? 0) === 0) return false;
  const hash = await codeHash(code, email, env);
  if (!timingSafeEqual(hash, row.code_hash)) {
    // The fifth wrong check ends the code for good.
    await env.DB.prepare("UPDATE codes SET used = 1 WHERE id = ? AND attempts >= ?").bind(row.id, CODE_MAX_ATTEMPTS).run();
    return false;
  }
  // Conditional, so two requests racing with the same right code win once.
  const used = await env.DB.prepare("UPDATE codes SET used = 1 WHERE id = ? AND used = 0").bind(row.id).run();
  return Number(used.meta?.changes ?? 0) > 0;
}

/* Authentication ---------------------------------------------------------- */

async function authenticate(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]{16,128})$/.exec(request.headers.get("authorization") ?? "");
  if (match === null) return null;
  const tokenHash = await sha256(match[1]);
  const row = await env.DB.prepare("SELECT account_id, device_id, fresh_until FROM tokens WHERE token_hash = ?")
    .bind(tokenHash)
    .first();
  if (row === null) return null;
  const t = now(env);
  await env.DB.batch([
    env.DB.prepare("UPDATE tokens SET last_seen_at = ? WHERE token_hash = ?").bind(t, tokenHash),
    env.DB.prepare("UPDATE devices SET last_seen_at = ? WHERE account_id = ? AND device_id = ?").bind(
      t,
      row.account_id,
      row.device_id,
    ),
  ]);
  return { tokenHash, accountId: row.account_id, deviceId: row.device_id, fresh: Number(row.fresh_until) > t };
}

/* Keys -------------------------------------------------------------------- */

async function getKey(env, auth) {
  const keyId = await env.DB.prepare("SELECT key_id FROM accounts WHERE id = ?").bind(auth.accountId).first("key_id");
  if (keyId === null || keyId === undefined) return error(404, "no_key");
  return json({ keyId }, 200);
}

/**
 * Registers the account's key id. The key itself never comes here: the first
 * device makes it and hands it to the others through join grants (ADR-053).
 */
async function putKey(request, env, auth) {
  const body = await readJson(request);
  const keyId = body?.keyId;
  const replaces = body?.replaces ?? null;
  if (
    typeof keyId !== "string" ||
    keyId.length > MAX_KEY_FIELD_CHARS ||
    !B64URL.test(keyId) ||
    (replaces !== null && typeof replaces !== "string")
  ) {
    return error(400, "bad_request");
  }

  const current = await env.DB.prepare("SELECT key_id FROM accounts WHERE id = ?").bind(auth.accountId).first("key_id");
  const t = now(env);
  const set = "UPDATE accounts SET key_id = ?, key_updated_at = ? ";

  if (current === null || current === undefined) {
    // No key yet. A client that names one to replace thinks there is a key,
    // which means it missed a reset: refuse rather than guess.
    if (replaces !== null) return error(409, "key_mismatch");
    const done = await env.DB.prepare(`${set}WHERE id = ? AND key_id IS NULL`).bind(keyId, t, auth.accountId).run();
    if (Number(done.meta?.changes ?? 0) === 0) return error(409, "key_mismatch");
    return json({ ok: true }, 201);
  }

  // Replacing a key locks every other device out until it is approved again,
  // so it takes a code mailed within the last ten minutes.
  if (!auth.fresh) return error(403, "reauth_required");
  if (replaces !== current) return error(409, "key_mismatch");
  const done = await env.DB.prepare(`${set}WHERE id = ? AND key_id = ?`).bind(keyId, t, auth.accountId, current).run();
  if (Number(done.meta?.changes ?? 0) === 0) return error(409, "key_mismatch");
  return json({ ok: true }, 200);
}

/* Join requests, T-720 ---------------------------------------------------- */

/**
 * A new device asks to be let in, with its public key. One request per
 * device: a new one replaces its old one. The cap counts other devices'
 * pending requests only, so a device can always ask again.
 */
async function createJoin(request, env, auth) {
  const body = await readJson(request);
  const pub = body?.pub;
  if (typeof pub !== "string" || pub.length !== JOIN_PUB_CHARS || !B64URL.test(pub) || !pub.startsWith("B")) {
    return error(400, "bad_request");
  }
  const t = now(env);
  const bucket = `join:${await sha256(`${auth.accountId}:${env.CODE_PEPPER ?? ""}`)}`;
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM rate_events WHERE bucket = ? AND at > ?")
    .bind(bucket, t - HOUR_MS)
    .first();
  if (Number(recent?.n ?? 0) >= JOIN_PER_HOUR) return limited(Number(recent.oldest) + HOUR_MS - t);
  const pending = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM joins WHERE account_id = ? AND device_id != ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(auth.accountId, auth.deviceId, t)
    .first("n");
  if (Number(pending ?? 0) >= JOIN_MAX_PENDING) return error(429, "too_many_requests");

  const joinId = randomId(16);
  const expiresAt = t + JOIN_TTL_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM joins WHERE account_id = ? AND device_id = ?").bind(auth.accountId, auth.deviceId),
    env.DB.prepare(
      "INSERT INTO joins (id, account_id, device_id, pub, created_at, expires_at, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')",
    ).bind(joinId, auth.accountId, auth.deviceId, pub, t, expiresAt),
    env.DB.prepare("INSERT INTO rate_events (bucket, at) VALUES (?, ?)").bind(bucket, t),
  ]);
  return json({ joinId, expiresAt }, 201);
}

async function listJoins(env, auth) {
  const { results } = await env.DB.prepare(
    "SELECT id, device_id, pub, created_at, expires_at FROM joins " +
      "WHERE account_id = ? AND device_id != ? AND status = 'pending' AND expires_at > ? ORDER BY created_at",
  )
    .bind(auth.accountId, auth.deviceId, now(env))
    .all();
  return json(
    {
      requests: results.map((row) => ({
        joinId: row.id,
        deviceId: row.device_id,
        pub: row.pub,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      })),
    },
    200,
  );
}

/**
 * Another device of the account lets the new one in. The grant is opaque
 * here: the data key sealed to the new device's public key, which only the
 * new device can open. The key id must be the account's current one, so an
 * approval from a device left behind by Start fresh hands over nothing stale.
 */
async function approveJoin(request, env, auth, joinId) {
  const body = await readJson(request);
  const keyId = body?.keyId;
  const grant = body?.grant;
  if (
    typeof keyId !== "string" ||
    keyId.length > MAX_KEY_FIELD_CHARS ||
    !B64URL.test(keyId) ||
    typeof grant !== "string" ||
    grant.length !== GRANT_CHARS ||
    !B64URL.test(grant)
  ) {
    return error(400, "bad_request");
  }
  const t = now(env);
  const row = await env.DB.prepare(
    "SELECT device_id FROM joins WHERE id = ? AND account_id = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(joinId, auth.accountId, t)
    .first();
  if (row === null) return error(404, "not_found");
  if (row.device_id === auth.deviceId) return error(403, "same_device");
  const current = await env.DB.prepare("SELECT key_id FROM accounts WHERE id = ?").bind(auth.accountId).first("key_id");
  if (current === null || current === undefined || current !== keyId) return error(409, "key_mismatch");
  const done = await env.DB.prepare(
    "UPDATE joins SET status = 'approved', key_id = ?, grant_blob = ? WHERE id = ? AND account_id = ? AND status = 'pending'",
  )
    .bind(keyId, grant, joinId, auth.accountId)
    .run();
  if (Number(done.meta?.changes ?? 0) === 0) return error(404, "not_found");
  return json({ ok: true }, 200);
}

/**
 * The requesting device, and only it, reads its request. An approval or a
 * denial is answered once and then the row goes, so a grant is never served
 * twice.
 */
async function readJoin(env, auth, joinId) {
  const t = now(env);
  const row = await env.DB.prepare(
    "SELECT status, key_id, grant_blob, expires_at FROM joins WHERE id = ? AND account_id = ? AND device_id = ?",
  )
    .bind(joinId, auth.accountId, auth.deviceId)
    .first();
  if (row === null) return error(404, "not_found");
  if (row.status === "pending") {
    if (Number(row.expires_at) <= t) {
      await env.DB.prepare("DELETE FROM joins WHERE id = ?").bind(joinId).run();
      return error(404, "not_found");
    }
    return json({ status: "pending" }, 200);
  }
  // Conditional, so two reads racing serve the grant once.
  const gone = await env.DB.prepare("DELETE FROM joins WHERE id = ? AND status = ?").bind(joinId, row.status).run();
  if (Number(gone.meta?.changes ?? 0) === 0) return error(404, "not_found");
  if (row.status === "approved") return json({ status: "approved", keyId: row.key_id, grant: row.grant_blob }, 200);
  return json({ status: "denied" }, 200);
}

/** The requester cancels its own request; any other device of the account denies it. */
async function deleteJoin(env, auth, joinId) {
  const row = await env.DB.prepare("SELECT device_id, status FROM joins WHERE id = ? AND account_id = ?")
    .bind(joinId, auth.accountId)
    .first();
  if (row === null) return error(404, "not_found");
  if (row.device_id === auth.deviceId) {
    await env.DB.prepare("DELETE FROM joins WHERE id = ?").bind(joinId).run();
    return json({ ok: true }, 200);
  }
  if (row.status !== "pending") return error(404, "not_found");
  await env.DB.prepare("UPDATE joins SET status = 'denied', key_id = NULL, grant_blob = NULL WHERE id = ? AND status = 'pending'")
    .bind(joinId)
    .run();
  return json({ ok: true }, 200);
}

/* Devices and records ----------------------------------------------------- */

async function listDevices(env, auth) {
  const { results } = await env.DB.prepare(
    "SELECT device_id, key_id, counter, size, label, updated_at, last_seen_at FROM devices WHERE account_id = ? ORDER BY device_id",
  )
    .bind(auth.accountId)
    .all();
  return json(
    {
      self: auth.deviceId,
      cap: limit(env, "DEVICE_CAP"),
      devices: results.map((row) => ({
        deviceId: row.device_id,
        keyId: row.key_id,
        counter: row.counter,
        size: row.size,
        label: row.label,
        updatedAt: row.updated_at,
        lastSeenAt: row.last_seen_at,
      })),
    },
    200,
  );
}

async function putRecord(request, env, auth, id) {
  // Single writer: a token writes its own record and nobody else's.
  if (id !== auth.deviceId) return error(403, "not_your_device");

  const keyId = request.headers.get("x-key-id") ?? "";
  const counterText = request.headers.get("x-counter") ?? "";
  const label = request.headers.get("x-label") ?? "";
  if (
    !B64URL.test(keyId) ||
    keyId.length > MAX_KEY_FIELD_CHARS ||
    !/^[0-9]{1,15}$/.test(counterText) ||
    !B64URL.test(label) ||
    label.length > MAX_LABEL_CHARS
  ) {
    return error(400, "bad_request");
  }
  const counter = Number(counterText);
  if (counter < 1) return error(400, "bad_request");

  const maxRecord = limit(env, "MAX_RECORD_BYTES");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxRecord) return error(413, "too_large");
  let bytes;
  try {
    bytes = new Uint8Array(await request.arrayBuffer());
  } catch {
    // The client went away mid-body: its request, not our storage.
    return error(400, "bad_request");
  }
  if (bytes.byteLength > maxRecord) return error(413, "too_large");
  if (bytes.byteLength === 0) return error(400, "bad_request");

  const accountKey = await env.DB.prepare("SELECT key_id FROM accounts WHERE id = ?").bind(auth.accountId).first("key_id");
  if (accountKey === null || accountKey === undefined || accountKey !== keyId) return error(409, "key_mismatch");

  const stored = await env.DB.prepare("SELECT counter FROM devices WHERE account_id = ? AND device_id = ?")
    .bind(auth.accountId, id)
    .first("counter");
  if (stored !== null && stored !== undefined && counter <= Number(stored)) return error(409, "stale_counter");

  const others = await env.DB.prepare(
    "SELECT COALESCE(SUM(size), 0) AS total FROM devices WHERE account_id = ? AND device_id != ?",
  )
    .bind(auth.accountId, id)
    .first("total");
  if (Number(others ?? 0) + bytes.byteLength > limit(env, "MAX_ACCOUNT_BYTES")) return error(413, "account_quota");

  // R2 first, then the index, so the index never points at a missing object.
  try {
    await env.RECORDS.put(objectKey(auth.accountId, id), bytes, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { keyId, counter: String(counter) },
    });
  } catch {
    return error(503, "storage_unavailable");
  }

  const t = now(env);
  const done = await env.DB.prepare(
    "INSERT INTO devices (account_id, device_id, key_id, counter, size, label, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (account_id, device_id) DO UPDATE SET key_id = excluded.key_id, counter = excluded.counter, " +
      "size = excluded.size, label = excluded.label, updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at " +
      "WHERE devices.counter < excluded.counter",
  )
    .bind(auth.accountId, id, keyId, counter, bytes.byteLength, label, t, t)
    .run();
  if (Number(done.meta?.changes ?? 0) === 0) return error(409, "stale_counter");
  return json({ ok: true }, 200);
}

async function getRecord(env, auth, id) {
  const row = await env.DB.prepare(
    "SELECT key_id, counter FROM devices WHERE account_id = ? AND device_id = ? AND updated_at IS NOT NULL",
  )
    .bind(auth.accountId, id)
    .first();
  if (row === null) return error(404, "not_found");
  const object = await env.RECORDS.get(objectKey(auth.accountId, id));
  if (object === null) return error(404, "not_found");
  // The headers come from the object when it carries them, so they always
  // describe the bytes served, even after a lost race between two uploads.
  const meta = object.customMetadata ?? {};
  return new Response(object.body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
      "x-key-id": meta.keyId ?? String(row.key_id),
      "x-counter": meta.counter ?? String(row.counter),
    },
  });
}

/**
 * Own id is signing out; another id is removing that device. Both delete the
 * same three things: its record, its index row and its tokens.
 */
async function removeDevice(env, auth, id) {
  const row = await env.DB.prepare("SELECT 1 AS x FROM devices WHERE account_id = ? AND device_id = ?")
    .bind(auth.accountId, id)
    .first();
  if (row === null) return error(404, "not_found");
  await deleteDevice(env, auth.accountId, id);
  return json({ ok: true }, 200);
}

/**
 * Reset sync, which Start fresh uses: the key, every record and every join
 * request go. Tokens stay, so each device is still signed in and asks to be
 * approved again. Each signed-in device keeps a
 * bare row, as after verify, so the device cap still counts it.
 *
 * When a key existed, the account address is told by email, best effort and
 * after the answer: a reset by someone who got hold of a code is how they
 * would make themselves the holder of a new key.
 */
async function resetAccount(env, auth, ctx) {
  const key = await env.DB.prepare("SELECT key_id FROM accounts WHERE id = ?").bind(auth.accountId).first("key_id");
  if (key !== null && key !== undefined && !auth.fresh) return error(403, "reauth_required");

  const { results } = await env.DB.prepare("SELECT device_id FROM devices WHERE account_id = ?").bind(auth.accountId).all();
  const keys = results.map((row) => objectKey(auth.accountId, row.device_id));
  if (keys.length > 0) await env.RECORDS.delete(keys);

  await env.DB.batch([
    env.DB.prepare("UPDATE accounts SET key_id = NULL, key_updated_at = NULL WHERE id = ?").bind(auth.accountId),
    env.DB.prepare("DELETE FROM joins WHERE account_id = ?").bind(auth.accountId),
    // Sealed with the key that is going: nobody could open them after this.
    env.DB.prepare("DELETE FROM commands WHERE account_id = ?").bind(auth.accountId),
    env.DB.prepare("DELETE FROM devices WHERE account_id = ?").bind(auth.accountId),
    env.DB.prepare(
      "INSERT INTO devices (account_id, device_id, last_seen_at) " +
        "SELECT account_id, device_id, MAX(last_seen_at) FROM tokens WHERE account_id = ? GROUP BY device_id",
    ).bind(auth.accountId),
  ]);
  if (key !== null && key !== undefined) {
    const told = tellStartedFresh(env, auth.accountId).catch(() => false);
    if (ctx?.waitUntil) ctx.waitUntil(told);
  }
  return json({ ok: true }, 200);
}

/**
 * The email that says sync was started fresh. The server cannot read device
 * names (docs/SYNC.md section 7), so it cannot say which browser did it.
 * Counted against MAIL_DAILY_CAP like a code; never fails the reset.
 */
async function tellStartedFresh(env, accountId) {
  if (!env.RESEND_API_KEY || !env.SYNC_MAIL_FROM) return false;
  const email = await env.DB.prepare("SELECT email FROM accounts WHERE id = ?").bind(accountId).first("email");
  if (typeof email !== "string") return false;
  const day = utcDay(now(env));
  const sentToday = await env.DB.prepare("SELECT count FROM mail_daily WHERE day = ?").bind(day).first("count");
  if (Number(sentToday ?? 0) >= limit(env, "MAIL_DAILY_CAP")) return false;
  const sent = await sendMail(
    env,
    email,
    "Your TabsPack sync was started fresh",
    "Your TabsPack sync was started fresh from one of your browsers. " +
      "Your other browsers will ask to join again.\n\n" +
      "If this was not you, someone can read the sign-in codes sent to this address. " +
      "Secure this email account, then in TabsPack on a browser you trust remove any browser you do not recognise and press Start fresh.",
  );
  if (sent !== true) return false;
  await env.DB.prepare(
    "INSERT INTO mail_daily (day, count) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1",
  )
    .bind(day)
    .run();
  return true;
}

async function deleteDevice(env, accountId, deviceId) {
  // R2 first: if it fails, the index row stays and the next attempt (or the
  // cron) finds the object again instead of orphaning it.
  await env.RECORDS.delete(objectKey(accountId, deviceId));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM devices WHERE account_id = ? AND device_id = ?").bind(accountId, deviceId),
    env.DB.prepare("DELETE FROM tokens WHERE account_id = ? AND device_id = ?").bind(accountId, deviceId),
    env.DB.prepare("DELETE FROM joins WHERE account_id = ? AND device_id = ?").bind(accountId, deviceId),
    // Its commands, sent and received: a removed device neither reads nor
    // answers any more, and what it sent is no use to anyone else.
    env.DB.prepare("DELETE FROM commands WHERE account_id = ? AND (target_device_id = ? OR sender_device_id = ?)").bind(
      accountId,
      deviceId,
      deviceId,
    ),
  ]);
}

/* The inbox, T-723 ---------------------------------------------------------- */

/**
 * The decoded size of a base64url text without padding, or -1 when no byte
 * string encodes to it. The blob itself is never decoded: the size is all the
 * worker needs, for the cap.
 */
function base64UrlBytes(text) {
  if (text.length % 4 === 1) return -1;
  return Math.floor((text.length * 3) / 4);
}

/**
 * Another device of the account leaves a command for `target`: open these
 * addresses, or close these tabs. The blob is an envelope sealed with the
 * account's data key, so the worker sees its size, its sender, its target and
 * when, and nothing of what it says. ADR-060.
 */
async function sendCommand(request, env, auth, target) {
  const maxBytes = limit(env, "MAX_COMMAND_BYTES");
  // The JSON around the blob is small; the blob is base64url, four characters
  // for every three bytes.
  const maxJson = Math.ceil((maxBytes * 4) / 3) + 1_024;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxJson) return error(413, "too_large");
  const body = await readJson(request, maxJson);
  const commandId = body?.commandId;
  const keyId = body?.keyId;
  const blob = body?.blob;
  if (
    typeof commandId !== "string" ||
    !COMMAND_ID.test(commandId) ||
    typeof keyId !== "string" ||
    keyId.length > MAX_KEY_FIELD_CHARS ||
    !B64URL.test(keyId) ||
    typeof blob !== "string" ||
    !B64URL.test(blob)
  ) {
    return error(400, "bad_request");
  }
  const size = base64UrlBytes(blob);
  if (size < 1) return error(400, "bad_request");
  if (size > maxBytes) return error(413, "too_large");
  if (!DEVICE_ID.test(target)) return error(404, "not_found");

  const device = await env.DB.prepare("SELECT 1 AS x FROM devices WHERE account_id = ? AND device_id = ?")
    .bind(auth.accountId, target)
    .first();
  if (device === null) return error(404, "not_found");
  const accountKey = await env.DB.prepare("SELECT key_id FROM accounts WHERE id = ?").bind(auth.accountId).first("key_id");
  if (accountKey === null || accountKey === undefined || accountKey !== keyId) return error(409, "key_mismatch");
  const existing = await env.DB.prepare("SELECT 1 AS x FROM commands WHERE id = ?").bind(commandId).first();
  if (existing !== null) return error(409, "duplicate");

  const t = now(env);
  await dropExpired(env, auth.accountId, t);
  const bucket = `send:${await sha256(`${auth.accountId}:${env.CODE_PEPPER ?? ""}`)}`;
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM rate_events WHERE bucket = ? AND at > ?")
    .bind(bucket, t - HOUR_MS)
    .first();
  if (Number(recent?.n ?? 0) >= COMMANDS_PER_HOUR) return limited(Number(recent.oldest) + HOUR_MS - t);
  const pending = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM commands WHERE account_id = ? AND target_device_id = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(auth.accountId, target, t)
    .first("n");
  if (Number(pending ?? 0) >= limit(env, "INBOX_MAX_PENDING")) return error(429, "inbox_full");
  // Waiting blobs count against the account as a whole, apart from records:
  // a done command keeps no blob, so only pending ones hold bytes.
  const held = await env.DB.prepare(
    "SELECT COALESCE(SUM(size), 0) AS total FROM commands WHERE account_id = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(auth.accountId, t)
    .first("total");
  if (Number(held ?? 0) + size > limit(env, "MAX_ACCOUNT_COMMAND_BYTES")) return error(413, "account_quota");

  // `OR IGNORE` with a check of what changed, so two sends racing with one
  // id store it once and the loser hears `duplicate`.
  const done = await env.DB.prepare(
    "INSERT OR IGNORE INTO commands (id, account_id, target_device_id, sender_device_id, key_id, blob, size, created_at, expires_at, status) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
  )
    .bind(commandId, auth.accountId, target, auth.deviceId, keyId, blob, size, t, t + limit(env, "COMMAND_TTL_DAYS") * DAY_MS)
    .run();
  if (Number(done.meta?.changes ?? 0) === 0) return error(409, "duplicate");
  await env.DB.prepare("INSERT INTO rate_events (bucket, at) VALUES (?, ?)").bind(bucket, t).run();
  return json({ ok: true }, 201);
}

/**
 * An expired command is gone, not merely hidden: a pending one past
 * COMMAND_TTL_DAYS, blob and all, and a done one COMMAND_DONE_DAYS after it
 * was done. Run for the account on every inbox route, so nothing outlives its
 * time waiting for the cron, which still sweeps accounts nobody reads.
 */
async function dropExpired(env, accountId, t) {
  await env.DB.prepare("DELETE FROM commands WHERE account_id = ? AND expires_at <= ?").bind(accountId, t).run();
}

/** The caller's own pending commands, oldest first, a page at a time. */
async function listInbox(env, auth) {
  await dropExpired(env, auth.accountId, now(env));
  const { results } = await env.DB.prepare(
    "SELECT id, sender_device_id, key_id, blob, created_at FROM commands " +
      "WHERE account_id = ? AND target_device_id = ? AND status = 'pending' AND expires_at > ? " +
      `ORDER BY created_at, id LIMIT ${INBOX_PAGE}`,
  )
    .bind(auth.accountId, auth.deviceId, now(env))
    .all();
  return json(
    {
      commands: results.map((row) => ({
        commandId: row.id,
        senderDeviceId: row.sender_device_id,
        keyId: row.key_id,
        blob: row.blob,
        createdAt: row.created_at,
      })),
    },
    200,
  );
}

/**
 * The target, and only it, says a command is done. The blob goes at once,
 * since nobody reads it again; the row stays COMMAND_DONE_DAYS so the sender
 * can learn it was done. Saying it twice is not an error, because the first
 * answer may have been lost on the way back.
 */
async function markDone(env, auth, commandId) {
  const t = now(env);
  await dropExpired(env, auth.accountId, t);
  const row = await env.DB.prepare("SELECT status FROM commands WHERE id = ? AND account_id = ? AND target_device_id = ?")
    .bind(commandId, auth.accountId, auth.deviceId)
    .first();
  if (row === null) return error(404, "not_found");
  if (row.status !== "done") {
    await env.DB.prepare(
      "UPDATE commands SET status = 'done', done_at = ?, expires_at = ?, blob = '' WHERE id = ? AND status = 'pending'",
    )
      .bind(t, t + COMMAND_DONE_DAYS * DAY_MS, commandId)
      .run();
  }
  return json({ ok: true }, 200);
}

/**
 * Where the caller's own sent commands stand. An id this device did not send,
 * or one that has expired or gone with its target, is left out rather than
 * refused, so asking reveals nothing about anybody else's commands.
 */
async function readOutbox(env, auth, url) {
  const raw = url.searchParams.get("ids") ?? "";
  const ids = raw === "" ? [] : raw.split(",");
  if (ids.length === 0 || ids.length > OUTBOX_MAX_IDS || !ids.every((id) => COMMAND_ID.test(id))) {
    return error(400, "bad_request");
  }
  const unique = [...new Set(ids)];
  await dropExpired(env, auth.accountId, now(env));
  const { results } = await env.DB.prepare(
    `SELECT id, status FROM commands WHERE account_id = ? AND sender_device_id = ? AND expires_at > ? AND id IN (${unique
      .map(() => "?")
      .join(", ")})`,
  )
    .bind(auth.accountId, auth.deviceId, now(env), ...unique)
    .all();
  return json({ commands: results.map((row) => ({ commandId: row.id, status: row.status })) }, 200);
}

/* Daily cron -------------------------------------------------------------- */

/**
 * Devices unseen for STALE_DAYS (record, index row, tokens, join requests,
 * commands), accounts left with no device and no token, expired codes, expired join requests, expired commands and rate
 * events no limit still reads. Exported for the unit suite.
 */
export async function purge(env) {
  const t = now(env);
  const cutoff = t - limit(env, "STALE_DAYS") * DAY_MS;
  const { results } = await env.DB.prepare("SELECT account_id, device_id FROM devices WHERE last_seen_at < ?")
    .bind(cutoff)
    .all();
  let devices = 0;
  for (const row of results) {
    try {
      await deleteDevice(env, row.account_id, row.device_id);
      devices += 1;
    } catch {
      // Left for tomorrow's run rather than half deleted today.
    }
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM codes WHERE expires_at < ?").bind(t),
    env.DB.prepare("DELETE FROM joins WHERE expires_at < ?").bind(t),
    // Pending ones after COMMAND_TTL_DAYS, done ones COMMAND_DONE_DAYS after
    // they were done: both are written into expires_at.
    env.DB.prepare("DELETE FROM commands WHERE expires_at <= ?").bind(t),
    env.DB.prepare("DELETE FROM rate_events WHERE at < ?").bind(t - RATE_EVENT_KEEP_MS),
    env.DB.prepare("DELETE FROM mail_daily WHERE day < ?").bind(utcDay(t - RATE_EVENT_KEEP_MS)),
    // An account nothing is signed in to any more: its email and key id go
    // too. A day old at least, so one made by a verify still running stays.
    env.DB.prepare(
      "DELETE FROM accounts WHERE created_at < ? " +
        "AND NOT EXISTS (SELECT 1 FROM devices WHERE devices.account_id = accounts.id) " +
        "AND NOT EXISTS (SELECT 1 FROM tokens WHERE tokens.account_id = accounts.id)",
    ).bind(t - DAY_MS),
  ]);
  return { devices };
}

/* Mail -------------------------------------------------------------------- */

/**
 * Its own sender and its own copy of the Resend call, not the support relay's:
 * the two workers deploy separately and a change to one must not move the other.
 */
async function sendCode(env, email, code) {
  return await sendMail(
    env,
    email,
    `Your TabsPack sign-in code: ${code}`,
    `Your TabsPack sign-in code is ${code}\n\n` +
      `Enter it in TabsPack within 10 minutes to turn on sync.\n\n` +
      `If you did not ask for this code, ignore this email. Nobody can sign in without it.`,
  );
}

/** One plain email from SYNC_MAIL_FROM: true, or why Resend did not take it. */
async function sendMail(env, email, subject, text) {
  try {
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.SYNC_MAIL_FROM, to: [email], subject, text }),
    });
    return sent.ok ? true : `status ${sent.status}`;
  } catch (thrown) {
    return `unreachable (${errorName(thrown)})`;
  }
}

/* Health alerts ----------------------------------------------------------- */

/** One alert of a kind an hour at most, per isolate here and across isolates in D1. */
export const HEALTH_EVERY_MS = HOUR_MS;
const healthSent = new Map();

/** The route with ids taken out, so an alert never carries a device or command id. */
function routeName(request) {
  try {
    const path = new URL(request.url).pathname;
    return path
      .split("/")
      .map((part, i) => (i <= 2 || ["inbox", "done", "approve"].includes(part) ? part : ":id"))
      .join("/");
  } catch {
    return "?";
  }
}

/** The error's class, never its message, which can quote a query or a key. */
function errorName(thrown) {
  return thrown && typeof thrown.name === "string" ? thrown.name.slice(0, 40) : "Error";
}

/**
 * Tells the team in the "TP: System Health" Chat space that sign-in or storage
 * is failing. No address, email, account, device id or error message ever goes
 * in: only the kind, a fixed sentence and a status or error class. Without the
 * secret, or with one that is not a Chat webhook, it does nothing.
 */
export async function health(env, kind, detail) {
  const webhook = env.HEALTH_WEBHOOK_URL;
  if (typeof webhook !== "string" || !/^https:\/\/chat\.googleapis\.com\/v1\/spaces\/[^\s]+$/.test(webhook)) return false;
  const t = now(env);
  if (t - (healthSent.get(kind) ?? -Infinity) < HEALTH_EVERY_MS) return false;
  healthSent.set(kind, t);
  const bucket = `health:${kind}`;
  try {
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket = ? AND at > ?")
      .bind(bucket, t - HEALTH_EVERY_MS)
      .first();
    if (Number(recent?.n ?? 0) > 0) return false;
  } catch {
    // Storage itself may be what is failing: the per-isolate guard above still holds.
  }
  let ok = false;
  try {
    const url = new URL(webhook);
    url.searchParams.set("threadKey", "tabspack-health");
    url.searchParams.set("messageReplyOption", "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
    const text = `*TabsPack sync server*: ${kind}\n${String(detail).replace(/</g, "‹")}\n${new Date(t).toISOString()}`;
    const sent = await fetch(url.toString(), {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(4000),
    });
    ok = sent.ok;
  } catch {
    ok = false;
  }
  if (!ok) {
    // A post that did not land must not silence this kind for an hour.
    healthSent.delete(kind);
    return false;
  }
  try {
    await env.DB.prepare("INSERT INTO rate_events (bucket, at) VALUES (?, ?)").bind(bucket, t).run();
  } catch {
    // Remembered in this isolate only.
  }
  return true;
}

/** Unit suite only: forget which alerts this isolate has sent. */
export function resetHealth() {
  healthSent.clear();
}

/* Plumbing ---------------------------------------------------------------- */

/** The clock. `env.NOW` exists only in the unit suite, so expiry needs no sleep. */
function now(env) {
  return typeof env.NOW === "function" ? env.NOW() : Date.now();
}

function limit(env, name) {
  const value = Number(env[name]);
  return Number.isFinite(value) && value > 0 ? value : DEFAULTS[name];
}

function utcDay(t) {
  return new Date(t).toISOString().slice(0, 10);
}

function utcDayStart(t) {
  return Math.floor(t / DAY_MS) * DAY_MS;
}

function objectKey(accountId, deviceId) {
  return `${accountId}/${deviceId}`;
}

function normaliseEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/** A JSON object body, or null for anything else, including one over the cap. */
async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  try {
    const text = await request.text();
    if (text.length > maxBytes) return null;
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Uniform over 000000 to 999999: draws past the last whole million are redrawn. */
function sixDigits() {
  const buffer = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buffer);
    if (buffer[0] < 4_294_000_000) return String(buffer[0] % 1_000_000).padStart(6, "0");
  }
}

function randomId(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = "";
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function codeHash(code, email, env) {
  return sha256(`${code}:${email}:${env.CODE_PEPPER}`);
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function limited(ms) {
  const retryAfter = Math.max(1, Math.ceil(ms / 1000));
  const response = json({ error: "rate_limited", retryAfter }, 429);
  response.headers.set("retry-after", String(retryAfter));
  return response;
}

function error(status, code) {
  return json({ error: code }, status);
}

function json(value, status) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/*
 * CORS for extension pages only. An extension page's origin is its own id, so
 * there is no list to write, but nothing on the open web has a reason to read
 * these responses: the origin is echoed only for the two extension schemes.
 * Tokens travel in a header, never a cookie, so this is not what protects an
 * account; it keeps arbitrary web pages from being a convenient client.
 */
function withCors(response, origin) {
  const headers = new Headers(response.headers);
  headers.set("vary", "Origin");
  if (origin !== null && (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://"))) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
    headers.set("access-control-allow-headers", "authorization, content-type, x-key-id, x-counter, x-label");
    headers.set("access-control-expose-headers", "X-Key-Id, X-Counter, Retry-After");
    headers.set("access-control-max-age", "86400");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
