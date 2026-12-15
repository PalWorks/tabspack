// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-723 and T-724. Copy and move between windows and devices, the inbox that
 * carries it, and computer and profile names in the label: driven against
 * browsers that exist only in node and the in-memory server of
 * test/tools/fake-sync-server.ts.
 *
 * What it protects: the four transfer cases of `transferTabs` (this browser to
 * this browser, another device to this one, this one to another, another to
 * another), copy and move each; that copies are created asleep and a window
 * that has a tab in front gets no new active tab; that a move never removes a
 * source before its copy is confirmed in the target's own record; window
 * matching by position, first address and count, then first address, then a
 * new window; the close safety check; pending moves completing and expiring;
 * that a command is applied once even when its `done` is lost; the command
 * envelope's binding and its 1 KB gzip rule; the inbox alarm; and names in the
 * label, with the reading of labels written before T-724.
 *
 * What green does not prove: that `tabs.move` and the restore engine behave in
 * a real browser as the fake does (`npm run smoke` and scripts/e2e-sync.mjs),
 * or that the worker agrees with the fake server (test/unit/sync-worker.test.ts
 * and the e2e script).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter, tab, window_, type FakeAdapter } from "../tools/fake-adapter.js";
import { CODE, FakeServer, NOW } from "../tools/fake-sync-server.js";
import {
  ALARM_INBOX,
  INBOX_MINUTES,
  approveJoinRequest,
  ensureInboxAlarm,
  listJoinRequests,
  parseLabel,
  pollJoin,
  refreshDevices,
  removeDevice,
  renameDevice,
  requestCode,
  runSync,
  setUpKey,
  signOut,
  verifyCode,
} from "../../src/core/sync/engine.js";
import { deviceNames, knownComputers, setDeviceNames, setNamesConfirmed } from "../../src/core/sync/names.js";
import {
  GZIP_OVER_BYTES,
  INBOX_LOCK,
  MOVE_TTL_MS,
  checkMoves,
  matchWindow,
  openCommand,
  parseCommand,
  planClose,
  pollInbox,
  pollInboxOnOpen,
  sealCommand,
  sendCommand,
  type Command,
  type LocalWindow,
} from "../../src/core/sync/inbox.js";
import { INBOX_KEY, MOVES_KEY, loadCache, loadMoves, loadState } from "../../src/core/sync/state.js";
import { createDataKey, fromBase64Url } from "../../src/core/sync/crypto.js";
import { THIS_BROWSER, transferTabs, type TabPick } from "../../src/core/transfer.js";

const DAY = 86_400_000;

/* Browsers and devices ------------------------------------------------------------- */

/** One browser: each inner list is a window of addresses; the first window is focused, its first tab in front. */
function browser(windows: string[][], platform: { os?: string } = {}): FakeAdapter {
  let id = 0;
  return createFakeAdapter({
    windows: windows.map((urls, w) =>
      window_({
        id: w + 1,
        focused: w === 0,
        tabs: urls.map((url, index) => tab({ id: (id += 1) + 100 * (w + 1), index, url, title: `T ${url}`, active: index === 0 })),
      }),
    ),
    groups: [],
    grantOrigins: true,
    platform,
  });
}

function urlsOf(adapter: FakeAdapter): string[][] {
  return adapter.state.windows.map((win) => (win.tabs ?? []).map((t) => t.url ?? ""));
}

const holders = new WeakMap<FakeServer, FakeAdapter[]>();

async function signInOnly(adapter: FakeAdapter, server: FakeServer, deviceId: string, name: string): Promise<void> {
  assert.equal((await requestCode(server, "someone@example.com")).ok, true);
  const verified = await verifyCode(adapter, server, { email: "someone@example.com", code: CODE, deviceId, deviceName: name });
  assert.equal(verified.ok, true);
}

async function join(adapter: FakeAdapter, server: FakeServer, deviceId: string, name = ""): Promise<void> {
  await signInOnly(adapter, server, deviceId, name);
  let step = await setUpKey(adapter, server, NOW);
  if (step.kind === "joining") {
    const approver = holders.get(server)?.[0];
    assert.ok(approver);
    const listed = await listJoinRequests(approver, server, server.clock);
    assert.equal(listed.ok, true);
    if (listed.ok) for (const request of listed.value) assert.equal((await approveJoinRequest(approver, server, request)).ok, true);
    step = await pollJoin(adapter, server, NOW);
  }
  assert.equal(step.kind, "ready");
  holders.set(server, [...(holders.get(server) ?? []), adapter]);
  // The first upload: every device's record exists before anything is sent.
  assert.equal((await runSync(adapter, server, NOW)).decision, "uploaded");
}

interface World {
  server: FakeServer;
  a: FakeAdapter;
  b: FakeAdapter;
  c: FakeAdapter;
}

/** Three devices on one account: A is "this browser" in most tests. */
async function world(
  a: string[][] = [["https://example.com/a1", "https://example.com/a2"], ["https://example.com/a3"]],
  b: string[][] = [["https://example.org/b1", "https://example.org/b2", "https://example.org/b3"]],
  c: string[][] = [["https://example.net/c1"]],
): Promise<World> {
  const server = new FakeServer();
  const w = { server, a: browser(a), b: browser(b), c: browser(c) };
  await join(w.a, server, "dev-a", "A");
  await join(w.b, server, "dev-b", "B");
  await join(w.c, server, "dev-c", "C");
  return w;
}

function pick(deviceId: string, w: number, t: number, url: string, extra: Partial<TabPick> = {}): TabPick {
  return { deviceId, w, t, url, title: `T ${url}`, pinned: false, ...extra };
}

/** A live tab of a fake browser, by address. */
function liveId(adapter: FakeAdapter, url: string): number {
  const found = adapter.state.windows.flatMap((win) => win.tabs ?? []).find((t) => t.url === url);
  assert.ok(found?.id !== undefined, `no tab ${url}`);
  return found.id as number;
}

/* Names in the label, ADR-059 --------------------------------------------------- */

test("names: defaults before anyone names this profile are '<OS> computer' and 'Default', and the card is not yet answered", async () => {
  const server = new FakeServer();
  const a = browser([["https://example.com/a"]], { os: "linux" });
  await join(a, server, "dev-a", "");
  assert.deepEqual(await deviceNames(a), { computer: "Linux computer", profile: "Default", confirmed: false });
  const b = browser([["https://example.org/b"]], { os: "win" });
  await join(b, server, "dev-b", "");
  const view = await refreshDevices(b, server, NOW + 1);
  const label = view.cache?.devices.find((device) => device.deviceId === "dev-a")?.label;
  assert.equal(label?.computer, "Linux computer");
  assert.equal(label?.profile, "Default");
  assert.equal(label?.name, "Linux computer", "name equals computer, for older readers");
});

test("names: setDeviceNames stores both, uploads the label at once, and the others read them", async () => {
  const { server, a, b } = await world();
  const before = server.devices.get("dev-a")?.counter ?? 0;
  assert.equal(await setDeviceNames(a, { computer: "Work laptop", profile: "Personal" }, server), true);
  assert.equal(server.devices.get("dev-a")?.counter, before + 1, "uploaded at once, not on the next tab change");
  assert.deepEqual(await deviceNames(a), { computer: "Work laptop", profile: "Personal", confirmed: true });
  const state = await loadState(a);
  assert.equal(state?.deviceName, "Work laptop", "the device name follows the computer");

  const view = await refreshDevices(b, server, NOW + 1);
  const label = view.cache?.devices.find((device) => device.deviceId === "dev-a")?.label;
  assert.deepEqual(
    { name: label?.name, computer: label?.computer, profile: label?.profile },
    { name: "Work laptop", computer: "Work laptop", profile: "Personal" },
  );
  assert.ok(knownComputers(view.cache).includes("Work laptop"));

  // An empty name keeps what was there; the same names again send nothing.
  const counter = server.devices.get("dev-a")?.counter;
  assert.equal(await setDeviceNames(a, { computer: "", profile: "Gaming" }, server), true);
  assert.deepEqual(await deviceNames(a), { computer: "Work laptop", profile: "Gaming", confirmed: true });
  assert.equal(server.devices.get("dev-a")?.counter, (counter ?? 0) + 1);
  assert.equal(await setDeviceNames(a, { computer: "Work laptop", profile: "Gaming" }, server), true);
  assert.equal(server.devices.get("dev-a")?.counter, (counter ?? 0) + 1);
});

test("names: control characters are stripped and long names cut; renameDevice renames the computer only", async () => {
  const { server, a } = await world();
  await setDeviceNames(a, { computer: "Desk\ntop\u0007", profile: "x".repeat(200) }, server);
  const names = await deviceNames(a);
  assert.equal(names?.computer, "Desk top");
  assert.equal(names?.profile.length, 80);
  await setDeviceNames(a, { computer: "Desk", profile: "Work" }, server);
  assert.equal((await renameDevice(a, server, "Office PC")).decision, "uploaded");
  assert.deepEqual(await deviceNames(a), { computer: "Office PC", profile: "Work", confirmed: true });
});

test("names: a label written before T-724 reads as computer = name, profile = Default", () => {
  const old = new TextEncoder().encode(JSON.stringify({ name: "Old laptop", browser: "Firefox", os: "Linux", extensionVersion: "1.3.0" }));
  assert.deepEqual(parseLabel(old), {
    name: "Old laptop",
    browser: "Firefox",
    os: "Linux",
    extensionVersion: "1.3.0",
    computer: "Old laptop",
    profile: "Default",
  });
  const fresh = new TextEncoder().encode(
    JSON.stringify({ name: "Desk", computer: "Desk", profile: "Work", browser: "Chrome", os: "Windows", extensionVersion: "1.4.0" }),
  );
  assert.equal(parseLabel(fresh)?.profile, "Work");
});

test("names: closing the card counts as an answer; signed out there is nothing to name", async () => {
  const { a } = await world();
  assert.equal((await deviceNames(a))?.confirmed, false);
  assert.equal(await setNamesConfirmed(a), true);
  assert.equal((await deviceNames(a))?.confirmed, true);
  const nobody = browser([["https://example.com/"]]);
  assert.equal(await deviceNames(nobody), null);
  assert.equal(await setNamesConfirmed(nobody), false);
  assert.equal(await setDeviceNames(nobody, { computer: "X", profile: "Y" }, new FakeServer()), false);
});

test("names: knownComputers lists each computer once, from old and new labels alike", async () => {
  const { server, a, b, c } = await world();
  await setDeviceNames(b, { computer: "Desk", profile: "Work" }, server);
  await setDeviceNames(c, { computer: "Desk", profile: "Personal" }, server);
  const view = await refreshDevices(a, server, NOW + 1);
  assert.deepEqual(knownComputers(view.cache), ["A", "Desk"]);
  assert.deepEqual(knownComputers(await loadCache(a)), ["A", "Desk"]);
});

/* The command envelope, docs/SYNC.md section 5 ------------------------------------ */

test("command envelope: opens only for its account, target, key and command id", async () => {
  const { key } = await createDataKey({ keyId: "key-1" });
  const context = { accountId: "acct", targetDeviceId: "dev-b", keyId: "key-1", commandId: "c".repeat(22) };
  const command: Command = { v: 1, op: "close", tabs: [{ w: 0, t: 1, url: "https://example.com/" }] };
  const blob = await sealCommand(key, context, command);
  assert.deepEqual(await openCommand(key, context, blob), command);
  for (const wrong of [
    { ...context, targetDeviceId: "dev-c" },
    { ...context, commandId: "d".repeat(22) },
    { ...context, accountId: "other" },
    { ...context, keyId: "key-2" },
  ]) {
    assert.equal(await openCommand(key, wrong, blob), null, JSON.stringify(wrong));
  }
  assert.equal(await openCommand(key, context, "not-an-envelope"), null);
});

test("command envelope: gzip over 1 KB only", async () => {
  const { key } = await createDataKey({ keyId: "key-1" });
  const context = { accountId: "acct", targetDeviceId: "dev-b", keyId: "key-1", commandId: "c".repeat(22) };
  const small: Command = { v: 1, op: "open", window: "new", tabs: [{ url: "https://example.com/", title: "", pinned: false }] };
  const big: Command = {
    v: 1,
    op: "open",
    window: { w: 2, firstUrl: "https://example.com/", count: 12 },
    tabs: Array.from({ length: 40 }, (_, i) => ({ url: `https://example.com/page/${i}`, title: `Page ${i}`, pinned: i === 0 })),
  };
  assert.ok(JSON.stringify(small).length <= GZIP_OVER_BYTES && JSON.stringify(big).length > GZIP_OVER_BYTES);
  const flags = (blob: string): number => (fromBase64Url(blob) as Uint8Array)[5] as number;
  assert.equal(flags(await sealCommand(key, context, small)), 0);
  const sealedBig = await sealCommand(key, context, big);
  assert.equal(flags(sealedBig), 1);
  assert.deepEqual(await openCommand(key, context, sealedBig), big);
});

test("command plaintext: the two shapes parse, anything else is refused whole", () => {
  assert.deepEqual(parseCommand({ v: 1, op: "open", window: "new", tabs: [{ url: "https://example.com/" }] }), {
    v: 1,
    op: "open",
    window: "new",
    tabs: [{ url: "https://example.com/", title: "", pinned: false }],
  });
  for (const bad of [
    null,
    { v: 2, op: "open", window: "new", tabs: [{ url: "https://example.com/" }] },
    { v: 1, op: "delete", tabs: [{ url: "https://example.com/" }] },
    { v: 1, op: "open", window: "new", tabs: [] },
    { v: 1, op: "open", window: "old", tabs: [{ url: "https://example.com/" }] },
    { v: 1, op: "open", window: { w: -1, firstUrl: "", count: 1 }, tabs: [{ url: "https://example.com/" }] },
    { v: 1, op: "open", window: "new", tabs: [{ url: "" }] },
    { v: 1, op: "open", window: "new", tabs: [{ url: "https://example.com/", pinned: "yes" }] },
    { v: 1, op: "close", tabs: [{ w: 0, t: 1.5, url: "https://example.com/" }] },
    { v: 1, op: "close", tabs: [{ w: 0, t: 1 }] },
  ]) {
    assert.equal(parseCommand(bad), null, JSON.stringify(bad));
  }
});

/* Window matching and the close safety check --------------------------------------- */

const LAYOUT: LocalWindow[] = [
  { windowId: 11, tabs: [{ tabId: 1, url: "https://x/1" }, { tabId: 2, url: "https://x/2" }] },
  { windowId: 12, tabs: [{ tabId: 3, url: "https://y/1" }, { tabId: 4, url: "https://y/2" }, { tabId: 5, url: "https://y/2" }] },
];

test("window matching: position with first address and count, then first address, then a new window", () => {
  assert.deepEqual(matchWindow(LAYOUT, { w: 1, firstUrl: "https://y/1", count: 3 }), { window: LAYOUT[1], how: "position" });
  // Window 1 gained a tab since the sender looked: the count no longer matches.
  assert.deepEqual(matchWindow(LAYOUT, { w: 1, firstUrl: "https://y/1", count: 2 }), { window: LAYOUT[1], how: "first_address" });
  // Windows changed order: position 0 is now another window, found by its first address.
  assert.deepEqual(matchWindow(LAYOUT, { w: 0, firstUrl: "https://y/1", count: 3 }), { window: LAYOUT[1], how: "first_address" });
  assert.deepEqual(matchWindow(LAYOUT, { w: 5, firstUrl: "https://z/1", count: 1 }), { window: null, how: "new" });
  assert.deepEqual(matchWindow(LAYOUT, "new"), { window: null, how: "new" });
});

test("close safety: a tab closes only where the command says, or as the only tab with that address in the window", () => {
  assert.deepEqual(planClose(LAYOUT, [{ w: 0, t: 1, url: "https://x/2" }]), { tabIds: [2], notFound: 0 });
  // Moved within its window but unique there: still found.
  assert.deepEqual(planClose(LAYOUT, [{ w: 0, t: 0, url: "https://x/2" }]), { tabIds: [2], notFound: 0 });
  // Moved, and two tabs carry the address: neither is guessed at.
  assert.deepEqual(planClose(LAYOUT, [{ w: 1, t: 0, url: "https://y/2" }]), { tabIds: [], notFound: 1 });
  // At its position with a duplicate elsewhere in the window: that one only.
  assert.deepEqual(planClose(LAYOUT, [{ w: 1, t: 2, url: "https://y/2" }]), { tabIds: [5], notFound: 0 });
  // Gone, another window, or no such window: left alone and counted.
  assert.deepEqual(
    planClose(LAYOUT, [
      { w: 0, t: 0, url: "https://gone/" },
      { w: 0, t: 0, url: "https://y/1" },
      { w: 9, t: 0, url: "https://x/1" },
    ]),
    { tabIds: [], notFound: 3 },
  );
  // One tab is never closed twice for two entries.
  assert.deepEqual(planClose(LAYOUT, [{ w: 0, t: 1, url: "https://x/2" }, { w: 0, t: 1, url: "https://x/2" }]), { tabIds: [2], notFound: 1 });
});

/* This browser to this browser -------------------------------------------------- */

test("this browser to this browser, copy: new tabs asleep in that window, none brought to the front, with Undo", async () => {
  const a = browser([["https://example.com/a1", "https://example.com/a2"], ["https://example.com/b1"]]);
  const result = await transferTabs(a, [pick(THIS_BROWSER, 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: THIS_BROWSER, w: 1 }, false);
  assert.equal(result.done, 1);
  assert.equal(result.pending, 0);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(urlsOf(a), [["https://example.com/a1", "https://example.com/a2"], ["https://example.com/b1", "https://example.com/a2"]]);
  const target = a.state.windows[1]?.tabs ?? [];
  assert.equal(target[0]?.active, true, "the window keeps the tab it had in front");
  assert.equal(target[1]?.active, false);
  assert.equal(target[1]?.discarded, true, "created asleep");
  assert.ok(result.undo);
  await result.undo?.();
  assert.deepEqual(urlsOf(a), [["https://example.com/a1", "https://example.com/a2"], ["https://example.com/b1"]]);
});

test("this browser to this browser, copy to a new window, with an unopenable address reported", async () => {
  const a = browser([["https://example.com/a1", "chrome://settings/"]]);
  const result = await transferTabs(
    a,
    [pick(THIS_BROWSER, 0, 0, "https://example.com/a1"), pick(THIS_BROWSER, 0, 1, "chrome://settings/")],
    { deviceId: THIS_BROWSER, w: "new" },
    false,
  );
  assert.equal(result.done, 1);
  assert.deepEqual(result.failed, [{ url: "chrome://settings/", reason: "unopenable" }]);
  assert.equal(a.state.windows.length, 2);
  assert.deepEqual(urlsOf(a)[1], ["https://example.com/a1"]);
  assert.ok(a.opened.every((page) => !page.startsWith("placeholder")), "no placeholder page: the result says it");
  await result.undo?.();
  assert.equal(a.state.windows.length, 1, "undo closes what it opened, and the new window with it");
});

test("this browser to this browser, move: tabs.move keeps the tab itself; Undo puts it back", async () => {
  const a = browser([["https://example.com/a1", "https://example.com/a2", "https://example.com/a3"], ["https://example.com/b1"]]);
  const id = liveId(a, "https://example.com/a2");
  const result = await transferTabs(a, [pick("dev-own", 0, 1, "https://example.com/a2", { tabId: id })], { deviceId: THIS_BROWSER, w: 1 }, true);
  assert.equal(result.done, 1);
  assert.ok(a.calls.some((entry) => entry.method === "moveTabs"));
  assert.ok(!a.calls.some((entry) => entry.method === "removeTabs"), "a local move closes nothing");
  assert.deepEqual(urlsOf(a), [["https://example.com/a1", "https://example.com/a3"], ["https://example.com/b1", "https://example.com/a2"]]);
  assert.equal(liveId(a, "https://example.com/a2"), id, "the same tab, not a copy");
  await result.undo?.();
  assert.deepEqual(urlsOf(a), [["https://example.com/a1", "https://example.com/a2", "https://example.com/a3"], ["https://example.com/b1"]]);
});

test("this browser to this browser, move to a new window: the blank tab goes, and Undo survives the old window closing", async () => {
  const a = browser([["https://example.com/a1"], ["https://example.com/b1"]]);
  const result = await transferTabs(a, [pick(THIS_BROWSER, 1, 0, "https://example.com/b1", { tabId: liveId(a, "https://example.com/b1") })], { deviceId: THIS_BROWSER, w: "new" }, true);
  assert.equal(result.done, 1);
  assert.deepEqual(urlsOf(a), [["https://example.com/a1"], ["https://example.com/b1"]], "window 2 emptied and closed, the new one holds b1 alone");
  await result.undo?.();
  assert.deepEqual(urlsOf(a).flat().sort(), ["https://example.com/a1", "https://example.com/b1"]);
});

test("this browser to this browser: a tab that has gone, or a window that does not exist, fails as not_found", async () => {
  const a = browser([["https://example.com/a1"]]);
  const gone = await transferTabs(a, [pick(THIS_BROWSER, 0, 0, "https://example.com/x", { tabId: 999 })], { deviceId: THIS_BROWSER, w: 0 }, true);
  assert.deepEqual(gone.failed, [{ url: "https://example.com/x", reason: "not_found" }]);
  const nowhere = await transferTabs(a, [pick(THIS_BROWSER, 0, 0, "https://example.com/a1")], { deviceId: THIS_BROWSER, w: 4 }, false);
  assert.deepEqual(nowhere.failed, [{ url: "https://example.com/a1", reason: "not_found" }]);
  assert.deepEqual(await transferTabs(a, [], { deviceId: THIS_BROWSER, w: 0 }, false), { done: 0, pending: 0, failed: [] });
});

/* Another device to this browser ---------------------------------------------------- */

test("another device to this browser, copy: here at once, asleep; nothing is asked of the other device; no Undo", async () => {
  const { server, a, b } = await world();
  const result = await transferTabs(a, [pick("dev-b", 0, 1, "https://example.org/b2")], { deviceId: "dev-a", w: 0 }, false, server, NOW);
  assert.equal(result.done, 1);
  assert.equal(result.undo, undefined, "no Undo when another device is involved");
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2", "https://example.org/b2"]);
  assert.equal(server.commands.size, 0);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1", "https://example.org/b2", "https://example.org/b3"]]);
});

test("another device to this browser, move: created here first, then a close the other device applies on its next poll", async () => {
  const { server, a, b } = await world();
  const result = await transferTabs(a, [pick("dev-b", 0, 1, "https://example.org/b2")], { deviceId: "dev-a", w: "new" }, true, server, NOW);
  assert.equal(result.done, 1);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(urlsOf(a)[2], ["https://example.org/b2"]);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2", "https://example.org/b3"], "untouched until B polls");

  const polled = await pollInboxOnOpen(b, server, NOW + 1000);
  assert.equal(polled.result.applied, 1);
  assert.deepEqual(polled.notices.map((n) => ({ op: n.op, closed: n.closed, notFound: n.notFound, from: n.senderDeviceId })), [
    { op: "close", closed: 1, notFound: 0, from: "dev-a" },
  ]);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b3"]);
  assert.equal([...server.commands.values()][0]?.status, "done");
});

test("another device to this browser, move, with a refused address: only what opened here is closed there", async () => {
  const { server, a, b } = await world(undefined, [["https://example.org/b1", "file:///home/x.txt"]]);
  const result = await transferTabs(
    a,
    [pick("dev-b", 0, 0, "https://example.org/b1"), pick("dev-b", 0, 1, "file:///home/x.txt")],
    { deviceId: "dev-a", w: 0 },
    true,
    server,
    NOW,
  );
  assert.equal(result.done, 1);
  assert.deepEqual(result.failed, [{ url: "file:///home/x.txt", reason: "unopenable" }]);
  await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(urlsOf(b)[0], ["file:///home/x.txt"], "the file tab stays where it is");
});

/* This browser to another device ----------------------------------------------------- */

test("this browser to another device, copy: an open the target applies asleep in the matching window, then uploads", async () => {
  const { server, a, b } = await world();
  const result = await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  assert.deepEqual(result, { done: 0, pending: 1, failed: [] });
  const counterBefore = server.devices.get("dev-b")?.counter ?? 0;

  const polled = await pollInbox(b, server, NOW + 1000);
  assert.equal(polled.applied, 1);
  assert.equal(polled.notices[0]?.window, "position");
  assert.equal(polled.notices[0]?.opened, 1);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2", "https://example.org/b3", "https://example.com/a2"]);
  const added = b.state.windows[0]?.tabs?.[3];
  assert.equal(added?.discarded, true);
  assert.equal(added?.active, false);
  assert.equal(server.devices.get("dev-b")?.counter, counterBefore + 1, "uploads at once so the sender sees it");
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"], "a copy leaves the source");
  // Applied once: a second poll finds nothing.
  assert.equal((await pollInbox(b, server, NOW + 2000)).applied, 0);
});

test("this browser to another device, move: the source closes only after the copy is in the target's record", async () => {
  const { server, a, b } = await world();
  const result = await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: "dev-b", w: "new" }, true, server, NOW);
  assert.equal(result.pending, 1);
  assert.equal((await loadMoves(a)).length, 1);

  // Before B has looked: nothing closes here.
  let moves = (await pollInbox(a, server, NOW + 500)).moves;
  assert.equal(moves.waiting, 1);
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"]);

  await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(urlsOf(b)[1], ["https://example.com/a2"], "a new window on B");

  moves = (await pollInbox(a, server, NOW + 2000)).moves;
  assert.deepEqual(moves, { completed: 1, closed: 1, leftOpen: 0, expired: 0, waiting: 0 });
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1"]);
  assert.deepEqual(await loadMoves(a), []);
});

test("this browser to another device, move: done but not yet in the record waits; a tab changed meanwhile is left open", async () => {
  const { server, a, b } = await world();
  const id = liveId(a, "https://example.com/a2");
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: id })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  // B applies, but its upload does not get through.
  const realPut = server.putRecord.bind(server);
  server.putRecord = async () => ({ ok: false, error: { code: "offline", status: 0 } });
  await pollInbox(b, server, NOW + 1000);
  server.putRecord = realPut;
  let moves = await checkMoves(a, server, NOW + 2000);
  assert.equal(moves.waiting, 1, "done, but the copy is not in B's record yet");
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"]);

  // B's upload goes through; meanwhile the person navigated the source tab.
  await runSync(b, server, NOW + 10 * 60_000);
  await a.updateTab(id, { url: "https://example.com/somewhere-else" });
  moves = await checkMoves(a, server, NOW + 11 * 60_000);
  assert.deepEqual(moves, { completed: 1, closed: 0, leftOpen: 1, expired: 0, waiting: 0 });
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/somewhere-else"]);
});

test("this browser to another device: an address no browser opens is refused here and never sent", async () => {
  const { server, a } = await world([["https://example.com/a1", "javascript:alert(1)"]]);
  const result = await transferTabs(
    a,
    [pick("dev-a", 0, 0, "https://example.com/a1"), pick("dev-a", 0, 1, "javascript:alert(1)")],
    { deviceId: "dev-b", w: "new" },
    true,
    server,
    NOW,
  );
  assert.equal(result.pending, 1);
  assert.deepEqual(result.failed, [{ url: "javascript:alert(1)", reason: "unopenable" }]);
  assert.deepEqual((await loadMoves(a))[0]?.source.tabs, [{ tabId: liveId(a, "https://example.com/a1"), url: "https://example.com/a1" }]);
});

test("this browser to another device: a refused address never shows in the target's record, so its source stays, and the move expires", async () => {
  const { server, a, b } = await world([["https://example.com/a1", "file:///home/notes.txt"]]);
  await transferTabs(a, [pick("dev-a", 0, 1, "file:///home/notes.txt", { tabId: liveId(a, "file:///home/notes.txt") })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  const polled = await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(polled.notices[0]?.refused, [{ url: "file:///home/notes.txt", reason: "unopenable" }]);
  assert.equal((await checkMoves(a, server, NOW + 2000)).waiting, 1);
  const expired = await checkMoves(a, server, NOW + MOVE_TTL_MS + DAY);
  assert.deepEqual(expired, { completed: 0, closed: 0, leftOpen: 1, expired: 1, waiting: 0 });
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "file:///home/notes.txt"]);
  assert.deepEqual((await loadState(a))?.lastError, { code: "move_expired", at: NOW + MOVE_TTL_MS + DAY, tabs: 1 });
});

test("a pending move that is never picked up expires after 14 days with a note, and its source stays", async () => {
  const { server, a } = await world();
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  assert.equal((await checkMoves(a, server, NOW + 13 * DAY)).waiting, 1);
  const expired = await checkMoves(a, server, NOW + 15 * DAY);
  assert.equal(expired.expired, 1);
  assert.equal((await loadState(a))?.lastError?.code, "move_expired");
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"]);
  assert.deepEqual(await loadMoves(a), []);
});

test("a pending move whose command the server no longer has is dropped, its source untouched", async () => {
  const { server, a } = await world();
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  server.commands.clear();
  assert.equal((await checkMoves(a, server, NOW + 1000)).expired, 1);
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"]);
});

/* Another device to another device ------------------------------------------------- */

test("another device to another device, copy: an open to the target only", async () => {
  const { server, a, b, c } = await world();
  const result = await transferTabs(a, [pick("dev-b", 0, 0, "https://example.org/b1")], { deviceId: "dev-c", w: 0 }, false, server, NOW);
  assert.deepEqual(result, { done: 0, pending: 1, failed: [] });
  await pollInbox(c, server, NOW + 1000);
  assert.deepEqual(urlsOf(c)[0], ["https://example.net/c1", "https://example.org/b1"]);
  assert.equal((await pollInbox(b, server, NOW + 1000)).applied, 0);
  assert.deepEqual(await loadMoves(a), []);
});

test("another device to another device, move: once the copy is in C's record, B is sent the close", async () => {
  const { server, a, b, c } = await world();
  await transferTabs(a, [pick("dev-b", 0, 2, "https://example.org/b3")], { deviceId: "dev-c", w: "new" }, true, server, NOW);
  assert.equal((await pollInbox(b, server, NOW + 500)).applied, 0, "nothing for B before C has the copy");
  await pollInbox(c, server, NOW + 1000);
  const moves = (await pollInbox(a, server, NOW + 2000)).moves;
  assert.deepEqual(moves, { completed: 1, closed: 1, leftOpen: 0, expired: 0, waiting: 0 });
  const polled = await pollInbox(b, server, NOW + 3000);
  assert.equal(polled.notices[0]?.closed, 1);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2"]);
  assert.deepEqual(urlsOf(c)[1], ["https://example.org/b3"]);
});

/* Applying, on the target ------------------------------------------------------------ */

test("open on the target: a window that changed is found by its first address, else a new window", async () => {
  const { server, a, b } = await world();
  // A sends to B's window 0 as A last saw it: three tabs.
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  // Meanwhile B opens a tab there, so the count no longer matches.
  await b.createTab({ windowId: 1, url: "https://example.org/b4" });
  let polled = await pollInbox(b, server, NOW + 1000);
  assert.equal(polled.notices[0]?.window, "first_address");
  assert.deepEqual(urlsOf(b)[0]?.at(-1), "https://example.com/a1");

  await refreshDevices(a, server, NOW + 2000);
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2")], { deviceId: "dev-b", w: 0 }, false, server, NOW + 3000);
  // Now B's window is gone altogether, replaced by another.
  b.state.windows = [window_({ id: 9, focused: true, tabs: [tab({ id: 900, url: "https://example.org/other", active: true })] })];
  polled = await pollInbox(b, server, NOW + 4000);
  assert.equal(polled.notices[0]?.window, "new");
  assert.deepEqual(urlsOf(b), [["https://example.org/other"], ["https://example.com/a2"]]);
});

test("close on the target: a stale command closes nothing it cannot place, and counts it", async () => {
  const { server, a, b } = await world();
  // B's tabs moved on: b2 is gone, b3 moved but is unique.
  const sent = await sendCommand(
    a,
    server,
    "dev-b",
    {
      v: 1,
      op: "close",
      tabs: [
        { w: 0, t: 1, url: "https://example.org/b2" },
        { w: 0, t: 0, url: "https://example.org/b3" },
        { w: 3, t: 0, url: "https://example.org/b1" },
      ],
    },
    NOW,
  );
  assert.equal(sent.ok, true);
  await b.removeTabs([liveId(b, "https://example.org/b2")]);
  const polled = await pollInbox(b, server, NOW + 1000);
  assert.deepEqual({ closed: polled.notices[0]?.closed, notFound: polled.notices[0]?.notFound }, { closed: 1, notFound: 2 });
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1"]);
});

test("a command whose done was lost is not applied a second time", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  const realDone = server.markCommandDone.bind(server);
  server.markCommandDone = async () => ({ ok: false, error: { code: "offline", status: 0 } });
  assert.equal((await pollInbox(b, server, NOW + 1000)).applied, 1);
  server.markCommandDone = realDone;
  assert.equal((await pollInbox(b, server, NOW + 2000)).applied, 0);
  assert.equal(urlsOf(b)[0]?.filter((url) => url === "https://example.com/a1").length, 1);
  assert.equal([...server.commands.values()][0]?.status, "done", "said done again on the second poll");
});

test("a command that will not open is marked done, counted, and opens nothing", async () => {
  const { server, a, b } = await world();
  const token = "tok-x";
  server.tokens.set(token, "dev-a");
  await server.sendCommand(token, "dev-b", { commandId: "z".repeat(22), keyId: server.key?.keyId as string, blob: "AAAA" });
  const polled = await pollInbox(b, server, NOW + 1000);
  assert.deepEqual({ applied: polled.applied, unreadable: polled.unreadable }, { applied: 0, unreadable: 1 });
  assert.equal(server.commands.get("z".repeat(22))?.status, "done");
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2", "https://example.org/b3"]);
  void a;
});

test("notices wait for the next page: the background's poll, then the page's, each read once", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  await pollInbox(b, server, NOW + 1000); // the alarm, with no page open
  const first = await pollInboxOnOpen(b, server, NOW + 2000);
  assert.equal(first.notices.length, 1);
  assert.equal(first.notices[0]?.opened, 1);
  assert.equal((await pollInboxOnOpen(b, server, NOW + 3000)).notices.length, 0);
});

test("not signed in with the key: the inbox asks nothing, and transfers to or from other devices fail as not_ready", async () => {
  const a = browser([["https://example.com/a1"]]);
  const server = new FakeServer();
  const polled = await pollInbox(a, server, NOW);
  assert.equal(polled.ready, false);
  assert.equal(server.calls.length, 0);
  const result = await transferTabs(a, [pick(THIS_BROWSER, 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: "new" }, false, server, NOW);
  assert.deepEqual(result.failed, [{ url: "https://example.com/a1", reason: "not_ready" }]);
});

test("a transport failure on send is reported per tab, and a move records nothing to wait on", async () => {
  const { server, a } = await world();
  server.offline = true;
  const result = await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: "new" }, true, server, NOW);
  assert.deepEqual(result.failed, [{ url: "https://example.com/a1", reason: "transport" }]);
  assert.deepEqual(await loadMoves(a), []);
});

/* Alarm and cleanup ------------------------------------------------------------------- */

test("the inbox alarm runs every 5 minutes while signed in with the key, and goes on sign out", async () => {
  const { server, a } = await world();
  assert.deepEqual(a.alarms.get(ALARM_INBOX), { delayInMinutes: INBOX_MINUTES, periodInMinutes: INBOX_MINUTES });
  assert.equal(await ensureInboxAlarm(a), true);
  assert.equal((await signOut(a, server)).ok, true);
  assert.equal(a.alarms.has(ALARM_INBOX), false);
  assert.equal(await ensureInboxAlarm(a), false);
  const fresh = browser([["https://example.com/"]]);
  assert.equal(await ensureInboxAlarm(fresh), false);
  assert.equal(fresh.alarms.has(ALARM_INBOX), false);
});

test("sign out forgets pending moves and notices; removing a device drops the moves that wait on it", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  await transferTabs(a, [pick("dev-b", 0, 0, "https://example.org/b1")], { deviceId: "dev-c", w: 0 }, true, server, NOW);
  assert.equal((await loadMoves(a)).length, 2);
  assert.equal((await removeDevice(a, server, "dev-b", NOW)).ok, true);
  assert.deepEqual(await loadMoves(a), [], "one waited on B as target, the other was to close tabs on B");
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-c", w: 0 }, true, server, NOW);
  await signOut(a, server);
  const stored = await a.storageGet({ [MOVES_KEY]: null as unknown, [INBOX_KEY]: null as unknown });
  assert.equal(stored[MOVES_KEY], null);
  assert.equal(stored[INBOX_KEY], null);
  void b;
});

test("the background polls the inbox on its own alarm", async () => {
  const { onInboxAlarm, ALARM_INBOX: name } = await import("../../src/background/sync.js");
  assert.equal(name, "tabspack-sync-inbox");
  assert.equal(typeof onInboxAlarm, "function");
});

/* From the audit of T-723 and T-724 ------------------------------------------------ */

/** Every command on the server, opened with A's key, in the order they were sent. */
async function openedCommands(server: FakeServer, holder: FakeAdapter): Promise<{ id: string; target: string; command: Command | null }[]> {
  const state = await loadState(holder);
  const key = await holder.keyGet("data");
  const out: { id: string; target: string; command: Command | null }[] = [];
  for (const [id, stored] of server.commands) {
    const context = { accountId: state?.accountId ?? "", targetDeviceId: stored.target, keyId: stored.keyId, commandId: id };
    out.push({ id, target: stored.target, command: stored.blob === "" || !key ? null : await openCommand(key, context, stored.blob) });
  }
  return out;
}

function failPutsOn(server: FakeServer): () => void {
  const real = server.putRecord.bind(server);
  server.putRecord = async () => ({ ok: false, error: { code: "offline", status: 0 } });
  return () => {
    server.putRecord = real;
  };
}

test("audit 1: a target that already had the address confirms nothing until the count of it rises by what was sent", async () => {
  const { server, a, b } = await world(undefined, [["https://example.org/b1", "https://example.com/a2"]]);
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  assert.deepEqual((await loadMoves(a))[0]?.baseline, { "https://example.com/a2": 1 }, "B's record held one when the move was sent");
  // B applies and marks done, but its upload does not get through: its record still shows its own a2.
  const restore = failPutsOn(server);
  await pollInbox(b, server, NOW + 1000);
  restore();
  assert.equal((await checkMoves(a, server, NOW + 2000)).waiting, 1, "the old a2 on B is not the copy");
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"]);
  await runSync(b, server, NOW + 10 * 60_000);
  assert.deepEqual(await checkMoves(a, server, NOW + 11 * 60_000), { completed: 1, closed: 1, leftOpen: 0, expired: 0, waiting: 0 });
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1"]);
});

test("audit 1: an address the target refused, which it already had open, never confirms and the source stays", async () => {
  const notes = "file:///home/notes.txt";
  const { server, a, b } = await world([["https://example.com/a1", notes]], [["https://example.org/b1", notes]]);
  await transferTabs(a, [pick("dev-a", 0, 1, notes, { tabId: liveId(a, notes) })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  const polled = await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(polled.notices[0]?.refused, [{ url: notes, reason: "unopenable" }]);
  assert.equal((await checkMoves(a, server, NOW + 2000)).waiting, 1);
  assert.equal((await checkMoves(a, server, NOW + MOVE_TTL_MS + DAY)).expired, 1);
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", notes], "the only copy on A stays");
});

test("audit 1: a command the target could not read is marked done and confirms nothing, even where the address is open", async () => {
  const { server, a, b } = await world(undefined, [["https://example.org/b1", "https://example.com/a2"]]);
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2", { tabId: liveId(a, "https://example.com/a2") })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  const stored = [...server.commands.values()][0];
  assert.ok(stored);
  stored.blob = "AAAA";
  assert.equal((await pollInbox(b, server, NOW + 1000)).unreadable, 1);
  assert.equal(stored.status, "done");
  assert.equal((await checkMoves(a, server, NOW + 2000)).waiting, 1);
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1", "https://example.com/a2"]);
});

test("audit 1: a move within one remote device works, and its close never takes the copy", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-b", 0, 1, "https://example.org/b2")], { deviceId: "dev-b", w: "new" }, true, server, NOW);
  // Before B applies anything, its record holds the source itself: that is the baseline, not the copy.
  assert.deepEqual((await loadMoves(a))[0]?.baseline, { "https://example.org/b2": 1 });
  assert.equal((await checkMoves(a, server, NOW + 500)).waiting, 1);
  await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1", "https://example.org/b2", "https://example.org/b3"], ["https://example.org/b2"]]);
  assert.equal((await checkMoves(a, server, NOW + 2000)).completed, 1);
  const close = (await openedCommands(server, a)).at(-1)?.command;
  assert.deepEqual(close && close.op === "close" ? close.tabs : null, [{ w: 0, t: 1, url: "https://example.org/b2", keep: 1 }]);
  await pollInbox(b, server, NOW + 3000);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1", "https://example.org/b3"], ["https://example.org/b2"]], "moved, not lost");
});

test("audit 1: a move within one remote device whose copy was refused closes nothing there", async () => {
  const notes = "file:///home/x.txt";
  const { server, a, b } = await world(undefined, [["https://example.org/b1", notes]]);
  await transferTabs(a, [pick("dev-b", 0, 1, notes)], { deviceId: "dev-b", w: "new" }, true, server, NOW);
  await pollInbox(b, server, NOW + 1000);
  assert.equal((await checkMoves(a, server, NOW + 2000)).waiting, 1, "the source in B's record is not a copy");
  await pollInbox(b, server, NOW + 3000);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1", notes]]);
});

test("audit 1: keep stops a close from taking the last tab with the address on the device", () => {
  // The copy was closed by hand before the close arrived: only the source is left.
  assert.deepEqual(planClose(LAYOUT, [{ w: 0, t: 1, url: "https://x/2", keep: 1 }]), { tabIds: [], notFound: 1 });
  // With the copy still open elsewhere on the device, the source goes.
  const both: LocalWindow[] = [...LAYOUT, { windowId: 13, tabs: [{ tabId: 9, url: "https://x/2" }] }];
  assert.deepEqual(planClose(both, [{ w: 0, t: 1, url: "https://x/2", keep: 1 }]), { tabIds: [2], notFound: 0 });
  assert.deepEqual(parseCommand({ v: 1, op: "close", tabs: [{ w: 0, t: 1, url: "https://x/2", keep: 1 }] }), {
    v: 1,
    op: "close",
    tabs: [{ w: 0, t: 1, url: "https://x/2", keep: 1 }],
  });
  assert.equal(parseCommand({ v: 1, op: "close", tabs: [{ w: 0, t: 1, url: "https://x/2", keep: -1 }] }), null);
});

test("audit 1: two moves of one address to one target are not both confirmed by one copy", async () => {
  const { server, a, b } = await world([["https://example.com/a1", "https://example.com/x"], ["https://example.com/x"]]);
  const ids = a.state.windows.flatMap((win) => (win.tabs ?? []).filter((t) => t.url === "https://example.com/x").map((t) => t.id as number));
  await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/x", { tabId: ids[0] })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  await transferTabs(a, [pick("dev-a", 1, 0, "https://example.com/x", { tabId: ids[1] })], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  // B applies only the first; the second is refused when its window is gone (simulated by dropping it).
  const second = [...server.commands.keys()][1] as string;
  const command = server.commands.get(second);
  server.commands.delete(second);
  await pollInbox(b, server, NOW + 1000);
  if (command) server.commands.set(second, { ...command, status: "done", blob: "" });
  const moves = await checkMoves(a, server, NOW + 2000);
  assert.equal(moves.closed, 1, "one copy arrived, one source closed");
  assert.equal(urlsOf(a).flat().filter((url) => url === "https://example.com/x").length, 1);
});

test("audit 2: two inbox polls at once apply an open once", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  const [first, second] = await Promise.all([pollInbox(b, server, NOW + 1000), pollInbox(b, server, NOW + 1000)]);
  assert.equal(first.applied + second.applied, 1);
  assert.equal([first.busy, second.busy].filter(Boolean).length, 1, "one of them found the lease taken");
  assert.equal(urlsOf(b)[0]?.filter((url) => url === "https://example.com/a1").length, 1);
  // The lease is let go: the next poll runs.
  assert.equal((await pollInbox(b, server, NOW + 2000)).busy, undefined);
});

/** A stand-in for the browser's Web Locks, `ifAvailable` only, as the inbox asks for them. */
function fakeLocks(): { held: Set<string>; request: (name: string, options: { ifAvailable: true }, callback: (lock: unknown) => Promise<unknown>) => Promise<unknown> } {
  const held = new Set<string>();
  return {
    held,
    async request(name, _options, callback) {
      if (held.has(name)) return await callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

async function withLocks<T>(locks: ReturnType<typeof fakeLocks>, run: () => Promise<T>): Promise<T> {
  // Node 20 has no navigator at all; node 22 has one without locks.
  const g = globalThis as unknown as Record<string, unknown>;
  const hadNavigator = g["navigator"] !== undefined;
  if (!hadNavigator) Object.defineProperty(g, "navigator", { value: {}, configurable: true, writable: true });
  const nav = g["navigator"] as Record<string, unknown>;
  Object.defineProperty(nav, "locks", { value: locks, configurable: true });
  try {
    return await run();
  } finally {
    delete nav["locks"];
    if (!hadNavigator) delete g["navigator"];
  }
}

test("audit 3: with Web Locks the lock decides, not a lease left in storage by a run that died", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  await b.storageSet({ [INBOX_KEY]: { applied: {}, notices: [], lease: { owner: "dead", expires: NOW + 10 * 60_000 } } });
  const locks = fakeLocks();
  const result = await withLocks(locks, () => pollInbox(b, server, NOW + 1000));
  assert.equal(result.busy, undefined);
  assert.equal(result.applied, 1);
  assert.equal(locks.held.size, 0, "let go when the run ends");
  const stored = (await b.storageGetAll())[INBOX_KEY] as { lease?: unknown };
  assert.equal(stored.lease, undefined, "no lease is left behind in storage");
});

test("audit 3: while another context holds the Web Lock, a poll does nothing, however long that run takes", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  const locks = fakeLocks();
  locks.held.add(INBOX_LOCK);
  // Long past the storage lease's 2 minutes: the lock still holds.
  const result = await withLocks(locks, () => pollInbox(b, server, NOW + 30 * 60_000));
  assert.equal(result.busy, true);
  assert.equal(result.applied, 0);
  assert.equal(urlsOf(b)[0]?.filter((url) => url === "https://example.com/a1").length ?? 0, 0);
  locks.held.clear();
  const after = await withLocks(locks, () => pollInbox(b, server, NOW + 31 * 60_000));
  assert.equal(after.applied, 1);
});

test("audit 3: two polls at once under Web Locks apply an open once", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  const [first, second] = await withLocks(fakeLocks(), () =>
    Promise.all([pollInbox(b, server, NOW + 1000), pollInbox(b, server, NOW + 1000)]),
  );
  assert.equal(first.applied + second.applied, 1);
  assert.equal(urlsOf(b)[0]?.filter((url) => url === "https://example.com/a1").length, 1);
});

test("audit 2: two move checks at once send one close", async () => {
  const { server, a, b, c } = await world();
  await transferTabs(a, [pick("dev-b", 0, 2, "https://example.org/b3")], { deviceId: "dev-c", w: "new" }, true, server, NOW);
  await pollInbox(c, server, NOW + 1000);
  const before = server.count("sendCommand");
  await Promise.all([checkMoves(a, server, NOW + 2000), checkMoves(a, server, NOW + 2000)]);
  assert.equal(server.count("sendCommand") - before, 1);
  const closes = (await openedCommands(server, a)).filter((entry) => entry.target === "dev-b");
  assert.equal(closes.length, 1);
  await pollInbox(b, server, NOW + 3000);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2"]);
});

test("audit 2: a close saved before sending goes out once, under its id, after a lost answer or a failed send", async () => {
  const { server, a, b, c } = await world();
  await transferTabs(a, [pick("dev-b", 0, 2, "https://example.org/b3")], { deviceId: "dev-c", w: "new" }, true, server, NOW);
  await pollInbox(c, server, NOW + 1000);
  // The close reaches the server but its answer is lost.
  const real = server.sendCommand.bind(server);
  server.sendCommand = async (...args) => {
    await real(...args);
    return { ok: false, error: { code: "offline", status: 0 } };
  };
  let moves = await checkMoves(a, server, NOW + 2000);
  assert.equal(moves.waiting, 1, "kept, with the close saved");
  const saved = (await loadMoves(a))[0]?.closing;
  assert.ok(saved);
  server.sendCommand = real;
  moves = await checkMoves(a, server, NOW + 3000);
  assert.deepEqual(moves, { completed: 1, closed: 1, leftOpen: 0, expired: 0, waiting: 0 });
  const closes = (await openedCommands(server, a)).filter((entry) => entry.target === "dev-b");
  assert.deepEqual(closes.map((entry) => entry.id), [saved.commandId], "the server holds it once, under the saved id");
  await pollInbox(b, server, NOW + 4000);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2"]);
});

test("audit 2: a move recorded while a check runs is not lost when the check saves", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  const real = server.getOutbox.bind(server);
  server.getOutbox = async (...args) => {
    // A page records another move while the background's check is waiting on the server.
    await transferTabs(a, [pick("dev-a", 0, 1, "https://example.com/a2")], { deviceId: "dev-b", w: 0 }, true, server, NOW);
    return real(...args);
  };
  await checkMoves(a, server, NOW + 1000);
  server.getOutbox = real;
  assert.equal((await loadMoves(a)).length, 2);
});

test("audit 4: a 401 in the middle of a poll leaves no inbox store or pending moves behind", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  await transferTabs(b, [pick("dev-b", 0, 0, "https://example.org/b1")], { deviceId: "dev-c", w: 0 }, true, server, NOW);
  assert.equal((await loadMoves(b)).length, 1);
  server.markCommandDone = async () => ({ ok: false, error: { code: "unauthorized", status: 401 } });
  await pollInbox(b, server, NOW + 1000);
  const stored = await b.storageGet({ [INBOX_KEY]: null as unknown, [MOVES_KEY]: null as unknown });
  assert.equal(stored[INBOX_KEY], null, "absorb deleted it and the run did not write it back");
  assert.equal(stored[MOVES_KEY], null);
});

test("audit 4: a 401 while a move check reads the target leaves no pending moves behind", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, true, server, NOW);
  await pollInbox(b, server, NOW + 1000);
  server.getRecord = async () => ({ ok: false, error: { code: "unauthorized", status: 401 } });
  await checkMoves(a, server, NOW + 2000);
  assert.equal((await a.storageGet({ [MOVES_KEY]: null as unknown }))[MOVES_KEY], null);
});

test("audit 5: a command carries its time inside the seal, and one older than 14 days is not applied", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-a", 0, 0, "https://example.com/a1")], { deviceId: "dev-b", w: 0 }, false, server, NOW);
  const sent = (await openedCommands(server, a))[0]?.command;
  assert.equal(sent?.createdAt, NOW);
  const polled = await pollInbox(b, server, NOW + MOVE_TTL_MS + 1000);
  assert.deepEqual({ applied: polled.applied, unreadable: polled.unreadable }, { applied: 0, unreadable: 1 });
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2", "https://example.org/b3"]);
  assert.equal([...server.commands.values()][0]?.status, "done");
});

test("audit 5: a command without its own time is read by the server's time, within the dedupe window only; one from the future is refused", async () => {
  const { server, a, b } = await world();
  const state = await loadState(a);
  const key = (await a.keyGet("data")) as CryptoKey;
  const keyId = server.key?.keyId as string;
  const token = "tok-legacy";
  server.tokens.set(token, "dev-a");
  const legacy = async (id: string, command: Command, createdAt: number): Promise<void> => {
    const blob = await sealCommand(key, { accountId: state?.accountId ?? "", targetDeviceId: "dev-b", keyId, commandId: id }, command);
    server.clock = createdAt;
    await server.sendCommand(token, "dev-b", { commandId: id, keyId, blob });
  };
  const open = (url: string): Command => ({ v: 1, op: "open", window: "new", tabs: [{ url, title: "", pinned: false }] });
  await legacy("l".repeat(22), open("https://example.com/recent"), NOW);
  await legacy("o".repeat(22), open("https://example.com/old"), NOW - MOVE_TTL_MS - DAY);
  await legacy("f".repeat(22), { ...open("https://example.com/future"), createdAt: NOW + 2 * DAY }, NOW);
  const polled = await pollInbox(b, server, NOW + 1000);
  assert.deepEqual({ applied: polled.applied, unreadable: polled.unreadable }, { applied: 1, unreadable: 2 });
  const opened = urlsOf(b).flat();
  assert.ok(opened.includes("https://example.com/recent"));
  assert.ok(!opened.includes("https://example.com/old") && !opened.includes("https://example.com/future"));
});

test("audit 8: renaming a computer sends a rename to the other profiles on it, which follow and keep their own profile names", async () => {
  const { server, a, b, c } = await world();
  await setDeviceNames(a, { computer: "Desk", profile: "Work" }, server);
  await setDeviceNames(b, { computer: "Desk", profile: "Personal" }, server);
  await setDeviceNames(c, { computer: "Laptop", profile: "Default" }, server);
  await setNamesConfirmed(b, false);
  const before = server.commands.size;
  assert.equal(await setDeviceNames(a, { computer: "Office", profile: "Work" }, server, NOW + 1000), true);
  const renames = (await openedCommands(server, a)).slice(before);
  assert.deepEqual(
    renames.map((entry) => ({ target: entry.target, op: entry.command?.op, from: (entry.command as { from?: string }).from, to: (entry.command as { to?: string }).to })),
    [{ target: "dev-b", op: "rename", from: "Desk", to: "Office" }],
    "only B shares the old computer name",
  );
  const counter = server.devices.get("dev-b")?.counter ?? 0;
  assert.equal((await pollInbox(b, server, NOW + 2000)).applied, 1);
  assert.deepEqual(await deviceNames(b), { computer: "Office", profile: "Personal", confirmed: false }, "the naming card's answer is B's own");
  assert.ok((server.devices.get("dev-b")?.counter ?? 0) > counter, "uploaded at once");
  assert.equal((await pollInbox(c, server, NOW + 2000)).applied, 0);
  assert.equal((await deviceNames(c))?.computer, "Laptop");
  const view = await refreshDevices(c, server, NOW + 3000);
  assert.deepEqual(knownComputers(view.cache), ["Office", "Laptop"], "one group, not split");
});

test("audit 8: a rename is ignored by a profile whose computer has another name now, and the first naming sends none", async () => {
  const { server, a, b } = await world();
  // First naming: the old name was never one the person gave.
  const before = server.commands.size;
  await setDeviceNames(a, { computer: "Desk", profile: "Work" }, server);
  await setDeviceNames(b, { computer: "Desk", profile: "Home" }, server);
  assert.equal(server.commands.size, before, "the first naming renames nobody");
  await setDeviceNames(a, { computer: "Office", profile: "Work" }, server, NOW + 1000);
  assert.equal(server.commands.size, before + 1);
  // B was renamed by hand before the rename arrived.
  await setDeviceNames(b, { computer: "Den", profile: "Home" }, server, NOW + 1500);
  await pollInbox(b, server, NOW + 2000);
  assert.equal((await deviceNames(b))?.computer, "Den");
  assert.deepEqual(parseCommand({ v: 1, op: "rename", from: "Desk", to: "" }), null);
  assert.deepEqual(parseCommand({ v: 1, op: "rename", from: "Desk", to: "Office", createdAt: 5 }), {
    v: 1,
    op: "rename",
    from: "Desk",
    to: "Office",
    createdAt: 5,
  });
  assert.equal(parseCommand({ v: 1, op: "open", window: "new", tabs: [{ url: "https://x/" }], createdAt: -1 }), null);
});

/* Tabs parked by a suspender (T-723, owner review): open the page, close the parked tab -- */

const PARKED = "chrome-extension://ahkbmjhfoplmfkpncgoedjgkajkehcgo/suspended.html#ttl=Parked&pos=0&uri=https://example.org/real";
const REAL = "https://example.org/real";

test("suspended: another device to this browser, move: the real page opens here and the parked tab closes there", async () => {
  const { server, a, b } = await world(undefined, [["https://example.org/b1", PARKED]]);
  const result = await transferTabs(a, [pick("dev-b", 0, 1, REAL, { sourceUrl: PARKED })], { deviceId: "dev-a", w: 0 }, true, server, NOW);
  assert.equal(result.done, 1);
  assert.deepEqual(result.failed, []);
  assert.equal(urlsOf(a)[0]?.at(-1), REAL);
  const close = (await openedCommands(server, a)).at(-1)?.command;
  assert.deepEqual(close && close.op === "close" ? close.tabs : null, [{ w: 0, t: 1, url: PARKED }]);
  await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1"]]);
});

test("suspended: this browser to another device, move: the open carries the real page; the parked tab here closes once it is there", async () => {
  const { server, a, b } = await world([["https://example.com/a1", PARKED]]);
  const id = liveId(a, PARKED);
  const result = await transferTabs(a, [pick("dev-a", 0, 1, REAL, { sourceUrl: PARKED, tabId: id })], { deviceId: "dev-b", w: "new" }, true, server, NOW);
  assert.deepEqual(result, { done: 0, pending: 1, failed: [] });
  const open = (await openedCommands(server, a)).at(-1)?.command;
  assert.deepEqual(open && open.op === "open" ? open.tabs.map((entry) => entry.url) : null, [REAL]);
  assert.deepEqual((await loadMoves(a))[0]?.source, { kind: "local", tabs: [{ tabId: id, url: PARKED, sentUrl: REAL }] });
  await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(urlsOf(b)[1], [REAL]);
  const moves = (await pollInbox(a, server, NOW + 2000)).moves;
  assert.deepEqual(moves, { completed: 1, closed: 1, leftOpen: 0, expired: 0, waiting: 0 });
  assert.deepEqual(urlsOf(a)[0], ["https://example.com/a1"]);
});

test("suspended: another device to another device, move: C opens the real page, B closes the parked tab", async () => {
  const { server, a, b, c } = await world(undefined, [["https://example.org/b1", PARKED]]);
  await transferTabs(a, [pick("dev-b", 0, 1, REAL, { sourceUrl: PARKED })], { deviceId: "dev-c", w: 0 }, true, server, NOW);
  await pollInbox(c, server, NOW + 1000);
  assert.deepEqual(urlsOf(c)[0], ["https://example.net/c1", REAL]);
  const moves = (await pollInbox(a, server, NOW + 2000)).moves;
  assert.equal(moves.completed, 1);
  const close = (await openedCommands(server, a)).at(-1)?.command;
  assert.deepEqual(close && close.op === "close" ? close.tabs : null, [{ w: 0, t: 1, url: PARKED }]);
  await pollInbox(b, server, NOW + 3000);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1"]]);
});

test("suspended: a move within one remote device opens the real page and closes the parked tab, with no keep", async () => {
  const { server, a, b } = await world(undefined, [["https://example.org/b1", PARKED]]);
  await transferTabs(a, [pick("dev-b", 0, 1, REAL, { sourceUrl: PARKED })], { deviceId: "dev-b", w: "new" }, true, server, NOW);
  assert.deepEqual((await loadMoves(a))[0]?.baseline, { [REAL]: 0 });
  await pollInbox(b, server, NOW + 1000);
  assert.equal((await checkMoves(a, server, NOW + 2000)).completed, 1);
  const close = (await openedCommands(server, a)).at(-1)?.command;
  assert.deepEqual(close && close.op === "close" ? close.tabs : null, [{ w: 0, t: 1, url: PARKED }]);
  await pollInbox(b, server, NOW + 3000);
  assert.deepEqual(urlsOf(b), [["https://example.org/b1"], [REAL]]);
});

test("suspended: a pick whose sourceUrl equals its url behaves as one without it", async () => {
  const { server, a, b } = await world();
  await transferTabs(a, [pick("dev-b", 0, 2, "https://example.org/b3", { sourceUrl: "https://example.org/b3" })], { deviceId: "dev-a", w: 0 }, true, server, NOW);
  await pollInbox(b, server, NOW + 1000);
  assert.deepEqual(urlsOf(b)[0], ["https://example.org/b1", "https://example.org/b2"]);
});
