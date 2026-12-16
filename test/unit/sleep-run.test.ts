// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter, tab, window_, type FakeAdapter } from "../tools/fake-adapter.js";
import {
  ALARM_SLEEP,
  noteActivated,
  pauseSleep,
  reconcileSleep,
  runSleepCheck,
  sleepScope,
  sleepThisTab,
  toggleKeepAwake,
  neverSleepSite,
} from "../../src/core/sleep-run.js";
import { loadSettings, saveSettings } from "../../src/core/settings.js";

const MIN = 60_000;
const NOW = 1_800_000_000_000;

function browserOf(tabs: ReturnType<typeof tab>[], capabilities = {}): FakeAdapter {
  return createFakeAdapter({ windows: [window_({ id: 1, focused: true, tabs })], groups: [], capabilities });
}

function oldTab(id: number, index: number, extra = {}): ReturnType<typeof tab> {
  return tab({ id, index, windowId: 1, url: `https://example.com/${id}`, lastAccessed: NOW - 300 * MIN, ...extra });
}

async function turnOn(adapter: FakeAdapter, extra = {}): Promise<void> {
  await saveSettings(adapter, { sleepEnabled: true, sleepAfterMinutes: 60, ...extra });
}

/** Runs the check every five minutes from one time to another, as the alarm would. */
async function tick(adapter: FakeAdapter, fromMin: number, toMin: number): Promise<void> {
  for (let t = fromMin; t <= toMin; t += 5) await runSleepCheck(adapter, NOW + t * MIN);
}

function asleep(adapter: FakeAdapter): string[] {
  return (adapter.state.windows[0]!.tabs ?? []).filter((t) => t.discarded).map((t) => t.url ?? "");
}

test("off by default: no alarm, and a check does nothing", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1)]);
  await reconcileSleep(adapter, NOW);
  assert.equal(adapter.alarms.has(ALARM_SLEEP), false);
  assert.equal(await runSleepCheck(adapter, NOW), "auto sleep: off");
  assert.deepEqual(asleep(adapter), []);
});

test("turning it on starts the clock, so old tabs wait a full timeout before the first sleep", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1), oldTab(3, 2)]);
  await turnOn(adapter);
  await reconcileSleep(adapter, NOW);
  assert.deepEqual(adapter.alarms.get(ALARM_SLEEP), { delayInMinutes: 5, periodInMinutes: 5 });
  await runSleepCheck(adapter, NOW + 5 * MIN);
  assert.deepEqual(asleep(adapter), [], "nothing sleeps straight after turning on");
  for (let t = 10; t <= 65; t += 5) await runSleepCheck(adapter, NOW + t * MIN);
  assert.deepEqual(asleep(adapter).sort(), ["https://example.com/2", "https://example.com/3"]);
});

test("a browser restart, seen as an empty session store, restarts the clock", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1)]);
  await turnOn(adapter);
  await reconcileSleep(adapter, NOW - 200 * MIN);
  for (const key of Object.keys(adapter.sessionStore)) delete adapter.sessionStore[key];
  await runSleepCheck(adapter, NOW);
  assert.deepEqual(asleep(adapter), []);
  await tick(adapter, 5, 65);
  assert.deepEqual(asleep(adapter), ["https://example.com/2"]);
});

test("a laptop closed for hours does not count as unused time", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1, { lastAccessed: NOW - 30 * MIN })]);
  await turnOn(adapter);
  await reconcileSleep(adapter, NOW - 120 * MIN);
  await runSleepCheck(adapter, NOW - 40 * MIN);
  // Four hours of nothing, then a check: the gap is not unused time.
  await runSleepCheck(adapter, NOW + 240 * MIN);
  assert.deepEqual(asleep(adapter), []);
});

test("a tab read for hours sleeps only a full timeout after the person leaves it", async () => {
  const adapter = browserOf([oldTab(1, 0, { pinned: true }), oldTab(2, 1, { active: true, lastAccessed: NOW - 300 * MIN })]);
  await turnOn(adapter);
  await reconcileSleep(adapter, NOW - 400 * MIN);
  await noteActivated(adapter, 2, 1, NOW - 300 * MIN);
  await tick(adapter, -395, -5);
  // The person reads tab 2 for five hours, then switches to tab 1.
  const tabs = adapter.state.windows[0]!.tabs!;
  tabs[1]!.active = false;
  tabs[0]!.active = true;
  await noteActivated(adapter, 1, 1, NOW - 2 * MIN);
  await tick(adapter, 0, 50);
  assert.deepEqual(asleep(adapter), [], "not before an hour after leaving");
  await tick(adapter, 55, 60);
  assert.deepEqual(asleep(adapter), ["https://example.com/2"]);
});

test("protected tabs stay awake under auto sleep", async () => {
  const adapter = browserOf([
    oldTab(1, 0, { active: true }),
    oldTab(2, 1, { pinned: true }),
    oldTab(3, 2, { audible: true }),
    oldTab(4, 3, { autoDiscardable: false }),
    oldTab(5, 4, { url: "https://keep.test/x" }),
    oldTab(6, 5, { url: "chrome://settings" }),
    oldTab(7, 6),
  ]);
  await turnOn(adapter, { sleepNeverSites: "keep.test" });
  await reconcileSleep(adapter, NOW - 70 * MIN);
  await tick(adapter, -65, 0);
  assert.deepEqual(asleep(adapter), ["https://example.com/7"]);
});

test("pausing stops checks, and the clock restarts when the pause ends", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1)]);
  await turnOn(adapter);
  await reconcileSleep(adapter, NOW - 120 * MIN);
  await pauseSleep(adapter, NOW + 60 * MIN, NOW);
  assert.equal(await runSleepCheck(adapter, NOW), "auto sleep: paused");
  await runSleepCheck(adapter, NOW + 65 * MIN);
  assert.deepEqual(asleep(adapter), [], "the hour after a pause is not unused time");
});

test("Sleep other tabs keeps pinned and never-sleep tabs awake; Sleep this tab switches first", async () => {
  const adapter = browserOf([
    oldTab(1, 0, { active: true }),
    oldTab(2, 1, { pinned: true, lastAccessed: NOW - MIN }),
    oldTab(3, 2, { lastAccessed: NOW - MIN }),
    oldTab(4, 3, { url: "https://keep.test/" }),
  ]);
  await saveSettings(adapter, { sleepNeverSites: "keep.test" });
  assert.equal(await sleepScope(adapter, "others", 1, 1), 1);
  assert.deepEqual(asleep(adapter), ["https://example.com/3"]);
  assert.equal(await sleepThisTab(adapter, 1), "slept");
  assert.ok(asleep(adapter).includes("https://example.com/1"));
  const front = adapter.state.windows[0]!.tabs!.find((t) => t.active);
  assert.equal(front?.discarded, false, "the tab shown instead is awake");
});

test("Sleep this tab in a window with only that tab says so", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true })]);
  assert.equal(await sleepThisTab(adapter, 1), "only-tab");
});

test("keep awake is stored on the tab itself, and never-sleep adds the site once", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1)]);
  assert.equal(await toggleKeepAwake(adapter, 2), true);
  assert.equal(adapter.state.windows[0]!.tabs![1]!.autoDiscardable, false);
  assert.equal(await toggleKeepAwake(adapter, 2), false);
  assert.equal(await neverSleepSite(adapter, "https://www.example.com/a"), "example.com");
  await neverSleepSite(adapter, "https://example.com/b");
  assert.equal((await loadSettings(adapter)).sleepNeverSites, "example.com");
});

test("without tabs.discard or storage.session the feature stays off", async () => {
  const adapter = browserOf([oldTab(1, 0, { active: true }), oldTab(2, 1)], { discard: false });
  await turnOn(adapter);
  await reconcileSleep(adapter, NOW);
  assert.equal(adapter.alarms.has(ALARM_SLEEP), false);
});
