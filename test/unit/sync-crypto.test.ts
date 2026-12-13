// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-719. The sync passphrase, the account key and the envelope: docs/SYNC.md
 * section 5.
 *
 * What it protects: the wire format. Two fixed vectors, computed once with
 * node's own `crypto` module rather than with the code under test, pin the
 * PBKDF2 parameters, the key wrap and its additional data, and the envelope
 * layout byte for byte. A change to any of them is a change every other
 * installed copy would fail to read, so it has to fail here first.
 *
 * What it rejects: a wrong passphrase (a typed failure, no throw), a tampered
 * ciphertext, and an envelope opened under any field of the additional data
 * that differs from where it was sealed: kind, account, device, key, counter.
 * A version byte this build does not know is its own failure.
 *
 * What green does not prove: that a browser's WebCrypto agrees with node's
 * (the same standard, but not exercised here), that the meter's levels are good
 * advice, or that the key really stays non-extractable once IndexedDB holds it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import {
  MIN_PASSPHRASE_LENGTH,
  PBKDF2_ITERATIONS,
  createAccountKey,
  fromBase64Url,
  normalisePassphrase,
  passphraseStrength,
  toBase64Url,
  unlockAccountKey,
} from "../../src/core/sync/crypto.js";
import { envelopeAad, envelopeKeyId, gunzip, gzip, open, seal, type EnvelopeContext } from "../../src/core/sync/envelope.js";

const seq = (length: number, start: number): Uint8Array => Uint8Array.from({ length }, (_, i) => (start + i) & 255);

/* The fixed vector. Inputs and outputs are constants; the outputs were computed with node:crypto. */
const PASSPHRASE = "correct horse battery staple \ufb01"; // the "fi" ligature, which NFKC turns into "fi"
const SALT = seq(16, 1);
const WRAP_IV = seq(12, 100);
const RAW_KEY = seq(32, 200);
const ACCOUNT = "acct-test-0001";
const KEY_ID = "key-test-0001";
const DEVICE = "dev-test-0001";
const EXPECTED_SALT = "AQIDBAUGBwgJCgsMDQ4PEA";
const EXPECTED_WRAPPED = "ZGVmZ2hpamtsbW5vOZRnTLp2QdR_XsVO51NVotTAxQdMWr6Kp1o_lB0WEPSqtI2PGVvWvZidLAxpMPbq";
const LABEL = JSON.stringify({ name: "Work laptop", browser: "Chrome", os: "Linux", extensionVersion: "1.2.0" });
const ENVELOPE_IV = seq(12, 50);
const EXPECTED_ENVELOPE =
  "VFBTMQEADWtleS10ZXN0LTAwMDEyMzQ1Njc4OTo7PD2U71cEAabxIK41qyy1UIRMlxjhT0hdd3c9gc93KkwlGNb0oVrtUVPfzJ06lWJsBN9Sfjj9RK9SY8ezRgtz_ChVtjiCvs9ce2sFmTQ_fHDdg_j23ASvNnqfmTvDJgWCZLZd";
const LABEL_CONTEXT: EnvelopeContext = { accountId: ACCOUNT, deviceId: DEVICE, keyId: KEY_ID, counter: 7 };

async function rawKey(): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", RAW_KEY, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

test("the key wrap matches the fixed vector, and node's own PBKDF2 and AES-GCM agree with it", async () => {
  const { record } = await createAccountKey(PASSPHRASE, ACCOUNT, { salt: SALT, keyId: KEY_ID, iv: WRAP_IV, rawKey: RAW_KEY });
  assert.equal(record.iterations, PBKDF2_ITERATIONS);
  assert.equal(PBKDF2_ITERATIONS, 600_000);
  assert.equal(record.salt, EXPECTED_SALT);
  assert.equal(record.wrapped, EXPECTED_WRAPPED);

  // Independently, so the constant above cannot simply be what the code happens to do.
  const kek = pbkdf2Sync(Buffer.from(PASSPHRASE.normalize("NFKC")), SALT, 600_000, 32, "sha256");
  const cipher = createCipheriv("aes-256-gcm", kek, WRAP_IV);
  cipher.setAAD(Buffer.from(`tabspack-sync/v1|key|${ACCOUNT}|${KEY_ID}`));
  const sealed = Buffer.concat([cipher.update(RAW_KEY), cipher.final(), cipher.getAuthTag()]);
  assert.equal(Buffer.concat([WRAP_IV, sealed]).toString("base64url"), EXPECTED_WRAPPED);
});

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
  const unlocked = await unlockAccountKey(PASSPHRASE, ACCOUNT, {
    keyId: KEY_ID,
    salt: EXPECTED_SALT,
    wrapped: EXPECTED_WRAPPED,
    iterations: PBKDF2_ITERATIONS,
  });
  assert.equal(unlocked.ok, true);
  if (!unlocked.ok) return;
  assert.equal(unlocked.key.extractable, false, "the data key this device keeps must be non-extractable");
  const opened = await open("label", LABEL_CONTEXT, unlocked.key, fromBase64Url(EXPECTED_ENVELOPE) as Uint8Array);
  assert.equal(opened.ok, true);
  if (opened.ok) assert.equal(new TextDecoder().decode(opened.plaintext), LABEL);
});

// Fewer iterations below, only to keep the suite fast: the vector above pins the real count.
const FAST = { iterations: 1000 };

test("a round trip: create, unlock with the same passphrase, seal and open a gzipped record", async () => {
  const made = await createAccountKey("a long enough passphrase", "acct-1", FAST);
  assert.equal(made.key.extractable, false);
  const unlocked = await unlockAccountKey("a long enough passphrase", "acct-1", made.record);
  assert.equal(unlocked.ok, true);
  if (!unlocked.ok) return;
  const context = { accountId: "acct-1", deviceId: "dev-1", keyId: made.record.keyId, counter: 1 };
  const text = JSON.stringify({ format: "tabspack", note: "x".repeat(5000) });
  const sealed = await seal("record", context, made.key, new TextEncoder().encode(text), { gzip: true });
  assert.equal(sealed[5], 1, "a record says it is gzipped");
  assert.ok(sealed.length < text.length, "and is actually smaller for it");
  const opened = await open("record", context, unlocked.key, sealed);
  assert.equal(opened.ok, true);
  if (opened.ok) assert.equal(new TextDecoder().decode(opened.plaintext), text);
});

test("NFKC: the composed and decomposed spelling of a passphrase unlock the same key", async () => {
  const composed = "caf\u00e9 au lait at noon";
  const decomposed = "cafe\u0301 au lait at noon";
  assert.notEqual(composed, decomposed);
  assert.equal(normalisePassphrase(composed), normalisePassphrase(decomposed));
  const made = await createAccountKey(composed, "acct-1", FAST);
  assert.equal((await unlockAccountKey(decomposed, "acct-1", made.record)).ok, true);
});

test("a wrong passphrase is a typed failure, not a throw", async () => {
  const made = await createAccountKey("the right passphrase", "acct-1", FAST);
  const result = await unlockAccountKey("the wrong passphrase", "acct-1", made.record);
  assert.deepEqual(result, { ok: false, reason: "wrong_passphrase" });
});

test("a wrapped key moved to another account, or under another key id, does not unwrap", async () => {
  const made = await createAccountKey("the right passphrase", "acct-1", FAST);
  assert.equal((await unlockAccountKey("the right passphrase", "acct-2", made.record)).ok, false);
  assert.equal((await unlockAccountKey("the right passphrase", "acct-1", { ...made.record, keyId: "other" })).ok, false);
});

test("a malformed key record is its own failure", async () => {
  const result = await unlockAccountKey("the right passphrase", "acct-1", { keyId: "k", salt: "!!", wrapped: "x", iterations: 1000 });
  assert.deepEqual(result, { ok: false, reason: "malformed" });
});

test("a passphrase under twelve characters is refused when the key is made", async () => {
  await assert.rejects(createAccountKey("elevenchars", "acct-1", FAST));
  assert.equal(MIN_PASSPHRASE_LENGTH, 12);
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

test("the strength meter: short is refused, a long varied passphrase is strong, a repeated one is weak", () => {
  assert.deepEqual(passphraseStrength("short"), { level: "short", score: 0, acceptable: false });
  assert.equal(passphraseStrength("aaaaaaaaaaaaaaaa").level, "weak");
  assert.equal(passphraseStrength("password1234").level, "weak");
  assert.equal(passphraseStrength("Blue kettle, 4 cats on a Tuesday").level, "strong");
  assert.equal(passphraseStrength("blue kettle on a tuesday").acceptable, true);
});
