// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A sync server in memory, as docs/SYNC.md Table S1 describes it, for the
 * engine and transfer suites. T-719, with the inbox of T-723. It is the
 * contract as written, not the worker: `test/unit/sync-worker.test.ts` runs the
 * worker itself, and scripts/e2e-sync.mjs checks the two agree.
 */
import type {
  CommandUpload,
  DeviceList,
  InboxCommand,
  JoinCreated,
  JoinRequest,
  JoinStatus,
  KeyRecord,
  OutboxStatus,
  RecordUpload,
  RemoteRecord,
  SyncErrorCode,
  SyncResult,
  SyncTransport,
  VerifyResult,
} from "../../src/core/sync/transport.js";

export interface StoredCommand {
  target: string;
  sender: string;
  keyId: string;
  blob: string;
  createdAt: number;
  status: "pending" | "done";
}

export const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
export const CODE = "123456";
export const JOIN_TTL = 15 * 60_000;

export interface StoredJoin {
  deviceId: string;
  pub: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "denied";
  keyId?: string;
  grant?: string;
}

/* A server in memory, as Table S1 describes it ----------------------------------- */

export interface StoredDevice {
  keyId: string | null;
  counter: number;
  size: number;
  label: string | null;
  updatedAt: number | null;
  lastSeenAt: number;
  body: Uint8Array | null;
}

export class FakeServer implements SyncTransport {
  key: KeyRecord | null = null;
  devices = new Map<string, StoredDevice>();
  tokens = new Map<string, string>(); // token -> deviceId
  joins = new Map<string, StoredJoin>();
  /** The inbox, T-723: every command by id, as the worker's `commands` table holds them. */
  commands = new Map<string, StoredCommand>();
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
    for (const [id, c] of this.commands) if (c.target === deviceId || c.sender === deviceId) this.commands.delete(id);
    return { ok: true, value: null };
  }
  async deleteAccountData(token: string): Promise<SyncResult<null>> {
    this.calls.push("deleteAccountData");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    this.key = null;
    this.joins.clear();
    this.commands.clear();
    for (const device of this.devices.values()) Object.assign(device, { keyId: null, counter: 0, label: null, body: null, updatedAt: null });
    return { ok: true, value: null };
  }
  async sendCommand(token: string, targetDeviceId: string, command: CommandUpload): Promise<SyncResult<null>> {
    this.calls.push("sendCommand");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    if (!this.devices.has(targetDeviceId)) return this.fail("not_found", 404);
    if (!this.key || command.keyId !== this.key.keyId) return this.fail("key_mismatch", 409);
    if (this.commands.has(command.commandId)) return this.fail("duplicate", 409);
    this.commands.set(command.commandId, {
      target: targetDeviceId,
      sender: who.deviceId,
      keyId: command.keyId,
      blob: command.blob,
      createdAt: this.clock,
      status: "pending",
    });
    return { ok: true, value: null };
  }
  async listInbox(token: string): Promise<SyncResult<InboxCommand[]>> {
    this.calls.push("listInbox");
    const who = this.auth<InboxCommand[]>(token);
    if (!who.ok) return who.result;
    const out: InboxCommand[] = [];
    for (const [commandId, c] of this.commands) {
      if (c.target === who.deviceId && c.status === "pending") {
        out.push({ commandId, senderDeviceId: c.sender, keyId: c.keyId, blob: c.blob, createdAt: c.createdAt });
      }
    }
    return { ok: true, value: out };
  }
  async markCommandDone(token: string, commandId: string): Promise<SyncResult<null>> {
    this.calls.push("markCommandDone");
    const who = this.auth<null>(token);
    if (!who.ok) return who.result;
    const c = this.commands.get(commandId);
    if (!c || c.target !== who.deviceId) return this.fail("not_found", 404);
    Object.assign(c, { status: "done", blob: "" });
    return { ok: true, value: null };
  }
  async getOutbox(token: string, commandIds: string[]): Promise<SyncResult<OutboxStatus[]>> {
    this.calls.push("getOutbox");
    const who = this.auth<OutboxStatus[]>(token);
    if (!who.ok) return who.result;
    const out: OutboxStatus[] = [];
    for (const id of commandIds) {
      const c = this.commands.get(id);
      if (c && c.sender === who.deviceId) out.push({ commandId: id, status: c.status });
    }
    return { ok: true, value: out };
  }
  count(call: string): number {
    return this.calls.filter((c) => c === call).length;
  }
}
