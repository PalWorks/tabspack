// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Words for sync, shared by the popup's Other devices section and the
 * manager's Devices pane, task T-719. Every sentence comes from `_locales`;
 * times are the browser's own locale formatting, never English spelled here.
 */
import type { CachedDevice, SyncProblem } from "../../core/sync/state.js";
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

export function deviceName(device: CachedDevice): string {
  return device.label?.name || t("syncUnnamedDevice");
}

/** "Chrome on Linux", or the browser alone when the platform said nothing. */
export function browserOnOs(browser: string, os: string): string {
  if (browser && os) return t("syncBrowserOnOs", browser, os);
  return browser || os;
}

/** The second line of a device row: what it is, and how fresh. */
export function deviceMeta(device: CachedDevice, now = Date.now()): string {
  const parts: string[] = [];
  const what = device.label ? browserOnOs(device.label.browser, device.label.os) : "";
  if (what) parts.push(what);
  parts.push(device.updatedAt ? t("syncUpdatedAgo", ago(device.updatedAt, now)) : t("syncNeverUpdated"));
  return parts.join(" · ");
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
 */
export function wireCodeInput(input: HTMLInputElement, changed: (ready: boolean) => void, complete: () => void): void {
  let was = 0;
  input.addEventListener("input", () => {
    const digits = input.value.replace(/\D/g, "").slice(0, 6);
    if (input.value !== digits) input.value = digits;
    changed(digits.length === 6);
    if (digits.length === 6 && was < 6) complete();
    was = digits.length;
  });
}

export interface JoinRequestView {
  joinId: string;
  number: string;
}

/**
 * One banner per browser waiting to join, with the number it should be
 * showing: Approve is the primary action, Not me the other. The same banner in
 * the popup and in the Devices pane.
 */
export function renderJoinRequests(
  container: HTMLElement,
  requests: JoinRequestView[],
  act: (request: JoinRequestView, approve: boolean, button: HTMLButtonElement) => void,
): void {
  container.replaceChildren();
  container.hidden = requests.length === 0;
  for (const request of requests) {
    const banner = el("div", { class: "sync-request", attrs: { role: "group", "aria-labelledby": `sync-request-${request.joinId}` } });
    const words = el("div", { class: "sync-request-words" });
    words.appendChild(el("p", { class: "sync-request-title", text: t("syncRequestTitle"), attrs: { id: `sync-request-${request.joinId}` } }));
    words.appendChild(el("p", { class: "sync-request-hint", text: t("syncRequestHint") }));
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
