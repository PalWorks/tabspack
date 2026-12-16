// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter, group, tab, window_, type FakeAdapter } from "../tools/fake-adapter.js";
import { applySort, readResult, undoSort } from "../../src/core/sort-run.js";
import { saveSettings } from "../../src/core/settings.js";

function browser(tabs: ReturnType<typeof tab>[], groups = [] as ReturnType<typeof group>[]): FakeAdapter {
  return createFakeAdapter({ windows: [window_({ id: 1, focused: true, tabs })], groups });
}
const urls = (adapter: FakeAdapter) => (adapter.state.windows[0]!.tabs ?? []).map((t) => t.url);
const at = (url: string, index: number, extra = {}) => tab({ id: index + 1, index, windowId: 1, url, ...extra });

test("Sort tabs puts the window in site order and reports what moved", async () => {
  const adapter = browser([at("https://z.test/", 0, { active: true }), at("https://a.test/2", 1), at("https://a.test/1", 2)]);
  const outcome = await applySort(adapter, 1);
  assert.equal(outcome.ok, true);
  assert.deepEqual(urls(adapter), ["https://a.test/1", "https://a.test/2", "https://z.test/"]);
  assert.equal((await readResult(adapter))?.missed, 0);
});

test("asleep tabs stay asleep and a group keeps its tabs", async () => {
  const adapter = browser(
    [at("https://z.test/", 0, { active: true }), at("https://c.test/", 1, { groupId: 9, discarded: true }), at("https://b.test/", 2, { groupId: 9 }), at("https://a.test/", 3)],
    [group({ id: 9, title: "Work" })],
  );
  await applySort(adapter, 1);
  const tabs = adapter.state.windows[0]!.tabs!;
  assert.deepEqual(tabs.map((t) => t.url), ["https://z.test/", "https://b.test/", "https://c.test/", "https://a.test/"]);
  assert.deepEqual(tabs.map((t) => t.groupId ?? -1), [-1, 9, 9, -1]);
  assert.equal(tabs.find((t) => t.url === "https://c.test/")?.discarded, true);
});

test("closing duplicates keeps the left-most, and Undo puts the order and the closed tab back", async () => {
  const adapter = browser([at("https://b.test/", 0, { active: true }), at("https://a.test/", 1), at("https://a.test/", 2)]);
  await saveSettings(adapter, { sortDupes: true });
  const outcome = await applySort(adapter, 1);
  assert.equal(outcome.ok && outcome.result.closed, 1);
  assert.deepEqual(urls(adapter), ["https://a.test/", "https://b.test/"]);
  const undone = await undoSort(adapter);
  assert.equal(undone.ok, true);
  assert.deepEqual(urls(adapter), ["https://b.test/", "https://a.test/", "https://a.test/"]);
});

test("Undo is refused once its 30 seconds have passed", async () => {
  const adapter = browser([at("https://b.test/", 0, { active: true }), at("https://a.test/", 1)]);
  await applySort(adapter, 1, Date.now() - 60_000);
  assert.deepEqual(await undoSort(adapter), { ok: false, reason: "expired" });
});

test("Undo after a tab closed meanwhile restores the rest and counts the missing one", async () => {
  const adapter = browser([at("https://c.test/", 0, { active: true }), at("https://b.test/", 1), at("https://a.test/", 2)]);
  await applySort(adapter, 1);
  await adapter.removeTabs([2]);
  const undone = await undoSort(adapter);
  assert.equal(undone.ok && undone.result.missed, 1);
  assert.deepEqual(urls(adapter), ["https://c.test/", "https://a.test/"]);
});

test("a second sort of the same window while one runs is refused, not interleaved", async () => {
  const adapter = browser([at("https://b.test/", 0, { active: true }), at("https://a.test/", 1)]);
  await adapter.sessionSet({ sortLock: { "1": Date.now() + 10_000 } });
  assert.deepEqual(await applySort(adapter, 1), { ok: false, reason: "busy" });
});
