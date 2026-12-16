// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Auto sleep, the side that talks to the browser: ADR-068.
 *
 * The rules are in `sleep.ts`; this reads tabs through the adapter, keeps the
 * small clock auto sleep needs in `storage.session`, and discards. It is
 * shared by the worker (the alarm, commands, the menu) and by the pages (the
 * popup line, Sleep this window), so there is one way to put a tab to sleep.
 *
 * What is kept between wakes, all in `storage.session`, which a browser
 * restart or an extension update empties:
 *
 *   sleepClock   { lastCheckAt, resumedAt, fingerprint }  when the last check ran,
 *                and from when idle time counts
 *   sleepLeftAt  { [tabId]: ms }   when the person last left each tab
 *   sleepSeen    { [tabId]: ms }   first sight of a tab with no lastAccessed
 *   sleepActive  { [windowId]: tabId }  the tab in front in each window
 *   sleepMarks   [tabId]           keep-awake marks where autoDiscardable cannot be set
 *   sleepPause   ms                paused until
 *   sleepGroups  { [groupId]: ms } collapsed groups due to sleep
 *
 * An empty `sleepClock` is how a browser restart is noticed, and it starts the
 * clock again, so restored tabs with old timestamps never sleep in a crowd.
 */
import type { BrowserAdapter, RawTab, RawWindow, TabMove } from "./adapter/types.js";
import { bucket, track } from "./analytics.js";
import { loadSettings, saveSettings, type Settings } from "./settings.js";
import {
  checkPeriodMinutes,
  compileSiteList,
  isResume,
  pickSleepers,
  tabToShowInstead,
  whyAwake,
  type SleepContext,
  type SleepStrength,
  type SleepTab,
} from "./sleep.js";

export const ALARM_SLEEP = "sleep-check";
export const ALARM_SLEEP_GROUPS = "sleep-groups";
/** A collapsed group sleeps this long after it is collapsed. */
export const GROUP_DELAY_MS = 60_000;
/** Discards per batch, with a yield between batches. */
const BATCH = 5;

const K = {
  clock: "sleepClock",
  leftAt: "sleepLeftAt",
  seen: "sleepSeen",
  active: "sleepActive",
  marks: "sleepMarks",
  pause: "sleepPause",
  groups: "sleepGroups",
} as const;

interface Clock {
  lastCheckAt: number | null;
  resumedAt: number;
  fingerprint: string;
}

type IdMap = Record<string, number>;

async function readMap(adapter: BrowserAdapter, key: string): Promise<IdMap> {
  const value = await adapter.sessionGet(key);
  return value && typeof value === "object" && !Array.isArray(value) ? (value as IdMap) : {};
}

async function readMarks(adapter: BrowserAdapter): Promise<Set<number>> {
  const value = await adapter.sessionGet(K.marks);
  return new Set(Array.isArray(value) ? value.filter((id): id is number => typeof id === "number") : []);
}

async function readClock(adapter: BrowserAdapter): Promise<Clock | null> {
  const value = (await adapter.sessionGet(K.clock)) as Partial<Clock> | null;
  if (!value || typeof value !== "object" || typeof value.resumedAt !== "number") return null;
  return {
    lastCheckAt: typeof value.lastCheckAt === "number" ? value.lastCheckAt : null,
    resumedAt: value.resumedAt,
    fingerprint: typeof value.fingerprint === "string" ? value.fingerprint : "",
  };
}

/** What counts as "the feature or its timeout changed", which restarts the clock. */
function fingerprintOf(settings: Settings): string {
  return `${settings.sleepEnabled}:${settings.sleepAfterMinutes}`;
}

/** Whether auto sleep can run in this browser at all. */
export async function sleepAvailable(adapter: BrowserAdapter): Promise<boolean> {
  const caps = await adapter.capabilities();
  return caps.discard && caps.sessionStorage;
}

/** The narrowed tab the rules read. */
export function toSleepTab(raw: RawTab): SleepTab | null {
  if (typeof raw.id !== "number" || typeof raw.windowId !== "number") return null;
  return {
    id: raw.id,
    windowId: raw.windowId,
    url: raw.url ?? "",
    pinned: raw.pinned === true,
    active: raw.active === true,
    audible: raw.audible === true,
    discarded: raw.discarded === true,
    autoDiscardable: raw.autoDiscardable !== false,
    lastAccessed: typeof raw.lastAccessed === "number" ? raw.lastAccessed : null,
  };
}

/** Tabs of ordinary windows only: never popup or app windows. */
async function normalTabs(adapter: BrowserAdapter, windowId?: number): Promise<(SleepTab & { index: number })[]> {
  const windows: RawWindow[] = await adapter.getWindows(true);
  const out: (SleepTab & { index: number })[] = [];
  for (const win of windows) {
    if (win.type && win.type !== "normal") continue;
    if (windowId !== undefined && win.id !== windowId) continue;
    for (const raw of win.tabs ?? []) {
      const tab = toSleepTab({ ...raw, windowId: raw.windowId ?? win.id });
      if (tab) out.push({ ...tab, index: raw.index });
    }
  }
  return out;
}

/** Builds the decision context from settings and the stored clock. */
export async function sleepContext(adapter: BrowserAdapter, settings: Settings, now = Date.now()): Promise<SleepContext> {
  const clock = await readClock(adapter);
  return {
    settings,
    neverSite: compileSiteList(settings.sleepNeverSites),
    now,
    resumedAt: clock?.resumedAt ?? now,
    leftAt: await readMap(adapter, K.leftAt),
    firstSeen: await readMap(adapter, K.seen),
    keepAwake: await readMarks(adapter),
  };
}

/** Moves every per-tab record from the old id to the new one after Chromium replaced a tab. */
export async function migrateIds(adapter: BrowserAdapter, moves: readonly TabMove[]): Promise<void> {
  const changed = moves.filter((move) => move.from !== move.to);
  if (changed.length === 0) return;
  const leftAt = await readMap(adapter, K.leftAt);
  const seen = await readMap(adapter, K.seen);
  const marks = await readMarks(adapter);
  for (const { from, to } of changed) {
    for (const map of [leftAt, seen]) {
      if (map[String(from)] !== undefined) {
        map[String(to)] = map[String(from)]!;
        delete map[String(from)];
      }
    }
    if (marks.delete(from)) marks.add(to);
  }
  await adapter.sessionSet({ [K.leftAt]: leftAt, [K.seen]: seen, [K.marks]: [...marks] });
}

/** Forgets a closed tab. */
export async function forgetTab(adapter: BrowserAdapter, tabId: number): Promise<void> {
  const leftAt = await readMap(adapter, K.leftAt);
  const seen = await readMap(adapter, K.seen);
  const marks = await readMarks(adapter);
  if (leftAt[String(tabId)] === undefined && seen[String(tabId)] === undefined && !marks.has(tabId)) return;
  delete leftAt[String(tabId)];
  delete seen[String(tabId)];
  marks.delete(tabId);
  await adapter.sessionSet({ [K.leftAt]: leftAt, [K.seen]: seen, [K.marks]: [...marks] });
}

/** The person switched tabs: the one in front before is the one they left, now. */
export async function noteActivated(adapter: BrowserAdapter, tabId: number, windowId: number, now = Date.now()): Promise<void> {
  const active = await readMap(adapter, K.active);
  const before = active[String(windowId)];
  active[String(windowId)] = tabId;
  const writes: Record<string, unknown> = { [K.active]: active };
  if (typeof before === "number" && before !== tabId) {
    const leftAt = await readMap(adapter, K.leftAt);
    leftAt[String(before)] = now;
    writes[K.leftAt] = leftAt;
  }
  await adapter.sessionSet(writes);
}

/** Discards in small batches. Answers what was really put to sleep. */
async function discardInBatches(adapter: BrowserAdapter, ids: number[]): Promise<TabMove[]> {
  const moved: TabMove[] = [];
  for (let start = 0; start < ids.length; start += BATCH) {
    moved.push(...(await adapter.discardTabs(ids.slice(start, start + BATCH))));
    if (start + BATCH < ids.length) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await migrateIds(adapter, moved);
  return moved;
}

/**
 * Re-reads each tab just before it is put to sleep: one that became active,
 * started playing sound, changed address or lost its committed address since
 * the list was read stays awake.
 */
async function stillSleepable(
  adapter: BrowserAdapter,
  picked: readonly SleepTab[],
  ctx: SleepContext,
  strength: SleepStrength,
): Promise<number[]> {
  const ids: number[] = [];
  for (const before of picked) {
    const raw = await adapter.getTab(before.id);
    const now = raw ? toSleepTab(raw) : null;
    if (!now || now.url !== before.url) continue;
    if (whyAwake(now, ctx, strength) !== null) continue;
    ids.push(now.id);
  }
  return ids;
}

/** Keeps the alarm in step with the settings; restarts the clock when the feature or its timeout changed. */
export async function reconcileSleep(adapter: BrowserAdapter, now = Date.now()): Promise<void> {
  const settings = await loadSettings(adapter);
  const available = await sleepAvailable(adapter);
  if (!settings.sleepEnabled || !available) {
    await adapter.alarmClear(ALARM_SLEEP);
    return;
  }
  const clock = await readClock(adapter);
  const fingerprint = fingerprintOf(settings);
  if (!clock || clock.fingerprint !== fingerprint) {
    await adapter.sessionSet({ [K.clock]: { lastCheckAt: clock?.lastCheckAt ?? now, resumedAt: now, fingerprint } });
  }
  const period = checkPeriodMinutes(settings.sleepAfterMinutes);
  const existing = await adapter.alarmGet(ALARM_SLEEP);
  if (existing?.periodInMinutes !== period) {
    await adapter.alarmCreate(ALARM_SLEEP, { delayInMinutes: period, periodInMinutes: period });
  }
}

/** The alarm: put the tabs that are due to sleep, oldest first, at most `SLEEP_CAP`. */
export async function runSleepCheck(adapter: BrowserAdapter, now = Date.now()): Promise<string> {
  const settings = await loadSettings(adapter);
  if (!settings.sleepEnabled || !(await sleepAvailable(adapter))) {
    await adapter.alarmClear(ALARM_SLEEP);
    return "auto sleep: off";
  }
  const period = checkPeriodMinutes(settings.sleepAfterMinutes);
  const clock = await readClock(adapter);
  const fingerprint = fingerprintOf(settings);
  let resumedAt = clock?.resumedAt ?? now;
  if (isResume(clock?.lastCheckAt ?? null, now, period) || clock?.fingerprint !== fingerprint) resumedAt = now;
  await adapter.sessionSet({ [K.clock]: { lastCheckAt: now, resumedAt, fingerprint } });

  const pausedUntil = await adapter.sessionGet(K.pause);
  if (typeof pausedUntil === "number" && pausedUntil > now) return "auto sleep: paused";

  const tabs = await normalTabs(adapter);
  // A tab the browser does not date is dated from the first check that sees it.
  const seen = await readMap(adapter, K.seen);
  let seenChanged = false;
  for (const tab of tabs) {
    if (tab.lastAccessed === null && seen[String(tab.id)] === undefined) {
      seen[String(tab.id)] = now;
      seenChanged = true;
    }
  }
  if (seenChanged) await adapter.sessionSet({ [K.seen]: seen });

  const ctx = await sleepContext(adapter, settings, now);
  const picked = pickSleepers(tabs, { ...ctx, resumedAt, firstSeen: seen });
  if (picked.length === 0) return "auto sleep: nothing due";
  const ids = await stillSleepable(adapter, picked, { ...ctx, resumedAt, firstSeen: seen }, "auto");
  const moved = await discardInBatches(adapter, ids);
  await countAutoSleep(adapter, moved.length, now);
  return `auto sleep: ${moved.length} of ${picked.length} due put to sleep`;
}

/** Where the day's automatic sleep count is kept: `storage.local`, so a restart neither repeats nor loses it. */
const AUTO_COUNT_KEY = "sleepAutoCount";

/**
 * Adds to today's count, and when a new day starts, reports yesterday's as one
 * `sleep_auto` usage count, bucketed, which `track` drops unless the person
 * turned usage counts on (ADR-063).
 */
async function countAutoSleep(adapter: BrowserAdapter, slept: number, now: number): Promise<void> {
  const today = new Date(now).toISOString().slice(0, 10);
  const stored = (await adapter.storageGet({ [AUTO_COUNT_KEY]: { day: today, count: 0 } }))[AUTO_COUNT_KEY] as { day?: string; count?: number };
  const day = typeof stored?.day === "string" ? stored.day : today;
  const count = typeof stored?.count === "number" ? stored.count : 0;
  if (day !== today) {
    if (count > 0) await track(adapter, "sleep_auto", { tabs: bucket(count) }).catch(() => undefined);
    await adapter.storageSet({ [AUTO_COUNT_KEY]: { day: today, count: slept } });
  } else if (slept > 0) {
    await adapter.storageSet({ [AUTO_COUNT_KEY]: { day, count: count + slept } });
  }
}

/** Puts these tabs to sleep at this strength. Answers how many actually slept. */
export async function sleepTabs(adapter: BrowserAdapter, tabIds: readonly number[], strength: SleepStrength): Promise<number> {
  const settings = await loadSettings(adapter);
  const ctx = await sleepContext(adapter, settings);
  const tabs: SleepTab[] = [];
  for (const id of tabIds) {
    const raw = await adapter.getTab(id);
    const tab = raw ? toSleepTab(raw) : null;
    if (tab) tabs.push(tab);
  }
  const ids = await stillSleepable(adapter, tabs, ctx, strength);
  return (await discardInBatches(adapter, ids)).length;
}

/** Sleep this tab: switch to another first, because the tab in front cannot be discarded. */
export async function sleepThisTab(adapter: BrowserAdapter, tabId: number): Promise<"slept" | "only-tab" | "refused"> {
  const raw = await adapter.getTab(tabId);
  const tab = raw ? toSleepTab(raw) : null;
  if (!tab) return "refused";
  if (tab.active) {
    const settings = await loadSettings(adapter);
    const ctx = await sleepContext(adapter, settings);
    const instead = tabToShowInstead(tab, await normalTabs(adapter, tab.windowId), ctx);
    if (instead === null) return "only-tab";
    await adapter.updateTab(instead, { active: true });
  }
  return (await sleepTabs(adapter, [tabId], "single")) > 0 ? "slept" : "refused";
}

export type SleepScope = "others" | "right" | "window" | "otherWindows";

/** The person's many-tab actions. Pinned, never-sleep, keep-awake and sound stay awake. */
export async function sleepScope(adapter: BrowserAdapter, scope: SleepScope, windowId: number, fromTabId?: number): Promise<number> {
  const all = await normalTabs(adapter);
  const here = all.filter((tab) => tab.windowId === windowId);
  const from = here.find((tab) => tab.id === fromTabId);
  const chosen =
    scope === "otherWindows"
      ? all.filter((tab) => tab.windowId !== windowId)
      : scope === "right"
        ? here.filter((tab) => from !== undefined && tab.index > from.index)
        : scope === "others"
          ? here.filter((tab) => tab.id !== fromTabId)
          : here;
  return await sleepTabs(adapter, chosen.map((tab) => tab.id), "bulk");
}

/**
 * Keep this tab awake, as the tab's own `autoDiscardable`, which survives an
 * extension update and also stops the browser's own discard. Where the browser
 * will not take it, a mark in `storage.session` is kept instead. Answers the
 * new state.
 */
export async function toggleKeepAwake(adapter: BrowserAdapter, tabId: number): Promise<boolean> {
  const raw = await adapter.getTab(tabId);
  const marks = await readMarks(adapter);
  const kept = raw?.autoDiscardable === false || marks.has(tabId);
  const next = !kept;
  try {
    await adapter.updateTab(tabId, { autoDiscardable: !next });
    if (!next && marks.delete(tabId)) await adapter.sessionSet({ [K.marks]: [...marks] });
  } catch {
    if (next) marks.add(tabId);
    else marks.delete(tabId);
    await adapter.sessionSet({ [K.marks]: [...marks] });
  }
  return next;
}

/** Never sleep this site: its host added to the list, once. Answers the host, or null when the address has none. */
export async function neverSleepSite(adapter: BrowserAdapter, url: string): Promise<string | null> {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  if (!host) return null;
  const settings = await loadSettings(adapter);
  const lines = settings.sleepNeverSites.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes(host)) {
    await saveSettings(adapter, { sleepNeverSites: [...lines.filter(Boolean), host].join("\n") });
  }
  return host;
}

/** Pause auto sleep until a time; 0 resumes. Resuming restarts the clock, so nothing sleeps in a crowd after it. */
export async function pauseSleep(adapter: BrowserAdapter, until: number, now = Date.now()): Promise<void> {
  const clock = await readClock(adapter);
  await adapter.sessionSet({
    [K.pause]: until,
    [K.clock]: { lastCheckAt: clock?.lastCheckAt ?? now, resumedAt: until > now ? until : now, fingerprint: clock?.fingerprint ?? "" },
  });
}

export async function pausedUntil(adapter: BrowserAdapter, now = Date.now()): Promise<number | null> {
  const value = await adapter.sessionGet(K.pause);
  return typeof value === "number" && value > now ? value : null;
}

/** A tab group collapsed or expanded: due a minute after collapsing, cancelled by expanding. */
export async function noteGroupCollapsed(adapter: BrowserAdapter, groupId: number, collapsed: boolean, now = Date.now()): Promise<void> {
  const settings = await loadSettings(adapter);
  const due = await readMap(adapter, K.groups);
  if (collapsed && settings.sleepCollapsedGroups) due[String(groupId)] = now + GROUP_DELAY_MS;
  else delete due[String(groupId)];
  await adapter.sessionSet({ [K.groups]: due });
  const next = Math.min(...Object.values(due));
  if (Number.isFinite(next)) {
    await adapter.alarmCreate(ALARM_SLEEP_GROUPS, { delayInMinutes: Math.max(0.5, (next - now) / 60_000) });
  } else {
    await adapter.alarmClear(ALARM_SLEEP_GROUPS);
  }
}

/** The group alarm: put the due collapsed groups' tabs to sleep, protections kept. */
export async function runGroupSleep(adapter: BrowserAdapter, now = Date.now()): Promise<string> {
  const settings = await loadSettings(adapter);
  const due = await readMap(adapter, K.groups);
  const ready = Object.entries(due).filter(([, at]) => at <= now).map(([id]) => Number(id));
  for (const id of ready) delete due[String(id)];
  await adapter.sessionSet({ [K.groups]: due });
  const rest = Object.values(due);
  if (rest.length > 0) await adapter.alarmCreate(ALARM_SLEEP_GROUPS, { delayInMinutes: Math.max(0.5, (Math.min(...rest) - now) / 60_000) });
  if (!settings.sleepCollapsedGroups || ready.length === 0) return "group sleep: nothing due";
  const windows = await adapter.getWindows(true);
  const ids = windows
    .filter((win) => !win.type || win.type === "normal")
    .flatMap((win) => win.tabs ?? [])
    .filter((tab) => typeof tab.groupId === "number" && ready.includes(tab.groupId))
    .map((tab) => tab.id)
    .filter((id): id is number => typeof id === "number");
  const slept = await sleepTabs(adapter, ids, "bulk");
  return `group sleep: ${slept} tabs`;
}

/** Removes the lines of the never-sleep list that cover this address. */
export function withoutSite(list: string, url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return list;
  }
  return list
    .split(/\r?\n/)
    .filter((line) => {
      const h = line.trim().toLowerCase();
      if (!h || /[/*:]/.test(h)) return true;
      return !(host === h || host.endsWith(`.${h}`));
    })
    .join("\n");
}

/** Takes this address's site off the never-sleep list. */
export async function removeNeverSite(adapter: BrowserAdapter, url: string): Promise<void> {
  const settings = await loadSettings(adapter);
  const next = withoutSite(settings.sleepNeverSites, url);
  if (next !== settings.sleepNeverSites) await saveSettings(adapter, { sleepNeverSites: next });
}

/** Whether this address is on the never-sleep list. */
export async function onNeverList(adapter: BrowserAdapter, url: string): Promise<boolean> {
  const settings = await loadSettings(adapter);
  return compileSiteList(settings.sleepNeverSites)(url);
}
