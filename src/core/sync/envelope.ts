// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The sync envelope, task T-719, docs/SYNC.md section 5. Records, labels and,
 * since T-723, the commands one device leaves in another's inbox are all
 * sealed in it:
 *
 *   "TPS1" (4) | version u8 = 1 | flags u8 (bit 0: gzip) | keyId length u8 |
 *   keyId (utf-8) | iv (12) | ciphertext with tag
 *
 * The additional data binds each envelope to where it belongs:
 *
 *   tabspack-sync/v1|<kind>|<accountId>|<deviceId>|<keyId>|<counter>
 *
 * so a record the server serves under another device, another key or an older
 * counter fails to decrypt rather than showing the wrong tabs. The server
 * never sees any of it in the clear. A command puts its target device in
 * `deviceId` and its command id in place of the counter, so a command moved to
 * another device, or replayed under another id, fails to open.
 */

const MAGIC = [0x54, 0x50, 0x53, 0x31]; // "TPS1"
export const ENVELOPE_VERSION = 1;
const FLAG_GZIP = 0b1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type EnvelopeKind = "record" | "label" | "command";

/** Where an envelope belongs. Every field goes into the additional data. */
export interface EnvelopeContext {
  accountId: string;
  deviceId: string;
  keyId: string;
  /** The record's counter; for a `command`, its command id (ADR-060). */
  counter: number | string;
}

export type OpenFailure = "malformed" | "unknown_version" | "key_mismatch" | "decrypt_failed";

export type OpenResult = { ok: true; plaintext: Uint8Array } | { ok: false; reason: OpenFailure };

/** Version and flags are outside the additional data; the next envelope version binds them too. */
export function envelopeAad(kind: EnvelopeKind, context: EnvelopeContext): Uint8Array {
  const { accountId, deviceId, keyId, counter } = context;
  return new TextEncoder().encode(`tabspack-sync/v1|${kind}|${accountId}|${deviceId}|${keyId}|${counter}`);
}

export interface SealOptions {
  gzip: boolean;
  /** Fixed for the test vector. Production leaves it out. */
  iv?: Uint8Array;
}

export async function seal(
  kind: EnvelopeKind,
  context: EnvelopeContext,
  key: CryptoKey,
  plaintext: Uint8Array,
  options: SealOptions,
): Promise<Uint8Array> {
  const keyId = new TextEncoder().encode(context.keyId);
  if (keyId.length === 0 || keyId.length > 255) throw new Error("A key id must be 1 to 255 bytes.");
  const iv = options.iv ?? globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const body = options.gzip ? await gzip(plaintext) : plaintext;
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: envelopeAad(kind, context) }, key, body),
  );
  const out = new Uint8Array(4 + 3 + keyId.length + IV_BYTES + ciphertext.length);
  out.set(MAGIC, 0);
  out[4] = ENVELOPE_VERSION;
  out[5] = options.gzip ? FLAG_GZIP : 0;
  out[6] = keyId.length;
  out.set(keyId, 7);
  out.set(iv, 7 + keyId.length);
  out.set(ciphertext, 7 + keyId.length + IV_BYTES);
  return out;
}

/** The key id an envelope says it was sealed with, or null when it is not an envelope. */
export function envelopeKeyId(bytes: Uint8Array): string | null {
  if (bytes.length < 7 || MAGIC.some((byte, i) => bytes[i] !== byte)) return null;
  const length = bytes[6] as number;
  if (bytes.length < 7 + length) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(7, 7 + length));
  } catch {
    return null;
  }
}

/**
 * Opens an envelope. Every failure is a value, never a throw, because one
 * unreadable device must mark its own row and nothing else: docs/SYNC.md
 * section 6.
 */
export async function open(
  kind: EnvelopeKind,
  context: EnvelopeContext,
  key: CryptoKey,
  bytes: Uint8Array,
): Promise<OpenResult> {
  if (bytes.length < 7 || MAGIC.some((byte, i) => bytes[i] !== byte)) return { ok: false, reason: "malformed" };
  if (bytes[4] !== ENVELOPE_VERSION) return { ok: false, reason: "unknown_version" };
  const flags = bytes[5] as number;
  if ((flags & ~FLAG_GZIP) !== 0) return { ok: false, reason: "unknown_version" };
  const keyId = envelopeKeyId(bytes);
  const start = 7 + (bytes[6] as number);
  if (keyId === null || bytes.length < start + IV_BYTES + TAG_BYTES) return { ok: false, reason: "malformed" };
  if (keyId !== context.keyId) return { ok: false, reason: "key_mismatch" };
  let body: Uint8Array;
  try {
    body = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.subarray(start, start + IV_BYTES), additionalData: envelopeAad(kind, context) },
        key,
        bytes.subarray(start + IV_BYTES),
      ),
    );
  } catch {
    return { ok: false, reason: "decrypt_failed" };
  }
  if ((flags & FLAG_GZIP) === 0) return { ok: true, plaintext: body };
  try {
    return { ok: true, plaintext: await gunzip(body) };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

async function pipe(bytes: Uint8Array, stream: GenericTransformStream): Promise<Uint8Array> {
  const piped = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  return await pipe(bytes, new CompressionStream("gzip"));
}

export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  return await pipe(bytes, new DecompressionStream("gzip"));
}
