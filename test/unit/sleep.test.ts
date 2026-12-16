// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SLEEP_CAP,
  checkPeriodMinutes,
  compileSiteList,
  dueCount,
  heldByFloor,
  idleMs,
  isResume,
  minutesUntilSleep,
  pickSleepers,
  tabToShowInstead,
  whyAwake,
  wildcardMatch,
  type SleepContext,
  type SleepTab,
} from "../../src/core/sleep.js";
import { DEFAULT_SETTINGS, mergeSettings } from "../../src/core/settings.js";

const MIN = 60_000;
const NOW = 1_800_000_000_000;

function tabOf(id: number, overrides: Partial<SleepTab> = {}): SleepTab {
  return {
    id,
    windowId: 1,
    url: `https://example.com/${id}`,
    pinned: false,
    active: false,
    audible: false,
    discarded: false,
    autoDiscardable: true,
    lastAccessed: NOW - 120 * MIN,
    ...overrides,
  };
}

function ctxOf(overrides: Partial<SleepContext> = {}, settings: Partial<SleepContext["settings"]> = {}): SleepContext {
  const merged = { sleepAfterMinutes: 60, sleepKeepAwake: 0, sleepSkipPinned: true, sleepNeverSites: "", ...settings };
  return {
    settings: merged,
    neverSite: compileSiteList(merged.sleepNeverSites),
    now: NOW,
    resumedAt: 0,
    leftAt: {},
    firstSeen: {},
    keepAwake: new Set(),
    ...overrides,
  };
}

test("auto sleep is off by default on every install, and an hour is the default timeout", () => {
  assert.equal(DEFAULT_SETTINGS.sleepEnabled, false);
  assert.equal(DEFAULT_SETTINGS.sleepAfterMinutes, 60);
  assert.equal(DEFAULT_SETTINGS.sleepSkipPinned, true);
  assert.equal(mergeSettings({ sleepAfterMinutes: 0 }).sleepAfterMinutes, 60, "out of range falls back");
  assert.equal(mergeSettings({ sleepAfterMinutes: 10080 }).sleepAfterMinutes, 10080);
});

test("an idle background tab may sleep; reasons come in the documented order", () => {
  const ctx = ctxOf();
  assert.equal(whyAwake(tabOf(1), ctx, "auto"), null);
  assert.equal(whyAwake(tabOf(1, { url: "" }), ctx, "auto"), "unsettled");
  assert.equal(whyAwake(tabOf(1, { url: "chrome://settings" }), ctx, "auto"), "special");
  assert.equal(whyAwake(tabOf(1, { url: "about:blank" }), ctx, "auto"), "special");
  assert.equal(whyAwake(tabOf(1, { discarded: true }), ctx, "auto"), "asleep");
  assert.equal(whyAwake(tabOf(1, { active: true, pinned: true }), ctx, "auto"), "active");
  assert.equal(whyAwake(tabOf(1, { pinned: true, audible: true }), ctx, "auto"), "pinned");
  assert.equal(whyAwake(tabOf(1, { audible: true, autoDiscardable: false }), ctx, "auto"), "audible");
  assert.equal(whyAwake(tabOf(1, { autoDiscardable: false }), ctx, "auto"), "keepAwake");
  assert.equal(whyAwake(tabOf(1), { ...ctx, keepAwake: new Set([1]) }, "auto"), "keepAwake");
  assert.equal(whyAwake(tabOf(1, { lastAccessed: NOW - 5 * MIN }), ctx, "auto"), "recent");
  assert.equal(whyAwake(tabOf(1, { url: "file:///tmp/a.html" }), ctx, "auto"), null, "file pages may sleep");
});

test("pinned tabs sleep automatically only when the setting allows it", () => {
  assert.equal(whyAwake(tabOf(1, { pinned: true }), ctxOf({}, { sleepSkipPinned: false }), "auto"), null);
});

test("bulk skips only the timer; single also skips pinned, never-sleep, keep awake and sound", () => {
  const ctx = ctxOf({}, { sleepNeverSites: "example.com" });
  const recent = tabOf(1, { lastAccessed: NOW - MIN, url: "https://other.test/" });
  assert.equal(whyAwake(recent, ctx, "bulk"), null);
  for (const tab of [tabOf(2, { pinned: true }), tabOf(3, { audible: true }), tabOf(4, { autoDiscardable: false }), tabOf(5)]) {
    assert.notEqual(whyAwake(tab, ctx, "bulk"), null, `bulk keeps tab ${tab.id} awake`);
    assert.equal(whyAwake(tab, ctx, "single"), null, `single sleeps tab ${tab.id}`);
  }
  assert.equal(whyAwake(tabOf(6, { active: true }), ctx, "single"), "active", "no strength sleeps the tab in front");
  assert.equal(whyAwake(tabOf(7, { url: "chrome://x" }), ctx, "single"), "special");
});

test("a tab read for two hours does not sleep the moment the person leaves it", () => {
  // lastAccessed is when the tab became active, measured on all three engines.
  const tab = tabOf(1, { lastAccessed: NOW - 120 * MIN });
  const ctx = ctxOf({ leftAt: { "1": NOW - 2 * MIN } });
  assert.equal(whyAwake(tab, ctx, "auto"), "recent");
  assert.equal(minutesUntilSleep(tab, ctx), 58);
  assert.equal(whyAwake(tab, { ...ctx, now: NOW + 59 * MIN }, "auto"), null);
});

test("time before a resume never counts as unused", () => {
  const tab = tabOf(1, { lastAccessed: NOW - 600 * MIN });
  const ctx = ctxOf({ resumedAt: NOW - 10 * MIN });
  assert.equal(idleMs(tab, ctx), 10 * MIN);
  assert.equal(whyAwake(tab, ctx, "auto"), "recent");
});

test("a tab with no lastAccessed is treated as used when first seen, never as idle since 1970", () => {
  const tab = tabOf(1, { lastAccessed: null });
  assert.equal(idleMs(tab, ctxOf()), 0);
  assert.equal(idleMs(tab, ctxOf({ firstSeen: { "1": NOW - 90 * MIN } })), 90 * MIN);
});

test("restart and system sleep are detected without the idle permission", () => {
  assert.equal(isResume(null, NOW, 5), true, "storage.session emptied is a restart");
  assert.equal(isResume(NOW - 5 * MIN, NOW, 5), false);
  assert.equal(isResume(NOW - 11 * MIN, NOW, 5), true);
  // Alarms late at 2.5 times a one-minute period must not keep resetting the clock.
  assert.equal(isResume(NOW - 2.5 * MIN, NOW, 1), false);
  assert.equal(isResume(NOW - 9 * MIN, NOW, 1), false);
});

test("the check period is a sixth of the timeout, between one and five minutes", () => {
  assert.equal(checkPeriodMinutes(1), 1);
  assert.equal(checkPeriodMinutes(15), 3);
  assert.equal(checkPeriodMinutes(60), 5);
  assert.equal(checkPeriodMinutes(10080), 5);
});

test("at most twenty tabs sleep in one check, oldest first", () => {
  const tabs = Array.from({ length: 50 }, (_, i) => tabOf(i + 1, { lastAccessed: NOW - (200 + i) * MIN }));
  const picked = pickSleepers(tabs, ctxOf());
  assert.equal(picked.length, SLEEP_CAP);
  assert.equal(picked[0]!.id, 50, "the longest unused first");
  assert.equal(dueCount(tabs, ctxOf()), 50);
});

test("keep N awake counts protected tabs, never chooses them, and works per window", () => {
  const tabs = [
    tabOf(1, { pinned: true }),
    tabOf(2, { audible: true }),
    tabOf(3, { lastAccessed: NOW - 300 * MIN }),
    tabOf(4, { lastAccessed: NOW - 200 * MIN }),
    tabOf(5, { discarded: true }),
    tabOf(6, { windowId: 2, lastAccessed: NOW - 500 * MIN }),
  ];
  const ctx = ctxOf({}, { sleepKeepAwake: 3 });
  // Window 1 has four awake tabs (1 to 4), so one may sleep: the oldest candidate.
  assert.deepEqual(pickSleepers(tabs, ctx).map((t) => t.id), [3]);
  assert.equal(heldByFloor(tabs[3]!, tabs, ctx), true);
  assert.equal(heldByFloor(tabs[2]!, tabs, ctx), false);
});

test("never-sleep list: a bare site covers its pages and subdomains; other lines are address patterns", () => {
  const match = compileSiteList("# work\nexample.com\nhttps://mail.test/inbox/*\n\n");
  assert.equal(match("https://example.com/x"), true);
  assert.equal(match("https://docs.example.com/a?b"), true);
  assert.equal(match("https://notexample.com/"), false);
  assert.equal(match("https://mail.test/inbox/1"), true);
  assert.equal(match("https://mail.test/sent/1"), false);
  assert.equal(compileSiteList("")("https://example.com/"), false);
});

test("never-sleep patterns are matched without backtracking, so a hostile line cannot stall a check", () => {
  const line = `${"*a".repeat(90)}b`;
  const match = compileSiteList(line);
  const started = Date.now();
  match(`https://x.test/${"a".repeat(180)}`);
  assert.ok(Date.now() - started < 200);
  assert.equal(wildcardMatch("https://*.test/*", "https://a.test/b"), true);
  assert.equal(wildcardMatch("a*b*c", "axxbyyc"), true);
  assert.equal(wildcardMatch("a*b*c", "axxbyy"), false);
});

test("Sleep this tab shows a used, awake tab instead and wakes an asleep one only as a last resort", () => {
  const ctx = ctxOf();
  const current = { ...tabOf(1, { active: true }), index: 0 };
  const asleepRecent = { ...tabOf(2, { discarded: true, lastAccessed: NOW - MIN }), index: 1 };
  const awakeOld = { ...tabOf(3, { lastAccessed: NOW - 300 * MIN }), index: 2 };
  assert.equal(tabToShowInstead(current, [current, asleepRecent, awakeOld], ctx), 3);
  assert.equal(tabToShowInstead(current, [current, asleepRecent], ctx), 2);
  assert.equal(tabToShowInstead(current, [current], ctx), null);
});
