// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The account key and the join grant, tasks T-719 and T-720, docs/SYNC.md
 * section 5 and ADR-053.
 *
 * WebCrypto only, no library: AGENTS.md hard rule 6. Nobody types a secret.
 * The first device makes one random AES-GCM data key per account and keeps it
 * as an extractable `CryptoKey`, because a device that already syncs must be
 * able to hand it on. A new device asks with an ECDH P-256 public key; the
 * approving device seals the raw data key to it (ECDH, then HKDF-SHA256, then
 * AES-GCM) in a grant the server relays and cannot open. Both devices show a
 * two digit number from the new device's public key, so a server that swaps in
 * its own key is caught by the person comparing them.
 *
 * Every random input can be supplied, so a test can pin the bytes and the
 * format cannot drift without a test noticing.
 */

const KEY_ID_BYTES = 16;
const IV_BYTES = 12;
/** A raw uncompressed P-256 point: 0x04, then x and y of 32 bytes each. */
export const PUBLIC_KEY_BYTES = 65;
const RAW_KEY_BYTES = 32;
const TAG_BYTES = 16;
/** ephemeralPub(65) || iv(12) || AES-GCM(raw data key, 32) with its tag (16). */
export const GRANT_BYTES = PUBLIC_KEY_BYTES + IV_BYTES + RAW_KEY_BYTES + TAG_BYTES;
const GRANT_INFO = new TextEncoder().encode("tabspack-sync/v1|grant");
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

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

/* The data key ------------------------------------------------------------------- */

export interface NewKeyOptions {
  /** Fixed bytes, for the test vector. Production leaves both out. */
  keyId?: string;
  rawKey?: Uint8Array;
}

/**
 * A new account key and its id. Extractable on purpose: this device will be
 * the one that hands it to the next device. The raw bytes leave WebCrypto only
 * inside `sealGrant`, sealed to a device the person approved.
 */
export async function createDataKey(options: NewKeyOptions = {}): Promise<{ keyId: string; key: CryptoKey }> {
  const keyId = options.keyId ?? randomId();
  const key = options.rawKey
    ? await crypto.subtle.importKey("raw", options.rawKey, { name: "AES-GCM" }, true, ["encrypt", "decrypt"])
    : await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  return { keyId, key };
}

/* Joining ------------------------------------------------------------------------ */

/**
 * The new device's key pair. The private half is not extractable: it only
 * ever opens one grant, inside WebCrypto, and is deleted after.
 */
export async function createJoinKeyPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(ECDH, false, ["deriveBits"])) as CryptoKeyPair;
}

export async function exportPublicKey(key: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.exportKey("raw", key));
}

/** A raw public key the server handed over, checked for shape before WebCrypto sees it. */
export function isPublicKeyBytes(bytes: Uint8Array | null): bytes is Uint8Array {
  return bytes !== null && bytes.length === PUBLIC_KEY_BYTES && bytes[0] === 0x04;
}

/**
 * The two digit number both devices show. The new device computes it from its
 * own public key, the approving one from the key the server gave it; equal
 * numbers are the person's proof that nobody swapped the key in between.
 */
export async function matchNumber(rawPublicKey: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", rawPublicKey as unknown as BufferSource));
  const value = ((digest[0] as number) << 8) | (digest[1] as number);
  return String(value % 100).padStart(2, "0");
}

export interface GrantContext {
  accountId: string;
  /** The device being let in. */
  joinerDeviceId: string;
  keyId: string;
}

export function grantAad(context: GrantContext): Uint8Array {
  return new TextEncoder().encode(`tabspack-sync/v1|grant|${context.accountId}|${context.joinerDeviceId}|${context.keyId}`);
}

async function grantKey(privateKey: CryptoKey, publicKey: CryptoKey, usage: KeyUsage): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: GRANT_INFO },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

async function importPublic(raw: Uint8Array): Promise<CryptoKey | null> {
  if (!isPublicKeyBytes(raw)) return null;
  try {
    return await crypto.subtle.importKey("raw", raw as unknown as BufferSource, ECDH, true, []);
  } catch {
    return null;
  }
}

export interface SealGrantOptions {
  /** Fixed for the test vector. Production leaves both out. */
  ephemeral?: CryptoKeyPair;
  iv?: Uint8Array;
}

/**
 * The data key, sealed to the new device's public key. A fresh ephemeral key
 * pair per grant, so nothing about one grant helps open another.
 */
export async function sealGrant(
  dataKey: CryptoKey,
  joinerPublicKey: Uint8Array,
  context: GrantContext,
  options: SealGrantOptions = {},
): Promise<string> {
  const joiner = await importPublic(joinerPublicKey);
  if (!joiner) throw new Error("The new browser's key is not a valid P-256 public key.");
  const ephemeral = options.ephemeral ?? ((await crypto.subtle.generateKey(ECDH, false, ["deriveBits"])) as CryptoKeyPair);
  const iv = options.iv ?? randomBytes(IV_BYTES);
  const aes = await grantKey(ephemeral.privateKey, joiner, "encrypt");
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", dataKey));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: grantAad(context) } as AesGcmParams, aes, raw),
  );
  raw.fill(0);
  const ephemeralPublic = await exportPublicKey(ephemeral.publicKey);
  const out = new Uint8Array(GRANT_BYTES);
  out.set(ephemeralPublic, 0);
  out.set(iv, PUBLIC_KEY_BYTES);
  out.set(sealed, PUBLIC_KEY_BYTES + IV_BYTES);
  return toBase64Url(out);
}

export type OpenGrantResult = { ok: true; key: CryptoKey } | { ok: false; reason: "malformed" | "decrypt_failed" };

/**
 * Opens a grant with this device's private key. A grant for another device,
 * another account or another key id fails here, as does one the server
 * altered. The key comes back extractable, so this device can approve the next.
 */
export async function openGrant(grant: string, joinerPrivateKey: CryptoKey, context: GrantContext): Promise<OpenGrantResult> {
  const bytes = fromBase64Url(grant);
  if (!bytes || bytes.length !== GRANT_BYTES) return { ok: false, reason: "malformed" };
  const ephemeral = await importPublic(bytes.slice(0, PUBLIC_KEY_BYTES));
  if (!ephemeral) return { ok: false, reason: "malformed" };
  try {
    const aes = await grantKey(joinerPrivateKey, ephemeral, "decrypt");
    const raw = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.slice(PUBLIC_KEY_BYTES, PUBLIC_KEY_BYTES + IV_BYTES),
          additionalData: grantAad(context),
        } as AesGcmParams,
        aes,
        bytes.slice(PUBLIC_KEY_BYTES + IV_BYTES),
      ),
    );
    if (raw.length !== RAW_KEY_BYTES) return { ok: false, reason: "malformed" };
    const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
    raw.fill(0);
    return { ok: true, key };
  } catch {
    return { ok: false, reason: "decrypt_failed" };
  }
}
