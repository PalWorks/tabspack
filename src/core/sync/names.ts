// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Computer and profile names, inside the encrypted label: task T-724, ADR-059,
 * docs/plans/sessions-redesign.md lanes 2 and 4.
 *
 * The two readers are pure and final. `setDeviceNames` and `knownComputers`
 * are the interface the pages are built against; lane 2 replaces their bodies.
 */
import type { BrowserAdapter } from "../adapter/types.js";
import type { DeviceLabel, SyncCache } from "./state.js";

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

/** Stores this browser profile's names and uploads the label at once. Lane 2 builds it. */
export async function setDeviceNames(adapter: BrowserAdapter, names: { computer: string; profile: string }): Promise<boolean> {
  void adapter;
  void names;
  return false;
}
