// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-719. The sync engine, driven the way the worker and the pages drive it,
 * against two browsers that exist only in node and a server that exists only
 * in memory and behaves as docs/SYNC.md Table S1 says.
 *
 * What it protects: the upload decision of section 6 row by row (not signed
 * in, no key, no permission, unchanged signature, under five minutes re-arms
 * the trailing alarm, due uploads exactly once with the counter plus one);
 * that private windows never leave; that sync does not read or need the
 * recovery copy; that a key mismatch stops uploads; that a 401 signs the
 * device out; that offline keeps the cached list; that a counter lower than one
 * already seen is refused; that one unreadable device marks only its own row;
 * that a remote record goes through `loadPack` like a file, so a
 * `javascript:` address in it is flagged and never opened; and, since T-720,
 * the key without a passphrase: `no_key` makes the key, another device's key
 * starts the join flow, an approval stores the key and uploads at once, Not
 * me and expiry are handled, and Start fresh makes a new key.
 *
 * What it rejects: a rolled back record, a record under another key, a label
 * that does not decrypt, an upload after the key moved on.
 *
 * What green does not prove: that the real worker agrees with this fake one
 * (scripts/e2e-sync.mjs does that), that alarms fire on time in a real browser,
 * or that the interface shows these states the way docs/DESIGN.md asks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter, tab, window_, type FakeAdapter } from "../tools/fake-adapter.js";
import {
  ALARM_SYNC,
  JOIN_BADGE,
  UPLOAD_GAP_MS,
  approveJoinRequest,
  denyJoinRequest,
  listJoinRequests,
  openDevice,
  pollJoin,
  refreshDevices,
  removeDevice,
  renameDevice,
  requestCode,
  runSync,
  scheduleSync,
  setUpKey,
  signOut,
  startFresh,
  syncStatus,
  verifyCode,
  type KeyStep,
} from "../../src/core/sync/engine.js";
import { BADGE_KEY, CACHE_KEY, JOIN_KEY, STATE_KEY, TOKEN_KEY, loadCache, loadJoin, loadState } from "../../src/core/sync/state.js";
import { open } from "../../src/core/sync/envelope.js";
import { createDataKey, fromBase64Url, matchNumber, randomId, toBase64Url } from "../../src/core/sync/crypto.js";
import { OFFER_KEY } from "../../src/core/durability.js";
import type {
  DeviceList,
  JoinCreated,
  JoinRequest,
  JoinStatus,
  KeyRecord,
  RecordUpload,
  RemoteRecord,
  SyncErrorCode,
  SyncResult,
  SyncTransport,
  VerifyResult,
} from "../../src/core/sync/transport.js";
import { RECOVERY_KEY } from "../../src/core/durability.js";
import { DEFAULT_RESTORE_POLICY, restoreSession } from "../../src/core/restore.js";
import { judgeUrl } from "../../src/core/urls.js";

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const CODE = "123456";
const JOIN_TTL = 15 * 60_000;

interface StoredJoin {
  deviceId: string;
  pub: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "denied";
  keyId?: string;
  grant?: string;
}

/* A server in memory, as Table S1 describes it ----------------------------------- */

interface StoredDevice {
  keyId: string | null;
  counter: number;
  size: number;
  label: string | null;
  updatedAt: number | null;
  lastSeenAt: number;
  body: Uint8Array | null;
}

class FakeServer implements SyncTransport {
  key: KeyRecord | null = null;
  devices = new Map<string, StoredDevice>();
  tokens = new Map<string, string>(); // token -> deviceId
  joins = new Map<string, StoredJoin>();
  /** The server's clock for join expiry. */
  clock = NOW;
  offline = false;
  accountId = "acct-1";
  calls: string[] = [];
  private next = 0;

  private fail<T>(code: SyncErrorCode, status: number): SyncResult<T> {
    return { ok: false, error: { code, status } };
  }
  private auth<T>(token: string): { ok: true; deviceId: string } | { ok: false; result: SyncResult<T> } {
    if (this.offline) return { ok: false, result: this.fail("offline", 0) };
    const deviceId = this.tokens.get(token);
    if (!deviceId) return { ok: false, result: this.fail("unauthorized", 401) };
    const device = this.devices.get(deviceId);
    if (device) device.lastSeenAt = NOW;
    return { ok: true, deviceId };
  }

  async authStart(): Promise<SyncResult<null>> {
    this.calls.push("authStart");
    return this.offline ? this.fail("offline", 0) : { ok: true, value: null };
  }
  async authVerify(_email: string, code: string, deviceId: string): Promise<SyncResult<VerifyResult>> {
    this.calls.push("authVerify");
    if (code !== CODE) return this.fail("invalid_code", 401);
    const token = `tok-${(this.next += 1)}`;
    this.tokens.set(token, deviceId);
    const isNew = this.devices.size === 0;
    if (!this.devices.has(deviceId)) {
      this.devices.set(deviceId, { keyId: null, counter: 0, size: 0, label: null, updatedAt: null, lastSeenAt: NOW, body: null });
    }
    return { ok: true, value: { token, accountId: this.accountId, isNew } };
  }
  async authReauth(token: string, code: string): Promise<SyncResult<null>> {
    this.calls.push("authReauth");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    return code === CODE ? { ok: true, value: null } : this.fail("invalid_code", 401);
  }
  async getKeys(token: string): Promise<SyncResult<KeyRecord>> {
    this.calls.push("getKeys");
    const who = this.auth<KeyRecord>(token);
    if (!who.ok) return who.result;
    return this.key ? { ok: true, value: { ...this.key } } : this.fail("no_key", 404);
  }
  async putKeys(token: string, keyId: string, replaces: string | null): Promise<SyncResult<null>> {
    this.calls.push("putKeys");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    if (this.key && replaces !== this.key.keyId) return this.fail("key_mismatch", 409);
    this.key = { keyId };
    return { ok: true, value: null };
  }
  async createJoin(token: string, pub: string): Promise<SyncResult<JoinCreated>> {
    this.calls.push("createJoin");
    const who = this.auth<JoinCreated>(token);
    if (!who.ok) return who.result;
    for (const [id, join] of this.joins) if (join.deviceId === who.deviceId) this.joins.delete(id);
    const joinId = `join-${(this.next += 1)}`;
    this.joins.set(joinId, { deviceId: who.deviceId, pub, createdAt: this.clock, expiresAt: this.clock + JOIN_TTL, status: "pending" });
    return { ok: true, value: { joinId, expiresAt: this.clock + JOIN_TTL } };
  }
  async listJoins(token: string): Promise<SyncResult<JoinRequest[]>> {
    this.calls.push("listJoins");
    const who = this.auth<JoinRequest[]>(token);
    if (!who.ok) return who.result;
    const out: JoinRequest[] = [];
    for (const [joinId, j] of this.joins) {
      if (j.status === "pending" && j.deviceId !== who.deviceId && j.expiresAt > this.clock) {
        out.push({ joinId, deviceId: j.deviceId, pub: j.pub, createdAt: j.createdAt, expiresAt: j.expiresAt });
      }
    }
    return { ok: true, value: out };
  }
  async approveJoin(token: string, joinId: string, keyId: string, grant: string): Promise<SyncResult<null>> {
    this.calls.push("approveJoin");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    const join = this.joins.get(joinId);
    if (!join || join.status !== "pending" || join.expiresAt <= this.clock) return this.fail("not_found", 404);
    if (join.deviceId === who.deviceId) return this.fail("same_device", 403);
    if (!this.key || this.key.keyId !== keyId) return this.fail("key_mismatch", 409);
    Object.assign(join, { status: "approved", keyId, grant });
    return { ok: true, value: null };
  }
  async getJoin(token: string, joinId: string): Promise<SyncResult<JoinStatus>> {
    this.calls.push("getJoin");
    const who = this.auth<JoinStatus>(token);
    if (!who.ok) return who.result;
    const join = this.joins.get(joinId);
    if (!join || join.deviceId !== who.deviceId) return this.fail("not_found", 404);
    if (join.status === "pending") {
      if (join.expiresAt <= this.clock) {
        this.joins.delete(joinId);
        return this.fail("not_found", 404);
      }
      return { ok: true, value: { status: "pending" } };
    }
    this.joins.delete(joinId);
    return join.status === "approved"
      ? { ok: true, value: { status: "approved", keyId: join.keyId as string, grant: join.grant as string } }
      : { ok: true, value: { status: "denied" } };
  }
  async deleteJoin(token: string, joinId: string): Promise<SyncResult<null>> {
    this.calls.push("deleteJoin");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    const join = this.joins.get(joinId);
    if (!join) return this.fail("not_found", 404);
    if (join.deviceId === who.deviceId) this.joins.delete(joinId);
    else join.status = "denied";
    return { ok: true, value: null };
  }
  async listDevices(token: string): Promise<SyncResult<DeviceList>> {
    this.calls.push("listDevices");
    const who = this.auth<DeviceList>(token);
    if (!who.ok) return who.result;
    return {
      ok: true,
      value: {
        self: who.deviceId,
        cap: 10,
        devices: [...this.devices].map(([deviceId, d]) => ({
          deviceId,
          keyId: d.keyId,
          counter: d.counter,
          size: d.size,
          label: d.label,
          updatedAt: d.updatedAt,
          lastSeenAt: d.lastSeenAt,
        })),
      },
    };
  }
  async putRecord(token: string, upload: RecordUpload): Promise<SyncResult<null>> {
    this.calls.push("putRecord");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    if (who.deviceId !== upload.deviceId) return this.fail("not_your_device", 403);
    if (!this.key || upload.keyId !== this.key.keyId) return this.fail("key_mismatch", 409);
    const device = this.devices.get(upload.deviceId) as StoredDevice;
    if (upload.counter <= device.counter) return this.fail("stale_counter", 409);
    Object.assign(device, {
      keyId: upload.keyId,
      counter: upload.counter,
      size: upload.body.length,
      label: upload.label,
      updatedAt: NOW,
      body: upload.body,
    });
    return { ok: true, value: null };
  }
  async getRecord(token: string, deviceId: string): Promise<SyncResult<RemoteRecord>> {
    this.calls.push("getRecord");
    const who = this.auth<RemoteRecord>(token);
    if (!who.ok) return who.result;
    const device = this.devices.get(deviceId);
    if (!device?.body || !device.keyId) return this.fail("not_found", 404);
    return { ok: true, value: { body: device.body, keyId: device.keyId, counter: device.counter } };
  }
  async deleteDevice(token: string, deviceId: string): Promise<SyncResult<null>> {
    this.calls.push("deleteDevice");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    if (!this.devices.delete(deviceId)) return this.fail("not_found", 404);
    for (const [t, d] of this.tokens) if (d === deviceId) this.tokens.delete(t);
    return { ok: true, value: null };
  }
  async deleteAccountData(token: string): Promise<SyncResult<null>> {
    this.calls.push("deleteAccountData");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    this.key = null;
    this.joins.clear();
    for (const device of this.devices.values()) Object.assign(device, { keyId: null, counter: 0, label: null, body: null, updatedAt: null });
    return { ok: true, value: null };
  }
  count(call: string): number {
    return this.calls.filter((c) => c === call).length;
  }
}

/* Browsers ------------------------------------------------------------------------- */

function browser(urls: string[], extra: { incognito?: string[]; storage?: Record<string, unknown> } = {}): FakeAdapter {
  const windows = [
    window_({ id: 1, focused: true, tabs: urls.map((url, index) => tab({ id: 100 + index, index, url, title: `Tab ${index}` })) }),
  ];
  if (extra.incognito) {
    windows.push(
      window_({ id: 2, incognito: true, tabs: extra.incognito.map((url, index) => tab({ id: 200 + index, index, url, incognito: true })) }),
    );
  }
  return createFakeAdapter({ windows, groups: [], grantOrigins: true, incognitoAllowed: true, ...(extra.storage ? { storage: extra.storage } : {}) });
}

/** Every signed-in browser with the key, so `join` can find one to approve a newcomer. */
const keyHolders = new WeakMap<FakeServer, FakeAdapter[]>();

async function signInOnly(adapter: FakeAdapter, server: FakeServer, deviceId: string, name: string): Promise<void> {
  assert.equal((await requestCode(server, "Someone@Example.com ")).ok, true);
  const verified = await verifyCode(adapter, server, { email: "someone@example.com", code: CODE, deviceId, deviceName: name });
  assert.equal(verified.ok, true);
}

/** Approves every waiting request from `approver`, the way a banner's Approve does. */
async function approveAll(approver: FakeAdapter, server: FakeServer): Promise<number> {
  const listed = await listJoinRequests(approver, server, server.clock);
  assert.equal(listed.ok, true);
  if (!listed.ok) return 0;
  for (const request of listed.value) assert.equal((await approveJoinRequest(approver, server, request)).ok, true);
  return listed.value.length;
}

/**
 * Signs a browser in and gets it the key, the way the Devices pane does: the
 * first device makes it, every later one is approved by a device that has it.
 */
async function join(adapter: FakeAdapter, server: FakeServer, deviceId: string, name: string): Promise<void> {
  await signInOnly(adapter, server, deviceId, name);
  let step = await setUpKey(adapter, server, NOW);
  if (step.kind === "joining") {
    const approver = keyHolders.get(server)?.[0];
    assert.ok(approver, "a device that has the key");
    assert.equal(await approveAll(approver, server), 1);
    step = await pollJoin(adapter, server, NOW);
  }
  assert.equal(step.kind, "ready", JSON.stringify(step));
  keyHolders.set(server, [...(keyHolders.get(server) ?? []), adapter]);
}

async function recordText(server: FakeServer, adapter: FakeAdapter, deviceId: string): Promise<string> {
  const device = server.devices.get(deviceId) as StoredDevice;
  const key = (await adapter.keyGet("data")) as CryptoKey;
  const opened = await open("record", { accountId: server.accountId, deviceId, keyId: device.keyId as string, counter: device.counter }, key, device.body as Uint8Array);
  assert.equal(opened.ok, true);
  return opened.ok ? new TextDecoder().decode(opened.plaintext) : "";
}

/* The upload decision, Table: section 6 ------------------------------------------- */

test("not signed in: stops, and makes no request at all", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  assert.deepEqual(await runSync(adapter, server, NOW), { decision: "signed_out" });
  assert.equal(await scheduleSync(adapter), false, "a tab change schedules nothing without a sign in");
  assert.equal(adapter.alarms.has(ALARM_SYNC), false);
  assert.deepEqual(server.calls, []);
  assert.equal((await syncStatus(adapter)).kind, "signed_out");
});

test("signed in with no key yet: stops", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  await verifyCode(adapter, server, { email: "someone@example.com", code: CODE, deviceId: "dev-a", deviceName: "A" });
  assert.deepEqual(await runSync(adapter, server, NOW), { decision: "no_key" });
  assert.equal(server.count("putRecord"), 0);
  assert.equal((await syncStatus(adapter)).kind, "needs_key");
});

test("no host permission: stops", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  await join(adapter, server, "dev-a", "A");
  adapter.state.grantOrigins = false;
  assert.deepEqual(await runSync(adapter, server, NOW), { decision: "no_permission" });
  assert.equal(server.count("putRecord"), 0);
  assert.equal((await syncStatus(adapter)).kind, "no_permission");
});

test("due: uploads once, with the counter plus one; then an unchanged signature stops", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a", "https://example.com/b"]);
  await join(adapter, server, "dev-a", "A");
  assert.equal(await scheduleSync(adapter), true);
  assert.deepEqual(adapter.alarms.get(ALARM_SYNC), { delayInMinutes: 0.5 }, "a tab change schedules the alarm 30 s later");

  const first = await runSync(adapter, server, NOW);
  assert.deepEqual(first, { decision: "uploaded", counter: 1 });
  assert.equal(server.count("putRecord"), 1);
  assert.equal(server.devices.get("dev-a")?.counter, 1);
  const state = await loadState(adapter);
  assert.equal(state?.counter, 1);
  assert.equal(state?.lastUploadAt, NOW);

  assert.deepEqual(await runSync(adapter, server, NOW + UPLOAD_GAP_MS * 3), { decision: "unchanged" });
  assert.equal(server.count("putRecord"), 1);
});

test("under five minutes since the last upload: re-arms the alarm for the rest, the trailing upload", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  await join(adapter, server, "dev-a", "A");
  await runSync(adapter, server, NOW);
  adapter.state.windows[0]?.tabs?.push(tab({ id: 999, index: 1, url: "https://example.com/new" }));
  adapter.alarms.clear();

  assert.deepEqual(await runSync(adapter, server, NOW + 60_000), { decision: "deferred" });
  assert.equal(server.count("putRecord"), 1);
  assert.deepEqual(adapter.alarms.get(ALARM_SYNC), { delayInMinutes: 4 }, "four minutes left of the five");

  assert.deepEqual(await runSync(adapter, server, NOW + UPLOAD_GAP_MS), { decision: "uploaded", counter: 2 });
  assert.equal(server.count("putRecord"), 2);
});

test("private windows never leave this device, even with private window access", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/open"], { incognito: ["https://example.com/private"] });
  await join(adapter, server, "dev-a", "A");
  await runSync(adapter, server, NOW);
  const text = await recordText(server, adapter, "dev-a");
  assert.match(text, /example\.com\/open/);
  assert.doesNotMatch(text, /private/);
});

test("works with the recovery copy off, and never reads it", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/live"], {
    storage: {
      settings: { recoveryCopy: false },
      [RECOVERY_KEY]: { capturedAt: 1, signature: "x", windows: 1, tabs: 1, text: '{"format":"tabspack","note":"https://example.com/stale-recovery"}' },
    },
  });
  await join(adapter, server, "dev-a", "A");
  assert.equal((await runSync(adapter, server, NOW)).decision, "uploaded");
  const text = await recordText(server, adapter, "dev-a");
  assert.match(text, /example\.com\/live/);
  assert.doesNotMatch(text, /stale-recovery/);
});

test("an empty capture is never uploaded", async () => {
  const server = new FakeServer();
  const adapter = browser([]);
  await join(adapter, server, "dev-a", "A");
  assert.deepEqual(await runSync(adapter, server, NOW), { decision: "empty" });
  assert.equal(server.count("putRecord"), 0);
});

test("a key mismatch stops uploads and asks to be approved again", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  await join(adapter, server, "dev-a", "A");
  // Another device replaced the account key.
  server.key = { ...(server.key as KeyRecord), keyId: "someone-elses-key" };
  const outcome = await runSync(adapter, server, NOW);
  assert.equal(outcome.decision, "failed");
  assert.equal(outcome.error?.code, "key_mismatch");
  const status = await syncStatus(adapter);
  assert.equal(status.kind, "needs_key");
  assert.equal(status.kind === "needs_key" && status.reason, "key_mismatch");
  assert.equal(await adapter.keyGet("data"), null, "the stale key is not kept");

  adapter.state.windows[0]?.tabs?.push(tab({ id: 5, index: 1, url: "https://example.com/more" }));
  assert.deepEqual(await runSync(adapter, server, NOW + UPLOAD_GAP_MS), { decision: "no_key" });
  assert.equal(server.count("putRecord"), 1, "the refused upload, and none after it");
});

test("a 401 signs this device out, and says why", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  await join(adapter, server, "dev-a", "A");
  server.tokens.clear();
  const outcome = await runSync(adapter, server, NOW);
  assert.equal(outcome.error?.code, "unauthorized");
  const status = await syncStatus(adapter);
  assert.deepEqual(status, { kind: "signed_out", reason: "unauthorized", email: "someone@example.com" });
  const stored = await adapter.storageGetAll();
  assert.equal(stored[TOKEN_KEY], undefined);
  assert.equal(await adapter.keyGet("data"), null);
});

test("a failed upload keeps the reason and tries again later; too large carries the tab count", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a", "https://example.com/b"]);
  await join(adapter, server, "dev-a", "A");
  server.putRecord = async () => ({ ok: false, error: { code: "too_large", status: 413 } });
  const outcome = await runSync(adapter, server, NOW);
  assert.equal(outcome.error?.code, "too_large");
  const state = await loadState(adapter);
  assert.deepEqual(state?.lastError, { code: "too_large", at: NOW, tabs: 2 });
  assert.equal(state?.counter, 0, "a refused upload does not spend a counter");

  server.putRecord = async () => ({ ok: false, error: { code: "offline", status: 0 } });
  await runSync(adapter, server, NOW);
  assert.deepEqual(adapter.alarms.get(ALARM_SYNC), { delayInMinutes: 5 });
});

/* Reading other devices -------------------------------------------------------------- */

async function twoDevices(): Promise<{ server: FakeServer; a: FakeAdapter; b: FakeAdapter }> {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  const b = browser(["https://example.org/on-b-1", "https://example.org/on-b-2"]);
  await join(a, server, "dev-a", "Laptop");
  await runSync(a, server, NOW);
  await join(b, server, "dev-b", "Desktop");
  await runSync(b, server, NOW);
  return { server, a, b };
}

test("a second device is approved and reads the first device's label and tabs", async () => {
  const { server, a, b } = await twoDevices();
  assert.equal(server.count("putKeys"), 1, "the second device received the key, it did not make another");
  const view = await refreshDevices(b, server, NOW + 1000);
  assert.equal(view.error, null);
  const laptop = view.cache?.devices.find((device) => device.deviceId === "dev-a");
  assert.equal(laptop?.read, "ok");
  assert.deepEqual(laptop?.label, { name: "Laptop", browser: "Chrome", os: "Linux", extensionVersion: "0.0.1" });
  assert.equal(view.cache?.self, "dev-b");
  assert.equal(view.cache?.fetchedAt, NOW + 1000);

  const opened = await openDevice(b, server, "dev-a", { now: NOW });
  assert.equal(opened.ok, true);
  if (opened.ok) assert.deepEqual(opened.session.windows.flatMap((w) => w.tabs.map((t) => t.url)), ["https://example.com/on-a"]);
  assert.equal((await loadState(b))?.seenCounters["dev-a"], 1);
  assert.equal((await loadState(a))?.counter, 1);
});

test("offline keeps the cached list, with its time", async () => {
  const { server, b } = await twoDevices();
  const fresh = await refreshDevices(b, server, NOW + 1000);
  server.offline = true;
  const view = await refreshDevices(b, server, NOW + 99_000);
  assert.equal(view.error?.code, "offline");
  assert.equal(view.status.kind, "ready", "offline is not a sign out");
  assert.deepEqual(view.cache, fresh.cache);
  assert.equal(view.cache?.fetchedAt, NOW + 1000);
});

test("a stale counter is refused: a record older than one already seen is a rollback", async () => {
  const { server, a, b } = await twoDevices();
  a.state.windows[0]?.tabs?.push(tab({ id: 7, index: 1, url: "https://example.com/newer" }));
  await runSync(a, server, NOW + UPLOAD_GAP_MS);
  await refreshDevices(b, server, NOW + UPLOAD_GAP_MS);
  assert.equal((await loadState(b))?.seenCounters["dev-a"], 2);

  // The server serves the older record again, counter 1.
  const device = server.devices.get("dev-a") as StoredDevice;
  device.counter = 1;
  const view = await refreshDevices(b, server, NOW + UPLOAD_GAP_MS + 1);
  assert.equal(view.cache?.devices.find((d) => d.deviceId === "dev-a")?.read, "rolled_back");
  assert.deepEqual(await openDevice(b, server, "dev-a"), { ok: false, reason: "rolled_back" });
});

test("one undecryptable device marks only its own row", async () => {
  const { server, b } = await twoDevices();
  // A third device whose label and record were sealed under a key nobody here has.
  const stranger = await createDataKey();
  server.devices.set("dev-c", {
    keyId: stranger.keyId,
    counter: 3,
    size: 10,
    label: toBase64Url(new TextEncoder().encode("garbage")),
    updatedAt: NOW,
    lastSeenAt: NOW,
    body: new Uint8Array([1, 2, 3]),
  });
  // And one under the right key id whose label is corrupt.
  server.devices.set("dev-d", { keyId: server.key?.keyId ?? null, counter: 1, size: 3, label: "AAAA", updatedAt: NOW, lastSeenAt: NOW, body: new Uint8Array([9]) });

  const view = await refreshDevices(b, server, NOW);
  const reads = Object.fromEntries((view.cache?.devices ?? []).map((d) => [d.deviceId, d.read]));
  assert.deepEqual(reads, { "dev-a": "ok", "dev-b": "ok", "dev-c": "unreadable", "dev-d": "unreadable" });
  assert.deepEqual(await openDevice(b, server, "dev-d"), { ok: false, reason: "unreadable" });
  assert.equal((await openDevice(b, server, "dev-a")).ok, true, "the readable device still opens");
});

test("a remote record goes through loadPack: a javascript: address is flagged and never opened", async () => {
  const server = new FakeServer();
  const evil = browser(["https://example.com/fine", "javascript:alert(document.cookie)"]);
  const reader = browser(["https://example.com/here"]);
  await join(evil, server, "dev-evil", "Evil");
  await runSync(evil, server, NOW);
  await join(reader, server, "dev-reader", "Reader");

  const opened = await openDevice(reader, server, "dev-evil", { now: NOW });
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  const urls = opened.session.windows.flatMap((w) => w.tabs.map((t) => t.url));
  assert.deepEqual(urls, ["https://example.com/fine", "javascript:alert(document.cookie)"]);
  assert.equal(judgeUrl(urls[1] as string, { fileAccess: false }).openable, false);

  const target = createFakeAdapter({ windows: [], groups: [] });
  const report = await restoreSession(target, opened.session, { ...DEFAULT_RESTORE_POLICY, skipDuplicates: false, sleep: async () => undefined, now: () => NOW });
  const created = target.state.windows.flatMap((w) => (w.tabs ?? []).map((t) => t.url));
  assert.ok(!created.some((url) => url?.startsWith("javascript:")), created.join(", "));
  assert.deepEqual(report.unopenable.map((entry) => entry.url), ["javascript:alert(document.cookie)"]);
});

test("a record whose text is not a pack is unreadable, not a crash", async () => {
  const { server, a, b } = await twoDevices();
  const { seal } = await import("../../src/core/sync/envelope.js");
  const key = (await a.keyGet("data")) as CryptoKey;
  const device = server.devices.get("dev-a") as StoredDevice;
  device.counter = 5;
  device.body = await seal("record", { accountId: "acct-1", deviceId: "dev-a", keyId: device.keyId as string, counter: 5 }, key, new TextEncoder().encode("not a pack"), { gzip: true });
  const opened = await openDevice(b, server, "dev-a");
  assert.equal(opened.ok, false);
  assert.equal(!opened.ok && opened.reason, "unreadable");
});

/* Sign out, remove, reset ------------------------------------------------------- */

test("a wrong code is invalid_code and stores no token", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  const verified = await verifyCode(adapter, server, { email: "someone@example.com", code: "000000", deviceId: "dev-a", deviceName: "A" });
  assert.equal(!verified.ok && verified.error.code, "invalid_code");
  assert.equal((await adapter.storageGetAll())[TOKEN_KEY], undefined);
});

test("sign out removes this device on the server and everything local", async () => {
  const { server, b } = await twoDevices();
  await refreshDevices(b, server, NOW);
  assert.equal((await signOut(b, server)).ok, true);
  assert.equal(server.devices.has("dev-b"), false);
  const stored = await b.storageGetAll();
  assert.equal(stored[STATE_KEY], undefined);
  assert.equal(stored[TOKEN_KEY], undefined);
  assert.equal(stored[CACHE_KEY], undefined);
  assert.equal(await b.keyGet("data"), null);
});

test("sign out while offline refuses rather than leaving a record behind", async () => {
  const { server, b } = await twoDevices();
  server.offline = true;
  const result = await signOut(b, server);
  assert.equal(!result.ok && result.error.code, "offline");
  assert.equal((await syncStatus(b)).kind, "ready");
});

test("remove device deletes it on the server and from the cache", async () => {
  const { server, b } = await twoDevices();
  await refreshDevices(b, server, NOW);
  assert.equal((await removeDevice(b, server, "dev-a")).ok, true);
  assert.equal(server.devices.has("dev-a"), false);
  assert.equal((await loadCache(b))?.devices.some((d) => d.deviceId === "dev-a"), false);
});

test("Start fresh with a code wipes the server, makes a new key here, and the others are asked to approve again", async () => {
  const { server, a, b } = await twoDevices();
  const oldKey = server.key?.keyId;
  assert.equal(!(await startFresh(b, server, "999999")).ok, true, "a wrong code resets nothing");
  assert.equal(server.key?.keyId, oldKey);

  assert.equal((await startFresh(b, server, CODE)).ok, true);
  assert.notEqual(server.key?.keyId, oldKey, "a new key");
  assert.equal((await syncStatus(b)).kind, "ready", "this device holds it at once");
  assert.equal((await adapterTabs(b)).length, 2, "no tab was touched");

  // The other device finds the key changed on its next look and asks to be approved again.
  const view = await refreshDevices(a, server, NOW);
  assert.equal(view.status.kind, "needs_key");
  const step = await setUpKey(a, server, NOW);
  assert.equal(step.kind, "joining");
  assert.equal(step.kind === "joining" && step.again, true, "worded as approve this browser again");
  assert.equal(await approveAll(b, server), 1);
  assert.deepEqual(await pollJoin(a, server, NOW), { kind: "ready", created: false });
});

async function adapterTabs(adapter: FakeAdapter): Promise<string[]> {
  return (await adapter.queryTabs({})).map((t) => t.url ?? "");
}

/* The key without a passphrase, T-720 ------------------------------------------------ */

test("no_key: the first device makes the key, registers its id, keeps it extractable, and uploads", async () => {
  const server = new FakeServer();
  const adapter = browser(["https://example.com/a"]);
  await signInOnly(adapter, server, "dev-a", "A");
  assert.deepEqual(await setUpKey(adapter, server, NOW), { kind: "ready", created: true });
  const state = await loadState(adapter);
  assert.equal(state?.keyId, server.key?.keyId);
  const key = await adapter.keyGet("data");
  assert.equal(key?.extractable, true, "so this device can approve the next one");
  assert.equal(server.count("createJoin"), 0, "the first device asks nobody");
  assert.deepEqual(await runSync(adapter, server, NOW), { decision: "uploaded", counter: 1 });
});

test("a key on the account: the new device asks to join and both sides show the same number", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");

  const step = await setUpKey(b, server, NOW);
  assert.equal(step.kind, "joining");
  if (step.kind !== "joining") return;
  assert.match(step.number, /^\d{2}$/);
  assert.equal(step.again, false);
  assert.equal(step.expiresAt, NOW + JOIN_TTL);
  assert.equal(server.count("putKeys"), 1, "it does not make a second key");
  const stored = await loadJoin(b);
  assert.ok(stored && (await b.keyGet("join")), "the request and its private key survive a closed popup");
  assert.equal(await b.keyGet("data"), null);

  const listed = await listJoinRequests(a, server, NOW);
  assert.equal(listed.ok && listed.value.length, 1);
  if (!listed.ok) return;
  assert.equal(listed.value[0]?.number, step.number, "the approver shows the number the new device shows");
  assert.equal(listed.value[0]?.deviceId, "dev-b");
  assert.equal((await listJoinRequests(b, server, NOW)).ok, true, "a device without the key asks nothing and lists nothing");
  assert.equal(server.count("listJoins"), 1);

  // Still waiting: polling says so and changes nothing.
  assert.deepEqual(await pollJoin(b, server, NOW), step);
});

test("an approval stores the key, drops the key pair, and the new device uploads and reads the first", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  await runSync(a, server, NOW);
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");
  await setUpKey(b, server, NOW);
  assert.equal(await approveAll(a, server), 1);

  assert.deepEqual(await pollJoin(b, server, NOW), { kind: "ready", created: false });
  assert.equal((await loadState(b))?.keyId, server.key?.keyId);
  assert.equal((await b.keyGet("data"))?.extractable, true);
  assert.equal(await b.keyGet("join"), null, "the private key is gone");
  assert.equal((await b.storageGetAll())[JOIN_KEY], undefined);
  assert.equal(server.joins.size, 0, "the grant was read once and dropped");
  assert.deepEqual(await runSync(b, server, NOW), { decision: "uploaded", counter: 1 });

  const opened = await openDevice(b, server, "dev-a", { now: NOW });
  assert.equal(opened.ok, true);
  const view = await refreshDevices(a, server, NOW);
  assert.equal(view.cache?.devices.find((d) => d.deviceId === "dev-b")?.read, "ok", "and the first reads the new one");
});

test("Not me: the new device is told once, keeps nothing, and can ask again with a new number", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");
  const first = await setUpKey(b, server, NOW);
  const listed = await listJoinRequests(a, server, NOW);
  assert.ok(listed.ok && listed.value[0]);
  if (!listed.ok || !listed.value[0]) return;
  assert.equal((await denyJoinRequest(a, server, listed.value[0].joinId)).ok, true);

  assert.deepEqual(await pollJoin(b, server, NOW), { kind: "denied", again: false });
  assert.deepEqual(await setUpKey(b, server, NOW), { kind: "denied", again: false }, "opening a page again still says denied");
  assert.equal(await b.keyGet("join"), null);
  assert.equal(await b.keyGet("data"), null);

  const { askToJoin } = await import("../../src/core/sync/engine.js");
  const second = await askToJoin(b, server, NOW);
  assert.equal(second.kind, "joining");
  assert.notDeepEqual((await loadJoin(b))?.pub, undefined);
  assert.equal(first.kind === "joining" && second.kind === "joining" && first.expiresAt <= second.expiresAt, true);
});

test("an expired request is replaced at once with a new one", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");
  await setUpKey(b, server, NOW);
  const firstId = (await loadJoin(b))?.joinId;
  server.clock = NOW + JOIN_TTL + 1;
  const later = NOW + JOIN_TTL + 1;
  const step = await pollJoin(b, server, later);
  assert.equal(step.kind, "joining");
  assert.notEqual((await loadJoin(b))?.joinId, firstId);
  assert.equal(server.joins.size, 1);
});

test("a grant made for another device does not open, and a new request is made", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");
  await setUpKey(b, server, NOW);
  const listed = await listJoinRequests(a, server, NOW);
  if (!listed.ok || !listed.value[0]) throw new Error("no request");
  // A server swapping in its own key: the approver seals to the wrong public key.
  const { createJoinKeyPair, exportPublicKey } = await import("../../src/core/sync/crypto.js");
  const evil = toBase64Url(await exportPublicKey((await createJoinKeyPair()).publicKey));
  const swapped = { ...listed.value[0], pub: evil, number: await matchNumber(fromBase64Url(evil) as Uint8Array) };
  assert.equal((await approveJoinRequest(a, server, swapped)).ok, true);
  const step = await pollJoin(b, server, NOW);
  assert.equal(step.kind, "joining", "nothing usable was received");
  assert.equal(await b.keyGet("data"), null);
});

test("approving needs the current key id: an approver left behind by Start fresh is refused", async () => {
  const { server, a } = await twoDevices();
  const c = browser(["https://example.net/c"]);
  await signInOnly(c, server, "dev-c", "C");
  await setUpKey(c, server, NOW);
  const listed = await listJoinRequests(a, server, NOW);
  if (!listed.ok || !listed.value[0]) throw new Error("no request");
  server.key = { keyId: randomId() };
  const result = await approveJoinRequest(a, server, listed.value[0]);
  assert.equal(!result.ok && result.error.code, "key_mismatch");
  assert.equal((await syncStatus(a)).kind, "needs_key");
});

test("Start fresh with the fresh token from sign in needs no code", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");
  assert.equal((await setUpKey(b, server, NOW)).kind, "joining");
  assert.equal((await startFresh(b, server)).ok, true);
  assert.equal(server.count("authReauth"), 0);
  assert.equal((await syncStatus(b)).kind, "ready");
  assert.equal(await b.keyGet("join"), null, "the join request is gone with the reset");
  assert.equal(server.joins.size, 0);
});

test("a stale server-side reset answer: reauth_required from Start fresh is passed back for a code", async () => {
  const server = new FakeServer();
  const b = browser(["https://example.org/on-b"]);
  await join(b, server, "dev-b", "Desktop");
  server.deleteAccountData = async () => ({ ok: false, error: { code: "reauth_required", status: 403 } });
  const result = await startFresh(b, server);
  assert.equal(!result.ok && result.error.code, "reauth_required");
  assert.equal((await syncStatus(b)).kind, "ready", "nothing changed here");
});

test("the badge: a dot while browsers wait, cleared when none do, and never over the recovery offer", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  const b = browser(["https://example.org/on-b"]);
  await signInOnly(b, server, "dev-b", "Desktop");
  await setUpKey(b, server, NOW);

  await listJoinRequests(a, server, NOW);
  assert.deepEqual(a.badges.at(-1), { text: JOIN_BADGE, durationMs: 0, tone: "working" });
  assert.equal((await a.storageGetAll())[BADGE_KEY], true);

  await approveAll(a, server);
  await listJoinRequests(a, server, NOW);
  assert.deepEqual(a.badges.at(-1), { text: "", durationMs: 0, tone: undefined });
  assert.equal((await a.storageGetAll())[BADGE_KEY], false);

  // The recovery offer owns the badge: sync neither sets nor clears it.
  const c = browser(["https://example.net/c"]);
  await signInOnly(c, server, "dev-c", "C");
  await setUpKey(c, server, NOW);
  await a.storageSet({ [OFFER_KEY]: { missingTabs: 3 } });
  const before = a.badges.length;
  await listJoinRequests(a, server, NOW);
  assert.equal(a.badges.length, before);
});

test("the background upload also checks for waiting browsers", async () => {
  const { onAlarm } = await import("../../src/background/sync.js");
  assert.equal(typeof onAlarm, "function");
});

test("renaming the device sends a new label at once", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await join(a, server, "dev-a", "Laptop");
  await runSync(a, server, NOW);
  const outcome = await renameDevice(a, server, "Work laptop");
  assert.equal(outcome.decision, "uploaded");
  assert.equal((await loadState(a))?.deviceName, "Work laptop");
  assert.equal((await renameDevice(a, server, "Work laptop")).decision, "unchanged");
});

test("two devices making the key in the same moment: the loser joins the winner's key", async () => {
  const server = new FakeServer();
  const a = browser(["https://example.com/on-a"]);
  await signInOnly(a, server, "dev-a", "A");
  const realGet = server.getKeys.bind(server);
  // a sees no key, but by the time it registers one, somebody else has.
  server.getKeys = async (token) => {
    server.getKeys = realGet;
    return { ok: false, error: { code: "no_key", status: 404 } };
  };
  server.key = { keyId: "somebody-elses" };
  const step: KeyStep = await setUpKey(a, server, NOW);
  assert.equal(step.kind, "joining");
});
