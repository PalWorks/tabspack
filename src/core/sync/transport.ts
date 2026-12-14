// SPDX-License-Identifier: AGPL-3.0-only
export const SYNC_ORIGIN = "https://tabspack-sync.palworks.ai";
/**
 * The sync transport, task T-719: the only file in the sync code that makes a
 * request, and the second and last file in `src/` allowed to. Every route in
 * docs/SYNC.md Table S1 is one function here, and every answer comes back as a
 * typed outcome rather than an HTTP status, so the engine and the interface
 * decide on meaning and never on numbers.
 *
 * The first line is the address, exactly as docs/SYNC.md section 2 spells it,
 * because `scripts/lint.mjs` reads it from there and checks it against both
 * manifests and the worker's own config. One address written four times is
 * three chances to ship a client that reaches nothing.
 *
 * What keeps it honest:
 *
 *   1. **The address is asked for.** `SYNC_PERMISSION` is an optional host
 *      permission, requested only when the person presses Sign in. A default
 *      install holds no sync permission and makes no sync request.
 *   2. **Nothing ambient travels.** `credentials: "omit"`, no referrer, no
 *      cache, and a timeout on every request. The bearer token is the only
 *      identity, and it is sent only to this origin.
 *   3. **Only our worker's answer counts.** A captive portal or a parked domain
 *      can answer 200 with a page. A body that is not the shape Table S1 names
 *      is `unexpected`, never success.
 */

/** The match pattern the browser is asked to grant. */
export const SYNC_PERMISSION = `${SYNC_ORIGIN}/*`;

/**
 * What a sync request carries, in Firefox's data consent vocabulary: the tabs,
 * encrypted, and the email address. Asked for in the same prompt as the host.
 */
export const SYNC_DATA_COLLECTION = ["browsingActivity", "personallyIdentifyingInfo"];

/**
 * Long enough for a record of a few thousand tabs on a slow connection, short
 * enough that a hung request does not hold a button busy. A request that has not
 * answered by then is treated as offline.
 */
export const SYNC_TIMEOUT_MS = 20_000;

/**
 * Every error code in docs/SYNC.md Table S1, plus the two a client meets that
 * no server sends: `offline` (no answer at all, including the timeout) and
 * `unexpected` (an answer that is not our worker's).
 */
export type SyncErrorCode =
  | "offline"
  | "unexpected"
  | "unauthorized"
  | "bad_email"
  | "rate_limited"
  | "mail_unavailable"
  | "bad_request"
  | "invalid_code"
  | "device_cap"
  | "no_key"
  | "reauth_required"
  | "key_mismatch"
  | "not_your_device"
  | "stale_counter"
  | "too_large"
  | "account_quota"
  | "storage_unavailable"
  | "not_found"
  | "too_many_requests"
  | "same_device"
  | "duplicate"
  | "inbox_full"
  /** Never sent by a server: a pending move whose copy was not confirmed in 14 days, T-723. */
  | "move_expired";

export interface SyncError {
  code: SyncErrorCode;
  /** The HTTP status, or 0 when nothing answered. */
  status: number;
  /** Seconds, only on `rate_limited`. */
  retryAfter?: number;
}

export type SyncResult<T> = { ok: true; value: T } | { ok: false; error: SyncError };

const KNOWN_CODES: ReadonlySet<string> = new Set<SyncErrorCode>([
  "unauthorized",
  "bad_email",
  "rate_limited",
  "mail_unavailable",
  "bad_request",
  "invalid_code",
  "device_cap",
  "no_key",
  "reauth_required",
  "key_mismatch",
  "not_your_device",
  "stale_counter",
  "too_large",
  "account_quota",
  "storage_unavailable",
  "not_found",
  "too_many_requests",
  "same_device",
  "duplicate",
  "inbox_full",
]);

/** The account's key id, as `GET /v1/keys` returns it. The key itself never travels. */
export interface KeyRecord {
  keyId: string;
}

/** A join request this device made: docs/SYNC.md Table S1, `POST /v1/join`. */
export interface JoinCreated {
  joinId: string;
  expiresAt: number;
}

/** Another device asking to join, as `GET /v1/join` lists it. `pub` is base64url. */
export interface JoinRequest {
  joinId: string;
  deviceId: string;
  pub: string;
  createdAt: number;
  expiresAt: number;
}

export type JoinStatus =
  | { status: "pending" }
  | { status: "approved"; keyId: string; grant: string }
  | { status: "denied" };

export interface VerifyResult {
  token: string;
  accountId: string;
  isNew: boolean;
}

export interface DeviceEntry {
  deviceId: string;
  /** Null for a device that has signed in and not uploaded yet. */
  keyId: string | null;
  counter: number;
  size: number;
  /** A base64url label envelope, or null before the first upload. */
  label: string | null;
  /** Epoch ms of the last record, or null before the first upload. */
  updatedAt: number | null;
  lastSeenAt: number;
}

export interface DeviceList {
  self: string;
  cap: number;
  devices: DeviceEntry[];
}

export interface RemoteRecord {
  body: Uint8Array;
  keyId: string;
  counter: number;
}

export interface RecordUpload {
  deviceId: string;
  body: Uint8Array;
  keyId: string;
  counter: number;
  /** base64url label envelope. */
  label: string;
}

/** A command waiting in this device's inbox, as `GET /v1/inbox` lists it. `blob` is a base64url envelope. */
export interface InboxCommand {
  commandId: string;
  senderDeviceId: string;
  keyId: string;
  blob: string;
  createdAt: number;
}

/** A command this device sent, as `GET /v1/outbox` reports it. */
export interface OutboxStatus {
  commandId: string;
  status: "pending" | "done";
}

export interface CommandUpload {
  /** 22 characters of base64url, chosen here. */
  commandId: string;
  keyId: string;
  /** base64url command envelope. */
  blob: string;
}

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export interface TransportOptions {
  /** Injected by the tests. The extension uses the global `fetch`. */
  fetch?: Fetcher;
  timeoutMs?: number;
}

export interface SyncTransport {
  authStart(email: string): Promise<SyncResult<null>>;
  authVerify(email: string, code: string, deviceId: string): Promise<SyncResult<VerifyResult>>;
  authReauth(token: string, code: string): Promise<SyncResult<null>>;
  getKeys(token: string): Promise<SyncResult<KeyRecord>>;
  putKeys(token: string, keyId: string, replaces: string | null): Promise<SyncResult<null>>;
  createJoin(token: string, pub: string): Promise<SyncResult<JoinCreated>>;
  listJoins(token: string): Promise<SyncResult<JoinRequest[]>>;
  approveJoin(token: string, joinId: string, keyId: string, grant: string): Promise<SyncResult<null>>;
  getJoin(token: string, joinId: string): Promise<SyncResult<JoinStatus>>;
  deleteJoin(token: string, joinId: string): Promise<SyncResult<null>>;
  listDevices(token: string): Promise<SyncResult<DeviceList>>;
  putRecord(token: string, upload: RecordUpload): Promise<SyncResult<null>>;
  getRecord(token: string, deviceId: string): Promise<SyncResult<RemoteRecord>>;
  deleteDevice(token: string, deviceId: string): Promise<SyncResult<null>>;
  deleteAccountData(token: string): Promise<SyncResult<null>>;
  /** T-723, ADR-060: the inbox. */
  sendCommand(token: string, targetDeviceId: string, command: CommandUpload): Promise<SyncResult<null>>;
  listInbox(token: string): Promise<SyncResult<InboxCommand[]>>;
  markCommandDone(token: string, commandId: string): Promise<SyncResult<null>>;
  getOutbox(token: string, commandIds: string[]): Promise<SyncResult<OutboxStatus[]>>;
}

interface Call {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  token?: string;
  json?: unknown;
  bytes?: Uint8Array;
  headers?: Record<string, string>;
}

export function createTransport(options: TransportOptions = {}): SyncTransport {
  const send: Fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? SYNC_TIMEOUT_MS;

  /**
   * One request. Resolves to the response or to the error it maps to; never
   * rejects, so a caller cannot forget a catch and lose a typed outcome to an
   * unhandled rejection.
   */
  async function request(call: Call): Promise<{ ok: true; response: Response } | { ok: false; error: SyncError }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = { ...(call.headers ?? {}) };
    if (call.token !== undefined) headers["authorization"] = `Bearer ${call.token}`;
    let body: BodyInit | undefined;
    if (call.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(call.json);
    } else if (call.bytes !== undefined) {
      headers["content-type"] = "application/octet-stream";
      body = call.bytes as unknown as BodyInit;
    }
    try {
      const response = await send(`${SYNC_ORIGIN}${call.path}`, {
        method: call.method,
        headers,
        ...(body !== undefined ? { body } : {}),
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        // A redirect would carry the bearer token somewhere this file never named.
        redirect: "error",
        signal: controller.signal,
      });
      if (response.ok) return { ok: true, response };
      return { ok: false, error: await errorOf(response) };
    } catch {
      // Offline, DNS gone, blocked, redirected, or the timeout fired. To the
      // person they are the same thing: the server did not answer.
      return { ok: false, error: { code: "offline", status: 0 } };
    } finally {
      clearTimeout(timer);
    }
  }

  async function json<T>(call: Call, shape: (body: unknown) => T | null): Promise<SyncResult<T>> {
    const answer = await request(call);
    if (!answer.ok) return answer;
    const value = shape(await readJson(answer.response));
    return value === null ? unexpected(answer.response.status) : { ok: true, value };
  }

  const okShape = (body: unknown): null | undefined => (isRecord(body) && body["ok"] === true ? undefined : null);
  /** `{"ok":true}` routes. `undefined` stands for success, so it is mapped to null for the caller. */
  async function plain(call: Call): Promise<SyncResult<null>> {
    const result = await json(call, okShape);
    return result.ok ? { ok: true, value: null } : result;
  }

  return {
    authStart: (email) => plain({ method: "POST", path: "/v1/auth/start", json: { email } }),

    authVerify: (email, code, deviceId) =>
      json({ method: "POST", path: "/v1/auth/verify", json: { email, code, deviceId } }, (body) =>
        isRecord(body) && isText(body["token"]) && isText(body["accountId"]) && typeof body["isNew"] === "boolean"
          ? { token: body["token"], accountId: body["accountId"], isNew: body["isNew"] }
          : null,
      ),

    authReauth: (token, code) => plain({ method: "POST", path: "/v1/auth/reauth", token, json: { code } }),

    getKeys: (token) => json({ method: "GET", path: "/v1/keys", token }, keyShape),

    async putKeys(token, keyId, replaces) {
      // 201 for a first key, 200 for a replacement: both are success, and
      // neither body is needed beyond being an answer.
      const answer = await request({ method: "PUT", path: "/v1/keys", token, json: { keyId, replaces } });
      return answer.ok ? { ok: true, value: null } : answer;
    },

    createJoin: (token, pub) =>
      json({ method: "POST", path: "/v1/join", token, json: { pub } }, (body) =>
        isRecord(body) && isText(body["joinId"]) && typeof body["expiresAt"] === "number"
          ? { joinId: body["joinId"], expiresAt: body["expiresAt"] }
          : null,
      ),

    listJoins: (token) => json({ method: "GET", path: "/v1/join", token }, joinListShape),

    approveJoin: (token, joinId, keyId, grant) =>
      plain({ method: "POST", path: `/v1/join/${encodeURIComponent(joinId)}/approve`, token, json: { keyId, grant } }),

    getJoin: (token, joinId) => json({ method: "GET", path: `/v1/join/${encodeURIComponent(joinId)}`, token }, joinStatusShape),

    deleteJoin: (token, joinId) => plain({ method: "DELETE", path: `/v1/join/${encodeURIComponent(joinId)}`, token }),

    listDevices: (token) => json({ method: "GET", path: "/v1/devices", token }, deviceListShape),

    putRecord: (token, upload) =>
      plain({
        method: "PUT",
        path: `/v1/devices/${encodeURIComponent(upload.deviceId)}`,
        token,
        bytes: upload.body,
        headers: { "x-key-id": upload.keyId, "x-counter": String(upload.counter), "x-label": upload.label },
      }),

    async getRecord(token, deviceId) {
      const answer = await request({ method: "GET", path: `/v1/devices/${encodeURIComponent(deviceId)}`, token });
      if (!answer.ok) return answer;
      const keyId = answer.response.headers.get("x-key-id");
      const counter = Number(answer.response.headers.get("x-counter"));
      if (!keyId || !Number.isSafeInteger(counter) || counter < 1) return unexpected(answer.response.status);
      try {
        const body = new Uint8Array(await answer.response.arrayBuffer());
        return { ok: true, value: { body, keyId, counter } };
      } catch {
        return { ok: false, error: { code: "offline", status: 0 } };
      }
    },

    deleteDevice: (token, deviceId) =>
      plain({ method: "DELETE", path: `/v1/devices/${encodeURIComponent(deviceId)}`, token }),

    deleteAccountData: (token) => plain({ method: "DELETE", path: "/v1/account/data", token }),

    sendCommand: (token, targetDeviceId, command) =>
      plain({
        method: "POST",
        path: `/v1/devices/${encodeURIComponent(targetDeviceId)}/inbox`,
        token,
        json: { commandId: command.commandId, keyId: command.keyId, blob: command.blob },
      }),

    listInbox: (token) => json({ method: "GET", path: "/v1/inbox", token }, inboxShape),

    markCommandDone: (token, commandId) =>
      plain({ method: "POST", path: `/v1/inbox/${encodeURIComponent(commandId)}/done`, token }),

    getOutbox: (token, commandIds) =>
      json(
        { method: "GET", path: `/v1/outbox?ids=${commandIds.map((id) => encodeURIComponent(id)).join(",")}`, token },
        outboxShape,
      ),
  };
}

/**
 * The error an answer stands for. The body's code wins, because one status
 * carries several meanings (401 is `invalid_code` on verify and `unauthorized`
 * everywhere else). A body with no code we know falls back on the status.
 */
export async function errorOf(response: Response): Promise<SyncError> {
  const body = await readJson(response);
  const code = isRecord(body) && typeof body["error"] === "string" ? body["error"] : "";
  if (KNOWN_CODES.has(code)) {
    const error: SyncError = { code: code as SyncErrorCode, status: response.status };
    if (code === "rate_limited") {
      const fromBody = isRecord(body) && typeof body["retryAfter"] === "number" ? body["retryAfter"] : NaN;
      const fromHeader = Number(response.headers.get("retry-after"));
      const seconds = Number.isFinite(fromBody) ? fromBody : Number.isFinite(fromHeader) ? fromHeader : 60;
      error.retryAfter = Math.max(1, Math.round(seconds));
    }
    return error;
  }
  if (response.status === 401) return { code: "unauthorized", status: 401 };
  if (response.status === 404) return { code: "not_found", status: 404 };
  return { code: "unexpected", status: response.status };
}

function unexpected<T>(status: number): SyncResult<T> {
  return { ok: false, error: { code: "unexpected", status } };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function keyShape(body: unknown): KeyRecord | null {
  return isRecord(body) && isText(body["keyId"]) ? { keyId: body["keyId"] } : null;
}

function joinListShape(body: unknown): JoinRequest[] | null {
  if (!isRecord(body) || !Array.isArray(body["requests"])) return null;
  const out: JoinRequest[] = [];
  for (const raw of body["requests"]) {
    if (!isRecord(raw) || !isText(raw["joinId"]) || !isText(raw["deviceId"]) || !isText(raw["pub"])) return null;
    if (typeof raw["createdAt"] !== "number" || typeof raw["expiresAt"] !== "number") return null;
    out.push({ joinId: raw["joinId"], deviceId: raw["deviceId"], pub: raw["pub"], createdAt: raw["createdAt"], expiresAt: raw["expiresAt"] });
  }
  return out;
}

function joinStatusShape(body: unknown): JoinStatus | null {
  if (!isRecord(body)) return null;
  if (body["status"] === "pending") return { status: "pending" };
  if (body["status"] === "denied") return { status: "denied" };
  if (body["status"] === "approved" && isText(body["keyId"]) && isText(body["grant"])) {
    return { status: "approved", keyId: body["keyId"], grant: body["grant"] };
  }
  return null;
}

function deviceListShape(body: unknown): DeviceList | null {
  if (!isRecord(body) || !isText(body["self"]) || typeof body["cap"] !== "number" || !Array.isArray(body["devices"])) {
    return null;
  }
  const devices: DeviceEntry[] = [];
  for (const raw of body["devices"]) {
    if (!isRecord(raw) || !isText(raw["deviceId"])) return null;
    const num = (value: unknown, fallback: number): number =>
      typeof value === "number" && Number.isFinite(value) ? value : fallback;
    devices.push({
      deviceId: raw["deviceId"],
      keyId: isText(raw["keyId"]) ? raw["keyId"] : null,
      counter: num(raw["counter"], 0),
      size: num(raw["size"], 0),
      label: isText(raw["label"]) ? raw["label"] : null,
      updatedAt: typeof raw["updatedAt"] === "number" ? raw["updatedAt"] : null,
      lastSeenAt: num(raw["lastSeenAt"], 0),
    });
  }
  return { self: body["self"], cap: body["cap"], devices };
}

function inboxShape(body: unknown): InboxCommand[] | null {
  if (!isRecord(body) || !Array.isArray(body["commands"])) return null;
  const out: InboxCommand[] = [];
  for (const raw of body["commands"]) {
    if (!isRecord(raw) || !isText(raw["commandId"]) || !isText(raw["senderDeviceId"]) || !isText(raw["keyId"])) return null;
    if (!isText(raw["blob"]) || typeof raw["createdAt"] !== "number") return null;
    out.push({
      commandId: raw["commandId"],
      senderDeviceId: raw["senderDeviceId"],
      keyId: raw["keyId"],
      blob: raw["blob"],
      createdAt: raw["createdAt"],
    });
  }
  return out;
}

function outboxShape(body: unknown): OutboxStatus[] | null {
  if (!isRecord(body) || !Array.isArray(body["commands"])) return null;
  const out: OutboxStatus[] = [];
  for (const raw of body["commands"]) {
    if (!isRecord(raw) || !isText(raw["commandId"])) return null;
    if (raw["status"] !== "pending" && raw["status"] !== "done") return null;
    out.push({ commandId: raw["commandId"], status: raw["status"] });
  }
  return out;
}
