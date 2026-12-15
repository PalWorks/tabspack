// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-727. The popup's sync status line, decided without a browser.
 *
 * What it protects: the line never claims "Synced" while the list is being
 * fetched, while offline or after an error; offline keeps the time of the
 * last list it has; the time is the later of the last fetch and the last
 * upload; signed out, joining and paused each say so; the account's letter is
 * the email's first letter or digit.
 *
 * What green does not prove: how the popup looks, which `npm run smoke` checks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { hubLine, initialOf, worthListing, type HubInput } from "../../src/ui/popup/hub-model.js";

const base: HubInput = { status: "ready", refreshing: false, error: null, fetchedAt: 1_000, lastUploadAt: 2_000, devices: 4 };

test("signed out, joining and paused say so, whatever the cache holds", () => {
  assert.deepEqual(hubLine({ ...base, status: "signed_out" }), { kind: "off", dot: "off" });
  assert.deepEqual(hubLine({ ...base, status: "needs_key", refreshing: true }), { kind: "joining", dot: "busy" });
  assert.deepEqual(hubLine({ ...base, status: "no_permission" }), { kind: "paused", dot: "warn" });
});

test("while the list is fetched it says syncing, not synced", () => {
  assert.deepEqual(hubLine({ ...base, refreshing: true }), { kind: "syncing", dot: "busy", devices: 4 });
});

test("synced carries the later of the last fetch and the last upload, and the device count", () => {
  assert.deepEqual(hubLine(base), { kind: "synced", dot: "ok", at: 2_000, devices: 4 });
  assert.deepEqual(hubLine({ ...base, lastUploadAt: null }), { kind: "synced", dot: "ok", at: 1_000, devices: 4 });
  assert.deepEqual(hubLine({ ...base, fetchedAt: null, lastUploadAt: null }), { kind: "synced", dot: "ok", at: null, devices: 4 });
});

test("offline keeps the time of what it shows; any other error is a problem", () => {
  assert.deepEqual(hubLine({ ...base, error: "offline" }), { kind: "offline", dot: "off", at: 2_000 });
  assert.deepEqual(hubLine({ ...base, error: "server" }), { kind: "problem", dot: "warn" });
  assert.deepEqual(hubLine({ ...base, error: "key_mismatch" }), { kind: "problem", dot: "warn" });
});

test("the account's letter is the email's first letter or digit", () => {
  assert.equal(initialOf("palani@example.com"), "P");
  assert.equal(initialOf("_9lives@example.com"), "9");
  assert.equal(initialOf("élodie@example.com"), "É");
  assert.equal(initialOf(""), "?");
});

test("the popup lists only pages this browser can open", () => {
  for (const url of ["https://example.com/", "http://localhost:3000/", "file:///home/me/notes.html"]) assert.equal(worthListing(url), true, url);
  for (const url of ["about:blank", "ABOUT:BLANK", "chrome://newtab/", "chrome-extension://abc/manager.html", "edge://settings", "about:config", ""]) {
    assert.equal(worthListing(url), false, url);
  }
});
