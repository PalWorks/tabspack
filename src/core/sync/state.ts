// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What sync remembers between wakes, task T-719, docs/SYNC.md section 6.
 *
 * Three keys in `storage.local`, read through the adapter, and one key object
 * in IndexedDB. The worker holds nothing in memory, because the browser
 * terminates it when idle; every entry point reads these afresh.
 */
import type { BrowserAdapter } from "../adapter/types.js";
import type { SyncErrorCode } from "./transport.js";

export const STATE_KEY = "syncState";
export const TOKEN_KEY = "syncToken";
export const CACHE_KEY = "syncCache";
/** The id the data key is kept under in the IndexedDB store. One account, one key. */
export const DATA_KEY_ID = "data";

/** Why sync stopped, kept until the next thing that works clears it. */
export interface SyncProblem {
  code: SyncErrorCode | "wrong_passphrase";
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
  /** The key this device holds. Null until a passphrase is entered, and after a key mismatch. */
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
}

/** A device's label once decrypted: docs/SYNC.md section 5. */
export interface DeviceLabel {
  name: string;
  browser: string;
  os: string;
  extensionVersion: string;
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
  await adapter.storageRemove([STATE_KEY, TOKEN_KEY, CACHE_KEY]);
  await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
}
