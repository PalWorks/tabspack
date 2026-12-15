// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-719. The sync worker in `server/sync-worker/worker.js`, run in node against
 * real SQLite loaded with its own migration (standing in for D1), an in-memory
 * R2 and a fake Resend.
 *
 * What it protects: every route, status and error code in docs/SYNC.md Table
 * S1; every sign-in limit (cooldown, per day, per IP, the global mail cap, five
 * attempts, ten minute expiry); identical answers for known and unknown
 * addresses; codes and tokens stored only as hashes; account isolation; the
 * single-writer rule; counter, key and size checks; R2 before the index; the
 * fresh-token gate on key replacement and reset; sign out versus removing
 * another device; the daily purge; and CORS for extension origins only.
 *
 * What it rejects: a worker that answers a contract route with another status
 * or code, that leaks whether an address has an account, or that moves the
 * index when R2 refused the record.
 *
 * What green does not prove: that Cloudflare's D1, R2 and cron behave as these
 * stand-ins do, that Resend delivers, or that the deployed worker is this file.
 * `npm run sync:check` builds it with wrangler; a live sign-in after deploy is
 * the check for the rest. On node without `node:sqlite` (node 20) every test
 * here is skipped, and says so.
 */
import { beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker, { purge, type SyncEnv } from "../../server/sync-worker/worker.js";
import { D1Sqlite, FakeR2, type DatabaseSyncClass } from "../tools/d1-sqlite.js";

const sqlite = (await import("node:sqlite").catch(() => null)) as { DatabaseSync: DatabaseSyncClass } | null;
const skip = sqlite === null ? "node:sqlite is not available on this node" : false;

const ORIGIN = "https://tabspack-sync.palworks.ai";
const PEPPER = "test-pepper";
const START = Date.UTC(2026, 11, 13, 12, 0, 0);
const MINUTE = 60_000;
const DAY = 86_400_000;

interface Mail {
  to: string;
  subject: string;
  text: string;
}

let db: D1Sqlite;
let r2: FakeR2;
let env: SyncEnv;
let clock: number;
let mails: Mail[];
let resendOk: boolean;
let ipSeq = 0;
const realFetch = globalThis.fetch;

beforeEach(() => {
  if (sqlite === null) return;
  db = new D1Sqlite(sqlite.DatabaseSync);
  r2 = new FakeR2();
  clock = START;
  mails = [];
  resendOk = true;
  env = {
    DB: db,
    RECORDS: r2,
    RESEND_API_KEY: "test-key",
    CODE_PEPPER: PEPPER,
    SYNC_MAIL_FROM: "TabsPack <sync@example.com>",
    DEVICE_CAP: "10",
    MAX_RECORD_BYTES: "5000000",
    MAX_ACCOUNT_BYTES: "50000000",
    STALE_DAYS: "180",
    MAIL_DAILY_CAP: "500",
    NOW: () => clock,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "https://api.resend.com/emails");
    const body = JSON.parse(String(init?.body ?? "{}")) as { to: string[]; subject: string; text: string };
    if (!resendOk) return new Response("{}", { status: 500 });
    mails.push({ to: body.to[0] ?? "", subject: body.subject, text: body.text });
    return new Response(JSON.stringify({ id: "x" }), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/* Helpers ------------------------------------------------------------------ */

interface CallInit {
  json?: unknown;
  raw?: string | Uint8Array;
  token?: string;
  headers?: Record<string, string>;
  ip?: string;
}

async function call(method: string, path: string, init: CallInit = {}): Promise<Response> {
  const headers: Record<string, string> = { "cf-connecting-ip": init.ip ?? `198.51.100.${(ipSeq += 1) % 250}` };
  if (init.token !== undefined) headers.authorization = `Bearer ${init.token}`;
  let body: string | Uint8Array | undefined;
  if (init.json !== undefined) {
    body = JSON.stringify(init.json);
    headers["content-type"] = "application/json";
  } else if (init.raw !== undefined) {
    body = init.raw;
  }
  Object.assign(headers, init.headers ?? {});
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }), env, {
    waitUntil: (promise) => pending.push(promise),
  });
  await Promise.all(pending);
  return response;
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
  assert.equal(response.status, status, `expected ${status} ${code}`);
  assert.equal(await errorOf(response), code);
}

function lastCode(email: string): string {
  const to = email.trim().toLowerCase();
  const mail = [...mails].reverse().find((m) => m.to === to);
  assert.ok(mail, `no mail to ${email}`);
  const match = /\b(\d{6})\b/.exec(mail.text);
  assert.ok(match);
  return match[1] as string;
}

function wrongCode(code: string): string {
  return String((Number(code) + 1) % 1_000_000).padStart(6, "0");
}

async function start(email: string, ip?: string): Promise<Response> {
  return call("POST", "/v1/auth/start", { json: { email }, ...(ip === undefined ? {} : { ip }) });
}

interface Session {
  token: string;
  accountId: string;
  isNew: boolean;
  deviceId: string;
}

async function signIn(email: string, deviceId: string): Promise<Session> {
  clock += 2 * MINUTE;
  const started = await start(email);
  assert.equal(started.status, 200);
  const response = await call("POST", "/v1/auth/verify", { json: { email, code: lastCode(email), deviceId } });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Omit<Session, "deviceId">;
  return { ...body, deviceId };
}

const KEY = { keyId: "key-one" };

async function setKey(session: Session): Promise<void> {
  const response = await call("PUT", "/v1/keys", { token: session.token, json: { ...KEY, replaces: null } });
  assert.equal(response.status, 201);
}

function upload(session: Session, counter: number, bytes: Uint8Array, init: { keyId?: string; id?: string } = {}) {
  return call("PUT", `/v1/devices/${init.id ?? session.deviceId}`, {
    token: session.token,
    raw: bytes,
    headers: {
      "content-type": "application/octet-stream",
      "x-key-id": init.keyId ?? KEY.keyId,
      "x-counter": String(counter),
      "x-label": "bGFiZWw",
    },
  });
}

function bytes(n: number, fill = 7): Uint8Array {
  return new Uint8Array(n).fill(fill);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/* Routing and CORS ---------------------------------------------------------- */

test("an extension origin gets its preflight answered and the custom headers allowed and exposed", { skip }, async () => {
  for (const origin of ["chrome-extension://abcdefghijklmnop", "moz-extension://0b1c2d3e-0000-4000-8000-000000000000"]) {
    const response = await call("OPTIONS", "/v1/devices/x", { headers: { origin } });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    const allowed = response.headers.get("access-control-allow-headers") ?? "";
    for (const name of ["authorization", "x-key-id", "x-counter", "x-label"]) assert.match(allowed, new RegExp(name));
    assert.match(response.headers.get("access-control-expose-headers") ?? "", /X-Key-Id.*X-Counter/);
    assert.match(response.headers.get("access-control-allow-methods") ?? "", /PUT.*DELETE/);
  }
});

test("a web origin gets no CORS grant, on the preflight or on a real answer", { skip }, async () => {
  const preflight = await call("OPTIONS", "/v1/keys", { headers: { origin: "https://evil.example" } });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  const answer = await call("POST", "/v1/auth/start", { json: { email: "x" }, headers: { origin: "https://evil.example" } });
  assert.equal(answer.headers.get("access-control-allow-origin"), null);
  const allowed = await call("POST", "/v1/auth/start", {
    json: { email: "x" },
    headers: { origin: "chrome-extension://abc" },
  });
  assert.equal(allowed.headers.get("access-control-allow-origin"), "chrome-extension://abc");
});

test("unknown routes and wrong methods are 404 not_found", { skip }, async () => {
  await expectError(await call("GET", "/"), 404, "not_found");
  await expectError(await call("GET", "/v1/auth/start"), 404, "not_found");
  await expectError(await call("POST", "/v1/devices"), 404, "not_found");
  await expectError(await call("PATCH", "/v1/keys"), 404, "not_found");
});

test("a missing, malformed or unknown token is 401 unauthorized on every authenticated route", { skip }, async () => {
  const routes: [string, string][] = [
    ["POST", "/v1/auth/reauth"],
    ["GET", "/v1/keys"],
    ["PUT", "/v1/keys"],
    ["GET", "/v1/devices"],
    ["PUT", "/v1/devices/dev-a"],
    ["GET", "/v1/devices/dev-a"],
    ["DELETE", "/v1/devices/dev-a"],
    ["DELETE", "/v1/account/data"],
  ];
  for (const [method, path] of routes) {
    await expectError(await call(method, path), 401, "unauthorized");
    await expectError(await call(method, path, { token: "short" }), 401, "unauthorized");
    await expectError(await call(method, path, { token: "A".repeat(43) }), 401, "unauthorized");
  }
});

/* Sign-in: start ------------------------------------------------------------ */

test("start refuses a missing, malformed, non-JSON or oversized body with 400 bad_email", { skip }, async () => {
  await expectError(await call("POST", "/v1/auth/start", { json: {} }), 400, "bad_email");
  await expectError(await start("not-an-address"), 400, "bad_email");
  await expectError(await call("POST", "/v1/auth/start", { raw: "email=a@example.com" }), 400, "bad_email");
  await expectError(await start(`${"a".repeat(20_000)}@example.com`), 400, "bad_email");
  assert.equal(mails.length, 0);
});

test("start answers a known and an unknown address identically, and mails both", { skip }, async () => {
  await signIn("known@example.com", "dev-a");
  clock += 2 * MINUTE;
  const known = await start("known@example.com");
  const unknown = await start("unknown@example.com");
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.equal(await known.text(), await unknown.text());
  assert.deepEqual([...known.headers.entries()], [...unknown.headers.entries()]);
  assert.deepEqual(
    mails.slice(-2).map((m) => m.to),
    ["known@example.com", "unknown@example.com"],
  );
});

test("the code is six digits, mailed from SYNC_MAIL_FROM, and stored only as its peppered hash", { skip }, async () => {
  const response = await start("  Person@Example.COM ");
  assert.deepEqual(await response.json(), { ok: true });
  const code = lastCode("person@example.com");
  assert.match(code, /^\d{6}$/);
  const [row] = db.rows<{ email: string; code_hash: string; expires_at: number }>("SELECT * FROM codes");
  assert.equal(row?.email, "person@example.com");
  assert.equal(row?.code_hash, sha256(`${code}:person@example.com:${PEPPER}`));
  assert.equal(row?.expires_at, clock + 10 * MINUTE);
  assert.ok(!JSON.stringify(db.rows("SELECT * FROM codes")).includes(code));
});

test("one code per email per 60 seconds, with retryAfter", { skip }, async () => {
  assert.equal((await start("a@example.com")).status, 200);
  clock += 20_000;
  const limited = await start("a@example.com");
  assert.equal(limited.status, 429);
  const body = (await limited.json()) as { error: string; retryAfter: number };
  assert.equal(body.error, "rate_limited");
  assert.equal(body.retryAfter, 40);
  assert.equal(limited.headers.get("retry-after"), "40");
  clock += 40_000;
  assert.equal((await start("a@example.com")).status, 200);
});

test("the cooldown holds across UTC midnight", { skip }, async () => {
  clock = Date.UTC(2026, 11, 13, 23, 59, 50);
  assert.equal((await start("a@example.com")).status, 200);
  clock += 20_000;
  await expectError(await start("a@example.com"), 429, "rate_limited");
});

test("five codes per email per UTC day, then 429 until midnight", { skip }, async () => {
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await start("a@example.com")).status, 200, `code ${i + 1}`);
    clock += 61_000;
  }
  const limited = await start("a@example.com");
  assert.equal(limited.status, 429);
  const { retryAfter } = (await limited.json()) as { retryAfter: number };
  const midnight = Date.UTC(2026, 11, 14);
  assert.equal(retryAfter, Math.ceil((midnight - clock) / 1000));
  clock = midnight + 1000;
  assert.equal((await start("a@example.com")).status, 200);
});

test("twenty starts per IP per hour, whatever the addresses", { skip }, async () => {
  const ip = "203.0.113.50";
  for (let i = 0; i < 20; i += 1) assert.equal((await start(`p${i}@example.com`, ip)).status, 200);
  await expectError(await start("p20@example.com", ip), 429, "rate_limited");
  assert.equal((await start("p20@example.com", "203.0.113.51")).status, 200);
  clock += 61 * MINUTE;
  assert.equal((await start("p21@example.com", ip)).status, 200);
});

test("past MAIL_DAILY_CAP no mail is sent and no code is stored: 503 mail_unavailable", { skip }, async () => {
  env.MAIL_DAILY_CAP = "2";
  // a has an account, so it may use the share kept for existing accounts.
  await signIn("a@example.com", "dev-a");
  clock += 2 * MINUTE;
  assert.equal((await start("a@example.com")).status, 200);
  await expectError(await start("c@example.com"), 503, "mail_unavailable");
  assert.equal(mails.length, 2);
  assert.equal(db.rows("SELECT * FROM codes WHERE email = 'c@example.com'").length, 0);
  clock = Date.UTC(2026, 11, 14, 0, 0, 1);
  assert.equal((await start("c@example.com")).status, 200);
});

test("a Resend failure is 503 mail_unavailable, stores no code and uses none of the address's allowance", { skip }, async () => {
  resendOk = false;
  await expectError(await start("a@example.com"), 503, "mail_unavailable");
  assert.equal(db.rows("SELECT * FROM codes").length, 0);
  assert.equal(db.rows("SELECT * FROM mail_daily").length, 0);
  resendOk = true;
  assert.equal((await start("a@example.com")).status, 200);
});

test("without the Resend key, the pepper or the sender, start is 503 mail_unavailable", { skip }, async () => {
  for (const name of ["RESEND_API_KEY", "CODE_PEPPER", "SYNC_MAIL_FROM"] as const) {
    const saved = env[name];
    delete env[name];
    await expectError(await start("a@example.com"), 503, "mail_unavailable");
    env[name] = saved;
  }
  assert.equal(mails.length, 0);
});

/* Sign-in: verify ----------------------------------------------------------- */

test("verify refuses a malformed body with 400 bad_request", { skip }, async () => {
  await start("a@example.com");
  const code = lastCode("a@example.com");
  for (const json of [
    { email: "a@example.com", code },
    { email: "a@example.com", code, deviceId: "has/slash" },
    { email: "nope", code, deviceId: "dev-a" },
    { email: "a@example.com", code: 123456, deviceId: "dev-a" },
  ]) {
    await expectError(await call("POST", "/v1/auth/verify", { json }), 400, "bad_request");
  }
  await expectError(await call("POST", "/v1/auth/verify", { raw: "{" }), 400, "bad_request");
});

test("verify creates the account once, returns a hashed-at-rest token, and a bare device row", { skip }, async () => {
  const first = await signIn("a@example.com", "dev-a");
  assert.equal(first.isNew, true);
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  const second = await signIn("A@example.com", "dev-b");
  assert.equal(second.isNew, false);
  assert.equal(second.accountId, first.accountId);
  assert.equal(db.rows("SELECT * FROM accounts").length, 1);

  const tokens = db.rows<{ token_hash: string; fresh_until: number }>("SELECT * FROM tokens ORDER BY created_at");
  assert.equal(tokens[0]?.token_hash, sha256(first.token));
  assert.ok(!JSON.stringify(tokens).includes(first.token));
  assert.equal(tokens[1]?.fresh_until, clock + 10 * MINUTE);

  const devices = db.rows<{ device_id: string; key_id: unknown; updated_at: unknown }>("SELECT * FROM devices");
  assert.deepEqual(
    devices.map((d) => [d.device_id, d.key_id, d.updated_at]),
    [
      ["dev-a", null, null],
      ["dev-b", null, null],
    ],
  );
});

test("a wrong code is 401 invalid_code and counts an attempt; four wrong then the right one works", { skip }, async () => {
  await start("a@example.com");
  const code = lastCode("a@example.com");
  for (let i = 0; i < 4; i += 1) {
    await expectError(
      await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code: wrongCode(code), deviceId: "d" } }),
      401,
      "invalid_code",
    );
  }
  assert.equal(db.rows<{ attempts: number }>("SELECT attempts FROM codes")[0]?.attempts, 4);
  const ok = await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code, deviceId: "d" } });
  assert.equal(ok.status, 200);
});

test("the fifth wrong attempt ends the code, so the right one is refused after it", { skip }, async () => {
  await start("a@example.com");
  const code = lastCode("a@example.com");
  for (let i = 0; i < 5; i += 1) {
    await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code: wrongCode(code), deviceId: "d" } });
  }
  await expectError(
    await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code, deviceId: "d" } }),
    401,
    "invalid_code",
  );
});

test("a code expires after 10 minutes", { skip }, async () => {
  await start("a@example.com");
  const code = lastCode("a@example.com");
  clock += 10 * MINUTE;
  await expectError(
    await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code, deviceId: "d" } }),
    401,
    "invalid_code",
  );
});

test("a code works once, and a newer code replaces an older one", { skip }, async () => {
  await start("a@example.com");
  const old = lastCode("a@example.com");
  clock += 61_000;
  await start("a@example.com");
  const fresh = lastCode("a@example.com");
  if (old !== fresh) {
    await expectError(
      await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code: old, deviceId: "d" } }),
      401,
      "invalid_code",
    );
  }
  const json = { email: "a@example.com", code: fresh, deviceId: "d" };
  assert.equal((await call("POST", "/v1/auth/verify", { json })).status, 200);
  await expectError(await call("POST", "/v1/auth/verify", { json }), 401, "invalid_code");
});

test("a code for one address does not sign in another", { skip }, async () => {
  await start("a@example.com");
  await start("b@example.com");
  const json = { email: "b@example.com", code: lastCode("a@example.com"), deviceId: "d" };
  if (json.code !== lastCode("b@example.com")) {
    await expectError(await call("POST", "/v1/auth/verify", { json }), 401, "invalid_code");
  }
});

test("a new device past DEVICE_CAP is 409 device_cap; a known device signs in again and its old token dies", { skip }, async () => {
  env.DEVICE_CAP = "2";
  const a = await signIn("a@example.com", "dev-a");
  await signIn("a@example.com", "dev-b");
  clock += 2 * MINUTE;
  await start("a@example.com");
  await expectError(
    await call("POST", "/v1/auth/verify", {
      json: { email: "a@example.com", code: lastCode("a@example.com"), deviceId: "dev-c" },
    }),
    409,
    "device_cap",
  );
  const again = await signIn("a@example.com", "dev-a");
  assert.equal((await call("GET", "/v1/devices", { token: again.token })).status, 200);
  await expectError(await call("GET", "/v1/devices", { token: a.token }), 401, "unauthorized");
});

/* Authenticated requests ---------------------------------------------------- */

test("every authenticated request updates the token's and the device's last_seen_at", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  clock += 5 * MINUTE;
  await call("GET", "/v1/keys", { token: a.token });
  assert.equal(db.rows<{ last_seen_at: number }>("SELECT last_seen_at FROM tokens")[0]?.last_seen_at, clock);
  assert.equal(db.rows<{ last_seen_at: number }>("SELECT last_seen_at FROM devices")[0]?.last_seen_at, clock);
});

test("keys: 404 no_key, then 201 on the first PUT, then the key back", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await expectError(await call("GET", "/v1/keys", { token: a.token }), 404, "no_key");
  await setKey(a);
  const got = await call("GET", "/v1/keys", { token: a.token });
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), KEY);
});

test("keys: a malformed PUT is 400, and a first PUT naming a key to replace is 409 key_mismatch", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await expectError(await call("PUT", "/v1/keys", { token: a.token, json: {} }), 400, "bad_request");
  await expectError(await call("PUT", "/v1/keys", { token: a.token, json: { keyId: "x", replaces: 7 } }), 400, "bad_request");
  await expectError(
    await call("PUT", "/v1/keys", { token: a.token, json: { ...KEY, keyId: "not base64url!" } }),
    400,
    "bad_request",
  );
  await expectError(
    await call("PUT", "/v1/keys", { token: a.token, json: { ...KEY, replaces: "ghost" } }),
    409,
    "key_mismatch",
  );
});

test("keys: replacing needs a fresh token (reauth), and replaces must name the current key", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  const next = { ...KEY, keyId: "key-two", replaces: KEY.keyId };
  clock += 11 * MINUTE;
  await expectError(await call("PUT", "/v1/keys", { token: a.token, json: next }), 403, "reauth_required");

  clock += 2 * MINUTE;
  await start("a@example.com");
  const code = lastCode("a@example.com");
  await expectError(
    await call("POST", "/v1/auth/reauth", { token: a.token, json: { code: wrongCode(code) } }),
    401,
    "invalid_code",
  );
  await expectError(await call("POST", "/v1/auth/reauth", { token: a.token, json: {} }), 401, "invalid_code");
  const reauthed = await call("POST", "/v1/auth/reauth", { token: a.token, json: { code } });
  assert.equal(reauthed.status, 200);
  assert.deepEqual(await reauthed.json(), { ok: true });

  await expectError(
    await call("PUT", "/v1/keys", { token: a.token, json: { ...next, replaces: "key-zero" } }),
    409,
    "key_mismatch",
  );
  assert.equal((await call("PUT", "/v1/keys", { token: a.token, json: next })).status, 200);
  const got = (await (await call("GET", "/v1/keys", { token: a.token })).json()) as { keyId: string };
  assert.equal(got.keyId, "key-two");
});

test("a token is still fresh nine minutes after verify", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  const next = { ...KEY, keyId: "key-two", replaces: KEY.keyId };
  clock += 9 * MINUTE;
  assert.equal((await call("PUT", "/v1/keys", { token: a.token, json: next })).status, 200);
});

test("devices: the list has self, cap and every device with the contract's fields", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  assert.equal((await upload(a, 1, bytes(10))).status, 200);
  const response = await call("GET", "/v1/devices", { token: b.token });
  assert.equal(response.status, 200);
  const list = (await response.json()) as { self: string; cap: number; devices: Record<string, unknown>[] };
  assert.equal(list.self, "dev-b");
  assert.equal(list.cap, 10);
  assert.deepEqual(list.devices[0], {
    deviceId: "dev-a",
    keyId: KEY.keyId,
    counter: 1,
    size: 10,
    label: "bGFiZWw",
    updatedAt: clock,
    lastSeenAt: clock,
  });
  assert.deepEqual(list.devices[1], {
    deviceId: "dev-b",
    keyId: null,
    counter: 0,
    size: 0,
    label: null,
    updatedAt: null,
    lastSeenAt: clock,
  });
});

test("a record goes up and comes back byte for byte, with X-Key-Id and X-Counter", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  const record = new Uint8Array([84, 80, 83, 49, 1, 0, 9, 9, 9]);
  const put = await upload(a, 3, record);
  assert.equal(put.status, 200);
  assert.deepEqual(await put.json(), { ok: true });
  assert.ok(r2.objects.has(`${a.accountId}/dev-a`));
  const got = await call("GET", "/v1/devices/dev-a", { token: b.token });
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("x-key-id"), KEY.keyId);
  assert.equal(got.headers.get("x-counter"), "3");
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), record);
});

test("a device with no record, or one that does not exist, is 404 on GET", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await signIn("a@example.com", "dev-b");
  await expectError(await call("GET", "/v1/devices/dev-b", { token: a.token }), 404, "not_found");
  await expectError(await call("GET", "/v1/devices/nobody", { token: a.token }), 404, "not_found");
});

test("single writer: a token cannot PUT another device's record (403 not_your_device)", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await signIn("a@example.com", "dev-b");
  await setKey(a);
  await expectError(await upload(a, 1, bytes(5), { id: "dev-b" }), 403, "not_your_device");
  assert.equal(r2.objects.size, 0);
});

test("a malformed record PUT is 400 bad_request", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  const base = { "x-key-id": KEY.keyId, "x-counter": "1", "x-label": "bGFiZWw" };
  for (const headers of [
    { ...base, "x-counter": "0" },
    { ...base, "x-counter": "one" },
    { ...base, "x-label": "" },
    { ...base, "x-key-id": "" },
  ]) {
    await expectError(await call("PUT", "/v1/devices/dev-a", { token: a.token, raw: bytes(4), headers }), 400, "bad_request");
  }
  await expectError(await upload(a, 1, new Uint8Array(0)), 400, "bad_request");
});

test("a record under another key id, or before any key, is 409 key_mismatch", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await expectError(await upload(a, 1, bytes(5)), 409, "key_mismatch");
  await setKey(a);
  await expectError(await upload(a, 1, bytes(5), { keyId: "old-key" }), 409, "key_mismatch");
  assert.equal(r2.objects.size, 0);
});

test("a counter that does not go up is 409 stale_counter", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  assert.equal((await upload(a, 5, bytes(5, 1))).status, 200);
  await expectError(await upload(a, 5, bytes(5, 2)), 409, "stale_counter");
  await expectError(await upload(a, 4, bytes(5, 2)), 409, "stale_counter");
  assert.equal(r2.objects.get(`${a.accountId}/dev-a`)?.bytes[0], 1);
  assert.equal((await upload(a, 6, bytes(5, 3))).status, 200);
});

test("a record over MAX_RECORD_BYTES is 413 too_large", { skip }, async () => {
  env.MAX_RECORD_BYTES = "10";
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  assert.equal((await upload(a, 1, bytes(10))).status, 200);
  await expectError(await upload(a, 2, bytes(11)), 413, "too_large");
});

test("an account over MAX_ACCOUNT_BYTES is 413 account_quota; a device's own old record does not count", { skip }, async () => {
  env.MAX_ACCOUNT_BYTES = "15";
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  assert.equal((await upload(a, 1, bytes(10))).status, 200);
  await expectError(await upload(b, 1, bytes(10)), 413, "account_quota");
  assert.equal((await upload(b, 1, bytes(5))).status, 200);
  assert.equal((await upload(a, 2, bytes(10))).status, 200);
  await expectError(await upload(a, 3, bytes(11)), 413, "account_quota");
});

test("an R2 failure is 503 storage_unavailable and leaves the index and the old record unchanged", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  assert.equal((await upload(a, 1, bytes(4, 1))).status, 200);
  const before = db.rows("SELECT key_id, counter, size, label, updated_at FROM devices");
  r2.failPut = true;
  clock += MINUTE;
  await expectError(await upload(a, 2, bytes(8, 2)), 503, "storage_unavailable");
  assert.deepEqual(db.rows("SELECT key_id, counter, size, label, updated_at FROM devices"), before);
  r2.failPut = false;
  const got = await call("GET", "/v1/devices/dev-a", { token: a.token });
  assert.equal(got.headers.get("x-counter"), "1");
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), bytes(4, 1));
});

test("accounts are isolated: another account's device is 404 to read or delete, and absent from the list", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const z = await signIn("z@example.com", "dev-z");
  await setKey(a);
  assert.equal((await upload(a, 1, bytes(4))).status, 200);
  await expectError(await call("GET", "/v1/devices/dev-a", { token: z.token }), 404, "not_found");
  await expectError(await call("DELETE", "/v1/devices/dev-a", { token: z.token }), 404, "not_found");
  const list = (await (await call("GET", "/v1/devices", { token: z.token })).json()) as { devices: { deviceId: string }[] };
  assert.deepEqual(
    list.devices.map((d) => d.deviceId),
    ["dev-z"],
  );
  await expectError(await call("GET", "/v1/keys", { token: z.token }), 404, "no_key");
  assert.ok(r2.objects.has(`${a.accountId}/dev-a`));
});

test("DELETE of the own id signs out: record, index row and own token gone", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  await upload(a, 1, bytes(4));
  const response = await call("DELETE", "/v1/devices/dev-a", { token: a.token });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(r2.objects.size, 0);
  await expectError(await call("GET", "/v1/devices", { token: a.token }), 401, "unauthorized");
  assert.equal((await call("GET", "/v1/devices", { token: b.token })).status, 200);
  assert.equal(db.rows("SELECT * FROM devices WHERE device_id = 'dev-a'").length, 0);
});

test("DELETE of another id removes that device and its tokens, and the caller stays signed in", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  await upload(b, 1, bytes(4));
  assert.equal((await call("DELETE", "/v1/devices/dev-b", { token: a.token })).status, 200);
  await expectError(await call("GET", "/v1/devices", { token: b.token }), 401, "unauthorized");
  assert.equal(r2.objects.size, 0);
  assert.equal(db.rows("SELECT * FROM tokens WHERE device_id = 'dev-b'").length, 0);
  const list = (await (await call("GET", "/v1/devices", { token: a.token })).json()) as { devices: unknown[] };
  assert.equal(list.devices.length, 1);
  await expectError(await call("DELETE", "/v1/devices/dev-b", { token: a.token }), 404, "not_found");
});

test("reset needs a fresh token when a key exists, then drops key and records but keeps every device signed in", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  await upload(a, 1, bytes(4));
  await upload(b, 1, bytes(4));
  clock += 11 * MINUTE;
  await expectError(await call("DELETE", "/v1/account/data", { token: a.token }), 403, "reauth_required");
  assert.equal(r2.objects.size, 2);

  clock += MINUTE;
  await start("a@example.com");
  assert.equal(
    (await call("POST", "/v1/auth/reauth", { token: a.token, json: { code: lastCode("a@example.com") } })).status,
    200,
  );
  const reset = await call("DELETE", "/v1/account/data", { token: a.token });
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ok: true });
  assert.equal(r2.objects.size, 0);
  await expectError(await call("GET", "/v1/keys", { token: b.token }), 404, "no_key");
  const list = (await (await call("GET", "/v1/devices", { token: b.token })).json()) as {
    devices: { deviceId: string; keyId: unknown; counter: number; updatedAt: unknown }[];
  };
  assert.deepEqual(
    list.devices.map((d) => [d.deviceId, d.keyId, d.counter, d.updatedAt]),
    [
      ["dev-a", null, 0, null],
      ["dev-b", null, 0, null],
    ],
  );
  // A new key and a fresh upload start over.
  await setKey(a);
  assert.equal((await upload(a, 1, bytes(4))).status, 200);
});

test("reset with no key needs no fresh token", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  clock += 11 * MINUTE;
  assert.equal((await call("DELETE", "/v1/account/data", { token: a.token })).status, 200);
});

/* Daily cron ---------------------------------------------------------------- */

test("the cron purges stale devices (record, row, tokens), expired codes and old rate events", { skip }, async () => {
  const stale = await signIn("a@example.com", "dev-stale");
  const fresh = await signIn("a@example.com", "dev-fresh");
  await setKey(stale);
  await upload(stale, 1, bytes(4));
  await upload(fresh, 1, bytes(4));
  const pendingCodeAt = clock;
  await start("b@example.com");

  clock += 179 * DAY;
  await call("GET", "/v1/devices", { token: fresh.token });
  clock += 2 * DAY;
  db.db.prepare("INSERT INTO rate_events (bucket, at) VALUES ('ip:recent', ?)").run(clock - DAY);

  const pending: Promise<unknown>[] = [];
  await worker.scheduled({ cron: "17 3 * * *", scheduledTime: clock }, env, {
    waitUntil: (promise) => pending.push(promise),
  });
  await Promise.all(pending);

  assert.deepEqual(
    db.rows<{ device_id: string }>("SELECT device_id FROM devices").map((d) => d.device_id),
    ["dev-fresh"],
  );
  assert.equal(db.rows("SELECT * FROM tokens WHERE device_id = 'dev-stale'").length, 0);
  assert.equal(r2.objects.has(`${stale.accountId}/dev-stale`), false);
  assert.equal(r2.objects.has(`${fresh.accountId}/dev-fresh`), true);
  assert.equal(db.rows("SELECT * FROM codes WHERE created_at = ?", pendingCodeAt).length, 0);
  assert.deepEqual(
    db.rows<{ bucket: string }>("SELECT bucket FROM rate_events").map((r) => r.bucket),
    ["ip:recent"],
  );
  assert.equal((await call("GET", "/v1/devices", { token: fresh.token })).status, 200);
  await expectError(await call("GET", "/v1/devices", { token: stale.token }), 401, "unauthorized");
});

/* Audit of 2026-12-16 ------------------------------------------------------- */

test("wrong guesses sent in parallel still count: five at most, then the code is dead", { skip }, async () => {
  await start("a@example.com");
  const code = lastCode("a@example.com");
  const guesses = await Promise.all(
    Array.from({ length: 40 }, () =>
      call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code: wrongCode(code), deviceId: "d" } }),
    ),
  );
  for (const response of guesses) await expectError(response, 401, "invalid_code");
  const row = db.rows<{ attempts: number; used: number }>("SELECT attempts, used FROM codes")[0];
  assert.equal(row?.attempts, 5, "no guess past the fifth was even compared");
  assert.equal(row?.used, 1);
  await expectError(
    await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code, deviceId: "d" } }),
    401,
    "invalid_code",
  );
});

test("verify: at most 30 code checks per IP an hour, then 429 rate_limited", { skip }, async () => {
  await start("a@example.com");
  const code = lastCode("a@example.com");
  const json = { email: "a@example.com", code: wrongCode(code), deviceId: "d" };
  for (let i = 0; i < 30; i += 1) {
    assert.equal((await call("POST", "/v1/auth/verify", { json, ip: "203.0.113.9" })).status, 401);
  }
  const refused = await call("POST", "/v1/auth/verify", { json, ip: "203.0.113.9" });
  await expectError(refused, 429, "rate_limited");
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  assert.equal((await call("POST", "/v1/auth/verify", { json, ip: "203.0.113.10" })).status, 401, "another IP is its own");
  clock += 61 * MINUTE;
  assert.equal((await call("POST", "/v1/auth/verify", { json, ip: "203.0.113.9" })).status, 401, "an hour later");
  assert.equal(db.rows("SELECT * FROM rate_events WHERE bucket LIKE '%203.0.113%'").length, 0, "the IP is stored hashed");
});

test("the last fifth of MAIL_DAILY_CAP is kept for addresses that already have an account", { skip }, async () => {
  env.MAIL_DAILY_CAP = "5";
  await signIn("a@example.com", "dev-a");
  for (const email of ["n1@example.com", "n2@example.com", "n3@example.com"]) {
    assert.equal((await start(email)).status, 200, "below the share, new addresses are answered as known ones");
  }
  await expectError(await start("n4@example.com"), 503, "mail_unavailable");
  assert.equal(db.rows("SELECT * FROM codes WHERE email = 'n4@example.com'").length, 0);
  clock += 2 * MINUTE;
  assert.equal((await start("a@example.com")).status, 200, "an existing account still gets its code");
  await expectError(await start("a@example.com"), 429, "rate_limited");
  clock += 2 * MINUTE;
  await expectError(await start("a@example.com"), 503, "mail_unavailable");
  assert.equal(mails.length, 5);
});

test("Start fresh emails the account address; a reset with no key sends nothing; a mail failure fails nothing", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  assert.equal((await call("DELETE", "/v1/account/data", { token: a.token })).status, 200);
  assert.equal(mails.length, 1, "no key, nothing started fresh: only the sign-in code");
  await setKey(a);
  assert.equal((await call("DELETE", "/v1/account/data", { token: a.token })).status, 200);
  assert.equal(mails.length, 2);
  const told = mails[1] as Mail;
  assert.equal(told.to, "a@example.com");
  assert.equal(told.subject, "Your TabsPack sync was started fresh");
  assert.match(told.text, /started fresh from one of your browsers/);
  assert.match(told.text, /If this was not you/);
  assert.doesNotMatch(told.text, /dev-a|\d{6}/, "no device id and no code");

  await setKey(a);
  resendOk = false;
  assert.equal((await call("DELETE", "/v1/account/data", { token: a.token })).status, 200, "best effort");
});

test("a record upload whose body never arrives is 400 bad_request, and the index is unchanged", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new TypeError("client went away"));
    },
  });
  const response = await worker.fetch(
    new Request(`${ORIGIN}/v1/devices/dev-a`, {
      method: "PUT",
      body,
      headers: {
        authorization: `Bearer ${a.token}`,
        "content-type": "application/octet-stream",
        "x-key-id": KEY.keyId,
        "x-counter": "1",
        "x-label": "bGFiZWw",
      },
      duplex: "half",
    } as RequestInit),
    env,
    { waitUntil: () => undefined },
  );
  await expectError(response, 400, "bad_request");
  assert.equal(r2.objects.size, 0);
});

test("DEVICE_CAP is held by the insert itself: a new device at the cap leaves no row and no token", { skip }, async () => {
  env.DEVICE_CAP = "2";
  const a = await signIn("a@example.com", "dev-a");
  // A second device row that appeared after any earlier check could have read the count.
  db.db.prepare("INSERT INTO devices (account_id, device_id, last_seen_at) VALUES (?, 'dev-x', ?)").run(a.accountId, clock);
  clock += 2 * MINUTE;
  await start("a@example.com");
  await expectError(
    await call("POST", "/v1/auth/verify", { json: { email: "a@example.com", code: lastCode("a@example.com"), deviceId: "dev-c" } }),
    409,
    "device_cap",
  );
  assert.equal(db.rows("SELECT * FROM devices WHERE device_id = 'dev-c'").length, 0);
  assert.equal(db.rows("SELECT * FROM tokens WHERE device_id = 'dev-c'").length, 0);
});

test("the cron deletes an account left with no device and no token, with its key id, and keeps the rest", { skip }, async () => {
  const gone = await signIn("gone@example.com", "dev-g");
  await setKey(gone);
  const kept = await signIn("kept@example.com", "dev-k");
  assert.equal((await call("DELETE", "/v1/devices/dev-g", { token: gone.token })).status, 200);
  // Made a moment ago, nothing signed in yet: a verify may still be running.
  db.db.prepare("INSERT INTO accounts (id, email, created_at) VALUES ('young', 'young@example.com', ?)").run(clock);
  clock += 2 * DAY;
  await call("GET", "/v1/devices", { token: kept.token });
  db.db.prepare("INSERT INTO accounts (id, email, created_at) VALUES ('young2', 'young2@example.com', ?)").run(clock);
  await purge(env);
  assert.deepEqual(
    db.rows<{ email: string }>("SELECT email FROM accounts ORDER BY email").map((r) => r.email),
    ["kept@example.com", "young2@example.com"],
  );
});

test("the cron keeps a device whose R2 delete failed, for the next run", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  await setKey(a);
  await upload(a, 1, bytes(4));
  clock += 181 * DAY;
  r2.failDelete = true;
  assert.deepEqual(await purge(env), { devices: 0 });
  assert.equal(db.rows("SELECT * FROM devices").length, 1);
  r2.failDelete = false;
  assert.deepEqual(await purge(env), { devices: 1 });
  assert.equal(db.rows("SELECT * FROM devices").length, 0);
});

test("every error is JSON, uncached, of the shape {error}", { skip }, async () => {
  const response = await call("GET", "/nowhere");
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys((await response.json()) as object), ["error"]);
});

/* Join requests, T-720 -------------------------------------------------------- */

/** A raw uncompressed P-256 point is 65 bytes starting 0x04: 87 base64url characters starting "B". */
const PUB = `B${"A".repeat(86)}`;
const PUB2 = `B${"Q".repeat(86)}`;
/** A grant is 125 bytes: 167 base64url characters. The worker never opens it. */
const GRANT = "g".repeat(167);

interface JoinBody {
  joinId: string;
  expiresAt: number;
}

async function createJoin(session: Session, pub = PUB): Promise<JoinBody> {
  const response = await call("POST", "/v1/join", { token: session.token, json: { pub } });
  assert.equal(response.status, 201);
  return (await response.json()) as JoinBody;
}

async function listJoins(session: Session): Promise<{ joinId: string; deviceId: string; pub: string; createdAt: number; expiresAt: number }[]> {
  const response = await call("GET", "/v1/join", { token: session.token });
  assert.equal(response.status, 200);
  return ((await response.json()) as { requests: { joinId: string; deviceId: string; pub: string; createdAt: number; expiresAt: number }[] }).requests;
}

/** Signs in several devices on one account, stepping past the five-codes-a-day limit. */
async function signInMany(email: string, ids: string[]): Promise<Session[]> {
  const out: Session[] = [];
  for (const [index, id] of ids.entries()) {
    if (index > 0 && index % 5 === 0) clock += DAY;
    out.push(await signIn(email, id));
  }
  return out;
}

test("join: every route needs a token", { skip }, async () => {
  for (const [method, path] of [
    ["POST", "/v1/join"],
    ["GET", "/v1/join"],
    ["GET", "/v1/join/abc"],
    ["DELETE", "/v1/join/abc"],
    ["POST", "/v1/join/abc/approve"],
  ] as const) {
    await expectError(await call(method, path, method === "GET" ? {} : { json: {} }), 401, "unauthorized");
  }
});

test("join: create is 201 with a 15 minute expiry, and the list shows it to other devices only", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await expectError(await call("POST", "/v1/join", { token: b.token, json: { pub: "short" } }), 400, "bad_request");
  await expectError(await call("POST", "/v1/join", { token: b.token, json: { pub: `C${"A".repeat(86)}` } }), 400, "bad_request");
  const created = await createJoin(b);
  assert.equal(created.expiresAt, clock + 15 * MINUTE);
  assert.match(created.joinId, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(await listJoins(a), [
    { joinId: created.joinId, deviceId: "dev-b", pub: PUB, createdAt: clock, expiresAt: clock + 15 * MINUTE },
  ]);
  assert.deepEqual(await listJoins(b), [], "a device never sees its own request");
  // Another account sees nothing.
  const other = await signIn("other@example.com", "dev-x");
  assert.deepEqual(await listJoins(other), []);
});

test("join: a new request from the same device replaces its old one", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  const first = await createJoin(b);
  const second = await createJoin(b, PUB2);
  const list = await listJoins(a);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.joinId, second.joinId);
  assert.equal(list[0]?.pub, PUB2);
  await expectError(await call("GET", `/v1/join/${first.joinId}`, { token: b.token }), 404, "not_found");
});

test("join: approve needs another device of the account and the current keyId", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  const { joinId } = await createJoin(b);
  // No key on the account yet.
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: GRANT } }), 409, "key_mismatch");
  await setKey(a);
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: "short" } }), 400, "bad_request");
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: b.token, json: { keyId: KEY.keyId, grant: GRANT } }), 403, "same_device");
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: "old-key", grant: GRANT } }), 409, "key_mismatch");
  const other = await signIn("other@example.com", "dev-x");
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: other.token, json: { keyId: KEY.keyId, grant: GRANT } }), 404, "not_found");
  await expectError(await call("POST", `/v1/join/nope/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: GRANT } }), 404, "not_found");

  assert.equal((await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: GRANT } })).status, 200);
  assert.deepEqual(await listJoins(a), [], "an approved request is no longer pending");
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: GRANT } }), 404, "not_found");
});

test("join: only the requester reads its request, and an approved grant is served once", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  const { joinId } = await createJoin(b);
  const pending = await call("GET", `/v1/join/${joinId}`, { token: b.token });
  assert.deepEqual(await pending.json(), { status: "pending" });
  await expectError(await call("GET", `/v1/join/${joinId}`, { token: a.token }), 404, "not_found");
  await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: GRANT } });
  const approved = await call("GET", `/v1/join/${joinId}`, { token: b.token });
  assert.equal(approved.status, 200);
  assert.deepEqual(await approved.json(), { status: "approved", keyId: KEY.keyId, grant: GRANT });
  await expectError(await call("GET", `/v1/join/${joinId}`, { token: b.token }), 404, "not_found");
  assert.equal(db.rows("SELECT * FROM joins").length, 0, "the grant is gone from the server");
});

test("join: Not me denies, the requester hears it once; the requester can cancel its own", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  const { joinId } = await createJoin(b);
  assert.equal((await call("DELETE", `/v1/join/${joinId}`, { token: a.token })).status, 200);
  assert.deepEqual(await listJoins(a), []);
  assert.deepEqual(await (await call("GET", `/v1/join/${joinId}`, { token: b.token })).json(), { status: "denied" });
  await expectError(await call("GET", `/v1/join/${joinId}`, { token: b.token }), 404, "not_found");

  const again = await createJoin(b);
  assert.equal((await call("DELETE", `/v1/join/${again.joinId}`, { token: b.token })).status, 200);
  assert.equal(db.rows("SELECT * FROM joins").length, 0);
  await expectError(await call("DELETE", `/v1/join/${again.joinId}`, { token: a.token }), 404, "not_found");
});

test("join: a request expires after 15 minutes", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  const { joinId } = await createJoin(b);
  clock += 14 * MINUTE;
  assert.equal((await listJoins(a)).length, 1);
  clock += 2 * MINUTE;
  assert.deepEqual(await listJoins(a), []);
  await expectError(await call("POST", `/v1/join/${joinId}/approve`, { token: a.token, json: { keyId: KEY.keyId, grant: GRANT } }), 404, "not_found");
  await expectError(await call("GET", `/v1/join/${joinId}`, { token: b.token }), 404, "not_found");
});

test("join: at most 5 pending per account from other devices, then 429 too_many_requests", { skip }, async () => {
  const sessions = await signInMany("a@example.com", ["d1", "d2", "d3", "d4", "d5", "d6", "d7"]);
  for (const session of sessions.slice(0, 5)) await createJoin(session);
  await expectError(await call("POST", "/v1/join", { token: sessions[5]?.token, json: { pub: PUB } }), 429, "too_many_requests");
  // A device that already has one may always ask again.
  assert.equal((await call("POST", "/v1/join", { token: sessions[0]?.token, json: { pub: PUB2 } })).status, 201);
  assert.equal((await listJoins(sessions[6] as Session)).length, 5);
});

test("join: at most 30 created per account per hour, then 429 rate_limited", { skip }, async () => {
  const b = await signIn("a@example.com", "dev-b");
  for (let i = 0; i < 30; i += 1) await createJoin(b);
  const limited = await call("POST", "/v1/join", { token: b.token, json: { pub: PUB } });
  assert.equal(limited.status, 429);
  const body = (await limited.json()) as { error: string; retryAfter: number };
  assert.equal(body.error, "rate_limited");
  assert.ok(body.retryAfter > 0 && body.retryAfter <= 3600);
  clock += 61 * MINUTE;
  assert.equal((await call("POST", "/v1/join", { token: b.token, json: { pub: PUB } })).status, 201);
});

test("join: reset deletes every join request of the account", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  await createJoin(b);
  clock += 11 * MINUTE;
  await start("a@example.com");
  await call("POST", "/v1/auth/reauth", { token: a.token, json: { code: lastCode("a@example.com") } });
  assert.equal((await call("DELETE", "/v1/account/data", { token: a.token })).status, 200);
  assert.equal(db.rows("SELECT * FROM joins").length, 0);
});

test("join: signing out or removing a device drops its request", { skip }, async () => {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await createJoin(b);
  assert.equal((await call("DELETE", "/v1/devices/dev-b", { token: a.token })).status, 200);
  assert.equal(db.rows("SELECT * FROM joins").length, 0);
});

test("join: the cron purges expired join requests and keeps live ones", { skip }, async () => {
  const sessions = await signInMany("a@example.com", ["d1", "d2"]);
  await createJoin(sessions[0] as Session);
  clock += 20 * MINUTE;
  await createJoin(sessions[1] as Session);
  await purge(env);
  assert.deepEqual(
    db.rows<{ device_id: string }>("SELECT device_id FROM joins").map((row) => row.device_id),
    ["d2"],
  );
});

test("migration 0002 dropped the passphrase columns", { skip }, async () => {
  const columns = db.rows<{ name: string }>("PRAGMA table_info(accounts)").map((row) => row.name);
  assert.deepEqual(columns, ["id", "email", "created_at", "key_id", "key_updated_at"]);
});

/* The inbox, T-723 ----------------------------------------------------------- */

function commandId(n: number): string {
  return String(n).padStart(22, "c");
}

function blobOf(size: number, fill = 9): string {
  return Buffer.from(new Uint8Array(size).fill(fill)).toString("base64url");
}

function sendTo(from: Session, target: string, body: Record<string, unknown>) {
  return call("POST", `/v1/devices/${target}/inbox`, { token: from.token, json: body });
}

function command(n: number, size = 64): { commandId: string; keyId: string; blob: string } {
  return { commandId: commandId(n), keyId: KEY.keyId, blob: blobOf(size) };
}

async function inboxOf(session: Session) {
  const response = await call("GET", "/v1/inbox", { token: session.token });
  assert.equal(response.status, 200);
  return ((await response.json()) as {
    commands: { commandId: string; senderDeviceId: string; keyId: string; blob: string; createdAt: number }[];
  }).commands;
}

async function outboxOf(session: Session, ids: string[]) {
  const response = await call("GET", `/v1/outbox?ids=${ids.join(",")}`, { token: session.token });
  assert.equal(response.status, 200);
  return ((await response.json()) as { commands: { commandId: string; status: string }[] }).commands;
}

async function pair(): Promise<{ a: Session; b: Session }> {
  const a = await signIn("a@example.com", "dev-a");
  const b = await signIn("a@example.com", "dev-b");
  await setKey(a);
  return { a, b };
}

test("inbox: every route needs a token", { skip }, async () => {
  for (const [method, path] of [
    ["POST", "/v1/devices/dev-b/inbox"],
    ["GET", "/v1/inbox"],
    ["POST", `/v1/inbox/${commandId(1)}/done`],
    ["GET", `/v1/outbox?ids=${commandId(1)}`],
  ] as const) {
    await expectError(await call(method, path, method === "GET" ? {} : { json: {} }), 401, "unauthorized");
  }
});

test("inbox: a command goes to its target only, oldest first, and the server keeps the blob as it came", { skip }, async () => {
  const { a, b } = await pair();
  const first = command(1);
  const sent = await sendTo(a, "dev-b", first);
  assert.equal(sent.status, 201);
  assert.deepEqual(await sent.json(), { ok: true });
  clock += MINUTE;
  assert.equal((await sendTo(a, "dev-b", command(2, 10))).status, 201);

  const listed = await inboxOf(b);
  assert.deepEqual(
    listed.map((entry) => entry.commandId),
    [commandId(1), commandId(2)],
  );
  assert.deepEqual(listed[0], { commandId: commandId(1), senderDeviceId: "dev-a", keyId: KEY.keyId, blob: first.blob, createdAt: clock - MINUTE });
  assert.deepEqual(await inboxOf(a), [], "the sender's own inbox is empty");
  const other = await signIn("other@example.com", "dev-x");
  assert.deepEqual(await inboxOf(other), [], "another account sees nothing");

  const row = db.rows<{ blob: string; size: number; status: string; sender_device_id: string }>(
    "SELECT blob, size, status, sender_device_id FROM commands WHERE id = ?",
    commandId(1),
  )[0];
  assert.equal(row?.blob, first.blob, "stored exactly as sent: opaque");
  assert.equal(row?.size, 64, "size is the decoded byte count");
  assert.equal(row?.status, "pending");
});

test("inbox: done is the target's alone; the sender reads the status in its outbox", { skip }, async () => {
  const { a, b } = await pair();
  await sendTo(a, "dev-b", command(1));
  assert.deepEqual(await outboxOf(a, [commandId(1)]), [{ commandId: commandId(1), status: "pending" }]);

  await expectError(await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: a.token }), 404, "not_found");
  await expectError(await call("POST", `/v1/inbox/${commandId(9)}/done`, { token: b.token }), 404, "not_found");
  await expectError(await call("POST", "/v1/inbox/short/done", { token: b.token }), 404, "not_found");
  const other = await signIn("other@example.com", "dev-x");
  await expectError(await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: other.token }), 404, "not_found");

  const done = await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: b.token });
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), { ok: true });
  assert.deepEqual(await inboxOf(b), []);
  assert.deepEqual(await outboxOf(a, [commandId(1)]), [{ commandId: commandId(1), status: "done" }]);
  assert.equal(db.rows<{ blob: string }>("SELECT blob FROM commands")[0]?.blob, "", "the blob goes once it is done");
  // Said twice, because the first answer can be lost on the way back.
  assert.equal((await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: b.token })).status, 200);

  // The outbox answers only the caller's own sent commands, and leaves out the rest.
  assert.deepEqual(await outboxOf(b, [commandId(1)]), []);
  assert.deepEqual(await outboxOf(other, [commandId(1)]), []);
  assert.deepEqual(await outboxOf(a, [commandId(1), commandId(7)]), [{ commandId: commandId(1), status: "done" }]);
});

test("inbox: malformed input is 400 bad_request", { skip }, async () => {
  const { a } = await pair();
  for (const body of [
    {},
    { ...command(1), commandId: "short" },
    { ...command(1), commandId: `${commandId(1)}x` },
    { ...command(1), commandId: "c/cccccccccccccccccccc" },
    { ...command(1), keyId: 7 },
    { ...command(1), keyId: "not base64url!" },
    { ...command(1), blob: "" },
    { ...command(1), blob: "abc=" },
    { ...command(1), blob: "abcde" },
    { ...command(1), blob: 12 },
  ]) {
    await expectError(await sendTo(a, "dev-b", body), 400, "bad_request");
  }
  await expectError(await call("POST", "/v1/devices/dev-b/inbox", { token: a.token, raw: "not json" }), 400, "bad_request");
  for (const query of ["", "?ids=", "?ids=short", `?ids=${commandId(1)},bad`, `?ids=${Array.from({ length: 51 }, (_, i) => commandId(i)).join(",")}`]) {
    await expectError(await call("GET", `/v1/outbox${query}`, { token: a.token }), 400, "bad_request");
  }
  assert.equal(db.rows("SELECT * FROM commands").length, 0);
});

test("inbox: a target outside the account is 404, another key 409 key_mismatch, a reused id 409 duplicate", { skip }, async () => {
  const { a } = await pair();
  await signIn("other@example.com", "dev-x");
  await expectError(await sendTo(a, "dev-x", command(1)), 404, "not_found");
  await expectError(await sendTo(a, "nobody", command(1)), 404, "not_found");
  await expectError(await sendTo(a, "has%2Fslash", command(1)), 404, "not_found");
  await expectError(await sendTo(a, "dev-b", { ...command(1), keyId: "old-key" }), 409, "key_mismatch");
  assert.equal((await sendTo(a, "dev-b", command(1))).status, 201);
  await expectError(await sendTo(a, "dev-b", command(1)), 409, "duplicate");
  // An account with no key yet has nothing a command could be sealed with.
  const c = await signIn("c@example.com", "dev-c");
  await signIn("c@example.com", "dev-d");
  await expectError(await sendTo(c, "dev-d", command(2)), 409, "key_mismatch");
});

test("inbox: a blob over MAX_COMMAND_BYTES is 413 too_large, by size and by declared length", { skip }, async () => {
  const { a } = await pair();
  env.MAX_COMMAND_BYTES = "1000";
  assert.equal((await sendTo(a, "dev-b", command(1, 1000))).status, 201);
  await expectError(await sendTo(a, "dev-b", command(2, 1001)), 413, "too_large");
  await expectError(
    await call("POST", "/v1/devices/dev-b/inbox", {
      token: a.token,
      raw: JSON.stringify(command(3, 10)),
      headers: { "content-type": "application/json", "content-length": "999999" },
    }),
    413,
    "too_large",
  );
  // The default is 256 KB.
  delete env.MAX_COMMAND_BYTES;
  assert.equal((await sendTo(a, "dev-b", command(4, 262_144))).status, 201);
  await expectError(await sendTo(a, "dev-b", command(5, 262_145)), 413, "too_large");
});

test("inbox: at most INBOX_MAX_PENDING waiting per target, then 429 inbox_full", { skip }, async () => {
  const { a, b } = await pair();
  env.INBOX_MAX_PENDING = "3";
  for (let i = 1; i <= 3; i += 1) assert.equal((await sendTo(a, "dev-b", command(i))).status, 201);
  await expectError(await sendTo(a, "dev-b", command(4)), 429, "inbox_full");
  // Another target has its own room.
  await signIn("a@example.com", "dev-c");
  assert.equal((await sendTo(a, "dev-c", command(5))).status, 201);
  // A done command no longer counts.
  await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: b.token });
  assert.equal((await sendTo(a, "dev-b", command(4))).status, 201);
});

test("inbox: the list is a page of 50, oldest first", { skip }, async () => {
  const { a, b } = await pair();
  for (let i = 0; i < 55; i += 1) {
    clock += 1000;
    await sendTo(a, "dev-b", command(i, 8));
  }
  const listed = await inboxOf(b);
  assert.equal(listed.length, 50);
  assert.equal(listed[0]?.commandId, commandId(0));
  assert.equal(listed[49]?.commandId, commandId(49));
});

test("inbox: pending commands expire after 14 days, done ones 7 days after done, and the cron deletes both", { skip }, async () => {
  const { a, b } = await pair();
  await sendTo(a, "dev-b", command(1));
  await sendTo(a, "dev-b", command(2));
  await call("POST", `/v1/inbox/${commandId(2)}/done`, { token: b.token });
  clock += 6 * DAY;
  await purge(env);
  assert.equal(db.rows("SELECT * FROM commands").length, 2, "nothing is due yet");
  clock += 2 * DAY;
  // The done one is past its 7 days: gone from the outbox, and from storage.
  assert.deepEqual(await outboxOf(a, [commandId(1), commandId(2)]), [{ commandId: commandId(1), status: "pending" }]);
  await purge(env);
  assert.deepEqual(db.rows<{ id: string }>("SELECT id FROM commands").map((row) => row.id), [commandId(1)]);
  clock += 7 * DAY;
  assert.deepEqual(await inboxOf(b), [], "past 14 days a pending command is not served");
  assert.deepEqual(await outboxOf(a, [commandId(1)]), [], "and the sender sees it gone");
  await purge(env);
  assert.equal(db.rows("SELECT * FROM commands").length, 0);
});

test("inbox: the TTL is a var", { skip }, async () => {
  const { a, b } = await pair();
  env.COMMAND_TTL_DAYS = "1";
  await sendTo(a, "dev-b", command(1));
  clock += DAY + MINUTE;
  assert.deepEqual(await inboxOf(b), []);
});

test("inbox: removing a device, or its sign out, deletes the commands it sent and received", { skip }, async () => {
  const { a, b } = await pair();
  const c = await signIn("a@example.com", "dev-c");
  await sendTo(a, "dev-b", command(1));
  await sendTo(b, "dev-a", command(2));
  await sendTo(a, "dev-c", command(3));
  await sendTo(c, "dev-a", command(4));
  assert.equal((await call("DELETE", "/v1/devices/dev-b", { token: a.token })).status, 200);
  assert.deepEqual(db.rows<{ id: string }>("SELECT id FROM commands ORDER BY id").map((row) => row.id), [commandId(3), commandId(4)]);
  assert.equal((await call("DELETE", "/v1/devices/dev-c", { token: c.token })).status, 200, "sign out");
  assert.equal(db.rows("SELECT * FROM commands").length, 0);
});

test("inbox: reset deletes every command of the account and none of another's", { skip }, async () => {
  const { a } = await pair();
  await sendTo(a, "dev-b", command(1));
  const x = await signIn("x@example.com", "dev-x");
  await signIn("x@example.com", "dev-y");
  await call("PUT", "/v1/keys", { token: x.token, json: { ...KEY, replaces: null } });
  await sendTo(x, "dev-y", command(2));
  clock += 11 * MINUTE;
  await start("a@example.com");
  await call("POST", "/v1/auth/reauth", { token: a.token, json: { code: lastCode("a@example.com") } });
  assert.equal((await call("DELETE", "/v1/account/data", { token: a.token })).status, 200);
  assert.deepEqual(db.rows<{ id: string }>("SELECT id FROM commands").map((row) => row.id), [commandId(2)]);
});

test("inbox: the cron's stale-device purge takes that device's commands too", { skip }, async () => {
  const { a } = await pair();
  await sendTo(a, "dev-b", command(1));
  clock += 181 * DAY;
  await purge(env);
  assert.equal(db.rows("SELECT * FROM commands").length, 0);
});

test("inbox: CORS lets an extension page send POST to the inbox", { skip }, async () => {
  const response = await call("OPTIONS", "/v1/devices/dev-b/inbox", { headers: { origin: "chrome-extension://abcdefghijklmnop" } });
  assert.equal(response.status, 204);
  assert.match(response.headers.get("access-control-allow-methods") ?? "", /POST/);
});

test("migration 0003 created the commands table as docs/SYNC.md section 4 writes it", { skip }, async () => {
  const columns = db.rows<{ name: string }>("PRAGMA table_info(commands)").map((row) => row.name);
  assert.deepEqual(columns, [
    "id",
    "account_id",
    "target_device_id",
    "sender_device_id",
    "key_id",
    "blob",
    "size",
    "created_at",
    "expires_at",
    "status",
    "done_at",
  ]);
});

/* Inbox limits per account, from the audit of T-723 -------------------------- */

test("inbox: at most 120 commands sent per account per hour, then 429 rate_limited with retryAfter", { skip }, async () => {
  const { a, b } = await pair();
  const c = await signIn("a@example.com", "dev-c");
  for (let i = 0; i < 120; i += 1) {
    // Spread over two targets and two senders: the limit is the account's.
    const from = i % 2 === 0 ? a : b;
    const to = i % 2 === 0 ? "dev-b" : "dev-c";
    assert.equal((await sendTo(from, to, command(i, 8))).status, 201, `send ${i}`);
  }
  const refused = await sendTo(c, "dev-a", command(500, 8));
  assert.equal(refused.status, 429);
  const body = (await refused.json()) as { error: string; retryAfter: number };
  assert.equal(body.error, "rate_limited");
  assert.ok(body.retryAfter > 0 && body.retryAfter <= 3600, String(body.retryAfter));
  assert.equal(db.rows("SELECT * FROM commands WHERE id = ?", commandId(500)).length, 0, "nothing stored");
  // Another account is not held back.
  const x = await signIn("x@example.com", "dev-x");
  await signIn("x@example.com", "dev-y");
  await call("PUT", "/v1/keys", { token: x.token, json: { ...KEY, replaces: null } });
  assert.equal((await sendTo(x, "dev-y", command(501, 8))).status, 201);
  // An hour on, the account may send again.
  clock += 61 * MINUTE;
  assert.equal((await sendTo(c, "dev-a", command(502, 8))).status, 201);
});

test("inbox: waiting command bytes per account are capped by MAX_ACCOUNT_COMMAND_BYTES (413 account_quota)", { skip }, async () => {
  const { a, b } = await pair();
  await signIn("a@example.com", "dev-c");
  env.MAX_ACCOUNT_COMMAND_BYTES = "1000";
  assert.equal((await sendTo(a, "dev-b", command(1, 600))).status, 201);
  // Another target, the same account: still counted.
  await expectError(await sendTo(a, "dev-c", command(2, 500)), 413, "account_quota");
  assert.equal((await sendTo(a, "dev-c", command(3, 400))).status, 201, "exactly at the cap is allowed");
  // A done command keeps no blob, so it frees its bytes.
  await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: b.token });
  assert.equal((await sendTo(a, "dev-c", command(2, 500))).status, 201);
  // The default is 10 000 000 bytes.
  delete env.MAX_ACCOUNT_COMMAND_BYTES;
  db.rows("DELETE FROM commands");
  for (let i = 0; i < 38; i += 1) assert.equal((await sendTo(a, i % 2 ? "dev-b" : "dev-c", command(10 + i, 262_144))).status, 201);
  await expectError(await sendTo(a, "dev-b", command(99, 262_144)), 413, "account_quota");
});

test("inbox: an expired command is gone at once on any inbox read, not left for the cron", { skip }, async () => {
  const { a, b } = await pair();
  await sendTo(a, "dev-b", command(1));
  await sendTo(a, "dev-b", command(2));
  await call("POST", `/v1/inbox/${commandId(2)}/done`, { token: b.token });
  assert.equal(db.rows<{ blob: string }>("SELECT blob FROM commands WHERE id = ?", commandId(2))[0]?.blob, "", "done keeps no blob");
  clock += 7 * DAY + MINUTE;
  // The done one is past its 7 days: the next read deletes its row.
  assert.deepEqual((await inboxOf(b)).map((entry) => entry.commandId), [commandId(1)]);
  assert.deepEqual(db.rows<{ id: string }>("SELECT id FROM commands").map((row) => row.id), [commandId(1)]);
  clock += 7 * DAY;
  // The pending one is past 14 days: an expired command cannot be marked done, and its blob is deleted.
  await expectError(await call("POST", `/v1/inbox/${commandId(1)}/done`, { token: b.token }), 404, "not_found");
  assert.equal(db.rows("SELECT * FROM commands").length, 0, "deleted without waiting for the cron");
  // The sender's outbox read does the same for its account.
  await sendTo(a, "dev-b", command(3));
  clock += 14 * DAY;
  assert.deepEqual(await outboxOf(a, [commandId(3)]), []);
  assert.equal(db.rows("SELECT * FROM commands").length, 0);
});
