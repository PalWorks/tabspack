// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-729, ADR-064. The relay's uninstall feedback routes, run in node against a
 * real SQLite loaded with the shared palworks-feedback schema (standing in for
 * D1) and fakes of KV, the rate limit, PostHog, Google Chat and Resend.
 *
 * The promises under test: every answer is a row in the shared table; typed words and an email
 * never reach PostHog; a short answer is a Chat line, a long one an email, and
 * nothing falls back from Chat to email; the daily rooms hold.
 */
import { beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import worker, {
  FEEDBACK_LIMITS,
  UNINSTALL_REASONS,
  chatLine,
  chatSafe,
  checkContext,
  checkUninstall,
  isChatWebhook,
  routeNotice,
  type KvLike,
  type WorkerEnv,
} from "../../server/support-worker/worker.js";
import { D1Sqlite, type DatabaseSyncClass } from "../tools/d1-sqlite.js";

const sqlite = (await import("node:sqlite").catch(() => null)) as { DatabaseSync: DatabaseSyncClass } | null;
const skip = sqlite === null ? "node:sqlite is not available on this node" : false;

const ORIGIN = "https://tabspack-support.palworks.ai";
const HOOK = "https://chat.googleapis.com/v1/spaces/TEST/messages?key=k&token=t";
const ID = "0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";
const CTX = { v: "1.3.0", b: "chrome", l: "en-GB", d: "8-30", a: "2-5", s: "on", c: ID };

class FakeKv implements KvLike {
  store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}

let db: D1Sqlite;
let env: WorkerEnv;
let sent: { url: string; body: Record<string, unknown> }[];
let pending: Promise<unknown>[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  if (sqlite === null) return;
  db = new D1Sqlite(sqlite.DatabaseSync, path.resolve("test", "tools", "palworks-feedback"));
  sent = [];
  pending = [];
  env = { RESEND_API_KEY: "test-key", POSTHOG_PROJECT_TOKEN: "phc_test", GCHAT_WEBHOOK_URL: HOOK, COUNTERS: new FakeKv(), FEEDBACK_DB: db };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function call(body: unknown, pathName = "/v1/feedback/uninstall", ip = "203.0.113.9"): Promise<Response> {
  const request = new Request(`${ORIGIN}${pathName}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body),
  });
  const response = await worker.fetch(request, env, { waitUntil: (promise) => pending.push(promise) });
  await Promise.all(pending);
  return response;
}

const rows = () => db.rows<Record<string, string>>("SELECT * FROM feedback ORDER BY created_at");
const to = (prefix: string) => sent.filter((entry) => entry.url.startsWith(prefix));
const extra = (row: Record<string, string> | undefined) => JSON.parse(row?.extra ?? "{}") as Record<string, string>;

test("answers are checked: a known reason or some words, a real email, a clean context", () => {
  assert.deepEqual(checkUninstall({}), { ok: false, reason: "empty" });
  assert.deepEqual(checkUninstall({ reason: "hacked" }), { ok: false, reason: "reason" });
  assert.deepEqual(checkUninstall({ reason: "slow", email: "not an email" }), { ok: false, reason: "email" });
  const words = checkUninstall({ comment: "  only words  " });
  assert.ok(words.ok && words.value.reason === "other" && words.value.comment === "only words");
  const long = checkUninstall({ reason: "slow", comment: "x".repeat(5000) });
  assert.ok(long.ok && long.value.comment.length === FEEDBACK_LIMITS.comment);
  assert.deepEqual(checkContext({ ...CTX, v: "<script>", c: "not-a-uuid", extra: "dropped" }), { ...CTX, v: "", c: "" });
});

test("short goes to Chat, long or with files goes to email", () => {
  assert.equal(routeNotice({ text: "" }), "chat");
  assert.equal(routeNotice({ text: "x".repeat(FEEDBACK_LIMITS.chatChars) }), "chat");
  assert.equal(routeNotice({ text: "x".repeat(FEEDBACK_LIMITS.chatChars + 1) }), "email");
  assert.equal(routeNotice({ text: "short", attachments: 1 }), "email");
});

test("a Chat line cannot mention anyone, and only a Chat webhook is ever called", () => {
  assert.equal(chatSafe("hi <users/all> there"), "hi ‹users/all> there");
  assert.equal(isChatWebhook(HOOK), true);
  assert.equal(isChatWebhook("https://evil.example/v1/spaces/x"), false);
  const line = chatLine({ reason: "sync_broken", comment: "<users/all> help", email: "a@example.com", ctx: CTX });
  assert.ok(!line.includes("<"));
  assert.match(line, /Sync did not work between browsers/);
  assert.match(line, /1\.3\.0 · chrome · en-GB · installed 8-30 days · used 2-5 days · sync on/);
  assert.match(line, /Reply to: a@example\.com/);
});

test("a short answer is a row, a PostHog event without words, and one Chat line", { skip }, async () => {
  const response = await call({ reason: "sync_broken", comment: "Codes never arrived", email: "me@example.com", ctx: CTX, website: "" });
  assert.equal(response.status, 200);
  const [row] = rows();
  assert.equal(row?.product, "tabspack");
  assert.equal(row?.kind, "uninstall");
  assert.equal(row?.category, "sync_broken");
  assert.equal(row?.message, "Codes never arrived");
  assert.equal(row?.reply_to, "me@example.com");
  assert.deepEqual(extra(row), CTX);
  assert.equal(row?.delivered, "chat");

  const [posthog] = to("https://us.i.posthog.com/");
  const event = (posthog?.body.batch as { event: string; distinct_id: string; properties: Record<string, unknown> }[])[0];
  assert.equal(event?.event, "uninstall_reason");
  assert.equal(event?.distinct_id, ID);
  assert.equal(event?.properties.reason, "sync_broken");
  assert.equal(event?.properties.has_comment, true);
  const text = JSON.stringify(posthog?.body);
  assert.ok(!text.includes("Codes never arrived") && !text.includes("me@example.com"), "no words or email in PostHog");

  const [chat] = to("https://chat.googleapis.com/");
  assert.equal(new URL(chat?.url ?? "").searchParams.get("threadKey"), "tabspack-uninstall");
  assert.equal(to("https://chat.googleapis.com/").length, 1);
  assert.equal(to("https://api.resend.com/").length, 0);
});

test("a long note is an email to support with the reply address, not a Chat line", { skip }, async () => {
  const note = "The restore opened the wrong windows. ".repeat(20);
  assert.equal((await call({ reason: "restore_wrong", comment: note, email: "me@example.com", ctx: CTX })).status, 200);
  assert.equal(to("https://chat.googleapis.com/").length, 0);
  const [mail] = to("https://api.resend.com/");
  assert.equal(mail?.body.to && (mail.body.to as string[])[0], "support@palworks.ai");
  assert.deepEqual(mail?.body.reply_to, ["me@example.com"]);
  assert.match(String(mail?.body.subject), /^\[TabsPack\] Uninstall feedback: Tabs did not come back as expected$/);
  assert.equal(rows()[0]?.delivered, "email");
});

test("without a webhook a short answer is in the database only, and Chat never falls back to email", { skip }, async () => {
  delete env.GCHAT_WEBHOOK_URL;
  await call({ reason: "slow", ctx: CTX });
  assert.equal(to("https://api.resend.com/").length, 0);
  assert.equal(rows()[0]?.delivered, "none");
});

test("Chat has a daily room with one closing line", { skip }, async () => {
  for (let index = 0; index < FEEDBACK_LIMITS.chatPerDay + 3; index += 1) {
    await call({ reason: "testing", ctx: CTX }, undefined, `198.51.100.${index}`);
  }
  const lines = to("https://chat.googleapis.com/").map((entry) => String(entry.body.text));
  assert.equal(lines.length, FEEDBACK_LIMITS.chatPerDay + 1);
  assert.match(lines.at(-1) ?? "", /more answers today are in the feedback table only/);
  assert.equal(rows().length, FEEDBACK_LIMITS.chatPerDay + 3);
});

test("the honeypot is thanked and nothing is kept", { skip }, async () => {
  assert.equal((await call({ reason: "slow", website: "http://spam" })).status, 200);
  assert.equal(rows().length, 0);
  assert.equal(sent.length, 0);
});

test("bad requests are refused and keep nothing", { skip }, async () => {
  assert.equal((await call({ reason: "nope" })).status, 400);
  assert.equal((await call({})).status, 400);
  const form = await worker.fetch(
    new Request(`${ORIGIN}/v1/feedback/uninstall`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "reason=slow" }),
    env,
    { waitUntil: () => undefined },
  );
  assert.equal(form.status, 415);
  assert.equal(rows().length, 0);
});

test("our rows older than a year are deleted on the next answer, and no other product's", { skip }, async () => {
  const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
  const insert = db.db.prepare("INSERT INTO feedback (id, product, kind, created_at, category, delivered) VALUES (?, ?, 'uninstall', ?, 'slow', 'chat')");
  insert.run("ours", "tabspack", old);
  insert.run("theirs", "gmail-tabs", old);
  await call({ reason: "slow", ctx: CTX });
  assert.deepEqual(rows().map((row) => row.id).filter((id) => id === "ours" || id === "theirs"), ["theirs"]);
  assert.equal(rows().filter((row) => row.product === "tabspack").length, 1);
});

test("a short answer Chat refuses is kept and never becomes an email", { skip }, async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    return new Response("{}", { status: String(input).startsWith("https://chat.googleapis.com/") ? 500 : 200 });
  }) as typeof fetch;
  assert.equal((await call({ reason: "slow", ctx: CTX })).status, 200);
  assert.equal(to("https://api.resend.com/").length, 0);
  assert.equal(rows()[0]?.delivered, "none");
});

test("the page opening is counted only with a usage id", { skip }, async () => {
  assert.equal((await call({ ctx: { ...CTX, c: "" } }, "/v1/feedback/uninstall/opened")).status, 204);
  assert.equal(sent.length, 0);
  assert.equal((await call({ ctx: CTX }, "/v1/feedback/uninstall/opened")).status, 204);
  const event = (to("https://us.i.posthog.com/")[0]?.body.batch as { event: string; distinct_id: string }[])[0];
  assert.equal(event?.event, "uninstall_page_opened");
  assert.equal(event?.distinct_id, ID);
  assert.equal(rows().length, 0);
});

test("the page offers exactly the reasons the relay knows", async () => {
  const html = await readFile(path.resolve("website", "uninstall", "index.html"), "utf8");
  const offered = [...html.matchAll(/name="reason" value="([a-z_]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(offered, Object.keys(UNINSTALL_REASONS).sort());
});

test("with D1 down nothing is told and the answer is refused, so no cap can be passed", { skip }, async () => {
  env.FEEDBACK_DB = {
    prepare() {
      throw new TypeError("D1 down");
    },
  } as unknown as WorkerEnv["FEEDBACK_DB"];
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await call({ reason: "slow", comment: "short", ctx: CTX }, "/v1/feedback/uninstall", `203.0.113.${20 + i}`)).status, 429);
  }
  assert.equal(to("https://chat.googleapis.com/").length, 0);
  assert.equal(to("https://api.resend.com/").length, 0);
});

test("answers arriving together share the Chat room exactly: the 51st is the closing line, the 52nd is quiet", { skip }, async () => {
  const insert = db.db.prepare("INSERT INTO feedback (id, product, kind, created_at, category, delivered) VALUES (?, 'tabspack', 'uninstall', ?, 'slow', 'chat')");
  for (let i = 0; i < FEEDBACK_LIMITS.chatPerDay - 1; i += 1) insert.run(`seed-${i}`, new Date().toISOString());
  const answers = await Promise.all(
    [0, 1, 2].map((i) => call({ reason: "slow", comment: `n${i}`, ctx: CTX }, "/v1/feedback/uninstall", `203.0.113.${40 + i}`)),
  );
  assert.ok(answers.every((r) => r.status === 200));
  const chat = to("https://chat.googleapis.com/").map((entry) => String(entry.body.text));
  assert.equal(chat.length, 2, "the 50th and the closing line, never a third");
  assert.equal(chat.filter((t) => /room of 50 a day is used/.test(t)).length, 1);
  const ours = rows().filter((row) => !String(row.id).startsWith("seed-"));
  assert.deepEqual(ours.map((row) => row.delivered).sort(), ["chat", "chat", "none"]);
});
