// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sort this window, the decisions without the browser: ADR-070.
 *
 * `planSort` answers the order a window's tabs should end in; it moves
 * nothing. The sort is stable, so equal keys keep their current order and
 * sorting twice changes nothing. Pinned tabs only ever sort among themselves,
 * and only when asked. Tab groups keep their place and are sorted inside,
 * unless groups are to be ordered by name, when they come first, by title, and
 * the ungrouped tabs after them.
 *
 * The site of a tab comes from our own rule rather than a public suffix list
 * (no new dependency, AGENTS.md hard rule 6): the last two labels of the host,
 * or three where the second last is a common second-level label under a
 * country (`bbc.co.uk`, `abc.net.au`), or one more under a shared hosting
 * suffix (`someone.github.io`). A wrong guess only changes an order; it never
 * loses a tab. The never-sleep list never uses this rule (ADR-068).
 */
import { dedupeKey, domainOf } from "./filters.js";

export type SortMode = "site" | "title" | "custom";

/** A tab narrowed to what sorting reads. `groupId` is -1 for no group. */
export interface SortTab {
  id: number;
  index: number;
  url: string;
  title: string;
  pinned: boolean;
  groupId: number;
  active: boolean;
  audible: boolean;
  cookieStoreId?: string;
}

export interface SortOptions {
  mode: SortMode;
  /** Keep my site order only: also sort the tabs inside each site. */
  insideSite: boolean;
  sortPinned: boolean;
  /** Order groups by title. Needs the titles, read with `tabGroups`. */
  groupsByName: boolean;
  groupTitles: ReadonlyMap<number, string> | null;
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);
/** Hosting where each customer is a site of their own one level down. */
export const SHARED_HOSTS = [
  "github.io",
  "gitlab.io",
  "netlify.app",
  "vercel.app",
  "pages.dev",
  "web.app",
  "firebaseapp.com",
  "blogspot.com",
  "herokuapp.com",
] as const;

function isIp(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** The site a host belongs to, for grouping only. */
export function siteOfHost(host: string): string {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "" || isIp(name) || !name.includes(".")) return name;
  const labels = name.split(".");
  const shared = SHARED_HOSTS.find((suffix) => name === suffix || name.endsWith(`.${suffix}`));
  if (shared) {
    const keep = shared.split(".").length + 1;
    return labels.slice(-keep).join(".");
  }
  const last = labels[labels.length - 1] ?? "";
  const second = labels[labels.length - 2] ?? "";
  if (labels.length >= 3 && last.length === 2 && SECOND_LEVEL.has(second)) return labels.slice(-3).join(".");
  return labels.slice(-2).join(".");
}

/** 0 for web pages, 1 for local files, 2 for everything else, which keeps its order after them. */
function kindOf(url: string): number {
  if (/^https?:/i.test(url)) return 0;
  if (/^file:/i.test(url)) return 1;
  return 2;
}

/** The site key of a tab's address: the site for web pages, `file:` for local files, empty for the rest. */
export function siteOf(url: string): string {
  const kind = kindOf(url);
  if (kind === 1) return "file:";
  if (kind === 2) return "";
  return siteOfHost(domainOf(url));
}

/** Host, then path, query and fragment, as the second part of a by-site key. */
function restOf(url: string): string {
  try {
    const parsed = new URL(url);
    // Subdomains read from the site outwards, so mail.google.com and drive.google.com stay near each other under google.com.
    const host = parsed.hostname.toLowerCase().split(".").reverse().join(".");
    return `${host}${parsed.pathname}${parsed.search}${parsed.hash}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

const compareText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });

/** Sorts one run of tabs, stably. */
function sortRun(tabs: readonly SortTab[], options: SortOptions): SortTab[] {
  if (options.mode === "title") {
    return [...tabs].sort((a, b) => kindOf(a.url) - kindOf(b.url) || (kindOf(a.url) === 2 ? 0 : compareText(a.title || a.url, b.title || b.url)));
  }
  if (options.mode === "site") {
    return [...tabs].sort((a, b) => {
      const kind = kindOf(a.url) - kindOf(b.url);
      if (kind !== 0 || kindOf(a.url) === 2) return kind;
      return compareText(siteOf(a.url), siteOf(b.url)) || compareText(restOf(a.url), restOf(b.url));
    });
  }
  // Keep my site order: each site where it first appears, left to right.
  const first = new Map<string, number>();
  tabs.forEach((tab, at) => {
    const site = kindOf(tab.url) === 2 ? `\u0000${at}` : siteOf(tab.url);
    if (!first.has(site)) first.set(site, at);
  });
  const positionOf = (tab: SortTab, at: number): number => first.get(kindOf(tab.url) === 2 ? `\u0000${at}` : siteOf(tab.url)) ?? at;
  const indexed = tabs.map((tab, at) => ({ tab, at, site: positionOf(tab, at) }));
  indexed.sort((a, b) => {
    const kind = kindOf(a.tab.url) - kindOf(b.tab.url);
    if (kind !== 0) return kind;
    if (a.site !== b.site) return a.site - b.site;
    if (options.insideSite && kindOf(a.tab.url) !== 2) return compareText(restOf(a.tab.url), restOf(b.tab.url));
    return a.at - b.at;
  });
  return indexed.map((entry) => entry.tab);
}

/** A group's title for ordering; untitled groups after titled ones, in their current order. */
function titleOf(groupId: number, options: SortOptions): string {
  return options.groupTitles?.get(groupId)?.trim() ?? "";
}

/**
 * The order this window's tabs should end in, as ids. Tabs are taken in their
 * current order whatever order they are given in.
 */
export function planSort(input: readonly SortTab[], options: SortOptions): number[] {
  const tabs = [...input].sort((a, b) => a.index - b.index);
  const pinned = tabs.filter((tab) => tab.pinned);
  const rest = tabs.filter((tab) => !tab.pinned);
  const out: SortTab[] = options.sortPinned ? sortRun(pinned, options) : [...pinned];

  if (options.groupsByName && options.groupTitles) {
    const groupIds: number[] = [];
    for (const tab of rest) if (tab.groupId >= 0 && !groupIds.includes(tab.groupId)) groupIds.push(tab.groupId);
    const ordered = groupIds
      .map((id, at) => ({ id, at, title: titleOf(id, options) }))
      .sort((a, b) => (a.title === "") !== (b.title === "") ? (a.title === "" ? 1 : -1) : compareText(a.title, b.title) || a.at - b.at);
    for (const { id } of ordered) out.push(...sortRun(rest.filter((tab) => tab.groupId === id), options));
    out.push(...sortRun(rest.filter((tab) => tab.groupId < 0), options));
    return out.map((tab) => tab.id);
  }

  // Groups keep their place: each group, and each run of ungrouped tabs between them, sorted where it is.
  let run: SortTab[] = [];
  let runGroup: number | null = null;
  const flush = (): void => {
    if (run.length > 0) out.push(...sortRun(run, options));
    run = [];
  };
  for (const tab of rest) {
    const group = tab.groupId >= 0 ? tab.groupId : -1;
    if (runGroup !== null && group !== runGroup) flush();
    runGroup = group;
    run.push(tab);
  }
  flush();
  return out.map((tab) => tab.id);
}

/** Whether an address carries a user name or password, which `dedupeKey` leaves out. */
function hasCredentials(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.username !== "" || parsed.password !== "";
  } catch {
    return false;
  }
}

/**
 * The duplicates to close, given the tabs in their new order. Only web pages
 * and local files; never a tab in front, pinned, playing sound, carrying a
 * password in its address, or in a Firefox container other than the default.
 * Of the copies of one address, the left-most stays; if a protected copy
 * exists, it stays instead and the others close.
 */
export function duplicatesToClose(ordered: readonly SortTab[]): number[] {
  const groups = new Map<string, SortTab[]>();
  for (const tab of ordered) {
    if (kindOf(tab.url) === 2 || hasCredentials(tab.url)) continue;
    if (tab.cookieStoreId && tab.cookieStoreId !== "firefox-default") continue;
    const key = dedupeKey(tab.url);
    const list = groups.get(key) ?? [];
    list.push(tab);
    groups.set(key, list);
  }
  const close: number[] = [];
  for (const copies of groups.values()) {
    if (copies.length < 2) continue;
    const protectedOnes = copies.filter((tab) => tab.active || tab.pinned || tab.audible);
    const keep = protectedOnes.length > 0 ? new Set(protectedOnes.map((tab) => tab.id)) : new Set([copies[0]!.id]);
    for (const tab of copies) if (!keep.has(tab.id)) close.push(tab.id);
  }
  return close;
}
