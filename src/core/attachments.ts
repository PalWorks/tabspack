// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What a support message may carry, task T-725 and ADR-061.
 *
 * A file's type is decided by its first bytes and never by its name or by the
 * type the browser reports, because both of those are whatever the sender says
 * they are. A screenshot renamed `.jpg` is still a PNG, and an SVG renamed
 * `.png` is still a document that can run script, so it is refused. The relay
 * in `server/support-worker/worker.js` decides again on its own, from the bytes
 * it received, with the same table and the same limits: this check is for the
 * person in front of the form, that one is for everybody else. A unit test ties
 * the two tables together.
 *
 * Pure: no browser call, no clock, nothing read from storage.
 */

export type AttachmentMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "video/mp4" | "video/webm";
export type AttachmentKind = "image" | "video";

/** How many leading bytes `sniff` needs. Reading more is harmless. */
export const SNIFF_BYTES = 16;

const MB = 1024 * 1024;

/** ADR-061. The relay enforces the same numbers. */
export const ATTACHMENT_LIMITS = {
  maxFiles: 3,
  imageBytes: 10 * MB,
  videoBytes: 20 * MB,
  totalBytes: 25 * MB,
} as const;

/** The file name extension the relay gives each type, never the sender's. */
export const ATTACHMENT_EXTENSIONS: Record<AttachmentMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

function startsWith(head: Uint8Array, bytes: readonly number[], offset = 0): boolean {
  if (head.length < offset + bytes.length) return false;
  return bytes.every((byte, index) => head[offset + index] === byte);
}

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

/**
 * The type a file really is, from its magic bytes, or null for anything that
 * is not on the short list. Null is a refusal, not a guess.
 */
export function sniff(head: Uint8Array): AttachmentMime | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(head, ascii("RIFF")) && startsWith(head, ascii("WEBP"), 8)) return "image/webp";
  if (startsWith(head, ascii("GIF87a")) || startsWith(head, ascii("GIF89a"))) return "image/gif";
  // An ISO base media file opens with a box whose type, at offset 4, is `ftyp`.
  if (startsWith(head, ascii("ftyp"), 4)) return "video/mp4";
  // EBML, the container WebM is written in.
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  return null;
}

export function kindOf(mime: AttachmentMime): AttachmentKind {
  return mime.startsWith("video/") ? "video" : "image";
}

export type AttachmentRefusal = "type" | "too_large" | "too_many" | "total_too_large";

export interface AttachmentCandidate {
  name: string;
  size: number;
  /** At least the first `SNIFF_BYTES` of the file. */
  head: Uint8Array;
}

export type AttachmentCheck =
  | { name: string; ok: true; mime: AttachmentMime; kind: AttachmentKind }
  | { name: string; ok: false; reason: AttachmentRefusal };

/**
 * One answer per file, in the order given. Files are taken in order: the
 * fourth and later are `too_many`, and a file that would push the accepted
 * files over the total is `total_too_large` while the files before it stay
 * accepted, so the person removes one file rather than starting again.
 */
export function checkAttachments(files: readonly AttachmentCandidate[]): AttachmentCheck[] {
  let accepted = 0;
  let total = 0;
  return files.map((file): AttachmentCheck => {
    const mime = sniff(file.head);
    if (mime === null) return { name: file.name, ok: false, reason: "type" };
    const kind = kindOf(mime);
    const cap = kind === "video" ? ATTACHMENT_LIMITS.videoBytes : ATTACHMENT_LIMITS.imageBytes;
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > cap) {
      return { name: file.name, ok: false, reason: "too_large" };
    }
    if (accepted >= ATTACHMENT_LIMITS.maxFiles) return { name: file.name, ok: false, reason: "too_many" };
    if (total + file.size > ATTACHMENT_LIMITS.totalBytes) return { name: file.name, ok: false, reason: "total_too_large" };
    accepted += 1;
    total += file.size;
    return { name: file.name, ok: true, mime, kind };
  });
}

/**
 * Bytes to base64, in slices, because spreading a 20 MB array into one
 * `String.fromCharCode` call overflows the argument limit.
 */
export function toBase64(bytes: Uint8Array): string {
  const SLICE = 0x8000;
  let binary = "";
  for (let start = 0; start < bytes.length; start += SLICE) {
    binary += String.fromCharCode(...bytes.subarray(start, start + SLICE));
  }
  return btoa(binary);
}
