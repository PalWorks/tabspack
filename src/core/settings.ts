// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Settings and their defaults. Defaults live here only, and are merged on read,
 * so adding a setting never needs a storage migration.
 */
import type { BrowserAdapter } from "./adapter/types.js";
import type { Scope } from "../types/session.js";
import type { RestoreTarget } from "./restore.js";

export type ExportFormat = "tabspack" | "urls" | "flatjson";
export type SortMode = "natural" | "title" | "url" | "domain";
export type Theme = "system" | "light" | "dark";

export interface Settings {
  /** Default capture scope. */
  scope: Scope;
  /** Default export format. */
  format: ExportFormat;
  /**
   * Write titles into the plain text export. On by default: a URL list with no
   * titles is a list of strings nobody can read, and the one reason to export
   * as text is to read it. ADR-011 and ADR-032.
   */
  textIncludeTitles: boolean;
  /**
   * Keep favicon URLs in the file. Off by default, because nothing reads them:
   * the preview does not show icons, no browser lets an extension set one on a
   * restored tab, and the browser fetches the real icon when the page loads.
   * Measured at 7 to 9 percent of a real file for no effect. Kept as a switch
   * because the format is public and another tool may want them. ADR-032.
   */
  keepFavicons: boolean;
  /** Include private windows. Also requires the browser level incognito grant. */
  includeIncognito: boolean;
  dedupe: boolean;
  webPagesOnly: boolean;
  skipPinned: boolean;
  /** Newline separated wildcard patterns. */
  excludeList: string;
  sort: SortMode;
  sortDesc: boolean;
  /**
   * Drop tabs not opened within this many days. `0` is off, and off is the
   * default: a filter that silently removed tabs on first run would be the
   * worst surprise in the product. A pinned tab and a tab with no timestamp are
   * never dropped, whatever this says. B-202.
   */
  staleDays: number;
  /**
   * Recover the real address of a tab a suspender has parked on one of its own
   * pages, on export and on import. ADR-023.
   */
  recoverSuspended: boolean;

  /* Restore policy, FR-403. Every one of these is a real browser trade off. */
  /** Where a restore puts its tabs. */
  restoreTarget: RestoreTarget;
  /**
   * Restore every tab unloaded, rather than only those beyond the threshold.
   * The people who move seventy tabs between browsers are the people who cannot
   * afford seventy pages loading at once: ADR-024.
   */
  unloadRestored: boolean;
  /** Tabs beyond this many are restored unloaded, when `unloadRestored` is off. FR-208. */
  discardThreshold: number;
  /** Tabs created between yields to the browser. */
  restoreBatchSize: number;
  /** Pause between batches, which is what keeps the browser responsive. */
  restoreDelayMs: number;
  /** Skip a tab from the pack that is already open. FR-205. */
  skipOpenDuplicates: boolean;
  /** Open the page listing addresses no extension may open. FR-204. */
  openPlaceholder: boolean;

  /** Light, dark or whatever the operating system says. FR-405. */
  theme: Theme;

  /* Durability, M9. */
  /**
   * Keep one rolling copy of the open tabs, so a crash or a browser that did
   * not restore its session can be recovered, and so the last few sessions
   * are kept (B-104). On at install, with no prompt: B-102, decision D2 as
   * revised by the maintainer on 2026-09-28. It never leaves the device.
   */
  recoveryCopy: boolean;
  /**
   * Minutes between automatic snapshots, 1 to 10080 (a week), default 30.
   * Always on since ADR-058: there is no off. Replaces `autoSnapshotHours`,
   * which `mergeSettings` migrates.
   */
  autoSnapshotMinutes: number;
  /** How many automatic snapshots are kept. Older ones are removed: ADR-047. */
  autoSnapshotKeep: number;

  /* Auto sleep, ADR-068. */
  /**
   * Put unused tabs to sleep with the browser's own discard. Off by default on
   * every install: a sleeping tab reloads when the person returns to it, and
   * anything typed and not saved is lost, which phase 1 cannot see.
   */
  sleepEnabled: boolean;
  /** Minutes a tab may go unused before it sleeps, 1 to 10080. */
  sleepAfterMinutes: number;
  /** Tabs kept awake in each window by automatic sleep, 0 for none. */
  sleepKeepAwake: number;
  /** Never sleep a pinned tab automatically. */
  sleepSkipPinned: boolean;
  /** Sleep a tab group's tabs a minute after the group is collapsed. Needs `tabGroups`. */
  sleepCollapsedGroups: boolean;
  /** One site or address pattern per line that never sleeps automatically. */
  sleepNeverSites: string;

  /* Sort this window, ADR-070. */
  /** By site, by title, or keep my site order. */
  sortMode: "site" | "title" | "custom";
  /** Keep my site order only: also sort the tabs inside each site. */
  sortInside: boolean;
  /** Pinned tabs sort among themselves; otherwise they are not moved. */
  sortPinned: boolean;
  /** Groups first, ordered by title. Needs `tabGroups`. */
  sortGroupsByName: boolean;
  /** Close duplicates while sorting, with Undo. */
  sortDupes: boolean;
}

/**
 * The intervals the Settings page offers, in minutes: 5, 15, 30 (the default),
 * an hour, a day, a week. Any whole number from `AUTO_SNAPSHOT_MINUTES_MIN` to
 * `AUTO_SNAPSHOT_MINUTES_MAX` is also allowed, as the custom interval. ADR-058.
 */
export const AUTO_SNAPSHOT_PRESETS = [5, 15, 30, 60, 1440, 10080] as const;
export const AUTO_SNAPSHOT_MINUTES_MIN = 1;
export const AUTO_SNAPSHOT_MINUTES_MAX = 10080;
export const AUTO_SNAPSHOT_KEEP_MIN = 1;
/** The most the Settings page offers. */
export const AUTO_SNAPSHOT_KEEP_MAX = 50;
/**
 * The most a stored value may be. Before ADR-058 up to 100 could be kept, and
 * a stored count is honoured as it is: lowering it to the page's ceiling would
 * delete automatic snapshots the person chose to keep on the next run.
 */
export const AUTO_SNAPSHOT_KEEP_STORED_MAX = 100;

/** The "after" choices the Settings card offers, in minutes; any whole number in range is the custom choice. */
export const SLEEP_AFTER_PRESETS = [15, 30, 60, 120, 240, 1440] as const;
export const SLEEP_AFTER_MIN = 1;
export const SLEEP_AFTER_MAX = 10080;
export const SLEEP_KEEP_AWAKE_MAX = 100;

export const DEFAULT_SETTINGS: Settings = {
  scope: "all_windows",
  format: "tabspack",
  textIncludeTitles: true,
  keepFavicons: false,
  includeIncognito: false,
  dedupe: true,
  webPagesOnly: false,
  skipPinned: false,
  excludeList: "",
  sort: "natural",
  sortDesc: false,
  staleDays: 0,
  recoverSuspended: true,

  restoreTarget: "new_windows",
  unloadRestored: true,
  discardThreshold: 20,
  restoreBatchSize: 8,
  restoreDelayMs: 40,
  skipOpenDuplicates: true,
  openPlaceholder: true,

  theme: "system",

  recoveryCopy: true,
  autoSnapshotMinutes: 30,
  autoSnapshotKeep: 10,

  sleepEnabled: false,
  sleepAfterMinutes: 60,
  sleepKeepAwake: 0,
  sleepSkipPinned: true,
  sleepCollapsedGroups: false,
  sleepNeverSites: "",

  sortMode: "site",
  sortInside: false,
  sortPinned: false,
  sortGroupsByName: false,
  sortDupes: false,
};

/**
 * Restore speed as three named presets over the two numbers it has always
 * been, ADR-054. Balanced is the default pair, so a fresh install reads as
 * Balanced and nobody's stored values change. A pair that matches no preset is
 * "custom", which the Settings pane shows as a fourth state rather than
 * pretending the nearest preset is in force.
 */
export type RestoreSpeed = "gentle" | "balanced" | "fast";

export const RESTORE_SPEEDS: Record<RestoreSpeed, { restoreBatchSize: number; restoreDelayMs: number }> = {
  gentle: { restoreBatchSize: 4, restoreDelayMs: 150 },
  balanced: {
    restoreBatchSize: DEFAULT_SETTINGS.restoreBatchSize,
    restoreDelayMs: DEFAULT_SETTINGS.restoreDelayMs,
  },
  fast: { restoreBatchSize: 16, restoreDelayMs: 0 },
};

/** Which preset a stored pair is, or "custom" when it is none of them. */
export function restoreSpeedOf(settings: Pick<Settings, "restoreBatchSize" | "restoreDelayMs">): RestoreSpeed | "custom" {
  for (const [name, pair] of Object.entries(RESTORE_SPEEDS) as [RestoreSpeed, (typeof RESTORE_SPEEDS)[RestoreSpeed]][]) {
    if (pair.restoreBatchSize === settings.restoreBatchSize && pair.restoreDelayMs === settings.restoreDelayMs) {
      return name;
    }
  }
  return "custom";
}

/**
 * Bounds for the numeric settings. A value outside its range falls back to the
 * default rather than being clamped: clamping would silently keep a value the
 * user never chose, and a restore delay of an hour is a typo, not an intention.
 */
const NUMERIC_LIMITS: Record<string, { min: number; max: number }> = {
  // Ten years. Past that the filter would drop nothing, so a larger number is a
  // typo rather than an intention.
  staleDays: { min: 0, max: 3650 },
  discardThreshold: { min: 0, max: 10_000 },
  restoreBatchSize: { min: 1, max: 100 },
  restoreDelayMs: { min: 0, max: 5_000 },
  autoSnapshotMinutes: { min: AUTO_SNAPSHOT_MINUTES_MIN, max: AUTO_SNAPSHOT_MINUTES_MAX },
  autoSnapshotKeep: { min: AUTO_SNAPSHOT_KEEP_MIN, max: AUTO_SNAPSHOT_KEEP_STORED_MAX },
  sleepAfterMinutes: { min: SLEEP_AFTER_MIN, max: SLEEP_AFTER_MAX },
  sleepKeepAwake: { min: 0, max: SLEEP_KEEP_AWAKE_MAX },
};

/**
 * Before ADR-058 the interval was stored in hours, with 0 meaning off, and up
 * to 100 automatic snapshots could be kept. Off becomes the default 30
 * minutes and any other number of hours is kept as that many minutes. A
 * stored keep count from 51 to 100 is left as it is, not lowered to the page's
 * ceiling of 50, because a lower count deletes snapshots on the next run. A
 * stored `autoSnapshotMinutes` wins over a stored `autoSnapshotHours`.
 */
function migrateLegacy(raw: Partial<Settings> & { autoSnapshotHours?: unknown }): Partial<Settings> {
  const next: Partial<Settings> & { autoSnapshotHours?: unknown } = { ...raw };
  if (next.autoSnapshotMinutes === undefined && typeof next.autoSnapshotHours === "number") {
    const hours = next.autoSnapshotHours;
    next.autoSnapshotMinutes = hours === 0 ? DEFAULT_SETTINGS.autoSnapshotMinutes : hours * 60;
  }
  delete next.autoSnapshotHours;
  return next;
}

/**
 * Always on since ADR-058, whatever is stored: the recovery copy, recovering a
 * suspender's real address, opening restored tabs asleep, and restore speed at
 * Balanced. The fields stay in the type so older stored settings still read,
 * and so callers that pass them on keep compiling, but no stored value can
 * turn any of them off.
 */
function applyAlwaysOn(settings: Settings): void {
  settings.recoveryCopy = true;
  settings.recoverSuspended = true;
  settings.unloadRestored = true;
  settings.restoreBatchSize = RESTORE_SPEEDS.balanced.restoreBatchSize;
  settings.restoreDelayMs = RESTORE_SPEEDS.balanced.restoreDelayMs;
}

const STORAGE_KEY = "settings";

export async function loadSettings(adapter: BrowserAdapter): Promise<Settings> {
  const stored = await adapter.storageGet({ [STORAGE_KEY]: {} as Partial<Settings> });
  const raw = stored[STORAGE_KEY] as Partial<Settings> | undefined;
  return mergeSettings(raw);
}

/**
 * Writes are serialised through one chain. Every control on the options page
 * writes the moment it changes, and two of them changing within a millisecond
 * would otherwise both read the same stored object and the second would write
 * the first's change back out.
 */
let writes: Promise<unknown> = Promise.resolve();

export async function saveSettings(
  adapter: BrowserAdapter,
  patch: Partial<Settings>,
): Promise<Settings> {
  const next = writes.then(async () => {
    const current = await loadSettings(adapter);
    const merged = mergeSettings({ ...current, ...patch });
    await adapter.storageSet({ [STORAGE_KEY]: merged });
    return merged;
  });
  // The chain must survive a failed write, or every later write is skipped.
  writes = next.catch(() => undefined);
  return await next;
}

/** Unknown keys are dropped and unknown values fall back to the default. */
export function mergeSettings(stored: Partial<Settings> | undefined): Settings {
  const merged = { ...DEFAULT_SETTINGS };
  if (!stored || typeof stored !== "object") return merged;
  const raw = migrateLegacy(stored);
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) continue;
    // Narrowing per key would need a switch of no value: the type check above
    // plus the enum guards below are the contract.
    (merged as unknown as Record<string, unknown>)[key] = value;
  }
  if (!["all_windows", "current_window", "current_tab", "selection"].includes(merged.scope)) {
    merged.scope = DEFAULT_SETTINGS.scope;
  }
  if (!["tabspack", "urls", "flatjson"].includes(merged.format)) {
    merged.format = DEFAULT_SETTINGS.format;
  }
  if (!["natural", "title", "url", "domain"].includes(merged.sort)) {
    merged.sort = DEFAULT_SETTINGS.sort;
  }
  if (!["new_windows", "current_window"].includes(merged.restoreTarget)) {
    merged.restoreTarget = DEFAULT_SETTINGS.restoreTarget;
  }
  if (!["site", "title", "custom"].includes(merged.sortMode)) {
    merged.sortMode = DEFAULT_SETTINGS.sortMode;
  }
  if (!["system", "light", "dark"].includes(merged.theme)) {
    merged.theme = DEFAULT_SETTINGS.theme;
  }
  for (const [key, limit] of Object.entries(NUMERIC_LIMITS)) {
    const current = (merged as unknown as Record<string, unknown>)[key];
    const fallback = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key];
    const usable =
      typeof current === "number" &&
      Number.isFinite(current) &&
      current >= limit.min &&
      current <= limit.max;
    (merged as unknown as Record<string, unknown>)[key] = usable ? Math.round(current) : fallback;
  }
  applyAlwaysOn(merged);
  return merged;
}
