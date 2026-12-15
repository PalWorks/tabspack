// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Computer and profile names, inside the encrypted label: task T-724, ADR-059,
 * docs/plans/sessions-redesign.md lanes 2 and 4.
 *
 * The two readers are pure. `setDeviceNames`, `knownComputers`, `deviceNames`
 * and `setNamesConfirmed` are what the pages call: the naming card asks once,
 * right after this browser profile gets the key, and `deviceNames(...).confirmed`
 * says whether it already has.
 */
import type { BrowserAdapter } from "../adapter/types.js";
import { applyDeviceNames, effectiveNames } from "./engine.js";
import { sendRenames } from "./inbox.js";
import { loadState, saveState, type DeviceLabel, type SyncCache } from "./state.js";
import { createTransport, type SyncTransport } from "./transport.js";

/** The profile name a label without one reads as. */
export const DEFAULT_PROFILE = "Default";

/** The computer a device is on: the label's `computer`, else its older `name`. */
export function labelComputer(label: DeviceLabel | null): string {
  return (label?.computer ?? "").trim() || (label?.name ?? "").trim();
}

/** The browser profile's name, "Default" when the label has none. */
export function labelProfile(label: DeviceLabel | null): string {
  return (label?.profile ?? "").trim() || DEFAULT_PROFILE;
}

/** Every computer name the account's labels mention, once each, in list order. */
export function knownComputers(cache: SyncCache | null): string[] {
  const seen = new Set<string>();
  for (const device of cache?.devices ?? []) {
    const name = labelComputer(device.label);
    if (name) seen.add(name);
  }
  return [...seen];
}

/**
 * Stores this browser profile's names and uploads the label at once, so the
 * other devices see them without waiting for a tab change. An empty name keeps
 * the current one (or its default). Also marks the naming card answered.
 *
 * True when the names were stored. The upload is best effort: a device without
 * the key yet, or offline, sends the new label with its next upload, which the
 * failed attempt has already scheduled. False only when signed out.
 *
 * A computer name is stored per browser profile, so renaming the computer here
 * also sends a `rename` to every other device whose label names the old
 * computer (ADR-059, amended), and their names follow. Only when the old name
 * was one the person gave: two computers both still called "Linux computer"
 * by default are not one computer. Best effort, like the upload.
 */
export async function setDeviceNames(
  adapter: BrowserAdapter,
  names: { computer: string; profile: string },
  transport: SyncTransport = createTransport(),
  now = Date.now(),
): Promise<boolean> {
  const before = await loadState(adapter);
  const from = before?.computer.trim() ?? "";
  const outcome = await applyDeviceNames(adapter, transport, names, now);
  if (outcome.decision === "signed_out") return false;
  const after = await loadState(adapter);
  const to = after?.computer.trim() ?? "";
  if (from !== "" && to !== "" && from !== to) await sendRenames(adapter, transport, from, to, now).catch(() => 0);
  return true;
}

/**
 * This browser profile's names as the label carries them, defaults included,
 * and whether the naming card has been answered. Null when signed out.
 */
export async function deviceNames(adapter: BrowserAdapter): Promise<{ computer: string; profile: string; confirmed: boolean } | null> {
  const state = await loadState(adapter);
  if (!state) return null;
  return { ...(await effectiveNames(adapter, state)), confirmed: state.namesConfirmed };
}

/**
 * Closing the naming card keeps the defaults and is an answer too, so it is not
 * asked again on this browser profile. False when signed out.
 */
export async function setNamesConfirmed(adapter: BrowserAdapter, confirmed = true): Promise<boolean> {
  const state = await loadState(adapter);
  if (!state) return false;
  if (state.namesConfirmed !== confirmed) await saveState(adapter, { ...state, namesConfirmed: confirmed });
  return true;
}
