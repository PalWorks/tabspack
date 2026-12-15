// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worker's half of the opened-at note, ADR-055: stamp a tab when it is
 * created, forget it when it is closed by hand, and rebuild the note at a
 * browser start (by address, since ids restart) and at an install or update
 * (by id). Every change is a read and a write of one storage key, so they run
 * one at a time: a session restore creates dozens of tabs in the same moment,
 * and two interleaved writes would lose stamps.
 */
import type { BrowserAdapter } from "../core/adapter/types.js";
import { noteCreated, noteRemoved, reconcile } from "../core/opened.js";

let queue: Promise<unknown> = Promise.resolve();

function serial(run: () => Promise<unknown>): Promise<void> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next.then(() => undefined);
}

export function onTabCreated(adapter: BrowserAdapter, tab: { id: number; url: string; incognito?: boolean }): Promise<void> {
  return serial(() => noteCreated(adapter, tab));
}

export function onTabRemoved(adapter: BrowserAdapter, tabId: number, windowClosing: boolean): Promise<void> {
  return serial(() => noteRemoved(adapter, tabId, windowClosing));
}

/** `restart`: a new browser session, where only the address links a tab to its old note. */
export function onSession(adapter: BrowserAdapter, restart: boolean): Promise<void> {
  return serial(() => reconcile(adapter, restart));
}

/**
 * Before a capture: brings the addresses up to date, so the note a browser
 * restart carries over by address matches what the tabs last showed.
 */
export function refresh(adapter: BrowserAdapter): Promise<void> {
  return serial(() => reconcile(adapter, false));
}
