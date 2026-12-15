// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The page the browser opens when TabsPack is removed, T-729 and ADR-064.
 *
 * Every browser we ship to lets an extension name one address to open after it
 * is removed. TabsPack names its own site's uninstall page, which asks why in
 * one tap. The address carries rough details only, each a bucket rather than a
 * number, so the answer can be read beside how long the install lived:
 *
 *   v  the version             b  the browser family     l  the interface language
 *   d  days since install      a  days TabsPack was used s  whether sync was on
 *   c  the anonymous usage id, only while usage counts are on and allowed
 *
 * `c` is the same random id the usage counts already carry (ADR-063), so the
 * reason sits on that install's own timeline in PostHog. With counts off there
 * is no `c` and nothing joins the answer to anything. No tab, address, title,
 * email or sync account ever goes into the address.
 *
 * "Days used" counts days a TabsPack page was opened (the popup or the
 * manager), kept in local storage and nowhere else until the address is set.
 */
import type { BrowserAdapter } from "./adapter/types.js";
import { ANALYTICS_KEY, analyticsOn, browserFamily, cleanLocale, cleanVersion } from "./analytics.js";

/** The site page. `scripts/check-site.mjs` fails the build if it is missing. */
export const UNINSTALL_PAGE = "https://palworks.github.io/tabspack/uninstall/";
/** Local only: the day of install and the days a TabsPack page was opened. */
export const USAGE_KEY = "usageDays";
/** Chrome refused uninstall addresses over 255 characters before version 125; this stays far below. */
export const UNINSTALL_URL_MAX = 255;

export const DAY_BUCKETS = ["0", "1", "2-7", "8-30", "31-90", "90+", "unknown"] as const;
export const USE_BUCKETS = ["0", "1", "2-5", "6-20", "21-100", "100+"] as const;

export interface UsageDays {
  /** `YYYY-MM-DD`, the UTC day of install. Absent for installs from before T-729. */
  installed?: string;
  /** Distinct UTC days a TabsPack page was opened. */
  days?: number;
  /** The last of those days, so one day is counted once. */
  last?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ANALYTICS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whole days between an install day and now, as a bucket. */
export function sinceBucket(installed: string | undefined, now: Date): (typeof DAY_BUCKETS)[number] {
  if (!installed || !DAY.test(installed)) return "unknown";
  const days = Math.floor((Date.parse(now.toISOString().slice(0, 10)) - Date.parse(installed)) / 86_400_000);
  if (!Number.isFinite(days) || days < 0) return "unknown";
  if (days === 0) return "0";
  if (days === 1) return "1";
  if (days <= 7) return "2-7";
  if (days <= 30) return "8-30";
  if (days <= 90) return "31-90";
  return "90+";
}

/** A count of days used, as a bucket. */
export function useBucket(days: number | undefined): (typeof USE_BUCKETS)[number] {
  const n = typeof days === "number" && Number.isFinite(days) ? Math.max(0, Math.floor(days)) : 0;
  if (n === 0) return "0";
  if (n === 1) return "1";
  if (n <= 5) return "2-5";
  if (n <= 20) return "6-20";
  if (n <= 100) return "21-100";
  return "100+";
}

export interface UninstallFacts {
  version: string;
  browser: string;
  locale: string;
  usage: UsageDays;
  sync: boolean;
  /** The usage id, or empty when counts are off. */
  analyticsId: string;
  now: Date;
}

/** The address, built from checked values only. Pure, for the tests. */
export function uninstallUrl(facts: UninstallFacts): string {
  const query = new URLSearchParams({
    v: cleanVersion(facts.version),
    b: browserFamily(facts.browser),
    l: cleanLocale(facts.locale),
    d: sinceBucket(facts.usage.installed, facts.now),
    a: useBucket(facts.usage.days),
    s: facts.sync ? "on" : "off",
  });
  if (ANALYTICS_ID.test(facts.analyticsId)) query.set("c", facts.analyticsId);
  const url = `${UNINSTALL_PAGE}?${query.toString()}`;
  // Every value is bounded, so this cannot happen; if it did, the page still opens.
  return url.length > UNINSTALL_URL_MAX ? UNINSTALL_PAGE : url;
}

async function readUsage(adapter: BrowserAdapter): Promise<UsageDays> {
  const stored = await adapter.storageGet({ [USAGE_KEY]: {} as UsageDays });
  const raw = stored[USAGE_KEY];
  return raw && typeof raw === "object" ? (raw as UsageDays) : {};
}

/** Notes the day of install. Called once, on the browser's install event. */
export async function noteInstall(adapter: BrowserAdapter, now = new Date()): Promise<void> {
  const usage = await readUsage(adapter);
  if (usage.installed) return;
  await adapter.storageSet({ [USAGE_KEY]: { ...usage, installed: now.toISOString().slice(0, 10) } });
}

/** Notes a day a TabsPack page was opened. Never throws; at most one write a day. */
export async function noteUse(adapter: BrowserAdapter, now = new Date()): Promise<void> {
  try {
    const usage = await readUsage(adapter);
    const day = now.toISOString().slice(0, 10);
    if (usage.last === day) return;
    await adapter.storageSet({ [USAGE_KEY]: { ...usage, days: (usage.days ?? 0) + 1, last: day } });
  } catch {
    // A day not counted is not worth an error anyone sees.
  }
}

/** The storage keys whose change can change the address. */
export function affectsUninstallUrl(keys: string[], syncKeys: readonly string[]): boolean {
  return keys.some((key) => key === USAGE_KEY || key === ANALYTICS_KEY || syncKeys.includes(key));
}

/** Reads what the address needs and hands it to the browser. */
export async function refreshUninstallUrl(adapter: BrowserAdapter, syncOn: () => Promise<boolean>, now = new Date()): Promise<string> {
  const [platform, usage, sync, counting] = await Promise.all([
    adapter.platform().catch(() => null),
    readUsage(adapter),
    syncOn().catch(() => false),
    analyticsOn(adapter).catch(() => false),
  ]);
  let analyticsId = "";
  if (counting) {
    const stored = await adapter.storageGet({ [ANALYTICS_KEY]: {} as { id?: string } });
    const id = (stored[ANALYTICS_KEY] as { id?: string } | undefined)?.id;
    analyticsId = typeof id === "string" ? id : "";
  }
  const url = uninstallUrl({
    version: platform?.extensionVersion ?? "",
    browser: platform?.browser ?? "",
    locale: adapter.uiLocale(),
    usage,
    sync,
    analyticsId,
    now,
  });
  await adapter.setUninstallUrl(url);
  return url;
}
