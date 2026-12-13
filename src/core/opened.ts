// SPDX-License-Identifier: AGPL-3.0-only
/**
 * When each open tab was opened, task T-720 (scope addition), ADR-055.
 *
 * Browsers report when a tab was last used but not when it was opened, so the
 * worker keeps its own note: a tab created while TabsPack runs is stamped
 * then, exactly; a tab TabsPack first meets already open (after an install or
 * an update) is stamped with that first sighting and marked inexact, so the
 * interface says "open at least".
 *
 * Tab ids are only good for one browser session, and a new session can hand
 * an old id to a different tab. So at a browser start the note is carried
 * over by address instead: each tab open now takes the oldest stamp left from
 * a tab with the same address, and the rest are new and inexact. The note is
 * rebuilt to exactly the open tabs on every reconcile, and capped, so it never
 * grows without bound. One `storage.local` key, through the adapter.
 */
import type { BrowserAdapter } from "./adapter/types.js";

export const OPENED_KEY = "tabOpened";
/**
 * Notes from before a browser start that no open tab claimed yet. A browser
 * may restore tabs after the worker has woken, and reports each as created;
 * for a short while such a tab takes its old note from here by address.
 */
export const CARRY_KEY = "tabOpenedCarry";
export const CARRY_MS = 3 * 60_000;
/** More than any real session; past it the oldest notes go first. */
export const OPENED_CAP = 3000;

export interface OpenedEntry {
  /** Epoch ms. */
  at: number;
  /** False when TabsPack first saw the tab already open: "at least". */
  exact: boolean;
  /** The address it last had, for carrying the note across a browser restart. */
  url: string;
}

/** Keyed by the tab id as a string, because storage keeps JSON. */
export type OpenedMap = Record<string, OpenedEntry>;

export async function loadOpened(adapter: BrowserAdapter): Promise<OpenedMap> {
  const stored = await adapter.storageGet({ [OPENED_KEY]: null as unknown });
  const value = stored[OPENED_KEY];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: OpenedMap = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const entry = raw as Partial<OpenedEntry> | null;
    if (entry && typeof entry.at === "number" && typeof entry.url === "string") {
      out[id] = { at: entry.at, exact: entry.exact === true, url: entry.url };
    }
  }
  return out;
}

async function save(adapter: BrowserAdapter, map: OpenedMap): Promise<void> {
  await adapter.storageSet({ [OPENED_KEY]: capped(map) });
}

function capped(map: OpenedMap): OpenedMap {
  const entries = Object.entries(map);
  if (entries.length <= OPENED_CAP) return map;
  return Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, OPENED_CAP));
}

interface Carry {
  until: number;
  entries: OpenedEntry[];
}

async function loadCarry(adapter: BrowserAdapter, now: number): Promise<Carry | null> {
  const stored = await adapter.storageGet({ [CARRY_KEY]: null as unknown });
  const value = stored[CARRY_KEY] as Carry | null;
  return value && typeof value.until === "number" && Array.isArray(value.entries) && value.until > now ? value : null;
}

/**
 * A tab was created while TabsPack runs: opened now, exactly. Unless it is a
 * tab the browser is still restoring from before a start, which takes back
 * the note it had then.
 */
export async function noteCreated(adapter: BrowserAdapter, tab: { id: number; url: string }, now = Date.now()): Promise<void> {
  const map = await loadOpened(adapter);
  const carry = tab.url ? await loadCarry(adapter, now) : null;
  const found = carry ? carry.entries.findIndex((entry) => entry.url === tab.url) : -1;
  if (carry && found >= 0) {
    const entry = carry.entries.splice(found, 1)[0] as OpenedEntry;
    map[String(tab.id)] = { ...entry };
    await adapter.storageSet({ [CARRY_KEY]: carry });
  } else {
    map[String(tab.id)] = { at: now, exact: true, url: tab.url };
  }
  await save(adapter, map);
}

/**
 * A tab closed. Not when its window closed: that is also what a browser
 * shutting down looks like, and the note must survive into the next session.
 * The next reconcile drops whatever did not come back.
 */
export async function noteRemoved(adapter: BrowserAdapter, tabId: number, windowClosing: boolean): Promise<void> {
  if (windowClosing) return;
  const map = await loadOpened(adapter);
  if (!(String(tabId) in map)) return;
  delete map[String(tabId)];
  await save(adapter, map);
}

export interface OpenTab {
  id: number;
  url: string;
}

/**
 * Pure: the note for exactly the tabs open now. `restart` is a new browser
 * session, where ids mean nothing and the address is the only link to the old
 * note; otherwise (an install, an update, a worker wake) an id that is still
 * open keeps its note whatever page it shows now.
 */
export function reconcileOpened(previous: OpenedMap, tabs: OpenTab[], restart: boolean, now: number): OpenedMap {
  return reconcileWithLeftovers(previous, tabs, restart, now).next;
}

/** As `reconcileOpened`, also returning the old notes no open tab claimed. */
export function reconcileWithLeftovers(
  previous: OpenedMap,
  tabs: OpenTab[],
  restart: boolean,
  now: number,
): { next: OpenedMap; leftovers: OpenedEntry[] } {
  const next: OpenedMap = {};
  const used = new Set<string>();
  const unmatched: OpenTab[] = [];

  for (const tab of tabs) {
    const id = String(tab.id);
    const same = previous[id];
    // Within a session an id is the tab, wherever it has navigated since.
    if (same && !restart) {
      next[id] = { ...same, url: tab.url };
      used.add(id);
    } else {
      unmatched.push(tab);
    }
  }

  // By address, oldest first, so a tab the browser restored, which it also
  // reports as just created, takes the stamp from before the restart.
  const pool = Object.entries(previous)
    .filter(([id]) => !used.has(id))
    .sort((a, b) => a[1].at - b[1].at);
  for (const tab of unmatched) {
    const found = pool.findIndex(([, entry]) => entry.url === tab.url);
    if (found >= 0) {
      const [, entry] = pool.splice(found, 1)[0] as [string, OpenedEntry];
      next[String(tab.id)] = { at: entry.at, exact: entry.exact, url: tab.url };
    } else {
      next[String(tab.id)] = { at: now, exact: false, url: tab.url };
    }
  }
  return { next, leftovers: pool.map(([, entry]) => entry) };
}

/** Rebuilds the note against the tabs open now. */
export async function reconcile(adapter: BrowserAdapter, restart: boolean, now = Date.now()): Promise<OpenedMap> {
  const raw = await adapter.queryTabs({});
  const tabs: OpenTab[] = [];
  for (const tab of raw) {
    if (typeof tab.id !== "number") continue;
    const url = tab.url || tab.pendingUrl || "";
    if (url !== "") tabs.push({ id: tab.id, url });
  }
  const { next, leftovers } = reconcileWithLeftovers(await loadOpened(adapter), tabs, restart, now);
  await save(adapter, next);
  if (restart) await adapter.storageSet({ [CARRY_KEY]: { until: now + CARRY_MS, entries: leftovers.slice(0, OPENED_CAP) } });
  return next;
}

/**
 * "3 days", "5 hours", "12 minutes", in the reader's language. Minutes under
 * an hour, hours under two days, days after that: a tab open for 50 hours is
 * "2 days" to a person, not "50 hours".
 */
export function formatDuration(ms: number, locale?: string): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const unit = minutes < 60 ? "minute" : minutes < 48 * 60 ? "hour" : "day";
  const value = unit === "minute" ? Math.max(1, minutes) : unit === "hour" ? Math.floor(minutes / 60) : Math.floor(minutes / 1440);
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value);
}
