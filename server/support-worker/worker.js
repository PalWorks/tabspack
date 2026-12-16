// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The TabsPack support relay.
 *
 * The extension used to hand every support message to the user's own mail
 * client and make no network request at all. That was the safe default and it
 * is still the fallback, but it assumes a configured mail client, and a large
 * share of people do not have one: for them the Send button opened nothing and
 * the message went nowhere. ADR-039.
 *
 * This worker exists so the extension can send without shipping a key. The
 * Resend key lives here, as a Cloudflare secret, and never enters the package.
 * A key inside a published extension is a public key: anyone can unzip it, read
 * it, and send mail as `@palworks.ai` until the domain is burned. That has not
 * changed and is why this indirection is worth its cost.
 *
 * What the endpoint has to survive, since it is open to the whole internet:
 *
 *   An extension page's origin is its own extension id, which differs per
 *   install, per browser and per profile, so there is no origin list to allow
 *   and no referer worth trusting. The endpoint is therefore built to be safe
 *   when called by anybody. It sends to **one fixed address** from **one fixed
 *   address**, carries no attacker-chosen headers, and is capped three ways:
 *   per IP per minute, per IP per day, and globally per day. The global cap is
 *   the one that matters, because it bounds the damage a determined abuser can
 *   do to the sending reputation and to the bill, and past it the extension
 *   falls back to the mail client with no data lost.
 *
 * Since T-728 (ADR-063) a second route, `POST /v1/events`, takes anonymous
 * usage counts from the extension, checks every field against a fixed allow
 * list, and forwards them to PostHog and Google Analytics without the
 * sender's IP address. See "Usage counts" below.
 *
 * Since T-729 (ADR-064) `POST /v1/feedback/uninstall` takes the answer from
 * the site's uninstall page: a row in the shared palworks-feedback table, a
 * PostHog event, and a message in Google Chat or, for a long note, an email. See "Uninstall feedback" below.
 *
 * Deploy: see README.md in this directory.
 */

/** The only path that does anything. `src/core/relay.ts` posts to exactly this. */
const ENDPOINT_PATH = "/v1/support";

/** Fixed. Never taken from the request: a caller cannot choose who this is from. */
const FROM = "TabsPack Support <TabsPack.support@palworks.ai>";
/** Fixed. Never taken from the request: a caller cannot use this to send mail to a third party. */
const TO = "support@palworks.ai";

/** No real support message is this large, and a cap bounds what a body can cost. */
const MAX_BODY = 8_000;
export const MAX_SUBJECT = 200;
const MAX_REPLY_TO = 254;
/**
 * The shortest thing that can be a report. Matches `MIN_MESSAGE_LENGTH` in
 * `src/core/support.ts`; a unit test fails the build if they drift apart.
 */
export const MIN_BODY = 10;
/** Every subject arrives in the inbox with this in front, once. */
export const SUBJECT_PREFIX = "[TabsPack]";

const MB = 1024 * 1024;
/**
 * The largest request read at all, judged by `Content-Length` before a byte of
 * the body is read: 25 MB of attachments in base64 is about 33.4 MB, plus the
 * text. A 1.3 payload, which has no attachments, keeps its old ceiling of
 * `MAX_BODY * 2` once it is known to be one.
 */
export const MAX_REQUEST_BYTES = 36 * MB;
/**
 * ADR-061, and the same numbers as `ATTACHMENT_LIMITS` in
 * `src/core/attachments.ts`, tied together by a unit test. The extension checks
 * first for the person's sake; this is the check that counts.
 */
export const ATTACHMENT_LIMITS = { maxFiles: 3, imageBytes: 10 * MB, videoBytes: 20 * MB, totalBytes: 25 * MB };
/** The extension each sniffed type is named with. The sender's file name is never used. */
export const ATTACHMENT_EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/**
 * Per IP, per UTC day. Generous on purpose: an office, a university or a phone
 * network is one address to us, and a cap that punishes a shared connection
 * would silently cost real bug reports. The global cap below is the one that
 * does the protecting.
 */
const PER_IP_PER_DAY = 50;
/** Everyone, everywhere, in a UTC day. Past this the extension uses the mail client. */
const GLOBAL_PER_DAY = 500;

/** Names this Worker's submissions in the shared palworks-feedback-log namespace. */
const FEEDBACK_PRODUCT = "tabspack";

/*
 * Counted links, T-718 and ADR-050. A person who follows one of these links is
 * counted by event, source and time, and sent on to the TabsPack site with a
 * 302. Nothing else is stored: no address, no agent, no referrer. The counts go
 * under their own product id so the ops dashboard never shows a click as a
 * form submission.
 */
const DEMAND_PRODUCT = "tabspack-demand";
const GO_PREFIX = "/v1/go/";
const SITE = "https://palworks.github.io/tabspack/";
/**
 * The only events a link can name, and the page each one lands on. The pages
 * are directories because `scripts/gen-site.mjs` publishes `<slug>/index.html`;
 * `scripts/check-site.mjs` fails the build when a page here does not exist.
 */
export const GO_EVENTS = {
  founding: { kind: "founding-view", page: "founding/" },
  pay: { kind: "pay-click", page: "founding-thanks/" },
};
/** Where a link was placed. Anything else is counted as `other`, never as written. */
export const GO_SOURCES = ["ext", "site", "post"];

/**
 * Which counted link a path and query name, or null for an unknown event.
 * `verified` is whether the browser marked the navigation as a user's own,
 * through `Sec-Fetch-User: ?1`. Not every browser is known to send it, so an
 * unmarked click is kept in a bucket of its own (`-u`) rather than dropped.
 */
export function goTarget(event, src, verified) {
  const target = Object.hasOwn(GO_EVENTS, event) ? GO_EVENTS[event] : null;
  if (target === null) return null;
  const source = GO_SOURCES.includes(src) ? src : "other";
  return { kind: `${target.kind}-${source}${verified ? "" : "-u"}`, location: `${SITE}${target.page}` };
}

/**
 * The kind a delivered message is counted under. The Devices pane's subject is
 * composed in `src/core/support.ts`; a unit test builds that real subject and
 * checks it lands here, so a reworded label fails the build instead of quietly
 * counting every message as support.
 */
export function kindForSubject(subject) {
  return /^TabsPack \d+\.\d+\.\d+: Tabs on all my devices$/.test(subject) ? "sync-interest" : "support";
}

// Feedback counter for the PalWorks ops dashboard (added 2026-11-30). After a submission has
// been delivered, it writes one KV key naming the product, the kind and the time, never the
// message, a name or an address. Best-effort by design: with no binding it does nothing, a
// failed write is swallowed, and the write finishes after the response through waitUntil, so it
// can never change what the person submitting sees. Keys expire after 400 days.
function countFeedback(env, ctx, kind, product = FEEDBACK_PRODUCT) {
  try {
    if (!env || !env.FEEDBACK_LOG) return;
    const key = `${product}/${kind}/${new Date().toISOString()}/${crypto.randomUUID().slice(0, 8)}`;
    const write = env.FEEDBACK_LOG.put(key, "1", { expirationTtl: 400 * 86400 }).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(write);
  } catch {
    // never let the counter affect the reply
  }
}

export default {
  /** Daily: our feedback rows past a year are deleted even when no new answer arrives. */
  async scheduled(event, env, ctx) {
    const purging = purgeFeedback(env).catch((thrown) =>
      health(env, "feedback_purge", `the daily feedback purge failed (${errorName(thrown)})`),
    );
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(purging);
    await purging;
  },

  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return preflight();
    if (request.method === "GET" && new URL(request.url).pathname.startsWith(GO_PREFIX)) {
      return go(request, env, ctx);
    }
    if (request.method !== "POST") return refuse(405, "method");
    if (new URL(request.url).pathname === EVENTS_PATH) return events(request, env, ctx);
    if (new URL(request.url).pathname === UNINSTALL_PATH) return uninstallAnswer(request, env, ctx);
    if (new URL(request.url).pathname === UNINSTALL_OPENED_PATH) return uninstallOpened(request, env, ctx);
    // One path, so the root stays free for something a person can read and a
    // scanner walking the host finds nothing else to talk to.
    if (new URL(request.url).pathname !== ENDPOINT_PATH) return refuse(404, "no such endpoint");

    /*
     * A browser will send a cross-origin POST from an ordinary HTML form with
     * no preflight, but only as a form content type. Requiring JSON means any
     * call has been preflighted, which puts this endpoint behind the same
     * check as the extension's own request and removes drive-by form spam.
     */
    const type = request.headers.get("content-type") ?? "";
    if (!type.toLowerCase().includes("application/json")) return refuse(415, "content-type");

    // Refused on the declared size before anything is read, so a huge body
    // costs nothing but the headers.
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return refuse(413, "too long");

    let payload;
    let size;
    try {
      // Read once and measured, because a body sent without a length header
      // has not been checked yet.
      const raw = await readCapped(request, MAX_REQUEST_BYTES);
      if (raw === null) return refuse(413, "too long");
      size = raw.byteLength;
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return refuse(400, "not JSON");
    }

    /*
     * A field no interface shows and no person fills in. A bot that posts every
     * key it finds fills it, and says so about itself.
     */
    if (String(payload?.website ?? "") !== "") return accepted();

    /*
     * Two shapes. The 1.3 form sends subject, body, an optional reply address
     * and the honeypot. The T-725 form adds `v: 2` and `attachments`, and for
     * it a subject and a reply address are required (ADR-061). A 1.3 body
     * keeps its old size ceiling.
     */
    const v2 = payload?.v === 2 || payload?.attachments !== undefined;
    if (!v2 && size > MAX_BODY * 2) return refuse(413, "too long");

    const body = clamp(String(payload?.body ?? ""), MAX_BODY);
    if (body.trim().length < MIN_BODY) return refuse(400, "empty");

    const { subject, topic } = mailSubject(payload?.subject);
    const replyToRaw = header(clamp(String(payload?.replyTo ?? "").trim(), MAX_REPLY_TO));
    const replyTo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyToRaw) ? replyToRaw : "";
    if (v2 && topic === "") return refuse(400, "subject");
    if (v2 && replyTo === "") return refuse(400, "reply address");

    // Checked from the base64 alone, which is cheap: count, alphabet, size and
    // the type of the first bytes. Decoding and stripping wait for the caps.
    const plan = v2 ? inspectAttachments(payload.attachments) : { ok: true, files: [] };
    if (!plan.ok) return refuse(plan.status, plan.reason);

    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";

    /*
     * Three caps, checked cheapest first. Each is optional at runtime: a worker
     * deployed without the rate limit binding or without KV still works and
     * still sends, it is simply less defended. Failing open here is deliberate,
     * because a KV hiccup must not swallow a bug report.
     */
    if (await burstExceeded(env, ip)) return refuse(429, "slow down");
    const caps = await dailyExceeded(env, ip);
    if (caps !== null) {
      if (caps === "busy") alert(ctx, env, "support_cap", `the daily cap of ${GLOBAL_PER_DAY} support messages is used up`);
      return refuse(429, caps);
    }

    if (!env.RESEND_API_KEY) {
      alert(ctx, env, "mail_config", "RESEND_API_KEY is missing; support messages cannot be sent");
      return refuse(503, "not configured");
    }

    const attachments = finishAttachments(plan.files);
    if (attachments === null) return refuse(400, "attachment unreadable");

    let sent;
    try {
      sent = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.RESEND_API_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: FROM,
          to: [TO],
          subject,
          // Text only. Nothing a sender writes is ever interpreted as markup.
          text: body,
          ...(replyTo === "" ? {} : { reply_to: [replyTo] }),
          // Named by their sniffed type, never by the sender. Nothing is kept
          // here: the files exist in this request and in the email, nowhere else.
          ...(attachments.length === 0 ? {} : { attachments }),
        }),
      });
    } catch (thrown) {
      alert(ctx, env, "mail_failed", `Resend unreachable for a support message (${errorName(thrown)})`);
      return refuse(502, "upstream unreachable");
    }

    if (!sent.ok) {
      alert(ctx, env, "mail_failed", `Resend refused a support message: status ${sent.status}`);
      return refuse(sent.status === 429 ? 429 : 502, "upstream refused");
    }

    // Counted only once it actually went, so a failing upstream cannot use up
    // somebody's daily allowance. Outside the response path: the user waits for
    // the mail, not for the bookkeeping.
    ctx.waitUntil(countSent(env, ip));
    countFeedback(env, ctx, kindForSubject(topic));
    return accepted();
  },
};

/* Subject ---------------------------------------------------------------- */

/**
 * The subject as it goes into the inbox: control characters and line breaks
 * gone, so nothing a sender types can become a second header line, one
 * `[TabsPack]` in front, and `MAX_SUBJECT` characters at most. `topic` is the
 * cleaned subject without the prefix, which is what `kindForSubject` reads and
 * what must not be empty on the T-725 form.
 */
export function mailSubject(raw) {
  let topic = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  while (topic.startsWith(SUBJECT_PREFIX)) topic = topic.slice(SUBJECT_PREFIX.length).trim();
  topic = clamp(topic, MAX_SUBJECT);
  const subject = clamp(`${SUBJECT_PREFIX} ${topic || "Support"}`, MAX_SUBJECT).trim();
  return { subject, topic };
}

/* Attachments, T-725 ------------------------------------------------------ */

/** The type a file really is, by its first bytes. The same table as `src/core/attachments.ts`. */
export function sniff(head) {
  const at = (offset, bytes) => head.length >= offset + bytes.length && bytes.every((byte, index) => head[offset + index] === byte);
  const ascii = (text) => Array.from(text, (char) => char.charCodeAt(0));
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(0, ascii("RIFF")) && at(8, ascii("WEBP"))) return "image/webp";
  if (at(0, ascii("GIF87a")) || at(0, ascii("GIF89a"))) return "image/gif";
  if (at(4, ascii("ftyp"))) return "video/mp4";
  if (at(0, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  return null;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function decodedLength(data) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export function fromBase64(data) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function toBase64(bytes) {
  const SLICE = 0x8000;
  let binary = "";
  for (let start = 0; start < bytes.length; start += SLICE) {
    binary += String.fromCharCode(...bytes.subarray(start, start + SLICE));
  }
  return btoa(binary);
}

/**
 * Every check that needs no decoding: how many, well formed base64, the type
 * of the first bytes against the type declared, and the sizes, each and
 * together. A refusal names one reason; the extension falls back either way.
 */
export function inspectAttachments(list) {
  if (list === undefined) return { ok: true, files: [] };
  if (!Array.isArray(list)) return { ok: false, status: 400, reason: "attachments" };
  if (list.length > ATTACHMENT_LIMITS.maxFiles) return { ok: false, status: 413, reason: "too many attachments" };
  const files = [];
  let total = 0;
  for (const item of list) {
    const data = typeof item?.data === "string" ? item.data : "";
    if (data === "" || data.length % 4 !== 0 || !BASE64.test(data)) return { ok: false, status: 400, reason: "attachment encoding" };
    let mime;
    try {
      mime = sniff(fromBase64(data.slice(0, 24)));
    } catch {
      return { ok: false, status: 400, reason: "attachment encoding" };
    }
    if (mime === null) return { ok: false, status: 415, reason: "attachment type" };
    if (item.mime !== mime) return { ok: false, status: 415, reason: "attachment mismatch" };
    const size = decodedLength(data);
    const cap = mime.startsWith("video/") ? ATTACHMENT_LIMITS.videoBytes : ATTACHMENT_LIMITS.imageBytes;
    if (size > cap) return { ok: false, status: 413, reason: "attachment too large" };
    total += size;
    if (total > ATTACHMENT_LIMITS.totalBytes) return { ok: false, status: 413, reason: "attachments too large" };
    files.push({ mime, data });
  }
  return { ok: true, files };
}

/**
 * The attachments as Resend takes them. JPEG and PNG are decoded and stripped
 * of their metadata, then encoded again; WebP, GIF and video go through as
 * they came, which LIMITATIONS records. Null when a JPEG or PNG does not parse,
 * because sending one unstripped is the thing this exists to prevent.
 */
export function finishAttachments(files) {
  const out = [];
  for (const [index, file] of files.entries()) {
    let content = file.data;
    if (file.mime === "image/jpeg" || file.mime === "image/png") {
      let bytes;
      try {
        bytes = fromBase64(file.data);
      } catch {
        return null;
      }
      const stripped = file.mime === "image/jpeg" ? stripJpeg(bytes) : stripPng(bytes);
      if (stripped === null) return null;
      content = toBase64(stripped);
    }
    out.push({ filename: `attachment-${index + 1}.${ATTACHMENT_EXTENSIONS[file.mime]}`, content });
  }
  return out;
}

function concat(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * A JPEG without what can say where and with what it was taken. Segments are
 * walked from the start of image to the end of image: APP1 to APP15 are
 * dropped (EXIF with its GPS block, XMP, maker notes, Photoshop's IPTC) except
 * APP2, which holds the colour profile, and APP14, Adobe's colour transform,
 * because without those the picture shows the wrong colours. Comments go too.
 * Everything after the end of image goes, which is where some phones append a
 * second picture or a video. Null when the file does not walk cleanly.
 */
export function stripJpeg(bytes) {
  const n = bytes.length;
  if (n < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const parts = [bytes.subarray(0, 2)];
  let i = 2;
  while (i < n) {
    if (bytes[i] !== 0xff) return null;
    while (i < n && bytes[i] === 0xff) i += 1;
    if (i >= n) return null;
    const marker = bytes[i];
    i += 1;
    if (marker === 0xd9) {
      parts.push(Uint8Array.of(0xff, 0xd9));
      return concat(parts);
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(Uint8Array.of(0xff, marker));
      continue;
    }
    if (marker === 0x00 || marker === 0xd8 || i + 2 > n) return null;
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2 || i + length > n) return null;
    const drop = (marker >= 0xe1 && marker <= 0xef && marker !== 0xe2 && marker !== 0xee) || marker === 0xfe;
    if (!drop) parts.push(Uint8Array.of(0xff, marker), bytes.subarray(i, i + length));
    i += length;
    if (marker === 0xda) {
      // Entropy coded data runs to the next marker that is not a stuffed zero
      // or a restart, which is the next segment or the end of image.
      let j = i;
      while (j + 1 < n && !(bytes[j] === 0xff && bytes[j + 1] !== 0x00 && bytes[j + 1] !== 0xff && (bytes[j + 1] < 0xd0 || bytes[j + 1] > 0xd7))) j += 1;
      if (j + 1 >= n) return null;
      parts.push(bytes.subarray(i, j));
      i = j;
    }
  }
  return null;
}

/** Text, compressed text, international text, EXIF and the time of last change. */
export const PNG_DROPPED_CHUNKS = ["tEXt", "zTXt", "iTXt", "eXIf", "tIME"];

/**
 * A PNG without its text and EXIF chunks. Every other chunk is copied byte
 * for byte, CRC included, so the file stays valid, and nothing after IEND is
 * kept. Null when the chunks do not walk to IEND.
 */
export function stripPng(bytes) {
  const n = bytes.length;
  if (sniff(bytes) !== "image/png") return null;
  const parts = [bytes.subarray(0, 8)];
  let i = 8;
  let first = true;
  while (i + 12 <= n) {
    const length = ((bytes[i] << 24) >>> 0) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const end = i + 12 + length;
    if (end > n) return null;
    if (first && type !== "IHDR") return null;
    first = false;
    if (!PNG_DROPPED_CHUNKS.includes(type)) parts.push(bytes.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(parts);
  }
  return null;
}

/* Counted links ---------------------------------------------------------- */

/**
 * A followed link. The redirect never depends on the count: an unknown event is
 * the only refusal, and a rate limit or a KV failure still sends the person on.
 * The burst key is `go:<ip>`, so clicks can never use up the allowance a
 * support message needs.
 */
async function go(request, env, ctx) {
  const url = new URL(request.url);
  const verified = request.headers.get("sec-fetch-user") === "?1";
  const target = goTarget(url.pathname.slice(GO_PREFIX.length), url.searchParams.get("src") ?? "", verified);
  if (target === null) return refuse(404, "no such link");
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!(await burstExceeded(env, `go:${ip}`))) countFeedback(env, ctx, target.kind, DEMAND_PRODUCT);
  return new Response(null, {
    status: 302,
    headers: { location: target.location, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

/* Usage counts, T-728 and ADR-063 ----------------------------------------- */

/** The path `src/core/relay.ts` posts a batch to. */
const EVENTS_PATH = "/v1/events";

const BUCKETS = ["0", "1", "2-5", "6-20", "21-100", "100+"];
const TARGETS = ["same", "other"];
/**
 * The allow list, the same table as `EVENTS` in `src/core/analytics.ts`. A
 * unit test fails the build if the two differ. A batch that names anything
 * not here, an event, a property or a value, is refused whole.
 */
export const EVENT_SCHEMA = {
  installed: {},
  updated: {},
  daily_active: {},
  popup_opened: {},
  manager_opened: { page: ["sessions", "settings", "support", "about"] },
  session_saved: { from: ["popup", "manager"], tabs: BUCKETS },
  session_restored: { tabs: BUCKETS },
  export_done: { format: ["tabspack", "urls", "flatjson"], to: ["file", "clipboard"], tabs: BUCKETS },
  import_done: {
    format: ["tabspack", "urls", "markdown", "csv", "flat-json", "onetab", "netscape", "session-buddy-json", "tab-session-manager", "other"],
    tabs: BUCKETS,
  },
  sync_signin_started: {},
  sync_signed_in: {},
  device_approved: {},
  tabs_copied: { tabs: BUCKETS, target: TARGETS },
  tabs_moved: { tabs: BUCKETS, target: TARGETS },
  support_sent: { route: ["relay", "mail_client", "clipboard"] },
  settings_changed: {
    key: ["autosave_interval", "autosave_keep", "theme", "reset", "sleep_enabled", "sleep_after", "sleep_keep_awake", "sleep_groups", "sleep_pinned", "sleep_sites", "sort_mode", "sort_inside", "sort_pinned", "sort_groups_by_name", "sort_dupes"],
  },
  sleep_used: { via: ["popup", "command", "menu", "sessions"] },
  sleep_auto: { tabs: BUCKETS },
  sleep_toggled: { on: ["yes", "no"] },
  sort_used: { via: ["popup", "command", "menu"] },
  error_shown: {
    code: [
      "export_failed", "import_refused", "import_failed", "open_failed", "save_failed", "transfer_failed", "support_failed",
      "sync_offline", "sync_unexpected", "sync_unauthorized", "sync_bad_email", "sync_rate_limited", "sync_mail_unavailable",
      "sync_bad_request", "sync_invalid_code", "sync_device_cap", "sync_no_key", "sync_reauth_required", "sync_key_mismatch",
      "sync_not_your_device", "sync_stale_counter", "sync_too_large", "sync_account_quota", "sync_storage_unavailable",
      "sync_not_found", "sync_too_many_requests", "sync_same_device", "sync_permission", "other",
    ],
  },
};

/** A full batch of 50 events with every property is about 6 KB. Twice that is plenty. */
export const EVENT_LIMITS = { maxBytes: 12_000, maxEvents: 50 };
export const BATCH_KEYS = ["v", "id", "ver", "browser", "locale", "events"];
export const BROWSERS = ["chrome", "edge", "firefox", "other"];
export const POSTHOG_ENDPOINT = "https://us.i.posthog.com/batch/";
export const GA4_ENDPOINT = "https://www.google-analytics.com/mp/collect";
/** The Measurement Protocol takes at most 25 events per request. */
const GA4_MAX_EVENTS = 25;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const LOCALE = /^([a-z]{2,3}(-[A-Z]{2})?|other)$/;

const exactKeys = (value, allowed) =>
  value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => allowed.includes(key));

/**
 * The batch, checked field by field, or a refusal naming the first problem.
 * Nothing that is not on the list survives this: no unknown key at any level,
 * no value outside its list, no free text, so no address, title, host, email
 * or name can ride along in an extra field.
 */
export function validateBatch(payload) {
  if (!exactKeys(payload, BATCH_KEYS)) return { ok: false, reason: "unknown key" };
  if (payload.v !== 1) return { ok: false, reason: "version" };
  if (typeof payload.id !== "string" || !UUID.test(payload.id)) return { ok: false, reason: "id" };
  if (typeof payload.ver !== "string" || !VERSION.test(payload.ver)) return { ok: false, reason: "ver" };
  if (!BROWSERS.includes(payload.browser)) return { ok: false, reason: "browser" };
  if (typeof payload.locale !== "string" || !LOCALE.test(payload.locale)) return { ok: false, reason: "locale" };
  if (!Array.isArray(payload.events) || payload.events.length === 0 || payload.events.length > EVENT_LIMITS.maxEvents) {
    return { ok: false, reason: "events" };
  }
  const events = [];
  for (const event of payload.events) {
    if (!exactKeys(event, ["name", "props"])) return { ok: false, reason: "unknown key" };
    if (typeof event.name !== "string" || !Object.hasOwn(EVENT_SCHEMA, event.name)) return { ok: false, reason: "event" };
    const allowed = EVENT_SCHEMA[event.name];
    const props = event.props ?? {};
    if (!exactKeys(props, Object.keys(allowed))) return { ok: false, reason: "unknown key" };
    for (const [key, value] of Object.entries(props)) {
      if (!allowed[key].includes(value)) return { ok: false, reason: "value" };
    }
    events.push({ name: event.name, props: { ...props } });
  }
  return { ok: true, batch: { id: payload.id, ver: payload.ver, browser: payload.browser, locale: payload.locale, events } };
}

/**
 * PostHog's batch body. No person profile, no IP: `$ip` is never set and the
 * request comes from this worker, so PostHog sees Cloudflare's address, never
 * the person's, and GeoIP is turned off so it does not locate a data centre.
 */
export function posthogBody(batch, token, now = new Date()) {
  const timestamp = now.toISOString();
  return {
    api_key: token,
    batch: batch.events.map((event) => ({
      event: event.name,
      distinct_id: batch.id,
      timestamp,
      properties: {
        ...event.props,
        ext_version: batch.ver,
        browser: batch.browser,
        locale: batch.locale,
        $process_person_profile: false,
        $geoip_disable: true,
        $lib: "tabspack-relay",
      },
    })),
  };
}

/** Measurement Protocol bodies, 25 events each. `client_id` is the install id; no IP override is ever sent. */
export function ga4Bodies(batch) {
  const bodies = [];
  for (let start = 0; start < batch.events.length; start += GA4_MAX_EVENTS) {
    bodies.push({
      client_id: batch.id,
      non_personalized_ads: true,
      events: batch.events.slice(start, start + GA4_MAX_EVENTS).map((event) => ({
        name: event.name,
        params: { ...event.props, ext_version: batch.ver, browser: batch.browser, locale: batch.locale, engagement_time_msec: 1 },
      })),
    });
  }
  return bodies;
}

/**
 * The forward, after the answer. Each destination is optional: without its
 * secret it is skipped, and a failure at one does not stop the other. Nothing
 * is retried and nothing is stored.
 */
async function forwardEvents(env, batch) {
  const sends = [];
  if (env.POSTHOG_PROJECT_TOKEN) {
    sends.push(
      fetch(POSTHOG_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(posthogBody(batch, env.POSTHOG_PROJECT_TOKEN)),
      }),
    );
  }
  if (env.GA4_API_SECRET && env.GA4_MEASUREMENT_ID) {
    const url = `${GA4_ENDPOINT}?measurement_id=${encodeURIComponent(env.GA4_MEASUREMENT_ID)}&api_secret=${encodeURIComponent(env.GA4_API_SECRET)}`;
    for (const body of ga4Bodies(batch)) {
      sends.push(fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    }
  }
  const results = await Promise.allSettled(sends);
  const failed = results
    .map((r) => (r.status === "rejected" ? errorName(r.reason) : r.value && !r.value.ok ? `status ${r.value.status}` : ""))
    .filter(Boolean);
  if (failed.length > 0) await health(env, "events_forward", `usage counts not forwarded: ${failed.join(", ")}`);
}

/**
 * `POST /v1/events`. Answers 204 as soon as the batch is checked, then
 * forwards through `waitUntil`, so the extension never waits on PostHog or
 * Google. The sender's IP is read once, for the burst key, and goes no further.
 */
async function events(request, env, ctx) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) return refuse(415, "content-type");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > EVENT_LIMITS.maxBytes) return refuse(413, "too long");
  let payload;
  try {
    const raw = await readCapped(request, EVENT_LIMITS.maxBytes);
    if (raw === null) return refuse(413, "too long");
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return refuse(400, "not JSON");
  }
  const checked = validateBatch(payload);
  if (!checked.ok) return refuse(400, checked.reason);
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  // Its own binding and its own key, so counts can never use up a support message's allowance.
  if (await burstExceeded({ BURST: env.EVENTS_BURST }, `ev:${ip}`)) return refuse(429, "slow down");
  const forward = forwardEvents(env, checked.batch).catch(() => undefined);
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(Promise.all([forward, dailyPurge(env)]));
  return new Response(null, { status: 204, headers: { "cache-control": "no-store", ...cors() } });
}

/* Uninstall feedback, T-729 and ADR-064 ------------------------------------ */

/*
 * The browser opens palworks.github.io/tabspack/uninstall/ when TabsPack is
 * removed (`src/core/uninstall.ts`), and that page posts here.
 *
 * KEPT IN THE SHARED PALWORKS TABLE. Every answer is one row in the
 * `palworks-feedback` D1 database, table `feedback`, with product `tabspack`
 * and kind `uninstall`: the same table the other PalWorks form relays write
 * to (owner's design of 2026-12-04), so one query reads every product's
 * answers. No IP address is stored. Rows older than a year are deleted, ours
 * only, on the next answer.
 *
 * WHERE THE OPERATOR HEARS OF IT (owner, 2026-12-15: "I don't want to get
 * spammed with emails"). A short answer, a reason and at most
 * `FEEDBACK_LIMITS.chatChars` typed characters, is one message in Google Chat
 * (`GCHAT_WEBHOOK_URL`, threaded as `tabspack-uninstall`), at most
 * `chatPerDay` a day with one closing line when the day's room is used up.
 * Only a long note, or one with attachments, is an email to support@. Unlike
 * the 2026-12-04 relays nothing falls back from Chat to email: a short answer
 * Chat could not take is in the table, and a broken webhook cannot become a
 * flood of mail. The `delivered` column says which happened.
 *
 * PostHog gets one event, `uninstall_reason`, with the reason and the rough
 * details, never the words or the email. The page opening is counted too
 * (`/opened`), only when the address carries the install's usage id, which
 * means usage counts were on: ADR-063.
 */
const UNINSTALL_PATH = "/v1/feedback/uninstall";
const UNINSTALL_OPENED_PATH = "/v1/feedback/uninstall/opened";
const FEEDBACK_PRODUCT_ROW = "tabspack";
const CHAT_THREAD = "tabspack-uninstall";

/** The reasons the page offers, and how each reads in Chat. The page and a unit test use the same keys. */
export const UNINSTALL_REASONS = {
  restore_wrong: "Tabs did not come back as expected",
  sync_broken: "Sync did not work between browsers",
  hard_to_use: "Too hard to understand",
  other_manager: "Uses another tab manager",
  privacy: "Privacy worries",
  slow: "Slowed the browser",
  one_off: "Only needed it once",
  testing: "Reinstalling or testing",
  other: "Something else",
};
/** The same buckets as `src/core/uninstall.ts`, tied by a unit test. */
export const DAY_BUCKETS = ["0", "1", "2-7", "8-30", "31-90", "90+", "unknown"];
export const USE_BUCKETS = ["0", "1", "2-5", "6-20", "21-100", "100+"];
export const FEEDBACK_LIMITS = {
  maxBytes: 8_000,
  comment: 2_000,
  /** At most this many typed characters still count as short, so a Chat message. */
  chatChars: 500,
  chatPerDay: 50,
  mailPerDay: 30,
  rowsPerDay: 1_000,
  keepDays: 365,
  chatTimeoutMs: 4_000,
  mailTimeoutMs: 5_000,
};

/** The page's context, every field checked; anything malformed becomes empty, never refused. */
export function checkContext(raw) {
  const ctx = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const pick = (value, ok) => (typeof value === "string" && ok(value) ? value : "");
  return {
    v: pick(ctx.v, (value) => VERSION.test(value)),
    b: pick(ctx.b, (value) => BROWSERS.includes(value)),
    l: pick(ctx.l, (value) => LOCALE.test(value)),
    d: pick(ctx.d, (value) => DAY_BUCKETS.includes(value)),
    a: pick(ctx.a, (value) => USE_BUCKETS.includes(value)),
    s: pick(ctx.s, (value) => value === "on" || value === "off"),
    c: pick(ctx.c, (value) => UUID.test(value)),
  };
}

/** One answer, checked, or a refusal naming the problem. */
export function checkUninstall(payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, reason: "not an object" };
  const reason = typeof payload.reason === "string" && Object.hasOwn(UNINSTALL_REASONS, payload.reason) ? payload.reason : "";
  if (payload.reason !== undefined && payload.reason !== "" && reason === "") return { ok: false, reason: "reason" };
  const comment = clamp(
    String(payload.comment ?? "")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .trim(),
    FEEDBACK_LIMITS.comment,
  );
  if (reason === "" && comment === "") return { ok: false, reason: "empty" };
  const emailRaw = header(clamp(String(payload.email ?? "").trim(), MAX_REPLY_TO));
  if (emailRaw !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) return { ok: false, reason: "email" };
  return { ok: true, value: { reason: reason || "other", comment, email: emailRaw, ctx: checkContext(payload.ctx) } };
}

/** Where the operator hears of something: Chat for a short note, email for a long one or one with files. */
export function routeNotice({ text = "", attachments = 0 } = {}) {
  return attachments > 0 || text.length > FEEDBACK_LIMITS.chatChars ? "email" : "chat";
}

/**
 * Text that cannot mention anyone in Google Chat, which turns `<users/all>`
 * into a mention: every `<` becomes a look-alike, as the other PalWorks relays do.
 */
export function chatSafe(text) {
  return String(text)
    .replace(/</g, "‹")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Only a Google Chat incoming webhook is ever called, so a mistyped secret cannot post elsewhere. */
export function isChatWebhook(value) {
  return typeof value === "string" && /^https:\/\/chat\.googleapis\.com\/v1\/spaces\/[^\s]+$/.test(value);
}

/** The webhook with the thread key, replying in that thread or starting it. */
export function chatUrl(webhook, threadKey) {
  const url = new URL(webhook);
  url.searchParams.set("threadKey", threadKey);
  url.searchParams.set("messageReplyOption", "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
  return url.toString();
}

/** The details line, shared by Chat and email. */
function contextLine(ctx) {
  const parts = [ctx.v || "version ?", ctx.b || "browser ?", ctx.l || "language ?"];
  parts.push(`installed ${ctx.d || "?"} days`, `used ${ctx.a || "?"} days`, `sync ${ctx.s || "?"}`);
  if (ctx.c) parts.push("usage counts on");
  return parts.join(" · ");
}

/** The Chat text for one answer. Pure, for the tests. */
export function chatLine({ reason, comment, email, ctx }) {
  const lines = [`*TabsPack uninstall*: ${UNINSTALL_REASONS[reason] ?? reason}`, contextLine(ctx)];
  if (comment) lines.push(`"${chatSafe(comment)}"`);
  if (email) lines.push(`Reply to: ${chatSafe(email)}`);
  return lines.join("\n");
}

/** PostHog's body for an uninstall event. No typed words and no email, ever. */
export function uninstallEvent(name, ctx, extra, token, now = new Date()) {
  return {
    api_key: token,
    batch: [
      {
        event: name,
        distinct_id: ctx.c || crypto.randomUUID(),
        timestamp: now.toISOString(),
        properties: {
          ...extra,
          since_install: ctx.d || "unknown",
          days_used: ctx.a || "unknown",
          sync: ctx.s || "unknown",
          ext_version: ctx.v || "unknown",
          browser: ctx.b || "unknown",
          locale: ctx.l || "unknown",
          $process_person_profile: false,
          $geoip_disable: true,
          $lib: "tabspack-relay",
        },
      },
    ],
  };
}

/**
 * The body, read in chunks and abandoned as soon as it passes `max` bytes, so
 * a body sent without a length header, or with a false one, costs at most
 * `max` bytes of memory. Null when it is too long.
 */
export async function readCapped(request, max) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

async function readJson(request, maxBytes) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) return { error: refuse(415, "content-type") };
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return { error: refuse(413, "too long") };
  try {
    const raw = await readCapped(request, maxBytes);
    if (raw === null) return { error: refuse(413, "too long") };
    return { payload: JSON.parse(new TextDecoder().decode(raw)) };
  } catch {
    return { error: refuse(400, "not JSON") };
  }
}

/**
 * Today's rows of ours. With `way` ("chat" or "email"), only those told or
 * being told that way, up to and including the row `upTo`: each answer is kept
 * before anyone is told, so its place in the day is exact even when many
 * arrive at once, and D1 runs one statement at a time. Fails closed: without
 * D1, or when it throws, the count is Infinity and nothing more is let through.
 */
async function countToday(env, way, upTo) {
  if (!env.FEEDBACK_DB) return Infinity;
  try {
    const midnight = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
    let sql = "SELECT COUNT(*) AS n FROM feedback WHERE product = ? AND kind = 'uninstall' AND created_at >= ?";
    const args = [FEEDBACK_PRODUCT_ROW, midnight];
    if (way) {
      sql += " AND delivered IN (?, ?) AND rowid <= (SELECT rowid FROM feedback WHERE id = ?)";
      args.push(way, `pending:${way}`, upTo);
    }
    const row = await env.FEEDBACK_DB.prepare(sql).bind(...args).first();
    return Number(row?.n ?? Infinity);
  } catch {
    return Infinity;
  }
}

/** The way an answer would be told, before any cap: chat, email or none. */
function noticeWay(env, entry) {
  if (routeNotice({ text: entry.comment }) === "chat") return isChatWebhook(env.GCHAT_WEBHOOK_URL) ? "chat" : "none";
  return env.RESEND_API_KEY ? "email" : "none";
}

/**
 * Tells the operator, the quiet way when the answer is short, once the answer's
 * row `id` is kept with `pending:<way>`. Returns how: chat, email or none. Never throws.
 */
async function noticeUninstall(env, entry, ctx, way, id) {
  try {
    if (way === "chat") {
      // The place in the day counts this answer itself, so the 51st gets the closing line.
      const place = await countToday(env, "chat", id);
      if (place > FEEDBACK_LIMITS.chatPerDay + 1) return "none";
      const text =
        place === FEEDBACK_LIMITS.chatPerDay + 1
          ? `TabsPack uninstall: more answers today are in the feedback table only (the Chat room of ${FEEDBACK_LIMITS.chatPerDay} a day is used).`
          : chatLine(entry);
      const sent = await fetch(chatUrl(env.GCHAT_WEBHOOK_URL, CHAT_THREAD), {
        method: "POST",
        headers: { "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(FEEDBACK_LIMITS.chatTimeoutMs),
      });
      if (!sent.ok) alert(ctx, env, "chat_failed", `the uninstall Chat webhook answered status ${sent.status}`);
      return sent.ok ? "chat" : "none";
    }
    if (way !== "email") return "none";
    if ((await countToday(env, "email", id)) > FEEDBACK_LIMITS.mailPerDay) return "none";
    const label = UNINSTALL_REASONS[entry.reason] ?? entry.reason;
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: FROM,
        to: [TO],
        subject: clamp(`${SUBJECT_PREFIX} Uninstall feedback: ${label}`, MAX_SUBJECT),
        text: [`Reason: ${label}`, `Details: ${contextLine(entry.ctx)}`, "", entry.comment].join("\n"),
        ...(entry.email === "" ? {} : { reply_to: [entry.email] }),
      }),
      signal: AbortSignal.timeout(FEEDBACK_LIMITS.mailTimeoutMs),
    });
    if (!sent.ok) alert(ctx, env, "mail_failed", `Resend refused an uninstall email: status ${sent.status}`);
    return sent.ok ? "email" : "none";
  } catch (thrown) {
    alert(ctx, env, "notice_failed", `an uninstall notice failed (${errorName(thrown)})`);
    return "none";
  }
}

/** Deletes our feedback rows older than a year. Our rows only: the table is shared. */
export async function purgeFeedback(env, now = Date.now()) {
  if (!env.FEEDBACK_DB) return;
  await env.FEEDBACK_DB.prepare("DELETE FROM feedback WHERE product = ? AND created_at < ?")
    .bind(FEEDBACK_PRODUCT_ROW, new Date(now - FEEDBACK_LIMITS.keepDays * 86_400_000).toISOString())
    .run();
}

/**
 * The yearly feedback purge, once a UTC day, from the first usage-count batch
 * of the day: counts arrive all day, so feedback is never kept past a year
 * even when no answer arrives, without a cron (the account has none to spare).
 */
export async function dailyPurge(env, now = Date.now()) {
  if (!env.COUNTERS || !env.FEEDBACK_DB) return false;
  const key = `purge:${new Date(now).toISOString().slice(0, 10)}`;
  try {
    if (await env.COUNTERS.get(key)) return false;
    await env.COUNTERS.put(key, "1", { expirationTtl: 60 * 60 * 48 });
    await purgeFeedback(env, now);
    return true;
  } catch (thrown) {
    await health(env, "feedback_purge", `the daily feedback purge failed (${errorName(thrown)})`);
    return false;
  }
}

/* Health alerts ----------------------------------------------------------- */

/** One alert of a kind an hour at most, per isolate here and across isolates in KV. */
export const HEALTH_EVERY_MS = 3_600_000;
const healthSent = new Map();

/** The error's class, never its message. */
function errorName(thrown) {
  return thrown && typeof thrown.name === "string" ? thrown.name.slice(0, 40) : "Error";
}

/** Sends an alert after the response, through `waitUntil` when there is one. */
function alert(ctx, env, kind, detail) {
  const sending = health(env, kind, detail).catch(() => false);
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(sending);
  return sending;
}

/**
 * Tells the team in the "TP: System Health" Chat space that support mail,
 * usage counts or uninstall answers are failing. Never an address, email,
 * typed word or error message: only the kind, a fixed sentence and a status
 * or error class. Without the secret, or with one that is not a Chat webhook,
 * it does nothing.
 */
export async function health(env, kind, detail, now = Date.now()) {
  if (!isChatWebhook(env.HEALTH_WEBHOOK_URL)) return false;
  if (now - (healthSent.get(kind) ?? -Infinity) < HEALTH_EVERY_MS) return false;
  healthSent.set(kind, now);
  const key = `health:${kind}:${new Date(now).toISOString().slice(0, 13)}`;
  if (env.COUNTERS) {
    try {
      if (await env.COUNTERS.get(key)) return false;
    } catch {
      // KV down is no reason to stay quiet: the per-isolate guard still holds.
    }
  }
  let ok = false;
  try {
    const text = `*TabsPack relay*: ${kind}\n${chatSafe(detail)}\n${new Date(now).toISOString()}`;
    const sent = await fetch(chatUrl(env.HEALTH_WEBHOOK_URL, "tabspack-health"), {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(4000),
    });
    ok = sent.ok;
  } catch {
    ok = false;
  }
  if (!ok) {
    // A post that did not land must not silence this kind for an hour.
    healthSent.delete(kind);
    return false;
  }
  if (env.COUNTERS) await env.COUNTERS.put(key, "1", { expirationTtl: 7200 }).catch(() => undefined);
  return true;
}

/** Unit suite only: forget which alerts this isolate has sent. */
export function resetHealth() {
  healthSent.clear();
}

async function sendPosthog(env, body) {
  if (!env.POSTHOG_PROJECT_TOKEN) return;
  await fetch(POSTHOG_ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** `POST /v1/feedback/uninstall/opened`: the page opened. Counted only with a usage id. */
async function uninstallOpened(request, env, ctx) {
  const read = await readJson(request, 2_000);
  if (read.error) return read.error;
  const context = checkContext(read.payload?.ctx);
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (await burstExceeded({ BURST: env.EVENTS_BURST }, `fbo:${ip}`)) return refuse(429, "slow down");
  if (context.c && env.POSTHOG_PROJECT_TOKEN) {
    const send = sendPosthog(env, uninstallEvent("uninstall_page_opened", context, {}, env.POSTHOG_PROJECT_TOKEN)).catch(() => undefined);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(send);
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store", ...cors() } });
}

/** `POST /v1/feedback/uninstall`: one answer. */
async function uninstallAnswer(request, env, ctx) {
  const read = await readJson(request, FEEDBACK_LIMITS.maxBytes);
  if (read.error) return read.error;
  if (String(read.payload?.website ?? "") !== "") return accepted();
  const checked = checkUninstall(read.payload);
  if (!checked.ok) return refuse(400, checked.reason);
  const entry = checked.value;

  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (await burstExceeded(env, `fb:${ip}`)) return refuse(429, "slow down");
  if ((await countToday(env)) >= FEEDBACK_LIMITS.rowsPerDay) return refuse(429, "busy");

  // Kept first, marked with the way it is about to be told, so the daily rooms
  // count it before anyone is told; nothing is told about an answer not kept.
  const id = crypto.randomUUID();
  const way = noticeWay(env, entry);
  try {
    await env.FEEDBACK_DB.prepare(
      "INSERT INTO feedback (id, product, kind, created_at, category, message, reply_to, extra, delivered) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        id,
        FEEDBACK_PRODUCT_ROW,
        "uninstall",
        new Date().toISOString(),
        entry.reason,
        entry.comment,
        entry.email || null,
        JSON.stringify(entry.ctx),
        way === "none" ? "none" : `pending:${way}`,
      )
      .run();
  } catch (thrown) {
    alert(ctx, env, "feedback_store", `an uninstall answer was not kept in D1 (${errorName(thrown)})`);
    return refuse(503, "not stored");
  }
  if (way !== "none") {
    const delivered = await noticeUninstall(env, entry, ctx, way, id);
    try {
      await env.FEEDBACK_DB.prepare("UPDATE feedback SET delivered = ? WHERE id = ?").bind(delivered, id).run();
    } catch (thrown) {
      alert(ctx, env, "feedback_store", `an uninstall answer kept its pending mark (${errorName(thrown)})`);
    }
  }

  const after = Promise.allSettled([
    env.POSTHOG_PROJECT_TOKEN
      ? sendPosthog(
          env,
          uninstallEvent(
            "uninstall_reason",
            entry.ctx,
            { reason: entry.reason, has_comment: entry.comment !== "", has_email: entry.email !== "" },
            env.POSTHOG_PROJECT_TOKEN,
          ),
        )
      : Promise.resolve(),
    // Kept a year, then gone: typed words and addresses are not kept for ever. Our rows only.
    purgeFeedback(env),
  ]);
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(after);
  countFeedback(env, ctx, "uninstall");
  return accepted();
}

/* Caps ------------------------------------------------------------------- */

/**
 * The burst limit, from Cloudflare's own rate limiting binding, configured in
 * `wrangler.toml`. Per colo rather than global, which is the right shape for
 * this: it stops one machine hammering one data centre.
 *
 * It is also **approximate**. Measured against the deployed worker with the
 * limit set to 1, three requests got through before the fourth was refused,
 * because the counter is eventually consistent. It is a brake on a flood, not
 * a quota. The daily counters below are the real ceiling, and they are checked
 * after this one precisely because this one cannot be trusted to be exact.
 */
async function burstExceeded(env, ip) {
  if (!env.BURST?.limit) return false;
  try {
    const { success } = await env.BURST.limit({ key: ip });
    return !success;
  } catch {
    return false;
  }
}

/** The two daily counters, in KV. Absent KV means no daily cap, not a failure. */
async function dailyExceeded(env, ip) {
  if (!env.COUNTERS) return null;
  const day = new Date().toISOString().slice(0, 10);
  try {
    const [mine, all] = await Promise.all([
      env.COUNTERS.get(`ip:${day}:${ip}`),
      env.COUNTERS.get(`all:${day}`),
    ]);
    if (Number(mine ?? 0) >= PER_IP_PER_DAY) return "daily limit";
    if (Number(all ?? 0) >= GLOBAL_PER_DAY) return "busy";
    return null;
  } catch {
    return null;
  }
}

/**
 * Read, add one, write. Two sends in the same second can lose a count, which is
 * acceptable: these are a safety valve on a support inbox, not an audit log,
 * and a Durable Object for exactness would cost more than the thing it guards.
 */
async function countSent(env, ip) {
  if (!env.COUNTERS) return;
  const day = new Date().toISOString().slice(0, 10);
  // Two days, so a counter written just before midnight UTC still expires.
  const expirationTtl = 60 * 60 * 48;
  try {
    for (const key of [`ip:${day}:${ip}`, `all:${day}`]) {
      const now = Number((await env.COUNTERS.get(key)) ?? 0);
      await env.COUNTERS.put(key, String(now + 1), { expirationTtl });
    }
  } catch {
    // A counter that did not increment is not a reason to fail a sent message.
  }
}

/* Plumbing --------------------------------------------------------------- */

function clamp(value, max) {
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * A carriage return or newline in a value that becomes a mail header is how
 * header injection works. Resend takes JSON and escapes its own headers, so
 * this is a second line rather than the only one, which is how it should be.
 */
function header(value) {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function accepted() {
  return json({ ok: true }, 200);
}

/**
 * One shape for every refusal, with a short reason and nothing else. The
 * extension shows its own sentence and falls back to the mail client, so there
 * is nothing here worth tuning an attack against.
 */
function refuse(status, reason) {
  return json({ ok: false, reason }, status);
}

function json(value, status) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...cors(),
    },
  });
}

function preflight() {
  return new Response(null, { status: 204, headers: cors() });
}

/*
 * `*`, because an extension page's origin is its own id and there is no list to
 * write. Nothing here is protected by the origin: there is no session, no
 * cookie and nothing to read back, so a permissive CORS header grants an
 * attacker exactly what a curl command would have given them anyway.
 */
function cors() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
  };
}
