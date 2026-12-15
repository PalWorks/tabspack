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
import { OFFER_KEY } from "../durability.js";
import { countSession, type Session } from "../../types/session.js";
import {
  createDataKey,
  createJoinKeyPair,
  exportPublicKey,
  fromBase64Url,
  isPublicKeyBytes,
  matchNumber,
  openGrant,
  sealGrant,
  toBase64Url,
} from "./crypto.js";
import { open, seal } from "./envelope.js";
import { DEFAULT_PROFILE, labelComputer, labelProfile } from "./names.js";
import {
  BADGE_KEY,
  CACHE_KEY,
  DATA_KEY_ID,
  INBOX_KEY,
  JOIN_PRIVATE_ID,
  MOVES_KEY,
  STATE_KEY,
  TOKEN_KEY,
  forgetAll,
  forgetJoin,
  loadCache,
  loadDataKey,
  loadJoin,
  loadMoves,
  loadState,
  loadToken,
  patchState,
  saveJoin,
  saveMoves,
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
/** The inbox poll, T-723: every 5 minutes while signed in with the key (ADR-060). */
export const ALARM_INBOX = "tabspack-sync-inbox";
export const INBOX_MINUTES = 5;

/* Status ------------------------------------------------------------------------ */

export type SyncStatus =
  | { kind: "signed_out"; reason: "never" | "unauthorized"; email: string }
  /** Signed in without the account key: make it, or ask a device that has it. */
  | { kind: "needs_key"; reason: "new" | "key_mismatch"; state: SyncState }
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
    return { kind: "needs_key", reason: state.lastError?.code === "key_mismatch" ? "key_mismatch" : "new", state };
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

/** The computer a device is on before anyone names it: "Linux computer", ADR-059. */
export function defaultComputerName(os: string): string {
  const name = osName(os);
  return name === "" ? "Computer" : `${name} computer`;
}

/** The names a browser profile goes by now, with the ADR-059 defaults filled in. */
export async function effectiveNames(
  adapter: BrowserAdapter,
  state: Pick<SyncState, "computer" | "profile" | "deviceName"> | null,
): Promise<{ computer: string; profile: string }> {
  const computer = state?.computer.trim() || state?.deviceName.trim() || defaultComputerName((await adapter.platform()).os);
  return { computer, profile: state?.profile.trim() || DEFAULT_PROFILE };
}

/**
 * The label plaintext. `name` equals `computer`, so a reader from before T-724
 * still shows something sensible (ADR-059). A bare string is the computer, as
 * the device name was before.
 */
export async function deviceLabel(
  adapter: BrowserAdapter,
  names: string | { computer: string; profile: string },
): Promise<DeviceLabel> {
  const platform = await adapter.platform();
  const given = typeof names === "string" ? { computer: names, profile: DEFAULT_PROFILE } : names;
  const computer = given.computer.trim() || defaultComputerName(platform.os);
  const profile = given.profile.trim() || DEFAULT_PROFILE;
  return { name: computer, computer, profile, browser: platform.browser, os: osName(platform.os), extensionVersion: platform.extensionVersion };
}

/** A decrypted label. One written before T-724 reads as computer = name, profile = "Default". */
export function parseLabel(bytes: Uint8Array): DeviceLabel | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (typeof value !== "object" || value === null) return null;
    const label = value as Record<string, unknown>;
    const text = (key: string): string => (typeof label[key] === "string" ? (label[key] as string).slice(0, 200) : "");
    const read: DeviceLabel = {
      name: text("name"),
      browser: text("browser"),
      os: text("os"),
      extensionVersion: text("extensionVersion"),
      computer: text("computer"),
      profile: text("profile"),
    };
    return { ...read, computer: labelComputer(read), profile: labelProfile(read) };
  } catch {
    return null;
  }
}

/* Failure handling shared by every request --------------------------------------- */

/**
 * The two answers that change what this device is, wherever they turn up. A
 * 401 means the token is gone, so this device is signed out and says so. A key
 * mismatch means the account's key moved on without this device, so it stops
 * uploading and asks to be approved again.
 */
export async function absorb(adapter: BrowserAdapter, error: SyncError, now: number): Promise<void> {
  if (error.code === "unauthorized") {
    await adapter.storageRemove([TOKEN_KEY, CACHE_KEY, MOVES_KEY, INBOX_KEY]);
    await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
    await adapter.alarmClear(ALARM_SYNC);
    await adapter.alarmClear(ALARM_INBOX);
    await patchState(adapter, { keyId: null, lastError: { code: "unauthorized", at: now } });
  } else if (error.code === "key_mismatch" || error.code === "no_key") {
    await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
    await adapter.alarmClear(ALARM_INBOX);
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

  const text = stringify(toFile(withoutFavicons(session), { keepFavicons: false, exportedAt: new Date(now) }));
  const label = await deviceLabel(adapter, await effectiveNames(adapter, state));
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

/**
 * No icon address and no icon bytes in a sync record, ever (ADR-055): a
 * remote icon address names the site even where the title does not, and the
 * reading device draws icons from its own local cache instead.
 */
export function withoutFavicons(session: Session): Session {
  return {
    ...session,
    windows: session.windows.map((win) => ({
      ...win,
      tabs: win.tabs.map((tab) => {
        const { favIconUrl: _dropped, ...rest } = tab;
        return rest;
      }),
    })),
  };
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
  // A device missing from one list is not forgotten here: a server that left
  // it out once could then serve an older record of it as if new. Only this
  // device removing it (`removeDevice`), sign out and Start fresh forget it.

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
}

/**
 * The code is right: this device now has a token and an account, and needs
 * the account key before it can read or write anything (`setUpKey`). A new
 * device id each time, because sign out deleted the old one on the server.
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
  await forgetJoin(adapter);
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
    computer: "",
    profile: "",
    namesConfirmed: false,
  };
  await adapter.storageRemove([CACHE_KEY]);
  await adapter.storageSet({ [TOKEN_KEY]: verified.value.token, [STATE_KEY]: state });
  return { ok: true, value: { isNew: verified.value.isNew } };
}

/* The account key, without a passphrase: ADR-053 ---------------------------------- */

/**
 * Where getting the key stands. `ready` holds it (made here when `created`);
 * `joining` waits for a device that has it, showing `number`; `denied` is a
 * Not me from that device; `again` words it for a device that had the key
 * before somebody pressed Start fresh elsewhere.
 */
export type KeyStep =
  | { kind: "ready"; created: boolean }
  | { kind: "joining"; number: string; expiresAt: number; again: boolean }
  | { kind: "denied"; again: boolean }
  /**
   * Another device started fresh and the key moved on without this one. It
   * does not ask to join on its own: the person presses Ask to join (`rejoin`),
   * so a reset by somebody else cannot quietly hand them this browser's tabs.
   */
  | { kind: "rejoin" }
  | { kind: "error"; error: SyncError };

const NOT_SIGNED_IN: KeyStep = { kind: "error", error: { code: "unauthorized", status: 0 } };

/**
 * After sign in, and every time a page opens on a device without the key.
 * docs/SYNC.md section 6: `no_key` makes the key here and registers it; a key
 * matching the local one is ready; anything else is the join flow, which this
 * also polls once, so opening a page is enough to pick up an approval.
 */
export async function setUpKey(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  now = Date.now(),
  options: { ask?: boolean } = {},
): Promise<KeyStep> {
  const [state, token] = await Promise.all([loadState(adapter), loadToken(adapter)]);
  if (!state || !token) return NOT_SIGNED_IN;
  const keys = await transport.getKeys(token);
  if (!keys.ok && keys.error.code !== "no_key") {
    await absorb(adapter, keys.error, now);
    return { kind: "error", error: keys.error };
  }
  if (keys.ok) {
    const local = await loadDataKey(adapter, state);
    if (local && state.keyId === keys.value.keyId) return { kind: "ready", created: false };
  }
  // The key this device held moved on, or was wiped: somebody started fresh.
  if (state.keyId) await absorb(adapter, { code: "key_mismatch", status: 200 }, now);
  const existing = await loadJoin(adapter);
  if (existing?.denied) return { kind: "denied", again: await isAgain(adapter) };
  if (existing && existing.expiresAt > now && (await adapter.keyGet(JOIN_PRIVATE_ID))) return await pollJoin(adapter, transport, now);
  // After a Start fresh elsewhere, nothing more happens until the person asks.
  if (!options.ask && (await isAgain(adapter))) return { kind: "rejoin" };
  if (!keys.ok) {
    const made = await createDataKey();
    const put = await transport.putKeys(token, made.keyId, null);
    if (put.ok) {
      await adoptKey(adapter, made.key, made.keyId);
      return { kind: "ready", created: true };
    }
    // Another device made the key in the same moment: ask it instead.
    if (put.error.code !== "key_mismatch" && put.error.code !== "reauth_required") {
      await absorb(adapter, put.error, now);
      return { kind: "error", error: put.error };
    }
  }
  return await askToJoin(adapter, transport, now);
}

/**
 * The person asked: after a denial, or after another device started fresh
 * (`rejoin`). Any old request goes, then the key is made here when the account
 * has none, or a new join request is made.
 */
export async function rejoin(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<KeyStep> {
  if (!(await loadToken(adapter))) return NOT_SIGNED_IN;
  await forgetJoin(adapter);
  return await setUpKey(adapter, transport, now, { ask: true });
}

/**
 * One look at this device's join request: every 3 s while a page shows the
 * number. An approval is opened, kept and acted on here; a request the server
 * no longer has (15 minutes passed) is replaced at once with a new number.
 */
export async function pollJoin(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<KeyStep> {
  const [state, token, join] = await Promise.all([loadState(adapter), loadToken(adapter), loadJoin(adapter)]);
  if (!state || !token) return NOT_SIGNED_IN;
  if (!join) return await askToJoin(adapter, transport, now);
  const again = await isAgain(adapter);
  if (join.denied) return { kind: "denied", again };
  const privateKey = await adapter.keyGet(JOIN_PRIVATE_ID);
  if (!privateKey || join.expiresAt <= now) return await askToJoin(adapter, transport, now);
  const got = await transport.getJoin(token, join.joinId);
  if (!got.ok) {
    if (got.error.code === "not_found") return await askToJoin(adapter, transport, now);
    await absorb(adapter, got.error, now);
    return { kind: "error", error: got.error };
  }
  const answer = got.value;
  if (answer.status === "pending") return { kind: "joining", number: await numberOf(join.pub), expiresAt: join.expiresAt, again };
  if (answer.status === "denied") {
    await adapter.keyDelete(JOIN_PRIVATE_ID).catch(() => undefined);
    await saveJoin(adapter, { ...join, denied: true });
    return { kind: "denied", again };
  }
  const opened = await openGrant(answer.grant, privateKey, {
    accountId: state.accountId,
    joinerDeviceId: state.deviceId,
    keyId: answer.keyId,
  });
  // A grant that does not open was not made for this device's key. The server
  // has already let go of it, so the only way on is a new request.
  if (!opened.ok) return await askToJoin(adapter, transport, now);
  await adoptKey(adapter, opened.key, answer.keyId);
  return { kind: "ready", created: false };
}

/** A new join request: a new key pair, a new number. Replaces any earlier one. */
export async function askToJoin(adapter: BrowserAdapter, transport: SyncTransport, now = Date.now()): Promise<KeyStep> {
  const token = await loadToken(adapter);
  if (!token) return NOT_SIGNED_IN;
  await forgetJoin(adapter);
  const pair = await createJoinKeyPair();
  const pub = toBase64Url(await exportPublicKey(pair.publicKey));
  await adapter.keyPut(JOIN_PRIVATE_ID, pair.privateKey);
  const created = await transport.createJoin(token, pub);
  if (!created.ok) {
    await adapter.keyDelete(JOIN_PRIVATE_ID).catch(() => undefined);
    await absorb(adapter, created.error, now);
    return { kind: "error", error: created.error };
  }
  await saveJoin(adapter, { joinId: created.value.joinId, expiresAt: created.value.expiresAt, pub, denied: false });
  return { kind: "joining", number: await numberOf(pub), expiresAt: created.value.expiresAt, again: await isAgain(adapter) };
}

/**
 * Start fresh, for a device with no other device to hand: the server copy and
 * every join request go, and this device makes the new key. Other devices then
 * ask to be approved again. Nothing durable is lost, because every device
 * holds its own tabs and sends them again. Needs a fresh token: the sign in
 * just done gives one for ten minutes, and `code` renews it after that.
 */
export async function startFresh(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  code: string | null = null,
  now = Date.now(),
): Promise<SyncResult<null>> {
  const token = await loadToken(adapter);
  if (!token) return { ok: false, error: { code: "unauthorized", status: 0 } };
  if (code !== null) {
    const fresh = await transport.authReauth(token, normaliseCode(code));
    if (!fresh.ok) {
      await absorb(adapter, fresh.error, now);
      return fresh;
    }
  }
  const wiped = await transport.deleteAccountData(token);
  if (!wiped.ok) {
    await absorb(adapter, wiped.error, now);
    return wiped;
  }
  await forgetJoin(adapter);
  await adapter.keyDelete(DATA_KEY_ID).catch(() => undefined);
  // The server dropped every command with the old key, so nothing waits on them.
  await adapter.storageRemove([CACHE_KEY, MOVES_KEY, INBOX_KEY]);
  await patchState(adapter, { keyId: null, seenCounters: {}, lastSignature: null, lastUploadAt: null, lastError: null });
  const made = await createDataKey();
  const put = await transport.putKeys(token, made.keyId, null);
  if (!put.ok) {
    await absorb(adapter, put.error, now);
    return put;
  }
  await adoptKey(adapter, made.key, made.keyId);
  return { ok: true, value: null };
}

/** Longest computer or profile name kept. The label reader cuts at 200 anyway. */
export const MAX_NAME_CHARS = 80;

/**
 * The names the other devices show, ADR-059: stored, then the label is sealed
 * and uploaded at once, so they see it without a tab change. Either name left
 * out keeps its current value. `unchanged` when both are what they were.
 *
 * `confirm: false` leaves the naming card's answer as it was: a rename that
 * arrives from another browser profile on the same computer is not this
 * profile's answer.
 */
export async function applyDeviceNames(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  names: { computer?: string; profile?: string },
  now = Date.now(),
  options: { confirm?: boolean } = {},
): Promise<UploadOutcome> {
  const state = await loadState(adapter);
  if (!state) return { decision: "signed_out" };
  const clean = (value: string | undefined): string | undefined =>
    value === undefined ? undefined : value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_NAME_CHARS);
  const computer = clean(names.computer);
  const profile = clean(names.profile);
  const current = await effectiveNames(adapter, state);
  const nextComputer = computer || current.computer;
  const nextProfile = profile || current.profile;
  const confirmed = { namesConfirmed: options.confirm === false ? state.namesConfirmed : true };
  if (nextComputer === current.computer && nextProfile === current.profile && state.computer !== "" && state.profile !== "") {
    if (!state.namesConfirmed) await saveState(adapter, { ...state, ...confirmed });
    return { decision: "unchanged" };
  }
  await saveState(adapter, {
    ...state,
    ...confirmed,
    computer: nextComputer,
    profile: nextProfile,
    // The device name was the computer's name before T-724; kept equal so a
    // page that still reads it shows the same thing.
    deviceName: nextComputer,
    lastSignature: null,
    lastUploadAt: null,
  });
  return await runSync(adapter, transport, now);
}

/** The name the other devices show. Sent at once, so they see it without a tab change. Renames the computer. */
export async function renameDevice(adapter: BrowserAdapter, transport: SyncTransport, name: string): Promise<UploadOutcome> {
  const state = await loadState(adapter);
  if (!state) return { decision: "signed_out" };
  if (name.trim() === "" || name.trim() === (await effectiveNames(adapter, state)).computer) return { decision: "unchanged" };
  return await applyDeviceNames(adapter, transport, { computer: name });
}

/**
 * The inbox poll runs every 5 minutes while this device is signed in with the
 * key, and not otherwise (ADR-060). Called when the key arrives, when the
 * worker starts and after every upload, so the alarm follows the state.
 */
export async function ensureInboxAlarm(adapter: BrowserAdapter): Promise<boolean> {
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") {
    await adapter.alarmClear(ALARM_INBOX);
    return false;
  }
  const existing = await adapter.alarmGet(ALARM_INBOX);
  if (!existing || existing.periodInMinutes !== INBOX_MINUTES) {
    await adapter.alarmCreate(ALARM_INBOX, { delayInMinutes: INBOX_MINUTES, periodInMinutes: INBOX_MINUTES });
  }
  return true;
}

async function adoptKey(adapter: BrowserAdapter, key: CryptoKey, keyId: string): Promise<void> {
  await adapter.keyPut(DATA_KEY_ID, key);
  await forgetJoin(adapter);
  // Uploaded at once on the next pass, so the other devices see this one.
  await patchState(adapter, { keyId, lastSignature: null, lastUploadAt: null, lastError: null });
  await ensureInboxAlarm(adapter);
}

async function isAgain(adapter: BrowserAdapter): Promise<boolean> {
  return (await loadState(adapter))?.lastError?.code === "key_mismatch";
}

async function numberOf(pub: string): Promise<string> {
  const raw = fromBase64Url(pub);
  return raw ? await matchNumber(raw) : "--";
}

/* Approving another device --------------------------------------------------------- */

/** A browser asking to join, with the number it should be showing. */
export interface PendingJoin {
  joinId: string;
  deviceId: string;
  pub: string;
  number: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * The account's waiting browsers, for the banners and the badge dot. Only a
 * device that holds the key can approve, so any other answers an empty list
 * without asking the server.
 */
export async function listJoinRequests(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  now = Date.now(),
): Promise<SyncResult<PendingJoin[]>> {
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ok: true, value: [] };
  const token = (await loadToken(adapter)) as string;
  const got = await transport.listJoins(token);
  if (!got.ok) {
    await absorb(adapter, got.error, now);
    return got;
  }
  const pending: PendingJoin[] = [];
  for (const request of got.value) {
    const raw = fromBase64Url(request.pub);
    if (!isPublicKeyBytes(raw) || request.deviceId === status.state.deviceId || request.expiresAt <= now) continue;
    pending.push({ ...request, number: await matchNumber(raw) });
  }
  await setJoinBadge(adapter, pending.length);
  return { ok: true, value: pending };
}

/**
 * Approve: the data key, sealed to the new browser's public key, bound to its
 * device id and the key id. The server stores it for the new browser and can
 * open none of it.
 */
export async function approveJoinRequest(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  request: PendingJoin,
  now = Date.now(),
): Promise<SyncResult<null>> {
  const status = await syncStatus(adapter);
  if (status.kind !== "ready") return { ok: false, error: { code: "key_mismatch", status: 0 } };
  const token = (await loadToken(adapter)) as string;
  const key = await loadDataKey(adapter, status.state);
  const raw = fromBase64Url(request.pub);
  if (!key || !key.extractable || !isPublicKeyBytes(raw)) return { ok: false, error: { code: "unexpected", status: 0 } };
  const keyId = status.state.keyId as string;
  const grant = await sealGrant(key, raw, { accountId: status.state.accountId, joinerDeviceId: request.deviceId, keyId });
  const result = await transport.approveJoin(token, request.joinId, keyId, grant);
  if (!result.ok) await absorb(adapter, result.error, now);
  return result;
}

/** Not me: the request goes, and the new browser is told once. */
export async function denyJoinRequest(
  adapter: BrowserAdapter,
  transport: SyncTransport,
  joinId: string,
  now = Date.now(),
): Promise<SyncResult<null>> {
  const token = await loadToken(adapter);
  if (!token) return { ok: false, error: { code: "unauthorized", status: 0 } };
  const result = await transport.deleteJoin(token, joinId);
  if (!result.ok && result.error.code !== "not_found") {
    await absorb(adapter, result.error, now);
    return result;
  }
  return { ok: true, value: null };
}

/** The dot on the toolbar badge, and its tooltip. */
export const JOIN_BADGE = "\u2022";

/**
 * A dot while browsers wait for approval, cleared when none do. The recovery
 * offer of ADR-049 also uses the badge and matters more in the moment, so
 * while it shows, sync leaves the badge alone, and it only ever clears a dot
 * it put there itself.
 */
export async function setJoinBadge(adapter: BrowserAdapter, waiting: number): Promise<void> {
  const stored = await adapter.storageGet({ [BADGE_KEY]: false as unknown, [OFFER_KEY]: null as unknown });
  const offer = stored[OFFER_KEY] !== null && stored[OFFER_KEY] !== undefined;
  const on = stored[BADGE_KEY] === true;
  if (waiting > 0) {
    if (offer) return;
    await adapter.setBadge(JOIN_BADGE, 0, "working");
    await adapter.setActionTitle(adapter.getMessage("syncJoinBadgeTitle"));
    if (!on) await adapter.storageSet({ [BADGE_KEY]: true });
    return;
  }
  if (!on) return;
  await adapter.storageSet({ [BADGE_KEY]: false });
  if (offer) return;
  await adapter.setBadge("", 0);
  await adapter.setActionTitle("");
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
  await adapter.alarmClear(ALARM_INBOX);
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
  // The server deleted its commands, sent and received, so a move waiting on
  // it, or one that was to close tabs on it, waits for nothing now.
  const moves = await loadMoves(adapter);
  const kept = moves.filter(
    (move) => move.targetDeviceId !== deviceId && !(move.source.kind === "remote" && move.source.deviceId === deviceId),
  );
  if (kept.length !== moves.length) await saveMoves(adapter, kept);
  return { ok: true, value: null };
}

/** The code that proves it is the account's owner asking, for Reset. Sent to the account email. */
export async function requestResetCode(adapter: BrowserAdapter, transport: SyncTransport): Promise<SyncResult<null>> {
  const state = await loadState(adapter);
  if (!state) return { ok: false, error: { code: "unauthorized", status: 0 } };
  return await transport.authStart(state.email);
}
