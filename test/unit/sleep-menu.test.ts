// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter, tab, window_ } from "../tools/fake-adapter.js";
import { installMenu, onMenuClicked, refreshMenu, runSleepAction } from "../../src/background/sleep-menu.js";
import { runCommand } from "../../src/background/commands.js";
import { loadSettings } from "../../src/core/settings.js";

function browser(gecko = false) {
  return createFakeAdapter({
    gecko,
    groups: [],
    windows: [
      window_({
        id: 1,
        focused: true,
        tabs: [
          tab({ id: 1, index: 0, windowId: 1, url: "https://a.test/", active: true }),
          tab({ id: 2, index: 1, windowId: 1, url: "https://b.test/", pinned: true }),
          tab({ id: 3, index: 2, windowId: 1, url: "https://c.test/" }),
          tab({ id: 4, index: 3, windowId: 1, url: "https://d.test/" }),
        ],
      }),
      window_({ id: 2, tabs: [tab({ id: 5, index: 0, windowId: 2, url: "https://e.test/", active: true })] }),
    ],
  });
}

const asleep = (adapter: ReturnType<typeof browser>) =>
  adapter.state.windows.flatMap((w) => w.tabs ?? []).filter((t) => t.discarded).map((t) => t.url);

test("the sleep commands act on the tab in front and keep pinned tabs awake", async () => {
  const adapter = browser();
  const outcome = await runCommand(adapter, "sleep-others");
  assert.equal(outcome.tabs, 2);
  assert.deepEqual(asleep(adapter).sort(), ["https://c.test/", "https://d.test/"]);
});

test("Sleep tabs to the right starts after the tab in front", async () => {
  const adapter = browser();
  adapter.state.windows[0]!.tabs![0]!.active = false;
  adapter.state.windows[0]!.tabs![2]!.active = true;
  const outcome = await runSleepAction(adapter, "sleep-right", "command");
  assert.equal(outcome.tabs, 1);
  assert.deepEqual(asleep(adapter), ["https://d.test/"]);
});

test("Sleep all other windows leaves this window awake", async () => {
  const adapter = browser();
  await runSleepAction(adapter, "sleep-other-windows", "command");
  assert.deepEqual(asleep(adapter), [], "the other window's only tab is the one in front there");
});

test("the menu installs four items and its ticks follow the tab", async () => {
  const adapter = browser();
  await installMenu(adapter);
  assert.deepEqual(adapter.menus.map((m) => m.id), ["sleep-tab", "sleep-others", "keep-awake", "never-site", "sort-window"]);
  await onMenuClicked(adapter, "never-site", true, { tabId: 3, url: "https://c.test/", windowId: 1 });
  assert.equal((await loadSettings(adapter)).sleepNeverSites, "c.test");
  await refreshMenu(adapter, { tabId: 3, url: "https://c.test/", windowId: 1 });
  assert.equal(adapter.menus.find((m) => m.id === "never-site")?.checked, true);
  await onMenuClicked(adapter, "never-site", false, { tabId: 3, url: "https://c.test/", windowId: 1 });
  assert.equal((await loadSettings(adapter)).sleepNeverSites, "");
});

test("on the Firefox tab strip, the clicked tab is the one acted on, not the tab in front", async () => {
  const adapter = browser(true);
  await onMenuClicked(adapter, "keep-awake", true, { tabId: 4, url: "https://d.test/", windowId: 1 });
  assert.equal(adapter.state.windows[0]!.tabs![3]!.autoDiscardable, false);
  assert.equal(adapter.state.windows[0]!.tabs![0]!.autoDiscardable, undefined);
});

test("the sort command sorts the window in front, and Undo puts it back", async () => {
  const adapter = browser();
  const tabs = adapter.state.windows[0]!.tabs!;
  // Unpinned tabs in reverse site order after the pinned one: b (pinned), d, c, a.
  const order = [tabs[1]!, tabs[3]!, tabs[2]!, tabs[0]!];
  order.forEach((t, i) => (t.index = i));
  adapter.state.windows[0]!.tabs = order;
  const before = order.map((t) => t.url);
  const sorted = await runCommand(adapter, "sort-window");
  assert.equal(sorted.ok, true);
  const undone = await runCommand(adapter, "undo-sort");
  assert.equal(undone.ok, true);
  assert.deepEqual(adapter.state.windows[0]!.tabs!.map((t) => t.url), before);
});
