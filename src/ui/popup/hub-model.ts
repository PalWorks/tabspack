// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The popup's sync status line, task T-727, decided without a browser or a
 * translation so the rules are unit tested in node. The popup supplies the
 * words. One line under the account: where sync stands, honestly, and how
 * many devices the account has.
 */

import { judgeUrl } from "../../core/urls.js";

/**
 * Whether another device's tab belongs in the popup's list. Only pages this
 * browser can open: a blank tab, a browser page or an extension page could only
 * answer "could not open" when clicked (live check, 2026-12-15).
 */
export function worthListing(url: string): boolean {
  return url.trim().toLowerCase() !== "about:blank" && judgeUrl(url, { fileAccess: true }).openable;
}

/** What the popup knows when it paints: from storage first, then after the refresh. */
export interface HubInput {
  status: "signed_out" | "needs_key" | "no_permission" | "ready";
  /** The list is being fetched right now. */
  refreshing: boolean;
  /** The refresh failed with this code, or the state carries it from the last background run. */
  error: string | null;
  /** When the device list was last fetched, and this browser last uploaded. */
  fetchedAt: number | null;
  lastUploadAt: number | null;
  /** Devices on the account, this one included. */
  devices: number;
}

export type HubLine =
  | { kind: "off"; dot: "off" }
  | { kind: "joining"; dot: "busy" }
  | { kind: "paused"; dot: "warn" }
  | { kind: "syncing"; dot: "busy"; devices: number }
  | { kind: "offline"; dot: "off"; at: number | null }
  | { kind: "problem"; dot: "warn" }
  | { kind: "synced"; dot: "ok"; at: number | null; devices: number };

export function hubLine(input: HubInput): HubLine {
  switch (input.status) {
    case "signed_out":
      return { kind: "off", dot: "off" };
    case "needs_key":
      return { kind: "joining", dot: "busy" };
    case "no_permission":
      return { kind: "paused", dot: "warn" };
    default:
      break;
  }
  const at = latest(input.fetchedAt, input.lastUploadAt);
  if (input.refreshing) return { kind: "syncing", dot: "busy", devices: input.devices };
  if (input.error === "offline") return { kind: "offline", dot: "off", at };
  if (input.error) return { kind: "problem", dot: "warn" };
  return { kind: "synced", dot: "ok", at, devices: input.devices };
}

function latest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** The letter in the account's circle: the email's first letter or digit, upper case. */
export function initialOf(email: string): string {
  const found = email.match(/[\p{L}\p{N}]/u)?.[0];
  return found ? found.toLocaleUpperCase() : "?";
}

/** Tabs shown under a device before "Show all", like the browser's own history menu. */
export const FIRST_TABS = 4;
