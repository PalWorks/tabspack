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
 *      only after the target has marked the `open` done and the number of
 *      tabs with the address in the target's own record has risen by the
 *      number sent, counted from what the record held when the move was sent.
 *      So a target that already had the address open, a target that is also
 *      the source, an address the target refused and a command it could not
 *      read confirm nothing, and after 14 days the move is dropped with a note
 *      rather than finished. A close to the device the tabs were moved within
 *      also says how many tabs with the address must remain there, so it can
 *      never take the only copy.
 *   2. **A close removes a tab only where the command says it is.** The
 *      address at that window and position must still match, or the address
 *      must appear exactly once in that window. Anything else is left alone
 *      and counted.
 *   3. **Opening goes through the restore engine.** Tabs are created asleep
 *      with the same URL scheme filtering as a restore, and what it refuses is
 *      kept for the next page to say.
 *   4. **A command is applied once.** Its id is remembered before it is
 *      marked done, so a `done` lost on the way back does not open the tabs a
 *      second time; a `close` is remembered before it is applied at all.
 *   5. **One run at a time.** The background's alarm and a page's poll each
 *      take a lease in `syncInbox` first, and a run that cannot get it does
 *      nothing. A `close` the sender owes is saved with its command id
 *      before it is sent, so even two runs send it once.
 *   6. **Old commands are refused.** The sealed plaintext carries when it was
 *      made, and anything older than the 14 day move lifetime is not applied.
 */
import type { BrowserAdapter, RawTab } from "../adapter/types.js";
import { tabUrl } from "../collect.js";
import { DEFAULT_RESTORE_POLICY, restoreSession, type RestoreReport } from "../restore.js";
import type { Session } from "../../types/session.js";
import { fromBase64Url, randomId, toBase64Url } from "./crypto.js";
import { gzip, open, seal } from "./envelope.js";
import { absorb, applyDeviceNames, effectiveNames, ensureInboxAlarm, openDevice, refreshDevices, runSync, syncStatus } from "./engine.js";
import { labelComputer } from "./names.js";
import {
  INBOX_KEY,
  loadCache,
  loadDataKey,
  loadMoves,
  loadState,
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
/** A computer name in a `rename`. The label reader cuts names at 200. */
const MAX_RENAME_CHARS = 200;
/** A command made further ahead than this, by the sender's clock, is refused. */
const MAX_FUTURE_MS = 86_400_000;
/** How long a run's lease holds unless renewed; a run renews it after every command. */
export const LEASE_MS = 2 * 60_000;
/**
 * The pause between writing a lease and reading it back. Storage has no
 * compare-and-set; two runs that both found the lease free both write it,
 * and after this pause both read the same last writer, so one goes ahead.
 */
const LEASE_SETTLE_MS = 20;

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
  /**
   * Close only if at least this many tabs with the address are left on the
   * device afterwards. Sent when a move's copy went to the same device as its
   * source, so the close never takes the copy. A reader from before it
   * ignores it.
   */
  keep?: number;
}

/**
 * `createdAt` is when the sender made the command, epoch ms, inside the
 * sealed plaintext so the server cannot change it. Every command sent since
 * the audit of T-723 carries it; one without it is read only while the
 * server's own time for it is within the 14 day dedupe window.
 */
export type Command =
  | { v: 1; op: "open"; window: WindowSpec; tabs: CommandTab[]; createdAt?: number }
  | { v: 1; op: "close"; tabs: CloseEntry[]; createdAt?: number }
  | { v: 1; op: "rename"; from: string; to: string; createdAt?: number };

/** The commands that touch tabs. */
export type TabCommand = Exclude<Command, { op: "rename" }>;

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
  if (raw["v"] !== COMMAND_VERSION) return null;
  if (raw["createdAt"] !== undefined && !isIndex(raw["createdAt"])) return null;
  const stamp = raw["createdAt"] === undefined ? {} : { createdAt: raw["createdAt"] as number };
  if (raw["op"] === "rename") {
    const from = raw["from"];
    const to = raw["to"];
    const fits = (name: unknown): name is string => typeof name === "string" && name.trim() !== "" && name.length <= MAX_RENAME_CHARS;
    if (!fits(from) || !fits(to)) return null;
    return { v: 1, op: "rename", from, to, ...stamp };
  }
  if (!Array.isArray(raw["tabs"])) return null;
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
    return { v: 1, op: "open", window, tabs: out, ...stamp };
  }
  if (raw["op"] === "close") {
    const out: CloseEntry[] = [];
    for (const entry of tabs) {
      if (typeof entry !== "object" || entry === null) return null;
      const tab = entry as Record<string, unknown>;
      if (!isIndex(tab["w"]) || !isIndex(tab["t"]) || typeof tab["url"] !== "string" || tab["url"].length > MAX_URL_CHARS) {
        return null;
      }
      if (tab["keep"] !== undefined && !isIndex(tab["keep"])) return null;
      out.push({ w: tab["w"], t: tab["t"], url: tab["url"], ...(tab["keep"] === undefined ? {} : { keep: tab["keep"] as number }) });
    }
    return { v: 1, op: "close", tabs: out, ...stamp };
  }
  return null;
}

/**
 * Too old to apply: made more than the 14 day move lifetime ago, or further
 * ahead than a clock can be wrong. A command without its own time (sent
 * before the audit of T-723) is judged by the server's time for it, which is
 * trusted only that far: within the dedupe window, where a replay is caught
 * by the applied ids anyway.
 */
export function isStale(command: Command, serverCreatedAt: number, now: number): boolean {
  const at = command.createdAt ?? serverCreatedAt;
  if (now - at > MOVE_TTL_MS) return true;
  return command.createdAt !== undefined && command.createdAt - now > MAX_FUTURE_MS;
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
 *
 * An entry with `keep` closes only while at least that many tabs with its
 * address stay open on this device, across every window, after every close
 * planned here: a move within one device never closes its own copy.
 */
export function planClose(layout: LocalWindow[], entries: CloseEntry[]): { tabIds: number[]; notFound: number } {
  const taken = new Set<number>();
  let notFound = 0;
  const open = new Map<string, number>();
  for (const win of layout) for (const tab of win.tabs) open.set(tab.url, (open.get(tab.url) ?? 0) + 1);
  const closing = new Map<string, number>();
  const take = (tabId: number, entry: CloseEntry): boolean => {
    const after = (open.get(entry.url) ?? 0) - (closing.get(entry.url) ?? 0) - 1;
    if (entry.keep !== undefined && after < entry.keep) return false;
    taken.add(tabId);
    closing.set(entry.url, (closing.get(entry.url) ?? 0) + 1);
    return true;
  };
  for (const entry of entries) {
    const win = layout[entry.w];
    if (!win) {
      notFound += 1;
      continue;
    }
    const at = win.tabs[entry.t];
    if (at && at.tabId >= 0 && at.url === entry.url && !taken.has(at.tabId)) {
      if (!take(at.tabId, entry)) notFound += 1;
      continue;
    }
    const same = win.tabs.filter((tab) => tab.url === entry.url);
    const only = same.length === 1 ? (same[0] as { tabId: number }) : null;
    if (only && only.tabId >= 0 && !taken.has(only.tabId)) {
      if (!take(only.tabId, entry)) notFound += 1;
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
 * Seals a command for `targetDeviceId` and leaves it in its inbox, stamped
 * with `now` unless it already carries its time. A 401 or a key that moved on
 * is absorbed exactly as everywhere else in sync.
 *
 * With `commandId`, a command saved before it was sent goes out under the id
 * it was saved with; the server's `duplicate` then means an earlier attempt
 * got through, and counts as sent.
 */
export async function sendCommand(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  targetDeviceId: string,
  command: Command,
  now = Date.now(),
  options: { commandId?: string } = {},
): Promise<SendResult> {
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ok: false, error: NOT_READY };
  const token = (await loadToken(adapter)) as string;
  const key = (await loadDataKey(adapter, status.state)) as CryptoKey;
  const keyId = status.state.keyId as string;
  const commandId = options.commandId ?? randomId();
  const stamped: Command = { ...command, createdAt: command.createdAt ?? now };
  const blob = await sealCommand(key, { accountId: status.state.accountId, targetDeviceId, keyId, commandId }, stamped);
  const sent = await transport.sendCommand(token, targetDeviceId, { commandId, keyId, blob });
  if (!sent.ok) {
    if (options.commandId !== undefined && sent.error.code === "duplicate") return { ok: true, commandId };
    await absorb(adapter, sent.error, now);
    return sent;
  }
  return { ok: true, commandId };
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

/** Who is reading the inbox or finishing moves now, and until when. */
interface Lease {
  owner: string;
  expires: number;
}

interface InboxStore {
  /** Command id to when it was applied. */
  applied: Record<string, number>;
  notices: InboxNotice[];
  /** The run holding the inbox and the pending moves, if any. */
  lease?: Lease;
}

async function loadInbox(adapter: BrowserAdapter): Promise<InboxStore> {
  const stored = await adapter.storageGet({ [INBOX_KEY]: null as unknown });
  const value = stored[INBOX_KEY] as Partial<InboxStore> | null;
  const lease = value?.lease;
  return {
    applied: value && typeof value.applied === "object" && value.applied !== null ? { ...value.applied } : {},
    notices: value && Array.isArray(value.notices) ? [...value.notices] : [],
    ...(lease && typeof lease.owner === "string" && typeof lease.expires === "number" ? { lease: { ...lease } } : {}),
  };
}

/**
 * Written only while signed in: a 401 in the middle of a run deletes the
 * inbox store (`absorb`), and the same run must not write it back.
 */
async function saveInbox(adapter: BrowserAdapter, store: InboxStore): Promise<void> {
  if (!(await loadToken(adapter))) return;
  await adapter.storageSet({ [INBOX_KEY]: store });
}

/**
 * The lease that keeps the background's alarm and a page from working the
 * inbox and the pending moves at the same time, which would open one command
 * twice or send two closes for one move. Storage offers no compare-and-set,
 * so: read, write ours when it is free or expired, wait, read again, and go
 * ahead only if ours is still there. The owner id, or null when another run
 * holds it.
 */
async function takeLease(adapter: BrowserAdapter, now: number): Promise<string | null> {
  const owner = randomId();
  const store = await loadInbox(adapter);
  if (store.lease && store.lease.expires > now) return null;
  await saveInbox(adapter, { ...store, lease: { owner, expires: now + LEASE_MS } });
  await new Promise((resolve) => setTimeout(resolve, LEASE_SETTLE_MS));
  return (await loadInbox(adapter)).lease?.owner === owner ? owner : null;
}

async function releaseLease(adapter: BrowserAdapter, owner: string): Promise<void> {
  const store = await loadInbox(adapter);
  if (store.lease?.owner !== owner) return;
  delete store.lease;
  await saveInbox(adapter, store);
}

/** The name of the Web Lock the background and the pages share for the inbox and the moves. */
export const INBOX_LOCK = "tabspack-sync-inbox";

interface LockManagerLike {
  request<T>(name: string, options: { ifAvailable: true }, callback: (lock: unknown) => Promise<T>): Promise<T>;
}

/** The browser's Web Locks, or null where there are none (then the storage lease stands alone). */
function webLocks(): LockManagerLike | null {
  const locks = (globalThis as { navigator?: { locks?: unknown } }).navigator?.locks as LockManagerLike | undefined;
  return locks && typeof locks.request === "function" ? locks : null;
}

/**
 * Runs `work` with the inbox to itself, or answers null without running it
 * when another run has it. A Web Lock where the browser has them: one lock for
 * the extension's service worker and its pages, held for exactly as long as
 * the run, however long one command takes, and let go if the run dies. Only
 * without Web Locks does the storage lease decide, with its 2 minute expiry.
 */
async function underLease<T>(adapter: BrowserAdapter, now: number, work: (owner: string) => Promise<T>): Promise<T | null> {
  const locks = webLocks();
  if (locks) {
    return await locks.request(INBOX_LOCK, { ifAvailable: true }, async (lock) => {
      if (lock === null) return null;
      const owner = randomId();
      try {
        return await work(owner);
      } finally {
        // A run's saves write its lease into storage; it is cleared here, so
        // nothing that reads storage alone thinks the inbox still taken.
        await releaseLease(adapter, owner);
      }
    });
  }
  const owner = await takeLease(adapter, now);
  if (owner === null) return null;
  try {
    return await work(owner);
  } finally {
    await releaseLease(adapter, owner);
  }
}

/**
 * The notices since a page last looked, cleared as they are read. Under the
 * lease, so it cannot write back an older list of applied ids over a poll's;
 * while a poll runs it answers nothing, and the notices wait for the next look.
 */
export async function takeInboxNotices(adapter: BrowserAdapter, now = Date.now()): Promise<InboxNotice[]> {
  const taken = await underLease(adapter, now, async () => {
    const store = await loadInbox(adapter);
    if (store.notices.length === 0) return [];
    await saveInbox(adapter, { ...store, notices: [] });
    return store.notices;
  });
  return taken ?? [];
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
  /** True when another run (the background, or another page) held the inbox: nothing was done. */
  busy?: boolean;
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
 * Under the lease: when another run holds it, nothing is done and `busy` says so.
 */
export async function pollInbox(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<InboxPollResult> {
  const empty = { applied: 0, unreadable: 0, notices: [] as InboxNotice[], moves: NO_MOVES };
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ready: false, error: null, ...empty };
  await ensureInboxAlarm(adapter);
  const result = await underLease(adapter, now, (owner) => pollHeld(adapter, transport, owner, now));
  return result ?? { ready: true, busy: true, error: null, ...empty, moves: { ...NO_MOVES } };
}

async function pollHeld(adapter: BrowserAdapter, transport: SyncTransport, owner: string, now: number): Promise<InboxPollResult> {
  const empty = { applied: 0, unreadable: 0, notices: [] as InboxNotice[], moves: NO_MOVES };
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ready: false, error: null, ...empty };
  const state = status.state;
  const token = (await loadToken(adapter)) as string;
  const key = (await loadDataKey(adapter, state)) as CryptoKey;

  const listed = await transport.listInbox(token);
  if (!listed.ok) {
    await absorb(adapter, listed.error, now);
    return { ready: true, error: listed.error, ...empty };
  }

  const started = Date.now();
  const store = await loadInbox(adapter);
  // Every save renews the lease, so a long run keeps it.
  const save = async (): Promise<void> => {
    store.lease = { owner, expires: now + (Date.now() - started) + LEASE_MS };
    await saveInbox(adapter, store);
  };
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
    if (!opened || isStale(opened, command.createdAt, now)) {
      // Another key, a tampered blob, a version from the future, or too old.
      // Left in the inbox it would be read again every 5 minutes for 14 days.
      // A move that waits on it closes nothing, because the count of what it
      // named does not rise here.
      unreadable += 1;
      store.applied[command.commandId] = now;
      await save();
      await transport.markCommandDone(token, command.commandId);
      continue;
    }
    if (opened.op === "rename") {
      store.applied[command.commandId] = now;
      await save();
      await applyRename(adapter, transport, opened, now);
      applied += 1;
      const done = await transport.markCommandDone(token, command.commandId);
      if (!done.ok) await absorb(adapter, done.error, now);
      continue;
    }
    // A close is remembered before it is applied: a run that dies halfway
    // leaves tabs open rather than closing anything a second time.
    if (opened.op === "close") {
      store.applied[command.commandId] = now;
      await save();
    }
    const notice = await applyCommand(adapter, opened, command.senderDeviceId, now);
    if (notice.opened > 0 || notice.closed > 0) changed = true;
    notices.push(notice);
    applied += 1;
    store.applied[command.commandId] = now;
    store.notices = [...store.notices, notice].slice(-MAX_NOTICES);
    // Remembered before `done`, so a lost answer cannot apply it twice.
    await save();
    const done = await transport.markCommandDone(token, command.commandId);
    if (!done.ok) await absorb(adapter, done.error, now);
  }

  for (const [id, at] of Object.entries(store.applied)) if (now - at > MOVE_TTL_MS) delete store.applied[id];
  await save();

  if (changed) {
    // At once, rather than after the 5 minute gap, so the sender sees it.
    await patchState(adapter, { lastUploadAt: null });
    await runSync(adapter, transport, now);
  }
  const moves = await checkMovesHeld(adapter, transport, now);
  return { ready: true, error: null, applied, unreadable, notices, moves };
}

/**
 * Another browser profile renamed the computer it shares with this one
 * (ADR-059, amended). Applied only while this profile's computer still has
 * the old name, keeping its profile name, and uploaded at once; anything else
 * is ignored. True when the name changed here.
 */
async function applyRename(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  command: Extract<Command, { op: "rename" }>,
  now: number,
): Promise<boolean> {
  const state = await loadState(adapter);
  if (!state) return false;
  if ((await effectiveNames(adapter, state)).computer !== command.from.trim()) return false;
  const outcome = await applyDeviceNames(adapter, transport, { computer: command.to }, now, { confirm: false });
  return outcome.decision !== "signed_out" && outcome.decision !== "unchanged";
}

/**
 * This browser profile renamed its computer from `from` to `to`: every other
 * device whose label names `from` as its computer is sent a `rename`, so the
 * computer's group does not split. Best effort; answers how many were sent.
 */
export async function sendRenames(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  from: string,
  to: string,
  now = Date.now(),
): Promise<number> {
  if (from === "" || to === "" || from === to) return 0;
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return 0;
  const view = await refreshDevices(adapter, transport, now);
  const cache = view.cache ?? (await loadCache(adapter));
  let sent = 0;
  for (const device of cache?.devices ?? []) {
    if (device.deviceId === status.state.deviceId || labelComputer(device.label) !== from) continue;
    const result = await sendCommand(adapter, transport, device.deviceId, { v: 1, op: "rename", from, to }, now);
    if (result.ok) sent += 1;
    else if (result.error.code === "unauthorized" || result.error.code === "key_mismatch") break;
  }
  return sent;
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
  return { result, notices: await takeInboxNotices(adapter, now) };
}

export async function applyCommand(
  adapter: BrowserAdapter,
  command: TabCommand,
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

/** How many tabs carry each address, across every window of a session. */
export function addressCounts(session: Session): Map<string, number> {
  const counts = new Map<string, number>();
  for (const win of session.windows) for (const tab of win.tabs) counts.set(tab.url, (counts.get(tab.url) ?? 0) + 1);
  return counts;
}

/**
 * The baseline a new move to `targetDeviceId` is confirmed against: for each
 * address, the tabs with it in the target's record now, plus the copies
 * earlier moves to the same target still wait to see. Counting those keeps
 * one copy from confirming two moves; when an earlier copy has already
 * arrived it is counted twice, and the later move waits and expires with its
 * source open rather than closing anything early.
 */
export async function moveBaseline(
  adapter: BrowserAdapter,
  targetDeviceId: string,
  record: Session,
  urls: string[],
): Promise<Record<string, number>> {
  const counts = addressCounts(record);
  const baseline: Record<string, number> = {};
  for (const url of urls) baseline[url] = counts.get(url) ?? 0;
  for (const move of await loadMoves(adapter)) {
    if (move.targetDeviceId !== targetDeviceId) continue;
    for (const tab of move.source.tabs) {
      const sent = tab.sentUrl ?? tab.url;
      if (sent in baseline) baseline[sent] = (baseline[sent] ?? 0) + 1;
    }
  }
  return baseline;
}

function moveKey(move: PendingMove): string {
  return `${move.commandId}|${move.source.kind === "local" ? "" : move.source.deviceId}`;
}

/**
 * Saves the moves this run kept, plus any a transfer recorded while it ran,
 * which a plain write of the run's own list would lose.
 */
async function saveMovesMerged(adapter: BrowserAdapter, kept: PendingMove[], seen: Set<string>): Promise<void> {
  const added = (await loadMoves(adapter)).filter((move) => !seen.has(moveKey(move)));
  await saveMoves(adapter, [...kept, ...added]);
}

/**
 * Finishes the moves whose copy is confirmed: the target marked the `open`
 * done and, for an address, the tabs with it in the target's own record have
 * risen above the move's baseline by as many as were sent. Only then is a
 * source tab here closed, and only if it still shows the address that was
 * sent; a source on another device gets a `close`, which that device checks
 * again, and which says how many tabs with the address must remain when the
 * source is the target itself. A move not confirmed within 14 days, or whose
 * command the server no longer has, is dropped with a note and its source
 * left as it is. Under the lease, like the inbox poll.
 */
export async function checkMoves(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  now = Date.now(),
): Promise<MovesResult> {
  const result = await underLease(adapter, now, () => checkMovesHeld(adapter, transport, now));
  return result ?? { ...NO_MOVES, waiting: (await loadMoves(adapter)).length };
}

async function checkMovesHeld(adapter: BrowserAdapter, transport: SyncTransport, now: number): Promise<MovesResult> {
  const moves = (await loadMoves(adapter)).map(
    (move): PendingMove => ({ ...move, source: { ...move.source } as PendingMove["source"] }),
  );
  if (moves.length === 0) return { ...NO_MOVES };
  const token = await loadToken(adapter);
  if (!token) return { ...NO_MOVES, waiting: moves.length };
  const seen = new Set(moves.map(moveKey));

  const statusOf = new Map<string, "pending" | "done">();
  const waitingIds = [...new Set(moves.filter((move) => !move.openDone).map((move) => move.commandId))];
  for (let i = 0; i < waitingIds.length; i += 50) {
    const got = await transport.getOutbox(token, waitingIds.slice(i, i + 50));
    if (!got.ok) {
      await absorb(adapter, got.error, now);
      return { ...NO_MOVES, waiting: moves.length };
    }
    for (const entry of got.value) statusOf.set(entry.commandId, entry.status);
  }

  const result: MovesResult = { ...NO_MOVES };
  const records = new Map<string, Map<string, number> | null>();
  const dropped = new Set<PendingMove>();
  let expiredTabs = 0;
  const drop = (move: PendingMove, tabs: number): void => {
    dropped.add(move);
    result.expired += 1;
    result.leftOpen += tabs;
    expiredTabs += tabs;
  };
  // What is saved mid-run: everything not yet dropped, this run's changes included.
  const persist = (): Promise<void> => saveMovesMerged(adapter, moves.filter((move) => !dropped.has(move)), seen);

  /** Sends the close a move owes, under the id it was saved with. True once it is on the server. */
  const sendClosing = async (move: PendingMove): Promise<boolean> => {
    if (!move.closing || move.source.kind !== "remote") return false;
    const sent = await sendCommand(
      adapter,
      transport,
      move.source.deviceId,
      { v: 1, op: "close", tabs: move.closing.tabs, createdAt: move.closing.at },
      now,
      { commandId: move.closing.commandId },
    );
    if (!sent.ok) return false;
    result.closed += move.closing.tabs.length;
    delete move.closing;
    return true;
  };

  for (const move of moves) {
    const expired = now - move.createdAt > MOVE_TTL_MS;
    // A close saved by an earlier run that did not get it out goes first.
    if (move.closing) await sendClosing(move);

    if (!move.openDone) {
      const status = statusOf.get(move.commandId);
      if (status === "done") move.openDone = true;
      else if (status === undefined || expired) {
        drop(move, move.source.tabs.length + (move.closing?.tabs.length ?? 0));
        continue;
      } else {
        continue;
      }
    }

    if (move.source.tabs.length > 0) {
      if (!records.has(move.targetDeviceId)) {
        const opened = await openDevice(adapter, transport, move.targetDeviceId, { recoverSuspended: false, now });
        records.set(move.targetDeviceId, opened.ok ? addressCounts(opened.session) : null);
      }
      const there = records.get(move.targetDeviceId);
      const arrived = (url: string): boolean => {
        const base = move.baseline?.[url];
        const sent = move.sent?.[url];
        if (!there || base === undefined || sent === undefined) return false;
        return (there.get(url) ?? 0) - base >= sent;
      };
      // Counted under the address the copy was opened with, closed by the one the source holds.
      const confirmed = move.source.tabs.filter((tab) => arrived(tab.sentUrl ?? tab.url));
      const unconfirmed = move.source.tabs.filter((tab) => !arrived(tab.sentUrl ?? tab.url));

      if (confirmed.length > 0 && move.source.kind === "local") {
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
      } else if (confirmed.length > 0 && move.source.kind === "remote" && !move.closing) {
        const within = move.source.deviceId === move.targetDeviceId;
        // A copy under another address than its source can never be taken by
        // the close, so it needs no `keep`.
        const entries = (confirmed as (CloseEntry & { sentUrl?: string })[]).map((tab) =>
          within && (tab.sentUrl === undefined || tab.sentUrl === tab.url)
            ? { w: tab.w, t: tab.t, url: tab.url, keep: move.sent?.[tab.url] ?? 1 }
            : { w: tab.w, t: tab.t, url: tab.url },
        );
        // Saved before it is sent: a second run, or this one after a crash,
        // sends the same id again, which the server keeps once.
        move.closing = { commandId: randomId(), at: now, tabs: entries };
        move.source = { kind: "remote", deviceId: move.source.deviceId, tabs: unconfirmed as CloseEntry[] };
        await persist();
        await sendClosing(move);
      }
    }

    if (move.source.tabs.length === 0 && !move.closing) {
      result.completed += 1;
      dropped.add(move);
      continue;
    }
    if (expired) drop(move, move.source.tabs.length + (move.closing?.tabs.length ?? 0));
  }
  const kept = moves.filter((move) => !dropped.has(move));
  result.waiting = kept.length;
  await saveMovesMerged(adapter, kept, seen);
  if (expiredTabs > 0) await patchState(adapter, { lastError: { code: "move_expired", at: now, tabs: expiredTabs } });
  return result;
}
