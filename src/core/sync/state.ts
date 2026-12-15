// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What sync remembers between wakes, task T-719, docs/SYNC.md section 6.
 *
 * Seven keys in `storage.local`, read through the adapter, and up to two key
 * objects in IndexedDB: the data key, and while joining, this device's ECDH
 * private key (T-720). The worker holds nothing in memory, because the browser
 * terminates it when idle; every entry point reads these afresh.
 */
import type { BrowserAdapter } from "../adapter/types.js";
import type { SyncErrorCode } from "./transport.js";

export const STATE_KEY = "syncState";
export const TOKEN_KEY = "syncToken";
export const CACHE_KEY = "syncCache";
/** This device's join request, while it waits to be approved: docs/SYNC.md section 6. */
export const JOIN_KEY = "syncJoin";
/** Whether the join dot is on the toolbar badge, so only sync ever clears it. */
export const BADGE_KEY = "syncBadge";
/** Moves waiting for another device to confirm its copy before the source closes: T-723, ADR-060. */
export const MOVES_KEY = "syncMoves";
/**
 * What the inbox did while no page was open, for the next page to say, and the
 * ids of commands already applied, so one whose `done` was lost on the way is
 * never applied twice: T-723.
 */
export const INBOX_KEY = "syncInbox";
/** The id the data key is kept under in the IndexedDB store. One account, one key. */
export const DATA_KEY_ID = "data";
/** The id of this device's ECDH private key while a join request is open. */
export const JOIN_PRIVATE_ID = "join";

/** Why sync stopped, kept until the next thing that works clears it. */
export interface SyncProblem {
  code: SyncErrorCode;
  at: number;
  /** Tabs this device tried to send, on `too_large`. */
  tabs?: number;
  /** Seconds, on `rate_limited`. */
  retryAfter?: number;
}

export interface SyncState {
  accountId: string;
  deviceId: string;
  email: string;
  /** The key this device holds. Null until it makes or receives one, and after a key mismatch. */
  keyId: string | null;
  lastUploadAt: number | null;
  lastSignature: string | null;
  /** The counter of the last upload. The next one sends this plus one. */
  counter: number;
  /** The highest counter seen per remote device, so a rolled back record is refused. */
  seenCounters: Record<string, number>;
  lastError: SyncProblem | null;
  /**
   * The name this device shows to the others. Not in the list of section 6,
   * which names what the engine needs; the label is sealed from it on every
   * upload, so it has to live somewhere between wakes.
   */
  deviceName: string;
  /**
   * The computer this browser profile is on and the profile's own name, as the
   * person gave them (ADR-059). Empty until given; the label then uses
   * `deviceName`, and failing that "<OS> computer" and "Default".
   */
  computer: string;
  profile: string;
  /**
   * The person has answered, or dismissed, the one-time naming card. The pages
   * show the card while this is false and the device holds the key.
   */
  namesConfirmed: boolean;
}

/** A device's label once decrypted: docs/SYNC.md section 5. */
export interface DeviceLabel {
  /** Equal to `computer` from T-724, so a 1.3 reader still shows something sensible. */
  name: string;
  browser: string;
  os: string;
  extensionVersion: string;
  /** The computer this browser profile is on, ADR-059. Absent in labels written before T-724. */
  computer?: string;
  /** The browser profile's name, ADR-059. Absent in labels written before T-724. */
  profile?: string;
}

export type DeviceReadState = "ok" | "unreadable" | "rolled_back" | "empty";

export interface CachedDevice {
  deviceId: string;
  keyId: string | null;
  counter: number;
  size: number;
  updatedAt: number | null;
  lastSeenAt: number;
  label: DeviceLabel | null;
  /**
   * `unreadable` is "Can't read this device": another key, an unknown version,
   * or a label that will not decrypt. `rolled_back` is a counter lower than one
   * already seen. `empty` is signed in with nothing uploaded yet.
   */
  read: DeviceReadState;
}

export interface SyncCache {
  fetchedAt: number;
  self: string;
  cap: number;
  devices: CachedDevice[];
}

/**
 * This device's join request. The private key lives in IndexedDB beside it;
 * the public key is kept here in the clear, since it is public and the number
 * is computed from it on every paint.
 */
export interface JoinRecord {
  joinId: string;
  expiresAt: number;
  /** base64url raw public key. */
  pub: string;
  /** The other device pressed Not me. Kept until the person asks again. */
  denied: boolean;
}

export async function loadJoin(adapter: BrowserAdapter): Promise<JoinRecord | null> {
  const stored = await adapter.storageGet({ [JOIN_KEY]: null as unknown });
  const value = stored[JOIN_KEY] as Partial<JoinRecord> | null;
  if (!value || typeof value.joinId !== "string" || typeof value.pub !== "string" || typeof value.expiresAt !== "number") return null;
  return { joinId: value.joinId, expiresAt: value.expiresAt, pub: value.pub, denied: value.denied === true };
}

export async function saveJoin(adapter: BrowserAdapter, join: JoinRecord): Promise<void> {
  await adapter.storageSet({ [JOIN_KEY]: join });
}

/** The request and its private key, gone: approved, cancelled, or replaced. */
export async function forgetJoin(adapter: BrowserAdapter): Promise<void> {
  await adapter.storageRemove([JOIN_KEY]);
  await adapter.keyDelete(JOIN_PRIVATE_ID).catch(() => undefined);
}

/**
 * A move to another device, waiting for that device to confirm its copy before
 * the source tabs are closed (ADR-060). The source is this browser, by tab id,
 * or a third device, by position in its own capture.
 */
export interface PendingMove {
  /** The `open` command sent to the target. */
  commandId: string;
  targetDeviceId: string;
  createdAt: number;
  /** Set once the target has marked the `open` done; then only the close is left. */
  openDone: boolean;
  /**
   * For each address the `open` carried: how many tabs with it the target's
   * record held when the move was sent, plus copies earlier moves to the same
   * target were still waiting on. The same for every move of one command.
   * Absent in a move recorded before the audit of T-723: such a move is never
   * confirmed, and expires with its source left open.
   */
  baseline?: Record<string, number>;
  /** For each address, how many tabs with it the `open` carried. */
  sent?: Record<string, number>;
  /**
   * A `close` to a remote source, sealed and saved before it is sent, so a
   * second run, or a run after a crash, sends the same command id again and
   * the server refuses the copy as `duplicate`: the close goes out once.
   */
  closing?: { commandId: string; at: number; tabs: { w: number; t: number; url: string; keep?: number }[] };
  /**
   * Each source tab's address as the source holds it, which is what a close
   * checks. `sentUrl` is the address the `open` carried when it differs: a tab
   * parked by a suspender is sent as the page it stands for (ADR-023), and its
   * arrival is counted under that address.
   */
  source:
    | { kind: "local"; tabs: { tabId: number; url: string; sentUrl?: string }[] }
    | { kind: "remote"; deviceId: string; tabs: { w: number; t: number; url: string; sentUrl?: string }[] };
}

export async function loadMoves(adapter: BrowserAdapter): Promise<PendingMove[]> {
  const stored = await adapter.storageGet({ [MOVES_KEY]: null as unknown });
  const value = stored[MOVES_KEY];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (move): move is PendingMove =>
      typeof move === "object" &&
      move !== null &&
      typeof (move as PendingMove).commandId === "string" &&
      typeof (move as PendingMove).targetDeviceId === "string" &&
      typeof (move as PendingMove).createdAt === "number" &&
      typeof (move as PendingMove).source === "object" &&
      (move as PendingMove).source !== null &&
      Array.isArray((move as PendingMove).source.tabs),
  );
}

/**
 * Written only while signed in. A 401 in the middle of a run deletes the
 * pending moves (`absorb`), and the same run must not write them back.
 */
export async function saveMoves(adapter: BrowserAdapter, moves: PendingMove[]): Promise<void> {
  if (moves.length === 0 || !(await loadToken(adapter))) await adapter.storageRemove([MOVES_KEY]);
  else await adapter.storageSet({ [MOVES_KEY]: moves });
}

export async function loadState(adapter: BrowserAdapter): Promise<SyncState | null> {
  const stored = await adapter.storageGet({ [STATE_KEY]: null as unknown });
  const value = stored[STATE_KEY];
  if (typeof value !== "object" || value === null) return null;
  const state = value as Partial<SyncState>;
  if (typeof state.accountId !== "string" || typeof state.deviceId !== "string") return null;
  return {
    accountId: state.accountId,
    deviceId: state.deviceId,
    email: typeof state.email === "string" ? state.email : "",
    keyId: typeof state.keyId === "string" ? state.keyId : null,
    lastUploadAt: typeof state.lastUploadAt === "number" ? state.lastUploadAt : null,
    lastSignature: typeof state.lastSignature === "string" ? state.lastSignature : null,
    counter: typeof state.counter === "number" ? state.counter : 0,
    seenCounters: typeof state.seenCounters === "object" && state.seenCounters !== null ? { ...state.seenCounters } : {},
    lastError: state.lastError ?? null,
    deviceName: typeof state.deviceName === "string" ? state.deviceName : "",
    computer: typeof state.computer === "string" ? state.computer : "",
    profile: typeof state.profile === "string" ? state.profile : "",
    namesConfirmed: state.namesConfirmed === true,
  };
}

export async function saveState(adapter: BrowserAdapter, state: SyncState): Promise<void> {
  await adapter.storageSet({ [STATE_KEY]: state });
}

export async function patchState(adapter: BrowserAdapter, patch: Partial<SyncState>): Promise<SyncState | null> {
  const state = await loadState(adapter);
  if (!state) return null;
  const next = { ...state, ...patch };
  await saveState(adapter, next);
  return next;
}

export async function loadToken(adapter: BrowserAdapter): Promise<string | null> {
  const stored = await adapter.storageGet({ [TOKEN_KEY]: null as unknown });
  const value = stored[TOKEN_KEY];
  return typeof value === "string" && value !== "" ? value : null;
}

export async function loadCache(adapter: BrowserAdapter): Promise<SyncCache | null> {
  const stored = await adapter.storageGet({ [CACHE_KEY]: null as unknown });
  const value = stored[CACHE_KEY] as SyncCache | null;
  return value && typeof value.fetchedAt === "number" && Array.isArray(value.devices) ? value : null;
}

/**
 * The data key, but only when it is the key the state says it is. A key left
 * behind by an earlier account would decrypt nothing, and pretending to hold
 * one is how a device ends up uploading records nobody can read.
 */
export async function loadDataKey(adapter: BrowserAdapter, state: SyncState | null): Promise<CryptoKey | null> {
  if (!state?.keyId) return null;
  try {
    return await adapter.keyGet(DATA_KEY_ID);
  } catch {
    return null;
  }
}

/** Everything local, gone: sign out, and a 401. The server side is the caller's business. */
export async function forgetAll(adapter: BrowserAdapter): Promise<void> {
  await adapter.storageRemove([STATE_KEY, TOKEN_KEY, CACHE_KEY, MOVES_KEY, INBOX_KEY]);
  await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
  await forgetJoin(adapter);
}
