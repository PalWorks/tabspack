// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The 1.3.0 audit of `src/core/` and the background, findings 1 to 9: each
 * test here failed before its fix.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanUrl } from "../../src/core/adapters/types.js";
import { loadPack } from "../../src/core/import.js";
import { DEFAULT_RESTORE_POLICY, restoreSession, type RestoreOptions } from "../../src/core/restore.js";
import { DEFAULT_SETTINGS } from "../../src/core/settings.js";
import {
  BODY_PREFIX,
  INDEX_KEY,
  SOFT_CAP_BYTES,
  listSnapshots,
  recoverOrphans,
  saveSnapshot,
  type SnapshotMeta,
} from "../../src/core/snapshots.js";
import {
  PENDING_KEY,
  PREVIOUS_KEY,
  RECENT_KEY,
  RECOVERY_KEY,
  RECOVERY_STATE_KEY,
  beginStartup,
  writeRecovery,
  type RecoveryRecord,
} from "../../src/core/durability.js";
import { ALARM_RECOVERY } from "../../src/core/durability.js";
import { onAlarm, onStartup } from "../../src/background/durability.js";
import { OPENED_KEY, loadOpened, noteCreated, noteRemoved, reconcile } from "../../src/core/opened.js";
import { ANALYTICS_KEY } from "../../src/core/analytics.js";
import { onPermissionsRemoved } from "../../src/background/uninstall.js";
import { refreshUninstallUrl } from "../../src/core/uninstall.js";
import type { BrowserAdapter } from "../../src/core/adapter/types.js";
import type { Session } from "../../src/types/session.js";
import { createFakeAdapter, tab, window_, type FakeAdapter } from "../tools/fake-adapter.js";

const NOW = Date.parse("2026-12-01T10:00:00Z");

function pack(windows: unknown[]): string {
  return JSON.stringify({ format: "tabspack", schemaVersion: 1, exportedAt: "2026-12-01T10:00:00+00:00", windows });
}

function sessionOf(text: string): Session {
  const loaded = loadPack(text, { now: NOW });
  assert.ok(loaded.session, JSON.stringify(loaded.issues));
  return loaded.session;
}

function restoreOptions(overrides: Partial<RestoreOptions> = {}): RestoreOptions {
  return { ...DEFAULT_RESTORE_POLICY, skipDuplicates: false, sleep: async () => undefined, now: () => NOW, ...overrides };
}

/* Finding 1 ---------------------------------------------------------------- */

test("a titled text export whose titles hold a colon reads back with every title", () => {
  const text =
    "Amazon.com: Sony WH-1000XM4\nhttps://www.amazon.com/dp/B0863TXGM3\n\n" +
    "LinkedIn: Log In or Sign Up\nhttps://www.linkedin.com/\n\n" +
    "Re: the meeting\nhttps://mail.example.com/thread/1\n";
  const result = loadPack(text, { now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.session?.windows[0]?.tabs.map((entry) => [entry.url, entry.title]),
    [
      ["https://www.amazon.com/dp/B0863TXGM3", "Amazon.com: Sony WH-1000XM4"],
      ["https://www.linkedin.com/", "LinkedIn: Log In or Sign Up"],
      ["https://mail.example.com/thread/1", "Re: the meeting"],
    ],
  );
});

test("an address is a scheme with //, a known scheme, or a bare host with a port", () => {
  assert.equal(cleanUrl("Amazon.com: Sony"), "");
  assert.equal(cleanUrl("Note: buy milk"), "");
  assert.equal(cleanUrl("localhost:3000/app"), "https://localhost:3000/app");
  assert.equal(cleanUrl("example.com:8080/x"), "https://example.com:8080/x");
  assert.equal(cleanUrl("https://example.com/"), "https://example.com/");
  assert.equal(cleanUrl("about:blank"), "about:blank");
  assert.equal(cleanUrl("mailto:someone@example.com"), "mailto:someone@example.com");
  assert.equal(cleanUrl("javascript:alert(1)"), "javascript:alert(1)");
  assert.equal(cleanUrl("chrome://settings"), "chrome://settings");
  assert.equal(cleanUrl("tel:+15551234"), "tel:+15551234");
  assert.equal(cleanUrl("file:///home/user/a.pdf"), "file:///home/user/a.pdf");
});

/* Finding 2 ---------------------------------------------------------------- */

function firefox(extra: Partial<Parameters<typeof createFakeAdapter>[0]> = {}): FakeAdapter {
  return createFakeAdapter({
    windows: [],
    groups: [],
    gecko: true,
    capabilities: { containers: true, discardOnCreate: true },
    cookieStores: ["firefox-default"],
    ...extra,
  });
}

test("a tab whose container is missing here is restored without it, reported, and the rest still open asleep", async () => {
  const session = sessionOf(
    pack([
      {
        tabs: [
          { url: "https://a.example.com/", active: true, cookieStoreId: "firefox-default" },
          { url: "https://b.example.com/", cookieStoreId: "firefox-container-9" },
          { url: "https://c.example.com/", cookieStoreId: "firefox-default" },
          { url: "https://d.example.com/", cookieStoreId: "firefox-default" },
        ],
      },
    ]),
  );
  const adapter = firefox();
  const report = await restoreSession(adapter, session, restoreOptions());
  assert.equal(report.restored, 4);
  assert.deepEqual(report.unopenable, []);
  assert.ok(report.issues.some((issue) => issue.code === "restore.container_lost"), "the lost container is reported");
  const tabs = adapter.state.windows.flatMap((win) => win.tabs ?? []);
  const asleep = tabs.filter((entry) => entry.discarded === true).map((entry) => entry.url);
  assert.deepEqual(asleep, ["https://b.example.com/", "https://c.example.com/", "https://d.example.com/"]);
});

test("a private window's tabs restored into an ordinary window drop the private store and all open", async () => {
  const session = sessionOf(
    pack([
      {
        incognito: true,
        tabs: [
          { url: "https://a.example.com/", active: true, cookieStoreId: "firefox-private" },
          { url: "https://b.example.com/", cookieStoreId: "firefox-private" },
        ],
      },
    ]),
  );
  const adapter = firefox({ incognitoAllowed: false });
  const report = await restoreSession(adapter, session, restoreOptions());
  assert.equal(report.restored, 2);
  assert.deepEqual(report.unopenable, []);
  assert.equal(report.issues.some((issue) => issue.code === "restore.container_lost"), false);
});

/* Finding 3 ---------------------------------------------------------------- */

test("every reader that leaves entries out says how many", () => {
  const cases: [string, string][] = [
    [JSON.stringify({ sessions: [{ windows: [{ tabs: [{ url: "" }, { title: "x" }, { url: "https://b.example.com" }] }] }] }), "session_buddy.tabs_without_url"],
    [
      JSON.stringify([{ windows: { "1": { "10": { index: 0, url: "" }, "11": { index: 1, url: "https://a.example.com/" } } }, windowsInfo: {}, tabsNumber: 2 }]),
      "tsm.tabs_without_url",
    ],
    [JSON.stringify(["https://a.example.com", "https://b.example.com", { title: "no address" }]), "flat_json.entries_without_url"],
    ["https://a.example.com | A\nhttps://b.example.com | B\nnot an address at all\n", "onetab.lines_without_url"],
  ];
  for (const [text, code] of cases) {
    const result = loadPack(text, { now: NOW });
    assert.equal(result.ok, true, code);
    assert.ok(result.issues.some((issue) => issue.code === code), `${code} in ${JSON.stringify(result.issues.map((i) => i.code))}`);
  }
});

/* Finding 4 ---------------------------------------------------------------- */

test("two interleaved snapshot writers end with no snapshot lost, once orphans are recovered", async () => {
  const adapter = createFakeAdapter({ windows: [], groups: [] });
  const session = sessionOf(pack([{ tabs: [{ url: "https://a.example.com/" }] }]));
  let releaseB: () => void = () => undefined;
  const aDone = new Promise<void>((resolve) => {
    releaseB = resolve;
  });
  // Writer B reads the index, then waits for A to finish before it writes: the lost update.
  const writerB: BrowserAdapter = {
    ...adapter,
    async storageSet(values) {
      if (INDEX_KEY in values) await aDone;
      await adapter.storageSet(values);
    },
  };
  const b = saveSnapshot(writerB, session, { name: "B", id: "bbbb", now: new Date(NOW) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await saveSnapshot(adapter, session, { name: "A", id: "aaaa", now: new Date(NOW + 1000) });
  releaseB();
  await b;
  const recovered = await recoverOrphans(adapter);
  const ids = (await listSnapshots(adapter)).map((meta) => meta.id).sort();
  assert.deepEqual(ids, ["aaaa", "bbbb"]);
  assert.ok(recovered.length <= 1);
});

test("an unreadable orphan body is left alone, not indexed", async () => {
  const adapter = createFakeAdapter({ windows: [], groups: [], storage: { [`${BODY_PREFIX}junk`]: "{not json" } });
  assert.deepEqual(await recoverOrphans(adapter), []);
  assert.deepEqual(await listSnapshots(adapter), []);
});

/* Finding 8 ---------------------------------------------------------------- */

test("snapshots are listed newest first by the instant, not by the spelling of the offset", async () => {
  const meta = (id: string, createdAt: string): SnapshotMeta => ({
    id,
    name: id,
    tags: [],
    createdAt,
    updatedAt: createdAt,
    counts: { windows: 1, tabs: 1, groups: 0 },
    bytes: 1,
  });
  // 01:10-05:00 is 06:10Z, which is after 01:30-04:00 (05:30Z).
  const adapter = createFakeAdapter({
    windows: [],
    groups: [],
    storage: { [INDEX_KEY]: [meta("earlier", "2026-11-01T01:30:00-04:00"), meta("later", "2026-11-01T01:10:00-05:00")] },
  });
  assert.deepEqual((await listSnapshots(adapter)).map((entry) => entry.id), ["later", "earlier"]);
});

/* Finding 5 ---------------------------------------------------------------- */

test("a private tab is not noted unless private windows are included", async () => {
  const adapter = createFakeAdapter({ windows: [], groups: [] });
  await noteCreated(adapter, { id: 7, url: "https://private.example.com/", incognito: true }, NOW);
  assert.deepEqual(await loadOpened(adapter), {});
  await adapter.storageSet({ settings: { ...DEFAULT_SETTINGS, includeIncognito: true } });
  await noteCreated(adapter, { id: 8, url: "https://private.example.com/", incognito: true }, NOW);
  assert.ok((await loadOpened(adapter))["8"]);
});

test("a private tab's note goes when its window closes, and reconcile skips private tabs", async () => {
  const adapter = createFakeAdapter({
    windows: [window_({ id: 2, incognito: true, tabs: [tab({ id: 9, url: "https://private.example.com/", incognito: true })] })],
    groups: [],
    storage: { settings: { ...DEFAULT_SETTINGS, includeIncognito: true } },
  });
  await noteCreated(adapter, { id: 9, url: "https://private.example.com/", incognito: true }, NOW);
  await noteRemoved(adapter, 9, true);
  assert.deepEqual(await loadOpened(adapter), {});

  await adapter.storageSet({ settings: { ...DEFAULT_SETTINGS, includeIncognito: false } });
  await reconcile(adapter, true, NOW);
  assert.deepEqual(await loadOpened(adapter), {});
  const stored = await adapter.storageGet({ [OPENED_KEY]: {} });
  assert.deepEqual(stored[OPENED_KEY], {});
});

/* Finding 6 ---------------------------------------------------------------- */

test("taking back Firefox's data consent takes the usage id out of the uninstall address", async () => {
  const id = "0f8b2c1e-3a4d-4e5f-8a9b-0c1d2e3f4a5b";
  const adapter = createFakeAdapter({
    windows: [],
    groups: [],
    consentDeclared: true,
    dataConsent: true,
    storage: { [ANALYTICS_KEY]: { enabled: true, id } },
  });
  await refreshUninstallUrl(adapter, async () => false);
  assert.match(adapter.state.uninstallUrl ?? "", /c=/);
  adapter.state.dataConsent = false;
  await onPermissionsRemoved(adapter);
  assert.doesNotMatch(adapter.state.uninstallUrl ?? "", /c=/);
});

/* Finding 7 ---------------------------------------------------------------- */

test("a recovery alarm that wakes during the start cannot overwrite the copy from before", async () => {
  const before = window_({ id: 1, tabs: [tab({ id: 1, url: "https://before.example.com/" }), tab({ id: 2, index: 1, url: "https://two.example.com/" })] });
  const adapter = createFakeAdapter({ windows: [before], groups: [] });
  assert.equal(await writeRecovery(adapter, DEFAULT_SETTINGS, NOW), "written");
  const copy = (await adapter.storageGet({ [RECOVERY_KEY]: null as unknown }))[RECOVERY_KEY] as RecoveryRecord;

  // A new session with only part of the tabs back yet.
  adapter.state.windows = [window_({ id: 5, tabs: [tab({ id: 11, url: "https://other.example.com/" })] })];
  adapter.sessionStore = {};
  // The alarm runs to completion the moment the boot mark is set.
  const racing: BrowserAdapter = {
    ...adapter,
    async sessionSet(values: Record<string, unknown>) {
      await adapter.sessionSet(values);
      await onAlarm(adapter, ALARM_RECOVERY);
    },
  };
  await onStartup(racing);
  const stored = await adapter.storageGet({ [RECOVERY_KEY]: null as unknown, [PREVIOUS_KEY]: null as unknown, [PENDING_KEY]: null as unknown });
  assert.equal((stored[PREVIOUS_KEY] as RecoveryRecord).signature, copy.signature);
  assert.equal((stored[RECOVERY_KEY] as RecoveryRecord).signature, copy.signature, "the copy was not overwritten");
  assert.equal(stored[PENDING_KEY], true);
});

/* Finding 9 ---------------------------------------------------------------- */

test("a recovery copy that does not fit is skipped and the state says so, without throwing", async () => {
  const adapter = createFakeAdapter({
    windows: [window_({ id: 1, tabs: [tab({ id: 1, url: "https://a.example.com/" })] })],
    groups: [],
    storage: { filler: "x".repeat(SOFT_CAP_BYTES) },
  });
  assert.equal(await writeRecovery(adapter, DEFAULT_SETTINGS, NOW), "full");
  const stored = await adapter.storageGet({ [RECOVERY_KEY]: null as unknown, [RECOVERY_STATE_KEY]: null as unknown });
  assert.equal(stored[RECOVERY_KEY], null);
  assert.equal((stored[RECOVERY_STATE_KEY] as { blocked?: string }).blocked, "full");
});

test("at the start, a full store still sets the copy aside but does not grow the recent list", async () => {
  const adapter = createFakeAdapter({
    windows: [window_({ id: 1, tabs: [tab({ id: 1, url: "https://a.example.com/" })] })],
    groups: [],
  });
  assert.equal(await writeRecovery(adapter, DEFAULT_SETTINGS, NOW), "written");
  await adapter.storageSet({ filler: "x".repeat(SOFT_CAP_BYTES) });
  assert.equal(await beginStartup(adapter, DEFAULT_SETTINGS), true);
  const stored = await adapter.storageGet({ [PREVIOUS_KEY]: null as unknown, [RECENT_KEY]: [] as unknown[], [PENDING_KEY]: null as unknown });
  assert.ok(stored[PREVIOUS_KEY]);
  assert.equal(stored[PENDING_KEY], true);
  assert.deepEqual(stored[RECENT_KEY], []);
});
