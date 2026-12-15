// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A stand-in for the sync server, for `scripts/smoke.mjs` only, task T-727.
 *
 * The popup's hub shows other devices' tabs, which means decrypting their
 * records and labels. The real worker is exercised by `scripts/e2e-sync.mjs`;
 * smoke has no worker, so this answers the few read routes the popup calls
 * (docs/SYNC.md Table S1) from a Playwright route, with envelopes sealed here
 * exactly as `src/core/sync/envelope.ts` seals them (section 5), under a data
 * key the test also stores in the extension. Every write is answered 200 and
 * recorded, so a check can see what the popup sent. It never runs outside a
 * test browser and reaches no network.
 */
import { webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;
const MAGIC = [0x54, 0x50, 0x53, 0x31];

export function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

/** A fresh AES-GCM data key, with its raw bytes for the extension's IndexedDB. */
export async function makeDataKey() {
  const key = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  return { key, raw: Buffer.from(await subtle.exportKey("raw", key)).toString("base64") };
}

/** The envelope of docs/SYNC.md section 5, without gzip. */
export async function seal(kind, context, key, plaintext) {
  const keyId = new TextEncoder().encode(context.keyId);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`tabspack-sync/v1|${kind}|${context.accountId}|${context.deviceId}|${context.keyId}|${context.counter}`);
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, new TextEncoder().encode(plaintext)));
  const out = new Uint8Array(7 + keyId.length + 12 + ciphertext.length);
  out.set(MAGIC, 0);
  out[4] = 1;
  out[5] = 0;
  out[6] = keyId.length;
  out.set(keyId, 7);
  out.set(iv, 7 + keyId.length);
  out.set(ciphertext, 7 + keyId.length + 12);
  return out;
}

/** A joining browser's public key and the two digit number both sides show (section 5, match number). */
export async function makeJoiner() {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const digest = new Uint8Array(await subtle.digest("SHA-256", raw));
  const number = String(((digest[0] << 8) | digest[1]) % 100).padStart(2, "0");
  return { pub: base64url(raw), number };
}

/**
 * The server. `devices` are `{ deviceId, label, pack, counter, updatedAt }`,
 * `pack` a TabsPack file object or null for a device that sent nothing.
 * `joins` is mutable: approving or denying one takes it off the list.
 * `verify` is what `POST /v1/auth/verify` answers: a wrong code by default.
 */
export async function fakeSync({ key, accountId, keyId, self, devices, joins = [], verify = { status: 401, body: { error: "invalid_code" } } }) {
  const sealed = new Map();
  const listed = [];
  for (const device of devices) {
    const context = { accountId, deviceId: device.deviceId, keyId, counter: device.counter };
    const label = device.label ? base64url(await seal("label", context, key, JSON.stringify(device.label))) : null;
    if (device.pack) sealed.set(device.deviceId, { body: await seal("record", context, key, JSON.stringify(device.pack)), counter: device.counter });
    listed.push({ deviceId: device.deviceId, keyId, counter: device.counter, size: 900, label, updatedAt: device.updatedAt, lastSeenAt: device.updatedAt });
  }
  const writes = [];
  const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  async function handle(route) {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    if (method === "GET" && path === "/v1/keys") return json(route, 200, { keyId });
    if (method === "GET" && path === "/v1/devices") return json(route, 200, { self, cap: 10, devices: listed });
    if (method === "GET" && path === "/v1/join") return json(route, 200, { requests: joins.map(({ number, ...rest }) => rest) });
    if (method === "GET" && path === "/v1/inbox") return json(route, 200, { commands: [] });
    const record = /^\/v1\/devices\/([^/]+)$/.exec(path);
    if (method === "GET" && record) {
      const found = sealed.get(decodeURIComponent(record[1]));
      if (!found) return json(route, 404, { error: "not_found" });
      return route.fulfill({ status: 200, headers: { "content-type": "application/octet-stream", "x-key-id": keyId, "x-counter": String(found.counter) }, body: Buffer.from(found.body) });
    }
    writes.push(`${method} ${path}`);
    if (method === "POST" && path === "/v1/auth/start") return json(route, 200, { ok: true });
    if (method === "POST" && path === "/v1/auth/verify") return json(route, verify.status, verify.body);
    const join = /^\/v1\/join\/([^/]+)(\/approve)?$/.exec(path);
    if (join && (method === "DELETE" || join[2])) {
      const at = joins.findIndex((entry) => entry.joinId === decodeURIComponent(join[1]));
      if (at >= 0) joins.splice(at, 1);
    }
    return json(route, 200, { ok: true });
  }

  return { handle, writes, joins };
}
