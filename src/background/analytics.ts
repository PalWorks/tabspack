// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worker's half of anonymous usage counts, T-728 and ADR-063: the install
 * and update events, the daily active ping, and the flush alarm that sends a
 * batch. Every decision is in `core/analytics.ts`; the request is
 * `sendEvents` in `core/relay.ts`. With counting off, each of these clears
 * what is left and sends nothing.
 */
import type { BrowserAdapter } from "../core/adapter/types.js";
import { ALARM_DAILY, ALARM_FLUSH, ensureDailyAlarm, flushEvents, noteActiveDay, track } from "../core/analytics.js";
import { sendEvents } from "../core/relay.js";

export { ALARM_DAILY, ALARM_FLUSH };

/** An install or an update: one event, then the daily ping and its alarm. */
export async function onInstalled(adapter: BrowserAdapter, reason: string | undefined): Promise<void> {
  if (reason === "install") await track(adapter, "installed");
  else if (reason === "update") await track(adapter, "updated");
  await onStart(adapter);
}

/** A browser start, or the worker's first run after an install or update. */
export async function onStart(adapter: BrowserAdapter): Promise<void> {
  await ensureDailyAlarm(adapter);
  await noteActiveDay(adapter);
}

export async function onAlarm(adapter: BrowserAdapter, name: string): Promise<string> {
  if (name === ALARM_DAILY) {
    const noted = await noteActiveDay(adapter);
    return `analytics: ${noted ? "daily ping queued" : "nothing to note"}`;
  }
  return `analytics: ${await flushEvents(adapter, (batch) => sendEvents(batch))}`;
}

/** The switch changed in Settings: arm or clear the alarms to match. */
export async function onSwitchChanged(adapter: BrowserAdapter): Promise<void> {
  await ensureDailyAlarm(adapter);
}
