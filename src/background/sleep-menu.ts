// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sleep from the keyboard and from a right-click, ADR-068 and ADR-069.
 *
 * Commands have no default keys: Chrome allows four suggested keys and three
 * are taken. The right-click items show on the page and on the toolbar
 * button, and on Firefox also on the tab strip, where a click may be on a tab
 * that is not in front, so every action takes the tab the menu was used on.
 * The two checkbox items follow the tab: refreshed when a tab is activated,
 * a window gains focus, the tab in front changes address, and on Firefox when
 * the menu is about to show.
 */
import type { BrowserAdapter, MenuTarget } from "../core/adapter/types.js";
import { track } from "../core/analytics.js";
import {
  neverSleepSite,
  onNeverList,
  removeNeverSite,
  sleepScope,
  sleepThisTab,
  toggleKeepAwake,
  type SleepScope,
} from "../core/sleep-run.js";
import { applySort, undoSort, type SortOutcome } from "../core/sort-run.js";

export const SLEEP_COMMANDS = ["sleep-tab", "sleep-others", "sleep-right", "sleep-other-windows", "keep-awake"] as const;

const MENU = {
  sleepTab: "sleep-tab",
  sleepOthers: "sleep-others",
  keepAwake: "keep-awake",
  neverSite: "never-site",
  sortWindow: "sort-window",
} as const;

export const SORT_COMMANDS = ["sort-window", "undo-sort"] as const;

/** Sort this window, or Undo, from the keyboard or a right-click: ADR-070. */
export async function runSortAction(
  adapter: BrowserAdapter,
  action: (typeof SORT_COMMANDS)[number],
  via: "command" | "menu",
  target?: MenuTarget,
): Promise<SleepOutcome> {
  let outcome: SortOutcome;
  if (action === "undo-sort") {
    outcome = await undoSort(adapter);
  } else {
    const tab = await resolve(adapter, target);
    if (!tab) return { tabs: 0, detail: adapter.getMessage("sortExpired") };
    outcome = await applySort(adapter, tab.windowId);
    if (outcome.ok) void track(adapter, "sort_used", { via });
  }
  if (!outcome.ok) {
    return { tabs: 0, detail: outcome.reason === "busy" ? adapter.getMessage("sortBusy") : adapter.getMessage("sortExpired") };
  }
  const count = String(outcome.result.moved);
  return {
    tabs: outcome.result.moved,
    detail: action === "undo-sort" ? adapter.getMessage("sortUndone") : adapter.getMessage("sortDone", [count]),
  };
}

export interface SleepOutcome {
  tabs: number;
  detail: string;
}

/** The tab an action is about: the one given, else the tab in front of the last focused window. */
async function resolve(adapter: BrowserAdapter, target?: MenuTarget): Promise<{ tabId: number; windowId: number; url: string } | null> {
  if (target?.tabId !== null && target?.tabId !== undefined) {
    const tab = await adapter.getTab(target.tabId);
    if (tab && typeof tab.id === "number" && typeof tab.windowId === "number") return { tabId: tab.id, windowId: tab.windowId, url: tab.url ?? "" };
  }
  const [front] = await adapter.queryTabs({ active: true, currentWindow: true });
  if (!front || typeof front.id !== "number" || typeof front.windowId !== "number") return null;
  return { tabId: front.id, windowId: front.windowId, url: front.url ?? "" };
}

function slept(adapter: BrowserAdapter, count: number): SleepOutcome {
  return { tabs: count, detail: adapter.getMessage("badgeSleptTabs", [String(count)]) };
}

/** A keyboard command, or a menu item with the same meaning. */
export async function runSleepAction(
  adapter: BrowserAdapter,
  action: (typeof SLEEP_COMMANDS)[number],
  via: "command" | "menu",
  target?: MenuTarget,
): Promise<SleepOutcome> {
  const tab = await resolve(adapter, target);
  if (!tab) return { tabs: 0, detail: adapter.getMessage("sleepRefused") };
  if (action === "keep-awake") {
    const kept = await toggleKeepAwake(adapter, tab.tabId);
    await refreshMenu(adapter, target);
    return { tabs: 1, detail: kept ? adapter.getMessage("badgeKeptAwake") : adapter.getMessage("badgeAllowed") };
  }
  void track(adapter, "sleep_used", { via });
  if (action === "sleep-tab") {
    const outcome = await sleepThisTab(adapter, tab.tabId);
    if (outcome === "slept") return slept(adapter, 1);
    return { tabs: 0, detail: outcome === "only-tab" ? adapter.getMessage("sleepOnlyTab") : adapter.getMessage("sleepRefused") };
  }
  const scope: SleepScope = action === "sleep-others" ? "others" : action === "sleep-right" ? "right" : "otherWindows";
  return slept(adapter, await sleepScope(adapter, scope, tab.windowId, tab.tabId));
}

/** Installs the right-click items. Safe to call on every worker start: the list is replaced, not added to. */
export async function installMenu(adapter: BrowserAdapter): Promise<void> {
  if (!adapter.menuSupport().menus) return;
  const contexts: ("page" | "action" | "tab")[] = ["page", "action", "tab"];
  await adapter.menusReplace([
    { id: MENU.sleepTab, title: adapter.getMessage("menuSleepTab"), contexts },
    { id: MENU.sleepOthers, title: adapter.getMessage("sleepOthers"), contexts },
    { id: MENU.keepAwake, title: adapter.getMessage("sleepKeepThis"), type: "checkbox", checked: false, contexts },
    { id: MENU.neverSite, title: adapter.getMessage("menuNeverSiteAny"), type: "checkbox", checked: false, contexts },
    { id: MENU.sortWindow, title: adapter.getMessage("menuSortWindow"), contexts },
  ]);
  await refreshMenu(adapter);
}

/** The checkbox items as they stand for this tab. */
export async function refreshMenu(adapter: BrowserAdapter, target?: MenuTarget): Promise<void> {
  if (!adapter.menuSupport().menus) return;
  const tab = await resolve(adapter, target);
  if (!tab) return;
  const raw = await adapter.getTab(tab.tabId);
  const marks = await adapter.sessionGet("sleepMarks");
  const kept = raw?.autoDiscardable === false || (Array.isArray(marks) && marks.includes(tab.tabId));
  await adapter.menusUpdate(MENU.keepAwake, { checked: kept });
  let host = "";
  try {
    host = /^https?:/.test(tab.url) ? new URL(tab.url).hostname.replace(/^www\./, "") : "";
  } catch {
    host = "";
  }
  await adapter.menusUpdate(MENU.neverSite, {
    visible: host !== "",
    title: host ? adapter.getMessage("menuNeverSite", [host]) : adapter.getMessage("menuNeverSiteAny"),
    checked: host ? await onNeverList(adapter, tab.url) : false,
  });
}

/** A right-click item chosen. */
export async function onMenuClicked(adapter: BrowserAdapter, id: string, checked: boolean | undefined, target: MenuTarget): Promise<SleepOutcome | null> {
  if (id === MENU.sleepTab) return await runSleepAction(adapter, "sleep-tab", "menu", target);
  if (id === MENU.sleepOthers) return await runSleepAction(adapter, "sleep-others", "menu", target);
  if (id === MENU.keepAwake) return await runSleepAction(adapter, "keep-awake", "menu", target);
  if (id === MENU.sortWindow) return await runSortAction(adapter, "sort-window", "menu", target);
  if (id === MENU.neverSite) {
    const tab = await resolve(adapter, target);
    if (!tab) return null;
    if (checked === false) await removeNeverSite(adapter, tab.url);
    else await neverSleepSite(adapter, tab.url);
    await refreshMenu(adapter, target);
    return null;
  }
  return null;
}
