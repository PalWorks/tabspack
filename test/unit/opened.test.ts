// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-720 scope addition, ADR-055. When each tab was opened, and the sync record
 * without icons.
 *
 * What it protects: a tab created while TabsPack runs is stamped exactly; a
 * tab first seen already open is stamped and marked inexact; a browser restart
 * carries stamps over by address (ids mean nothing across sessions), oldest
 * first, including for tabs the browser restores after the worker woke; a tab
 * closed by hand is forgotten but a window closing (a shutdown) is not; the
 * note is rebuilt to exactly the open tabs and capped; the capture and the
 * file carry `openedAt` and `openedAtExact` and read them back; durations read
 * as a person would say them; and a sync record never holds `favIconUrl`.
 *
 * What green does not prove: the order in which a real browser delivers
 * onStartup and the onCreated events of a session restore.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter, tab, window_ } from "../tools/fake-adapter.js";
import {
  CARRY_KEY,
  OPENED_CAP,
  OPENED_KEY,
  formatDuration,
  loadOpened,
  noteCreated,
  noteRemoved,
  reconcile,
  reconcileOpened,
} from "../../src/core/opened.js";
import { collectSession } from "../../src/core/collect.js";
import { stringify, toFile } from "../../src/core/serialize.js";
import { loadPack } from "../../src/core/import.js";
import { withoutFavicons } from "../../src/core/sync/engine.js";

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const HOUR = 3_600_000;

function browser(tabs: { id: number; url: string; favIconUrl?: string }[]) {
  return createFakeAdapter({
    windows: [window_({ id: 1, tabs: tabs.map((t, index) => tab({ ...t, index })) })],
    groups: [],
  });
}

test("a tab created while TabsPack runs is stamped then, exactly", async () => {
  const adapter = browser([]);
  await noteCreated(adapter, { id: 7, url: "https://example.com/a" }, T0);
  assert.deepEqual(await loadOpened(adapter), { "7": { at: T0, exact: true, url: "https://example.com/a" } });
});

test("tabs already open when TabsPack arrives are stamped with the first sighting, inexact", async () => {
  const adapter = browser([
    { id: 1, url: "https://example.com/a" },
    { id: 2, url: "https://example.com/b" },
  ]);
  await noteCreated(adapter, { id: 2, url: "https://example.com/b" }, T0 - HOUR);
  const map = await reconcile(adapter, false, T0);
  assert.deepEqual(map["1"], { at: T0, exact: false, url: "https://example.com/a" });
  assert.deepEqual(map["2"], { at: T0 - HOUR, exact: true, url: "https://example.com/b" }, "a known id keeps its stamp");
});

test("within a session an id keeps its stamp after it navigates, and closed tabs drop out", () => {
  const previous = {
    "1": { at: T0, exact: true, url: "https://example.com/old" },
    "9": { at: T0, exact: true, url: "https://example.com/closed" },
  };
  const next = reconcileOpened(previous, [{ id: 1, url: "https://example.com/new" }], false, T0 + HOUR);
  assert.deepEqual(next, { "1": { at: T0, exact: true, url: "https://example.com/new" } });
});

test("a restart maps by address, oldest first, never by id", () => {
  const previous = {
    "1": { at: T0, exact: true, url: "https://example.com/a" },
    "2": { at: T0 - 5 * HOUR, exact: false, url: "https://example.com/b" },
    "3": { at: T0 - HOUR, exact: true, url: "https://example.com/b" },
  };
  // New session: id 1 is now a different page, and b is open twice.
  const tabs = [
    { id: 1, url: "https://example.com/b" },
    { id: 2, url: "https://example.com/b" },
    { id: 3, url: "https://example.com/a" },
    { id: 4, url: "https://example.com/new" },
  ];
  const next = reconcileOpened(previous, tabs, true, T0 + 10 * HOUR);
  assert.deepEqual(next["1"], { at: T0 - 5 * HOUR, exact: false, url: "https://example.com/b" });
  assert.deepEqual(next["2"], { at: T0 - HOUR, exact: true, url: "https://example.com/b" });
  assert.deepEqual(next["3"], { at: T0, exact: true, url: "https://example.com/a" });
  assert.deepEqual(next["4"], { at: T0 + 10 * HOUR, exact: false, url: "https://example.com/new" });
});

test("a restored tab reported as created before the restart reconcile still takes its old stamp", () => {
  const previous = {
    "50": { at: T0, exact: true, url: "https://example.com/a" },
    // The browser restored it as tab 3 and reported it created, just now.
    "3": { at: T0 + 10 * HOUR, exact: true, url: "https://example.com/a" },
  };
  const next = reconcileOpened(previous, [{ id: 3, url: "https://example.com/a" }], true, T0 + 10 * HOUR);
  assert.deepEqual(next, { "3": { at: T0, exact: true, url: "https://example.com/a" } });
});

test("a tab restored after the restart reconcile takes its old stamp from the carry", async () => {
  const adapter = browser([{ id: 1, url: "https://example.com/first" }]);
  await adapter.storageSet({
    [OPENED_KEY]: {
      "10": { at: T0, exact: true, url: "https://example.com/first" },
      "11": { at: T0 - HOUR, exact: false, url: "https://example.com/late" },
    },
  });
  await reconcile(adapter, true, T0 + 10 * HOUR);
  await noteCreated(adapter, { id: 2, url: "https://example.com/late" }, T0 + 10 * HOUR + 1000);
  const map = await loadOpened(adapter);
  assert.deepEqual(map["2"], { at: T0 - HOUR, exact: false, url: "https://example.com/late" });
  // Once claimed, or once the carry has expired, a new tab is new.
  await noteCreated(adapter, { id: 3, url: "https://example.com/late" }, T0 + 10 * HOUR + 2000);
  assert.equal((await loadOpened(adapter))["3"]?.exact, true);
  assert.equal(((await adapter.storageGetAll())[CARRY_KEY] as { entries: unknown[] }).entries.length, 0);
});

test("closing a tab forgets it; a window closing, which is also a shutdown, does not", async () => {
  const adapter = browser([]);
  await noteCreated(adapter, { id: 1, url: "https://example.com/a" }, T0);
  await noteCreated(adapter, { id: 2, url: "https://example.com/b" }, T0);
  await noteRemoved(adapter, 1, false);
  await noteRemoved(adapter, 2, true);
  assert.deepEqual(Object.keys(await loadOpened(adapter)), ["2"]);
});

test("the note is capped, newest kept", async () => {
  const adapter = browser([]);
  const big: Record<string, unknown> = {};
  for (let i = 0; i < OPENED_CAP + 10; i += 1) big[String(i)] = { at: T0 + i, exact: true, url: `https://example.com/${i}` };
  await adapter.storageSet({ [OPENED_KEY]: big });
  await noteCreated(adapter, { id: 99999, url: "https://example.com/new" }, T0 + 1e9);
  const map = await loadOpened(adapter);
  assert.equal(Object.keys(map).length, OPENED_CAP);
  assert.ok(map["99999"]);
  assert.equal(map["0"], undefined, "the oldest went");
});

test("the capture carries openedAt, and the file writes and reads it back", async () => {
  const adapter = browser([
    { id: 1, url: "https://example.com/a" },
    { id: 2, url: "https://example.com/b" },
    { id: 3, url: "https://example.com/c" },
  ]);
  await adapter.storageSet({
    [OPENED_KEY]: {
      "1": { at: T0, exact: true, url: "https://example.com/a" },
      "2": { at: T0 - HOUR, exact: false, url: "https://example.com/b" },
    },
  });
  const session = await collectSession(adapter, { scope: "all_windows", includeIncognito: false, now: T0 + HOUR });
  const tabs = session.windows[0]?.tabs ?? [];
  assert.equal(tabs[0]?.openedAt, T0);
  assert.equal(tabs[0]?.openedAtExact, true);
  assert.equal(tabs[1]?.openedAtExact, false);
  assert.equal(tabs[2]?.openedAt, undefined, "no note, no field: absence means unknown");

  const text = stringify(toFile(session, { keepFavicons: false, exportedAt: new Date(T0 + HOUR) }));
  const file = JSON.parse(text) as { windows: { tabs: Record<string, unknown>[] }[] };
  assert.equal(typeof file.windows[0]?.tabs[0]?.["openedAt"], "string");
  assert.equal(file.windows[0]?.tabs[1]?.["openedAtExact"], false);
  assert.equal("openedAt" in (file.windows[0]?.tabs[2] ?? {}), false);

  const read = loadPack(text, { now: T0 });
  assert.equal(read.ok, true);
  const back = read.session?.windows[0]?.tabs ?? [];
  assert.equal(back[0]?.openedAt, T0);
  assert.equal(back[1]?.openedAtExact, false);
  const again = stringify(toFile(read.session as never, { keepFavicons: false }));
  assert.equal(again, text, "a pack read and written again is byte identical");
});

test("durations read as a person says them", () => {
  assert.equal(formatDuration(0, "en"), "1 minute");
  assert.equal(formatDuration(12 * 60_000, "en"), "12 minutes");
  assert.equal(formatDuration(5 * HOUR + 59 * 60_000, "en"), "5 hours");
  assert.equal(formatDuration(47 * HOUR, "en"), "47 hours");
  assert.equal(formatDuration(50 * HOUR, "en"), "2 days");
  assert.equal(formatDuration(3 * 24 * HOUR, "en"), "3 days");
  assert.equal(formatDuration(-5, "en"), "1 minute", "a clock that moved back never shows a negative");
});

test("a sync record never holds favIconUrl, remote or data:", async () => {
  const adapter = browser([
    { id: 1, url: "https://example.com/a", favIconUrl: "https://example.com/favicon.ico" },
    { id: 2, url: "https://example.com/b", favIconUrl: "data:image/png;base64,AAAA" },
  ]);
  const session = await collectSession(adapter, { scope: "all_windows", includeIncognito: false, now: T0 });
  assert.equal(session.windows[0]?.tabs[0]?.favIconUrl, "https://example.com/favicon.ico", "the capture has it");
  const text = stringify(toFile(withoutFavicons(session), { keepFavicons: false, exportedAt: new Date(T0) }));
  assert.doesNotMatch(text, /favIconUrl|favicon\.ico|data:image/);
});
