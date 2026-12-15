// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-729, ADR-064. The address the browser opens when TabsPack is removed: only
 * buckets and checked values, the usage id only while counts are on, and the
 * day counts kept locally.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYTICS_KEY, setAnalytics } from "../../src/core/analytics.js";
import {
  UNINSTALL_PAGE,
  UNINSTALL_URL_MAX,
  USAGE_KEY,
  affectsUninstallUrl,
  noteInstall,
  noteUse,
  refreshUninstallUrl,
  sinceBucket,
  uninstallUrl,
  useBucket,
} from "../../src/core/uninstall.js";
import { DAY_BUCKETS as WORKER_DAYS, USE_BUCKETS as WORKER_USES } from "../../server/support-worker/worker.js";
import { DAY_BUCKETS, USE_BUCKETS } from "../../src/core/uninstall.js";
import { createFakeAdapter, type FakeState } from "../tools/fake-adapter.js";

const adapterWith = (state: Partial<FakeState> = {}) => createFakeAdapter({ windows: [], groups: [], ...state });
const NOW = new Date("2026-12-15T12:00:00Z");
const ID = "0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";

test("days since install and days used are sent as buckets", () => {
  assert.deepEqual(
    ["2026-12-15", "2026-12-14", "2026-12-08", "2026-11-15", "2026-09-16", "2026-01-01", undefined, "garbage", "2027-01-01"].map((day) => sinceBucket(day, NOW)),
    ["0", "1", "2-7", "8-30", "31-90", "90+", "unknown", "unknown", "unknown"],
  );
  assert.deepEqual([undefined, 0, 1, 2, 5, 6, 20, 21, 100, 101, -4, Number.NaN].map(useBucket), ["0", "0", "1", "2-5", "2-5", "6-20", "6-20", "21-100", "21-100", "100+", "0", "0"]);
});

test("the page and the relay agree on the buckets", () => {
  assert.deepEqual([...DAY_BUCKETS], WORKER_DAYS);
  assert.deepEqual([...USE_BUCKETS], WORKER_USES);
});

test("the address carries checked values only, and the usage id only when given", () => {
  const base = { version: "1.3.0", browser: "Chrome", locale: "en_GB", usage: { installed: "2026-12-10", days: 3 }, sync: true, now: NOW };
  const url = new URL(uninstallUrl({ ...base, analyticsId: ID }));
  assert.equal(`${url.origin}${url.pathname}`, UNINSTALL_PAGE);
  assert.deepEqual(Object.fromEntries(url.searchParams), { v: "1.3.0", b: "chrome", l: "en-GB", d: "2-7", a: "2-5", s: "on", c: ID });
  const off = new URL(uninstallUrl({ ...base, sync: false, analyticsId: "" }));
  assert.equal(off.searchParams.has("c"), false);
  assert.equal(off.searchParams.get("s"), "off");
  // Anything not shaped right is replaced, never passed through.
  const odd = new URL(uninstallUrl({ ...base, version: "<b>", locale: "x y", analyticsId: "not-an-id" }));
  assert.equal(odd.searchParams.get("v"), "0.0.0");
  assert.equal(odd.searchParams.get("l"), "other");
  assert.equal(odd.searchParams.has("c"), false);
  assert.ok(uninstallUrl({ ...base, analyticsId: ID }).length <= UNINSTALL_URL_MAX);
});

test("the install day is noted once and a day of use is counted once", async () => {
  const adapter = adapterWith();
  await noteInstall(adapter, NOW);
  await noteInstall(adapter, new Date("2026-12-20T00:00:00Z"));
  await noteUse(adapter, NOW);
  await noteUse(adapter, new Date("2026-12-15T23:00:00Z"));
  await noteUse(adapter, new Date("2026-12-16T01:00:00Z"));
  assert.deepEqual((await adapter.storageGetAll())[USAGE_KEY], { installed: "2026-12-15", days: 2, last: "2026-12-16" });
});

test("the browser is given the address, with the usage id only while counts are on", async () => {
  const adapter = adapterWith({ platform: { extensionVersion: "1.3.0", browser: "Firefox" }, locale: "de" });
  await setAnalytics(adapter, true);
  const id = ((await adapter.storageGetAll())[ANALYTICS_KEY] as { id: string }).id;
  await refreshUninstallUrl(adapter, async () => false, NOW);
  const on = new URL(adapter.state.uninstallUrl ?? "");
  assert.equal(on.searchParams.get("c"), id);
  assert.equal(on.searchParams.get("b"), "firefox");
  assert.equal(on.searchParams.get("d"), "unknown");
  await setAnalytics(adapter, false);
  await refreshUninstallUrl(adapter, async () => true, NOW);
  const off = new URL(adapter.state.uninstallUrl ?? "");
  assert.equal(off.searchParams.has("c"), false);
  assert.equal(off.searchParams.get("s"), "on");
});

test("only the keys that can change the address set it again", () => {
  const sync = ["syncState", "syncToken"];
  assert.equal(affectsUninstallUrl([USAGE_KEY], sync), true);
  assert.equal(affectsUninstallUrl([ANALYTICS_KEY], sync), true);
  assert.equal(affectsUninstallUrl(["syncToken"], sync), true);
  assert.equal(affectsUninstallUrl(["settings", "syncCache"], sync), false);
});
