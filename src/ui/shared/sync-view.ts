// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Words for sync, shared by the popup's Other devices section and the
 * manager's Settings and Sessions pages, task T-719. Every sentence comes from `_locales`;
 * times are the browser's own locale formatting, never English spelled here.
 */
import type { SyncProblem } from "../../core/sync/state.js";
import type { SyncError } from "../../core/sync/transport.js";
import { el } from "./dom.js";
import { t } from "./i18n.js";

/** "5 minutes ago", "yesterday", in the reader's language. */
export function ago(when: number, now = Date.now()): string {
  const seconds = Math.round((when - now) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(0, "second");
  if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), "hour");
  return format.format(Math.round(seconds / 86_400), "day");
}

/** A time of day, or a date and time when it was not today. */
export function clock(when: number, now = Date.now()): string {
  const date = new Date(when);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * One sentence per error, each carrying its next step: docs/SYNC.md section 6.
 * `fetchedAt` turns offline into "the list as of".
 */
export function errorText(error: SyncError | SyncProblem, fetchedAt: number | null = null): string {
  switch (error.code) {
    case "offline":
      return fetchedAt ? t("syncErrOffline", clock(fetchedAt)) : t("syncErrOfflineAction");
    case "unauthorized":
      return t("syncErrUnauthorized");
    case "device_cap":
      return t("syncErrDeviceCap");
    case "too_large":
      return t("syncErrTooLarge", String("tabs" in error && error.tabs !== undefined ? error.tabs : ""));
    case "too_many_requests":
      return t("syncErrTooManyRequests");
    case "key_mismatch":
    case "no_key":
      return t("syncErrKeyMismatch");
    case "rate_limited":
      return t("syncErrRateLimited", String(error.retryAfter ?? 60));
    case "mail_unavailable":
      return t("syncErrMailUnavailable");
    case "bad_email":
      return t("syncErrBadEmail");
    case "invalid_code":
      return t("syncErrInvalidCode");
    case "account_quota":
      return t("syncErrAccountQuota");
    case "reauth_required":
      return t("syncErrReauth");
    case "not_found":
      return t("syncErrNotFound");
    default:
      return t("syncErrServer");
  }
}

/**
 * A code field that takes the six digits however they arrive: typed, pasted
 * with spaces or dashes, or filled in by the browser from the email. It keeps
 * only the digits, and calls `complete` once when the sixth one lands, so
 * nobody has to press Sign in.
 *
 * Setting `value` from script fires no input event, so a page that empties the
 * field (after a wrong code) calls the returned `clear`, or the next six
 * digits pasted in would never count as complete.
 */
export function wireCodeInput(
  input: HTMLInputElement,
  changed: (ready: boolean) => void,
  complete: () => void,
): { clear(): void } {
  let was = 0;
  input.addEventListener("input", () => {
    const digits = input.value.replace(/\D/g, "").slice(0, 6);
    if (input.value !== digits) input.value = digits;
    changed(digits.length === 6);
    if (digits.length === 6 && was < 6) complete();
    was = digits.length;
  });
  return {
    clear() {
      input.value = "";
      was = 0;
    },
  };
}

/**
 * Approve and Not me answer one join request: while either is under way, both
 * buttons are disabled and a second press of either does nothing. The buttons
 * come back however the answer ends, and a throw is `failed`, never silence.
 * True when `work` ran.
 */
export function joinAnswerGuard(): (
  joinId: string,
  buttons: { disabled: boolean }[],
  work: () => Promise<void>,
  failed: () => void,
) => Promise<boolean> {
  const answering = new Set<string>();
  return async (joinId, buttons, work, failed) => {
    if (answering.has(joinId)) return false;
    answering.add(joinId);
    for (const button of buttons) button.disabled = true;
    try {
      await work();
    } catch {
      failed();
    } finally {
      answering.delete(joinId);
      for (const button of buttons) button.disabled = false;
    }
    return true;
  };
}

export interface JoinRequestView {
  joinId: string;
  number: string;
}

/**
 * One banner per browser waiting to join, with the number it should be
 * showing: Approve is the primary action, Not me the other. The same banner in
 * the popup and on Settings; the popup's is the compact one of T-727, which
 * puts the number in its one line ("Approve if it shows 05"). The request
 * carries no browser or system name, because the server is not allowed to
 * know them (docs/SYNC.md section 7), so neither banner can say which browser.
 */
export function renderJoinRequests(
  container: HTMLElement,
  requests: JoinRequestView[],
  act: (request: JoinRequestView, approve: boolean, button: HTMLButtonElement) => void,
  options: { compact?: boolean } = {},
): void {
  container.replaceChildren();
  container.hidden = requests.length === 0;
  for (const request of requests) {
    const banner = el("div", { class: options.compact ? "sync-request compact" : "sync-request", attrs: { role: "group", "aria-labelledby": `sync-request-${request.joinId}` } });
    const words = el("div", { class: "sync-request-words" });
    words.appendChild(el("p", { class: "sync-request-title", text: t(options.compact ? "popupRequestTitle" : "syncRequestTitle"), attrs: { id: `sync-request-${request.joinId}` } }));
    words.appendChild(el("p", { class: "sync-request-hint", text: options.compact ? t("popupRequestHint", request.number) : t("syncRequestHint") }));
    const number = el("p", {
      class: "sync-number sync-request-number",
      text: request.number,
      attrs: { role: "img", "aria-label": t("syncJoinNumberLabel", request.number) },
    });
    const buttons = el("div", { class: "sync-request-actions" });
    const approve = el("button", { class: "btn btn-primary", text: t("syncRequestApprove"), attrs: { type: "button" } });
    const deny = el("button", { class: "btn btn-secondary", text: t("syncRequestDeny"), attrs: { type: "button" } });
    approve.addEventListener("click", () => act(request, true, approve));
    deny.addEventListener("click", () => act(request, false, deny));
    buttons.append(approve, deny);
    banner.append(number, words, buttons);
    container.appendChild(banner);
  }
}

/** Paints the waiting screen of a joining browser: the number, and where it stands. */
export function joinWords(again: boolean): { title: string; lead: string } {
  return again
    ? { title: t("syncJoinTitleAgain"), lead: t("syncJoinLeadAgain") }
    : { title: t("syncJoinTitle"), lead: t("syncJoinLead") };
}

/* A tab row on another device: icon, and when it was opened and last used ----- */

/** The host name a person recognises, without "www.". */
export function hostOf(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host || url;
  } catch {
    return url;
  }
}

/** A full local date and time, for tooltips. */
function longTime(when: number): string {
  return new Date(when).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export interface TabTimes {
  /** The muted line under the title. */
  line: string;
  /** The exact local time it was last used, shown beside the line on wide screens. */
  lastUsedAt: string;
  /** Every time in full, for the row's tooltip. */
  title: string;
}

/**
 * "Opened 10:42 · open 3 days · last used 2 hours ago", or "Open at least 3
 * days · ..." when TabsPack only saw the tab already open (ADR-055). Empty
 * when the record carries neither time, which older records and other
 * formats do not.
 */
export function tabTimes(
  tab: { openedAt?: number; openedAtExact?: boolean; lastAccessed: number | null },
  formatDuration: (ms: number) => string,
  now = Date.now(),
): TabTimes {
  const parts: string[] = [];
  const titles: string[] = [];
  if (tab.openedAt !== undefined && tab.openedAt <= now) {
    const duration = formatDuration(now - tab.openedAt);
    if (tab.openedAtExact === false) {
      parts.push(t("syncTabOpenAtLeast", duration));
      titles.push(t("syncTabSeenSinceTitle", longTime(tab.openedAt)));
    } else {
      parts.push(t("syncTabOpened", clock(tab.openedAt, now)), t("syncTabOpenFor", duration));
      titles.push(t("syncTabOpenedTitle", longTime(tab.openedAt)));
    }
  }
  let lastUsedAt = "";
  if (tab.lastAccessed !== null) {
    parts.push(t(parts.length === 0 ? "syncTabLastUsedFirst" : "syncTabLastUsed", ago(tab.lastAccessed, now)));
    titles.push(t("syncTabLastUsedTitle", longTime(tab.lastAccessed)));
    lastUsedAt = t("syncTabExactTime", clock(tab.lastAccessed, now));
  }
  return { line: parts.join(" · "), lastUsedAt, title: titles.join("\n") };
}

/** The meta line as an element: the times, then the exact last-used time for wide screens. */
export function tabTimesLine(times: TabTimes, className: string): HTMLElement {
  const line = el("span", { class: className, text: times.line });
  if (times.lastUsedAt) line.appendChild(el("span", { class: `${className}-exact`, text: ` ${times.lastUsedAt}` }));
  return line;
}

/*
 * Icons. Only ever from the browser's own local favicon cache, through an
 * address inside the extension (ADR-055), never from the web. Where there is
 * no cache, or the cache only has its generic globe for a page, a letter on a
 * tinted circle stands in: a column of identical globes says nothing.
 */
let globe: Promise<Uint8ClampedArray | null> | null = null;

function pixels(src: string): Promise<Uint8ClampedArray | null> {
  return new Promise((resolve) => {
    const image = new Image(16, 16);
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 16;
        canvas.height = 16;
        const context = canvas.getContext("2d");
        if (!context) return resolve(null);
        context.drawImage(image, 0, 0, 16, 16);
        resolve(context.getImageData(0, 0, 16, 16).data);
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function same(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A 16px icon for a tab: the letter at once, replaced by the cached icon if
 * the browser has a real one. `faviconUrl` is the adapter's, null on Firefox.
 * `letters` replaces the host's first letter, for the Sessions page's title
 * initials (T-722).
 */
export function tabAvatar(url: string, faviconUrl: (pageUrl: string) => string | null, letters?: string): HTMLElement {
  const host = hostOf(url);
  const letter = letters ?? (host.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
  const avatar = el("span", { class: "tab-avatar", text: letter, attrs: { "aria-hidden": "true" } });
  const src = /^https?:/.test(url) ? faviconUrl(url) : null;
  if (!src) return avatar;
  // A page no browser has an icon for, so the answer is the generic one.
  globe ??= pixels(faviconUrl("about:blank") ?? "");
  void Promise.all([pixels(src), globe]).then(([icon, generic]) => {
    if (!icon || (generic && same(icon, generic))) return;
    const image = el("img", { class: "tab-avatar-img", attrs: { src, width: "16", height: "16", alt: "" } });
    avatar.replaceChildren(image);
    avatar.classList.add("has-icon");
  });
  return avatar;
}
