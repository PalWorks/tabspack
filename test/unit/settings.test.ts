// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_SNAPSHOT_PRESETS,
  DEFAULT_SETTINGS,
  RESTORE_SPEEDS,
  loadSettings,
  mergeSettings,
  restoreSpeedOf,
  saveSettings,
} from "../../src/core/settings.js";
import { createFakeAdapter } from "../tools/fake-adapter.js";

test("defaults are returned when nothing is stored", () => {
  assert.deepEqual(mergeSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(mergeSettings({}), DEFAULT_SETTINGS);
});

test("a stored value of the wrong type falls back to the default", () => {
  const merged = mergeSettings({ dedupe: "yes" as unknown as boolean, staleDays: -5 });
  assert.equal(merged.dedupe, DEFAULT_SETTINGS.dedupe);
  assert.equal(merged.staleDays, DEFAULT_SETTINGS.staleDays);
});

test("an unrecognised enum value falls back rather than reaching the pipeline", () => {
  const merged = mergeSettings({
    scope: "everything" as never,
    format: "pdf" as never,
    sort: "vibes" as never,
  });
  assert.equal(merged.scope, "all_windows");
  assert.equal(merged.format, "tabspack");
  assert.equal(merged.sort, "natural");
});

test("unknown keys are dropped", () => {
  const merged = mergeSettings({ nonsense: true } as never) as unknown as Record<string, unknown>;
  assert.equal("nonsense" in merged, false);
});

test("settings round trip through storage", async () => {
  const adapter = createFakeAdapter({ windows: [], groups: [] });
  assert.deepEqual(await loadSettings(adapter), DEFAULT_SETTINGS);
  const saved = await saveSettings(adapter, { scope: "current_window", keepFavicons: false });
  assert.equal(saved.scope, "current_window");
  assert.equal(saved.keepFavicons, false);
  const reloaded = await loadSettings(adapter);
  assert.equal(reloaded.scope, "current_window");
  assert.equal(reloaded.dedupe, DEFAULT_SETTINGS.dedupe);
});

test("ADR-058: every stored restore speed reads as Balanced", () => {
  for (const [name, pair] of Object.entries(RESTORE_SPEEDS)) {
    const merged = mergeSettings(pair);
    assert.equal(merged.restoreBatchSize, RESTORE_SPEEDS.balanced.restoreBatchSize, name);
    assert.equal(merged.restoreDelayMs, RESTORE_SPEEDS.balanced.restoreDelayMs, name);
  }
  const custom = mergeSettings({ restoreBatchSize: 3, restoreDelayMs: 900 });
  assert.equal(restoreSpeedOf(custom), "balanced");
});

test("a fresh install reads as Balanced, and an unmatched pair as custom", () => {
  assert.equal(restoreSpeedOf(DEFAULT_SETTINGS), "balanced");
  assert.equal(restoreSpeedOf({ restoreBatchSize: 4, restoreDelayMs: 150 }), "gentle");
  assert.equal(restoreSpeedOf({ restoreBatchSize: 16, restoreDelayMs: 0 }), "fast");
  assert.equal(restoreSpeedOf({ restoreBatchSize: 7, restoreDelayMs: 40 }), "custom");
});

/* ADR-058: always on, and the interval in minutes ------------------------ */

test("ADR-058: the recovery copy, suspended tab recovery and opening asleep read as on whatever is stored", () => {
  const merged = mergeSettings({ recoveryCopy: false, recoverSuspended: false, unloadRestored: false });
  assert.equal(merged.recoveryCopy, true);
  assert.equal(merged.recoverSuspended, true);
  assert.equal(merged.unloadRestored, true);
});

test("ADR-058: a save cannot turn them off either", async () => {
  const adapter = createFakeAdapter({ windows: [], groups: [] });
  const saved = await saveSettings(adapter, { recoveryCopy: false, unloadRestored: false, restoreDelayMs: 150 });
  assert.equal(saved.recoveryCopy, true);
  assert.equal(saved.unloadRestored, true);
  assert.equal(saved.restoreDelayMs, RESTORE_SPEEDS.balanced.restoreDelayMs);
});

test("automatic saving defaults to every 30 minutes, keeping 10", () => {
  assert.equal(DEFAULT_SETTINGS.autoSnapshotMinutes, 30);
  assert.equal(DEFAULT_SETTINGS.autoSnapshotKeep, 10);
  assert.equal("autoSnapshotHours" in DEFAULT_SETTINGS, false);
});

test("the interval presets are 5, 15, 30 minutes, an hour, a day and a week, and all are kept on save", () => {
  assert.deepEqual([...AUTO_SNAPSHOT_PRESETS], [5, 15, 30, 60, 1440, 10080]);
  for (const minutes of AUTO_SNAPSHOT_PRESETS) {
    assert.equal(mergeSettings({ autoSnapshotMinutes: minutes }).autoSnapshotMinutes, minutes);
  }
});

test("a custom interval from 1 minute to a week is kept; outside that it falls back to 30", () => {
  assert.equal(mergeSettings({ autoSnapshotMinutes: 1 }).autoSnapshotMinutes, 1);
  assert.equal(mergeSettings({ autoSnapshotMinutes: 45 }).autoSnapshotMinutes, 45);
  assert.equal(mergeSettings({ autoSnapshotMinutes: 10080 }).autoSnapshotMinutes, 10080);
  assert.equal(mergeSettings({ autoSnapshotMinutes: 0 }).autoSnapshotMinutes, 30);
  assert.equal(mergeSettings({ autoSnapshotMinutes: 10081 }).autoSnapshotMinutes, 30);
  assert.equal(mergeSettings({ autoSnapshotMinutes: Number.NaN }).autoSnapshotMinutes, 30);
  assert.equal(mergeSettings({ autoSnapshotMinutes: "15" as unknown as number }).autoSnapshotMinutes, 30);
});

test("migration: stored hours become minutes, and off becomes every 30 minutes", () => {
  const legacy = (hours: number) => mergeSettings({ autoSnapshotHours: hours } as never);
  assert.equal(legacy(0).autoSnapshotMinutes, 30);
  assert.equal(legacy(1).autoSnapshotMinutes, 60);
  assert.equal(legacy(4).autoSnapshotMinutes, 240);
  assert.equal(legacy(24).autoSnapshotMinutes, 1440);
  assert.equal("autoSnapshotHours" in legacy(4), false, "the old key does not survive a merge");
});

test("migration: a stored minutes value wins over a leftover hours value", () => {
  const merged = mergeSettings({ autoSnapshotHours: 4, autoSnapshotMinutes: 15 } as never);
  assert.equal(merged.autoSnapshotMinutes, 15);
});

test("migration: the first save writes minutes and drops the hours key", async () => {
  const adapter = createFakeAdapter({ windows: [], groups: [], storage: { settings: { autoSnapshotHours: 24, theme: "dark" } } });
  assert.equal((await loadSettings(adapter)).autoSnapshotMinutes, 1440);
  await saveSettings(adapter, { theme: "light" });
  const stored = (await adapter.storageGet({ settings: {} })).settings as Record<string, unknown>;
  assert.equal(stored.autoSnapshotMinutes, 1440);
  assert.equal("autoSnapshotHours" in stored, false);
});

test("keep: the page offers 1 to 50, a stored 1.3 value up to 100 is kept as it is, anything else invalid becomes 10", () => {
  assert.equal(mergeSettings({ autoSnapshotKeep: 1 }).autoSnapshotKeep, 1);
  assert.equal(mergeSettings({ autoSnapshotKeep: 50 }).autoSnapshotKeep, 50);
  // Lowering a stored 80 to 50 would delete 30 automatic snapshots on the next run.
  assert.equal(mergeSettings({ autoSnapshotKeep: 80 }).autoSnapshotKeep, 80);
  assert.equal(mergeSettings({ autoSnapshotKeep: 100 }).autoSnapshotKeep, 100);
  assert.equal(mergeSettings({ autoSnapshotKeep: 101 }).autoSnapshotKeep, 10);
  assert.equal(mergeSettings({ autoSnapshotKeep: 0 }).autoSnapshotKeep, 10);
});
