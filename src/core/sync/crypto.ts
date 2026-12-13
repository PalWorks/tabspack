// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The passphrase and the account key, task T-719, docs/SYNC.md section 5.
 *
 * WebCrypto only, no library: AGENTS.md hard rule 6. The passphrase becomes a
 * key-encryption key through PBKDF2-HMAC-SHA256 at 600,000 iterations, and that
 * key wraps one random AES-GCM data key per account. The server holds only the
 * wrapped form, so whoever holds the database can at most guess passphrases
 * offline against it, which is what the 12 character minimum and the iteration
 * count are for.
 *
 * After unwrapping, the data key is a non-extractable `CryptoKey`: the raw bytes
 * exist only inside WebCrypto, and the adapter keeps the key object in
 * IndexedDB. Nothing here stores anything; that is the engine's job.
 *
 * Every random input can be supplied, so a test can pin the bytes and the
 * format cannot drift without a test noticing.
 */

export const MIN_PASSPHRASE_LENGTH = 12;
export const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const KEY_ID_BYTES = 16;
const IV_BYTES = 12;

/* base64url, without padding, as the server stores everything ---------------- */

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Null for anything that is not base64url, rather than a throw from `atob`. */
export function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/** A random id, 16 bytes base64url: device ids and key ids. */
export function randomId(): string {
  return toBase64Url(randomBytes(KEY_ID_BYTES));
}

/* The passphrase --------------------------------------------------------------- */

/**
 * NFKC, so the same passphrase typed on two keyboards that compose an accented
 * letter differently derives the same key. Nothing else is changed: spaces and
 * case are the person's.
 */
export function normalisePassphrase(passphrase: string): string {
  return passphrase.normalize("NFKC");
}

export type StrengthLevel = "short" | "weak" | "fair" | "strong";

export interface Strength {
  level: StrengthLevel;
  /** 0 to 4, for the meter. */
  score: number;
  /** Long enough to be accepted at all. */
  acceptable: boolean;
}

/**
 * A simple meter, deliberately. It rewards length first, then a mix of kinds of
 * character, and marks down a passphrase that is one character repeated or a
 * run of the keyboard. It is a nudge, not a guarantee, and it never blocks
 * anything past the 12 character floor: a long sentence of plain words is a
 * good passphrase and scores well here.
 */
export function passphraseStrength(passphrase: string): Strength {
  const text = normalisePassphrase(passphrase);
  const length = [...text].length;
  if (length < MIN_PASSPHRASE_LENGTH) return { level: "short", score: 0, acceptable: false };
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((kind) => kind.test(text)).length;
  const distinct = new Set(text.toLowerCase()).size;
  const sequence = /(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|wert|asdf|password|passphrase)/i.test(text);
  let score = 1;
  if (length >= 16) score += 1;
  if (length >= 20) score += 1;
  if (kinds >= 3 || (kinds >= 2 && length >= 16)) score += 1;
  if (distinct < 6 || sequence) score = Math.min(score, 1);
  score = Math.max(1, Math.min(4, score));
  const level: StrengthLevel = score >= 4 ? "strong" : score >= 2 ? "fair" : "weak";
  return { level, score, acceptable: true };
}

/* Keys ------------------------------------------------------------------------- */

function keyAad(accountId: string, keyId: string): Uint8Array {
  return new TextEncoder().encode(`tabspack-sync/v1|key|${accountId}|${keyId}`);
}

/** The key-encryption key. Usable only to wrap and unwrap, never to encrypt data. */
export async function deriveKek(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(normalisePassphrase(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

export interface NewKeyOptions {
  /** Fixed bytes, for the test vector. Production leaves all of these out. */
  salt?: Uint8Array;
  keyId?: string;
  iv?: Uint8Array;
  rawKey?: Uint8Array;
  iterations?: number;
}

/**
 * A new account key: the record the server stores, and the data key as a
 * non-extractable `CryptoKey` for this device to keep. The extractable copy
 * that wrapping needs exists only inside this function.
 */
export async function createAccountKey(
  passphrase: string,
  accountId: string,
  options: NewKeyOptions = {},
): Promise<{ record: { keyId: string; salt: string; wrapped: string; iterations: number }; key: CryptoKey }> {
  if ([...normalisePassphrase(passphrase)].length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`A passphrase needs at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const salt = options.salt ?? randomBytes(SALT_BYTES);
  const keyId = options.keyId ?? randomId();
  const iv = options.iv ?? randomBytes(IV_BYTES);
  const iterations = options.iterations ?? PBKDF2_ITERATIONS;
  const kek = await deriveKek(passphrase, salt, iterations);
  const extractable = options.rawKey
    ? await crypto.subtle.importKey("raw", options.rawKey, { name: "AES-GCM" }, true, ["encrypt", "decrypt"])
    : await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const sealed = new Uint8Array(
    await crypto.subtle.wrapKey("raw", extractable, kek, { name: "AES-GCM", iv, additionalData: keyAad(accountId, keyId) }),
  );
  const wrapped = new Uint8Array(IV_BYTES + sealed.length);
  wrapped.set(iv, 0);
  wrapped.set(sealed, IV_BYTES);
  const record = { keyId, salt: toBase64Url(salt), wrapped: toBase64Url(wrapped), iterations };
  // Unwrapped again rather than kept, so the key this device holds is the
  // non-extractable one every other device gets.
  const unlocked = await unwrapWith(kek, accountId, record.keyId, wrapped);
  if (!unlocked.ok) throw new Error("A key that was just wrapped could not be unwrapped.");
  return { record, key: unlocked.key };
}

export type UnlockResult = { ok: true; key: CryptoKey } | { ok: false; reason: "wrong_passphrase" | "malformed" };

/**
 * Unwraps the account key. A wrong passphrase is an AES-GCM tag failure, which
 * is indistinguishable from a wrapped key that was tampered with or moved to
 * another account, and all three are the same answer: this passphrase does not
 * open this key. The key comes back non-extractable.
 */
export async function unlockAccountKey(
  passphrase: string,
  accountId: string,
  record: { keyId: string; salt: string; wrapped: string; iterations: number },
): Promise<UnlockResult> {
  const salt = fromBase64Url(record.salt);
  const wrapped = fromBase64Url(record.wrapped);
  if (!salt || !wrapped || wrapped.length <= IV_BYTES + 16 || !(record.iterations >= 1)) {
    return { ok: false, reason: "malformed" };
  }
  return await unwrapWith(await deriveKek(passphrase, salt, record.iterations), accountId, record.keyId, wrapped);
}

async function unwrapWith(kek: CryptoKey, accountId: string, keyId: string, wrapped: Uint8Array): Promise<UnlockResult> {
  try {
    const key = await crypto.subtle.unwrapKey(
      "raw",
      wrapped.subarray(IV_BYTES),
      kek,
      { name: "AES-GCM", iv: wrapped.subarray(0, IV_BYTES), additionalData: keyAad(accountId, keyId) },
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    return { ok: true, key };
  } catch {
    return { ok: false, reason: "wrong_passphrase" };
  }
}
