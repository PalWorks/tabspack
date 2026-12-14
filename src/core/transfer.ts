// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Copying and moving tabs between windows, on this browser or on another of the
 * person's devices: task T-723, ADR-060, docs/plans/sessions-redesign.md lane 2.
 *
 * This file is the interface the Sessions page (lane 1) is built against. Lane 2
 * replaces the body of `transferTabs`; the types do not change without both
 * lanes agreeing.
 */
import type { BrowserAdapter } from "./adapter/types.js";

/** One chosen tab, wherever it lives. `w` and `t` are positions in that device's own capture. */
export interface TabPick {
  deviceId: string;
  w: number;
  t: number;
  url: string;
  title?: string;
  pinned?: boolean;
  /** The live tab id. Present only for tabs of this browser. */
  tabId?: number;
}

/** Where the tabs go: a window by its position in that device's capture, or a new window. */
export interface Destination {
  deviceId: string;
  w: number | "new";
}

export type TransferFailure = "unopenable" | "refused" | "not_found" | "transport" | "not_ready";

export interface TransferResult {
  /** Tabs copied or moved now. */
  done: number;
  /** Tabs waiting on another device to pick the command up. */
  pending: number;
  failed: { url: string; reason: TransferFailure }[];
  /** Present only when every change happened inside this browser. */
  undo?: () => Promise<void>;
}

/**
 * Copies, or with `move` moves, the picks to the destination. A move never
 * removes a source tab before its copy is confirmed (ADR-060).
 */
export async function transferTabs(
  adapter: BrowserAdapter,
  picks: TabPick[],
  destination: Destination,
  move: boolean,
): Promise<TransferResult> {
  void adapter;
  void destination;
  void move;
  return { done: 0, pending: 0, failed: picks.map((pick) => ({ url: pick.url, reason: "not_ready" })) };
}
