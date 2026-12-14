// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-715. The one network request TabsPack can make.
 *
 * Two things are being protected here, and they are different. The first is
 * the promise: exactly four fields leave, they are the message the user read,
 * and nothing is added on the way out. The second is the fallback: every way
 * this can fail has to end in an outcome the interface can act on, because the
 * mail client route is what catches all of them and a message must never be
 * lost to a bad connection. ADR-039.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RELAY_ENDPOINT,
  RELAY_ORIGIN,
  RELAY_PERMISSION,
  RELAY_TIMEOUT_MAX_MS,
  RELAY_TIMEOUT_MS,
  clipboardText,
  relayBody,
  relayTimeoutFor,
  sendSupport,
  sendViaRelay,
  type RelayPayload,
  type SupportRequest,
} from "../../src/core/relay.js";
import { MIN_MESSAGE_LENGTH, SUBJECT_MAX, SUBJECT_PREFIX, SUPPORT_ADDRESS } from "../../src/core/support.js";
import * as worker from "../../server/support-worker/worker.js";
import { createFakeAdapter, type FakeAdapter } from "../tools/fake-adapter.js";

const payload: RelayPayload = {
  subject: "TabsPack 0.0.3: Something is broken",
  body: "The preview did not appear after I chose a file.\n",
  replyTo: "  someone@example.com  ",
};

/** A fetch that records what it was given and answers like the worker does. */
function stub(status: number, body: unknown = { ok: status < 400 }) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { fetch, seen };
}

test("exactly four fields leave, and the honeypot is one of them", () => {
  const body = relayBody(payload);
  assert.deepEqual(Object.keys(body).sort(), ["body", "replyTo", "subject", "website"]);
  assert.equal(body.website, "");
  assert.equal(body.subject, payload.subject);
  assert.equal(body.body, payload.body);
});

test("the reply address is trimmed, because a mail header with spaces is not one", () => {
  assert.equal(relayBody(payload).replyTo, "someone@example.com");
  assert.equal(relayBody({ ...payload, replyTo: "" }).replyTo, "");
});

test("the endpoint is on the origin the manifest asks permission for", () => {
  assert.ok(RELAY_ENDPOINT.startsWith(`${RELAY_ORIGIN}/`));
  assert.equal(RELAY_PERMISSION, `${RELAY_ORIGIN}/*`);
  assert.ok(RELAY_ORIGIN.startsWith("https://"), "a support message never travels in the clear");
});

test("the request is a preflighted JSON POST that carries no identity", async () => {
  const { fetch, seen } = stub(200);
  await sendViaRelay(payload, { fetch });

  assert.equal(seen.length, 1);
  const call = seen[0];
  assert.ok(call);
  assert.equal(call.url, RELAY_ENDPOINT);
  assert.equal(call.init.method, "POST");
  // JSON rather than a form body is what forces a preflight, which is what
  // keeps a drive-by form on some other page from reaching the endpoint.
  assert.equal((call.init.headers as Record<string, string>)["content-type"], "application/json");
  assert.equal(call.init.credentials, "omit");
  assert.equal(call.init.referrerPolicy, "no-referrer");
  assert.deepEqual(JSON.parse(String(call.init.body)), relayBody(payload));
});

test("nothing about the tabs can reach the wire, because nothing about them is in scope", () => {
  const wire = JSON.stringify(relayBody(payload));
  for (const leak of ["http://", "tab", "window", "favicon", "snapshot"]) {
    if (leak === "tab") continue; // the word appears in the product's own name
    assert.ok(!wire.toLowerCase().includes(leak), `${leak} must not be in the payload`);
  }
});

test("200 is sent", async () => {
  assert.equal(await sendViaRelay(payload, { fetch: stub(200).fetch }), "sent");
});

test("a cap or an unconfigured worker is busy, which is temporary and says so", async () => {
  assert.equal(await sendViaRelay(payload, { fetch: stub(429).fetch }), "busy");
  assert.equal(await sendViaRelay(payload, { fetch: stub(503).fetch }), "busy");
});

test("anything else it answers is a refusal", async () => {
  assert.equal(await sendViaRelay(payload, { fetch: stub(400).fetch }), "refused");
  assert.equal(await sendViaRelay(payload, { fetch: stub(502).fetch }), "refused");
});

/*
 * The host first chosen for this was already answering, for somebody else's
 * product. A parked domain, a captive portal and a corporate proxy all do the
 * same thing. Saying "sent" for any of them loses the message and tells the
 * user it arrived, which is the worst outcome available here.
 */
test("a 200 from something that is not the relay is a refusal, not a send", async () => {
  assert.equal(await sendViaRelay(payload, { fetch: stub(200, "<!doctype html><title>Almost</title>").fetch }), "refused");
  assert.equal(await sendViaRelay(payload, { fetch: stub(200, { ok: false }).fetch }), "refused");
  assert.equal(await sendViaRelay(payload, { fetch: stub(200, { delivered: true }).fetch }), "refused");
  assert.equal(await sendViaRelay(payload, { fetch: stub(200, {}).fetch }), "refused");
});

test("only the worker's own acknowledgement counts as sent", async () => {
  assert.equal(await sendViaRelay(payload, { fetch: stub(200, { ok: true }).fetch }), "sent");
});

test("offline, blocked or DNS gone is unreachable, never a throw", async () => {
  const fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  assert.equal(await sendViaRelay(payload, { fetch }), "unreachable");
});

test("a relay that never answers is unreachable, and does not hold the button forever", async () => {
  const started = Date.now();
  const fetch = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  assert.equal(await sendViaRelay(payload, { fetch, timeoutMs: 30 }), "unreachable");
  assert.ok(Date.now() - started < 2_000, "the timeout has to fire, not the test runner");
});

/* T-725: the new payload, and the one call the Support page makes ----------- */

const PNG_HEAD = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
const SVG = Uint8Array.from('<svg xmlns="http://www.w3.org/2000/svg"/>', (char) => char.charCodeAt(0));

test("T-725: the new payload marks itself, and carries attachments as mime and base64 only", () => {
  const body = relayBody({ ...payload, attachments: [{ mime: "image/png", data: "iVBORw0KGgo=" }] });
  assert.deepEqual(Object.keys(body).sort(), ["attachments", "body", "replyTo", "subject", "v", "website"]);
  assert.equal(body.v, 2);
  assert.deepEqual(body.attachments, [{ mime: "image/png", data: "iVBORw0KGgo=" }]);
  // Without the field it is the 1.3 shape exactly, which the relay still takes.
  assert.equal("v" in relayBody(payload), false);
});

test("T-725: the timeout grows with the payload, from the old base to a cap", () => {
  assert.equal(relayTimeoutFor(0), RELAY_TIMEOUT_MS);
  assert.ok(relayTimeoutFor(1024 * 1024) > RELAY_TIMEOUT_MS);
  assert.ok(relayTimeoutFor(10 * 1024 * 1024) > relayTimeoutFor(1024 * 1024));
  assert.equal(relayTimeoutFor(36 * 1024 * 1024), RELAY_TIMEOUT_MAX_MS);
  assert.ok(RELAY_TIMEOUT_MAX_MS <= 5 * 60_000, "a dead connection gives up in minutes");
});

test("T-725: the client's limits agree with the relay's", () => {
  assert.equal(MIN_MESSAGE_LENGTH, worker.MIN_BODY);
  assert.equal(SUBJECT_PREFIX, worker.SUBJECT_PREFIX);
  assert.ok(SUBJECT_PREFIX.length + 1 + SUBJECT_MAX <= worker.MAX_SUBJECT, "a full subject is never cut by the relay");
});

const request: SupportRequest = {
  subject: "Import stops half way",
  message: "The import stopped after the second window.",
  email: " someone@example.com ",
  includeDiagnostics: true,
  attachments: [{ name: "screenshot.jpg", mime: "image/jpeg", bytes: PNG_HEAD }],
};

function adapterFor(grant: boolean): FakeAdapter {
  return createFakeAdapter({ windows: [], groups: [], grantOrigins: grant, platform: { extensionVersion: "1.4.0" } });
}

test("sendSupport: an invalid draft asks for nothing and sends nothing, and names what to fix", async () => {
  const adapter = adapterFor(true);
  const { fetch, seen } = stub(200);
  const result = await sendSupport(
    adapter,
    { ...request, subject: " ", email: "nope", attachments: [{ name: "logo.png", bytes: SVG }] },
    { fetch },
  );
  assert.equal(result.outcome, "invalid");
  if (result.outcome !== "invalid") return;
  assert.deepEqual(result.problems, ["subject", "email", "attachments"]);
  assert.deepEqual(result.attachments, [{ name: "logo.png", ok: false, reason: "type" }]);
  assert.deepEqual(adapter.originsAsked, []);
  assert.equal(seen.length, 0);
});

test("sendSupport: the permission is asked before the first await, so it stays inside the click", async () => {
  const adapter = adapterFor(true);
  const pending = sendSupport(adapter, request, { fetch: stub(200).fetch });
  assert.deepEqual(adapter.originsAsked, [RELAY_PERMISSION], "asked synchronously");
  await pending;
});

test("sendSupport: the data consent names what this message carries", async () => {
  const withDiagnostics = adapterFor(true);
  await sendSupport(withDiagnostics, request, { fetch: stub(200).fetch });
  assert.deepEqual(withDiagnostics.dataCollectionAsked, ["personalCommunications", "personallyIdentifyingInfo", "technicalAndInteraction"]);
  const without = adapterFor(true);
  await sendSupport(without, { ...request, includeDiagnostics: false }, { fetch: stub(200).fetch });
  assert.deepEqual(without.dataCollectionAsked, ["personalCommunications", "personallyIdentifyingInfo"]);
});

test("sendSupport: sent by the relay, with the sniffed type and the bytes in base64", async () => {
  const adapter = adapterFor(true);
  const { fetch, seen } = stub(200);
  assert.deepEqual(await sendSupport(adapter, request, { fetch }), { outcome: "sent" });
  const wire = JSON.parse(String(seen[0]?.init.body)) as Record<string, unknown>;
  assert.equal(wire.v, 2);
  assert.equal(wire.subject, "[TabsPack] Import stops half way");
  assert.equal(wire.replyTo, "someone@example.com");
  assert.deepEqual(wire.attachments, [{ mime: "image/png", data: Buffer.from(PNG_HEAD).toString("base64") }]);
  assert.match(String(wire.body), /^The import stopped after the second window\./);
  assert.match(String(wire.body), /TabsPack 1\.4\.0/, "diagnostics travel when ticked");
  assert.deepEqual(adapter.opened, [], "no mail client was opened");
});

test("sendSupport: declined permission falls back to the mail client, and says the files were left out", async () => {
  const adapter = adapterFor(false);
  const { fetch, seen } = stub(200);
  const result = await sendSupport(adapter, request, { fetch });
  assert.deepEqual(result, { outcome: "mail_client", why: "denied", attachmentsLeftOut: 1 });
  assert.equal(seen.length, 0);
  assert.ok(adapter.opened[0]?.startsWith(`mailto:${encodeURIComponent(SUPPORT_ADDRESS)}?`));
});

test("sendSupport: busy, refused and unreachable each fall back with their reason", async () => {
  const offline = async () => {
    throw new TypeError("Failed to fetch");
  };
  const cases = [
    { fetch: stub(429).fetch, why: "busy" },
    { fetch: stub(413).fetch, why: "refused" },
    { fetch: offline, why: "unreachable" },
  ] as const;
  for (const { fetch, why } of cases) {
    const result = await sendSupport(adapterFor(true), { ...request, attachments: [] }, { fetch });
    assert.deepEqual(result, { outcome: "mail_client", why, attachmentsLeftOut: 0 }, why);
  }
});

test("sendSupport: a message too long for mailto goes to the clipboard, addressed", async () => {
  const adapter = adapterFor(false);
  const result = await sendSupport(adapter, { ...request, message: "x".repeat(4000) }, { fetch: stub(200).fetch });
  assert.deepEqual(result, { outcome: "clipboard", why: "denied", because: "too_long", attachmentsLeftOut: 1 });
  assert.equal(adapter.opened.length, 0);
  assert.ok(adapter.copied[0]?.startsWith(`To: ${SUPPORT_ADDRESS}\nSubject: [TabsPack] Import stops half way\n\n`));
});

test("sendSupport: no mail client means the clipboard; no clipboard either means failed, never a throw", async () => {
  const adapter = adapterFor(false);
  adapter.openExternal = async () => {
    throw new Error("no handler");
  };
  assert.deepEqual(await sendSupport(adapter, request, { fetch: stub(200).fetch }), {
    outcome: "clipboard",
    why: "denied",
    because: "no_mail_app",
    attachmentsLeftOut: 1,
  });
  adapter.copyText = async () => {
    throw new Error("clipboard blocked");
  };
  assert.deepEqual(await sendSupport(adapter, request, { fetch: stub(200).fetch }), { outcome: "failed", why: "denied" });
});

test("sendSupport: a permission request that throws is a refusal, not a crash", async () => {
  const adapter = adapterFor(true);
  adapter.requestOrigins = async () => {
    throw new Error("not supported");
  };
  const result = await sendSupport(adapter, request, { fetch: stub(200).fetch });
  assert.equal(result.outcome, "mail_client");
});

test("the clipboard text is addressed and carries the subject", () => {
  assert.equal(clipboardText({ subject: "S", body: "B\n", diagnostics: [] }), `To: ${SUPPORT_ADDRESS}\nSubject: S\n\nB\n`);
});
