// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-725. What a support message may carry: the type from the first bytes, never
 * the name, and the limits of ADR-061. The relay repeats the check on its own,
 * and the last tests here hold the two tables to the same answers.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ATTACHMENT_EXTENSIONS,
  ATTACHMENT_LIMITS,
  SNIFF_BYTES,
  checkAttachments,
  kindOf,
  sniff,
  toBase64,
} from "../../src/core/attachments.js";
import * as relay from "../../server/support-worker/worker.js";

const MB = 1024 * 1024;
const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const HEADS = {
  png: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52),
  jpeg: bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1),
  webp: join(ascii("RIFF"), bytes(0x24, 0, 0, 0), ascii("WEBPVP8 ")),
  gif87: ascii("GIF87a\x01\x00\x01\x00\x00\x00\x00\x00\x00\x00"),
  gif89: ascii("GIF89a\x01\x00\x01\x00\x00\x00\x00\x00\x00\x00"),
  mp4: join(bytes(0, 0, 0, 0x20), ascii("ftypisom"), bytes(0, 0, 2, 0)),
  webm: bytes(0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0x42, 0xf7, 0x81, 1, 0x42, 0xf2, 0x81),
};

const REFUSED = {
  svg: ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  svgWithProlog: ascii('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'),
  html: ascii("<!doctype html><html><body><script>alert(1)</script></body></html>"),
  pdf: ascii("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"),
  zip: bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0),
  exe: bytes(0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0),
  riffWav: join(ascii("RIFF"), bytes(0x24, 0, 0, 0), ascii("WAVEfmt ")),
  empty: new Uint8Array(0),
  short: bytes(0x89, 0x50, 0x4e),
};

test("each allowed type is recognised by its magic bytes", () => {
  assert.equal(sniff(HEADS.png), "image/png");
  assert.equal(sniff(HEADS.jpeg), "image/jpeg");
  assert.equal(sniff(HEADS.webp), "image/webp");
  assert.equal(sniff(HEADS.gif87), "image/gif");
  assert.equal(sniff(HEADS.gif89), "image/gif");
  assert.equal(sniff(HEADS.mp4), "video/mp4");
  assert.equal(sniff(HEADS.webm), "video/webm");
});

test("SVG, HTML and everything else is refused, whatever it is called", () => {
  for (const [name, head] of Object.entries(REFUSED)) assert.equal(sniff(head), null, name);
  const [svg, html] = checkAttachments([
    { name: "logo.png", size: 200, head: REFUSED.svg },
    { name: "page.jpg", size: 200, head: REFUSED.html },
  ]);
  assert.deepEqual(svg, { name: "logo.png", ok: false, reason: "type" });
  assert.deepEqual(html, { name: "page.jpg", ok: false, reason: "type" });
});

test("a PNG renamed .jpg is a PNG", () => {
  const [check] = checkAttachments([{ name: "screenshot.jpg", size: 5000, head: HEADS.png }]);
  assert.deepEqual(check, { name: "screenshot.jpg", ok: true, mime: "image/png", kind: "image" });
});

test("the kinds, extensions and sniff length", () => {
  assert.equal(kindOf("image/webp"), "image");
  assert.equal(kindOf("video/webm"), "video");
  assert.equal(ATTACHMENT_EXTENSIONS["image/jpeg"], "jpg");
  assert.ok(SNIFF_BYTES >= 12, "WebP needs twelve bytes to be told from WAV");
});

test("limits: 3 files, images 10 MB, videos 20 MB, 25 MB together", () => {
  assert.deepEqual({ ...ATTACHMENT_LIMITS }, { maxFiles: 3, imageBytes: 10 * MB, videoBytes: 20 * MB, totalBytes: 25 * MB });
});

test("an image over 10 MB and a video over 20 MB are too large; at the limit they pass", () => {
  const checks = checkAttachments([
    { name: "a.png", size: 10 * MB, head: HEADS.png },
    { name: "b.png", size: 10 * MB + 1, head: HEADS.png },
    { name: "c.mp4", size: 20 * MB + 1, head: HEADS.mp4 },
  ]);
  assert.deepEqual(
    checks.map((check) => (check.ok ? "ok" : check.reason)),
    ["ok", "too_large", "too_large"],
  );
  const [video] = checkAttachments([{ name: "d.webm", size: 20 * MB, head: HEADS.webm }]);
  assert.equal(video?.ok, true);
});

test("a fourth file is too many, and the first three stay accepted", () => {
  const small = { size: 1000, head: HEADS.gif89 };
  const checks = checkAttachments([1, 2, 3, 4].map((n) => ({ ...small, name: `${n}.gif` })));
  assert.deepEqual(
    checks.map((check) => (check.ok ? "ok" : check.reason)),
    ["ok", "ok", "ok", "too_many"],
  );
});

test("a file that would take the total past 25 MB is refused on its own", () => {
  const checks = checkAttachments([
    { name: "a.mp4", size: 15 * MB, head: HEADS.mp4 },
    { name: "b.png", size: 9 * MB, head: HEADS.png },
    { name: "c.png", size: 2 * MB, head: HEADS.png },
  ]);
  assert.deepEqual(
    checks.map((check) => (check.ok ? "ok" : check.reason)),
    ["ok", "ok", "total_too_large"],
  );
});

test("a refused file does not count towards the number or the total", () => {
  const checks = checkAttachments([
    { name: "x.svg", size: 100, head: REFUSED.svg },
    { name: "a.png", size: 100, head: HEADS.png },
    { name: "b.png", size: 100, head: HEADS.png },
    { name: "c.png", size: 100, head: HEADS.png },
  ]);
  assert.deepEqual(
    checks.map((check) => (check.ok ? "ok" : check.reason)),
    ["type", "ok", "ok", "ok"],
  );
});

test("a zero length or nonsense size is refused", () => {
  assert.equal(checkAttachments([{ name: "a.png", size: 0, head: HEADS.png }])[0]?.ok, false);
  assert.equal(checkAttachments([{ name: "a.png", size: Number.NaN, head: HEADS.png }])[0]?.ok, false);
});

test("base64 matches the platform's encoding, including across slice boundaries", () => {
  const big = new Uint8Array(0x8000 * 2 + 7).map((_, index) => (index * 31) % 256);
  assert.equal(toBase64(big), Buffer.from(big).toString("base64"));
  assert.equal(toBase64(new Uint8Array(0)), "");
});

/* The relay's own table must give the same answers -------------------------- */

test("the relay sniffs every fixture the same way as the extension", () => {
  for (const [name, head] of Object.entries({ ...HEADS, ...REFUSED })) {
    assert.equal(relay.sniff(head), sniff(head), name);
  }
});

test("the relay's limits and file name extensions are the extension's", () => {
  assert.deepEqual(relay.ATTACHMENT_LIMITS, { ...ATTACHMENT_LIMITS });
  assert.deepEqual(relay.ATTACHMENT_EXTENSIONS, ATTACHMENT_EXTENSIONS);
});
