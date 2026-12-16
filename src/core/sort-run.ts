// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sort this window, the side that talks to the browser: ADR-070.
 *
 * `applySort` runs where it was asked, in the popup's click handler or in the
 * worker for a command or a right-click item; there is no message protocol
 * (the worker still answers none). It takes a lock for the window, plans with
 * `sort-window.ts`, closes duplicates when that setting is on, moves the tabs
 * one by one into their places, puts back any group membership the moves
 * changed, reads the window again, and reports what did not land where
 * planned. A sort is not a transaction: a tab closed half way is skipped and
 * said, and Undo puts back what can be put back.
 *
 * Kept in `storage.session` for 30 seconds: the Undo record (the window's tab
 * ids in order with their groups, and for each closed duplicate its address,
 * title, place, group and pinned state). The last result line is kept for 5
 * minutes so the next popup can say it.
 */
import type { BrowserAdapter, RawTab } from "./adapter/types.js";
import { track } from "./analytics.js";
import { loadSettings, type Settings } from "./settings.js";
import { duplicatesToClose, planSort, type SortTab } from "./sort-window.js";
import { createAsleep } from "./sync/inbox.js";
import { unsuspend } from "./unsuspend.js";

export const UNDO_MS = 30_000;
export const RESULT_MS = 5 * 60_000;
const LOCK_MS = 30_000;

const K = { lock: "sortLock", undo: "sortUndo", result: "sortResult" } as const;

export interface SortUndo {
  windowId: number;
  at: number;
  order: { id: number; groupId: number }[];
  closed: { id: number; url: string; title: string; groupId: number; pinned: boolean }[];
}

export interface SortResult {
  windowId: number;
  at: number;
  /** Tabs moved into a new place. */
  moved: number;
  /** Duplicates closed. */
  closed: number;
  /** Tabs that did not end where planned: closed meanwhile, or refused. */
  missed: number;
  kind: "sort" | "undo";
}

export type SortOutcome = { ok: true; result: SortResult } | { ok: false; reason: "busy" | "no-window" | "nothing" | "expired" };

function toSortTab(raw: RawTab): SortTab | null {
  if (typeof raw.id !== "number") return null;
  const url = raw.url || raw.pendingUrl || "";
  return {
    id: raw.id,
    index: raw.index,
    // A suspender's wrapper sorts under the page it stands for, never under the suspender: ADR-023.
    url: unsuspend(url, raw.title)?.url ?? url,
    title: raw.title ?? "",
    pinned: raw.pinned === true,
    groupId: typeof raw.groupId === "number" ? raw.groupId : -1,
    active: raw.active === true,
    audible: raw.audible === true,
    ...(raw.cookieStoreId ? { cookieStoreId: raw.cookieStoreId } : {}),
  };
}

async function windowTabs(adapter: BrowserAdapter, windowId: number): Promise<RawTab[]> {
  return (await adapter.queryTabs({ windowId })).slice().sort((a, b) => a.index - b.index);
}

async function withLock<T>(adapter: BrowserAdapter, windowId: number, run: () => Promise<T>): Promise<T | "busy"> {
  const locks = ((await adapter.sessionGet(K.lock)) as Record<string, number> | null) ?? {};
  const now = Date.now();
  if ((locks[String(windowId)] ?? 0) > now) return "busy";
  await adapter.sessionSet({ [K.lock]: { ...locks, [String(windowId)]: now + LOCK_MS } });
  try {
    return await run();
  } finally {
    const after = ((await adapter.sessionGet(K.lock)) as Record<string, number> | null) ?? {};
    delete after[String(windowId)];
    await adapter.sessionSet({ [K.lock]: after });
  }
}

/**
 * Moves the tabs into this order, one by one from the left, skipping any that
 * has gone, then puts each tab back into the group it should be in. Answers
 * how many moved and how many did not end where planned.
 */
async function arrange(adapter: BrowserAdapter, windowId: number, order: readonly { id: number; groupId: number }[]): Promise<{ moved: number; missed: number }> {
  const before = await windowTabs(adapter, windowId);
  const present = new Set(before.map((tab) => tab.id));
  const wanted = order.filter((entry) => present.has(entry.id));
  let moved = 0;
  for (let at = 0; at < wanted.length; at += 1) {
    const entry = wanted[at]!;
    const now = before.find((tab) => tab.id === entry.id);
    if (now && now.index === at) continue;
    try {
      await adapter.moveTabs([entry.id], { windowId, index: at });
      moved += 1;
    } catch {
      /* closed or refused while sorting: counted below as missed */
    }
  }
  // Moving a tab next to a group's tabs can add it to the group or take it out; put each back.
  const after = await windowTabs(adapter, windowId);
  const groupOf = new Map(after.map((tab) => [tab.id, typeof tab.groupId === "number" ? tab.groupId : -1]));
  const toUngroup = wanted.filter((entry) => entry.groupId < 0 && (groupOf.get(entry.id) ?? -1) >= 0).map((entry) => entry.id);
  if (toUngroup.length > 0) await adapter.ungroupTabs(toUngroup).catch(() => undefined);
  const byGroup = new Map<number, number[]>();
  for (const entry of wanted) {
    if (entry.groupId >= 0 && groupOf.get(entry.id) !== entry.groupId) byGroup.set(entry.groupId, [...(byGroup.get(entry.groupId) ?? []), entry.id]);
  }
  for (const [groupId, tabIds] of byGroup) await adapter.groupTabs({ tabIds, groupId }).catch(() => null);

  const final = await windowTabs(adapter, windowId);
  const placed = final.map((tab) => tab.id);
  const expected = wanted.map((entry) => entry.id);
  let missed = order.length - wanted.length;
  expected.forEach((id, at) => {
    if (placed[at] !== id) missed += 1;
  });
  return { moved, missed };
}

/** Sorts this window by the person's settings. */
export async function applySort(adapter: BrowserAdapter, windowId: number, now = Date.now()): Promise<SortOutcome> {
  const settings: Settings = await loadSettings(adapter);
  const outcome = await withLock(adapter, windowId, async (): Promise<SortOutcome> => {
    const raw = await windowTabs(adapter, windowId);
    if (raw.length === 0) return { ok: false, reason: "no-window" };
    const tabs = raw.map(toSortTab).filter((tab): tab is SortTab => tab !== null);
    let titles: Map<number, string> | null = null;
    if (settings.sortGroupsByName && (await adapter.capabilities()).tabGroups) {
      titles = new Map((await adapter.queryGroups(windowId).catch(() => [])).map((group) => [group.id, group.title ?? ""]));
    }
    const plan = planSort(tabs, {
      mode: settings.sortMode,
      insideSite: settings.sortInside,
      sortPinned: settings.sortPinned,
      groupsByName: settings.sortGroupsByName && titles !== null,
      groupTitles: titles,
    });
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    const ordered = plan.map((id) => byId.get(id)).filter((tab): tab is SortTab => tab !== undefined);
    const closing = settings.sortDupes ? duplicatesToClose(ordered) : [];

    const undo: SortUndo = {
      windowId,
      at: now,
      order: tabs.map((tab) => ({ id: tab.id, groupId: tab.groupId })),
      closed: closing.map((id) => {
        const tab = byId.get(id) as SortTab;
        const rawTab = raw.find((r) => r.id === id);
        return { id, url: rawTab?.url || tab.url, title: tab.title, groupId: tab.groupId, pinned: tab.pinned };
      }),
    };
    await adapter.sessionSet({ [K.undo]: undo });
    if (closing.length > 0) await adapter.removeTabs(closing).catch(() => undefined);

    const target = ordered.filter((tab) => !closing.includes(tab.id)).map((tab) => ({ id: tab.id, groupId: tab.groupId }));
    const { moved, missed } = await arrange(adapter, windowId, target);
    const result: SortResult = { windowId, at: now, moved, closed: closing.length, missed, kind: "sort" };
    await adapter.sessionSet({ [K.result]: result });
    return { ok: true, result };
  });
  return outcome === "busy" ? { ok: false, reason: "busy" } : outcome;
}

/** The Undo record, while it lasts. */
export async function readUndo(adapter: BrowserAdapter, now = Date.now()): Promise<SortUndo | null> {
  const record = (await adapter.sessionGet(K.undo)) as SortUndo | null;
  return record && typeof record.at === "number" && now - record.at <= UNDO_MS ? record : null;
}

/** The last result, for the next popup, while it lasts. */
export async function readResult(adapter: BrowserAdapter, now = Date.now()): Promise<SortResult | null> {
  const record = (await adapter.sessionGet(K.result)) as SortResult | null;
  return record && typeof record.at === "number" && now - record.at <= RESULT_MS ? record : null;
}

/**
 * Puts the last sorted window back: closed duplicates reopened asleep in that
 * window, then every surviving tab back in its old order and group. Order is
 * put back by the tabs' relative order, not their old indexes, which are wrong
 * once a tab was opened or closed meanwhile.
 */
export async function undoSort(adapter: BrowserAdapter, now = Date.now()): Promise<SortOutcome> {
  const record = await readUndo(adapter, now);
  if (!record) return { ok: false, reason: "expired" };
  const outcome = await withLock(adapter, record.windowId, async (): Promise<SortOutcome> => {
    const reopened = new Map<number, number>();
    if (record.closed.length > 0) {
      const made = await createAsleep(
        adapter,
        record.closed.map((tab) => ({ url: tab.url, title: tab.title, pinned: tab.pinned })),
        record.windowId,
        now,
      ).catch(() => null);
      made?.tabIds.forEach((id, at) => {
        const closed = record.closed[at];
        if (closed) reopened.set(closed.id, id);
      });
    }
    const { moved, missed } = await arrange(adapter, record.windowId, rebuildOrder(record, reopened));
    await adapter.sessionSet({ [K.undo]: null });
    const result: SortResult = { windowId: record.windowId, at: now, moved, closed: 0, missed, kind: "undo" };
    await adapter.sessionSet({ [K.result]: result });
    return { ok: true, result };
  });
  return outcome === "busy" ? { ok: false, reason: "busy" } : outcome;
}

/** The recorded order with each closed duplicate's old id replaced by the id of the tab reopened for it. */
export function rebuildOrder(record: SortUndo, reopened: ReadonlyMap<number, number>): { id: number; groupId: number }[] {
  return record.order.map((entry) => {
    const fresh = reopened.get(entry.id);
    return fresh === undefined ? entry : { id: fresh, groupId: entry.groupId };
  });
}

/** Usage count for a sort, under ADR-063's allow list. */
export function countSort(adapter: BrowserAdapter, via: "popup" | "command" | "menu"): void {
  void track(adapter, "sort_used", { via });
}
