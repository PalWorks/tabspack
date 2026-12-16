// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Anonymous usage counts, task T-728 and ADR-063.
 *
 * What this file is for: knowing which parts of TabsPack people use, so the
 * work goes where it matters, without learning anything about anyone's tabs.
 * It holds the allow list, the bucketing, the queue and the switch. It makes no
 * request: the batch is handed to `sendEvents` in `core/relay.ts`, which is the
 * file allowed to reach the relay, and the relay forwards it.
 *
 * Four rules, each enforced here and again by the relay:
 *
 *   1. **Only names and values from a fixed list.** An event is a name from
 *      `EVENTS` and at most a few properties, each a key from that event's list
 *      with a value from that key's list. A count is never sent as a number,
 *      only as a bucket (`1`, `2-5`, `6-20`, `21-100`, `100+`). There is no
 *      free text anywhere, so there is nowhere for an address, a title, a host,
 *      an email, an account id or a device name to go.
 *   2. **Off means nothing is kept.** While the switch is off an event is
 *      dropped before it is stored, the queue is deleted, the install id is
 *      deleted and the alarms are cleared. Turning it on again makes a new id.
 *   3. **Batched, and dropped on failure.** Events wait in local storage for
 *      up to `FLUSH_DELAY_MINUTES`, then go in one request. A request that
 *      fails is not retried: the batch is gone, which is the right trade for
 *      counts nobody's work depends on.
 *   4. **Default per consent system, not per browser name.** A build whose
 *      manifest declares Firefox's data consent starts off and asks the browser
 *      when the person turns it on. Every other build starts on, with the
 *      switch in Settings.
 */
import type { BrowserAdapter } from "./adapter/types.js";

/** Where the switch and the install id live. Not part of `Settings`, so Reset leaves the choice alone. */
export const ANALYTICS_KEY = "analytics";
/** The events waiting to be sent. Absent whenever the switch is off. */
export const QUEUE_KEY = "analyticsQueue";
/** One shot, set by the first event of a batch. */
export const ALARM_FLUSH = "analytics-flush";
/** Twice a day, for the daily active ping, only while the switch is on. */
export const ALARM_DAILY = "analytics-daily";
export const FLUSH_DELAY_MINUTES = 5;
export const DAILY_PERIOD_MINUTES = 720;
/** A batch never holds more. Past it, events are dropped until the next send. */
export const MAX_QUEUE = 50;
/** Firefox's data consent category for usage counts. ADR-048, ADR-063. */
export const DATA_COLLECTION = ["technicalAndInteraction"];
/** The wire format's version. The relay refuses any other. */
export const BATCH_VERSION = 1;

export const BUCKETS = ["0", "1", "2-5", "6-20", "21-100", "100+"] as const;
export type Bucket = (typeof BUCKETS)[number];

/** A count as the bucket it falls in. Never the count itself. */
export function bucket(count: number): Bucket {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count < 2) return "1";
  if (count <= 5) return "2-5";
  if (count <= 20) return "6-20";
  if (count <= 100) return "21-100";
  return "100+";
}

const PAGES = ["sessions", "settings", "support", "about"] as const;
const EXPORT_FORMATS = ["tabspack", "urls", "flatjson"] as const;
const IMPORT_FORMATS = [
  "tabspack",
  "urls",
  "markdown",
  "csv",
  "flat-json",
  "onetab",
  "netscape",
  "session-buddy-json",
  "tab-session-manager",
  "other",
] as const;
const TARGETS = ["same", "other"] as const;
const SETTING_KEYS = [
  "autosave_interval",
  "autosave_keep",
  "theme",
  "reset",
  "sleep_enabled", "sleep_after", "sleep_keep_awake", "sleep_groups", "sleep_pinned", "sleep_sites", "sort_mode", "sort_inside", "sort_pinned", "sort_groups_by_name", "sort_dupes",
] as const;
/**
 * Every error the interface can report as an event. A sync failure is its
 * transport code with `sync_` in front; anything not listed becomes `other`.
 */
export const ERROR_CODES = [
  "export_failed",
  "import_refused",
  "import_failed",
  "open_failed",
  "save_failed",
  "transfer_failed",
  "support_failed",
  "sync_offline",
  "sync_unexpected",
  "sync_unauthorized",
  "sync_bad_email",
  "sync_rate_limited",
  "sync_mail_unavailable",
  "sync_bad_request",
  "sync_invalid_code",
  "sync_device_cap",
  "sync_no_key",
  "sync_reauth_required",
  "sync_key_mismatch",
  "sync_not_your_device",
  "sync_stale_counter",
  "sync_too_large",
  "sync_account_quota",
  "sync_storage_unavailable",
  "sync_not_found",
  "sync_too_many_requests",
  "sync_same_device",
  "sync_permission",
  "other",
] as const;

/**
 * The allow list. A name not here is dropped; a property not listed under its
 * name is dropped; a value not in its list is dropped. `server/support-worker/
 * worker.js` holds the same table, and a unit test fails the build if the two
 * ever differ.
 */
export const EVENTS = {
  installed: {},
  updated: {},
  daily_active: {},
  popup_opened: {},
  manager_opened: { page: PAGES },
  session_saved: { from: ["popup", "manager"], tabs: BUCKETS },
  session_restored: { tabs: BUCKETS },
  export_done: { format: EXPORT_FORMATS, to: ["file", "clipboard"], tabs: BUCKETS },
  import_done: { format: IMPORT_FORMATS, tabs: BUCKETS },
  sync_signin_started: {},
  sync_signed_in: {},
  device_approved: {},
  tabs_copied: { tabs: BUCKETS, target: TARGETS },
  tabs_moved: { tabs: BUCKETS, target: TARGETS },
  support_sent: { route: ["relay", "mail_client", "clipboard"] },
  settings_changed: { key: SETTING_KEYS },
  sleep_used: { via: ["popup", "command", "menu", "sessions"] },
  sleep_auto: { tabs: BUCKETS },
  sleep_toggled: { on: ["yes", "no"] },
  sort_used: { via: ["popup", "command", "menu"] },
  error_shown: { code: ERROR_CODES },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type EventName = keyof typeof EVENTS;
export type EventProps<N extends EventName> = { [K in keyof (typeof EVENTS)[N]]?: (typeof EVENTS)[N][K] extends readonly (infer V)[] ? V : never };

export interface QueuedEvent {
  name: EventName;
  props: Record<string, string>;
}

/** What leaves, all of it. `server/support-worker/worker.js` checks every field again. */
export interface EventBatch {
  v: typeof BATCH_VERSION;
  id: string;
  ver: string;
  browser: BrowserFamily;
  locale: string;
  events: QueuedEvent[];
}

export type BrowserFamily = "chrome" | "edge" | "firefox" | "other";

interface AnalyticsState {
  /** Absent until the person chooses; then the default no longer applies. */
  enabled?: boolean;
  /** A random id for this install, made when counting starts. Never derived from anything. */
  id?: string;
  /** The UTC day the last daily ping was queued, `YYYY-MM-DD`. */
  lastActive?: string;
}

/** An event checked against the allow list, or null when the name is unknown. Unknown properties are dropped. */
export function buildEvent(name: string, props: Record<string, unknown> = {}): QueuedEvent | null {
  if (!Object.hasOwn(EVENTS, name)) return null;
  const allowed = EVENTS[name as EventName] as Record<string, readonly string[]>;
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!Object.hasOwn(allowed, key)) continue;
    if (typeof value !== "string" || !(allowed[key] as readonly string[]).includes(value)) continue;
    clean[key] = value;
  }
  return { name: name as EventName, props: clean };
}

/** The family a browser name belongs to, for the batch. Provenance, never a behaviour switch. */
export function browserFamily(name: string): BrowserFamily {
  if (/edg/i.test(name)) return "edge";
  if (/firefox/i.test(name)) return "firefox";
  if (/chrom/i.test(name)) return "chrome";
  return "other";
}

/** `en`, `pt-BR`; anything else as `other`, so a malformed value cannot carry text. */
export function cleanLocale(raw: string): string {
  const value = raw.replace("_", "-");
  return /^[a-z]{2,3}(-[A-Z]{2})?$/.test(value) ? value : "other";
}

export function cleanVersion(raw: string): string {
  return /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(raw) ? raw : "0.0.0";
}

/** A sync failure's code as an error event code. */
export function syncErrorCode(code: string): (typeof ERROR_CODES)[number] {
  const candidate = `sync_${code}`;
  return (ERROR_CODES as readonly string[]).includes(candidate) ? (candidate as (typeof ERROR_CODES)[number]) : "other";
}

async function readState(adapter: BrowserAdapter): Promise<AnalyticsState> {
  const stored = await adapter.storageGet({ [ANALYTICS_KEY]: {} as AnalyticsState });
  const raw = stored[ANALYTICS_KEY];
  return raw && typeof raw === "object" ? (raw as AnalyticsState) : {};
}

/** The default before anyone chooses: off where the build declares Firefox's data consent, on elsewhere. */
export function defaultOn(adapter: BrowserAdapter): boolean {
  return !adapter.dataConsentDeclared();
}

/** Whether the switch is on, as stored or by default. Says nothing about the browser's own consent. */
export async function switchOn(adapter: BrowserAdapter): Promise<boolean> {
  const state = await readState(adapter);
  return state.enabled ?? defaultOn(adapter);
}

/**
 * Whether counting is on and allowed: the switch, and where the build declares
 * Firefox's data consent, the browser's consent too, which the person can take
 * back in Firefox's own add-on settings at any time.
 */
export async function analyticsOn(adapter: BrowserAdapter): Promise<boolean> {
  if (!(await switchOn(adapter))) return false;
  if (!adapter.dataConsentDeclared()) return true;
  return await adapter.hasDataCollection(DATA_COLLECTION).catch(() => false);
}

/**
 * Turns counting on or off, as the switch in Settings does. Off deletes the
 * id, the queue and the alarms at once. On makes a new id, so an install that
 * was counted, turned off and turned on again cannot be joined to its past.
 * The browser's consent, where there is one, is the caller's to ask for inside
 * the click: `requestDataCollection` before this.
 */
export async function setAnalytics(adapter: BrowserAdapter, on: boolean): Promise<void> {
  if (!on) {
    await adapter.storageSet({ [ANALYTICS_KEY]: { enabled: false } satisfies AnalyticsState });
    await adapter.storageRemove([QUEUE_KEY]);
    await adapter.alarmClear(ALARM_FLUSH).catch(() => undefined);
    await adapter.alarmClear(ALARM_DAILY).catch(() => undefined);
    return;
  }
  await adapter.storageSet({ [ANALYTICS_KEY]: { enabled: true, id: crypto.randomUUID() } satisfies AnalyticsState });
  await ensureDailyAlarm(adapter);
}

/** The install id, made the first time it is needed while counting is on. */
async function installId(adapter: BrowserAdapter, state: AnalyticsState): Promise<string> {
  if (typeof state.id === "string" && /^[0-9a-f-]{36}$/.test(state.id)) return state.id;
  const id = crypto.randomUUID();
  await adapter.storageSet({ [ANALYTICS_KEY]: { ...state, id } });
  return id;
}

/**
 * Notes one event. Never throws and never waits on the network: the event is
 * checked, added to the queue in local storage, and the flush alarm is set if
 * it is not already. With counting off nothing at all is written.
 */
export async function track<N extends EventName>(adapter: BrowserAdapter, name: N, props: EventProps<N> = {} as EventProps<N>): Promise<void> {
  try {
    const event = buildEvent(name, props as Record<string, unknown>);
    if (event === null) return;
    if (!(await analyticsOn(adapter))) return;
    const stored = await adapter.storageGet({ [QUEUE_KEY]: [] as QueuedEvent[] });
    const queue = Array.isArray(stored[QUEUE_KEY]) ? (stored[QUEUE_KEY] as QueuedEvent[]) : [];
    if (queue.length >= MAX_QUEUE) return;
    await adapter.storageSet({ [QUEUE_KEY]: [...queue, event] });
    if ((await adapter.alarmGet(ALARM_FLUSH).catch(() => null)) === null) {
      await adapter.alarmCreate(ALARM_FLUSH, { delayInMinutes: FLUSH_DELAY_MINUTES });
    }
  } catch {
    // A count that was not kept is not worth an error anyone sees.
  }
}

/** The batch for these events, with the install id, version, browser family and language. */
export async function buildBatch(adapter: BrowserAdapter, events: QueuedEvent[]): Promise<EventBatch> {
  const state = await readState(adapter);
  const id = await installId(adapter, state);
  const platform = await adapter.platform().catch(() => null);
  return {
    v: BATCH_VERSION,
    id,
    ver: cleanVersion(platform?.extensionVersion ?? ""),
    browser: browserFamily(platform?.browser ?? ""),
    locale: cleanLocale(adapter.uiLocale()),
    // Checked once more on the way out, so a queue edited by hand cannot carry anything new.
    events: events.flatMap((event) => {
      const checked = buildEvent(String(event?.name ?? ""), (event?.props ?? {}) as Record<string, unknown>);
      return checked === null ? [] : [checked];
    }),
  };
}

export type FlushOutcome = "off" | "empty" | "sent" | "dropped";

/**
 * Sends what is queued, once. The queue is deleted before the request, so a
 * failure drops the batch rather than retrying it, and a send that hangs
 * cannot send the same events twice. With counting off the queue is deleted
 * and nothing is sent.
 */
export async function flushEvents(adapter: BrowserAdapter, send: (batch: EventBatch) => Promise<boolean>): Promise<FlushOutcome> {
  const stored = await adapter.storageGet({ [QUEUE_KEY]: [] as QueuedEvent[] });
  const queue = Array.isArray(stored[QUEUE_KEY]) ? (stored[QUEUE_KEY] as QueuedEvent[]) : [];
  await adapter.storageRemove([QUEUE_KEY]);
  if (!(await analyticsOn(adapter))) return "off";
  const batch = await buildBatch(adapter, queue.slice(0, MAX_QUEUE));
  if (batch.events.length === 0) return "empty";
  const ok = await send(batch).catch(() => false);
  return ok ? "sent" : "dropped";
}

/** The daily active ping, at most once per UTC day, while counting is on. */
export async function noteActiveDay(adapter: BrowserAdapter, now = new Date()): Promise<boolean> {
  if (!(await analyticsOn(adapter))) return false;
  const day = now.toISOString().slice(0, 10);
  const state = await readState(adapter);
  if (state.lastActive === day) return false;
  await adapter.storageSet({ [ANALYTICS_KEY]: { ...state, lastActive: day } });
  await track(adapter, "daily_active");
  return true;
}

/** The twice daily alarm while counting is on; cleared, with the queue, while it is off. */
export async function ensureDailyAlarm(adapter: BrowserAdapter): Promise<void> {
  if (!(await analyticsOn(adapter))) {
    await adapter.alarmClear(ALARM_DAILY).catch(() => undefined);
    await adapter.alarmClear(ALARM_FLUSH).catch(() => undefined);
    await adapter.storageRemove([QUEUE_KEY]).catch(() => undefined);
    return;
  }
  if ((await adapter.alarmGet(ALARM_DAILY).catch(() => null)) === null) {
    await adapter.alarmCreate(ALARM_DAILY, { delayInMinutes: 1, periodInMinutes: DAILY_PERIOD_MINUTES });
  }
}
