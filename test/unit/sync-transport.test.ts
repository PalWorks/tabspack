// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-719. The sync transport, against docs/SYNC.md Table S1.
 *
 * What it protects: that every status and error code the worker can send maps
 * to one typed outcome the engine and the interface can act on, that the body's
 * code wins over the status (401 is `invalid_code` on verify and
 * `unauthorized` everywhere else), and that every request leaves with
 * `credentials: "omit"`, no referrer, no cache, no redirect following, a
 * timeout, and the bearer token only on authenticated routes, to the one
 * pinned origin.
 *
 * What it rejects: a 200 that is not our worker's answer (a captive portal),
 * a record without its key id or counter headers, a network failure or a
 * timeout dressed up as anything but `offline`.
 *
 * What green does not prove: that the deployed worker answers this way (the
 * worker's own tests and scripts/e2e-sync.mjs cover that), or that a browser
 * applies these request options the way node's fetch types describe them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SYNC_DATA_COLLECTION,
  SYNC_ORIGIN,
  SYNC_PERMISSION,
  createTransport,
  type SyncErrorCode,
} from "../../src/core/sync/transport.js";

interface Seen {
  url: string;
  init: RequestInit;
}

function stub(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return await answer(url, init);
  };
  return { transport: createTransport({ fetch, timeoutMs: 200 }), seen };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("the origin, the permission and the data consent are exactly what docs/SYNC.md says", () => {
  assert.equal(SYNC_ORIGIN, "https://tabspack-sync.palworks.ai");
  assert.equal(SYNC_PERMISSION, "https://tabspack-sync.palworks.ai/*");
  assert.deepEqual(SYNC_DATA_COLLECTION, ["browsingActivity", "personallyIdentifyingInfo"]);
});

test("every request omits credentials, referrer and cache, refuses redirects and carries a signal", async () => {
  const { transport, seen } = stub(() => json(200, { ok: true }));
  await transport.authStart("someone@example.com");
  await transport.deleteAccountData("tok");
  for (const { url, init } of seen) {
    assert.ok(url.startsWith(`${SYNC_ORIGIN}/v1/`), url);
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("the bearer token goes only on authenticated routes", async () => {
  const { transport, seen } = stub(() => json(200, { ok: true }));
  await transport.authStart("someone@example.com");
  await transport.authReauth("tok-1", "123456");
  const headers = seen.map(({ init }) => init.headers as Record<string, string>);
  assert.equal(headers[0]?.["authorization"], undefined);
  assert.equal(headers[1]?.["authorization"], "Bearer tok-1");
  assert.deepEqual(JSON.parse(String(seen[0]?.init.body)), { email: "someone@example.com" });
});

test("each route uses the method and path in Table S1", async () => {
  const { transport, seen } = stub((url) => {
    if (url.endsWith("/v1/keys")) return json(200, { keyId: "k" });
    if (url.endsWith("/v1/join") && seenMethod === "POST") return json(201, { joinId: "j1", expiresAt: 5 });
    if (url.endsWith("/v1/join")) return json(200, { requests: [] });
    if (url.endsWith("/v1/join/j%201") && seenMethod === "GET") return json(200, { status: "pending" });
    if (url.endsWith("/v1/devices")) return json(200, { self: "d1", cap: 10, devices: [] });
    if (url.endsWith("/v1/auth/verify")) return json(200, { token: "t", accountId: "a", isNew: true });
    if (url.includes("/v1/devices/") && seenMethod === "GET")
      return new Response(new Uint8Array([1]), { status: 200, headers: { "x-key-id": "k", "x-counter": "3" } });
    return json(200, { ok: true });
  });
  let seenMethod = "";
  const track = <T>(method: string, run: () => Promise<T>) => {
    seenMethod = method;
    return run();
  };
  await track("POST", () => transport.authStart("e@example.com"));
  await track("POST", () => transport.authVerify("e@example.com", "123456", "d1"));
  await track("POST", () => transport.authReauth("t", "123456"));
  await track("GET", () => transport.getKeys("t"));
  await track("PUT", () => transport.putKeys("t", "k", null));
  await track("GET", () => transport.listDevices("t"));
  await track("PUT", () => transport.putRecord("t", { deviceId: "d 1", body: new Uint8Array([9]), keyId: "k", counter: 4, label: "lbl" }));
  await track("GET", () => transport.getRecord("t", "d2"));
  await track("DELETE", () => transport.deleteDevice("t", "d2"));
  await track("DELETE", () => transport.deleteAccountData("t"));
  await track("POST", () => transport.createJoin("t", "pub"));
  await track("GET", () => transport.listJoins("t"));
  await track("POST", () => transport.approveJoin("t", "j 1", "k", "grant"));
  await track("GET", () => transport.getJoin("t", "j 1"));
  await track("DELETE", () => transport.deleteJoin("t", "j 1"));
  assert.deepEqual(
    seen.map(({ url, init }) => `${init.method} ${url.slice(SYNC_ORIGIN.length)}`),
    [
      "POST /v1/auth/start",
      "POST /v1/auth/verify",
      "POST /v1/auth/reauth",
      "GET /v1/keys",
      "PUT /v1/keys",
      "GET /v1/devices",
      "PUT /v1/devices/d%201",
      "GET /v1/devices/d2",
      "DELETE /v1/devices/d2",
      "DELETE /v1/account/data",
      "POST /v1/join",
      "GET /v1/join",
      "POST /v1/join/j%201/approve",
      "GET /v1/join/j%201",
      "DELETE /v1/join/j%201",
    ],
  );
  assert.deepEqual(JSON.parse(String(seen[10]?.init.body)), { pub: "pub" });
  assert.deepEqual(JSON.parse(String(seen[12]?.init.body)), { keyId: "k", grant: "grant" });
  const put = seen[6]?.init as RequestInit;
  const headers = put.headers as Record<string, string>;
  assert.equal(headers["content-type"], "application/octet-stream");
  assert.equal(headers["x-key-id"], "k");
  assert.equal(headers["x-counter"], "4");
  assert.equal(headers["x-label"], "lbl");
  assert.deepEqual(JSON.parse(String(seen[4]?.init.body)), { keyId: "k", replaces: null });
});

test("success shapes are parsed", async () => {
  const { transport } = stub((url) => {
    if (url.endsWith("/v1/auth/verify")) return json(200, { token: "t", accountId: "a", isNew: false });
    if (url.endsWith("/v1/devices"))
      return json(200, {
        self: "d1",
        cap: 10,
        devices: [{ deviceId: "d1", keyId: "k", counter: 2, size: 10, label: "L", updatedAt: 5, lastSeenAt: 6 }, { deviceId: "d2", lastSeenAt: 1 }],
      });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "x-key-id": "k", "x-counter": "9" } });
  });
  assert.deepEqual(await transport.authVerify("e", "1", "d"), { ok: true, value: { token: "t", accountId: "a", isNew: false } });
  const list = await transport.listDevices("t");
  assert.equal(list.ok, true);
  if (list.ok) {
    assert.equal(list.value.devices[1]?.keyId, null, "a device that has not uploaded has no key, label or time");
    assert.equal(list.value.devices[1]?.label, null);
    assert.equal(list.value.devices[1]?.updatedAt, null);
  }
  const record = await transport.getRecord("t", "d2");
  assert.equal(record.ok, true);
  if (record.ok) assert.deepEqual({ ...record.value, body: [...record.value.body] }, { body: [1, 2, 3], keyId: "k", counter: 9 });
});

/** Every error in Table S1: status, body, and the outcome it must become. */
const TABLE: [string, number, unknown, SyncErrorCode][] = [
  ["start: bad email", 400, { error: "bad_email" }, "bad_email"],
  ["start: rate limited", 429, { error: "rate_limited", retryAfter: 42 }, "rate_limited"],
  ["start: mail unavailable", 503, { error: "mail_unavailable" }, "mail_unavailable"],
  ["verify: bad request", 400, { error: "bad_request" }, "bad_request"],
  ["verify: invalid code is not a sign out", 401, { error: "invalid_code" }, "invalid_code"],
  ["verify: device cap", 409, { error: "device_cap" }, "device_cap"],
  ["keys: no key", 404, { error: "no_key" }, "no_key"],
  ["keys: reauth required", 403, { error: "reauth_required" }, "reauth_required"],
  ["keys or record: key mismatch", 409, { error: "key_mismatch" }, "key_mismatch"],
  ["record: not your device", 403, { error: "not_your_device" }, "not_your_device"],
  ["record: stale counter", 409, { error: "stale_counter" }, "stale_counter"],
  ["record: too large", 413, { error: "too_large" }, "too_large"],
  ["record: account quota", 413, { error: "account_quota" }, "account_quota"],
  ["record: storage unavailable", 503, { error: "storage_unavailable" }, "storage_unavailable"],
  ["any: unauthorized", 401, { error: "unauthorized" }, "unauthorized"],
  ["any: unknown route", 404, { error: "not_found" }, "not_found"],
  ["a 401 with no body we know is still a sign out", 401, "<html>", "unauthorized"],
  ["a 404 with no body is not found", 404, "", "not_found"],
  ["a 500 is unexpected", 500, { error: "boom" }, "unexpected"],
];

for (const [name, status, body, code] of TABLE) {
  test(`maps ${name}`, async () => {
    const { transport } = stub(() =>
      typeof body === "string" ? new Response(body, { status }) : json(status, body),
    );
    const result = await transport.listDevices("t");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.code, code);
      assert.equal(result.error.status, status);
    }
  });
}

test("rate limited carries its wait, from the body or the header", async () => {
  const fromBody = await stub(() => json(429, { error: "rate_limited", retryAfter: 42 })).transport.authStart("e");
  assert.equal(!fromBody.ok && fromBody.error.retryAfter, 42);
  const fromHeader = await stub(() => json(429, { error: "rate_limited" }, { "retry-after": "17" })).transport.authStart("e");
  assert.equal(!fromHeader.ok && fromHeader.error.retryAfter, 17);
});

test("a 200 that is not our worker's answer is unexpected, never success", async () => {
  const portal = stub(() => new Response("<html>Sign in to the Wi-Fi</html>", { status: 200 }));
  const started = await portal.transport.authStart("e");
  assert.deepEqual(started, { ok: false, error: { code: "unexpected", status: 200 } });
  const keys = await portal.transport.getKeys("t");
  assert.equal(!keys.ok && keys.error.code, "unexpected");
  const verify = await stub(() => json(200, { token: "t" })).transport.authVerify("e", "1", "d");
  assert.equal(!verify.ok && verify.error.code, "unexpected");
});

test("a record without its key id or counter is unexpected", async () => {
  const bare = await stub(() => new Response(new Uint8Array([1]), { status: 200 })).transport.getRecord("t", "d");
  assert.equal(!bare.ok && bare.error.code, "unexpected");
  const zero = await stub(() => new Response(new Uint8Array([1]), { status: 200, headers: { "x-key-id": "k", "x-counter": "0" } }))
    .transport.getRecord("t", "d");
  assert.equal(!zero.ok && zero.error.code, "unexpected");
});

test("a network failure is offline", async () => {
  const { transport } = stub(() => {
    throw new TypeError("Failed to fetch");
  });
  assert.deepEqual(await transport.listDevices("t"), { ok: false, error: { code: "offline", status: 0 } });
});

test("a request that never answers is aborted by the timeout and is offline", async () => {
  const { transport } = stub(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  );
  const started = Date.now();
  assert.deepEqual(await transport.authStart("e"), { ok: false, error: { code: "offline", status: 0 } });
  assert.ok(Date.now() - started < 2000);
});

test("join answers are parsed, and a malformed one is unexpected", async () => {
  const { transport } = stub((url) => {
    if (url.endsWith("/v1/join/a")) return json(200, { status: "approved", keyId: "k", grant: "g" });
    if (url.endsWith("/v1/join/d")) return json(200, { status: "denied" });
    if (url.endsWith("/v1/join/x")) return json(200, { status: "approved" });
    if (url.endsWith("/v1/join"))
      return json(200, { requests: [{ joinId: "j", deviceId: "d", pub: "p", createdAt: 1, expiresAt: 2 }] });
    return json(500, {});
  });
  assert.deepEqual(await transport.getJoin("t", "a"), { ok: true, value: { status: "approved", keyId: "k", grant: "g" } });
  assert.deepEqual(await transport.getJoin("t", "d"), { ok: true, value: { status: "denied" } });
  assert.equal(!(await transport.getJoin("t", "x")).ok, true);
  assert.deepEqual(await transport.listJoins("t"), {
    ok: true,
    value: [{ joinId: "j", deviceId: "d", pub: "p", createdAt: 1, expiresAt: 2 }],
  });
  const capped = await stub(() => json(429, { error: "too_many_requests" })).transport.createJoin("t", "p");
  assert.equal(!capped.ok && capped.error.code, "too_many_requests");
});
