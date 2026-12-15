// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Copying and moving tabs between windows, on this browser or on another of the
 * person's devices: task T-723, ADR-060, docs/plans/sessions-redesign.md lane 2.
 *
 * The Sessions page (lane 1) is built against the types in this file; they do
 * not change without both lanes agreeing.
 *
 * The four cases, and what a move waits for before it removes anything:
 *
 *   | From         | To           | Copy                      | Move                                                   |
 *   |--------------|--------------|---------------------------|--------------------------------------------------------|
 *   | this browser | this browser | new tabs, asleep          | `tabs.move`, the tab as it is                          |
 *   | other device | this browser | new tabs here, asleep     | new tabs here, then a `close` to the source             |
 *   | this browser | other device | an `open` to the target   | an `open`; the tabs here close once the copy is there  |
 *   | other device | other device | an `open` to the target   | an `open`; a `close` to the source once the copy is there |
 *
 * "Once the copy is there" is `checkMoves` in sync/inbox.ts: the target has
 * marked the `open` done and the tabs with the address in its own record have
 * risen by the number sent, counted from the record read here when the move
 * was sent. Undo is offered only when everything happened inside this browser.
 */
import type { BrowserAdapter } from "./adapter/types.js";
import {
  createAsleep,
  localWindows,
  moveBaseline,
  recordMove,
  refusalsOf,
  sendCommand,
  type CloseEntry,
  type CommandTab,
  type LocalWindow,
  type WindowSpec,
} from "./sync/inbox.js";
import { openDevice } from "./sync/engine.js";
import { loadState } from "./sync/state.js";
import type { Session } from "../types/session.js";
import { createTransport, type SyncError, type SyncTransport } from "./sync/transport.js";
import { judgeUrl } from "./urls.js";

/** One chosen tab, wherever it lives. `w` and `t` are positions in that device's own capture. */
export interface TabPick {
  deviceId: string;
  w: number;
  t: number;
  /** The address to open: for a tab parked by a suspender, the page it stands for (ADR-023). */
  url: string;
  /**
   * The address the source device holds, when it differs from `url`: the
   * suspender's own page. A move closes the source by this address, because
   * that is what is really there.
   */
  sourceUrl?: string;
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
 * The device id that always means this browser, signed in or not. This
 * browser's own sync device id means the same. A pick carrying a `tabId` is
 * this browser's whatever its device id says.
 */
export const THIS_BROWSER = "this";

export function isThisBrowser(deviceId: string, ownDeviceId: string | null): boolean {
  return deviceId === THIS_BROWSER || (ownDeviceId !== null && ownDeviceId !== "" && deviceId === ownDeviceId);
}

/**
 * Copies, or with `move` moves, the picks to the destination. A move never
 * removes a source tab before its copy is confirmed (ADR-060).
 *
 * `w` and `t` are positions in the capture the sync record is made from: for
 * this browser, `localWindows` in sync/inbox.ts gives the same order.
 */
export async function transferTabs(
  adapter: BrowserAdapter,
  picks: TabPick[],
  destination: Destination,
  move: boolean,
  transport: SyncTransport = createTransport(),
  now = Date.now(),
): Promise<TransferResult> {
  const result: TransferResult = { done: 0, pending: 0, failed: [] };
  if (picks.length === 0) return result;
  const own = (await loadState(adapter))?.deviceId ?? null;

  const local = picks.filter((pick) => pick.tabId !== undefined || isThisBrowser(pick.deviceId, own));
  const remote = new Map<string, TabPick[]>();
  for (const pick of picks) {
    if (local.includes(pick)) continue;
    remote.set(pick.deviceId, [...(remote.get(pick.deviceId) ?? []), pick]);
  }

  if (isThisBrowser(destination.deviceId, own)) {
    const layout = await localWindows(adapter);
    const into = destination.w === "new" ? "new" : windowIdAt(layout, destination.w);
    if (into === null) {
      for (const pick of picks) result.failed.push({ url: pick.url, reason: "not_found" });
      return result;
    }
    const undos: (() => Promise<void>)[] = [];
    if (local.length > 0) {
      if (move) undos.push(await moveHere(adapter, layout, local, into, result));
      else undos.push(await copyHere(adapter, local, into, result, now).then((made) => made.undo));
    }
    for (const [deviceId, group] of remote) {
      const made = await copyHere(adapter, group, into, result, now);
      if (!move || made.opened.length === 0) continue;
      // The copies exist here now, so the source may go. The source checks
      // each address again before it closes anything.
      const sent = await sendCommand(adapter, transport, deviceId, { v: 1, op: "close", tabs: made.opened.map(closeEntry) }, now);
      if (!sent.ok) for (const pick of made.opened) result.failed.push({ url: pick.url, reason: reasonOf(sent.error) });
    }
    if (remote.size === 0) {
      result.undo = async () => {
        for (const undo of undos.reverse()) await undo();
      };
    }
    return result;
  }

  // To another device: one `open` for every pick, wherever it came from.
  const sendable: TabPick[] = [];
  for (const pick of picks) {
    // Only what no browser may open is refused here; `file:` is the target's call.
    if (judgeUrl(pick.url, { fileAccess: true }).openable) sendable.push(pick);
    else result.failed.push({ url: pick.url, reason: "unopenable" });
  }
  if (sendable.length === 0) return result;

  // The target's record: its window for the address, and for a move what it
  // already holds, which the copy is counted from. A move to a device whose
  // record cannot be read is not sent, because nothing could confirm it.
  let record: Session | null = null;
  if (move || destination.w !== "new") {
    const opened = await openDevice(adapter, transport, destination.deviceId, { recoverSuspended: false, now });
    if (!opened.ok) {
      const reason: TransferFailure =
        opened.reason === "transport" ? reasonOf(opened.error) : opened.reason === "not_ready" ? "not_ready" : "not_found";
      for (const pick of sendable) result.failed.push({ url: pick.url, reason });
      return result;
    }
    record = opened.session;
  }
  let spec: WindowSpec | null = "new";
  if (destination.w !== "new") spec = record ? specOf(record, destination.w) : null;
  if (spec === null) {
    for (const pick of sendable) result.failed.push({ url: pick.url, reason: "not_found" });
    return result;
  }
  const urls = [...new Set(sendable.map((pick) => pick.url))];
  // Taken before sending, so the copy this command makes is not in it.
  const baseline = move && record ? await moveBaseline(adapter, destination.deviceId, record, urls) : {};
  const tabs: CommandTab[] = sendable.map((pick) => ({ url: pick.url, title: pick.title ?? "", pinned: pick.pinned === true }));
  const sent = await sendCommand(adapter, transport, destination.deviceId, { v: 1, op: "open", window: spec, tabs }, now);
  if (!sent.ok) {
    for (const pick of sendable) result.failed.push({ url: pick.url, reason: reasonOf(sent.error) });
    return result;
  }
  result.pending += sendable.length;
  if (!move) return result;

  const layout = local.length > 0 ? await localWindows(adapter) : [];
  const localSources: { tabId: number; url: string; sentUrl?: string }[] = [];
  const remoteSources = new Map<string, (CloseEntry & { sentUrl?: string })[]>();
  for (const pick of sendable) {
    if (local.includes(pick)) {
      const tabId = liveTabId(layout, pick);
      // Sent, but with no tab here to close later: the copy still arrives.
      if (tabId === null) result.failed.push({ url: pick.url, reason: "not_found" });
      else localSources.push({ tabId, ...sourceAddress(pick) });
    } else {
      remoteSources.set(pick.deviceId, [...(remoteSources.get(pick.deviceId) ?? []), { ...closeEntry(pick), ...sourceAddress(pick) }]);
    }
  }
  const counts: Record<string, number> = {};
  for (const pick of sendable) counts[pick.url] = (counts[pick.url] ?? 0) + 1;
  const base = {
    commandId: sent.commandId,
    targetDeviceId: destination.deviceId,
    createdAt: now,
    openDone: false,
    baseline,
    sent: counts,
  };
  if (localSources.length > 0) await recordMove(adapter, { ...base, source: { kind: "local", tabs: localSources } });
  for (const [deviceId, entries] of remoteSources) {
    await recordMove(adapter, { ...base, source: { kind: "remote", deviceId, tabs: entries } });
  }
  return result;
}

/** A window on another device as the sender addresses it: position, first address and tab count in its record. */
function specOf(record: Session, w: number): WindowSpec | null {
  const win = record.windows[w];
  if (!win || win.tabs.length === 0) return null;
  return { w, firstUrl: win.tabs[0]?.url ?? "", count: win.tabs.length };
}

function windowIdAt(layout: LocalWindow[], w: number): number | null {
  const win = layout[w];
  return win && win.windowId >= 0 ? win.windowId : null;
}

/** A local pick's live tab: its id when it has one, else the tab at its position when the address matches. */
function liveTabId(layout: LocalWindow[], pick: TabPick): number | null {
  if (pick.tabId !== undefined) return pick.tabId;
  const at = layout[pick.w]?.tabs[pick.t];
  return at && at.tabId >= 0 && at.url === (pick.sourceUrl ?? pick.url) ? at.tabId : null;
}

/** A close addresses the tab as the source holds it. */
function closeEntry(pick: TabPick): CloseEntry {
  return { w: pick.w, t: pick.t, url: pick.sourceUrl ?? pick.url };
}

/** A pending move's source: the address there, and the one sent when it differs. */
function sourceAddress(pick: TabPick): { url: string; sentUrl?: string } {
  return pick.sourceUrl !== undefined && pick.sourceUrl !== pick.url ? { url: pick.sourceUrl, sentUrl: pick.url } : { url: pick.url };
}

function reasonOf(error: SyncError): TransferFailure {
  // Signed out, or no key: there is no sync to send through.
  return error.code === "unauthorized" && error.status === 0 ? "not_ready" : "transport";
}

/**
 * New tabs here, asleep. Answers the picks that opened, so a move from
 * another device closes only those at the source, and an undo that closes
 * what it made.
 */
async function copyHere(
  adapter: BrowserAdapter,
  picks: TabPick[],
  into: number | "new",
  result: TransferResult,
  now: number,
): Promise<{ opened: TabPick[]; undo: () => Promise<void> }> {
  const made = await createAsleep(
    adapter,
    picks.map((pick) => ({ url: pick.url, title: pick.title ?? "", pinned: pick.pinned === true })),
    into,
    now,
  );
  result.done += made.report.restored;
  const refused = refusalsOf(made.report);
  result.failed.push(...refused);
  // One refusal per address: the rest with that address opened.
  const left = refused.map((entry) => entry.url);
  const opened = picks.filter((pick) => {
    const at = left.indexOf(pick.url);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
  return {
    opened,
    undo: async () => {
      for (const tabId of made.tabIds) await adapter.removeTabs([tabId]).catch(() => undefined);
    },
  };
}

/**
 * Moves this browser's own tabs with `tabs.move`, which keeps each tab as it
 * is, loaded or asleep. A new window is opened with a blank tab that goes once
 * the moved tabs are in it. Answers the undo, which puts each tab back where
 * it was, or into one new window when its old window has closed.
 */
async function moveHere(
  adapter: BrowserAdapter,
  layout: LocalWindow[],
  picks: TabPick[],
  into: number | "new",
  result: TransferResult,
): Promise<() => Promise<void>> {
  const before: { tabId: number; windowId: number; index: number }[] = [];
  for (const pick of picks) {
    const tabId = liveTabId(layout, pick);
    const live = tabId === null ? null : await adapter.getTab(tabId).catch(() => null);
    // The window from the tab itself, else from the capture it was listed in.
    const windowId = live?.windowId ?? layout.find((win) => win.tabs.some((entry) => entry.tabId === tabId))?.windowId;
    if (tabId === null || !live || typeof windowId !== "number" || windowId < 0) {
      result.failed.push({ url: pick.url, reason: "not_found" });
      continue;
    }
    before.push({ tabId, windowId, index: live.index });
  }
  if (before.length === 0) return async () => undefined;

  let windowId: number;
  let placeholder: number | null = null;
  if (into === "new") {
    const made = await adapter.createWindow({ url: "about:blank" }).catch(() => null);
    if (!made || typeof made.id !== "number") {
      for (const entry of before) result.failed.push({ url: urlOf(picks, layout, entry.tabId), reason: "refused" });
      return async () => undefined;
    }
    windowId = made.id;
    placeholder = made.tabs?.[0]?.id ?? null;
  } else {
    windowId = into;
  }

  try {
    const moved = await adapter.moveTabs(
      before.map((entry) => entry.tabId),
      { windowId, index: -1 },
    );
    result.done += moved.length;
  } catch {
    for (const entry of before) result.failed.push({ url: urlOf(picks, layout, entry.tabId), reason: "refused" });
    if (placeholder !== null) await adapter.removeTabs([placeholder]).catch(() => undefined);
    return async () => undefined;
  }
  if (placeholder !== null) await adapter.removeTabs([placeholder]).catch(() => undefined);

  return async () => {
    const open = new Set((await adapter.getWindows(false)).map((win) => win.id));
    const homeless: number[] = [];
    // Lowest index first in each window, so every tab lands where it was.
    for (const entry of [...before].sort((a, b) => a.index - b.index)) {
      if (!open.has(entry.windowId)) {
        homeless.push(entry.tabId);
        continue;
      }
      await adapter.moveTabs([entry.tabId], { windowId: entry.windowId, index: entry.index }).catch(() => undefined);
    }
    if (homeless.length === 0) return;
    const made = await adapter.createWindow({ url: "about:blank" }).catch(() => null);
    if (!made || typeof made.id !== "number") return;
    await adapter.moveTabs(homeless, { windowId: made.id, index: -1 }).catch(() => undefined);
    const blank = made.tabs?.[0]?.id;
    if (typeof blank === "number") await adapter.removeTabs([blank]).catch(() => undefined);
  };
}

function urlOf(picks: TabPick[], layout: LocalWindow[], tabId: number): string {
  const pick = picks.find((candidate) => liveTabId(layout, candidate) === tabId);
  return pick?.url ?? "";
}
