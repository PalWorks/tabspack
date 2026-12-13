// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worker's half of sync, task T-719: a tab change schedules the upload
 * decision for 30 seconds later, and the alarm runs it. docs/SYNC.md section 6.
 *
 * Like durability, it keeps nothing between wakes. A device that is not signed
 * in pays one storage read per tab event and makes no request, ever: the
 * engine stops before the transport is touched.
 */
import type { BrowserAdapter } from "../core/adapter/types.js";
import { ALARM_SYNC, listJoinRequests, runSync, scheduleSync } from "../core/sync/engine.js";
import { createTransport } from "../core/sync/transport.js";

export { ALARM_SYNC };

export async function onTabsChanged(adapter: BrowserAdapter, change: { closing: boolean }): Promise<void> {
  // A window closing is also what a browser shutting down looks like. The next
  // real change schedules the upload.
  if (change.closing) return;
  await scheduleSync(adapter);
}

export async function onAlarm(adapter: BrowserAdapter): Promise<string> {
  const transport = createTransport();
  const outcome = await runSync(adapter, transport);
  // T-720: a browser waiting for approval puts a dot on the badge, so the
  // person notices without opening TabsPack. Only after an upload went
  // through, so a device that cannot reach the server asks nothing more.
  let waiting = "";
  if (outcome.decision === "uploaded") {
    const joins = await listJoinRequests(adapter, transport);
    if (joins.ok && joins.value.length > 0) waiting = `, ${joins.value.length} waiting for approval`;
  }
  return `sync: ${outcome.decision}${outcome.error ? ` (${outcome.error.code})` : ""}${waiting}`;
}
