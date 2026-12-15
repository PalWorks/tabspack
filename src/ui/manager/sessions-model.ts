// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Sessions page's data, as pure functions: task T-722, ADR-056.
 *
 * Everything here is decided without a browser or a translation, so the rules
 * that make the page trustworthy are unit tested in node: which windows and
 * tabs this browser has and in what order (the same order `collectSession`
 * reads them, so a position means the same window to `transferTabs`), the
 * opened time and how long a tab has been open, what counts as asleep, how
 * devices group under a computer, which tabs repeat, and how a Shift-click
 * range is drawn. The page supplies the words.
 */
import type { RawWindow } from "../../core/adapter/types.js";
import { tabUrl } from "../../core/collect.js";
import { dedupeKey } from "../../core/filters.js";
import type { OpenedMap } from "../../core/opened.js";
import { unsuspend, unsuspendSession } from "../../core/unsuspend.js";
import type { Session, SessionTab, SessionWindow } from "../../types/session.js";

/** One tab as a row shows it, wherever it lives. */
export interface TabView {
  /**
   * What a choice holds on to, unique on the page: `deviceId|id:<tabId>` for
   * this browser's tabs, which keeps naming the same tab wherever it moves, and
   * `deviceId|w:t|url` for another device's, so a position that comes to hold a
   * different page is a different key. See `tabKey` and `reconcileChosen`.
   */
  key: string;
  deviceId: string;
  /** Positions in that device's own capture: what `transferTabs` takes. */
  w: number;
  t: number;
  /** The address as the device holds it, a suspender's page included: what choosing and closing match on. */
  url: string;
  /**
   * The page the tab stands for: `url`, or for a tab parked by a suspender the
   * address `unsuspend.ts` recovers (ADR-023). What the row shows, what its
   * icon is looked up by, and what opening, copying, saving and exporting use.
   */
  realUrl: string;
  /** Parked on a suspender's page. */
  parked: boolean;
  title: string;
  pinned: boolean;
  /** Discarded by the browser, or parked on a suspender's page. */
  asleep: boolean;
  /** Epoch milliseconds, absent when unknown. Unknown is not a value: DOMAIN rule 7. */
  openedAt?: number;
  openedAtExact?: boolean;
  /** The live tab, on this browser only. */
  tabId?: number;
}

export interface WindowView {
  deviceId: string;
  w: number;
  focused: boolean;
  /** The live window, on this browser only. */
  windowId?: number;
  tabs: TabView[];
}

/**
 * A tab's choice key. Never a bare position: when a tab closes elsewhere the
 * tabs after it shift up, and a key by position alone would quietly hand the
 * choice to the neighbour, so the next Move, Save, Export or Copy would act on
 * a tab nobody chose.
 */
export function tabKey(deviceId: string, w: number, t: number, url: string, tabId?: number): string {
  return tabId !== undefined ? `${deviceId}|id:${tabId}` : `${deviceId}|${w}:${t}|${url}`;
}

/**
 * Chosen keys after the list is read again. A key still on the page stays. A
 * key by position whose place now holds another page follows its page when
 * that page appears exactly once in the same window of the same device;
 * otherwise it is dropped, never moved to a different tab. A key by tab id
 * either still names its tab or is dropped.
 */
export function reconcileChosen(chosen: ReadonlySet<string>, windows: WindowView[]): { chosen: Set<string>; dropped: number } {
  const present = new Map<string, TabView>();
  for (const win of windows) for (const tab of win.tabs) present.set(tab.key, tab);
  const next = new Set<string>();
  let dropped = 0;
  for (const key of chosen) {
    if (present.has(key)) {
      next.add(key);
      continue;
    }
    const parsed = /^([^|]*)\|(\d+):(\d+)\|(.*)$/s.exec(key);
    const found = parsed
      ? windows
          .filter((win) => win.deviceId === parsed[1] && win.w === Number(parsed[2]))
          .flatMap((win) => win.tabs)
          .filter((tab) => tab.url === parsed[4])
      : [];
    const only = found.length === 1 ? found[0] : undefined;
    if (only && !next.has(only.key)) next.add(only.key);
    else dropped += 1;
  }
  return { chosen: next, dropped };
}

/** A suspender's page counts as asleep: the page it stands for is not loaded. */
export function isAsleep(tab: { url: string; discarded?: boolean }): boolean {
  return tab.discarded === true || unsuspend(tab.url) !== null;
}

/**
 * The page a tab stands for, and whether a suspender parked it: the address
 * `unsuspend` recovers, else the address itself, and the title the wrapper
 * kept when the tab's own title is only the suspender's.
 */
export function realAddress(url: string, title = ""): { realUrl: string; parked: boolean; title: string } {
  const found = unsuspend(url, title);
  if (!found) return { realUrl: url, parked: false, title };
  return { realUrl: found.url, parked: true, title: found.title ?? title };
}

/** Every parked tab of a session as the page it stands for, for opening, saving and exporting. */
export function recovered(session: Session): Session {
  return unsuspendSession(session).session;
}

/**
 * This browser's windows, read once from `getWindows(true)`, filtered exactly
 * as `collectSession` filters them: normal windows only, private ones only when
 * the export settings include them, and tabs with no address left out. Keeping
 * the same rules is what makes window 2 here the window `transferTabs` means.
 */
export function localWindows(
  raw: RawWindow[],
  opened: OpenedMap,
  options: { deviceId: string; includeIncognito: boolean },
): WindowView[] {
  const out: WindowView[] = [];
  for (const win of raw) {
    const type = win.type ?? "normal";
    if (type === "popup" || type === "app") continue;
    if (win.incognito === true && !options.includeIncognito) continue;
    const tabs = [...(win.tabs ?? [])].sort((a, b) => a.index - b.index).filter((tab) => tabUrl(tab) !== "");
    if (tabs.length === 0) continue;
    const w = out.length;
    out.push({
      deviceId: options.deviceId,
      w,
      focused: win.focused === true,
      ...(win.id !== undefined ? { windowId: win.id } : {}),
      tabs: tabs.map((tab, t) => {
        const url = tabUrl(tab);
        const note = tab.id !== undefined ? opened[String(tab.id)] : undefined;
        const real = realAddress(url, tab.title ?? "");
        return {
          key: tabKey(options.deviceId, w, t, url, tab.id),
          deviceId: options.deviceId,
          w,
          t,
          url,
          realUrl: real.realUrl,
          parked: real.parked,
          title: real.title,
          pinned: tab.pinned === true,
          asleep: isAsleep({ url, discarded: tab.discarded === true }),
          ...(note ? { openedAt: note.at, openedAtExact: note.exact } : {}),
          ...(tab.id !== undefined ? { tabId: tab.id } : {}),
        };
      }),
    });
  }
  return out;
}

/** A session, from a file, a snapshot or another device's record, as rows. */
export function sessionWindows(session: Session, deviceId: string): WindowView[] {
  return session.windows.map((win, w) => ({
    deviceId,
    w,
    focused: win.focused,
    tabs: win.tabs.map((tab, t) => tabOfSession(tab, deviceId, w, t)),
  }));
}

function tabOfSession(tab: SessionTab, deviceId: string, w: number, t: number): TabView {
  const real = realAddress(tab.url, tab.title);
  return {
    key: tabKey(deviceId, w, t, tab.url),
    deviceId,
    w,
    t,
    url: tab.url,
    realUrl: real.realUrl,
    parked: real.parked,
    title: real.title,
    pinned: tab.pinned,
    asleep: isAsleep(tab),
    ...(tab.openedAt !== undefined ? { openedAt: tab.openedAt } : {}),
    ...(tab.openedAtExact !== undefined ? { openedAtExact: tab.openedAtExact } : {}),
  };
}

/**
 * Rows back into a session, one window per source window, in the order given.
 * Used for Save, Export and Open on a choice that may span devices.
 */
export function sessionOfViews(groups: { tabs: TabView[] }[], now: number, name?: string): Session {
  const windows: SessionWindow[] = [];
  for (const group of groups) {
    if (group.tabs.length === 0) continue;
    windows.push({
      key: `w${windows.length + 1}`,
      focused: windows.length === 0,
      incognito: false,
      type: "normal",
      groups: [],
      tabs: group.tabs.map((tab, index) => ({
        index,
        url: tab.url,
        title: tab.title,
        pinned: tab.pinned,
        active: index === 0,
        muted: false,
        discarded: false,
        openerIndex: null,
        cookieStoreId: null,
        lastAccessed: null,
        ...(tab.openedAt !== undefined ? { openedAt: tab.openedAt, openedAtExact: tab.openedAtExact !== false } : {}),
      })),
    });
  }
  return { windows, source: {}, capturedAt: now, ...(name ? { name } : {}) };
}

/** Chosen keys grouped by the window they sit in, in screen order. */
export function groupChosen(windows: WindowView[], chosen: ReadonlySet<string>): { window: WindowView; tabs: TabView[] }[] {
  const out: { window: WindowView; tabs: TabView[] }[] = [];
  for (const win of windows) {
    const tabs = win.tabs.filter((tab) => chosen.has(tab.key));
    if (tabs.length > 0) out.push({ window: win, tabs });
  }
  return out;
}

/* Time ------------------------------------------------------------------------ */

/**
 * `06-Dec, 14:30` on a wide screen, `06-Dec 14:30` on a phone: day, short
 * month in the reader's language, and a 24 hour time. No day name, no year.
 */
export function openedClock(when: number, options: { short?: boolean; locale?: string } = {}): string {
  const date = new Date(when);
  const day = String(date.getDate()).padStart(2, "0");
  const month = date.toLocaleString(options.locale, { month: "short" }).replace(/\.$/, "");
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return options.short ? `${day}-${month} ${time}` : `${day}-${month}, ${time}`;
}

/**
 * How long open, as parts the page turns into `12m`, `3h 10m`, `8d` or `2w`.
 * Minutes under an hour, hours and minutes under a day, days under two weeks,
 * weeks after that.
 */
export type DurationParts =
  | { unit: "m"; m: number }
  | { unit: "h"; h: number; m: number }
  | { unit: "d"; d: number }
  | { unit: "w"; w: number };

export function durationParts(ms: number): DurationParts {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return { unit: "m", m: minutes };
  if (minutes < 24 * 60) return { unit: "h", h: Math.floor(minutes / 60), m: minutes % 60 };
  const days = Math.floor(minutes / 1440);
  if (days < 14) return { unit: "d", d: days };
  return { unit: "w", w: Math.floor(days / 7) };
}

/** The oldest known opening in a window, or null when no tab says. */
export function oldestOpened(tabs: { openedAt?: number }[]): number | null {
  let oldest: number | null = null;
  for (const tab of tabs) {
    if (tab.openedAt === undefined) continue;
    if (oldest === null || tab.openedAt < oldest) oldest = tab.openedAt;
  }
  return oldest;
}

/* Icons ----------------------------------------------------------------------- */

export function hostOf(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host || url;
  } catch {
    return url;
  }
}

/**
 * What a site icon falls back to: the initials of the title's first two words,
 * else the first letter of the host. `RL` for "Recipe: lentil soup", `M` for a
 * page titled "Inbox" on mail.example.com. Words are runs of letters, so
 * punctuation and digits never make an initial: "(32) WhatsApp" is one word.
 */
export function initialsOf(title: string, url: string): string {
  const words = title.split(/[^\p{L}]+/u).filter(Boolean);
  if (words.length > 1) return `${firstChar(words[0] as string)}${firstChar(words[1] as string)}`.toUpperCase();
  const host = hostOf(url);
  return (host.match(/\p{L}/u)?.[0] ?? host.match(/\p{N}/u)?.[0] ?? "?").toUpperCase();
}

function firstChar(word: string): string {
  return [...word][0] ?? "";
}

/** Up to `max` distinct sites, first seen first, for the row's little faces. A parked tab counts as its real site. */
export function faces<T extends { url: string; realUrl?: string }>(tabs: T[], max = 3): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const tab of tabs) {
    const host = hostOf(tab.realUrl ?? tab.url);
    if (seen.has(host)) continue;
    seen.add(host);
    out.push(tab);
    if (out.length === max) break;
  }
  return out;
}

/** A stable tint for a letter avatar, picked from the host so a site keeps its colour. */
export function tintOf(url: string, count = 8): number {
  let sum = 0;
  for (const char of hostOf(url)) sum = (sum + (char.codePointAt(0) ?? 0)) % 9973;
  return sum % count;
}

/* Devices ---------------------------------------------------------------------- */

export interface ComputerGroup<T> {
  computer: string;
  members: T[];
}

/**
 * Browser profiles under their computer, in the order first met, so this
 * browser's computer, which the caller puts first, stays first.
 */
export function groupByComputer<T>(items: T[], computerOf: (item: T) => string): ComputerGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = computerOf(item);
    const list = groups.get(name) ?? [];
    list.push(item);
    groups.set(name, list);
  }
  return [...groups].map(([computer, members]) => ({ computer, members }));
}

/* Duplicates ------------------------------------------------------------------- */

export interface DuplicateSet {
  url: string;
  title: string;
  /** Every copy, first first. The first is kept. */
  copies: TabView[];
}

/** Tabs open more than once in this browser, by the same rule an export dedupes with, a parked tab as its real page. */
export function openDuplicates(windows: WindowView[]): DuplicateSet[] {
  const found = new Map<string, DuplicateSet>();
  for (const win of windows) {
    for (const tab of win.tabs) {
      const key = dedupeKey(tab.realUrl);
      const set = found.get(key) ?? { url: tab.realUrl, title: tab.title, copies: [] };
      set.copies.push(tab);
      found.set(key, set);
    }
  }
  return [...found.values()].filter((set) => set.copies.length > 1);
}

/** How many extra copies a session holds: what removing its duplicates would remove. */
export function extraCopies(session: Session): number {
  const seen = new Set<string>();
  let extra = 0;
  for (const win of session.windows) {
    for (const tab of win.tabs) {
      const key = dedupeKey(tab.url);
      if (seen.has(key)) extra += 1;
      else seen.add(key);
    }
  }
  return extra;
}

/** The session with every repeat removed, the first copy kept where it was. */
export function withoutDuplicates(session: Session): Session {
  const seen = new Set<string>();
  const windows: SessionWindow[] = [];
  for (const win of session.windows) {
    const tabs = win.tabs.filter((tab) => {
      const key = dedupeKey(tab.url);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (tabs.length === 0) continue;
    const used = new Set(tabs.map((tab) => tab.groupKey).filter(Boolean));
    windows.push({
      ...win,
      key: `w${windows.length + 1}`,
      groups: win.groups.filter((group) => used.has(group.key)),
      tabs: tabs.map((tab, index) => ({ ...tab, index, openerIndex: null })),
    });
  }
  return { ...session, windows };
}

/**
 * The tabs of a session an Open with duplicates skipped would leave out because
 * they are already open, or repeat an earlier tab of the same session: the
 * restore engine's own rule, `dedupeKey` against the open tabs, run first. As
 * `windowKey:index`, the shape `restoreSession`'s `include` takes, so "Open
 * anyway" opens exactly these. A tab the restore could never open is not one.
 */
export function alreadyOpenTabs(session: Session, openUrls: Iterable<string>, openable: (url: string) => boolean): Set<string> {
  const open = new Set<string>();
  for (const url of openUrls) open.add(dedupeKey(url));
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const win of session.windows) {
    for (const tab of win.tabs) {
      if (!openable(tab.url)) continue;
      const key = dedupeKey(tab.url);
      if (open.has(key) || seen.has(key)) out.add(`${win.key}:${tab.index}`);
      else seen.add(key);
    }
  }
  return out;
}

/* Choosing --------------------------------------------------------------------- */

/** Every key from one to the other, inclusive, in screen order. Empty if either is not shown. */
export function rangeKeys(order: string[], from: string, to: string): string[] {
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** All, some or none of a window's tabs chosen, for its tri-state box. */
export function chosenState(keys: string[], chosen: ReadonlySet<string>): "all" | "some" | "none" {
  let count = 0;
  for (const key of keys) if (chosen.has(key)) count += 1;
  if (count === 0) return "none";
  return count === keys.length ? "all" : "some";
}

/** A web address without its scheme, and anything else as it is, cut to 90 characters. */
export function shortUrl(url: string): string {
  const shortened = url.replace(/^https?:\/\//i, "");
  return shortened.length > 90 ? `${shortened.slice(0, 89)}…` : shortened;
}

/**
 * The chosen tabs out of the session they came from, keeping what the rows do
 * not show: groups, last used times, mute. A tab whose position no longer
 * holds the same address, because the browser moved on between two reads, is
 * rebuilt from its row instead, so nothing chosen is dropped.
 */
export function pickFromSession(session: Session | null, picks: TabView[], now: number): Session {
  const byWindow = new Map<number, TabView[]>();
  for (const pick of picks) {
    const list = byWindow.get(pick.w) ?? [];
    list.push(pick);
    byWindow.set(pick.w, list);
  }
  const windows: SessionWindow[] = [];
  for (const [w, list] of [...byWindow].sort((a, b) => a[0] - b[0])) {
    const source = session?.windows[w];
    const tabs: SessionTab[] = [];
    const missing: TabView[] = [];
    for (const pick of list.sort((a, b) => a.t - b.t)) {
      const found = source?.tabs[pick.t];
      if (found && found.url === pick.url) tabs.push(found);
      else missing.push(pick);
    }
    const rebuilt = sessionOfViews([{ tabs: missing }], now).windows[0]?.tabs ?? [];
    const all = [...tabs, ...rebuilt];
    if (all.length === 0) continue;
    const used = new Set(all.map((tab) => tab.groupKey).filter(Boolean));
    windows.push({
      ...(source ?? { focused: false, incognito: false, type: "normal" as const, groups: [] }),
      key: `w${windows.length + 1}`,
      groups: (source?.groups ?? []).filter((group) => used.has(group.key)),
      tabs: all.map((tab, index) => ({ ...tab, index, openerIndex: null })),
    });
  }
  return { windows, source: session?.source ?? {}, capturedAt: now };
}

/** The name a session saved by hand gets: the moment it was saved, as the reader writes a date. Shared with the popup's Save. */
export function stampOf(when: Date): string {
  return when.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/**
 * What one Remove duplicates run says in the bar. An error is never painted
 * over by a success: some removed and then a failure is one error that says
 * how many went, and keeps Undo for them.
 */
export function duplicatesOutcome(removed: number, failed: boolean): "nothing" | "removed" | "partial" | "failed" {
  if (failed) return removed > 0 ? "partial" : "failed";
  return removed > 0 ? "removed" : "nothing";
}
