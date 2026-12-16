// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worker's half of auto sleep, ADR-068: which events feed the clock, and
 * the two alarms. Everything it knows between wakes is in `storage.session`,
 * kept by `core/sleep-run.ts`; this file only routes.
 */
import type { BrowserAdapter } from "../core/adapter/types.js";
import {
  ALARM_SLEEP,
  ALARM_SLEEP_GROUPS,
  forgetTab,
  migrateIds,
  noteActivated,
  noteGroupCollapsed,
  reconcileSleep,
  runGroupSleep,
  runSleepCheck,
} from "../core/sleep-run.js";

export { ALARM_SLEEP, ALARM_SLEEP_GROUPS };

/** Install, update, browser start and any settings change: keep the alarm in step. */
export async function onStart(adapter: BrowserAdapter): Promise<void> {
  await reconcileSleep(adapter);
}

export async function onSettingsChanged(adapter: BrowserAdapter): Promise<void> {
  await reconcileSleep(adapter);
}

export async function onAlarm(adapter: BrowserAdapter, name: string): Promise<string> {
  if (name === ALARM_SLEEP_GROUPS) return await runGroupSleep(adapter);
  return await runSleepCheck(adapter);
}

export async function onTabActivated(adapter: BrowserAdapter, tabId: number, windowId: number): Promise<void> {
  await noteActivated(adapter, tabId, windowId);
}

export async function onTabRemoved(adapter: BrowserAdapter, tabId: number): Promise<void> {
  await forgetTab(adapter, tabId);
}

export async function onTabReplaced(adapter: BrowserAdapter, added: number, removed: number): Promise<void> {
  await migrateIds(adapter, [{ from: removed, to: added }]);
}

export async function onGroupCollapsed(adapter: BrowserAdapter, groupId: number, collapsed: boolean): Promise<void> {
  await noteGroupCollapsed(adapter, groupId, collapsed);
}
