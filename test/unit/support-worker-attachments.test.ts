// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-725. The relay's half of ADR-061: the new payload next to the 1.3 one, the
 * size ceiling read before the body, every way an attachment is refused, and
 * the two metadata strippers, checked against fixture bytes by walking what
 * they produce. Run in node against fakes of Resend and Cloudflare's bindings,
 * like `worker.test.ts`; the deployed worker is not exercised here.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import worker, {
  ATTACHMENT_LIMITS,
  MAX_REQUEST_BYTES,
  MAX_SUBJECT,
  PNG_DROPPED_CHUNKS,
  fromBase64,
  inspectAttachments,
  mailSubject,
  stripJpeg,
  stripPng,
  type KvLike,
  type WorkerEnv,
} from "../../server/support-worker/worker.js";

const ORIGIN = "https://tabspack-support.palworks.ai";
const MB = 1024 * 1024;

/* Fixture builders ------------------------------------------------------- */

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const bytes = (...values: number[]) => Uint8Array.from(values);
function join(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64");
const contains = (haystack: Uint8Array, needle: string) => Buffer.from(haystack).includes(Buffer.from(needle, "latin1"));

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function u32(value: number): Uint8Array {
  return bytes((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const typed = join(ascii(type), data);
  return join(u32(data.length), typed, u32(crc32(typed)));
}

const PNG_SIGNATURE = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
/** A real 1x1 red pixel, decodable, wrapped in every chunk the stripper drops. */
const PNG_WITH_METADATA = join(
  PNG_SIGNATURE,
  chunk("IHDR", join(u32(1), u32(1), bytes(8, 6, 0, 0, 0))),
  chunk("tEXt", ascii("Comment\0taken at home")),
  chunk("iCCP", join(ascii("sRGB\0"), bytes(0), deflateSync(Buffer.from("profile")))),
  chunk("eXIf", join(ascii("MM\0*"), ascii("GPSLatitude 51.5"))),
  chunk("tIME", bytes(0x07, 0xea, 12, 14, 10, 30, 0)),
  chunk("iTXt", ascii("Author\0\0\0\0\0Someone Private")),
  chunk("zTXt", join(ascii("Software\0"), bytes(0), deflateSync(Buffer.from("PhoneCam 3000")))),
  chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
  chunk("IEND", new Uint8Array(0)),
  ascii("TRAILING SECRET"),
);

function segment(marker: number, data: Uint8Array): Uint8Array {
  const length = data.length + 2;
  return join(bytes(0xff, marker, (length >> 8) & 0xff, length & 0xff), data);
}
const SOI = bytes(0xff, 0xd8);
const EOI = bytes(0xff, 0xd9);
/** Structurally valid JPEG segments; the pixels are not meant to decode. */
const JPEG_WITH_METADATA = join(
  SOI,
  segment(0xe0, join(ascii("JFIF\0"), bytes(1, 1, 0, 0, 1, 0, 1, 0, 0))),
  segment(0xe1, join(ascii("Exif\0\0"), ascii("GPSLatitude 51.5 PhoneCam 3000"))),
  segment(0xe2, join(ascii("ICC_PROFILE\0"), bytes(1, 1), ascii("colour"))),
  segment(0xed, join(ascii("Photoshop 3.0\0"), ascii("IPTC byline Someone Private"))),
  segment(0xee, join(ascii("Adobe"), bytes(0, 100, 0, 0, 0, 0, 1))),
  segment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>")),
  segment(0xfe, ascii("comment: taken at home")),
  segment(0xdb, join(bytes(0), new Uint8Array(64).fill(1))),
  segment(0xc0, bytes(8, 0, 1, 0, 1, 1, 1, 0x11, 0)),
  segment(0xc4, join(bytes(0), new Uint8Array(16), bytes())),
  segment(0xda, bytes(1, 1, 0, 0, 63, 0)),
  // Entropy coded data with a stuffed zero, a restart marker and fill bytes.
  bytes(0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff),
  // A second scan, as a progressive JPEG has, with an APP1 between scans.
  segment(0xc4, join(bytes(0x10), new Uint8Array(16))),
  segment(0xe1, join(ascii("Exif\0\0"), ascii("GPS again"))),
  segment(0xda, bytes(1, 1, 0, 0, 63, 0)),
  bytes(0x78, 0x9a),
  EOI,
  ascii("MOTIONPHOTO trailing video"),
);

const GIF = join(ascii("GIF89a"), bytes(1, 0, 1, 0, 0, 0, 0), bytes(0x3b));
const WEBP = join(ascii("RIFF"), u32(0), ascii("WEBPVP8 "), new Uint8Array(8));
const MP4 = join(u32(0x18), ascii("ftypisom"), new Uint8Array(12));
const SVG = ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

/* Output checkers -------------------------------------------------------- */

/** Walks a PNG chunk by chunk; fails on a bad CRC, and must end exactly at IEND. */
function pngChunks(data: Uint8Array): string[] {
  assert.deepEqual([...data.subarray(0, 8)], [...PNG_SIGNATURE]);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const types: string[] = [];
  let i = 8;
  while (i < data.length) {
    const length = view.getUint32(i);
    const typed = data.subarray(i + 4, i + 8 + length);
    const type = String.fromCharCode(...typed.subarray(0, 4));
    assert.equal(view.getUint32(i + 8 + length), crc32(typed), `CRC of ${type}`);
    types.push(type);
    i += 12 + length;
  }
  assert.equal(i, data.length, "nothing after the last chunk");
  assert.equal(types.at(-1), "IEND");
  return types;
}

/** Walks JPEG markers from SOI, through entropy data, to EOI, which must be the last two bytes. */
function jpegMarkers(data: Uint8Array): number[] {
  assert.deepEqual([...data.subarray(0, 2)], [0xff, 0xd8]);
  const markers: number[] = [];
  let i = 2;
  for (;;) {
    assert.equal(data[i], 0xff, `marker expected at ${i}`);
    while (data[i] === 0xff) i += 1;
    const marker = data[i] as number;
    i += 1;
    markers.push(marker);
    if (marker === 0xd9) break;
    if (marker >= 0xd0 && marker <= 0xd7) continue;
    const length = ((data[i] as number) << 8) | (data[i + 1] as number);
    assert.ok(length >= 2 && i + length <= data.length, "segment fits");
    i += length;
    if (marker === 0xda) {
      while (!(data[i] === 0xff && data[i + 1] !== 0 && data[i + 1] !== 0xff && ((data[i + 1] as number) < 0xd0 || (data[i + 1] as number) > 0xd7))) {
        i += 1;
        assert.ok(i < data.length, "entropy data ends at a marker");
      }
    }
  }
  assert.equal(i, data.length, "EOI is the last thing in the file");
  return markers;
}

/* The strippers ---------------------------------------------------------- */

test("PNG: text, EXIF and time chunks are dropped, the rest kept with valid CRCs, ending at IEND", () => {
  assert.deepEqual(pngChunks(PNG_WITH_METADATA.subarray(0, PNG_WITH_METADATA.length - 15)), [
    "IHDR", "tEXt", "iCCP", "eXIf", "tIME", "iTXt", "zTXt", "IDAT", "IEND",
  ]);
  const stripped = stripPng(PNG_WITH_METADATA);
  assert.ok(stripped);
  assert.deepEqual(pngChunks(stripped), ["IHDR", "iCCP", "IDAT", "IEND"]);
  assert.deepEqual(PNG_DROPPED_CHUNKS, ["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
  for (const secret of ["taken at home", "GPSLatitude", "Someone Private", "TRAILING SECRET"]) {
    assert.equal(contains(stripped, secret), false, secret);
  }
});

test("PNG: a file that does not walk to IEND, or does not start with IHDR, is refused", () => {
  assert.equal(stripPng(PNG_WITH_METADATA.subarray(0, 60)), null);
  assert.equal(stripPng(join(PNG_SIGNATURE, chunk("IDAT", bytes(1)), chunk("IEND", new Uint8Array(0)))), null);
  assert.equal(stripPng(GIF), null);
});

test("JPEG: APP1 and APP3 to APP15 except APP14, and comments, are dropped; markers still walk to EOI", () => {
  const before = jpegMarkers(JPEG_WITH_METADATA.subarray(0, JPEG_WITH_METADATA.length - 26));
  assert.ok(before.includes(0xe1) && before.includes(0xed) && before.includes(0xfe));
  const stripped = stripJpeg(JPEG_WITH_METADATA);
  assert.ok(stripped);
  const after = jpegMarkers(stripped);
  assert.deepEqual(after, [0xe0, 0xe2, 0xee, 0xdb, 0xc0, 0xc4, 0xda, 0xc4, 0xda, 0xd9]);
  for (const secret of ["GPS", "PhoneCam", "Someone Private", "taken at home", "MOTIONPHOTO"]) {
    assert.equal(contains(stripped, secret), false, secret);
  }
  assert.ok(contains(stripped, "ICC_PROFILE"), "the colour profile stays");
  assert.ok(contains(stripped, "Adobe"), "Adobe's colour transform stays");
});

test("JPEG: a file with no end of image, or a broken segment, is refused rather than sent unstripped", () => {
  const eoiAt = Buffer.from(JPEG_WITH_METADATA).lastIndexOf(Buffer.from([0xff, 0xd9]));
  assert.equal(stripJpeg(JPEG_WITH_METADATA.subarray(0, eoiAt)), null);
  assert.equal(stripJpeg(join(SOI, bytes(0xff, 0xe1, 0xff, 0xff), EOI)), null);
  assert.equal(stripJpeg(join(SOI, bytes(0x00, 0x00))), null);
  assert.equal(stripJpeg(PNG_WITH_METADATA), null);
});

/* inspectAttachments, without the fetch path ------------------------------ */

const zerosAfter = (head: Uint8Array, size: number) => {
  const out = new Uint8Array(size);
  out.set(head);
  return out;
};

test("sizes: an image over 10 MB and a video over 20 MB are refused; at the limit they pass", () => {
  const image = (size: number) => inspectAttachments([{ mime: "image/gif", data: b64(zerosAfter(GIF, size)) }]);
  assert.equal(image(ATTACHMENT_LIMITS.imageBytes).ok, true);
  assert.deepEqual(image(ATTACHMENT_LIMITS.imageBytes + 1), { ok: false, status: 413, reason: "attachment too large" });
  const video = (size: number) => inspectAttachments([{ mime: "video/mp4", data: b64(zerosAfter(MP4, size)) }]);
  assert.equal(video(ATTACHMENT_LIMITS.videoBytes).ok, true);
  assert.deepEqual(video(ATTACHMENT_LIMITS.videoBytes + 1), { ok: false, status: 413, reason: "attachment too large" });
});

test("sizes: more than 25 MB together is refused", () => {
  const data = b64(zerosAfter(MP4, 13 * MB));
  assert.deepEqual(inspectAttachments([{ mime: "video/mp4", data }, { mime: "video/mp4", data }]), {
    ok: false,
    status: 413,
    reason: "attachments too large",
  });
});

test("the decoded size is read from the base64 exactly, padding included", () => {
  for (const size of [1, 2, 3, 4, 5, 6]) {
    const result = inspectAttachments([{ mime: "image/gif", data: b64(zerosAfter(GIF, Math.max(size, GIF.length) )) }]);
    assert.equal(result.ok, true);
  }
  assert.equal(fromBase64(b64(GIF)).length, GIF.length);
});

/* Through the endpoint ----------------------------------------------------- */

class FakeKv implements KvLike {
  store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}

let env: WorkerEnv;
let counters: FakeKv;
let feedback: FakeKv;
let sent: Record<string, unknown>[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  counters = new FakeKv();
  feedback = new FakeKv();
  env = { RESEND_API_KEY: "test-key", COUNTERS: counters, FEEDBACK_LOG: feedback };
  sent = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({ id: "x" }), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function call(request: Request): Promise<Response> {
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(request, env, { waitUntil: (promise) => pending.push(promise) });
  await Promise.all(pending);
  return response;
}

function post(body: unknown): Request {
  return new Request(`${ORIGIN}/v1/support`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const v2 = {
  v: 2,
  subject: "[TabsPack] Import stops half way",
  body: "The import stopped after the second window.",
  replyTo: "someone@example.com",
  website: "",
  attachments: [] as { mime: string; data: string }[],
};

async function refusedWith(body: unknown, status: number, reason: string): Promise<void> {
  const response = await call(post(body));
  assert.equal(response.status, status, reason);
  assert.deepEqual(await response.json(), { ok: false, reason });
  assert.equal(sent.length, 0, "nothing was sent");
}

test("a T-725 message with attachments is sent once, each named by its real type and stripped", async () => {
  const response = await call(
    post({
      ...v2,
      attachments: [
        { mime: "image/png", data: b64(PNG_WITH_METADATA) },
        { mime: "image/jpeg", data: b64(JPEG_WITH_METADATA) },
        { mime: "image/gif", data: b64(GIF) },
      ],
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(sent.length, 1);
  const mail = sent[0] as { subject: string; reply_to: string[]; attachments: { filename: string; content: string }[] };
  assert.equal(mail.subject, "[TabsPack] Import stops half way", "the prefix is not doubled");
  assert.deepEqual(mail.reply_to, ["someone@example.com"]);
  assert.deepEqual(mail.attachments.map((file) => file.filename), ["attachment-1.png", "attachment-2.jpg", "attachment-3.gif"]);
  const [png, jpeg, gif] = mail.attachments.map((file) => fromBase64(file.content));
  assert.deepEqual(pngChunks(png as Uint8Array), ["IHDR", "iCCP", "IDAT", "IEND"]);
  assert.equal(jpegMarkers(jpeg as Uint8Array).includes(0xe1), false);
  assert.deepEqual([...(gif as Uint8Array)], [...GIF], "GIF goes through unchanged");
});

test("WebP and video go through byte for byte", async () => {
  await call(post({ ...v2, attachments: [{ mime: "image/webp", data: b64(WEBP) }, { mime: "video/mp4", data: b64(MP4) }] }));
  const mail = sent[0] as { attachments: { filename: string; content: string }[] };
  assert.deepEqual(mail.attachments, [
    { filename: "attachment-1.webp", content: b64(WEBP) },
    { filename: "attachment-2.mp4", content: b64(MP4) },
  ]);
});

test("a T-725 message with no attachments sends no attachments field", async () => {
  assert.equal((await call(post(v2))).status, 200);
  assert.equal("attachments" in (sent[0] as object), false);
});

test("nothing about an attachment is stored: KV holds counters and kinds only", async () => {
  await call(post({ ...v2, attachments: [{ mime: "image/png", data: b64(PNG_WITH_METADATA) }] }));
  const day = new Date().toISOString().slice(0, 10);
  assert.deepEqual([...counters.store.keys()].sort(), [`all:${day}`, `ip:${day}:203.0.113.7`]);
  assert.ok([...counters.store.values()].every((value) => /^\d+$/.test(value)));
  assert.ok([...feedback.store.keys()].every((key) => key.startsWith("tabspack/support/")));
  assert.ok([...feedback.store.values()].every((value) => value === "1"));
});

test("a type that is not on the list is refused, whatever it claims to be", async () => {
  await refusedWith({ ...v2, attachments: [{ mime: "image/png", data: b64(SVG) }] }, 415, "attachment type");
});

test("a declared type that is not the sniffed type is refused", async () => {
  await refusedWith({ ...v2, attachments: [{ mime: "image/jpeg", data: b64(PNG_WITH_METADATA) }] }, 415, "attachment mismatch");
});

test("more than three attachments is refused", async () => {
  const one = { mime: "image/gif", data: b64(GIF) };
  await refusedWith({ ...v2, attachments: [one, one, one, one] }, 413, "too many attachments");
});

test("an image over 10 MB is refused through the endpoint too", async () => {
  await refusedWith({ ...v2, attachments: [{ mime: "image/gif", data: b64(zerosAfter(GIF, 10 * MB + 1)) }] }, 413, "attachment too large");
});

test("base64 that is not base64 is refused", async () => {
  await refusedWith({ ...v2, attachments: [{ mime: "image/gif", data: "R0lGODlh!!!!" }] }, 400, "attachment encoding");
  await refusedWith({ ...v2, attachments: [{ mime: "image/gif", data: "R0lGO" }] }, 400, "attachment encoding");
  await refusedWith({ ...v2, attachments: [{ mime: "image/gif" }] }, 400, "attachment encoding");
  await refusedWith({ ...v2, attachments: "nope" }, 400, "attachments");
});

test("a JPEG or PNG that cannot be stripped is refused, never sent with its metadata", async () => {
  const eoiAt = Buffer.from(JPEG_WITH_METADATA).lastIndexOf(Buffer.from([0xff, 0xd9]));
  await refusedWith({ ...v2, attachments: [{ mime: "image/jpeg", data: b64(JPEG_WITH_METADATA.subarray(0, eoiAt)) }] }, 400, "attachment unreadable");
});

test("the T-725 shape requires a reply address and a subject", async () => {
  await refusedWith({ ...v2, replyTo: "" }, 400, "reply address");
  await refusedWith({ ...v2, replyTo: "not an address" }, 400, "reply address");
  await refusedWith({ ...v2, subject: " [TabsPack]  \n" }, 400, "subject");
});

test("the 1.3 shape is still accepted with no subject and no reply address", async () => {
  const response = await call(post({ subject: "", body: "A message from an older version.", replyTo: "", website: "" }));
  assert.equal(response.status, 200);
  assert.equal((sent[0] as { subject: string }).subject, "[TabsPack] Support");
});

test("a 1.3 body keeps its old size ceiling", async () => {
  await refusedWith({ subject: "x", body: "y".repeat(20_000), replyTo: "", website: "" }, 413, "too long");
});

test("a Content-Length over 36 MB is refused before a byte of the body is read", async () => {
  let read = false;
  const fake = {
    method: "POST",
    url: `${ORIGIN}/v1/support`,
    headers: new Headers({ "content-type": "application/json", "content-length": String(MAX_REQUEST_BYTES + 1) }),
    arrayBuffer: async () => {
      read = true;
      return new ArrayBuffer(0);
    },
    json: async () => {
      read = true;
      return {};
    },
  } as unknown as Request;
  const response = await call(fake);
  assert.equal(response.status, 413);
  assert.equal(read, false);
  assert.equal(MAX_REQUEST_BYTES, 36 * MB);
});

test("a body over 36 MB sent without a length header is refused once read", async () => {
  const fake = {
    method: "POST",
    url: `${ORIGIN}/v1/support`,
    headers: new Headers({ "content-type": "application/json" }),
    // Streamed in 1 MB chunks: the relay stops reading once past the cap.
    body: new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(1 << 20));
        sentBytes += 1 << 20;
        if (sentBytes > MAX_REQUEST_BYTES * 3) controller.close();
      },
    }),
  } as unknown as Request;
  let sentBytes = 0;
  assert.equal((await call(fake)).status, 413);
  assert.ok(sentBytes <= MAX_REQUEST_BYTES + 2 * (1 << 20), "reading stopped near the cap");
});

test("subject: control characters and line breaks gone, one prefix, 200 characters at most", () => {
  assert.equal(mailSubject("Line one\r\nBcc: victim@example.com").subject, "[TabsPack] Line one Bcc: victim@example.com");
  assert.equal(mailSubject("tab\there\u0000\u0007 end").subject, "[TabsPack] tab here end");
  assert.equal(mailSubject("[TabsPack] [TabsPack] Twice").subject, "[TabsPack] Twice");
  const long = mailSubject("x".repeat(500)).subject;
  assert.equal(long.length, MAX_SUBJECT);
  assert.ok(long.startsWith("[TabsPack] "));
  assert.equal(mailSubject(undefined).topic, "");
});
