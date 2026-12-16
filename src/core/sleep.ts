// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Auto sleep, the decisions without the browser: ADR-068.
 *
 * Which tabs may sleep, which must stay awake and why, and how long a tab has
 * gone unused. Pure functions over plain values, so every rule is tested in
 * node; `src/background/sleep.ts` reads the browser, asks here, and discards.
 *
 * Three strengths say how much of the protection applies:
 *
 *   | Reason                       | auto | bulk | single |
 *   |------------------------------|------|------|--------|
 *   | special, unsettled, asleep   | Y    | Y    | Y      |
 *   | active                       | Y    | Y    | Y      |
 *   | pinned, neverSite, keepAwake | Y    | Y    | no     |
 *   | audible                      | Y    | Y    | no     |
 *   | recent, floor                | Y    | no   | no     |
 *
 * `auto` is the timer. `bulk` is the person asking for many tabs at once
 * (Sleep other tabs, Sleep this window), which must not override the pinned
 * and never-sleep settings they chose. `single` is the person pointing at one
 * tab (Sleep this tab, Sleep now), which does.
 */

export type SleepStrength = "auto" | "bulk" | "single";

/** Why a tab stays awake, in the order the popup names them: the first that applies wins. */
export type SleepReason =
  | "special"
  | "unsettled"
  | "asleep"
  | "active"
  | "pinned"
  | "audible"
  | "keepAwake"
  | "neverSite"
  | "recent"
  | "floor";

/** A tab narrowed to what the rules read. */
export interface SleepTab {
  id: number;
  windowId: number;
  /** The committed address. Empty on a tab that has not committed one: ADR-025. */
  url: string;
  pinned: boolean;
  active: boolean;
  audible: boolean;
  discarded: boolean;
  /** False when the person, the browser or another extension said keep this tab loaded. */
  autoDiscardable: boolean;
  /** When the tab last became active, epoch milliseconds; measured as such on Chrome, Edge and Firefox 2026-12-16. */
  lastAccessed: number | null;
}

/** The settings the rules read: `Settings` fields, named as they are there. */
export interface SleepSettings {
  sleepAfterMinutes: number;
  sleepKeepAwake: number;
  sleepSkipPinned: boolean;
  sleepNeverSites: string;
}

/** Everything a decision needs besides the tab. */
export interface SleepContext {
  settings: SleepSettings;
  /** Compiled once per check from `sleepNeverSites`. */
  neverSite: (url: string) => boolean;
  now: number;
  /** Time before this does not count as unused: restart, wake from system sleep, a pause ending, a settings change. */
  resumedAt: number;
  /** When the person last left each tab, by id. */
  leftAt: Readonly<Record<string, number>>;
  /** When a tab with no `lastAccessed` was first seen, by id. */
  firstSeen: Readonly<Record<string, number>>;
  /** Keep-awake marks kept by TabsPack where the browser cannot hold `autoDiscardable`. */
  keepAwake: ReadonlySet<number>;
}

/** At most this many tabs are put to sleep in one check, oldest first, so a backlog never sleeps in one burst. */
export const SLEEP_CAP = 20;

/** The gap that means the computer slept or the browser was closed: never under ten minutes. */
export const RESUME_GAP_FLOOR_MS = 10 * 60_000;

const MINUTE = 60_000;

/** Minutes between checks: a sixth of the timeout, between 1 and 5. */
export function checkPeriodMinutes(afterMinutes: number): number {
  return Math.min(5, Math.max(1, Math.round(afterMinutes / 6)));
}

/**
 * Whether the time since the last check is too long to have been spent
 * awake. A missing last check means `storage.session` was emptied, which is a
 * browser restart: ADR-048 measured `runtime.onStartup` as unreliable.
 */
export function isResume(lastCheckAt: number | null, now: number, periodMinutes: number): boolean {
  if (lastCheckAt === null) return true;
  return now - lastCheckAt > Math.max(2 * periodMinutes * MINUTE, RESUME_GAP_FLOOR_MS);
}

/** Pages a browser will not put to sleep and an extension cannot reopen. */
function isSpecial(url: string): boolean {
  return !/^(https?|file):/i.test(url);
}

/**
 * The never-sleep list. A line with no scheme, no `/` and no `*` is a site:
 * `example.com` matches that host and every host under it. Any other line is
 * an address pattern where `*` matches anything, compared with the whole
 * address, ignoring case. `#` starts a comment. Bounded like the export
 * exclude list. Patterns are matched by a linear wildcard walk, never a
 * regular expression: this runs against every tab at every check, and a
 * pattern of many stars would make a backtracking engine stall.
 */
export const SITE_LIST_MAX_LINES = 200;
export const SITE_LIST_MAX_LENGTH = 200;

/** `*` matches any run of characters. Worst case proportional to text times pattern, no backtracking blow-up. */
export function wildcardMatch(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] !== "*" && pattern[p] === text[t]) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      mark = t;
      p += 1;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      t = mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

export function compileSiteList(text: string): (url: string) => boolean {
  const hosts: string[] = [];
  const patterns: string[] = [];
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .slice(0, SITE_LIST_MAX_LINES)
    .map((line) => line.slice(0, SITE_LIST_MAX_LENGTH));
  for (const line of lines) {
    if (!/[/*:]/.test(line)) {
      const host = line.toLowerCase().replace(/^\.+|\.+$/g, "");
      if (host) hosts.push(host);
    } else {
      patterns.push(line.toLowerCase().replace(/\*+/g, "*"));
    }
  }
  return (url: string): boolean => {
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      /* not an address: only patterns can match it */
    }
    if (host && hosts.some((h) => host === h || host.endsWith(`.${h}`))) return true;
    const lower = url.toLowerCase();
    return patterns.some((pattern) => wildcardMatch(pattern, lower));
  };
}

/** When this tab last stopped being used: the latest of becoming active, being left, and the last resume. */
export function lastUsed(tab: SleepTab, ctx: SleepContext): number {
  const key = String(tab.id);
  const opened = tab.lastAccessed ?? ctx.firstSeen[key] ?? ctx.now;
  return Math.max(opened, ctx.leftAt[key] ?? 0, ctx.resumedAt);
}

/** Milliseconds this tab has been unused. Zero while it is the active tab. */
export function idleMs(tab: SleepTab, ctx: SleepContext): number {
  if (tab.active) return 0;
  return Math.max(0, ctx.now - lastUsed(tab, ctx));
}

/**
 * The first reason this tab stays awake at this strength, or null when it may
 * sleep now. `ignoreActive` is the popup's view of the tab it is showing,
 * which is always the active one: the answer is then about when it would
 * sleep once the person leaves it.
 */
export function whyAwake(
  tab: SleepTab,
  ctx: SleepContext,
  strength: SleepStrength,
  options: { ignoreActive?: boolean } = {},
): SleepReason | null {
  if (!tab.url) return "unsettled";
  if (isSpecial(tab.url)) return "special";
  if (tab.discarded) return "asleep";
  if (tab.active && !options.ignoreActive) return "active";
  if (strength === "single") return null;
  if (tab.pinned && ctx.settings.sleepSkipPinned) return "pinned";
  if (tab.audible) return "audible";
  if (!tab.autoDiscardable || ctx.keepAwake.has(tab.id)) return "keepAwake";
  if (ctx.neverSite(tab.url)) return "neverSite";
  if (strength === "bulk") return null;
  if (options.ignoreActive && tab.active) return "recent";
  if (idleMs(tab, ctx) < ctx.settings.sleepAfterMinutes * MINUTE) return "recent";
  return null;
}

/**
 * Minutes until this tab would sleep if nothing else changed, rounded up; null
 * when it is protected. For the active tab it is the whole timeout, counted
 * from when the person leaves it.
 */
export function minutesUntilSleep(tab: SleepTab, ctx: SleepContext): number | null {
  const reason = whyAwake(tab, ctx, "auto", { ignoreActive: true });
  if (reason !== null && reason !== "recent") return null;
  const timeout = ctx.settings.sleepAfterMinutes * MINUTE;
  const left = tab.active ? timeout : timeout - idleMs(tab, ctx);
  return Math.max(0, Math.ceil(left / MINUTE));
}

/**
 * The tabs automatic sleep may put to sleep now, before the per-check cap.
 * With a keep-awake floor, each window keeps its N most recently used awake
 * tabs: protected tabs count towards N but are never chosen, and the count
 * comes from the tabs actually awake, not from the candidates.
 */
function eligibleNow(tabs: readonly SleepTab[], ctx: SleepContext): SleepTab[] {
  const candidates = tabs.filter((tab) => whyAwake(tab, ctx, "auto") === null);
  const floor = ctx.settings.sleepKeepAwake;
  if (floor <= 0) return candidates;
  const allowed = new Set(candidates.map((tab) => tab.id));
  const byWindow = new Map<number, SleepTab[]>();
  for (const tab of tabs) {
    if (tab.discarded || !tab.url || isSpecial(tab.url)) continue;
    const list = byWindow.get(tab.windowId) ?? [];
    list.push(tab);
    byWindow.set(tab.windowId, list);
  }
  const chosen: SleepTab[] = [];
  for (const awake of byWindow.values()) {
    const surplus = awake.length - floor;
    if (surplus <= 0) continue;
    const oldestFirst = awake.filter((tab) => allowed.has(tab.id)).sort((a, b) => lastUsed(a, ctx) - lastUsed(b, ctx));
    chosen.push(...oldestFirst.slice(0, surplus));
  }
  return chosen;
}

/** The tabs automatic sleep puts to sleep now: oldest first, at most `SLEEP_CAP`. */
export function pickSleepers(tabs: readonly SleepTab[], ctx: SleepContext): SleepTab[] {
  return eligibleNow(tabs, ctx)
    .sort((a, b) => lastUsed(a, ctx) - lastUsed(b, ctx))
    .slice(0, SLEEP_CAP);
}

/** How many tabs are due to sleep, for the popup's "Putting N tabs to sleep" line. */
export function dueCount(tabs: readonly SleepTab[], ctx: SleepContext): number {
  return eligibleNow(tabs, ctx).length;
}

/** Whether only the keep-awake floor holds this tab awake, for the popup. */
export function heldByFloor(tab: SleepTab, windowTabs: readonly SleepTab[], ctx: SleepContext): boolean {
  if (ctx.settings.sleepKeepAwake <= 0 || whyAwake(tab, ctx, "auto") !== null) return false;
  return !eligibleNow(windowTabs, ctx).some((t) => t.id === tab.id);
}

/**
 * The tab to switch to before putting the active one to sleep, since a browser
 * will not discard the tab in front of the person. The most recently used
 * other tab that is awake and an ordinary page; else the nearest neighbour,
 * right first; an asleep tab only when nothing else is left, because switching
 * to it wakes it.
 */
export function tabToShowInstead(current: SleepTab, windowTabs: readonly (SleepTab & { index: number })[], ctx: SleepContext): number | null {
  const others = windowTabs.filter((tab) => tab.id !== current.id);
  if (others.length === 0) return null;
  const awake = others.filter((tab) => !tab.discarded && tab.url && !isSpecial(tab.url));
  if (awake.length > 0) {
    return [...awake].sort((a, b) => lastUsed(b, ctx) - lastUsed(a, ctx))[0]!.id;
  }
  const here = windowTabs.find((tab) => tab.id === current.id) as (SleepTab & { index: number }) | undefined;
  const at = here?.index ?? 0;
  const right = others.filter((tab) => tab.index > at).sort((a, b) => a.index - b.index)[0];
  const left = others.filter((tab) => tab.index < at).sort((a, b) => b.index - a.index)[0];
  const nonAsleep = [right, left].find((tab) => tab && !tab.discarded);
  return (nonAsleep ?? right ?? left)?.id ?? null;
}
