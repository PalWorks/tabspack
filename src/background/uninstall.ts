// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The worker's half of the uninstall page, T-729 and ADR-064: notes the day of
 * install and keeps the address the browser opens on removal current. Every
 * decision is in `core/uninstall.ts`.
 */
import type { BrowserAdapter } from "../core/adapter/types.js";
import { syncStatus } from "../core/sync/engine.js";
import { STATE_KEY, TOKEN_KEY } from "../core/sync/state.js";
import { affectsUninstallUrl, noteInstall, refreshUninstallUrl } from "../core/uninstall.js";

const syncOn = (adapter: BrowserAdapter) => async (): Promise<boolean> => (await syncStatus(adapter)).kind !== "signed_out";

/** An install, an update or a browser start. */
export async function onStart(adapter: BrowserAdapter, reason?: string): Promise<void> {
  if (reason === "install") await noteInstall(adapter);
  await refreshUninstallUrl(adapter, syncOn(adapter));
}

/**
 * A permission or Firefox's data consent was taken back, which can happen in
 * the browser's own add-on settings without any stored value changing. With
 * the consent gone the usage id must leave the address at once.
 */
export async function onPermissionsRemoved(adapter: BrowserAdapter): Promise<void> {
  await refreshUninstallUrl(adapter, syncOn(adapter));
}

/** Stored data changed: the address is set again when it could have changed. */
export async function onStorageChanged(adapter: BrowserAdapter, keys: string[]): Promise<void> {
  if (!affectsUninstallUrl(keys, [STATE_KEY, TOKEN_KEY])) return;
  await refreshUninstallUrl(adapter, syncOn(adapter));
}
