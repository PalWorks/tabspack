// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-722. The Sessions page's rules, decided without a browser.
 *
 * What it protects: this browser's windows are read in the order and with the
 * filters of `collectSession`, so window 2 here is window 2 to `transferTabs`;
 * an opened time reads `06-Dec, 14:30` and how long open reads 12m, 3h 10m, 8d
 * or 2w; unknown stays unknown; a suspender's page counts as asleep; the icon
 * falls back to the title's initials, then the host's first letter; browser
 * profiles group under their computer in the order met; duplicates keep the
 * first copy; a Shift-click range follows screen order; and picking tabs out of
 * a session keeps their groups and rebuilds a tab that moved rather than drop
 * it; a choice never passes to another tab when the list is read again; and
 * Open knows which tabs it would skip as already open.
 *
 * What green does not prove: how the rows look, which `npm run smoke` checks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { RawWindow } from "../../src/core/adapter/types.js";
import type { Session, SessionTab } from "../../src/types/session.js";
import {
  alreadyOpenTabs,
  chosenState,
  durationParts,
  extraCopies,
  faces,
  groupByComputer,
  initialsOf,
  isAsleep,
  localWindows,
  oldestOpened,
  openDuplicates,
  openedClock,
  pickFromSession,
  rangeKeys,
  realAddress,
  reconcileChosen,
  recovered,
  sessionWindows,
  shortUrl,
  tabKey,
  withoutDuplicates,
} from "../../src/ui/manager/sessions-model.js";

function sessionTab(index: number, url: string, extra: Partial<SessionTab> = {}): SessionTab {
  return {
    index,
    url,
    title: `Tab ${index}`,
    pinned: false,
    active: false,
    muted: false,
    discarded: false,
    openerIndex: null,
    cookieStoreId: null,
    lastAccessed: null,
    ...extra,
  };
}

function sessionOf(...windows: SessionTab[][]): Session {
  return {
    capturedAt: 0,
    source: {},
    windows: windows.map((tabs, at) => ({ key: `w${at + 1}`, focused: at === 0, incognito: false, type: "normal", groups: [], tabs })),
  };
}

test("this browser's windows follow collectSession: normal, not private, tabs with an address, in index order", () => {
  const raw: RawWindow[] = [
    { id: 1, type: "popup", tabs: [{ id: 10, index: 0, url: "https://example.com/popup" }] },
    { id: 2, incognito: true, tabs: [{ id: 20, index: 0, url: "https://example.com/private" }] },
    {
      id: 3,
      focused: true,
      tabs: [
        { id: 31, index: 1, url: "https://example.com/b", discarded: true },
        { id: 30, index: 0, url: "", pendingUrl: "https://example.com/a" },
        { id: 32, index: 2, url: "" },
      ],
    },
    { id: 4, tabs: [{ id: 40, index: 0, url: "https://example.org/" }] },
  ];
  const opened = { "30": { at: 1_000, exact: true, url: "https://example.com/a" } };
  const windows = localWindows(raw, opened, { deviceId: "this", includeIncognito: false });
  assert.deepEqual(windows.map((win) => win.windowId), [3, 4]);
  const first = windows[0];
  assert.ok(first);
  assert.deepEqual(first.tabs.map((tab) => [tab.key, tab.url, tab.tabId]), [
    ["this|id:30", "https://example.com/a", 30],
    ["this|id:31", "https://example.com/b", 31],
  ]);
  assert.equal(first.tabs[0]?.openedAt, 1_000);
  assert.equal(first.tabs[1]?.openedAt, undefined, "unknown stays unknown, never a guess");
  assert.equal(first.tabs[1]?.asleep, true);
  assert.equal(windows[1]?.w, 1);
});

test("private windows appear only when asked for", () => {
  const raw: RawWindow[] = [{ id: 2, incognito: true, tabs: [{ id: 20, index: 0, url: "https://example.com/private" }] }];
  assert.equal(localWindows(raw, {}, { deviceId: "this", includeIncognito: true }).length, 1);
});

test("a suspender's page counts as asleep, a loaded page does not", () => {
  assert.equal(isAsleep({ url: "https://example.com/", discarded: false }), false);
  assert.equal(
    isAsleep({ url: "chrome-extension://ahkbmjhfoplmfkpncgoedjgkajkehcgo/suspended.html#ttl=x&pos=0&uri=https://example.com/a" }),
    true,
  );
});

test("the opened time reads 06-Dec, 14:30, and on a phone 06-Dec 14:30", () => {
  const when = new Date(2026, 11, 6, 14, 30).getTime();
  assert.equal(openedClock(when, { locale: "en-US" }), "06-Dec, 14:30");
  assert.equal(openedClock(when, { locale: "en-US", short: true }), "06-Dec 14:30");
  assert.equal(openedClock(new Date(2026, 0, 2, 7, 5).getTime(), { locale: "en-US" }), "02-Jan, 07:05");
});

test("how long open: minutes, hours and minutes, days, then weeks", () => {
  const minute = 60_000;
  assert.deepEqual(durationParts(12 * minute), { unit: "m", m: 12 });
  assert.deepEqual(durationParts(190 * minute), { unit: "h", h: 3, m: 10 });
  assert.deepEqual(durationParts(8 * 1440 * minute), { unit: "d", d: 8 });
  assert.deepEqual(durationParts(15 * 1440 * minute), { unit: "w", w: 2 });
  assert.deepEqual(durationParts(-5), { unit: "m", m: 0 });
});

test("the oldest opening ignores tabs that do not say", () => {
  assert.equal(oldestOpened([{ openedAt: 5 }, {}, { openedAt: 3 }]), 3);
  assert.equal(oldestOpened([{}, {}]), null);
});

test("an icon falls back to the title's first two initials, then the host's first letter", () => {
  assert.equal(initialsOf("Recipe: lentil soup", "https://cooking.example.org/x"), "RL");
  assert.equal(initialsOf("Inbox", "https://mail.example.com/"), "M");
  assert.equal(initialsOf("", "https://www.example.com/"), "E");
});

test("initials skip punctuation and digits: (32) WhatsApp is one word, never 3W", () => {
  assert.equal(initialsOf("(32) WhatsApp", "https://web.whatsapp.com/"), "W");
  assert.equal(initialsOf("(32) WhatsApp Web", "https://web.whatsapp.com/"), "WW");
  assert.equal(initialsOf("2024 - 10 results", "https://www.example.com/"), "E");
  assert.equal(initialsOf("", "https://192.168.1.1/"), "1");
});

test("faces are distinct sites, first met first, three at most", () => {
  const tabs = ["https://a.example/1", "https://a.example/2", "https://b.example/", "https://c.example/", "https://d.example/"].map((url) => ({ url }));
  assert.deepEqual(faces(tabs).map((tab) => tab.url), ["https://a.example/1", "https://b.example/", "https://c.example/"]);
});

test("browser profiles group under their computer in the order first met", () => {
  const groups = groupByComputer(
    [
      { id: "self", computer: "Laptop" },
      { id: "office", computer: "Office PC" },
      { id: "work", computer: "Laptop" },
    ],
    (item) => item.computer,
  );
  assert.deepEqual(groups.map((group) => [group.computer, group.members.map((member) => member.id)]), [
    ["Laptop", ["self", "work"]],
    ["Office PC", ["office"]],
  ]);
});

test("duplicates open here keep the first copy, by the export's own rule", () => {
  const windows = sessionWindows(
    sessionOf([sessionTab(0, "https://example.com/a"), sessionTab(1, "https://example.com/b")], [sessionTab(0, "https://example.com/a")]),
    "this",
  );
  const sets = openDuplicates(windows);
  assert.equal(sets.length, 1);
  assert.equal(sets[0]?.copies[0]?.key, "this|0:0|https://example.com/a");
  assert.equal(sets[0]?.copies.length, 2);
});

test("repeats inside a saved session are counted and removed, the first kept where it was", () => {
  const session = sessionOf(
    [sessionTab(0, "https://example.com/a"), sessionTab(1, "https://example.com/a"), sessionTab(2, "https://example.com/b")],
    [sessionTab(0, "https://example.com/b")],
  );
  assert.equal(extraCopies(session), 2);
  const cleaned = withoutDuplicates(session);
  assert.equal(cleaned.windows.length, 1, "a window left empty goes");
  assert.deepEqual(cleaned.windows[0]?.tabs.map((tab) => [tab.index, tab.url]), [
    [0, "https://example.com/a"],
    [1, "https://example.com/b"],
  ]);
  assert.equal(extraCopies(cleaned), 0);
});

test("a Shift-click range runs in screen order, either way, and needs both ends shown", () => {
  const order = ["a", "b", "c", "d"];
  assert.deepEqual(rangeKeys(order, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(rangeKeys(order, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeKeys(order, "x", "b"), []);
});

test("a window's box is all, some or none", () => {
  assert.equal(chosenState(["a", "b"], new Set(["a", "b"])), "all");
  assert.equal(chosenState(["a", "b"], new Set(["b"])), "some");
  assert.equal(chosenState(["a", "b"], new Set()), "none");
});

test("picking tabs keeps their group and rebuilds one that moved rather than drop it", () => {
  const session = sessionOf([
    sessionTab(0, "https://example.com/a", { groupKey: "g1" }),
    sessionTab(1, "https://example.com/b"),
    sessionTab(2, "https://example.com/c", { groupKey: "g2" }),
  ]);
  const win = session.windows[0];
  assert.ok(win);
  win.groups = [
    { key: "g1", title: "Reading", color: "green" },
    { key: "g2", title: "Later", color: "blue" },
  ];
  const views = sessionWindows(session, "this")[0]?.tabs ?? [];
  const moved = { ...(views[1] as (typeof views)[number]), url: "https://example.com/moved" };
  const picked = pickFromSession(session, [views[0] as (typeof views)[number], moved], 0);
  assert.equal(picked.windows.length, 1);
  assert.deepEqual(picked.windows[0]?.tabs.map((tab) => tab.url), ["https://example.com/a", "https://example.com/moved"]);
  assert.deepEqual(picked.windows[0]?.groups.map((group) => group.key), ["g1"], "only the groups still used");
  assert.deepEqual(picked.windows[0]?.tabs.map((tab) => tab.index), [0, 1]);
});

test("a web address is shown without its scheme, and anything else keeps it", () => {
  assert.equal(shortUrl("https://example.com/a?b=1"), "example.com/a?b=1");
  assert.equal(shortUrl("chrome://settings/"), "chrome://settings/");
  assert.equal(shortUrl(`https://example.com/${"x".repeat(200)}`).length, 90);
});

test("a choice is keyed by tab id here and by place and address elsewhere, never by place alone", () => {
  assert.equal(tabKey("this", 0, 2, "https://example.com/a", 41), "this|id:41");
  assert.equal(tabKey("d2", 1, 3, "https://example.com/a"), "d2|1:3|https://example.com/a");
  const [win] = sessionWindows(sessionOf([sessionTab(0, "https://example.com/a")]), "d2");
  assert.equal(win?.tabs[0]?.key, "d2|0:0|https://example.com/a");
});

test("after a tab closes elsewhere, the choice stays on its tab and never passes to the one that took its place", () => {
  // This browser: three tabs, the third chosen. The first closes; the third is now second.
  const before = localWindows(
    [{ id: 1, tabs: [0, 1, 2].map((index) => ({ id: 10 + index, index, url: `https://example.com/${index}` })) }],
    {},
    { deviceId: "this", includeIncognito: false },
  );
  const chosen = new Set([before[0]?.tabs[2]?.key as string]);
  const after = localWindows(
    [{ id: 1, tabs: [1, 2].map((index, at) => ({ id: 10 + index, index: at, url: `https://example.com/${index}` })) }],
    {},
    { deviceId: "this", includeIncognito: false },
  );
  const kept = reconcileChosen(chosen, after);
  assert.deepEqual([...kept.chosen], ["this|id:12"]);
  assert.equal(after[0]?.tabs.find((tab) => kept.chosen.has(tab.key))?.url, "https://example.com/2");

  // The chosen tab itself closes: nothing is chosen, not its neighbour.
  const gone = localWindows([{ id: 1, tabs: [{ id: 11, index: 0, url: "https://example.com/1" }] }], {}, { deviceId: "this", includeIncognito: false });
  assert.deepEqual(reconcileChosen(kept.chosen, gone), { chosen: new Set(), dropped: 1 });
});

test("on another device a chosen tab follows its address within its window, or is dropped when that is unclear", () => {
  const was = sessionWindows(sessionOf([sessionTab(0, "https://example.com/a"), sessionTab(1, "https://example.com/b"), sessionTab(2, "https://example.com/c")]), "d2");
  const chosen = new Set([was[0]?.tabs[2]?.key as string]);
  // a closed on that device: c moved from place 2 to place 1.
  const now = sessionWindows(sessionOf([sessionTab(0, "https://example.com/b"), sessionTab(1, "https://example.com/c")]), "d2");
  assert.deepEqual([...reconcileChosen(chosen, now).chosen], ["d2|0:1|https://example.com/c"]);
  // c closed instead: place 2 is empty, place 1 holds b. Nothing is chosen.
  const without = sessionWindows(sessionOf([sessionTab(0, "https://example.com/a"), sessionTab(1, "https://example.com/b")]), "d2");
  assert.equal(reconcileChosen(chosen, without).chosen.size, 0);
  // Two copies of c: which one was meant is unclear, so the choice is dropped.
  const twice = sessionWindows(sessionOf([sessionTab(0, "https://example.com/c"), sessionTab(1, "https://example.com/c")]), "d2");
  assert.equal(reconcileChosen(chosen, twice).chosen.size, 0);
});

test("Open knows which tabs it would skip as already open: open ones and repeats, never unopenable ones", () => {
  const session = sessionOf(
    [sessionTab(0, "https://example.com/a"), sessionTab(1, "https://example.com/new"), sessionTab(2, "chrome://settings/")],
    [sessionTab(0, "https://example.com/new"), sessionTab(1, "https://EXAMPLE.com/b")],
  );
  const skipped = alreadyOpenTabs(session, ["https://example.com/a", "https://example.com/b", "chrome://settings/"], (url) => !url.startsWith("chrome:"));
  assert.deepEqual([...skipped].sort(), ["w1:0", "w2:0", "w2:1"]);
});

/* Tabs parked by a suspender (owner review of T-723) --------------------------------- */

const PARKED = "chrome-extension://ahkbmjhfoplmfkpncgoedjgkajkehcgo/suspended.html#ttl=Lentil%20soup&pos=0&uri=https://cooking.example.org/lentil";

test("a parked tab is shown and acted on as the page it stands for, and keeps the address it has for matching", () => {
  assert.deepEqual(realAddress(PARKED, "Parked"), { realUrl: "https://cooking.example.org/lentil", parked: true, title: "Lentil soup" });
  assert.deepEqual(realAddress("https://example.com/", "Example"), { realUrl: "https://example.com/", parked: false, title: "Example" });
  const raw: RawWindow[] = [{ id: 1, tabs: [{ id: 10, index: 0, url: PARKED, title: "Parked" }, { id: 11, index: 1, url: "https://example.com/" }] }];
  const [win] = localWindows(raw, {}, { deviceId: "this", includeIncognito: false });
  const [parked, plain] = win?.tabs ?? [];
  assert.equal(parked?.url, PARKED, "choosing and closing still match the address the browser has");
  assert.equal(parked?.realUrl, "https://cooking.example.org/lentil");
  assert.equal(parked?.parked, true);
  assert.equal(parked?.asleep, true, "and it keeps its moon");
  assert.equal(parked?.title, "Lentil soup");
  assert.equal(parked?.key, tabKey("this", 0, 0, PARKED, 10));
  assert.equal(plain?.realUrl, "https://example.com/");
  assert.equal(plain?.parked, false);
});

test("another device's parked tab maps the same way, and its key stays on the raw address", () => {
  const [win] = sessionWindows(sessionOf([sessionTab(0, PARKED)]), "dev-b");
  assert.equal(win?.tabs[0]?.realUrl, "https://cooking.example.org/lentil");
  assert.equal(win?.tabs[0]?.parked, true);
  assert.equal(win?.tabs[0]?.key, tabKey("dev-b", 0, 0, PARKED));
});

test("faces and open duplicates count a parked tab as its real site", () => {
  const [win] = localWindows(
    [{ id: 1, tabs: [{ id: 10, index: 0, url: PARKED }, { id: 11, index: 1, url: "https://cooking.example.org/lentil" }, { id: 12, index: 2, url: "https://example.com/" }] }],
    {},
    { deviceId: "this", includeIncognito: false },
  );
  assert.deepEqual(faces(win?.tabs ?? []).map((tab) => tab.realUrl), ["https://cooking.example.org/lentil", "https://example.com/"]);
  const sets = openDuplicates(win ? [win] : []);
  assert.equal(sets.length, 1);
  assert.deepEqual(sets[0]?.copies.map((tab) => tab.tabId), [10, 11]);
});

test("opening, saving and exporting from the page use the real page: recovered() unwraps every parked tab", () => {
  const out = recovered(sessionOf([sessionTab(0, PARKED), sessionTab(1, "https://example.com/")]));
  assert.deepEqual(out.windows[0]?.tabs.map((tab) => tab.url), ["https://cooking.example.org/lentil", "https://example.com/"]);
});
