// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Copy and move between devices through an encrypted inbox: task T-723,
 * ADR-060, docs/SYNC.md sections 3, 5 and 6.
 *
 * A device leaves a command in another device's inbox on the sync server:
 * open these addresses in that window, or close these tabs. The command is
 * sealed with the account's data key, kind `command`, so the server holds an
 * opaque blob. The target picks it up every 5 minutes and whenever a TabsPack
 * page opens, applies it, marks it done and uploads, so the sender sees the
 * change in the target's next record.
 *
 * What keeps it from losing tabs:
 *
 *   1. **A move never removes the source before the copy is confirmed.** The
 *      sender closes its source tabs, or asks a third device to close them,
 *      only after the target has marked the `open` done and the target's own
 *      record holds the address. An address the target refused never shows
 *      up there, so its source stays open, and after 14 days the move is
 *      dropped with a note rather than finished.
 *   2. **A close removes a tab only where the command says it is.** The
 *      address at that window and position must still match, or the address
 *      must appear exactly once in that window. Anything else is left alone
 *      and counted.
 *   3. **Opening goes through the restore engine.** Tabs are created asleep
 *      with the same URL scheme filtering as a restore, and what it refuses is
 *      kept for the next page to say.
 *   4. **A command is applied once.** Its id is remembered before it is
 *      marked done, so a `done` lost on the way back does not open the tabs a
 *      second time.
 */
import type { BrowserAdapter, RawTab } from "../adapter/types.js";
import { tabUrl } from "../collect.js";
import { DEFAULT_RESTORE_POLICY, restoreSession, type RestoreReport } from "../restore.js";
import type { Session } from "../../types/session.js";
import { fromBase64Url, randomId, toBase64Url } from "./crypto.js";
import { gzip, open, seal } from "./envelope.js";
import { absorb, ensureInboxAlarm, openDevice, runSync, syncStatus } from "./engine.js";
import {
  INBOX_KEY,
  loadDataKey,
  loadMoves,
  loadToken,
  patchState,
  saveMoves,
  type PendingMove,
} from "./state.js";
import { createTransport, type SyncError, type SyncTransport } from "./transport.js";

/* The command plaintext, docs/SYNC.md section 5 --------------------------------- */

export const COMMAND_VERSION = 1;
/** A command's JSON is gzipped above this many bytes. */
export const GZIP_OVER_BYTES = 1024;
/** More tabs than this in one command is not something this extension sends. */
export const MAX_COMMAND_TABS = 5000;
/** A pending move, and a remembered applied command, last this long: the server's own command lifetime. */
export const MOVE_TTL_MS = 14 * 86_400_000;
/** The longest address or title a command may carry. */
const MAX_URL_CHARS = 32_768;
const MAX_TITLE_CHARS = 2_048;
/** Notices kept for the next page; older ones fall off. */
const MAX_NOTICES = 20;

export interface CommandTab {
  url: string;
  title: string;
  pinned: boolean;
}

/** A window on the target, by its position in the target's own capture, or a new one. */
export type WindowSpec = { w: number; firstUrl: string; count: number } | "new";

export interface CloseEntry {
  w: number;
  t: number;
  url: string;
}

export type Command =
  | { v: 1; op: "open"; window: WindowSpec; tabs: CommandTab[] }
  | { v: 1; op: "close"; tabs: CloseEntry[] };

/** Where a command belongs. Every field goes into the additional data. */
export interface CommandContext {
  accountId: string;
  targetDeviceId: string;
  keyId: string;
  commandId: string;
}

export async function sealCommand(key: CryptoKey, context: CommandContext, command: Command): Promise<string> {
  const text = new TextEncoder().encode(JSON.stringify(command));
  const sealed = await seal(
    "command",
    { accountId: context.accountId, deviceId: context.targetDeviceId, keyId: context.keyId, counter: context.commandId },
    key,
    text,
    { gzip: text.length > GZIP_OVER_BYTES },
  );
  return toBase64Url(sealed);
}

/** A command, or null when it does not open or is not one this version understands. */
export async function openCommand(key: CryptoKey, context: CommandContext, blob: string): Promise<Command | null> {
  const bytes = fromBase64Url(blob);
  if (!bytes) return null;
  const opened = await open(
    "command",
    { accountId: context.accountId, deviceId: context.targetDeviceId, keyId: context.keyId, counter: context.commandId },
    key,
    bytes,
  );
  if (!opened.ok) return null;
  try {
    return parseCommand(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened.plaintext)));
  } catch {
    return null;
  }
}

const isIndex = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * Strict, because a command is input from elsewhere even when it decrypts: any
 * field of the wrong type, or an unknown version or operation, refuses the
 * whole command rather than guessing at part of it.
 */
export function parseCommand(value: unknown): Command | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw["v"] !== COMMAND_VERSION || !Array.isArray(raw["tabs"])) return null;
  const tabs = raw["tabs"] as unknown[];
  if (tabs.length === 0 || tabs.length > MAX_COMMAND_TABS) return null;
  if (raw["op"] === "open") {
    let window: WindowSpec;
    if (raw["window"] === "new") window = "new";
    else {
      const spec = raw["window"] as Record<string, unknown> | null;
      if (typeof spec !== "object" || spec === null) return null;
      if (!isIndex(spec["w"]) || typeof spec["firstUrl"] !== "string" || !isIndex(spec["count"])) return null;
      if (spec["firstUrl"].length > MAX_URL_CHARS) return null;
      window = { w: spec["w"], firstUrl: spec["firstUrl"], count: spec["count"] };
    }
    const out: CommandTab[] = [];
    for (const entry of tabs) {
      if (typeof entry !== "object" || entry === null) return null;
      const tab = entry as Record<string, unknown>;
      if (typeof tab["url"] !== "string" || tab["url"] === "" || tab["url"].length > MAX_URL_CHARS) return null;
      const title = tab["title"] ?? "";
      const pinned = tab["pinned"] ?? false;
      if (typeof title !== "string" || typeof pinned !== "boolean") return null;
      out.push({ url: tab["url"], title: title.slice(0, MAX_TITLE_CHARS), pinned });
    }
    return { v: 1, op: "open", window, tabs: out };
  }
  if (raw["op"] === "close") {
    const out: CloseEntry[] = [];
    for (const entry of tabs) {
      if (typeof entry !== "object" || entry === null) return null;
      const tab = entry as Record<string, unknown>;
      if (!isIndex(tab["w"]) || !isIndex(tab["t"]) || typeof tab["url"] !== "string" || tab["url"].length > MAX_URL_CHARS) {
        return null;
      }
      out.push({ w: tab["w"], t: tab["t"], url: tab["url"] });
    }
    return { v: 1, op: "close", tabs: out };
  }
  return null;
}

/** Whether a command's JSON would be gzipped. Exposed for the tests of the 1 KB rule. */
export async function commandBytes(command: Command): Promise<{ plain: number; gzipped: number | null }> {
  const text = new TextEncoder().encode(JSON.stringify(command));
  return { plain: text.length, gzipped: text.length > GZIP_OVER_BYTES ? (await gzip(text)).length : null };
}

/* This browser's windows, in capture order ----------------------------------------- */

export interface LocalWindow {
  /** -1 when the browser did not report one, which makes it no target. */
  windowId: number;
  tabs: { tabId: number; url: string }[];
}

/**
 * This browser's windows with their tab ids, in exactly the order and with
 * exactly the filters `collectSession` uses for the sync record: ordinary
 * windows, no private ones, tabs with an address. So window `w` and tab `t`
 * here are window `w` and tab `t` in this device's record, which is what the
 * other devices address.
 */
export async function localWindows(adapter: BrowserAdapter): Promise<LocalWindow[]> {
  const out: LocalWindow[] = [];
  for (const raw of await adapter.getWindows(true)) {
    const type = raw.type ?? "normal";
    if (type === "popup" || type === "app" || raw.incognito === true) continue;
    const tabs = [...(raw.tabs ?? [])]
      .sort((a, b) => a.index - b.index)
      .filter((tab) => tabUrl(tab) !== "")
      .map((tab) => ({ tabId: typeof tab.id === "number" ? tab.id : -1, url: tabUrl(tab) }));
    if (tabs.length === 0) continue;
    out.push({ windowId: typeof raw.id === "number" ? raw.id : -1, tabs });
  }
  return out;
}

export type WindowMatch = "position" | "first_address" | "new";

/**
 * The window an `open` lands in. By position, accepted only when its first
 * address and tab count still match what the sender saw; else the first
 * window whose first address matches; else a new window. ADR-060.
 */
export function matchWindow(layout: LocalWindow[], spec: WindowSpec): { window: LocalWindow | null; how: WindowMatch } {
  if (spec === "new") return { window: null, how: "new" };
  const at = layout[spec.w];
  if (at && at.windowId >= 0 && at.tabs[0]?.url === spec.firstUrl && at.tabs.length === spec.count) {
    return { window: at, how: "position" };
  }
  const byAddress = layout.find((win) => win.windowId >= 0 && win.tabs[0]?.url === spec.firstUrl);
  if (byAddress && spec.firstUrl !== "") return { window: byAddress, how: "first_address" };
  return { window: null, how: "new" };
}

/**
 * The tabs a `close` may remove: the one at that window and position when its
 * address still matches, or the only tab with that address in that window.
 * Everything else is left alone and counted. Worked out against one snapshot,
 * before anything is removed, so one close does not shift the next.
 */
export function planClose(layout: LocalWindow[], entries: CloseEntry[]): { tabIds: number[]; notFound: number } {
  const taken = new Set<number>();
  let notFound = 0;
  for (const entry of entries) {
    const win = layout[entry.w];
    if (!win) {
      notFound += 1;
      continue;
    }
    const at = win.tabs[entry.t];
    if (at && at.tabId >= 0 && at.url === entry.url && !taken.has(at.tabId)) {
      taken.add(at.tabId);
      continue;
    }
    const same = win.tabs.filter((tab) => tab.url === entry.url);
    const only = same.length === 1 ? (same[0] as { tabId: number }) : null;
    if (only && only.tabId >= 0 && !taken.has(only.tabId)) {
      taken.add(only.tabId);
      continue;
    }
    notFound += 1;
  }
  return { tabIds: [...taken], notFound };
}

/* Creating tabs asleep, through the restore engine ------------------------------- */

export interface CreatedTabs {
  /** The ids the new tabs ended with, after any unload renamed them. */
  tabIds: number[];
  report: RestoreReport;
}

/**
 * New tabs, asleep, in an open window or a new one, by the restore engine's
 * own creation path: its URL scheme filtering, its unloading that waits for
 * the address to commit (ADR-025, ADR-026), and its report. No duplicate
 * skipping, because a copy is a duplicate by intent, and no placeholder page:
 * what it refuses comes back in the report for the caller to say.
 */
export async function createAsleep(
  adapter: BrowserAdapter,
  tabs: CommandTab[],
  into: number | "new",
  now = Date.now(),
): Promise<CreatedTabs> {
  const ids: number[] = [];
  // The restore report counts tabs, not ids, so the ids are caught on the way
  // past, and followed through the renaming an unload does on Chromium.
  const tracking: BrowserAdapter = {
    ...adapter,
    async createTab(request) {
      const created = await adapter.createTab(request);
      if (typeof created.id === "number") ids.push(created.id);
      return created;
    },
    async discardTabs(tabIds) {
      const moved = await adapter.discardTabs(tabIds);
      for (const move of moved) {
        const at = ids.indexOf(move.from);
        if (at >= 0) ids[at] = move.to;
      }
      return moved;
    },
  };
  const session: Session = {
    windows: [
      {
        key: "w1",
        focused: false,
        incognito: false,
        type: "normal",
        groups: [],
        tabs: tabs.map((tab, index) => ({
          index,
          url: tab.url,
          title: tab.title,
          pinned: tab.pinned,
          active: false,
          muted: false,
          discarded: true,
          openerIndex: null,
          cookieStoreId: null,
          lastAccessed: null,
        })),
      },
    ],
    source: {},
    capturedAt: now,
  };
  const report = await restoreSession(tracking, session, {
    ...DEFAULT_RESTORE_POLICY,
    target: "new_windows",
    unloadRestored: true,
    skipDuplicates: false,
    openPlaceholder: false,
    ...(into === "new" ? {} : { intoWindow: into }),
  });
  return { tabIds: ids, report };
}

/** Why a tab did not open, in the words `TransferFailure` uses. */
export function refusalsOf(report: RestoreReport): { url: string; reason: "unopenable" | "refused" }[] {
  return report.unopenable.map((entry) => ({ url: entry.url, reason: entry.reason === "refused" ? "refused" : "unopenable" }));
}

/* Sending ---------------------------------------------------------------------- */

export type SendResult = { ok: true; commandId: string } | { ok: false; error: SyncError };

const NOT_READY: SyncError = { code: "unauthorized", status: 0 };

/**
 * Seals a command for `targetDeviceId` and leaves it in its inbox. A 401 or a
 * key that moved on is absorbed exactly as everywhere else in sync.
 */
export async function sendCommand(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  targetDeviceId: string,
  command: Command,
  now = Date.now(),
): Promise<SendResult> {
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ok: false, error: NOT_READY };
  const token = (await loadToken(adapter)) as string;
  const key = (await loadDataKey(adapter, status.state)) as CryptoKey;
  const keyId = status.state.keyId as string;
  const commandId = randomId();
  const blob = await sealCommand(key, { accountId: status.state.accountId, targetDeviceId, keyId, commandId }, command);
  const sent = await transport.sendCommand(token, targetDeviceId, { commandId, keyId, blob });
  if (!sent.ok) {
    await absorb(adapter, sent.error, now);
    return sent;
  }
  return { ok: true, commandId };
}

/**
 * What the sender needs to address a window on another device: its position,
 * its first address and its tab count in that device's last record. Null when
 * the record cannot be read or holds no such window.
 */
export async function windowSpecFor(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  deviceId: string,
  w: number,
): Promise<WindowSpec | null> {
  const opened = await openDevice(adapter, transport, deviceId, { recoverSuspended: false });
  if (!opened.ok) return null;
  const win = opened.session.windows[w];
  if (!win || win.tabs.length === 0) return null;
  return { w, firstUrl: win.tabs[0]?.url ?? "", count: win.tabs.length };
}

/* The inbox on this device ---------------------------------------------------- */

/** What one applied command did, kept until a page shows it. */
export interface InboxNotice {
  at: number;
  senderDeviceId: string;
  op: "open" | "close";
  /** Tabs opened here, asleep. */
  opened: number;
  /** Tabs closed here. */
  closed: number;
  /** Close entries whose tab was no longer where the command said: left alone. */
  notFound: number;
  /** Addresses the restore engine would not open. */
  refused: { url: string; reason: "unopenable" | "refused" }[];
  /** Where an `open` landed. */
  window?: WindowMatch;
}

interface InboxStore {
  /** Command id to when it was applied. */
  applied: Record<string, number>;
  notices: InboxNotice[];
}

async function loadInbox(adapter: BrowserAdapter): Promise<InboxStore> {
  const stored = await adapter.storageGet({ [INBOX_KEY]: null as unknown });
  const value = stored[INBOX_KEY] as Partial<InboxStore> | null;
  return {
    applied: value && typeof value.applied === "object" && value.applied !== null ? { ...value.applied } : {},
    notices: value && Array.isArray(value.notices) ? [...value.notices] : [],
  };
}

async function saveInbox(adapter: BrowserAdapter, store: InboxStore): Promise<void> {
  await adapter.storageSet({ [INBOX_KEY]: store });
}

/** The notices since a page last looked, cleared as they are read. */
export async function takeInboxNotices(adapter: BrowserAdapter): Promise<InboxNotice[]> {
  const store = await loadInbox(adapter);
  if (store.notices.length === 0) return [];
  await saveInbox(adapter, { ...store, notices: [] });
  return store.notices;
}

export interface MovesResult {
  /** Moves whose every source tab was closed, or asked to close. */
  completed: number;
  /** Source tabs closed here, or sent a close for on a third device. */
  closed: number;
  /** Source tabs left open because they changed, or were never confirmed in time. */
  leftOpen: number;
  /** Moves dropped after 14 days, or because the command was gone. */
  expired: number;
  /** Moves still waiting. */
  waiting: number;
}

export interface InboxPollResult {
  /** False when this device is not signed in with the key: nothing was asked. */
  ready: boolean;
  /** Why the inbox could not be read. The moves are then not checked either. */
  error: SyncError | null;
  /** Commands applied in this poll. */
  applied: number;
  /** Commands that did not open or were not understood: marked done and dropped. */
  unreadable: number;
  notices: InboxNotice[];
  moves: MovesResult;
}

const NO_MOVES: MovesResult = { completed: 0, closed: 0, leftOpen: 0, expired: 0, waiting: 0 };

/**
 * One look at the inbox: every 5 minutes from the background, and once when a
 * page opens. Applies each command, remembers it, marks it done, then uploads
 * so the sender sees the change, then checks this device's own pending moves.
 */
export async function pollInbox(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<InboxPollResult> {
  const empty = { applied: 0, unreadable: 0, notices: [] as InboxNotice[], moves: NO_MOVES };
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ready: false, error: null, ...empty };
  await ensureInboxAlarm(adapter);
  const state = status.state;
  const token = (await loadToken(adapter)) as string;
  const key = (await loadDataKey(adapter, state)) as CryptoKey;

  const listed = await transport.listInbox(token);
  if (!listed.ok) {
    await absorb(adapter, listed.error, now);
    return { ready: true, error: listed.error, ...empty };
  }

  const store = await loadInbox(adapter);
  const notices: InboxNotice[] = [];
  let applied = 0;
  let unreadable = 0;
  let changed = false;
  for (const command of listed.value) {
    if (store.applied[command.commandId] !== undefined) {
      // Applied before, and its `done` never arrived. Say it again, only.
      await transport.markCommandDone(token, command.commandId);
      continue;
    }
    const context = { accountId: state.accountId, targetDeviceId: state.deviceId, keyId: command.keyId, commandId: command.commandId };
    const opened = command.keyId === state.keyId ? await openCommand(key, context, command.blob) : null;
    if (!opened) {
      // Another key, a tampered blob or a version from the future. Left in the
      // inbox it would be read again every 5 minutes for 14 days. A move that
      // waits on it closes nothing, because nothing it named appears here.
      unreadable += 1;
      store.applied[command.commandId] = now;
      await saveInbox(adapter, store);
      await transport.markCommandDone(token, command.commandId);
      continue;
    }
    const notice = await applyCommand(adapter, opened, command.senderDeviceId, now);
    if (notice.opened > 0 || notice.closed > 0) changed = true;
    notices.push(notice);
    applied += 1;
    store.applied[command.commandId] = now;
    store.notices = [...store.notices, notice].slice(-MAX_NOTICES);
    // Remembered before `done`, so a lost answer cannot apply it twice.
    await saveInbox(adapter, store);
    const done = await transport.markCommandDone(token, command.commandId);
    if (!done.ok) await absorb(adapter, done.error, now);
  }

  for (const [id, at] of Object.entries(store.applied)) if (now - at > MOVE_TTL_MS) delete store.applied[id];
  await saveInbox(adapter, store);

  if (changed) {
    // At once, rather than after the 5 minute gap, so the sender sees it.
    await patchState(adapter, { lastUploadAt: null });
    await runSync(adapter, transport, now);
  }
  const moves = await checkMoves(adapter, transport, now);
  return { ready: true, error: null, applied, unreadable, notices, moves };
}

/**
 * For the pages: one poll when a TabsPack page opens, then whatever the
 * background applied since a page last looked, this poll included.
 */
export async function pollInboxOnOpen(
  adapter: BrowserAdapter,
  transport: SyncTransport = createTransport(),
  now = Date.now(),
): Promise<{ result: InboxPollResult; notices: InboxNotice[] }> {
  const result = await pollInbox(adapter, transport, now);
  return { result, notices: await takeInboxNotices(adapter) };
}

export async function applyCommand(
  adapter: BrowserAdapter,
  command: Command,
  senderDeviceId: string,
  now = Date.now(),
): Promise<InboxNotice> {
  const notice: InboxNotice = { at: now, senderDeviceId, op: command.op, opened: 0, closed: 0, notFound: 0, refused: [] };
  const layout = await localWindows(adapter);
  if (command.op === "open") {
    const match = matchWindow(layout, command.window);
    const created = await createAsleep(adapter, command.tabs, match.window ? match.window.windowId : "new", now);
    notice.opened = created.report.restored;
    notice.refused = refusalsOf(created.report);
    notice.window = match.how;
    return notice;
  }
  const plan = planClose(layout, command.tabs);
  notice.notFound = plan.notFound;
  for (const tabId of plan.tabIds) {
    try {
      await adapter.removeTabs([tabId]);
      notice.closed += 1;
    } catch {
      // Gone in the moment between looking and closing: nothing was lost.
      notice.notFound += 1;
    }
  }
  return notice;
}

/* Pending moves ---------------------------------------------------------------- */

/** Starts waiting on a move: the `open` is sent, the source is not yet touched. */
export async function recordMove(adapter: BrowserAdapter, move: PendingMove): Promise<void> {
  await saveMoves(adapter, [...(await loadMoves(adapter)), move]);
}

/**
 * Finishes the moves whose copy is confirmed: the target marked the `open`
 * done and its own record now holds the address. Only then is a source tab
 * here closed, and only if it still shows the address that was sent; a
 * source on a third device gets a `close`, which that device checks again.
 * A move not confirmed within 14 days, or whose command the server no longer
 * has, is dropped with a note and its source left as it is.
 */
export async function checkMoves(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  now = Date.now(),
): Promise<MovesResult> {
  const moves = await loadMoves(adapter);
  if (moves.length === 0) return { ...NO_MOVES };
  const token = await loadToken(adapter);
  if (!token) return { ...NO_MOVES, waiting: moves.length };

  const statusOf = new Map<string, "pending" | "done">();
  const waitingIds = moves.filter((move) => !move.openDone).map((move) => move.commandId);
  for (let i = 0; i < waitingIds.length; i += 50) {
    const got = await transport.getOutbox(token, waitingIds.slice(i, i + 50));
    if (!got.ok) {
      await absorb(adapter, got.error, now);
      return { ...NO_MOVES, waiting: moves.length };
    }
    for (const entry of got.value) statusOf.set(entry.commandId, entry.status);
  }

  const result: MovesResult = { ...NO_MOVES };
  const records = new Map<string, Set<string> | null>();
  const kept: PendingMove[] = [];
  let expiredTabs = 0;
  for (const original of moves) {
    const move: PendingMove = { ...original, source: { ...original.source } as PendingMove["source"] };
    const expired = now - move.createdAt > MOVE_TTL_MS;
    if (!move.openDone) {
      const status = statusOf.get(move.commandId);
      if (status === "done") move.openDone = true;
      else if (status === undefined || expired) {
        result.expired += 1;
        result.leftOpen += move.source.tabs.length;
        expiredTabs += move.source.tabs.length;
        continue;
      } else {
        kept.push(move);
        continue;
      }
    }

    if (!records.has(move.targetDeviceId)) {
      const opened = await openDevice(adapter, transport, move.targetDeviceId, { recoverSuspended: false, now });
      records.set(
        move.targetDeviceId,
        opened.ok ? new Set(opened.session.windows.flatMap((win) => win.tabs.map((tab) => tab.url))) : null,
      );
    }
    const there = records.get(move.targetDeviceId);
    const confirmed = there ? move.source.tabs.filter((tab) => there.has(tab.url)) : [];
    const unconfirmed = there ? move.source.tabs.filter((tab) => !there.has(tab.url)) : move.source.tabs;

    if (confirmed.length > 0) {
      if (move.source.kind === "local") {
        const close: number[] = [];
        for (const tab of confirmed as { tabId: number; url: string }[]) {
          const live: RawTab | null = await adapter.getTab(tab.tabId).catch(() => null);
          if (live && tabUrl(live) === tab.url) close.push(tab.tabId);
          else result.leftOpen += 1;
        }
        for (const tabId of close) {
          try {
            await adapter.removeTabs([tabId]);
            result.closed += 1;
          } catch {
            result.leftOpen += 1;
          }
        }
        move.source = { kind: "local", tabs: unconfirmed as { tabId: number; url: string }[] };
      } else {
        const sent = await sendCommand(
          adapter,
          transport,
          move.source.deviceId,
          { v: 1, op: "close", tabs: confirmed as CloseEntry[] },
          now,
        );
        if (sent.ok) {
          result.closed += confirmed.length;
          move.source = { kind: "remote", deviceId: move.source.deviceId, tabs: unconfirmed as CloseEntry[] };
        }
      }
    }

    if (move.source.tabs.length === 0) {
      result.completed += 1;
      continue;
    }
    if (expired) {
      result.expired += 1;
      result.leftOpen += move.source.tabs.length;
      expiredTabs += move.source.tabs.length;
      continue;
    }
    kept.push(move);
  }
  result.waiting = kept.length;
  await saveMoves(adapter, kept);
  if (expiredTabs > 0) await patchState(adapter, { lastError: { code: "move_expired", at: now, tabs: expiredTabs } });
  return result;
}
