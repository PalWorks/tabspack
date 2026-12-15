// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sending a support message from inside TabsPack, task T-715.
 *
 * This is one of the two files in the extension that may make a network
 * request (the other is the sync transport), confined so that the claim stays
 * checkable: the
 * `no-network` rule in `scripts/lint.mjs` still fails the build on a `fetch`
 * anywhere else in `src/`.
 *
 * Why it exists. The first version handed every support message to the user's
 * own mail client and made no request at all. That is still the fallback and it
 * is still what happens if anything here goes wrong, but it assumes a mail
 * client is configured, and for a large share of people none is: the Send
 * button opened nothing and the report was lost. ADR-039.
 *
 * Why it is a relay rather than a direct send. Sending mail directly needs an
 * API key, and a key inside a published extension is a public key: anyone can
 * unzip the package, read it, and send mail as `@palworks.ai`. The key
 * therefore lives on a Cloudflare Worker, in `server/support-worker/`, and the
 * extension knows only an address. Nothing secret ships.
 *
 * Three things hold the promise together, and none of them is a good intention:
 *
 *   1. **The address is asked for, not assumed.** `RELAY_ORIGIN` is an optional
 *      host permission, so a default install has no host access at all and the
 *      browser asks the first time Send is pressed. Declining is a supported
 *      answer: the mail client route is still there.
 *   2. **What is sent is what is on screen.** The payload is the composed
 *      message from `core/support.ts` and the files the person attached
 *      themselves (T-725, ADR-061), and nothing else. No identifier, no
 *      counter, no tab.
 *   3. **A failure loses nothing.** Every outcome other than `sent` is a signal
 *      to fall back, never a dead end.
 *
 * Since T-728 (ADR-063) the same origin also takes anonymous usage counts at
 * `/v1/events`, built and checked in `core/analytics.ts`. That path asks for
 * no host permission: see `sendEvents`.
 */

/**
 * Where the relay lives. This exact string appears in three other places, and
 * `scripts/lint.mjs` fails the build if they ever disagree: the
 * `optional_host_permissions` entry in both manifests, and the route in
 * `server/support-worker/wrangler.toml`. One address written four times is
 * three chances to ship a Send button that reaches nothing.
 */
import type { BrowserAdapter } from "./adapter/types.js";
import type { EventBatch } from "./analytics.js";
import {
  SNIFF_BYTES,
  checkAttachments,
  toBase64,
  type AttachmentCheck,
  type AttachmentMime,
} from "./attachments.js";
import {
  SUPPORT_ADDRESS,
  composeSupportMessage,
  draftProblems,
  mailtoUrl,
  type ComposedMessage,
  type SupportContext,
  type SupportDraft,
  type SupportProblem,
} from "./support.js";

export const RELAY_ORIGIN = "https://tabspack-support.palworks.ai";
/*
 * Not `support.palworks.ai`, which looks like the obvious name and is already
 * a live worker belonging to another product on the same domain. Deploying
 * over it would have taken that product down, and until someone noticed, every
 * TabsPack support message would have been posted to a stranger's endpoint.
 * Found by making one request to it before deploying anything.
 */

/** The match pattern the browser is asked to grant. */
export const RELAY_PERMISSION = `${RELAY_ORIGIN}/*`;

/** The only path the worker answers on. */
export const RELAY_ENDPOINT = `${RELAY_ORIGIN}/v1/support`;

/**
 * Long enough for a slow connection, short enough that a hung request does not
 * sit on a disabled Send button. A relay that has not answered in this time is
 * treated as unreachable and the mail client takes over, which is the right
 * answer either way: the user gets their message out.
 */
export const RELAY_TIMEOUT_MS = 15_000;

/**
 * A message with attachments takes longer to upload than a paragraph does, so
 * the timeout grows with the body: the base above, plus one second for every
 * `RELAY_BYTES_PER_SECOND` sent, never more than `RELAY_TIMEOUT_MAX_MS`. The
 * rate is a slow uplink, about 1 Mbit/s, so a full 25 MB of attachments on an
 * ordinary connection finishes well inside the cap, and a dead connection
 * still gives up in minutes rather than never.
 */
export const RELAY_BYTES_PER_SECOND = 128 * 1024;
export const RELAY_TIMEOUT_MAX_MS = 300_000;

export function relayTimeoutFor(bytes: number): number {
  const extra = Math.ceil((Math.max(0, bytes) / RELAY_BYTES_PER_SECOND) * 1000);
  return Math.min(RELAY_TIMEOUT_MAX_MS, RELAY_TIMEOUT_MS + extra);
}

/** One attachment on the wire: the sniffed type and the bytes in base64. ADR-061. */
export interface RelayAttachment {
  mime: AttachmentMime;
  data: string;
}

export interface RelayPayload {
  subject: string;
  body: string;
  /** Empty when the user did not give one, which only the 1.3 form allowed. */
  replyTo: string;
  /**
   * Present on the T-725 form, even when empty, and it is what marks the
   * payload as the new one: the relay then requires a subject and a reply
   * address. Absent, the payload is the 1.3 shape the relay still accepts.
   */
  attachments?: RelayAttachment[];
}

/**
 * What happened, in terms the interface can act on rather than HTTP terms.
 *
 * Only `sent` means the message arrived. Everything else means fall back, and
 * they are kept apart only because `busy` deserves a different sentence: it is
 * us, not them, and it will work later.
 */
export type RelayOutcome = "sent" | "busy" | "refused" | "unreachable";

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export interface RelayOptions {
  /** Injected by the tests. The extension uses the page's own `fetch`. */
  fetch?: Fetcher;
  timeoutMs?: number;
}

/**
 * The body of the request, split out so a test can assert on exactly what
 * leaves without having to intercept a request to do it.
 *
 * `website` is a honeypot: no interface shows it and no person fills it in, so
 * the worker treats a filled one as a bot. It is sent empty and always present,
 * because a field that appears only sometimes is a signal of its own.
 */
export function relayBody(payload: RelayPayload): Record<string, unknown> {
  const base = {
    subject: payload.subject,
    body: payload.body,
    replyTo: payload.replyTo.trim(),
    website: "",
  };
  if (payload.attachments === undefined) return base;
  return { ...base, v: 2, attachments: payload.attachments.map(({ mime, data }) => ({ mime, data })) };
}

/**
 * Whether the answer came from the relay. The worker replies `{"ok":true}` and
 * nothing else does by accident. A body that cannot be read or parsed is not an
 * acknowledgement: the caller falls back, which costs a duplicate at worst and
 * never a message the user believes was delivered.
 */
async function acknowledged(response: Response): Promise<boolean> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

export async function sendViaRelay(payload: RelayPayload, options: RelayOptions = {}): Promise<RelayOutcome> {
  const send = options.fetch ?? (globalThis.fetch.bind(globalThis) as Fetcher);
  const body = JSON.stringify(relayBody(payload));
  const controller = new AbortController();
  // The body is ASCII apart from what the person typed, so its length in
  // characters is close enough to its size in bytes for a timeout.
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? relayTimeoutFor(body.length));

  try {
    const response = await send(RELAY_ENDPOINT, {
      method: "POST",
      // JSON rather than a form body, so the request is preflighted and the
      // endpoint cannot be reached by a drive-by HTML form on some other site.
      headers: { "content-type": "application/json" },
      body,
      // Nothing about the user travels with this request beyond what is in the
      // body they read on screen.
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: controller.signal,
    });

    /*
     * `response.ok` is not enough, and the reason is not hypothetical: the
     * first host chosen for this was already answering, for a different
     * product. A captive portal, a corporate proxy, a parked domain and a
     * misrouted hostname can all answer 200 with a page. Reporting "sent" for
     * any of them would lose the message and tell the user it arrived, which
     * is the single worst thing this function can do. Only our own worker's
     * answer counts.
     */
    if (response.ok) return (await acknowledged(response)) ? "sent" : "refused";
    // 429 is a cap being hit, ours or theirs, and it is temporary by
    // construction. 503 is the worker saying it is not configured to send.
    if (response.status === 429 || response.status === 503) return "busy";
    return "refused";
  } catch {
    // Offline, DNS gone, blocked by a proxy, or the timeout above fired. From
    // here they are the same thing: it did not arrive, so use the mail client.
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

/* Anonymous usage counts, T-728 and ADR-063 ------------------------------ */

/**
 * The second path on the same relay. Same origin, same file, so the lint rule
 * that names this file and this origin still holds as written. No host
 * permission is asked for: the relay answers CORS for any origin, so a plain
 * request from an extension page or the background works without one, and
 * no install warning or prompt changes.
 */
export const EVENTS_ENDPOINT = `${RELAY_ORIGIN}/v1/events`;

/** Counts are never worth a long wait. */
export const EVENTS_TIMEOUT_MS = 10_000;

/**
 * Posts one batch built by `core/analytics.ts`. True only on the relay's 204.
 * Any other answer, a timeout or no network at all is false, and the caller
 * drops the batch: there is no retry, by design.
 */
export async function sendEvents(batch: EventBatch, options: RelayOptions = {}): Promise<boolean> {
  const send = options.fetch ?? (globalThis.fetch.bind(globalThis) as Fetcher);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? EVENTS_TIMEOUT_MS);
  try {
    const response = await send(EVENTS_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(batch),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: controller.signal,
    });
    return response.status === 204;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/* The Support page's one call, T-725 ------------------------------------- */

export interface SupportRequest {
  subject: string;
  message: string;
  /** Required. ADR-061. */
  email: string;
  includeDiagnostics: boolean;
  /**
   * The files the person attached. `mime` is what the browser reported and is
   * ignored: the type is sniffed from `bytes`, so a PNG renamed `.jpg` is sent
   * as a PNG and an SVG renamed `.png` is refused.
   */
  attachments: { name: string; mime?: string; bytes: Uint8Array }[];
}

/** Why the message went by the mail client or the clipboard instead of the relay. */
export type SupportFallbackReason = "denied" | "busy" | "refused" | "unreachable";

/**
 * Every way `sendSupport` can end. The page has a sentence for each and none
 * of them is a throw.
 *
 * - `sent`: the relay acknowledged it, attachments included.
 * - `mail_client`: handed to the person's mail client. That route cannot carry
 *   files, so `attachmentsLeftOut` says how many were not included.
 * - `clipboard`: the mail client could not take it (too long for a `mailto:`,
 *   or no mail client), so the text is on the clipboard, addressed, and the
 *   page tells the person to paste it into their email.
 * - `invalid`: nothing was sent and nothing was asked for. `problems` names the
 *   fields to fix, in form order; `attachments` has one answer per file.
 * - `failed`: the relay, the mail client and the clipboard all failed. The
 *   draft is still on screen; the person can try again or write to
 *   `SUPPORT_ADDRESS` themselves.
 */
export type SupportResult =
  | { outcome: "sent" }
  | { outcome: "mail_client"; why: SupportFallbackReason; attachmentsLeftOut: number }
  | { outcome: "clipboard"; why: SupportFallbackReason; because: "too_long" | "no_mail_app"; attachmentsLeftOut: number }
  | { outcome: "invalid"; problems: SupportProblem[]; attachments: AttachmentCheck[] }
  | { outcome: "failed"; why: SupportFallbackReason };

export interface SupportSendOptions extends RelayOptions {
  /** Where the diagnostics come from. Read from the adapter and settings when absent. */
  context?: Omit<SupportContext, "recoverSuspended" | "unloadRestored">;
}

/** What Firefox's data consent prompt is told this message carries. ADR-048. */
function dataCarried(request: SupportRequest): string[] {
  return [
    "personalCommunications",
    "personallyIdentifyingInfo",
    ...(request.includeDiagnostics ? ["technicalAndInteraction"] : []),
  ];
}

export function supportDraftOf(request: SupportRequest): SupportDraft {
  return {
    subject: request.subject,
    message: request.message,
    replyTo: request.email,
    includeContext: request.includeDiagnostics,
  };
}

/**
 * Sends a support message the way the Support page does: checks it, asks for
 * the relay's origin, posts it, and falls back to the mail client and then the
 * clipboard for every outcome that is not `sent`.
 *
 * **Call it directly inside the click on Send, with nothing awaited before
 * it.** Chromium honours a permission request only inside the gesture that
 * caused it, and the request here is made before this function's first await,
 * which keeps it inside that gesture exactly as the form did before. Checking
 * the draft is synchronous and comes first, so an invalid draft asks for
 * nothing and sends nothing.
 */
export async function sendSupport(
  adapter: BrowserAdapter,
  request: SupportRequest,
  options: SupportSendOptions = {},
): Promise<SupportResult> {
  const draft = supportDraftOf(request);
  const problems = draftProblems(draft);
  const checks = checkAttachments(
    request.attachments.map((file) => ({ name: file.name, size: file.bytes.length, head: file.bytes.subarray(0, SNIFF_BYTES) })),
  );
  if (checks.some((check) => !check.ok)) problems.push("attachments");
  if (problems.length > 0) return { outcome: "invalid", problems, attachments: checks };

  // Before any await: see above.
  const permitted = adapter.requestOrigins([RELAY_PERMISSION], dataCarried(request)).catch(() => false);

  const context = await supportContext(adapter, options);
  const composed = composeSupportMessage(draft, context);
  const leftOut = request.attachments.length;

  if (!(await permitted)) return await fallBack(adapter, composed, "denied", leftOut);

  const attachments: RelayAttachment[] = request.attachments.map((file, index) => ({
    mime: (checks[index] as Extract<AttachmentCheck, { ok: true }>).mime,
    data: toBase64(file.bytes),
  }));
  const outcome = await sendViaRelay(
    { subject: composed.subject, body: composed.body, replyTo: request.email.trim(), attachments },
    options,
  );
  if (outcome === "sent") return { outcome: "sent" };
  return await fallBack(adapter, composed, outcome, leftOut);
}

async function supportContext(adapter: BrowserAdapter, options: SupportSendOptions): Promise<SupportContext> {
  // Opening asleep and recovering a suspender's address are always on since
  // ADR-058, so the diagnostics say so without reading settings.
  const always = { recoverSuspended: true, unloadRestored: true };
  if (options.context) return { ...options.context, ...always };
  const [platform, tabGroups] = await Promise.all([
    adapter.platform().catch(() => null),
    adapter.hasPermissions(["tabGroups"]).catch(() => false),
  ]);
  return {
    extensionVersion: platform?.extensionVersion ?? "",
    browser: platform?.browser ?? "",
    browserVersion: platform?.browserVersion ?? "",
    os: platform?.os ?? "",
    tabGroups,
    ...always,
  };
}

/** The text a person pastes into their own email when no route could send it. */
export function clipboardText(composed: ComposedMessage): string {
  return `To: ${SUPPORT_ADDRESS}\nSubject: ${composed.subject}\n\n${composed.body}`;
}

async function fallBack(
  adapter: BrowserAdapter,
  composed: ComposedMessage,
  why: SupportFallbackReason,
  attachmentsLeftOut: number,
): Promise<SupportResult> {
  const url = mailtoUrl(SUPPORT_ADDRESS, composed);
  let because: "too_long" | "no_mail_app" = "too_long";
  if (url !== null) {
    try {
      await adapter.openExternal(url);
      return { outcome: "mail_client", why, attachmentsLeftOut };
    } catch {
      because = "no_mail_app";
    }
  }
  try {
    await adapter.copyText(clipboardText(composed));
    return { outcome: "clipboard", why, because, attachmentsLeftOut };
  } catch {
    return { outcome: "failed", why };
  }
}
