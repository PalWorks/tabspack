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
import worker, { type KvLike, type WorkerEnv } from "../../server/support-worker/worker.js";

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
  assert.equal(mail?.body.subject, good.subject);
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
