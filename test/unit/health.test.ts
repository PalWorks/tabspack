// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-731. Health alerts from both workers to the "TP: System Health" Google Chat
 * space, run in node with SQLite standing in for D1 and fakes of KV and fetch.
 *
 * What it protects: no secret or a secret that is not a Chat webhook sends
 * nothing; an alert goes to the `tabspack-health` thread; one kind is sent at
 * most once an hour, across isolates through D1 or KV; an alert never carries
 * an email address or an error message; and the failures that matter (a
 * sign-in code Resend refused, a storage error, a refused support email, usage
 * counts PostHog refused) actually raise one.
 *
 * What green does not prove: that Google Chat accepts the post, which a live
 * test after deploy checks.
 */
import { beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import sync, { health as syncHealth, resetHealth as resetSync, type SyncEnv } from "../../server/sync-worker/worker.js";
import relay, { health as relayHealth, resetHealth as resetRelay, type KvLike, type WorkerEnv } from "../../server/support-worker/worker.js";
import { D1Sqlite, FakeR2, type DatabaseSyncClass } from "../tools/d1-sqlite.js";

const sqlite = (await import("node:sqlite").catch(() => null)) as { DatabaseSync: DatabaseSyncClass } | null;
const skip = sqlite === null ? "node:sqlite is not available on this node" : false;

const HOOK = "https://chat.googleapis.com/v1/spaces/HEALTH/messages?key=k&token=t";
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 16, 9, 0, 0);

class FakeKv implements KvLike {
  store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}

let posts: { url: string; text: string }[];
let resendStatus: number;
let posthogStatus: number;
let clock: number;
const realFetch = globalThis.fetch;

beforeEach(() => {
  resetSync();
  resetRelay();
  posts = [];
  resendStatus = 200;
  posthogStatus = 200;
  clock = START;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://chat.googleapis.com/")) {
      posts.push({ url, text: (JSON.parse(String(init?.body)) as { text: string }).text });
      return new Response("{}", { status: 200 });
    }
    if (url === "https://api.resend.com/emails") return new Response("{}", { status: resendStatus });
    if (url.includes("posthog")) return new Response("{}", { status: posthogStatus });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function syncEnv(extra: Partial<SyncEnv> = {}): SyncEnv {
  const DatabaseSync = (sqlite as { DatabaseSync: DatabaseSyncClass }).DatabaseSync;
  return {
    DB: new D1Sqlite(DatabaseSync),
    RECORDS: new FakeR2(),
    RESEND_API_KEY: "test-key",
    CODE_PEPPER: "pepper",
    SYNC_MAIL_FROM: "TabsPack <sync@example.com>",
    HEALTH_WEBHOOK_URL: HOOK,
    NOW: () => clock,
    ...extra,
  };
}

async function run(handler: { fetch: (r: Request, e: never, c: never) => Promise<Response> }, request: Request, env: unknown) {
  const pending: Promise<unknown>[] = [];
  const response = await handler.fetch(request, env as never, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as never);
  await Promise.all(pending);
  return response;
}

test("without the secret, or with one that is not a Chat webhook, nothing is sent", { skip }, async () => {
  assert.equal(await syncHealth(syncEnv({ HEALTH_WEBHOOK_URL: undefined }), "storage", "x"), false);
  assert.equal(await syncHealth(syncEnv({ HEALTH_WEBHOOK_URL: "https://example.com/hook" }), "storage", "x"), false);
  assert.equal(await relayHealth({}, "mail_failed", "x"), false);
  assert.equal(await relayHealth({ HEALTH_WEBHOOK_URL: "http://chat.googleapis.com/v1/spaces/A" }, "mail_failed", "x"), false);
  assert.equal(posts.length, 0);
});

test("an alert goes to the health thread, once an hour per kind, across isolates", { skip }, async () => {
  const env = syncEnv();
  assert.equal(await syncHealth(env, "storage", "GET /v1/devices: Error"), true);
  assert.equal(posts.length, 1);
  const url = new URL(posts[0]!.url);
  assert.equal(url.searchParams.get("threadKey"), "tabspack-health");
  assert.match(posts[0]!.text, /^\*TabsPack sync server\*: storage\n/);

  assert.equal(await syncHealth(env, "storage", "again"), false, "same isolate, same hour");
  resetSync();
  assert.equal(await syncHealth(env, "storage", "again"), false, "another isolate, D1 remembers");
  assert.equal(await syncHealth(env, "mail_cap", "other kind"), true, "another kind is its own");
  clock += HOUR + 1;
  assert.equal(await syncHealth(env, "storage", "an hour later"), true);
  assert.equal(posts.length, 3);

  const kv = new FakeKv();
  assert.equal(await relayHealth({ HEALTH_WEBHOOK_URL: HOOK, COUNTERS: kv }, "mail_failed", "status 500", START), true);
  resetRelay();
  assert.equal(await relayHealth({ HEALTH_WEBHOOK_URL: HOOK, COUNTERS: kv }, "mail_failed", "status 500", START + 60_000), false, "KV remembers");
  assert.match(posts.at(-1)!.text, /^\*TabsPack relay\*: mail_failed\n/);
});

test("a sign-in code Resend refuses raises mail_failed, without the address", { skip }, async () => {
  resendStatus = 500;
  const env = syncEnv();
  const response = await run(
    sync,
    new Request("https://tabspack-sync.palworks.ai/v1/auth/start", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.7" },
      body: JSON.stringify({ email: "someone@example.com" }),
    }),
    env,
  );
  assert.equal(response.status, 503);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /mail_failed\nResend refused a sign-in code: status 500/);
  assert.doesNotMatch(posts[0]!.text, /someone|example\.com|198\.51/);
});

test("a storage error raises storage with the route's shape and the error class only", { skip }, async () => {
  const env = syncEnv();
  env.DB = {
    prepare() {
      throw new TypeError("D1_ERROR: no such table: secret_table_name");
    },
    batch() {
      throw new TypeError("nope");
    },
  } as unknown as SyncEnv["DB"];
  const response = await run(
    sync,
    new Request("https://tabspack-sync.palworks.ai/v1/devices/dev-abc123", {
      method: "GET",
      headers: { authorization: "Bearer tok_abcdefghijklmnop" },
    }),
    env,
  );
  assert.equal(response.status, 503);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /storage\nGET \/v1\/devices\/:id: TypeError/);
  assert.doesNotMatch(posts[0]!.text, /secret_table_name|dev-abc123|tok_abc/);
});

test("the relay raises mail_failed for a refused support email and events_forward for refused counts", { skip }, async () => {
  const env: WorkerEnv = { RESEND_API_KEY: "k", HEALTH_WEBHOOK_URL: HOOK, COUNTERS: new FakeKv(), POSTHOG_PROJECT_TOKEN: "phc_test" };
  resendStatus = 500;
  const support = await run(
    relay,
    new Request("https://tabspack-support.palworks.ai/v1/support", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.5" },
      body: JSON.stringify({ subject: "TabsPack 1.3.0: A suggestion", body: "Please add a thing that I need.", replyTo: "me@example.com", website: "" }),
    }),
    env,
  );
  assert.equal(support.status, 502);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /mail_failed\nResend refused a support message: status 500/);
  assert.doesNotMatch(posts[0]!.text, /me@example\.com|a thing/);

  posthogStatus = 503;
  const counted = await run(
    relay,
    new Request("https://tabspack-support.palworks.ai/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.6" },
      body: JSON.stringify({
        v: 1,
        id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
        ver: "1.3.0",
        browser: "chrome",
        locale: "en-US",
        events: [{ name: "popup_opened", props: {} }],
      }),
    }),
    env,
  );
  assert.equal(counted.status, 204);
  assert.equal(posts.length, 2);
  assert.match(posts[1]!.text, /events_forward\nusage counts not forwarded: status 503/);
});

test("a post that does not land leaves the kind open for the next failure", { skip }, async () => {
  const realChat = globalThis.fetch;
  let refuse = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith("https://chat.googleapis.com/") && refuse) return new Response("{}", { status: 500 });
    return realChat(input, init);
  }) as typeof fetch;
  const kv = new FakeKv();
  assert.equal(await relayHealth({ HEALTH_WEBHOOK_URL: HOOK, COUNTERS: kv }, "chat_failed", "x", START), false);
  assert.equal(kv.store.size, 0, "no marker for a failed post");
  const env = syncEnv();
  assert.equal(await syncHealth(env, "purge", "x"), false);
  refuse = false;
  assert.equal(await relayHealth({ HEALTH_WEBHOOK_URL: HOOK, COUNTERS: kv }, "chat_failed", "x", START + 1000), true);
  assert.equal(await syncHealth(env, "purge", "x"), true);
});

test("the relay's daily purge deletes only our rows past a year, and its failure raises feedback_purge", { skip }, async () => {
  const path = await import("node:path");
  const DatabaseSync = (sqlite as { DatabaseSync: DatabaseSyncClass }).DatabaseSync;
  const db = new D1Sqlite(DatabaseSync, path.resolve("test", "tools", "palworks-feedback"));
  const insert = db.db.prepare("INSERT INTO feedback (id, product, kind, created_at, category, delivered) VALUES (?, ?, 'uninstall', ?, 'slow', 'chat')");
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
  insert.run("a", "tabspack", old);
  insert.run("b", "gmail-labels-as-tabs", old);
  insert.run("c", "tabspack", new Date().toISOString());
  await relay.scheduled({}, { FEEDBACK_DB: db, HEALTH_WEBHOOK_URL: HOOK } as WorkerEnv, { waitUntil: () => undefined });
  const ids = (db.db.prepare("SELECT id FROM feedback ORDER BY id").all() as { id: string }[]).map((r) => r.id);
  assert.deepEqual(ids, ["b", "c"]);
  assert.equal(posts.length, 0);

  const broken = { prepare() { throw new TypeError("down"); } } as unknown as WorkerEnv["FEEDBACK_DB"];
  await relay.scheduled({}, { FEEDBACK_DB: broken, HEALTH_WEBHOOK_URL: HOOK } as WorkerEnv, { waitUntil: () => undefined });
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /feedback_purge\nthe daily feedback purge failed \(TypeError\)/);
});

test("a body over the cap is refused without a length header, and read whole under it", async () => {
  const { readCapped } = await import("../../server/support-worker/worker.js");
  const chunked = (n: number) =>
    new Request("https://x.example/", {
      method: "POST",
      body: new ReadableStream({
        start(c) {
          for (let i = 0; i < n; i += 1) c.enqueue(new Uint8Array(1000));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
  assert.equal(await readCapped(chunked(20), 12_000), null);
  assert.equal((await readCapped(chunked(10), 12_000))?.byteLength, 10_000);
});

test("the daily purge runs once a UTC day from a counts batch, and its failure raises feedback_purge", { skip }, async () => {
  const { dailyPurge } = await import("../../server/support-worker/worker.js");
  const path = await import("node:path");
  const DatabaseSync = (sqlite as { DatabaseSync: DatabaseSyncClass }).DatabaseSync;
  const db = new D1Sqlite(DatabaseSync, path.resolve("test", "tools", "palworks-feedback"));
  db.db.prepare("INSERT INTO feedback (id, product, kind, created_at, category, delivered) VALUES ('old', 'tabspack', 'uninstall', ?, 'slow', 'chat')").run(new Date(START - 400 * 86_400_000).toISOString());
  const kv = new FakeKv();
  const env = { FEEDBACK_DB: db, COUNTERS: kv, HEALTH_WEBHOOK_URL: HOOK } as WorkerEnv;
  assert.equal(await dailyPurge(env, START), true);
  assert.equal(await dailyPurge(env, START + 3_600_000), false, "once a day");
  assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM feedback").get() as { n: number }).n, 0);
  const broken = { prepare() { throw new TypeError("down"); } } as unknown as WorkerEnv["FEEDBACK_DB"];
  assert.equal(await dailyPurge({ FEEDBACK_DB: broken, COUNTERS: new FakeKv(), HEALTH_WEBHOOK_URL: HOOK } as WorkerEnv, START), false);
  assert.match(posts.at(-1)!.text, /feedback_purge/);
});
