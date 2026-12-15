// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-728, ADR-063. Anonymous usage counts: the allow list, the bucketing, the
 * switch and its defaults, and the one request. The promise under test is
 * negative as much as positive: with the switch off nothing is stored and
 * nothing is sent, and with it on nothing outside the list ever leaves.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALARM_DAILY,
  ALARM_FLUSH,
  ANALYTICS_KEY,
  BUCKETS,
  DATA_COLLECTION,
  EVENTS,
  MAX_QUEUE,
  QUEUE_KEY,
  analyticsOn,
  browserFamily,
  bucket,
  buildBatch,
  buildEvent,
  cleanLocale,
  flushEvents,
  noteActiveDay,
  setAnalytics,
  syncErrorCode,
  track,
  type EventBatch,
} from "../../src/core/analytics.js";
import { EVENTS_ENDPOINT, RELAY_ORIGIN, sendEvents } from "../../src/core/relay.js";
import { EVENT_SCHEMA, validateBatch } from "../../server/support-worker/worker.js";
import { createFakeAdapter, type FakeState } from "../tools/fake-adapter.js";

function adapterWith(state: Partial<FakeState> = {}) {
  return createFakeAdapter({ windows: [], groups: [], ...state });
}

const stored = async (adapter: ReturnType<typeof adapterWith>, key: string) => (await adapter.storageGetAll())[key];
const queue = (adapter: ReturnType<typeof adapterWith>) => stored(adapter, QUEUE_KEY);

test("counts are sent only as buckets", () => {
  assert.deepEqual([0, 1, 2, 5, 6, 20, 21, 100, 101, 5000, -3, Number.NaN].map(bucket), ["0", "1", "2-5", "2-5", "6-20", "6-20", "21-100", "21-100", "100+", "100+", "0", "0"]);
});

test("an unknown event name is dropped, unknown properties and values are stripped", () => {
  assert.equal(buildEvent("visited_site", { url: "https://example.com/" }), null);
  const event = buildEvent("tabs_copied", { tabs: "6-20", target: "other", url: "https://example.com/", title: "Secret", tabsExact: 17 });
  assert.deepEqual(event, { name: "tabs_copied", props: { tabs: "6-20", target: "other" } });
  // A raw number is not a bucket, and a value outside the list is not kept.
  assert.deepEqual(buildEvent("session_restored", { tabs: 17 }), { name: "session_restored", props: {} });
  assert.deepEqual(buildEvent("export_done", { format: "pdf" }), { name: "export_done", props: {} });
});

test("the extension's allow list and the relay's are the same table", () => {
  const plain = JSON.parse(JSON.stringify(EVENTS)) as Record<string, Record<string, string[]>>;
  assert.deepEqual(plain, EVENT_SCHEMA);
});

test("on Chrome and Edge builds counting is on by default; on a build with Firefox's data consent it is off", async () => {
  assert.equal(await analyticsOn(adapterWith()), true);
  assert.equal(await analyticsOn(adapterWith({ consentDeclared: true })), false);
  // Turned on in Settings, it is still off until Firefox itself holds the consent.
  const firefox = adapterWith({ consentDeclared: true, dataConsent: false });
  await setAnalytics(firefox, true);
  assert.equal(await analyticsOn(firefox), false);
  firefox.state.dataConsent = true;
  assert.equal(await analyticsOn(firefox), true);
});

test("with counting off, nothing at all is stored", async () => {
  const adapter = adapterWith({ consentDeclared: true });
  await track(adapter, "popup_opened");
  await track(adapter, "session_saved", { from: "popup", tabs: "2-5" });
  assert.equal(await queue(adapter), undefined);
  assert.equal(adapter.alarms.size, 0);
  assert.equal((await stored(adapter, ANALYTICS_KEY)), undefined);
});

test("with counting on, an event is queued and the flush alarm is set once", async () => {
  const adapter = adapterWith();
  await track(adapter, "popup_opened");
  await track(adapter, "manager_opened", { page: "settings" });
  assert.deepEqual(await queue(adapter), [
    { name: "popup_opened", props: {} },
    { name: "manager_opened", props: { page: "settings" } },
  ]);
  assert.deepEqual(adapter.alarms.get(ALARM_FLUSH), { delayInMinutes: 5 });
});

test("the queue is capped, so a loop cannot grow storage", async () => {
  const adapter = adapterWith();
  for (let index = 0; index < MAX_QUEUE + 10; index += 1) await track(adapter, "popup_opened");
  assert.equal(((await queue(adapter)) as unknown[]).length, MAX_QUEUE);
});

test("turning off deletes the queue, the id and the alarms; turning on again makes a new id", async () => {
  const adapter = adapterWith();
  await setAnalytics(adapter, true);
  const first = ((await stored(adapter, ANALYTICS_KEY)) as { id: string }).id;
  await track(adapter, "popup_opened");
  assert.ok(adapter.alarms.has(ALARM_DAILY));
  await setAnalytics(adapter, false);
  assert.equal(await queue(adapter), undefined);
  assert.deepEqual((await stored(adapter, ANALYTICS_KEY)), { enabled: false });
  assert.equal(adapter.alarms.size, 0);
  await setAnalytics(adapter, true);
  const second = ((await stored(adapter, ANALYTICS_KEY)) as { id: string }).id;
  assert.match(second, /^[0-9a-f-]{36}$/);
  assert.notEqual(second, first);
});

test("a flush sends one batch of allowed keys, and the relay accepts it", async () => {
  const adapter = adapterWith({ platform: { browser: "Microsoft Edge", extensionVersion: "1.3.0" }, locale: "pt_BR" });
  await track(adapter, "tabs_moved", { tabs: "21-100", target: "same" });
  await track(adapter, "error_shown", { code: syncErrorCode("offline") });
  const sent: EventBatch[] = [];
  assert.equal(await flushEvents(adapter, async (batch) => (sent.push(batch), true)), "sent");
  assert.equal(sent.length, 1);
  const batch = sent[0] as EventBatch;
  assert.deepEqual(Object.keys(batch).sort(), ["browser", "events", "id", "locale", "v", "ver"]);
  assert.equal(batch.browser, "edge");
  assert.equal(batch.locale, "pt-BR");
  assert.equal(batch.ver, "1.3.0");
  assert.deepEqual(batch.events, [
    { name: "tabs_moved", props: { tabs: "21-100", target: "same" } },
    { name: "error_shown", props: { code: "sync_offline" } },
  ]);
  assert.equal(await queue(adapter), undefined, "the queue is gone once sent");
  assert.equal(validateBatch(JSON.parse(JSON.stringify(batch))).ok, true);
});

test("a failed send is dropped, not retried", async () => {
  const adapter = adapterWith();
  await track(adapter, "popup_opened");
  let calls = 0;
  assert.equal(await flushEvents(adapter, async () => (calls++, false)), "dropped");
  assert.equal(await flushEvents(adapter, async () => (calls++, true)), "empty");
  assert.equal(calls, 1);
});

test("a flush with counting off sends nothing and clears what was left", async () => {
  const adapter = adapterWith();
  await track(adapter, "popup_opened");
  await setAnalytics(adapter, false);
  await adapter.storageSet({ [QUEUE_KEY]: [{ name: "popup_opened", props: {} }] });
  let calls = 0;
  assert.equal(await flushEvents(adapter, async () => (calls++, true)), "off");
  assert.equal(calls, 0);
  assert.equal(await queue(adapter), undefined);
});

test("a queue edited by hand still leaves only allowed names and values", async () => {
  const adapter = adapterWith();
  const edited = [
    { name: "popup_opened", props: { url: "https://example.com/" } },
    { name: "evil", props: {} },
  ];
  const batch = await buildBatch(adapter, edited as never);
  assert.deepEqual(batch.events, [{ name: "popup_opened", props: {} }]);
});

test("the daily ping is queued once per UTC day", async () => {
  const adapter = adapterWith();
  assert.equal(await noteActiveDay(adapter, new Date("2026-12-15T01:00:00Z")), true);
  assert.equal(await noteActiveDay(adapter, new Date("2026-12-15T23:00:00Z")), false);
  assert.equal(await noteActiveDay(adapter, new Date("2026-12-16T00:00:01Z")), true);
  assert.deepEqual(((await queue(adapter)) as { name: string }[]).map((event) => event.name), ["daily_active", "daily_active"]);
});

test("the browser family, the language and the version cannot carry text", () => {
  assert.deepEqual(["Chrome", "Microsoft Edge", "Firefox", "Opera", ""].map(browserFamily), ["chrome", "edge", "firefox", "other", "other"]);
  assert.equal(cleanLocale("en"), "en");
  assert.equal(cleanLocale("zh_TW"), "zh-TW");
  assert.equal(cleanLocale("someone@example.com"), "other");
  assert.equal(syncErrorCode("made up"), "other");
});

test("Firefox's consent category for counts is technical and interaction data, as the manifest declares", async () => {
  assert.deepEqual(DATA_COLLECTION, ["technicalAndInteraction"]);
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("../../manifest.firefox.json", `file://${process.cwd()}/test/unit/`), "utf8")) as {
    browser_specific_settings: { gecko: { data_collection_permissions: { optional: string[] } } };
  };
  assert.ok(manifest.browser_specific_settings.gecko.data_collection_permissions.optional.includes("technicalAndInteraction"));
});

test("sendEvents posts JSON to the relay's events path, with no credentials, and is true only on 204", async () => {
  assert.equal(EVENTS_ENDPOINT, `${RELAY_ORIGIN}/v1/events`);
  const seen: { url: string; init: RequestInit }[] = [];
  const batch: EventBatch = { v: 1, id: "00000000-0000-4000-8000-000000000000", ver: "1.3.0", browser: "chrome", locale: "en", events: [{ name: "popup_opened", props: {} }] };
  const ok = await sendEvents(batch, { fetch: async (url, init) => (seen.push({ url, init }), new Response(null, { status: 204 })) });
  assert.equal(ok, true);
  assert.equal(seen[0]?.url, EVENTS_ENDPOINT);
  assert.equal(seen[0]?.init.credentials, "omit");
  assert.deepEqual(JSON.parse(String(seen[0]?.init.body)), batch);
  assert.equal(await sendEvents(batch, { fetch: async () => new Response("{}", { status: 200 }) }), false);
  assert.equal(await sendEvents(batch, { fetch: async () => { throw new Error("offline"); } }), false);
});

test("every bucket name the extension can send is in the relay's list", () => {
  for (const value of BUCKETS) assert.ok(EVENT_SCHEMA.session_restored?.tabs?.includes(value));
});
