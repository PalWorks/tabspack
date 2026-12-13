// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The sync engine, task T-719, docs/SYNC.md section 6.
 *
 * Each install writes only its own record, an encrypted copy of its open tabs,
 * and reads the others'. This file decides when to upload, keeps the counters
 * that refuse a rolled back record, reads the device list into a cache the
 * interface can show at once, and turns a remote record back into a session
 * through `loadPack`, exactly like a file. Nothing here opens a tab: a remote
 * session goes to the import preview, DOMAIN business rule 4.
 *
 * Pure in the repository's sense: every side effect goes through the adapter or
 * the transport, both passed in, so the whole of it runs in node against the
 * fake adapter and a fake server.
 */
import type { BrowserAdapter } from "../adapter/types.js";
import { collectSession } from "../collect.js";
import { signature } from "../compare.js";
import { loadPack, type LoadResult } from "../import.js";
import { stringify, toFile } from "../serialize.js";
import { countSession, type Session } from "../../types/session.js";
import { createAccountKey, fromBase64Url, toBase64Url, unlockAccountKey } from "./crypto.js";
import { open, seal } from "./envelope.js";
import {
  CACHE_KEY,
  DATA_KEY_ID,
  STATE_KEY,
  TOKEN_KEY,
  forgetAll,
  loadCache,
  loadDataKey,
  loadState,
  loadToken,
  patchState,
  saveState,
  type CachedDevice,
  type DeviceLabel,
  type SyncCache,
  type SyncProblem,
  type SyncState,
} from "./state.js";
import { SYNC_PERMISSION, type SyncError, type SyncResult, type SyncTransport } from "./transport.js";

export const ALARM_SYNC = "tabspack-sync";
/** How long after a tab change the upload is considered. Chromium's shortest alarm. */
export const SYNC_DELAY_MINUTES = 0.5;
/** At most one upload in this long. Later changes wait for the trailing upload. */
export const UPLOAD_GAP_MS = 5 * 60_000;
/** How long to wait before trying again after the server did not take an upload. */
export const RETRY_MINUTES = 5;

/* Status ------------------------------------------------------------------------ */

export type SyncStatus =
  | { kind: "signed_out"; reason: "never" | "unauthorized"; email: string }
  | { kind: "needs_passphrase"; reason: "new" | "key_mismatch"; state: SyncState }
  | { kind: "no_permission"; state: SyncState }
  | { kind: "ready"; state: SyncState };

/**
 * Where sync stands, from storage alone: no request. The popup and the pane
 * paint from this before anything is fetched.
 */
export async function syncStatus(adapter: BrowserAdapter): Promise<SyncStatus> {
  const [state, token] = await Promise.all([loadState(adapter), loadToken(adapter)]);
  if (!state || !token) {
    const unauthorized = state?.lastError?.code === "unauthorized";
    return { kind: "signed_out", reason: unauthorized ? "unauthorized" : "never", email: state?.email ?? "" };
  }
  if (!(await adapter.hasOrigins([SYNC_PERMISSION]))) return { kind: "no_permission", state };
  if (!state.keyId || !(await loadDataKey(adapter, state))) {
    return { kind: "needs_passphrase", reason: state.lastError?.code === "key_mismatch" ? "key_mismatch" : "new", state };
  }
  return { kind: "ready", state };
}

/* Device name and label ------------------------------------------------------- */

const OS_NAMES: Record<string, string> = {
  mac: "macOS",
  win: "Windows",
  linux: "Linux",
  cros: "ChromeOS",
  android: "Android",
  openbsd: "OpenBSD",
  fuchsia: "Fuchsia",
};

/**
 * A readable operating system name from `runtime.getPlatformInfo().os`. This is
 * a label for a person, from the provenance the adapter already reports; it
 * decides no behaviour, so it is not browser sniffing.
 */
export function osName(os: string): string {
  return OS_NAMES[os] ?? (os === "" || os === "unknown" ? "" : os);
}

export async function deviceLabel(adapter: BrowserAdapter, name: string): Promise<DeviceLabel> {
  const platform = await adapter.platform();
  return { name, browser: platform.browser, os: osName(platform.os), extensionVersion: platform.extensionVersion };
}

function parseLabel(bytes: Uint8Array): DeviceLabel | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (typeof value !== "object" || value === null) return null;
    const label = value as Record<string, unknown>;
    const text = (key: string): string => (typeof label[key] === "string" ? (label[key] as string).slice(0, 200) : "");
    return { name: text("name"), browser: text("browser"), os: text("os"), extensionVersion: text("extensionVersion") };
  } catch {
    return null;
  }
}

/* Failure handling shared by every request --------------------------------------- */

/**
 * The two answers that change what this device is, wherever they turn up. A
 * 401 means the token is gone, so this device is signed out and says so. A key
 * mismatch means the account's key moved on without this device, so it stops
 * uploading and asks for the passphrase again.
 */
async function absorb(adapter: BrowserAdapter, error: SyncError, now: number): Promise<void> {
  if (error.code === "unauthorized") {
    await adapter.storageRemove([TOKEN_KEY, CACHE_KEY]);
    await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
    await adapter.alarmClear(ALARM_SYNC);
    await patchState(adapter, { keyId: null, lastError: { code: "unauthorized", at: now } });
  } else if (error.code === "key_mismatch" || error.code === "no_key") {
    await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
    await patchState(adapter, { keyId: null, lastError: { code: "key_mismatch", at: now } });
  }
}

function problemOf(error: SyncError, now: number, extra: Partial<SyncProblem> = {}): SyncProblem {
  return { code: error.code, at: now, ...(error.retryAfter !== undefined ? { retryAfter: error.retryAfter } : {}), ...extra };
}

/* Uploading ------------------------------------------------------------------------ */

/**
 * A tab changed: consider an upload once things are quiet. One storage read
 * for a device that is not signed in, and nothing else.
 */
export async function scheduleSync(adapter: BrowserAdapter): Promise<boolean> {
  if (!(await loadToken(adapter))) return false;
  if (await adapter.alarmGet(ALARM_SYNC)) return false;
  await adapter.alarmCreate(ALARM_SYNC, { delayInMinutes: SYNC_DELAY_MINUTES });
  return true;
}

export type UploadDecision =
  | "signed_out"
  | "no_key"
  | "no_permission"
  | "empty"
  | "unchanged"
  | "deferred"
  | "uploaded"
  | "failed";

export interface UploadOutcome {
  decision: UploadDecision;
  error?: SyncError;
  /** The counter sent, on `uploaded`. */
  counter?: number;
}

/**
 * The alarm fired. docs/SYNC.md section 6, in order: not signed in, no key or
 * no host permission stops; an unchanged signature stops; under five minutes
 * since the last upload re-arms the alarm for the rest (the trailing upload);
 * otherwise upload, counter plus one.
 *
 * The capture is the engine's own, without private windows, and never reads
 * the recovery copy, so sync works the same with that setting off.
 */
export async function runSync(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<UploadOutcome> {
  const [state, token] = await Promise.all([loadState(adapter), loadToken(adapter)]);
  if (!state || !token) return { decision: "signed_out" };
  const key = await loadDataKey(adapter, state);
  if (!state.keyId || !key) return { decision: "no_key" };
  if (!(await adapter.hasOrigins([SYNC_PERMISSION]))) return { decision: "no_permission" };

  const session = await collectSession(adapter, { scope: "all_windows", includeIncognito: false, now });
  const counts = countSession(session);
  // A browser closing its last window reports its tabs closing one by one. An
  // upload of nothing at that moment would show every other device an empty
  // browser, so an empty capture is never sent.
  if (counts.tabs === 0) return { decision: "empty" };
  const sig = signature(session);
  if (sig === state.lastSignature) return { decision: "unchanged" };

  if (state.lastUploadAt !== null && now - state.lastUploadAt < UPLOAD_GAP_MS) {
    const remaining = UPLOAD_GAP_MS - (now - state.lastUploadAt);
    await adapter.alarmCreate(ALARM_SYNC, { delayInMinutes: Math.max(SYNC_DELAY_MINUTES, remaining / 60_000) });
    return { decision: "deferred" };
  }

  const text = stringify(toFile(session, { keepFavicons: false, exportedAt: new Date(now) }));
  const label = await deviceLabel(adapter, state.deviceName);
  let counter = state.counter + 1;
  let result = await upload(transport, token, state, key, state.keyId, counter, text, label);

  // Another copy of this device got further, which a restored profile can do.
  // Catch up to the server's counter and try once more.
  if (!result.ok && result.error.code === "stale_counter") {
    const list = await transport.listDevices(token);
    const mine = list.ok ? list.value.devices.find((device) => device.deviceId === state.deviceId) : undefined;
    if (mine) {
      counter = Math.max(counter, mine.counter + 1);
      result = await upload(transport, token, state, key, state.keyId, counter, text, label);
    }
  }

  if (result.ok) {
    await saveState(adapter, { ...state, counter, lastUploadAt: now, lastSignature: sig, lastError: null });
    return { decision: "uploaded", counter };
  }
  const error = result.error;
  await absorb(adapter, error, now);
  if (error.code !== "unauthorized" && error.code !== "key_mismatch" && error.code !== "no_key") {
    await patchState(adapter, { lastError: problemOf(error, now, error.code === "too_large" ? { tabs: counts.tabs } : {}) });
    // Worth another try later on its own: the network, a busy server, a full
    // account the person may clear. A record too large stays too large until
    // the tabs change, which schedules the next try anyway.
    if (error.code !== "too_large") await adapter.alarmCreate(ALARM_SYNC, { delayInMinutes: RETRY_MINUTES });
  }
  return { decision: "failed", error };
}

async function upload(
  transport: SyncTransport,
  token: string,
  state: SyncState,
  key: CryptoKey,
  keyId: string,
  counter: number,
  text: string,
  label: DeviceLabel,
): Promise<SyncResult<null>> {
  const context = { accountId: state.accountId, deviceId: state.deviceId, keyId, counter };
  const body = await seal("record", context, key, new TextEncoder().encode(text), { gzip: true });
  const sealedLabel = await seal("label", context, key, new TextEncoder().encode(JSON.stringify(label)), { gzip: false });
  return await transport.putRecord(token, { deviceId: state.deviceId, body, keyId, counter, label: toBase64Url(sealedLabel) });
}

/* Reading the other devices ------------------------------------------------------- */

export interface DevicesView {
  status: SyncStatus;
  /** The list to show: fresh when `error` is null, the last one otherwise. */
  cache: SyncCache | null;
  /** Why the list is not fresh. `offline` shows the cache with its time. */
  error: SyncError | null;
}

/**
 * Fetches the device list and decrypts the labels, then caches it with its
 * fetch time. Called only when the popup or the manager opens. Offline keeps
 * the last list; a 401 signs this device out; a key that moved on stops it.
 */
export async function refreshDevices(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<DevicesView> {
  const status = await syncStatus(adapter);
  const cached = await loadCache(adapter);
  if (status.kind !== "ready") return { status, cache: status.kind === "signed_out" ? null : cached, error: null };
  const state = status.state;
  const token = (await loadToken(adapter)) as string;
  const key = (await loadDataKey(adapter, state)) as CryptoKey;

  const keys = await transport.getKeys(token);
  if (!keys.ok || keys.value.keyId !== state.keyId) {
    const error: SyncError = keys.ok ? { code: "key_mismatch", status: 200 } : keys.error;
    await absorb(adapter, error, now);
    return { status: await syncStatus(adapter), cache: cached, error };
  }
  const list = await transport.listDevices(token);
  if (!list.ok) {
    await absorb(adapter, list.error, now);
    return { status: await syncStatus(adapter), cache: cached, error: list.error };
  }

  const seen = { ...state.seenCounters };
  const devices: CachedDevice[] = [];
  for (const entry of list.value.devices) {
    const base = {
      deviceId: entry.deviceId,
      keyId: entry.keyId,
      counter: entry.counter,
      size: entry.size,
      updatedAt: entry.updatedAt,
      lastSeenAt: entry.lastSeenAt,
    };
    if (!entry.label || !entry.keyId || entry.counter < 1) {
      devices.push({ ...base, label: null, read: "empty" });
      continue;
    }
    if (entry.deviceId !== state.deviceId && entry.counter < (seen[entry.deviceId] ?? 0)) {
      devices.push({ ...base, label: null, read: "rolled_back" });
      continue;
    }
    const label = await readLabel(state, key, entry.deviceId, entry.keyId, entry.counter, entry.label);
    if (!label) {
      devices.push({ ...base, label: null, read: "unreadable" });
      continue;
    }
    if (entry.deviceId !== state.deviceId) seen[entry.deviceId] = Math.max(seen[entry.deviceId] ?? 0, entry.counter);
    devices.push({ ...base, label, read: "ok" });
  }
  // A device removed from the account is forgotten here too.
  const present = new Set(devices.map((device) => device.deviceId));
  for (const id of Object.keys(seen)) if (!present.has(id)) delete seen[id];

  const cache: SyncCache = { fetchedAt: now, self: list.value.self, cap: list.value.cap, devices };
  await adapter.storageSet({ [CACHE_KEY]: cache });
  const latest = await patchState(adapter, { seenCounters: seen });
  return { status: latest ? { kind: "ready", state: latest } : status, cache, error: null };
}

async function readLabel(
  state: SyncState,
  key: CryptoKey,
  deviceId: string,
  keyId: string,
  counter: number,
  label: string,
): Promise<DeviceLabel | null> {
  // Another key's envelope cannot be opened with ours: "Can't read this device".
  if (keyId !== state.keyId) return null;
  const bytes = fromBase64Url(label);
  if (!bytes) return null;
  const opened = await open("label", { accountId: state.accountId, deviceId, keyId, counter }, key, bytes);
  return opened.ok ? parseLabel(opened.plaintext) : null;
}

export type OpenDeviceResult =
  | { ok: true; session: Session; load: LoadResult; counter: number }
  | { ok: false; reason: "unreadable" | "rolled_back" | "not_ready"; load?: LoadResult }
  | { ok: false; reason: "transport"; error: SyncError };

/**
 * One device's tabs, as a session for the import preview. The record is
 * decrypted, gunzipped, and passed to `loadPack` exactly like an imported file,
 * so the same validation and the same URL scheme rules apply: a `javascript:`
 * address in a remote record is flagged and never opened, like one in a file.
 *
 * A record that will not decrypt, has an unknown version, or does not load
 * marks only its own row as unreadable.
 */
export async function openDevice(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  deviceId: string,
  options: { recoverSuspended?: boolean; now?: number } = {},
): Promise<OpenDeviceResult> {
  const now = options.now ?? Date.now();
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ok: false, reason: "not_ready" };
  const state = status.state;
  const token = (await loadToken(adapter)) as string;
  const key = (await loadDataKey(adapter, state)) as CryptoKey;

  const fetched = await transport.getRecord(token, deviceId);
  if (!fetched.ok) {
    await absorb(adapter, fetched.error, now);
    return { ok: false, reason: "transport", error: fetched.error };
  }
  const record = fetched.value;
  if (deviceId !== state.deviceId && record.counter < (state.seenCounters[deviceId] ?? 0)) {
    await markRow(adapter, deviceId, "rolled_back");
    return { ok: false, reason: "rolled_back" };
  }
  if (record.keyId !== state.keyId) {
    await markRow(adapter, deviceId, "unreadable");
    return { ok: false, reason: "unreadable" };
  }
  const opened = await open(
    "record",
    { accountId: state.accountId, deviceId, keyId: record.keyId, counter: record.counter },
    key,
    record.body,
  );
  if (!opened.ok) {
    await markRow(adapter, deviceId, "unreadable");
    return { ok: false, reason: "unreadable" };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(opened.plaintext);
  } catch {
    await markRow(adapter, deviceId, "unreadable");
    return { ok: false, reason: "unreadable" };
  }
  const load = loadPack(text, { now, ...(options.recoverSuspended !== undefined ? { recoverSuspended: options.recoverSuspended } : {}) });
  if (!load.ok || !load.session) {
    await markRow(adapter, deviceId, "unreadable");
    return { ok: false, reason: "unreadable", load };
  }
  if (deviceId !== state.deviceId) {
    const seen = { ...state.seenCounters, [deviceId]: Math.max(state.seenCounters[deviceId] ?? 0, record.counter) };
    await patchState(adapter, { seenCounters: seen });
  }
  return { ok: true, session: load.session, load, counter: record.counter };
}

async function markRow(adapter: BrowserAdapter, deviceId: string, read: CachedDevice["read"]): Promise<void> {
  const cache = await loadCache(adapter);
  if (!cache) return;
  const devices = cache.devices.map((device) => (device.deviceId === deviceId ? { ...device, read } : device));
  await adapter.storageSet({ [CACHE_KEY]: { ...cache, devices } });
}

/* Signing in ---------------------------------------------------------------------- */

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Good enough to send, not a validation: the server is the judge, and says `bad_email`. */
export function emailLooksUsable(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/** Six digits, whatever was typed around them: spaces and dashes are the reader's. */
export function normaliseCode(code: string): string {
  return code.replace(/[\s-]/g, "");
}

export function codeLooksUsable(code: string): boolean {
  return /^\d{6}$/.test(normaliseCode(code));
}

export async function requestCode(transport: SyncTransport, email: string): Promise<SyncResult<null>> {
  return await transport.authStart(normaliseEmail(email));
}

export interface VerifiedSignIn {
  isNew: boolean;
  /** Whether the account already has a key: unlock it, or create one. */
  hasKey: boolean;
}

/**
 * The code is right: this device now has a token and an account, and needs a
 * passphrase before it can read or write anything. A new device id each time,
 * because sign out deleted the old one on the server.
 */
export async function verifyCode(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  input: { email: string; code: string; deviceId: string; deviceName: string },
): Promise<SyncResult<VerifiedSignIn>> {
  const email = normaliseEmail(input.email);
  const verified = await transport.authVerify(email, normaliseCode(input.code), input.deviceId);
  if (!verified.ok) return verified;
  await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
  const state: SyncState = {
    accountId: verified.value.accountId,
    deviceId: input.deviceId,
    email,
    keyId: null,
    lastUploadAt: null,
    lastSignature: null,
    counter: 0,
    seenCounters: {},
    lastError: null,
    deviceName: input.deviceName.trim(),
  };
  await adapter.storageRemove([CACHE_KEY]);
  await adapter.storageSet({ [TOKEN_KEY]: verified.value.token, [STATE_KEY]: state });
  const keys = await transport.getKeys(verified.value.token);
  if (!keys.ok && keys.error.code !== "no_key") return keys;
  return { ok: true, value: { isNew: verified.value.isNew, hasKey: keys.ok } };
}

/**
 * Whether the account already has a key, so the passphrase step knows to ask
 * for the existing passphrase or to have one chosen. A device that was told
 * about a key mismatch, or that signed in on an earlier visit, asks here.
 */
export async function accountHasKey(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<SyncResult<boolean>> {
  const token = await loadToken(adapter);
  if (!token) return { ok: false, error: { code: "unauthorized", status: 0 } };
  const keys = await transport.getKeys(token);
  if (keys.ok) return { ok: true, value: true };
  if (keys.error.code === "no_key") return { ok: true, value: false };
  await absorb(adapter, keys.error, now);
  return keys;
}

export type PassphraseOutcome =
  | { ok: true; created: boolean }
  | { ok: false; reason: "wrong_passphrase" | "key_exists" | "not_signed_in" | "malformed" }
  | { ok: false; reason: "transport"; error: SyncError };

/**
 * Unlocks the account's key with the passphrase, or creates the key when the
 * account has none (first device, or after Reset). A wrong passphrase stores
 * nothing. Another device creating a key in the same minute is `key_exists`,
 * and the interface asks for that passphrase instead.
 */
export async function enterPassphrase(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  passphrase: string,
  options: { deviceName?: string; iterations?: number; now?: number } = {},
): Promise<PassphraseOutcome> {
  const now = options.now ?? Date.now();
  const [state, token] = await Promise.all([loadState(adapter), loadToken(adapter)]);
  if (!state || !token) return { ok: false, reason: "not_signed_in" };

  const keys = await transport.getKeys(token);
  let key: CryptoKey;
  let keyId: string;
  let created = false;
  if (keys.ok) {
    const unlocked = await unlockAccountKey(passphrase, state.accountId, keys.value);
    if (!unlocked.ok) return { ok: false, reason: unlocked.reason };
    key = unlocked.key;
    keyId = keys.value.keyId;
  } else if (keys.error.code === "no_key") {
    const made = await createAccountKey(passphrase, state.accountId, {
      ...(options.iterations !== undefined ? { iterations: options.iterations } : {}),
    });
    const put = await transport.putKeys(token, made.record, null);
    if (!put.ok) {
      if (put.error.code === "key_mismatch" || put.error.code === "reauth_required") return { ok: false, reason: "key_exists" };
      await absorb(adapter, put.error, now);
      return { ok: false, reason: "transport", error: put.error };
    }
    key = made.key;
    keyId = made.record.keyId;
    created = true;
  } else {
    await absorb(adapter, keys.error, now);
    return { ok: false, reason: "transport", error: keys.error };
  }

  await adapter.keyPut(DATA_KEY_ID, key);
  await saveState(adapter, {
    ...state,
    keyId,
    // Uploaded at once on the next pass, so the other devices see this one.
    lastSignature: null,
    lastUploadAt: null,
    lastError: null,
    deviceName: options.deviceName?.trim() || state.deviceName,
  });
  return { ok: true, created };
}

/* Leaving -------------------------------------------------------------------------- */

/**
 * Sign out: this device's record, index row and token go from the server, then
 * everything local goes. Offline refuses rather than half signing out, because
 * a token forgotten here could never delete the record it left behind. A 401
 * means the server already forgot this device, so local is all that is left.
 */
export async function signOut(adapter: BrowserAdapter, transport: SyncTransport): Promise<SyncResult<null>> {
  const [state, token] = await Promise.all([loadState(adapter), loadToken(adapter)]);
  if (state && token) {
    const result = await transport.deleteDevice(token, state.deviceId);
    if (!result.ok && result.error.code !== "unauthorized" && result.error.code !== "not_found") return result;
  }
  await forgetAll(adapter);
  await adapter.alarmClear(ALARM_SYNC);
  return { ok: true, value: null };
}

/** Removes another device from the account: its record, its row and its tokens. */
export async function removeDevice(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  deviceId: string,
  now = Date.now(),
): Promise<SyncResult<null>> {
  const token = await loadToken(adapter);
  if (!token) return { ok: false, error: { code: "unauthorized", status: 0 } };
  const result = await transport.deleteDevice(token, deviceId);
  if (!result.ok && result.error.code !== "not_found") {
    await absorb(adapter, result.error, now);
    return result;
  }
  const cache = await loadCache(adapter);
  if (cache) {
    await adapter.storageSet({ [CACHE_KEY]: { ...cache, devices: cache.devices.filter((device) => device.deviceId !== deviceId) } });
  }
  const state = await loadState(adapter);
  if (state) {
    const seen = { ...state.seenCounters };
    delete seen[deviceId];
    await saveState(adapter, { ...state, seenCounters: seen });
  }
  return { ok: true, value: null };
}

/** The code that proves it is the account's owner asking, for Reset. Sent to the account email. */
export async function requestResetCode(adapter: BrowserAdapter, transport: SyncTransport): Promise<SyncResult<null>> {
  const state = await loadState(adapter);
  if (!state) return { ok: false, error: { code: "unauthorized", status: 0 } };
  return await transport.authStart(state.email);
}

/**
 * Reset sync: the key and every record go from the server. Nothing local is
 * touched beyond sync's own state, so no tab, snapshot or setting is lost.
 * Devices stay signed in and are asked for a new passphrase.
 */
export async function resetSync(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  code: string,
  now = Date.now(),
): Promise<SyncResult<null>> {
  const token = await loadToken(adapter);
  if (!token) return { ok: false, error: { code: "unauthorized", status: 0 } };
  const fresh = await transport.authReauth(token, normaliseCode(code));
  if (!fresh.ok) {
    await absorb(adapter, fresh.error, now);
    return fresh;
  }
  const wiped = await transport.deleteAccountData(token);
  if (!wiped.ok) {
    await absorb(adapter, wiped.error, now);
    return wiped;
  }
  await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
  await adapter.storageRemove([CACHE_KEY]);
  await patchState(adapter, { keyId: null, seenCounters: {}, lastSignature: null, lastUploadAt: null, lastError: null });
  return { ok: true, value: null };
}
