// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-719 and T-720. The account key, the join grant, the match number and the
 * envelope: docs/SYNC.md section 5.
 *
 * What it protects: the wire format. The envelope vector was computed once
 * with node's own `crypto` module, and the grant and the match number are
 * checked against node's own ECDH, HKDF, AES-GCM and SHA-256 rather than only
 * against the code under test. A change to any of them is a change every other
 * installed copy would fail to read, so it has to fail here first.
 *
 * What it rejects: a grant opened by another device's key or under any other
 * field of its additional data (account, device, key id), a tampered grant, a
 * tampered ciphertext, and an envelope opened under any field of its
 * additional data that differs from where it was sealed. A version byte this
 * build does not know is its own failure.
 *
 * What green does not prove: that a browser's WebCrypto agrees with node's
 * (the same standard, but not exercised here), or that IndexedDB keeps the
 * keys as WebCrypto made them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHash, hkdfSync } from "node:crypto";
import {
  GRANT_BYTES,
  createDataKey,
  createJoinKeyPair,
  exportPublicKey,
  fromBase64Url,
  matchNumber,
  openGrant,
  sealGrant,
  toBase64Url,
  type GrantContext,
} from "../../src/core/sync/crypto.js";
import { envelopeAad, envelopeKeyId, gunzip, gzip, open, seal, type EnvelopeContext } from "../../src/core/sync/envelope.js";

const seq = (length: number, start: number): Uint8Array => Uint8Array.from({ length }, (_, i) => (start + i) & 255);

/* The fixed vector. Inputs and outputs are constants; the outputs were computed with node:crypto. */
const RAW_KEY = seq(32, 200);
const ACCOUNT = "acct-test-0001";
const KEY_ID = "key-test-0001";
const DEVICE = "dev-test-0001";
const LABEL = JSON.stringify({ name: "Work laptop", browser: "Chrome", os: "Linux", extensionVersion: "1.2.0" });
const ENVELOPE_IV = seq(12, 50);
const EXPECTED_ENVELOPE =
  "VFBTMQEADWtleS10ZXN0LTAwMDEyMzQ1Njc4OTo7PD2U71cEAabxIK41qyy1UIRMlxjhT0hdd3c9gc93KkwlGNb0oVrtUVPfzJ06lWJsBN9Sfjj9RK9SY8ezRgtz_ChVtjiCvs9ce2sFmTQ_fHDdg_j23ASvNnqfmTvDJgWCZLZd";
const LABEL_CONTEXT: EnvelopeContext = { accountId: ACCOUNT, deviceId: DEVICE, keyId: KEY_ID, counter: 7 };

async function rawKey(): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", RAW_KEY, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

test("the envelope matches the fixed vector byte for byte", async () => {
  const bytes = await seal("label", LABEL_CONTEXT, await rawKey(), new TextEncoder().encode(LABEL), {
    gzip: false,
    iv: ENVELOPE_IV,
  });
  assert.equal(toBase64Url(bytes), EXPECTED_ENVELOPE);
  assert.deepEqual([...bytes.subarray(0, 7)], [0x54, 0x50, 0x53, 0x31, 1, 0, KEY_ID.length]);
  assert.equal(envelopeKeyId(bytes), KEY_ID);
  assert.equal(
    new TextDecoder().decode(envelopeAad("record", { ...LABEL_CONTEXT, counter: 8 })),
    `tabspack-sync/v1|record|${ACCOUNT}|${DEVICE}|${KEY_ID}|8`,
  );
});

test("the vector's key opens the vector's envelope", async () => {
  const opened = await open("label", LABEL_CONTEXT, await rawKey(), fromBase64Url(EXPECTED_ENVELOPE) as Uint8Array);
  assert.equal(opened.ok, true);
  if (opened.ok) assert.equal(new TextDecoder().decode(opened.plaintext), LABEL);
});

test("a new data key is extractable, so this device can hand it on, and seals and opens a gzipped record", async () => {
  const made = await createDataKey();
  assert.equal(made.key.extractable, true);
  assert.match(made.keyId, /^[A-Za-z0-9_-]{22}$/);
  const context = { accountId: "acct-1", deviceId: "dev-1", keyId: made.keyId, counter: 1 };
  const text = JSON.stringify({ format: "tabspack", note: "x".repeat(5000) });
  const sealed = await seal("record", context, made.key, new TextEncoder().encode(text), { gzip: true });
  assert.equal(sealed[5], 1, "a record says it is gzipped");
  assert.ok(sealed.length < text.length, "and is actually smaller for it");
  const opened = await open("record", context, made.key, sealed);
  assert.equal(opened.ok, true);
  if (opened.ok) assert.equal(new TextDecoder().decode(opened.plaintext), text);
});

/* The join grant and the match number, T-720 ------------------------------------ */

const GRANT_CONTEXT: GrantContext = { accountId: ACCOUNT, joinerDeviceId: "dev-new", keyId: KEY_ID };

test("a grant round trip: the joiner opens the data key, extractable, and it decrypts what the approver sealed", async () => {
  const data = await createDataKey({ keyId: KEY_ID, rawKey: RAW_KEY });
  const joiner = await createJoinKeyPair();
  assert.equal(joiner.privateKey.extractable, false, "the joining private key never leaves WebCrypto");
  const pub = await exportPublicKey(joiner.publicKey);
  assert.equal(pub.length, 65);
  assert.equal(pub[0], 4);
  const grant = await sealGrant(data.key, pub, GRANT_CONTEXT);
  assert.equal(fromBase64Url(grant)?.length, GRANT_BYTES);
  assert.equal(GRANT_BYTES, 125);

  const opened = await openGrant(grant, joiner.privateKey, GRANT_CONTEXT);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.equal(opened.key.extractable, true, "the joiner can approve the next device in turn");
  assert.deepEqual(new Uint8Array(await crypto.subtle.exportKey("raw", opened.key)), RAW_KEY);
  const envelope = fromBase64Url(EXPECTED_ENVELOPE) as Uint8Array;
  assert.equal((await open("label", LABEL_CONTEXT, opened.key, envelope)).ok, true);
});

test("the grant format agrees with node's own ECDH, HKDF-SHA256 and AES-GCM", async () => {
  const data = await createDataKey({ keyId: KEY_ID, rawKey: RAW_KEY });
  const joiner = createECDH("prime256v1");
  joiner.generateKeys();
  const grant = Buffer.from(await sealGrant(data.key, new Uint8Array(joiner.getPublicKey()), GRANT_CONTEXT), "base64url");
  const ephemeral = grant.subarray(0, 65);
  const iv = grant.subarray(65, 77);
  const sealed = grant.subarray(77, grant.length - 16);
  const tag = grant.subarray(grant.length - 16);
  const shared = joiner.computeSecret(ephemeral);
  const aes = Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from("tabspack-sync/v1|grant"), 32));
  const decipher = createDecipheriv("aes-256-gcm", aes, iv);
  decipher.setAAD(Buffer.from(`tabspack-sync/v1|grant|${ACCOUNT}|dev-new|${KEY_ID}`));
  decipher.setAuthTag(tag);
  assert.deepEqual(new Uint8Array(Buffer.concat([decipher.update(sealed), decipher.final()])), RAW_KEY);
});

test("a grant does not open under another account, device or key id, or with another device's key", async () => {
  const data = await createDataKey();
  const joiner = await createJoinKeyPair();
  const grant = await sealGrant(data.key, await exportPublicKey(joiner.publicKey), GRANT_CONTEXT);
  const fails = { ok: false, reason: "decrypt_failed" };
  assert.deepEqual(await openGrant(grant, joiner.privateKey, { ...GRANT_CONTEXT, accountId: "acct-other" }), fails);
  assert.deepEqual(await openGrant(grant, joiner.privateKey, { ...GRANT_CONTEXT, joinerDeviceId: "dev-other" }), fails);
  assert.deepEqual(await openGrant(grant, joiner.privateKey, { ...GRANT_CONTEXT, keyId: "key-other" }), fails);
  const stranger = await createJoinKeyPair();
  assert.deepEqual(await openGrant(grant, stranger.privateKey, GRANT_CONTEXT), fails);
  const bytes = fromBase64Url(grant) as Uint8Array;
  bytes[100] = (bytes[100] as number) ^ 1;
  assert.deepEqual(await openGrant(toBase64Url(bytes), joiner.privateKey, GRANT_CONTEXT), fails);
  assert.deepEqual(await openGrant("short", joiner.privateKey, GRANT_CONTEXT), { ok: false, reason: "malformed" });
});

test("sealing to something that is not a P-256 public key throws before anything is sent", async () => {
  const data = await createDataKey();
  await assert.rejects(sealGrant(data.key, new Uint8Array(65), GRANT_CONTEXT));
  await assert.rejects(sealGrant(data.key, new Uint8Array(64).fill(4), GRANT_CONTEXT));
});

test("the match number: two digits, the same on both sides, and as node's SHA-256 says", async () => {
  const joiner = await createJoinKeyPair();
  const pub = await exportPublicKey(joiner.publicKey);
  const mine = await matchNumber(pub);
  // The approving device gets the key as base64url text from the server.
  const theirs = await matchNumber(fromBase64Url(toBase64Url(pub)) as Uint8Array);
  assert.equal(mine, theirs);
  assert.match(mine, /^\d{2}$/);
  const digest = createHash("sha256").update(pub).digest();
  assert.equal(mine, String(digest.readUInt16BE(0) % 100).padStart(2, "0"));
  // A fixed input pins the formula, padding included.
  assert.equal(await matchNumber(seq(65, 4)), String(createHash("sha256").update(seq(65, 4)).digest().readUInt16BE(0) % 100).padStart(2, "0"));
  const other = await exportPublicKey((await createJoinKeyPair()).publicKey);
  assert.notDeepEqual(other, pub);
});

test("a tampered ciphertext fails to decrypt", async () => {
  const key = await rawKey();
  const sealed = await seal("label", LABEL_CONTEXT, key, new TextEncoder().encode(LABEL), { gzip: false });
  const tampered = sealed.slice();
  tampered[tampered.length - 20] = (tampered[tampered.length - 20] as number) ^ 1;
  assert.deepEqual(await open("label", LABEL_CONTEXT, key, tampered), { ok: false, reason: "decrypt_failed" });
});

test("every field of the additional data is bound: a change to any one fails", async () => {
  const key = await rawKey();
  const sealed = await seal("record", LABEL_CONTEXT, key, new TextEncoder().encode(LABEL), { gzip: false });
  assert.equal((await open("record", LABEL_CONTEXT, key, sealed)).ok, true);
  assert.equal((await open("label", LABEL_CONTEXT, key, sealed)).ok, false, "kind");
  assert.equal((await open("record", { ...LABEL_CONTEXT, accountId: "acct-other" }, key, sealed)).ok, false, "account");
  assert.equal((await open("record", { ...LABEL_CONTEXT, deviceId: "dev-other" }, key, sealed)).ok, false, "device");
  assert.equal((await open("record", { ...LABEL_CONTEXT, counter: 6 }, key, sealed)).ok, false, "counter");
  assert.deepEqual(await open("record", { ...LABEL_CONTEXT, keyId: "key-other" }, key, sealed), {
    ok: false,
    reason: "key_mismatch",
  });
});

test("an unknown version or flag, or something that is not an envelope, is refused before decrypting", async () => {
  const key = await rawKey();
  const sealed = await seal("label", LABEL_CONTEXT, key, new TextEncoder().encode(LABEL), { gzip: false });
  const v2 = sealed.slice();
  v2[4] = 2;
  assert.deepEqual(await open("label", LABEL_CONTEXT, key, v2), { ok: false, reason: "unknown_version" });
  const flags = sealed.slice();
  flags[5] = 0b10;
  assert.deepEqual(await open("label", LABEL_CONTEXT, key, flags), { ok: false, reason: "unknown_version" });
  assert.deepEqual(await open("label", LABEL_CONTEXT, key, new TextEncoder().encode("<html>")), { ok: false, reason: "malformed" });
});

test("gzip round trips", async () => {
  const text = new TextEncoder().encode("tabs ".repeat(1000));
  assert.deepEqual(await gunzip(await gzip(text)), text);
});
