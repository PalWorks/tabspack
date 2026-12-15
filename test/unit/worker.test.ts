// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-718. The support relay in `server/support-worker/worker.js`, run in node
 * against fakes of the three Cloudflare bindings and of Resend.
 *
 * The first block pins what the relay did before T-718 touched its routing:
 * every refusal, every cap, the send itself and the one count it writes. It was
 * written against the unchanged worker and must keep passing unchanged, because
 * real support mail goes through this code. The fakes stand in for Cloudflare's
 * runtime and for Resend; what green does not prove is that the deployed worker
 * behaves the same, which `npm run relay:check` and the manual check cover.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { composeDevicesMessage } from "../../src/core/support.js";
import worker, { kindForSubject, type KvLike, type WorkerEnv } from "../../server/support-worker/worker.js";

const ORIGIN = "https://tabspack-support.palworks.ai";

class FakeKv implements KvLike {
  store = new Map<string, string>();
  puts: string[] = [];
  failPut = false;
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    if (this.failPut) throw new Error("kv down");
    this.puts.push(key);
    this.store.set(key, value);
  }
}

class FakeBurst {
  allowed = new Map<string, number>();
  keys: string[] = [];
  constructor(private readonly limitPerKey = 5) {}
  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    this.keys.push(key);
    const used = (this.allowed.get(key) ?? 0) + 1;
    this.allowed.set(key, used);
    return { success: used <= this.limitPerKey };
  }
}

interface Harness {
  env: WorkerEnv;
  counters: FakeKv;
  feedback: FakeKv;
  burst: FakeBurst;
  pending: Promise<unknown>[];
  sent: { url: string; body: Record<string, unknown> }[];
}

let harness: Harness;
let resendStatus = 200;
const realFetch = globalThis.fetch;

beforeEach(() => {
  const counters = new FakeKv();
  const feedback = new FakeKv();
  const burst = new FakeBurst();
  const sent: Harness["sent"] = [];
  harness = {
    env: { RESEND_API_KEY: "test-key", BURST: burst, COUNTERS: counters, FEEDBACK_LOG: feedback },
    counters,
    feedback,
    burst,
    pending: [],
    sent,
  };
  resendStatus = 200;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    return new Response(JSON.stringify({ id: "x" }), { status: resendStatus });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function call(request: Request): Promise<Response> {
  const response = await worker.fetch(request, harness.env, {
    waitUntil: (promise) => harness.pending.push(promise),
  });
  await Promise.all(harness.pending);
  return response;
}

function post(body: unknown, init: { path?: string; type?: string; ip?: string } = {}): Request {
  return new Request(`${ORIGIN}${init.path ?? "/v1/support"}`, {
    method: "POST",
    headers: { "content-type": init.type ?? "application/json", "cf-connecting-ip": init.ip ?? "203.0.113.7" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const good = { subject: "TabsPack 1.1.0: A suggestion", body: "Please add a thing that I need.", replyTo: "", website: "" };

const feedbackKinds = () => harness.feedback.puts.map((key) => key.split("/").slice(0, 2).join("/"));

/* The relay as it was before T-718 ---------------------------------------- */

test("OPTIONS answers the preflight with CORS and no body", async () => {
  const response = await call(new Request(`${ORIGIN}/v1/support`, { method: "OPTIONS" }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("access-control-allow-methods") ?? "", /POST/);
});

test("methods other than POST, OPTIONS and GET are refused with 405", async () => {
  for (const method of ["PUT", "DELETE", "PATCH"]) {
    const response = await call(new Request(`${ORIGIN}/v1/support`, { method }));
    assert.equal(response.status, 405, method);
  }
});

test("a POST to any other path is a 404", async () => {
  const response = await call(post(good, { path: "/v1/other" }));
  assert.equal(response.status, 404);
  assert.equal(harness.sent.length, 0);
});

test("a body that is not JSON is refused with 415", async () => {
  const response = await call(post("subject=x", { type: "application/x-www-form-urlencoded" }));
  assert.equal(response.status, 415);
});

test("a filled honeypot is accepted and sends nothing", async () => {
  const response = await call(post({ ...good, website: "http://spam.example" }));
  assert.equal(response.status, 200);
  assert.equal(harness.sent.length, 0);
  assert.deepEqual(harness.feedback.puts, []);
});

test("a body under ten characters is refused with 400", async () => {
  const response = await call(post({ ...good, body: "short" }));
  assert.equal(response.status, 400);
});

test("the burst limit refuses with 429 before anything is sent", async () => {
  harness.env.BURST = new FakeBurst(0);
  const response = await call(post(good));
  assert.equal(response.status, 429);
  assert.equal(harness.sent.length, 0);
});

test("the daily per-address cap refuses with 429", async () => {
  const day = new Date().toISOString().slice(0, 10);
  harness.counters.store.set(`ip:${day}:203.0.113.7`, "50");
  const response = await call(post(good));
  assert.equal(response.status, 429);
});

test("without the Resend key the relay answers 503 and sends nothing", async () => {
  delete harness.env.RESEND_API_KEY;
  const response = await call(post(good));
  assert.equal(response.status, 503);
  assert.equal(harness.sent.length, 0);
});

test("a good message is sent once to Resend, as text, and counted as support", async () => {
  const response = await call(post({ ...good, replyTo: "someone@example.com" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(harness.sent.length, 1);
  const [mail] = harness.sent;
  assert.equal(mail?.url, "https://api.resend.com/emails");
  // T-725: every subject arrives with the prefix, once.
  assert.equal(mail?.body.subject, `[TabsPack] ${good.subject}`);
  assert.equal(mail?.body.text, good.body);
  assert.deepEqual(mail?.body.reply_to, ["someone@example.com"]);
  assert.deepEqual(feedbackKinds(), ["tabspack/support"]);
});

test("an upstream refusal is reported and nothing is counted", async () => {
  resendStatus = 500;
  const response = await call(post(good));
  assert.equal(response.status, 502);
  assert.deepEqual(harness.feedback.puts, []);
});

/* T-718: counted links and the devices kind ------------------------------- */

function click(path: string, init: { user?: boolean; ip?: string } = {}): Request {
  const headers: Record<string, string> = { "cf-connecting-ip": init.ip ?? "203.0.113.9" };
  if (init.user !== false) headers["sec-fetch-user"] = "?1";
  return new Request(`${ORIGIN}${path}`, { method: "GET", headers });
}

const SITE = "https://palworks.github.io/tabspack/";
const KEY = /^tabspack-demand\/[a-z0-9-]+\/\d{4}-\d{2}-\d{2}T[^/]+\/[0-9a-f]{8}$/;

test("a user's click on Pay now is counted once and sent to the thanks page", async () => {
  const response = await call(click("/v1/go/pay?src=site"));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${SITE}founding-thanks/`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(harness.feedback.puts.length, 1);
  assert.match(harness.feedback.puts[0] ?? "", KEY);
  assert.deepEqual(feedbackKinds(), ["tabspack-demand/pay-click-site"]);
});

test("the founding link from the extension lands on the founding page", async () => {
  const response = await call(click("/v1/go/founding?src=ext"));
  assert.equal(response.headers.get("location"), `${SITE}founding/`);
  assert.deepEqual(feedbackKinds(), ["tabspack-demand/founding-view-ext"]);
});

test("a click without Sec-Fetch-User is kept in its own bucket, never dropped", async () => {
  const response = await call(click("/v1/go/pay?src=site", { user: false }));
  assert.equal(response.status, 302);
  assert.deepEqual(feedbackKinds(), ["tabspack-demand/pay-click-site-u"]);
});

test("an unknown source is counted as other, never as written", async () => {
  await call(click("/v1/go/pay?src=evil%2Fpath"));
  await call(click("/v1/go/pay"));
  assert.deepEqual(feedbackKinds(), ["tabspack-demand/pay-click-other", "tabspack-demand/pay-click-other"]);
});

test("an unknown event is a 404 and counts nothing", async () => {
  for (const path of ["/v1/go/nope", "/v1/go/", "/v1/go/toString", "/v1/go/__proto__"]) {
    const response = await call(click(path));
    assert.equal(response.status, 404, path);
  }
  assert.deepEqual(harness.feedback.puts, []);
});

test("a KV failure still redirects", async () => {
  harness.feedback.failPut = true;
  const response = await call(click("/v1/go/pay?src=site"));
  assert.equal(response.status, 302);
});

test("past the click burst the person is still redirected, just not counted", async () => {
  for (let i = 0; i < 7; i += 1) assert.equal((await call(click("/v1/go/pay?src=site"))).status, 302);
  assert.equal(harness.feedback.puts.length, 5);
});

test("clicks never use up the burst allowance of a support message", async () => {
  for (let i = 0; i < 7; i += 1) await call(click("/v1/go/pay?src=site", { ip: "203.0.113.7" }));
  const response = await call(post(good, { ip: "203.0.113.7" }));
  assert.equal(response.status, 200);
  assert.ok(harness.burst.keys.includes("go:203.0.113.7"));
  assert.ok(harness.burst.keys.includes("203.0.113.7"));
});

test("a GET anywhere else is still refused with 405", async () => {
  const response = await call(click("/v1/support"));
  assert.equal(response.status, 405);
});

test("kindForSubject recognises only the devices subject", () => {
  assert.equal(kindForSubject("TabsPack 1.2.0: Tabs on all my devices"), "sync-interest");
  assert.equal(kindForSubject("TabsPack 1.1.0: A suggestion"), "support");
  assert.equal(kindForSubject(""), "support");
  assert.equal(kindForSubject("TabsPack 1.2.0: Tabs on all my devices, please"), "support");
});

test("a delivered devices message is counted as sync-interest", async () => {
  const response = await call(post({ ...good, subject: "TabsPack 1.2.0: Tabs on all my devices" }));
  assert.equal(response.status, 200);
  assert.deepEqual(feedbackKinds(), ["tabspack/sync-interest"]);
});

test("the subject the Devices pane really composes is the one the relay counts", () => {
  const composed = composeDevicesMessage(
    { scenario: "Tabs left on the other machine.", devices: "", frequency: "daily", price: "yes", replyTo: "", includeContext: false },
    { extensionVersion: "1.2.0", browser: "Chrome", browserVersion: "142", os: "linux", tabGroups: false, recoverSuspended: true, unloadRestored: true },
  );
  assert.equal(kindForSubject(composed.subject), "sync-interest");
});

/* Usage counts, T-728 and ADR-063 ----------------------------------------- */

const batch = {
  v: 1,
  id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
  ver: "1.3.0",
  browser: "chrome",
  locale: "en-US",
  events: [
    { name: "popup_opened", props: {} },
    { name: "tabs_copied", props: { tabs: "6-20", target: "other" } },
  ],
};

function withCounts(): void {
  harness.env = { ...harness.env, POSTHOG_PROJECT_TOKEN: "phc_test_token", GA4_API_SECRET: "test-secret", GA4_MEASUREMENT_ID: "G-7X7J3LR59W", EVENTS_BURST: new FakeBurst(2) };
}

test("a good batch is answered 204 and forwarded to PostHog and Google, without the sender's IP", async () => {
  withCounts();
  const response = await call(post(batch, { path: "/v1/events", ip: "198.51.100.23" }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const urls = harness.sent.map((entry) => entry.url);
  assert.equal(urls.length, 2);
  assert.equal(urls[0], "https://us.i.posthog.com/batch/");
  assert.match(urls[1] ?? "", /^https:\/\/www\.google-analytics\.com\/mp\/collect\?measurement_id=G-7X7J3LR59W&api_secret=test-secret$/);
  const forwarded = JSON.stringify(harness.sent.map((entry) => entry.body));
  assert.doesNotMatch(forwarded, /198\.51\.100\.23/, "the IP never leaves");
  assert.doesNotMatch(forwarded, /"\$ip"|ip_override|https?:\/\/(?!us\.i\.posthog)/, "no IP field and no address in any body");
  const posthog = harness.sent[0]?.body as { api_key: string; batch: { event: string; distinct_id: string; properties: Record<string, unknown> }[] };
  assert.equal(posthog.api_key, "phc_test_token");
  assert.deepEqual(posthog.batch.map((event) => event.event), ["popup_opened", "tabs_copied"]);
  assert.equal(posthog.batch[1]?.distinct_id, batch.id);
  assert.equal(posthog.batch[1]?.properties.$process_person_profile, false);
  assert.equal(posthog.batch[1]?.properties.$lib, "tabspack-relay");
  assert.equal(posthog.batch[1]?.properties.tabs, "6-20");
  const ga = harness.sent[1]?.body as { client_id: string; events: { name: string; params: Record<string, unknown> }[] };
  assert.equal(ga.client_id, batch.id);
  assert.deepEqual(ga.events.map((event) => event.name), ["popup_opened", "tabs_copied"]);
  assert.equal(ga.events[1]?.params.target, "other");
});

test("without GA4_API_SECRET, Google is skipped silently; without either secret nothing is forwarded", async () => {
  withCounts();
  delete harness.env.GA4_API_SECRET;
  assert.equal((await call(post(batch, { path: "/v1/events" }))).status, 204);
  assert.deepEqual(harness.sent.map((entry) => entry.url), ["https://us.i.posthog.com/batch/"]);
  harness.sent.length = 0;
  delete harness.env.POSTHOG_PROJECT_TOKEN;
  assert.equal((await call(post(batch, { path: "/v1/events" }))).status, 204);
  assert.equal(harness.sent.length, 0);
});

test("a batch with any unknown key, event, property or value is refused whole and forwards nothing", async () => {
  withCounts();
  const bad = [
    { ...batch, url: "https://example.com/" },
    { ...batch, email: "someone@example.com" },
    { ...batch, events: [{ name: "page_viewed", props: {} }] },
    { ...batch, events: [{ name: "popup_opened", props: { title: "Secret" } }] },
    { ...batch, events: [{ name: "session_restored", props: { tabs: "17" } }] },
    { ...batch, events: [{ name: "session_restored", props: { tabs: 17 } }] },
    { ...batch, events: [{ name: "popup_opened", props: {}, host: "example.com" }] },
    { ...batch, id: "not-a-uuid" },
    { ...batch, locale: "https://example.com/" },
    { ...batch, browser: "Chrome 141 on Linux" },
    { ...batch, v: 2 },
    { ...batch, events: [] },
  ];
  for (const body of bad) {
    const response = await call(post(body, { path: "/v1/events" }));
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 120));
  }
  assert.equal(harness.sent.length, 0);
});

test("a batch over the size cap, or not JSON, is refused before it is read", async () => {
  withCounts();
  const huge = { ...batch, events: Array.from({ length: 51 }, () => ({ name: "popup_opened", props: {} })) };
  assert.equal((await call(post(huge, { path: "/v1/events" }))).status, 400);
  assert.equal((await call(post("x".repeat(13_000), { path: "/v1/events" }))).status, 413);
  assert.equal((await call(post(batch, { path: "/v1/events", type: "text/plain" }))).status, 415);
  assert.equal(harness.sent.length, 0);
});

test("counts have their own burst key and binding, so they never use up a support message's allowance", async () => {
  withCounts();
  for (let index = 0; index < 2; index += 1) assert.equal((await call(post(batch, { path: "/v1/events" }))).status, 204);
  assert.equal((await call(post(batch, { path: "/v1/events" }))).status, 429);
  assert.equal(harness.burst.keys.length, 0, "the support burst binding was not touched");
  assert.equal((await call(post(good))).status, 200, "a support message still goes");
});

test("a failing destination still answers 204 and does not stop the other", async () => {
  withCounts();
  resendStatus = 500;
  assert.equal((await call(post(batch, { path: "/v1/events" }))).status, 204);
  assert.equal(harness.sent.length, 2);
});
