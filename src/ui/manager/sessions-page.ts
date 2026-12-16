// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Sessions page, task T-722, ADR-056 and ADR-057: one list in place of the
 * Export, Import, Snapshots and Devices panes.
 *
 * Open now shows every browser profile on every computer, each with its
 * windows and their tabs: this browser read live, every other one decrypted
 * from its sync record by `openDevice`, fetched in parallel when the page
 * opens and kept in memory by device and counter. Then Recent (the recovery
 * copy's last sessions, ADR-049) and Saved (snapshots, the automatic ones
 * tagged). Every tab of every device can be chosen; the bar at the bottom acts
 * on the choice. Copying and moving go through `transferTabs` (lane 2), opening
 * through the restore engine, asleep, with Undo and the restore's own report.
 *
 * Every action says what happened in the one feedback bar, and the rows it
 * added are tinted for a moment where they landed, so a person sees their
 * tabs arrive rather than reading that they did.
 *
 * The list is rebuilt from state on every change rather than patched. With 8
 * tabs shown per window until "Show all" it stays small, and one render path
 * is far easier to keep honest than many partial ones. Focus is put back by
 * a key, so a rebuild never strands a keyboard user.
 */
import type { BrowserAdapter, RawWindow } from "../../core/adapter/types.js";
import { EVENTS, bucket, track } from "../../core/analytics.js";
import { collectSession } from "../../core/collect.js";
import { combine, signature, tidyCandidates } from "../../core/compare.js";
import { RECENT_KEY, deleteRecent, isAuto, keepRecent, readRecent, recordSession, type RecoveryRecord } from "../../core/durability.js";
import { loadPack, MAX_IMPORT_BYTES, tooLargeIssue } from "../../core/import.js";
import { errors, warnings } from "../../core/issues.js";
import { loadOpened } from "../../core/opened.js";
import { describeRestore } from "../../core/report.js";
import { restoreSession, type RestoreReport } from "../../core/restore.js";
import { sleepScope } from "../../core/sleep-run.js";
import { judgeUrl } from "../../core/urls.js";
import type { Settings } from "../../core/settings.js";
import {
  deleteSnapshot,
  listSnapshots,
  readSnapshotSession,
  renameSnapshot,
  saveSnapshot,
  tagSnapshot,
  usage,
  type SnapshotMeta,
  type Usage,
} from "../../core/snapshots.js";
import { openDevice, osName, refreshDevices, syncStatus, type SyncStatus } from "../../core/sync/engine.js";
import { labelComputer, labelProfile } from "../../core/sync/names.js";
import { loadMoves, type CachedDevice, type PendingMove, type SyncCache } from "../../core/sync/state.js";
import { pollInboxOnOpen, type InboxNotice } from "../../core/sync/inbox.js";
import { createTransport } from "../../core/sync/transport.js";
import { THIS_BROWSER, transferTabs, type Destination, type TabPick, type TransferResult } from "../../core/transfer.js";
import { countSession, type Session } from "../../types/session.js";
import { actionGuard } from "../shared/action-guard.js";
import { el, must } from "../shared/dom.js";
import { plural, t } from "../shared/i18n.js";
import { initNotifier } from "../shared/notify.js";
import { renderIssues, renderRestoreReport } from "../shared/report-view.js";
import { ago, errorText, tabAvatar } from "../shared/sync-view.js";
import { openedLine, tabs as tabsPhrase, windows as windowsPhrase } from "../shared/wording.js";
import { initExportPanel, type ExportScope } from "./export-panel.js";
import { initFeedbackBar, type Feedback } from "./feedback-bar.js";
import { decorateDialogClose, linesInto, showDetails, showDuplicates, type DuplicatesChoice } from "./sessions-dialogs.js";
import { browserMark, computerIcon, dots, stroke, type StrokeName } from "./sessions-icons.js";
import {
  chosenState,
  duplicatesOutcome,
  durationParts,
  extraCopies,
  faces,
  groupByComputer,
  hostOf,
  initialsOf,
  localWindows,
  oldestOpened,
  openDuplicates,
  openedClock,
  alreadyOpenTabs,
  pickFromSession,
  rangeKeys,
  recovered,
  reconcileChosen,
  sessionWindows,
  stampOf,
  tabKey,
  tintOf,
  withoutDuplicates,
  type TabView,
  type WindowView,
} from "./sessions-model.js";

export interface SessionsHooks {
  /** Turn on sync lives on Settings until lane 4 rebuilds it. */
  goToSettings(): void;
  rating: { used(action: "export" | "restore"): void };
  groupsCallout: { update(groups: number): Promise<void> };
}

export interface SessionsPage {
  refresh(): Promise<void>;
  paint(latest: Settings): void;
  /** `#devices=<id>` from the popup: that browser profile, open and in view. */
  showDevice(deviceId: string): void;
  /** `#import` from the popup, which cannot host a file picker: the Import icon, focused. */
  focusImport(): void;
  /** Opens a session asleep with Undo: the recovery offer's button. */
  open(session: Session, label: string): Promise<void>;
  say(feedback: Feedback): void;
}

/** This browser before sync gives it an id: what `transferTabs` reads as this browser. */
const LOCAL = THIS_BROWSER;
/** Tabs shown per window before "Show all". */
const FIRST_TABS = 8;
/** How long an arrival or a departure is tinted: the CSS animation's length. */
const HIGHLIGHT_MS = 1600;

interface RemoteView {
  counter: number;
  state: "loading" | "ok" | "unreadable" | "rolled_back" | "empty" | "error";
  error?: string;
  session: Session | null;
  windows: WindowView[];
}

/** One browser profile on the page, this one or another device. */
interface ProfileView {
  deviceId: string;
  self: boolean;
  computer: string;
  profile: string;
  browser: string;
  os: string;
  updatedAt: number | null;
  state: RemoteView["state"];
  error?: string;
  windows: WindowView[];
}

/** Tabs on their way to, or leaving, another device: shown until it confirms. */
interface InFlight {
  id: number;
  destination: Destination;
  tabs: { url: string; title: string }[];
  /** Keys of source rows on another device, which show "Moving". */
  moving: { deviceId: string; url: string }[];
  sentAt: number;
  confirmedMissing: boolean;
}

export function initSessionsPage(adapter: BrowserAdapter, initial: Settings, hooks: SessionsHooks): SessionsPage {
  let settings = initial;
  const transport = createTransport();
  const notify = initNotifier(adapter);
  const narrow = matchMedia("(max-width: 760px)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const ui = {
    root: must<HTMLElement>("#panel-sessions"),
    openNow: must<HTMLDivElement>("#open-now"),
    recent: must<HTMLDivElement>("#recent"),
    recentCount: must<HTMLSpanElement>("#recent-count"),
    recentEmpty: must<HTMLParagraphElement>("#recent-empty"),
    saved: must<HTMLDivElement>("#saved"),
    savedCount: must<HTMLSpanElement>("#saved-count"),
    savedEmpty: must<HTMLDivElement>("#saved-empty"),
    storage: must<HTMLDivElement>("#storage-note"),
    storageText: must<HTMLSpanElement>("#storage-note-text"),
    bar: must<HTMLDivElement>("#feedback-bar"),
    duplicates: must<HTMLButtonElement>("#duplicates"),
    dupBadge: must<HTMLSpanElement>("#duplicates-count"),
    combine: must<HTMLButtonElement>("#combine"),
    importButton: must<HTMLButtonElement>("#import-file"),
    file: must<HTMLInputElement>("#import-input"),
    exportButton: must<HTMLButtonElement>("#export-toggle"),
    hint: must<HTMLDivElement>("#drag-hint"),
  };

  const bar = initFeedbackBar(ui.bar);
  const exportPanel = initExportPanel(adapter, settings, {
    say: (feedback) => say(feedback),
    details: ({ headline, lines }) => showDetails(headline, (body) => linesInto(body, lines)),
    exported: (count, filename, saved) => {
      hooks.rating.used("export");
      notify.done("export", count, saved ? t("badgeExported", tabsPhrase(count), filename) : t("badgeCopied", tabsPhrase(count)));
    },
    failed: () => notify.failed("export", t("badgeExportFailed")),
  });
  decorateDialogClose();

  /* State ------------------------------------------------------------------------- */

  let selfId = LOCAL;
  let status: SyncStatus | null = null;
  let cache: SyncCache | null = null;
  let platform: { browser: string; os: string } = { browser: "", os: "" };
  let local: WindowView[] = [];
  let localSession: Session | null = null;
  let thisWindowId: number | null = null;
  const remote = new Map<string, RemoteView>();
  let recent: RecoveryRecord[] = [];
  const recentSessions = new Map<number, Session | null>();
  let saved: SnapshotMeta[] = [];
  const savedSessions = new Map<string, Session | null>();
  let room: Usage | null = null;

  /** Expanded rows: `b:<device>`, `w:<device>|<w>`, `r:<capturedAt>`, `s:<id>`. */
  const expanded = new Set<string>();
  const showAll = new Set<string>();
  let chosen = new Set<string>();
  let lastKey: string | null = null;
  let menuFor: string | null = null;
  let renaming: string | null = null;
  /** True while the list is being rebuilt: a field that loses focus then was not left by the person. */
  let painting = false;
  let combining = false;
  const picked = new Set<string>();
  let copyOpen = false;
  /** The choice the bar last showed, so a repaint of the same choice keeps a message in view. */
  let lastChoice = "";
  let moveInstead = false;
  let newWindow = false;
  let firstPaint = true;
  /** One action at a time; its `current` is the focus key of the control that started it. */
  const guard = actionGuard();

  /** Tabs and windows that just arrived, by live id, and session rows by key. */
  const arrivedTabs = new Map<number, number>();
  const arrivedWindows = new Map<number, number>();
  const arrivedRows = new Map<string, number>();
  /** Rows a move took away, painted fading in their old window until the tint is done. */
  let leaving: { windowId: number; tab: TabView; at: number }[] = [];
  let inflight: InFlight[] = [];
  /** Moves lane 2 keeps waiting on a confirmation, from `syncMoves`. */
  let pendingMoves: PendingMove[] = [];
  let inflightSeq = 0;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;

  /* Wiring ------------------------------------------------------------------------ */

  ui.duplicates.addEventListener("click", () => void openDuplicatesDialog());
  ui.combine.addEventListener("click", () => {
    combining = !combining;
    picked.clear();
    ui.combine.setAttribute("aria-pressed", combining ? "true" : "false");
    render();
    if (combining) ui.saved.scrollIntoView({ block: "nearest", behavior: reduced.matches ? "auto" : "smooth" });
  });
  ui.importButton.addEventListener("click", () => ui.file.click());
  ui.file.addEventListener("change", () => {
    const file = ui.file.files?.[0];
    ui.file.value = "";
    if (file) void importFile(file);
  });
  ui.exportButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (exportPanel.isOpen()) exportPanel.close();
    else exportPanel.open(defaultExportScope(), ui.exportButton);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (copyOpen) {
      closeCopy();
      paintBar();
      ui.bar.querySelector<HTMLButtonElement>("[data-f='bar-copy']")?.focus();
    } else if (menuFor !== null) {
      const key = menuFor;
      menuFor = null;
      render();
      focusKey(`more:${key}`);
    }
  });
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as Element;
    if (menuFor !== null && !target.closest(".menu") && !target.closest("[data-more]")) {
      menuFor = null;
      render();
    }
    if (copyOpen && !target.closest(".copy-pop") && !target.closest("[data-f='bar-copy']")) {
      closeCopy();
      paintBar();
    }
  });
  narrow.addEventListener("change", () => render());

  adapter.onStorageChanged((keys) => {
    if (keys.some((key) => key === "snapshots" || key === RECENT_KEY)) void readStored().then(render);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });
  // A command waits on the other device's next poll, so the page asks again
  // every minute while something is on its way, and only then.
  setInterval(() => {
    if (inflight.length > 0 && document.visibilityState === "visible") void refreshRemote().then(render);
  }, 60_000);

  wireDrag();

  /* Reading ----------------------------------------------------------------------- */

  async function refresh(): Promise<void> {
    await Promise.all([readLocal(), readStored(), readSync()]);
    render();
    void refreshRemote().then(render);
  }

  async function readLocal(): Promise<void> {
    try {
      const [raw, opened, session, current] = await Promise.all([
        adapter.getWindows(true),
        loadOpened(adapter).catch(() => ({})),
        collectSession(adapter, { scope: "all_windows", includeIncognito: false }),
        adapter.getCurrentWindow(false).catch(() => null),
      ]);
      // "This window" is the one this page is in, which is the one the person is looking at.
      thisWindowId = current?.id ?? null;
      // Private windows are left out, as from the sync record, so window w here
      // is window w to the other devices and to transferTabs (inbox.ts localWindows).
      local = localWindows(raw, opened, { deviceId: selfId, includeIncognito: false });
      localSession = session;
      await hooks.groupsCallout.update(groupCount(raw));
    } catch (error) {
      say({ tone: "error", text: t("tabsUnavailable"), details: () => showDetails(t("tabsUnavailable"), (body) => linesInto(body, [describe(error)])) });
    }
  }

  function groupCount(raw: RawWindow[]): number {
    const seen = new Set<number>();
    for (const win of raw) for (const tab of win.tabs ?? []) if (typeof tab.groupId === "number" && tab.groupId >= 0) seen.add(tab.groupId);
    return seen.size;
  }

  async function readStored(): Promise<void> {
    const [list, records, used] = await Promise.all([listSnapshots(adapter), readRecent(adapter), usage(adapter).catch(() => null)]);
    saved = list;
    recent = records;
    room = used;
    for (const record of records) if (!recentSessions.has(record.capturedAt)) recentSessions.set(record.capturedAt, recordSession(record));
    // Bodies are read for the site icons, the counts of duplicates and Open.
    await Promise.all(
      list
        .filter((meta) => !savedSessions.has(meta.id))
        .map(async (meta) => savedSessions.set(meta.id, await readSnapshotSession(adapter, meta.id).catch(() => null))),
    );
  }

  async function readSync(): Promise<void> {
    status = await syncStatus(adapter).catch(() => null);
    pendingMoves = await loadMoves(adapter).catch(() => []);
    const platformInfo = await adapter.platform().catch(() => null);
    if (platformInfo) platform = { browser: platformInfo.browser, os: platformInfo.os };
    const next = status && status.kind !== "signed_out" ? status.state.deviceId : LOCAL;
    if (next !== selfId) {
      selfId = next;
      local = local.map((win) => ({ ...win, deviceId: selfId, tabs: win.tabs.map((tab) => ({ ...tab, deviceId: selfId, key: tabKey(selfId, tab.w, tab.t, tab.url, tab.tabId) })) }));
      chosen.clear();
      if (firstPaint) expanded.add(`b:${selfId}`);
    }
    if (firstPaint) expanded.add(`b:${selfId}`);
  }

  /**
   * The other devices: the list, then each record whose counter moved, in
   * parallel. A device that cannot be read marks only its own row.
   */
  async function refreshRemote(): Promise<void> {
    if (status?.kind !== "ready") {
      cache = null;
      remote.clear();
      return;
    }
    const view = await refreshDevices(adapter, transport).catch(() => null);
    if (!view) return;
    status = view.status;
    cache = view.cache;
    if (view.status.kind !== "ready" || !cache) return;
    const others = cache.devices.filter((device) => device.deviceId !== cache?.self);
    for (const id of [...remote.keys()]) if (!others.some((device) => device.deviceId === id)) remote.delete(id);
    await Promise.all(others.map((device) => readDevice(device)));
    settleInflight();
  }

  async function readDevice(device: CachedDevice): Promise<void> {
    if (device.read !== "ok") {
      remote.set(device.deviceId, { counter: device.counter, state: device.read, session: null, windows: [] });
      return;
    }
    const known = remote.get(device.deviceId);
    if (known && known.counter === device.counter && known.state === "ok") return;
    remote.set(device.deviceId, { counter: device.counter, state: known?.state === "ok" ? "ok" : "loading", session: known?.session ?? null, windows: known?.windows ?? [] });
    render();
    // Addresses as the device holds them, unsuspended or not, so a pick it is
    // asked to close matches what is really there.
    const opened = await openDevice(adapter, transport, device.deviceId, { recoverSuspended: false }).catch(() => null);
    if (!opened) {
      remote.set(device.deviceId, { counter: -1, state: "error", error: t("syncErrServer"), session: null, windows: [] });
    } else if (opened.ok) {
      remote.set(device.deviceId, { counter: opened.counter, state: "ok", session: opened.session, windows: sessionWindows(opened.session, device.deviceId) });
    } else if (opened.reason === "transport") {
      remote.set(device.deviceId, { counter: -1, state: "error", error: errorText(opened.error, cache?.fetchedAt ?? null), session: known?.session ?? null, windows: known?.windows ?? [] });
    } else {
      remote.set(device.deviceId, { counter: device.counter, state: opened.reason === "not_ready" ? "error" : opened.reason, session: null, windows: [] });
    }
  }

  /**
   * Resolves what was sent: arrived tabs leave the placeholders, a moved tab
   * that left its device takes its "Moving" pill with it, and a device that
   * synced since without them says so rather than the rows vanishing.
   */
  function settleInflight(): void {
    inflight = inflight.filter((entry) => {
      const destination = remote.get(entry.destination.deviceId);
      const device = cache?.devices.find((candidate) => candidate.deviceId === entry.destination.deviceId);
      if (entry.destination.deviceId !== selfId && destination?.state === "ok") {
        const urls = new Set(destination.windows.flatMap((win) => win.tabs.map((tab) => tab.url)));
        if (entry.tabs.every((tab) => urls.has(tab.url))) {
          entry.tabs = [];
        } else if ((device?.updatedAt ?? 0) > entry.sentAt) {
          entry.confirmedMissing = true;
        }
      } else if (entry.destination.deviceId === selfId) {
        entry.tabs = [];
      }
      entry.moving = entry.moving.filter((source) => {
        const from = remote.get(source.deviceId);
        if (!from || from.state !== "ok") return true;
        return from.windows.some((win) => win.tabs.some((tab) => tab.url === source.url));
      });
      return entry.tabs.length > 0 || entry.moving.length > 0;
    });
  }

  /* Profiles ---------------------------------------------------------------------- */

  function selfLabel(): CachedDevice["label"] {
    return cache?.devices.find((device) => device.deviceId === cache?.self)?.label ?? null;
  }

  function profiles(): ProfileView[] {
    const own = selfLabel();
    const list: ProfileView[] = [
      {
        deviceId: selfId,
        self: true,
        computer: labelComputer(own) || t("thisComputer"),
        profile: labelProfile(own),
        browser: platform.browser,
        os: own?.os || osName(platform.os),
        updatedAt: null,
        state: "ok",
        windows: local,
      },
    ];
    if (status?.kind !== "ready" || !cache) return list;
    for (const device of cache.devices) {
      if (device.deviceId === cache.self) continue;
      const view = remote.get(device.deviceId);
      list.push({
        deviceId: device.deviceId,
        self: false,
        computer: labelComputer(device.label) || t("syncUnnamedDevice"),
        profile: labelProfile(device.label),
        browser: device.label?.browser ?? "",
        os: device.label?.os ?? "",
        updatedAt: device.updatedAt,
        state: view?.state ?? (device.read === "ok" ? "loading" : device.read),
        ...(view?.error ? { error: view.error } : {}),
        windows: view?.windows ?? [],
      });
    }
    return list;
  }

  function profileOf(deviceId: string): ProfileView | undefined {
    return profiles().find((profile) => profile.deviceId === deviceId);
  }

  function sessionOfDevice(deviceId: string): Session | null {
    return deviceId === selfId ? localSession : (remote.get(deviceId)?.session ?? null);
  }

  function allWindows(): WindowView[] {
    return profiles().flatMap((profile) => profile.windows);
  }

  function viewOf(key: string): TabView | undefined {
    for (const win of allWindows()) for (const tab of win.tabs) if (tab.key === key) return tab;
    return undefined;
  }

  /** "Chrome", or "Chrome, Personal profile" when a computer has more than one. */
  function profileName(profile: ProfileView): string {
    return profile.browser ? t("profileNamed", profile.browser, profile.profile) : profile.profile;
  }

  function placeName(destination: Destination): string {
    const profile = profileOf(destination.deviceId);
    const where = destination.w === "new" ? t("aNewWindow") : t("windowOrdinal", String(destination.w + 1));
    if (!profile || profile.self) return where;
    return t("windowOnDevice", where, profile.computer === profileOf(selfId)?.computer ? profileName(profile) : profile.computer);
  }

  /* Rendering ----------------------------------------------------------------------- */

  function render(): void {
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.f ?? null;
    painting = true;
    try {
      paintTitleRow();
      paintOpenNow();
      paintRecent();
      paintSaved();
      paintBar();
    } finally {
      painting = false;
    }
    if (focused) focusKey(focused);
    revealArrivals();
    firstPaint = false;
  }

  function focusKey(key: string): void {
    const node = ui.root.querySelector<HTMLElement>(`[data-f="${CSS.escape(key)}"]`);
    node?.focus({ preventScroll: true });
  }

  function paintTitleRow(): void {
    const total = duplicateTotal();
    ui.dupBadge.hidden = total === 0;
    ui.dupBadge.textContent = String(total);
    const label = total > 0 ? plural(total, "dupFound") : t("dupNoneShort");
    ui.duplicates.setAttribute("aria-label", t("dupButtonAria", label));
    ui.duplicates.title = total > 0 ? plural(total, "dupFind") : t("dupNoneShort");
  }

  function paintOpenNow(): void {
    const list = profiles();
    const total = list.reduce((sum, profile) => sum + profile.windows.reduce((n, win) => n + win.tabs.length, 0), 0);
    const nodes: Node[] = [];

    const head = el("div", { class: "sechead" });
    const h2 = el("h2", { text: t("openNow") });
    h2.appendChild(el("span", { class: "n", text: String(total) }));
    head.appendChild(h2);
    const state = el("span", { class: "status" });
    const ready = status?.kind === "ready";
    state.appendChild(el("span", { class: ready ? "dot" : "dot off", attrs: { "aria-hidden": "true" } }));
    state.appendChild(el("span", { text: syncLine() }));
    head.appendChild(state);
    nodes.push(head);

    for (const group of groupByComputer(list, (profile) => profile.computer)) {
      const first = group.members[0] as ProfileView;
      const tabs = group.members.reduce((sum, profile) => sum + profile.windows.reduce((n, win) => n + win.tabs.length, 0), 0);
      const dev = el("div", { class: "dev" });
      dev.appendChild(withClass(computerIcon(group.computer, 16), "devico"));
      dev.appendChild(el("h3", { class: "dev-name", text: group.computer }));
      const sub = [first.os, plural(group.members.length, "browserProfiles"), tabsPhrase(tabs)].filter(Boolean).join(" · ");
      dev.appendChild(el("span", { class: "sub", text: sub }));
      nodes.push(dev);
      const rows = el("div", { class: "rows" });
      for (const profile of group.members) rows.append(...profileRow(profile));
      nodes.push(rows);
    }

    if (!status || status.kind === "signed_out") {
      const line = el("div", { class: "offline" });
      line.appendChild(el("span", { text: t("signedOutLine") }));
      const on = el("button", { class: "btn btn-text", text: t("syncTurnOn"), attrs: { type: "button", "data-f": "turn-on" } });
      on.addEventListener("click", () => hooks.goToSettings());
      line.appendChild(on);
      nodes.push(line);
    }
    ui.openNow.replaceChildren(...nodes);
    for (const box of ui.openNow.querySelectorAll<HTMLInputElement>("input[data-some]")) box.indeterminate = true;
  }

  function syncLine(): string {
    if (!status || status.kind === "signed_out") return t("syncIsOff");
    if (status.kind !== "ready") return t("syncIsPaused");
    const at = status.state.lastUploadAt;
    return at ? t("syncedWhen", ago(at)) : t("syncedNotYet");
  }

  function profileRow(profile: ProfileView): Node[] {
    const key = `b:${profile.deviceId}`;
    const open = expanded.has(key);
    const tabs = profile.windows.reduce((sum, win) => sum + win.tabs.length, 0);
    const row = el("div", { class: "row profile-row", attrs: { "data-key": key } });
    row.appendChild(toggle(key, open, t(open ? "hideWindowsIn" : "showWindowsIn", profileName(profile))));
    row.appendChild(browserMark(profile.browser));

    const words = el("div", { class: "rtext" });
    const name = el("span", { class: "rname" });
    name.appendChild(el("span", { class: "rname-main", text: profile.browser || t("syncUnnamedDevice") }));
    name.appendChild(el("span", { class: "sub2", text: t("profileTag", profile.profile) }));
    if (profile.self) name.appendChild(el("span", { class: "tag", text: t("thisBrowser") }));
    words.appendChild(name);
    words.appendChild(el("span", { class: "rmeta", text: profileMeta(profile, tabs) }));
    words.addEventListener("click", () => flip(key));
    row.appendChild(words);
    if (profile.state === "ok") row.appendChild(facesOf(profile.windows.flatMap((win) => win.tabs)));

    const acts = el("div", { class: "acts" });
    if (profile.state === "ok" && tabs > 0) {
      if (!profile.self) {
        acts.appendChild(
          iconButton("open", t("openAllHere", profileName(profile)), t("openAllHereTip"), `oa:${profile.deviceId}`, () =>
            void act(`oa:${profile.deviceId}`, () => openViews(profile.windows, profileName(profile))),
          ),
        );
      }
      acts.appendChild(
        iconButton("save", t("saveAllOf", profileName(profile)), t("saveAllTip"), `sa:${profile.deviceId}`, () => void act(`sa:${profile.deviceId}`, () => saveViews(profile, profile.windows))),
      );
    }
    row.appendChild(acts);

    const out: Node[] = [row];
    if (open && profile.state === "ok") {
      const nest = el("div", { class: "nest" });
      if (profile.windows.length === 0) nest.appendChild(el("p", { class: "hint nest-empty", text: t("noWindows") }));
      profile.windows.forEach((win) => nest.append(...windowRow(profile, win)));
      for (const entry of inflight) {
        if (entry.destination.deviceId === profile.deviceId && entry.destination.w === "new" && entry.tabs.length > 0) {
          nest.append(...pendingWindow(entry));
        }
      }
      out.push(nest);
    }
    return out;
  }

  function profileMeta(profile: ProfileView, tabs: number): string {
    if (profile.state === "loading" && profile.windows.length === 0) return t("syncLoadingTabs");
    if (profile.state === "unreadable") return t("syncCantRead");
    if (profile.state === "rolled_back") return t("syncRolledBack");
    if (profile.state === "empty") return t(profile.self ? "syncDeviceEmpty" : "syncDeviceWaiting");
    if (profile.state === "error" && profile.windows.length === 0) return profile.error ?? t("syncErrServer");
    const parts = [windowsPhrase(profile.windows.length), tabsPhrase(tabs)];
    if (!profile.self && profile.updatedAt) parts.push(t("syncedAgo", ago(profile.updatedAt)));
    return parts.join(" · ");
  }

  function windowRow(profile: ProfileView, win: WindowView): Node[] {
    const key = `w:${win.deviceId}|${win.w}`;
    const open = expanded.has(key);
    const ordinal = String(win.w + 1);
    const row = el("div", { class: "row window-row", attrs: { "data-key": key, "data-drop": `${win.deviceId}|${win.w}` } });
    if (open) row.dataset.open = "true";
    if (win.windowId !== undefined && arrivedWindows.has(win.windowId)) mark(row, "is-arrived", arrivedWindows.get(win.windowId) as number);
    row.appendChild(toggle(key, open, t(open ? "hideTabsInWindow" : "showTabsInWindow", ordinal)));

    const keys = win.tabs.map((tab) => tab.key);
    const state = chosenState(keys, chosen);
    const box = el("input", { class: "ck", attrs: { type: "checkbox", "aria-label": t("chooseWindow", ordinal), "data-f": `wc:${key}` } });
    box.checked = state === "all";
    if (state === "some") box.dataset.some = "true";
    box.addEventListener("change", () => {
      const on = box.checked;
      for (const tabKey of keys) {
        if (on) chosen.add(tabKey);
        else chosen.delete(tabKey);
      }
      render();
    });
    row.appendChild(withLabel(box));

    const words = el("div", { class: "rtext" });
    const name = el("span", { class: "rname" });
    name.appendChild(el("span", { class: "rname-main", text: t("windowOrdinal", ordinal) }));
    if (profile.self && (thisWindowId !== null ? win.windowId === thisWindowId : win.focused)) name.appendChild(el("span", { class: "tag", text: t("thisWindow") }));
    words.appendChild(name);
    const asleep = win.tabs.filter((tab) => tab.asleep).length;
    const oldest = oldestOpened(win.tabs);
    const meta = [tabsPhrase(win.tabs.length)];
    if (asleep > 0) meta.push(t("asleepCount", String(asleep)));
    if (oldest !== null) meta.push(Date.now() - oldest < 60_000 ? t("oldestOpenedNow") : t("oldestOpened", duration(Date.now() - oldest)));
    words.appendChild(el("span", { class: "rmeta", text: meta.join(" · ") }));
    words.addEventListener("click", () => flip(key));
    row.appendChild(words);
    row.appendChild(facesOf(win.tabs));

    const acts = el("div", { class: "acts" });
    if (profile.self) {
      acts.appendChild(iconButton("save", t("saveWindow", ordinal), t("saveTip"), `ws:${key}`, () => void act(`ws:${key}`, () => saveViews(profile, [win]))));
      // ADR-068, E1: the window's eligible tabs to sleep; pinned, sound, never-sleep and the tab in front stay awake.
      if (win.windowId !== undefined) {
        const windowId = win.windowId;
        acts.appendChild(
          iconButton("moon", t("sleepWindow", ordinal), t("sleepWindowTip"), `wz:${key}`, () =>
            void act(`wz:${key}`, async () => {
              const count = await sleepScope(adapter, "window", windowId);
              void track(adapter, "sleep_used", { via: "sessions" });
              say({ tone: "success", text: t("sleepSleptOthers", tabsPhrase(count)) });
              await refresh();
            }),
          ),
        );
      }
      acts.appendChild(
        iconButton("exportDown", t("exportWindow", ordinal), t("exportTip"), `we:${key}`, () =>
          exportPanel.open(
            {
              title: (tabs) => t("exportWindowTitle", ordinal, tabsPhrase(tabs)),
              tabs: win.tabs.length,
              session: async () => pickFromSession(localSession, win.tabs, Date.now()),
            },
            byKey(`we:${key}`),
          ),
        ),
      );
    } else {
      acts.appendChild(iconButton("open", t("openWindowHere", ordinal), t("openHereTip"), `wo:${key}`, () => void act(`wo:${key}`, () => openViews([win], profileName(profile)))));
      acts.appendChild(iconButton("save", t("saveWindow", ordinal), t("saveTip"), `ws:${key}`, () => void act(`ws:${key}`, () => saveViews(profile, [win]))));
    }
    row.appendChild(acts);

    const out: Node[] = [row];
    if (open) {
      const inner = el("div", { class: "inner", attrs: { "data-drop": `${win.deviceId}|${win.w}` } });
      inner.appendChild(columnHead(true));
      const limit = showAll.has(key) ? win.tabs.length : FIRST_TABS;
      for (const tab of win.tabs.slice(0, limit)) inner.appendChild(tabRow(tab, true));
      for (const gone of leaving) if (gone.windowId === win.windowId) inner.appendChild(withClass(tabRow(gone.tab, false), "is-leaving", gone.at));
      for (const entry of inflight) {
        if (entry.destination.deviceId === win.deviceId && entry.destination.w === win.w) {
          for (const tab of entry.tabs) inner.appendChild(pendingRow(tab, entry.confirmedMissing));
        }
      }
      if (win.tabs.length > limit) {
        const more = el("button", { class: "more-tabs", text: t("showAllTabs", String(win.tabs.length)), attrs: { type: "button", "data-f": `all:${key}` } });
        more.addEventListener("click", () => {
          showAll.add(key);
          render();
          focusKey(`t:${win.tabs[limit]?.key ?? ""}`);
        });
        inner.appendChild(more);
      }
      out.push(inner);
    }
    return out;
  }

  /** A new window on another device that the person sent tabs to. */
  function pendingWindow(entry: InFlight): Node[] {
    const row = el("div", { class: "row window-row is-pending" });
    row.appendChild(el("span", { class: "tog-space", attrs: { "aria-hidden": "true" } }));
    const words = el("div", { class: "rtext" });
    const name = el("span", { class: "rname" });
    name.appendChild(el("span", { class: "rname-main", text: t("aNewWindowTitle") }));
    name.appendChild(pill(entry.confirmedMissing));
    words.appendChild(name);
    words.appendChild(el("span", { class: "rmeta", text: tabsPhrase(entry.tabs.length) }));
    row.appendChild(words);
    const inner = el("div", { class: "inner" });
    for (const tab of entry.tabs) inner.appendChild(pendingRow(tab, entry.confirmedMissing));
    return [row, inner];
  }

  function pendingRow(tab: { url: string; title: string }, missing: boolean): HTMLElement {
    const row = el("div", { class: "trow is-pending" });
    row.appendChild(el("span", { class: "tm" }));
    row.appendChild(siteIcon(tab.url, tab.title));
    const title = el("span", { class: "tt", text: tab.title || hostOf(tab.url) });
    title.appendChild(pill(missing));
    row.appendChild(title);
    const address = el("span", { class: "dm" });
    address.appendChild(el("span", { class: "dm-text", text: withoutScheme(tab.url), attrs: { title: tab.url } }));
    row.appendChild(address);
    row.appendChild(el("span", { class: "du" }));
    return row;
  }

  /** A source tab of a move not yet confirmed, from this page or from `syncMoves`. */
  function isMoving(tab: TabView): boolean {
    if (inflight.some((entry) => entry.moving.some((source) => source.deviceId === tab.deviceId && source.url === tab.url))) return true;
    return pendingMoves.some((move) =>
      move.source.kind === "local"
        ? tab.tabId !== undefined && move.source.tabs.some((source) => source.tabId === tab.tabId)
        : move.source.deviceId === tab.deviceId && move.source.tabs.some((source) => source.w === tab.w && source.t === tab.t && source.url === tab.url),
    );
  }

  function pill(missing: boolean): HTMLElement {
    return el("span", { class: missing ? "pill pill-warn" : "pill", text: t(missing ? "notArrivedYet" : "onItsWay") });
  }

  function columnHead(pickable: boolean): HTMLElement {
    const head = el("div", { class: pickable ? "colhead pick" : "colhead", attrs: { "aria-hidden": "true" } });
    if (pickable) head.appendChild(el("span"));
    head.appendChild(el("span", { class: "c-tm", text: t("colOpened") }));
    head.appendChild(el("span"));
    head.appendChild(el("span", { text: t("colPage") }));
    head.appendChild(el("span", { class: "cd", text: t("colAddress") }));
    head.appendChild(el("span", { class: "c-du", text: t("colOpenFor") }));
    return head;
  }

  /** One tab: choose box, opened time, icon, title, moon, address, how long open. */
  function tabRow(tab: TabView, pickable: boolean): HTMLElement {
    const row = el(pickable ? "label" : "div", { class: pickable ? "trow pick" : "trow" });
    if (tab.asleep) row.classList.add("asleep");
    if (pickable) {
      row.dataset.k = tab.key;
      row.draggable = true;
      const box = el("input", { class: "ck", attrs: { type: "checkbox", "aria-label": t("chooseTab", tab.title || tab.url), "data-f": `t:${tab.key}` } });
      box.checked = chosen.has(tab.key);
      box.addEventListener("change", () => {
        if (box.checked) chosen.add(tab.key);
        else chosen.delete(tab.key);
        lastKey = tab.key;
        render();
      });
      row.appendChild(box);
    }
    if (tab.tabId !== undefined && arrivedTabs.has(tab.tabId)) mark(row, "is-arrived", arrivedTabs.get(tab.tabId) as number);
    if (isMoving(tab)) row.classList.add("is-moving");

    const time = el("span", { class: "tm" });
    if (tab.openedAt !== undefined) {
      time.appendChild(el("span", { class: "lg", text: openedClock(tab.openedAt) }));
      time.appendChild(el("span", { class: "sh", text: openedClock(tab.openedAt, { short: true }) }));
      time.title = t(tab.openedAtExact === false ? "openedAtLeastTitle" : "openedTitle", longTime(tab.openedAt));
    } else {
      time.appendChild(el("span", { class: "visually-hidden", text: t("openedUnknown") }));
    }
    row.appendChild(time);
    // A parked tab is shown, looked up and acted on as the page it stands for.
    row.appendChild(siteIcon(tab.realUrl, tab.title));

    const title = el("span", { class: "tt", text: tab.title || hostOf(tab.realUrl), attrs: { title: tab.title || tab.realUrl } });
    if (tab.asleep) {
      const words = t(tab.parked ? "parkedTitle" : "asleepTitle");
      const moon = el("span", { class: "zz", attrs: { title: words } });
      moon.appendChild(stroke("moon", 12, 2.2));
      moon.appendChild(el("span", { class: "visually-hidden", text: words }));
      title.appendChild(moon);
    }
    if (row.classList.contains("is-moving")) title.appendChild(el("span", { class: "pill", text: t("movingPill") }));
    row.appendChild(title);
    const address = el("span", { class: "dm" });
    address.appendChild(el("span", { class: "dm-text", text: withoutScheme(tab.realUrl), attrs: { title: tab.realUrl } }));
    const copy = el("button", { class: "ib copy-addr", attrs: { type: "button", "aria-label": t("copyAddress"), title: t("copyAddress"), "data-f": `ca:${tab.key}` } });
    copy.appendChild(stroke("copy", 16));
    copy.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void copyAddress(tab.realUrl);
    });
    address.appendChild(copy);
    row.appendChild(address);
    const length = el("span", { class: "du" });
    if (tab.openedAt !== undefined) {
      const span = duration(Date.now() - tab.openedAt);
      length.textContent = span;
      length.title = t(tab.openedAtExact === false ? "openForAtLeast" : "openFor", span);
    }
    row.appendChild(length);
    return row;
  }

  function paintRecent(): void {
    ui.recentCount.textContent = recent.length > 0 ? String(recent.length) : "";
    ui.recentEmpty.hidden = recent.length > 0;
    ui.recent.replaceChildren(...recent.flatMap((record) => sessionRow({ kind: "recent", record })));
  }

  function paintSaved(): void {
    ui.savedCount.textContent = saved.length > 0 ? String(saved.length) : "";
    ui.saved.hidden = saved.length === 0;
    ui.savedEmpty.hidden = saved.length > 0;
    ui.storage.hidden = !room?.warn;
    if (room?.warn) ui.storageText.textContent = t("storageNote", String(Math.round(room.fraction * 100)));
    // A name being typed is never rebuilt under the person typing it: the list
    // waits until Enter, Escape or leaving the field ends the rename. A session
    // deleted meanwhile ends it too.
    if (renaming !== null && !saved.some((meta) => meta.id === renaming)) renaming = null;
    if (renaming !== null && ui.saved.querySelector(".rename")) return;
    ui.saved.replaceChildren(...saved.flatMap((meta) => sessionRow({ kind: "saved", meta })));
  }

  type SessionRef = { kind: "recent"; record: RecoveryRecord } | { kind: "saved"; meta: SnapshotMeta };

  function refKey(ref: SessionRef): string {
    return ref.kind === "recent" ? `r:${ref.record.capturedAt}` : `s:${ref.meta.id}`;
  }

  function refSession(ref: SessionRef): Session | null {
    return ref.kind === "recent" ? (recentSessions.get(ref.record.capturedAt) ?? null) : (savedSessions.get(ref.meta.id) ?? null);
  }

  function refName(ref: SessionRef): string {
    return ref.kind === "recent" ? t("recentSessionName", readable(ref.record.capturedAt)) : ref.meta.name;
  }

  /**
   * The computer a Recent or Saved session came from, only while sync is on,
   * when several computers make the question worth answering. The session's
   * own `source.deviceName` first (a save from this page writes it, and a file
   * may carry it); else, for what this browser recorded itself (Recent and the
   * automatic saves), this browser's computer from its label. Otherwise nothing.
   */
  function deviceOfRef(ref: SessionRef, session: Session | null): string {
    if (status?.kind !== "ready") return "";
    const named = session?.source.deviceName?.trim();
    if (named) return named;
    if (ref.kind === "recent" || isAuto(ref.meta)) return labelComputer(selfLabel());
    return "";
  }

  function sessionRow(ref: SessionRef): Node[] {
    const key = refKey(ref);
    const open = expanded.has(key);
    const session = refSession(ref);
    const name = refName(ref);
    const row = el("div", { class: "row session-row", attrs: { "data-key": key } });
    if (arrivedRows.has(key)) mark(row, "is-arrived", arrivedRows.get(key) as number);
    row.appendChild(toggle(key, open, t(open ? "hideTabsOf" : "showTabsOf", name)));

    if (ref.kind === "saved" && combining) {
      const box = el("input", { class: "ck", attrs: { type: "checkbox", "aria-label": t("pickSession", name), "data-f": `pk:${key}` } });
      box.checked = picked.has(ref.meta.id);
      box.addEventListener("change", () => {
        if (box.checked) picked.add(ref.meta.id);
        else picked.delete(ref.meta.id);
        paintBar();
      });
      row.appendChild(withLabel(box));
    }

    const words = el("div", { class: "rtext" });
    if (ref.kind === "saved" && renaming === ref.meta.id) {
      const input = el("input", { class: "rename", attrs: { type: "text", "aria-label": t("renameLabel"), "data-f": `rn:${key}` } });
      input.value = ref.meta.name;
      let done = false;
      const commit = (keep: boolean): void => {
        if (done) return;
        done = true;
        renaming = null;
        const value = input.value.trim();
        // Focus goes back to More once the list is painted, not during the
        // key press, or the Enter that saved would press More as well.
        const back = (): void => setTimeout(() => focusKey(`more:${key}`), 0) as unknown as void;
        if (keep && value !== "" && value !== ref.meta.name) void rename(ref.meta, value).then(back);
        else {
          render();
          back();
        }
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(true);
        }
        if (event.key === "Escape") {
          event.stopPropagation();
          commit(false);
        }
      });
      // Leaving the field saves; a repaint that takes the field away does not.
      input.addEventListener("blur", () => {
        if (!painting && input.isConnected) commit(true);
      });
      words.appendChild(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else {
      const title = el("span", { class: "rname" });
      title.appendChild(el("span", { class: "rname-main", text: name }));
      if (ref.kind === "saved" && isAuto(ref.meta)) title.appendChild(el("span", { class: "tag grey", text: t("autoChip") }));
      words.appendChild(title);
      words.addEventListener("click", () => flip(key));
    }
    const counts = ref.kind === "recent" ? { windows: ref.record.windows, tabs: ref.record.tabs } : ref.meta.counts;
    const when = ref.kind === "recent" ? readableDay(ref.record.capturedAt) : t("savedOn", readableDay(Date.parse(ref.meta.createdAt)));
    const device = deviceOfRef(ref, session);
    words.appendChild(el("span", { class: "rmeta", text: [windowsPhrase(counts.windows), tabsPhrase(counts.tabs), when, ...(device ? [device] : [])].join(" · ") }));
    row.appendChild(words);
    if (session) row.appendChild(facesOf(sessionWindows(session, key).flatMap((win) => win.tabs)));

    const acts = el("div", { class: "acts" });
    acts.appendChild(iconButton("open", t("openSession", name), t("openTip"), `so:${key}`, () => void act(`so:${key}`, () => openRef(ref))));
    const wrap = el("span", { class: "menu-wrap" });
    const more = el("button", {
      class: "ib sm",
      attrs: { type: "button", "aria-haspopup": "menu", "aria-expanded": menuFor === key ? "true" : "false", "aria-label": t("moreFor", name), title: t("moreTip"), "data-f": `more:${key}`, "data-more": "true" },
    });
    more.appendChild(dots());
    more.addEventListener("click", () => {
      menuFor = menuFor === key ? null : key;
      render();
      if (menuFor === key) {
        const open = ui.root.querySelector<HTMLElement>(".menu");
        // Opens upward near the bottom, so the bar never sits over its last item.
        if (open && open.getBoundingClientRect().bottom > innerHeight - 88) open.classList.add("up");
        open?.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus();
      }
    });
    wrap.appendChild(more);
    if (menuFor === key) wrap.appendChild(menu(ref));
    acts.appendChild(wrap);
    row.appendChild(acts);

    const out: Node[] = [row];
    if (open) {
      const inner = el("div", { class: "inner" });
      if (!session) inner.appendChild(el("p", { class: "hint", text: t("snapshotUnreadable") }));
      else {
        const views = sessionWindows(session, key);
        views.forEach((win) => {
          if (views.length > 1) inner.appendChild(el("p", { class: "sub-window", text: t("windowOrdinal", String(win.w + 1)) }));
          if (win.w === 0) inner.appendChild(columnHead(false));
          const showKey = `${key}|${win.w}`;
          const limit = showAll.has(showKey) ? win.tabs.length : FIRST_TABS;
          for (const tab of win.tabs.slice(0, limit)) inner.appendChild(tabRow(tab, false));
          if (win.tabs.length > limit) {
            const all = el("button", { class: "more-tabs", text: t("showAllTabs", String(win.tabs.length)), attrs: { type: "button", "data-f": `all:${showKey}` } });
            all.addEventListener("click", () => {
              showAll.add(showKey);
              render();
            });
            inner.appendChild(all);
          }
        });
      }
      out.push(inner);
    }
    return out;
  }

  function menu(ref: SessionRef): HTMLElement {
    const box = el("div", { class: "menu", attrs: { role: "menu" } });
    const item = (label: string, run: () => void, danger = false): void => {
      const button = el("button", { class: danger ? "del" : "", text: label, attrs: { type: "button", role: "menuitem" } });
      button.addEventListener("click", () => {
        menuFor = null;
        run();
      });
      box.appendChild(button);
    };
    if (ref.kind === "saved") {
      item(t("renameAction"), () => {
        renaming = ref.meta.id;
        render();
      });
    } else {
      item(t("saveAction"), () => void act(`more:${refKey(ref)}`, () => keep(ref.record)));
    }
    item(t("exportSnapshotButton"), () => {
      render();
      const session = refSession(ref);
      const name = refName(ref);
      exportPanel.open(
        {
          title: (tabs) => t("exportSessionTitle", name, tabsPhrase(tabs)),
          tabs: session ? countSession(session).tabs : 0,
          session: async () => {
            if (!session) throw new Error(t("snapshotUnreadable"));
            return session;
          },
        },
        // Back to this row's More, as a menu returns focus to the button that opened it.
        byKey(`more:${refKey(ref)}`),
      );
    });
    box.appendChild(el("hr"));
    item(t("deleteButton"), () => void remove(ref), true);
    // Up and down move through the items, as a menu does.
    box.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = [...box.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
      next?.focus();
    });
    return box;
  }

  /* The bar ------------------------------------------------------------------------- */

  function paintBar(): void {
    if (combining) {
      const content = el("div", { class: "sel" });
      content.appendChild(el("b", { class: "sel-count", text: picked.size < 2 ? t("combinePick") : plural(picked.size, "sessionsPicked") }));
      const cancel = barButton(t("cancelButton"), null, "bar-cancel", () => {
        combining = false;
        picked.clear();
        ui.combine.setAttribute("aria-pressed", "false");
        render();
      });
      const go = barButton(t("combineAction"), null, "bar-combine", () => void act("bar-combine", combinePicked));
      go.classList.add("primary");
      go.disabled = picked.size < 2;
      content.append(cancel, go);
      bar.setSelection(content);
      return;
    }
    // Every paint follows a read: a chosen tab that closed is no longer chosen,
    // and no choice is handed to the tab that took its place.
    chosen = reconcileChosen(chosen, allWindows()).chosen;
    if (chosen.size === 0) {
      closeCopy();
      lastChoice = "";
      bar.setSelection(null);
      return;
    }
    const content = el("div", { class: "sel" });
    const count = el("b", { class: "sel-count" });
    count.appendChild(el("span", { class: "bl", text: plural(chosen.size, "tabsChosen") }));
    count.appendChild(el("span", { class: "bs", text: t("chosenShort", String(chosen.size)), attrs: { "aria-hidden": "true" } }));
    content.appendChild(count);
    const clear = el("button", { class: "fb-close", attrs: { type: "button", "aria-label": t("clearChoice"), title: t("clearChoice"), "data-f": "bar-clear" } });
    clear.appendChild(stroke("close", 18));
    clear.addEventListener("click", () => {
      chosen.clear();
      render();
    });
    content.appendChild(clear);

    const copyWrap = el("span", { class: "copy-wrap" });
    const copy = barButton(t("copyToAction"), "copyTo", "bar-copy", () => {
      if (copyOpen) closeCopy();
      else copyOpen = true;
      paintBar();
      if (copyOpen) ui.bar.querySelector<HTMLButtonElement>(".copy-pop .copy-target")?.focus();
    });
    copy.setAttribute("aria-haspopup", "dialog");
    copy.setAttribute("aria-expanded", copyOpen ? "true" : "false");
    copyWrap.appendChild(copy);
    if (copyOpen) copyWrap.appendChild(copyPopover());
    content.appendChild(copyWrap);
    content.appendChild(
      barButton(t("exportButton"), "exportDown", "bar-export", () => exportPanel.open(chosenExportScope(), byKey("bar-export"))),
    );
    const save = barButton(t("saveAction"), "save", "bar-save", () => void act("bar-save", saveChosen));
    save.classList.add("primary");
    content.appendChild(save);
    const signature = [...chosen].sort().join(" ");
    bar.setSelection(content, signature !== lastChoice);
    lastChoice = signature;
  }

  function barButton(label: string, icon: StrokeName | null, key: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
    const button = el("button", { class: "fb-btn", attrs: { type: "button", "data-f": key } });
    if (icon) button.appendChild(stroke(icon, 18));
    button.appendChild(el("span", { class: icon && icon !== "save" ? "bl" : "", text: label }));
    if (icon && icon !== "save") button.setAttribute("aria-label", label);
    button.addEventListener("click", () => run(button));
    if (guard.current === key) markBusy(button);
    return button;
  }

  /**
   * Copy to: every window of every browser profile, under its computer and
   * then its browser profile. "In a new window" turns the list into one row per
   * browser profile, which makes the new window there. Both boxes are for one
   * use and are unticked whenever Copy to closes.
   */
  function copyPopover(): HTMLElement {
    const pop = el("div", { class: "copy-pop", attrs: { role: "dialog", "aria-labelledby": "copy-title" } });
    const head = el("div", { class: "copy-head" });
    head.appendChild(el("h2", { class: "copy-title", text: t("copyToTitle"), attrs: { id: "copy-title" } }));
    const shut = el("button", { class: "ib", attrs: { type: "button", "aria-label": t("closeCopyTo"), title: t("closeCopyTo"), "data-f": "copy-close" } });
    shut.appendChild(stroke("close", 18));
    shut.addEventListener("click", () => {
      closeCopy();
      paintBar();
      ui.bar.querySelector<HTMLButtonElement>("[data-f='bar-copy']")?.focus();
    });
    head.appendChild(shut);
    pop.appendChild(head);

    const list = el("div", { class: "copy-list" });
    const go = (destination: Destination): void => {
      const move = moveInstead;
      closeCopy();
      const keys = [...chosen];
      void act("bar-copy", () => transfer(keys, destination, move));
    };
    for (const group of groupByComputer(profiles().filter((profile) => profile.state === "ok"), (profile) => profile.computer)) {
      const section = el("div", { class: "copy-group", attrs: { role: "group", "aria-label": group.computer } });
      const computer = el("p", { class: "copy-computer" });
      computer.append(computerIcon(group.computer, 16), el("span", { text: group.computer }));
      section.appendChild(computer);
      for (const profile of group.members) {
        const name = t("browserDotProfile", profile.browser || t("syncUnnamedDevice"), profile.profile);
        if (newWindow) {
          const button = el("button", { class: "copy-target copy-profile", attrs: { type: "button", "data-f": `ct:${profile.deviceId}|new` } });
          button.append(browserMark(profile.browser), el("span", { class: "copy-name", text: name }), el("span", { class: "copy-count", text: t("newWindowShort") }));
          button.setAttribute("aria-label", t("copyToNewWindowIn", name));
          button.addEventListener("click", () => go({ deviceId: profile.deviceId, w: "new" }));
          section.appendChild(button);
          continue;
        }
        const heading = el("p", { class: "copy-browser" });
        heading.append(browserMark(profile.browser), el("span", { class: "copy-name", text: name }));
        section.appendChild(heading);
        if (profile.windows.length === 0) section.appendChild(el("p", { class: "hint copy-none", text: t("noWindows") }));
        for (const win of profile.windows) {
          const ordinal = String(win.w + 1);
          const button = el("button", { class: "copy-target", attrs: { type: "button", "data-f": `ct:${profile.deviceId}|${win.w}` } });
          button.appendChild(el("span", { class: "copy-name", text: t("windowOrdinal", ordinal) }));
          if (profile.self && (thisWindowId !== null ? win.windowId === thisWindowId : win.focused)) button.appendChild(el("span", { class: "tag", text: t("thisWindow") }));
          button.appendChild(el("span", { class: "copy-count", text: tabsPhrase(win.tabs.length) }));
          button.setAttribute("aria-label", t("copyToWindowIn", ordinal, name, group.computer));
          button.addEventListener("click", () => go({ deviceId: profile.deviceId, w: win.w }));
          section.appendChild(button);
        }
      }
      list.appendChild(section);
    }
    pop.appendChild(list);

    const foot = el("div", { class: "copy-foot" });
    const fresh = el("label", { class: "copy-check copy-new" });
    const freshBox = el("input", { attrs: { type: "checkbox", "data-f": "copy-new" } });
    freshBox.checked = newWindow;
    freshBox.addEventListener("change", () => {
      newWindow = freshBox.checked;
      paintBar();
      ui.bar.querySelector<HTMLInputElement>("[data-f='copy-new']")?.focus();
    });
    fresh.append(freshBox, el("span", { text: t("inNewWindow") }));
    const move = el("label", { class: "copy-check copy-move" });
    const box = el("input", { attrs: { type: "checkbox", "data-f": "copy-move" } });
    box.checked = moveInstead;
    box.addEventListener("change", () => (moveInstead = box.checked));
    move.append(box, el("span", { text: t("moveInstead") }));
    foot.append(fresh, move);
    pop.appendChild(foot);
    return pop;
  }

  /** Closes Copy to. "Move instead" is a choice for one use, so it is unticked too. */
  function closeCopy(): void {
    copyOpen = false;
    moveInstead = false;
    newWindow = false;
  }

  /* Small builders -------------------------------------------------------------------- */

  function toggle(key: string, open: boolean, label: string): HTMLButtonElement {
    const button = el("button", { class: "tog", attrs: { type: "button", "aria-expanded": open ? "true" : "false", "aria-label": label, "data-f": `tog:${key}` } });
    button.appendChild(withClass(stroke("chevron", 16, 2.4), "ch"));
    button.addEventListener("click", () => flip(key));
    return button;
  }

  function flip(key: string): void {
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    menuFor = null;
    render();
  }

  /** The control with this focus key as it is on screen when asked, after any rebuild. */
  function byKey(key: string): () => HTMLElement | null {
    return () => ui.root.querySelector<HTMLElement>(`[data-f="${CSS.escape(key)}"]`);
  }

  function iconButton(icon: StrokeName, label: string, tip: string, key: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
    const button = el("button", { class: "ib sm", attrs: { type: "button", "aria-label": label, title: tip, "data-f": key } });
    button.appendChild(stroke(icon, 18));
    button.addEventListener("click", () => run(button));
    if (guard.current === key) markBusy(button);
    return button;
  }

  function withLabel(box: HTMLInputElement): HTMLElement {
    const hit = el("label", { class: "ck-hit" });
    hit.appendChild(box);
    return hit;
  }

  function withClass<T extends Element>(node: T, name: string, since?: number): T {
    node.classList.add(name);
    if (since !== undefined && node instanceof HTMLElement) node.style.animationDelay = `${-(Date.now() - since)}ms`;
    return node;
  }

  function mark(node: HTMLElement, name: string, since: number): void {
    withClass(node, name, since);
  }

  function facesOf(tabs: TabView[]): HTMLElement {
    const box = el("span", { class: "faces", attrs: { "aria-hidden": "true" } });
    for (const tab of faces(tabs)) box.appendChild(siteIcon(tab.realUrl, tab.title));
    return box;
  }

  /** The browser's own cached icon where it has one, else initials on a tint. */
  function siteIcon(url: string, title: string): HTMLElement {
    const icon = tabAvatar(url, (page) => adapter.faviconUrl(page), initialsOf(title, url));
    icon.dataset.tint = String(tintOf(url));
    return icon;
  }

  /** One address on the clipboard, through the adapter, said in the bar. */
  async function copyAddress(url: string): Promise<void> {
    try {
      await adapter.copyText(url);
      say({ tone: "success", text: t("addressCopied") });
    } catch (error) {
      say({ tone: "error", text: t("addressCopyFailed", describe(error)) });
    }
  }

  function duration(ms: number): string {
    const parts = durationParts(ms);
    switch (parts.unit) {
      case "m":
        return t("durMinutes", String(parts.m));
      case "h":
        return parts.m > 0 ? t("durHoursMinutes", String(parts.h), String(parts.m)) : t("durHours", String(parts.h));
      case "d":
        return t("durDays", String(parts.d));
      default:
        return t("durWeeks", String(parts.w));
    }
  }

  /* Highlights ---------------------------------------------------------------------- */

  function arrive(kind: "tabs" | "windows" | "rows", ids: (number | string)[]): void {
    const now = Date.now();
    for (const id of ids) {
      if (kind === "tabs") arrivedTabs.set(id as number, now);
      else if (kind === "windows") arrivedWindows.set(id as number, now);
      else arrivedRows.set(id as string, now);
    }
    scheduleClear();
  }

  /** Drops tints once they have run, and repaints so reduced motion loses them too. */
  function scheduleClear(): void {
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      const cutoff = Date.now() - HIGHLIGHT_MS;
      for (const map of [arrivedTabs, arrivedWindows, arrivedRows] as Map<unknown, number>[]) {
        for (const [key, at] of map) if (at <= cutoff) map.delete(key);
      }
      leaving = leaving.filter((entry) => entry.at > cutoff);
      render();
      if (arrivedTabs.size + arrivedWindows.size + arrivedRows.size + leaving.length > 0) scheduleClear();
    }, HIGHLIGHT_MS + 50);
  }

  /** The first arrival, scrolled into view only when it is off screen: no jump otherwise. */
  function revealArrivals(): void {
    const first = ui.root.querySelector<HTMLElement>(".is-arrived");
    if (!first || first.dataset.revealed === "true") return;
    const box = first.getBoundingClientRect();
    if (box.top >= 0 && box.bottom <= innerHeight) return;
    first.scrollIntoView({ block: "nearest", behavior: reduced.matches ? "auto" : "smooth" });
  }

  /* Actions ------------------------------------------------------------------------- */

  function say(feedback: Feedback): void {
    bar.say(feedback);
  }

  /**
   * Runs one action of the page, and ignores any other press until it ends.
   * The control that started it shows busy, at the size it had, and so does
   * any rebuild of it while the action runs; focus comes back to it after.
   */
  async function act(key: string, run: () => Promise<void>): Promise<void> {
    let hadFocus = false;
    await guard.run(key, run, {
      start: () => {
        const node = ui.root.querySelector<HTMLButtonElement>(`[data-f="${CSS.escape(key)}"]`);
        hadFocus = node !== null && document.activeElement === node;
        if (node) markBusy(node);
      },
      end: () => {
        for (const busy of ui.root.querySelectorAll<HTMLButtonElement>("button[data-acting]")) {
          busy.disabled = false;
          busy.removeAttribute("aria-busy");
          delete busy.dataset.acting;
        }
        // The bar's choice may be held off screen behind a message: built again, it is no longer busy.
        paintBar();
        // A disabled button drops focus to the page; it goes back where it was.
        if (hadFocus && (document.activeElement === null || document.activeElement === document.body)) focusKey(key);
      },
    });
  }

  function markBusy(button: HTMLButtonElement): void {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.dataset.acting = "true";
  }

  /**
   * The chosen tabs as they are now: this browser read again, and every key
   * resolved against it, so a pick carries the tab's current window and place
   * and a tab that closed since is left out rather than replaced.
   */
  async function freshViews(keys: string[]): Promise<TabView[]> {
    await readLocal();
    chosen = reconcileChosen(chosen, allWindows()).chosen;
    const kept = reconcileChosen(new Set(keys), allWindows()).chosen;
    return [...kept].map((key) => viewOf(key)).filter((tab): tab is TabView => tab !== undefined);
  }

  /** Copies, or moves, chosen tabs to a window, here or on another device. */
  async function transfer(keys: string[], destination: Destination, move: boolean): Promise<void> {
    const views = await freshViews(keys);
    if (views.length === 0) {
      render();
      say({ tone: "error", text: t("chosenGone") });
      return;
    }
    const picks: TabPick[] = views
      .filter((tab) => !(tab.deviceId === destination.deviceId && tab.w === destination.w))
      .map((tab) => ({
        deviceId: tab.deviceId,
        w: tab.w,
        t: tab.t,
        // Opened as the page itself; a move closes the parked tab by the address it really has.
        url: tab.realUrl,
        ...(tab.parked ? { sourceUrl: tab.url } : {}),
        title: tab.title,
        pinned: tab.pinned,
        ...(tab.tabId !== undefined ? { tabId: tab.tabId } : {}),
      }));
    if (picks.length === 0) {
      render();
      say({ tone: "neutral", text: t("alreadyThere", placeName(destination)) });
      return;
    }
    const here = destination.deviceId === selfId;
    const beforeIds = new Set(local.flatMap((win) => win.tabs.map((tab) => tab.tabId)));
    const beforeWindows = new Set(local.map((win) => win.windowId));
    const sources = views
      .filter((tab) => tab.deviceId === selfId && tab.tabId !== undefined)
      .map((tab) => ({ tab, windowId: local[tab.w]?.windowId }));
    const destinationName = placeName(destination);
    let result: TransferResult;
    try {
      result = await transferTabs(adapter, picks, destination, move);
    } catch (error) {
      say({ tone: "error", text: t("transferFailed", tabsPhrase(picks.length), describe(error)) });
      void track(adapter, "error_shown", { code: "transfer_failed" });
      return;
    }
    // A choice that went nowhere is kept, so Retry or another target needs no re-ticking.
    if (result.failed.length < picks.length) chosen.clear();
    await readLocal();
    const now = Date.now();
    if (here) {
      const fresh = local.flatMap((win) => win.tabs).filter((tab) => tab.tabId !== undefined && !beforeIds.has(tab.tabId));
      const target = destination.w === "new" ? local.find((win) => !beforeWindows.has(win.windowId)) : local[destination.w];
      // A move inside this browser keeps the tab's id, so it is found by where it is now.
      const landed = destination.w === "new" ? (target?.tabs ?? []) : (target?.tabs ?? []).filter((tab) => picks.some((pick) => pick.tabId === tab.tabId) || fresh.includes(tab));
      arrive("tabs", landed.map((tab) => tab.tabId as number));
      if (target) {
        expanded.add(`b:${selfId}`);
        expanded.add(`w:${selfId}|${target.w}`);
        if (target.windowId !== undefined && destination.w === "new") arrive("windows", [target.windowId]);
      }
    }
    if (move) {
      const stillHere = new Set(local.flatMap((win) => win.tabs.map((tab) => tab.tabId)));
      for (const { tab, windowId } of sources) {
        if (!stillHere.has(tab.tabId) && windowId !== undefined) leaving.push({ windowId, tab, at: now });
      }
      scheduleClear();
    }
    const remoteSources = move ? views.filter((tab) => tab.deviceId !== selfId) : [];
    const sentAway = !here ? Math.max(0, picks.length - result.failed.length) : 0;
    if ((sentAway > 0 || remoteSources.length > 0) && result.failed.length < picks.length) {
      inflight.push({
        id: (inflightSeq += 1),
        destination,
        tabs: here ? [] : picks.filter((pick) => !result.failed.some((failure) => failure.url === pick.url)).map((pick) => ({ url: pick.url, title: pick.title ?? "" })),
        moving: remoteSources.map((tab) => ({ deviceId: tab.deviceId, url: tab.url })),
        sentAt: now,
        confirmedMissing: false,
      });
      if (!here) {
        expanded.add(`b:${destination.deviceId}`);
        if (destination.w !== "new") expanded.add(`w:${destination.deviceId}|${destination.w}`);
      }
    }
    render();
    pendingMoves = await loadMoves(adapter).catch(() => pendingMoves);
    render();
    const landed = picks.length - result.failed.length;
    if (landed > 0) void track(adapter, move ? "tabs_moved" : "tabs_copied", { tabs: bucket(landed), target: here ? "same" : "other" });
    reportTransfer(result, picks.length, move, destinationName, () => void act("bar-copy", () => transfer(keys, destination, move)), here);
  }

  function reportTransfer(result: TransferResult, asked: number, move: boolean, where: string, retry: () => void, intoHere = false): void {
    const failed = result.failed.length;
    // A move from another device into this browser whose copies were made but
    // whose close could not be sent comes back as transport failures.
    if (move && intoHere && failed > 0 && result.done >= failed && result.failed.every((failure) => failure.reason === "transport")) {
      say({ tone: "error", text: t("copiedNotClosed", tabsPhrase(result.done)), action: { label: t("retryAction"), run: retry } });
      return;
    }
    const details = failed > 0 ? () => showDetails(t("transferDetailsTitle"), (body) => linesInto(body, result.failed.map((failure) => `${failure.url} · ${reasonText(failure.reason)}`))) : undefined;
    if (failed === asked) {
      const transport = result.failed.every((failure) => failure.reason === "transport");
      say({
        tone: "error",
        text: transport ? t("couldNotReach", where) : t(move ? "moveNoneDone" : "copyNoneDone", tabsPhrase(asked)),
        ...(transport ? { action: { label: t("retryAction"), run: retry } } : { details: details as () => void }),
      });
      return;
    }
    if (failed > 0) {
      say({ tone: "error", text: t(move ? "movePartial" : "copyPartial", tabsPhrase(asked - failed), String(failed)), details: details as () => void });
      return;
    }
    if (result.pending > 0) {
      say({ tone: "neutral", text: result.pending === 1 ? t("onItsWayTo", where) : t("onTheirWay", tabsPhrase(result.pending), where) });
      return;
    }
    say({
      tone: "success",
      text: t(move ? "movedTo" : "copiedTo", tabsPhrase(result.done), where),
      ...(result.undo ? { undo: async () => { await (result.undo as () => Promise<void>)(); await readLocal(); render(); } } : {}),
    });
  }

  function reasonText(reason: string): string {
    switch (reason) {
      case "unopenable":
        return t("reasonUnopenable");
      case "refused":
        return t("reasonRefused");
      case "not_found":
        return t("reasonNotFound");
      case "transport":
        return t("reasonTransport");
      default:
        return t("reasonNotReady");
    }
  }

  /**
   * Opens straight away, asleep, in new windows, through the restore engine and
   * its report: ADR-057. Undo closes the windows the restore made.
   */
  async function openSession(original: Session, label: string, only?: Set<string>): Promise<void> {
    // A parked tab opens as the page it stands for, wherever the session came from.
    const session = recovered(original);
    const before = new Set((await adapter.getWindows(false).catch(() => [])).map((win) => win.id));
    // Tabs already open are skipped (there is no switch for it any more), so
    // the page works out which they are first, to offer opening them anyway.
    const skipping = !only && settings.skipOpenDuplicates;
    let already = new Set<string>();
    if (skipping) {
      const [open, fileAccess] = await Promise.all([
        adapter.queryTabs({}).catch(() => []),
        adapter.isAllowedFileSchemeAccess().catch(() => false),
      ]);
      const urls = open.map((tab) => (typeof tab.url === "string" && tab.url !== "" ? tab.url : (tab.pendingUrl ?? ""))).filter((url) => url !== "");
      already = alreadyOpenTabs(session, urls, (url) => judgeUrl(url, { fileAccess }).openable);
    }
    notify.working("import");
    let report: RestoreReport;
    try {
      report = await restoreSession(adapter, session, {
        target: "new_windows",
        unloadRestored: settings.unloadRestored,
        discardThreshold: settings.discardThreshold,
        batchSize: settings.restoreBatchSize,
        batchDelayMs: settings.restoreDelayMs,
        skipDuplicates: skipping,
        // "Open anyway" asks again for tabs the first Open already reported on,
        // so the page listing unopenable addresses is not opened a second time.
        openPlaceholder: !only && settings.openPlaceholder,
        ...(only ? { include: (windowKey: string, index: number) => only.has(`${windowKey}:${index}`) } : {}),
      });
    } catch (error) {
      notify.failed("import", t("badgeImportFailed"));
      say({ tone: "error", text: t("openFailed", describe(error)) });
      void track(adapter, "error_shown", { code: "open_failed" });
      return;
    }
    const after = await adapter.getWindows(true).catch(() => [] as RawWindow[]);
    const made = after.filter((win) => win.id !== undefined && !before.has(win.id));
    const madeIds = made.map((win) => win.id as number);
    const undo = async (): Promise<void> => {
      const now = await adapter.getWindows(true);
      const ids = now.filter((win) => win.id !== undefined && madeIds.includes(win.id)).flatMap((win) => (win.tabs ?? []).map((tab) => tab.id)).filter((id): id is number => id !== undefined);
      if (ids.length > 0) await adapter.removeTabs(ids);
      await readLocal();
      render();
    };
    await readLocal();
    arrive("windows", madeIds);
    expanded.add(`b:${selfId}`);
    render();

    const summary = describeRestore(report);
    const details = (): void =>
      showDetails(label, (body) => {
        const host = el("div", { class: "report", attrs: { role: "status" } });
        body.appendChild(host);
        renderRestoreReport(host, summary);
        const notes = [...errors(report.issues), ...warnings(report.issues)];
        if (notes.length > 0) {
          const list = el("div", { class: "report" });
          body.appendChild(list);
          renderIssues(list, notes, { headline: plural(notes.length, "restoreNotes") });
        }
        if (report.unopenable.length > 0) linesInto(body, report.unopenable.map((entry) => `${entry.url} · ${entry.explanation}`));
      });
    const skipped = report.unopenable.length;
    // Already open: said in the neutral tone, never as a failure, with a way to open them anyway.
    const dup = report.duplicates;
    const anyway = dup > 0 && already.size > 0 ? { label: t(report.restored > 0 ? "openThoseToo" : "openAnyway"), run: () => void act("open-anyway", () => openSession(original, label, already)) } : undefined;
    if (summary.headline === "failed") {
      notify.failed("import", t("badgeImportFailed"));
      say({ tone: "error", text: t("restoreFailedHeadline"), details });
      return;
    }
    if (summary.headline !== "restored") {
      if (dup > 0 && skipped === 0) {
        notify.done("import", 0, t("badgeRestored", tabsPhrase(0)));
        say({ tone: "neutral", text: plural(dup, "allAlreadyOpen"), ...(anyway ? { action: anyway } : {}) });
        return;
      }
      notify.failed("import", t("badgeImportFailed"));
      say({
        tone: "error",
        text: dup > 0 ? t("openNoneNew", plural(dup, "alreadyOpen"), String(skipped)) : t("openNothing"),
        details,
        ...(anyway ? { action: anyway } : {}),
      });
      return;
    }
    hooks.rating.used("restore");
    void track(adapter, "session_restored", { tabs: bucket(report.restored) });
    notify.done("import", report.restored, t("badgeRestored", tabsPhrase(report.restored)));
    const opened = skipped > 0 ? t("openPartial", tabsPhrase(report.restored), String(skipped)) : openedLine(report.restored, report.windows, report.discarded);
    const text = dup > 0 ? t("openedAlsoOpen", opened, plural(dup, "alreadyOpen")) : opened;
    if (skipped > 0) {
      say({ tone: "error", text, details, undo, ...(anyway ? { action: anyway } : {}) });
      return;
    }
    const notes = report.issues.length > 0;
    say({
      tone: "success",
      text,
      undo,
      ...(notes ? { details } : {}),
      ...(anyway ? { action: anyway } : {}),
    });
  }

  async function openViews(windows: WindowView[], label: string): Promise<void> {
    const first = windows[0];
    if (!first) return;
    const source = sessionOfDevice(first.deviceId);
    const parts = windows.map((win) => pickFromSession(source, win.tabs, Date.now()));
    const session: Session = { windows: parts.flatMap((part) => part.windows).map((win, index) => ({ ...win, key: `w${index + 1}` })), source: source?.source ?? {}, capturedAt: Date.now() };
    await openSession(session, label);
  }

  async function openRef(ref: SessionRef): Promise<void> {
    const session = refSession(ref);
    if (!session) {
      say({ tone: "error", text: t("snapshotUnreadable") });
      return;
    }
    await openSession(session, refName(ref));
  }

  /** Saves windows, or a whole browser profile, as one Saved session. */
  async function saveViews(profile: ProfileView, windows: WindowView[]): Promise<void> {
    const source = sessionOfDevice(profile.deviceId);
    const parts = windows.map((win) => pickFromSession(source, win.tabs, Date.now()));
    const session: Session = {
      windows: parts.flatMap((part) => part.windows).map((win, index) => ({ ...win, key: `w${index + 1}` })),
      source: withDevice(source?.source ?? {}, profile),
      capturedAt: Date.now(),
    };
    const name = profile.self ? stamp() : t("savedFromDevice", profileName(profile), stamp());
    await saveNew(recovered(session), name);
  }

  async function saveChosen(): Promise<void> {
    const groups = new Map<string, TabView[]>();
    const views = await freshViews([...chosen]);
    for (const tab of views) {
      const id = `${tab.deviceId}|${tab.w}`;
      const list = groups.get(id) ?? [];
      list.push(tab);
      groups.set(id, list);
    }
    const windows = [...groups.values()].flatMap((tabs) => pickFromSession(sessionOfDevice((tabs[0] as TabView).deviceId), tabs, Date.now()).windows);
    // The device it came from, when every chosen tab came from one.
    const devices = new Set(views.map((tab) => tab.deviceId));
    const from = devices.size === 1 ? profileOf([...devices][0] as string) : undefined;
    const session: Session = {
      windows: windows.map((win, index) => ({ ...win, key: `w${index + 1}` })),
      source: withDevice(from ? (sessionOfDevice(from.deviceId)?.source ?? {}) : (localSession?.source ?? {}), from),
      capturedAt: Date.now(),
    };
    // The choice stays until the save is made, so a failed save keeps every tick for a retry.
    if (await saveNew(recovered(session), stamp())) {
      chosen.clear();
      paintBar();
    }
  }

  /**
   * The computer and profile a save came from, written into the session's
   * source while sync is on and the device is named, so its Saved row can say
   * where it was saved. Nothing is written when sync is off.
   */
  function withDevice(source: Session["source"], profile: ProfileView | undefined): Session["source"] {
    if (status?.kind !== "ready" || !profile) return source;
    const named = profile.self ? labelComputer(selfLabel()) : profile.computer;
    if (!named) return source;
    return { ...source, deviceName: named, profile: profile.profile };
  }

  /** True once the session is saved. */
  async function saveNew(session: Session, name: string): Promise<boolean> {
    const tabs = countSession(session).tabs;
    if (tabs === 0) {
      say({ tone: "error", text: t("nothingOpenToSave") });
      return false;
    }
    try {
      const { meta } = await saveSnapshot(adapter, session, { name });
      savedSessions.set(meta.id, session);
      await readStored();
      arrive("rows", [`s:${meta.id}`]);
      render();
      void track(adapter, "session_saved", { from: "manager", tabs: bucket(tabs) });
      say({
        tone: "success",
        text: t("savedAs", tabsPhrase(tabs), meta.name),
        undo: async () => {
          await deleteSnapshot(adapter, meta.id);
          await readStored();
          render();
        },
      });
      return true;
    } catch (error) {
      say({ tone: "error", text: t("saveFailed", describe(error)) });
      return false;
    }
  }

  async function keep(record: RecoveryRecord): Promise<void> {
    const name = t("recentSessionName", readable(record.capturedAt));
    try {
      const meta = await keepRecent(adapter, record.capturedAt, name);
      if (!meta) throw new Error(t("snapshotUnreadable"));
      await readStored();
      arrive("rows", [`s:${meta.id}`]);
      render();
      say({
        tone: "success",
        text: t("savedAs", tabsPhrase(record.tabs), meta.name),
        undo: async () => {
          await deleteSnapshot(adapter, meta.id);
          await putRecentBack(record);
        },
      });
    } catch (error) {
      say({ tone: "error", text: t("saveFailed", describe(error)) });
    }
  }

  /** The recent list has no add, so Undo writes the record back where it was. */
  async function putRecentBack(record: RecoveryRecord): Promise<void> {
    const list = (await readRecent(adapter)).filter((entry) => entry.capturedAt !== record.capturedAt);
    list.push(record);
    list.sort((a, b) => b.capturedAt - a.capturedAt);
    await adapter.storageSet({ [RECENT_KEY]: list });
    await readStored();
    render();
  }

  async function remove(ref: SessionRef): Promise<void> {
    const name = refName(ref);
    try {
      if (ref.kind === "recent") {
        await deleteRecent(adapter, ref.record.capturedAt);
        await readStored();
        render();
        say({ tone: "success", text: t("deletedNamed", name), undo: () => putRecentBack(ref.record) });
        return;
      }
      const meta = ref.meta;
      const session = savedSessions.get(meta.id) ?? (await readSnapshotSession(adapter, meta.id));
      await deleteSnapshot(adapter, meta.id);
      savedSessions.delete(meta.id);
      await readStored();
      render();
      say({
        tone: "success",
        text: t("deletedNamed", name),
        ...(session ? { undo: () => restoreSnapshot(meta, session) } : {}),
      });
    } catch (error) {
      say({ tone: "error", text: t("deleteFailed", describe(error)) });
    }
  }

  /** Writes a snapshot back exactly as it was listed: same id, name, tags and date. */
  async function restoreSnapshot(meta: SnapshotMeta, session: Session): Promise<void> {
    await saveSnapshot(adapter, session, { name: meta.name, tags: meta.tags, id: meta.id, now: new Date(meta.createdAt) });
    savedSessions.set(meta.id, session);
    await readStored();
    arrive("rows", [`s:${meta.id}`]);
    render();
  }

  async function rename(meta: SnapshotMeta, name: string): Promise<void> {
    try {
      await renameSnapshot(adapter, meta.id, name);
      await readStored();
      render();
      say({
        tone: "success",
        text: t("renamedTo", name),
        undo: async () => {
          await renameSnapshot(adapter, meta.id, meta.name);
          await tagSnapshot(adapter, meta.id, meta.tags);
          await readStored();
          render();
        },
      });
    } catch (error) {
      say({ tone: "error", text: t("renameFailed", describe(error)) });
    }
  }

  /** Item 9: a file joins Saved; nothing opens until Open is pressed. */
  async function importFile(file: File): Promise<void> {
    if (file.size > MAX_IMPORT_BYTES) {
      const issue = tooLargeIssue(file.size);
      say({ tone: "error", text: issue.message, details: () => showDetails(file.name, (body) => renderIssues(body, [issue], { headline: t("packNotImportable") })) });
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      say({ tone: "error", text: t("importFailed", file.name, describe(error)) });
      void track(adapter, "error_shown", { code: "import_failed" });
      return;
    }
    const result = loadPack(text, { recoverSuspended: settings.recoverSuspended });
    if (!result.ok || !result.session) {
      void track(adapter, "error_shown", { code: "import_refused" });
      const headline = t(result.source === null ? "fileUnrecognised" : "packNotImportable");
      say({
        tone: "error",
        text: t("importRefused", file.name),
        details: () =>
          showDetails(file.name, (body) => {
            const host = el("div", { class: "report" });
            body.appendChild(host);
            renderIssues(host, result.issues, { headline });
          }),
      });
      return;
    }
    const session = result.session;
    const name = session.name ?? file.name.replace(/\.(tabspack\.)?json$|\.txt$|\.html?$/i, "");
    try {
      const { meta } = await saveSnapshot(adapter, session, { name });
      savedSessions.set(meta.id, session);
      await readStored();
      arrive("rows", [`s:${meta.id}`]);
      render();
      const noted = warnings(result.issues);
      void track(adapter, "import_done", { format: importFormat(result.source?.id ?? ""), tabs: bucket(countSession(session).tabs) });
      say({
        tone: "success",
        text: t("importAdded", meta.name, tabsPhrase(countSession(session).tabs)),
        undo: async () => {
          await deleteSnapshot(adapter, meta.id);
          await readStored();
          render();
        },
        ...(noted.length > 0
          ? {
              details: () =>
                showDetails(meta.name, (body) => {
                  const host = el("div", { class: "report" });
                  body.appendChild(host);
                  renderIssues(host, noted, { headline: plural(noted.length, "thingsToKnow") });
                }),
            }
          : {}),
      });
    } catch (error) {
      say({ tone: "error", text: t("importFailed", file.name, describe(error)) });
      void track(adapter, "error_shown", { code: "import_failed" });
    }
  }

  /* Duplicates and Combine ---------------------------------------------------------- */

  function repeatedSessions(): SnapshotMeta[] {
    const oldestFirst = [...saved].reverse().filter((meta) => savedSessions.get(meta.id));
    const ids = tidyCandidates(oldestFirst.map((meta) => ({ id: meta.id, signature: signature(savedSessions.get(meta.id) as Session) })));
    return saved.filter((meta) => ids.includes(meta.id));
  }

  function duplicatesFound(): DuplicatesChoice {
    const repeats = repeatedSessions();
    return {
      open: openDuplicates(local),
      saved: saved
        .filter((meta) => !repeats.includes(meta))
        .map((meta) => ({ id: meta.id, name: meta.name, extra: savedSessions.get(meta.id) ? extraCopies(savedSessions.get(meta.id) as Session) : 0 }))
        .filter((entry) => entry.extra > 0),
      repeats: repeats.map((meta) => ({ id: meta.id, name: meta.name, when: readable(Date.parse(meta.createdAt)) })),
    };
  }

  function duplicateTotal(): number {
    const found = duplicatesFound();
    return found.open.reduce((sum, set) => sum + set.copies.length - 1, 0) + found.saved.reduce((sum, entry) => sum + entry.extra, 0) + found.repeats.length;
  }

  async function openDuplicatesDialog(): Promise<void> {
    await readLocal();
    showDuplicates(duplicatesFound(), (choice) => void removeDuplicates(choice));
  }

  async function removeDuplicates(choice: DuplicatesChoice): Promise<void> {
    const undos: (() => Promise<void>)[] = [];
    let removed = 0;
    let failure: unknown = null;
    try {
      // Open tabs: the first copy stays, the others close. Undo opens them
      // again, asleep, in the window each was in.
      const closing = choice.open.flatMap((set) => set.copies.slice(1));
      const ids = closing.map((tab) => tab.tabId).filter((id): id is number => id !== undefined);
      if (ids.length > 0) {
        const windowsBefore = local.map((win) => win.windowId);
        await adapter.removeTabs(ids);
        removed += ids.length;
        undos.push(async () => {
          await readLocal();
          for (const tab of closing) {
            const windowId = windowsBefore[tab.w];
            const win = local.find((candidate) => candidate.windowId === windowId);
            await transferTabs(adapter, [{ deviceId: selfId, w: tab.w, t: tab.t, url: tab.realUrl, title: tab.title, pinned: tab.pinned }], { deviceId: selfId, w: win ? win.w : "new" }, false);
          }
        });
      }
      for (const entry of choice.saved) {
        const meta = saved.find((candidate) => candidate.id === entry.id);
        const session = savedSessions.get(entry.id);
        if (!meta || !session) continue;
        const cleaned = withoutDuplicates(session);
        await saveSnapshot(adapter, cleaned, { name: meta.name, tags: meta.tags, id: meta.id, now: new Date(meta.createdAt) });
        savedSessions.set(meta.id, cleaned);
        removed += entry.extra;
        undos.push(() => restoreSnapshot(meta, session));
      }
      for (const entry of choice.repeats) {
        const meta = saved.find((candidate) => candidate.id === entry.id);
        const session = savedSessions.get(entry.id);
        if (!meta || !session) continue;
        await deleteSnapshot(adapter, meta.id);
        savedSessions.delete(meta.id);
        removed += 1;
        undos.push(() => restoreSnapshot(meta, session));
      }
    } catch (error) {
      failure = error;
    }
    await Promise.all([readLocal(), readStored()]);
    render();
    const undo = async (): Promise<void> => {
      for (const each of undos.reverse()) await each();
      await Promise.all([readLocal(), readStored()]);
      render();
    };
    switch (duplicatesOutcome(removed, failure !== null)) {
      case "partial":
        say({ tone: "error", text: t("dupPartial", plural(removed, "dupRemoved"), describe(failure)), undo });
        return;
      case "failed":
        say({ tone: "error", text: t("dupFailed", describe(failure)) });
        return;
      case "removed":
        say({ tone: "success", text: plural(removed, "dupRemoved"), undo });
        return;
      case "nothing":
        return;
    }
  }

  async function combinePicked(): Promise<void> {
    const parts = saved.filter((meta) => picked.has(meta.id));
    const sessions = parts.map((meta) => savedSessions.get(meta.id)).filter((session): session is Session => Boolean(session));
    if (sessions.length < 2) return;
    const name = t("combineName", plural(sessions.length, "sessions"));
    try {
      const merged = combine(sessions, name);
      const { meta } = await saveSnapshot(adapter, merged, { name });
      savedSessions.set(meta.id, merged);
      for (const part of parts) await deleteSnapshot(adapter, part.id);
      combining = false;
      picked.clear();
      ui.combine.setAttribute("aria-pressed", "false");
      await readStored();
      arrive("rows", [`s:${meta.id}`]);
      render();
      say({
        tone: "success",
        text: t("combinedInto", plural(parts.length, "sessions"), tabsPhrase(countSession(merged).tabs)),
        undo: async () => {
          await deleteSnapshot(adapter, meta.id);
          for (const part of parts) {
            const session = savedSessions.get(part.id);
            if (session) await restoreSnapshot(part, session);
          }
        },
      });
    } catch (error) {
      say({ tone: "error", text: t("combineFailed", describe(error)) });
    }
  }

  /* Export scopes ------------------------------------------------------------------- */

  function defaultExportScope(): ExportScope {
    if (chosen.size > 0) return chosenExportScope();
    const tabs = local.reduce((sum, win) => sum + win.tabs.length, 0);
    return {
      title: (count) => t("exportAllTitle", String(count)),
      tabs,
      session: async () => collectSession(adapter, { scope: "all_windows", includeIncognito: settings.includeIncognito }),
    };
  }

  function chosenExportScope(): ExportScope {
    const keys = [...chosen];
    return {
      title: (count) => plural(count, "exportChosen"),
      tabs: keys.length,
      session: async () => {
        const groups = new Map<string, TabView[]>();
        for (const tab of await freshViews(keys)) {
          const list = groups.get(`${tab.deviceId}|${tab.w}`) ?? [];
          list.push(tab);
          groups.set(`${tab.deviceId}|${tab.w}`, list);
        }
        const windows = [...groups.values()].flatMap((tabs) => pickFromSession(sessionOfDevice((tabs[0] as TabView).deviceId), tabs, Date.now()).windows);
        return recovered({ windows: windows.map((win, index) => ({ ...win, key: `w${index + 1}` })), source: localSession?.source ?? {}, capturedAt: Date.now() });
      },
    };
  }

  /* Choosing and dragging ----------------------------------------------------------- */

  function wireDrag(): void {
    // Shift-click chooses a range in screen order. Caught before the label
    // forwards the click to its box, so the box does not also toggle.
    ui.root.addEventListener(
      "click",
      (event) => {
        const row = (event.target as Element).closest<HTMLElement>(".trow[data-k]");
        if (!row || (event.target as Element).closest(".copy-addr")) return;
        const key = row.dataset.k as string;
        if (event.shiftKey && lastKey && lastKey !== key) {
          event.preventDefault();
          const order = [...ui.root.querySelectorAll<HTMLElement>(".trow[data-k]")].map((node) => node.dataset.k as string);
          for (const each of rangeKeys(order, lastKey, key)) chosen.add(each);
          lastKey = key;
          render();
          focusKey(`t:${key}`);
          return;
        }
        lastKey = key;
      },
      true,
    );

    let dragKeys: string[] | null = null;
    const hint = ui.hint;
    ui.root.addEventListener("dragstart", (event) => {
      const row = (event.target as Element).closest<HTMLElement>(".trow[data-k]");
      if (!row || !event.dataTransfer) return;
      const key = row.dataset.k as string;
      if (!chosen.has(key)) {
        chosen = new Set([key]);
        paintBar();
      }
      dragKeys = [...chosen];
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("text/plain", tabsPhrase(dragKeys.length));
      row.classList.add("dragging");
    });
    ui.root.addEventListener("dragover", (event) => {
      if (!dragKeys) return;
      const zone = (event.target as Element).closest<HTMLElement>("[data-drop]");
      for (const node of ui.root.querySelectorAll(".drop-ok")) if (node !== zone) node.classList.remove("drop-ok");
      if (!zone) {
        hint.hidden = true;
        return;
      }
      event.preventDefault();
      const moving = event.shiftKey;
      if (event.dataTransfer) event.dataTransfer.dropEffect = moving ? "move" : "copy";
      zone.classList.add("drop-ok");
      hint.hidden = false;
      hint.textContent = t(moving ? "dragMove" : "dragCopy", tabsPhrase(dragKeys.length));
      hint.style.left = `${Math.min(event.clientX + 14, innerWidth - hint.offsetWidth - 8)}px`;
      hint.style.top = `${event.clientY + 14}px`;
    });
    ui.root.addEventListener("dragleave", (event) => {
      if (!ui.root.contains(event.relatedTarget as Node | null)) hint.hidden = true;
    });
    ui.root.addEventListener("drop", (event) => {
      const zone = (event.target as Element).closest<HTMLElement>("[data-drop]");
      if (!dragKeys || !zone) return;
      event.preventDefault();
      const keys = dragKeys;
      dragKeys = null;
      hint.hidden = true;
      const [deviceId, w] = (zone.dataset.drop as string).split("|");
      const move = event.shiftKey;
      void act("bar-copy", () => transfer(keys, { deviceId: deviceId as string, w: Number(w) }, move));
    });
    ui.root.addEventListener("dragend", () => {
      dragKeys = null;
      hint.hidden = true;
      for (const node of ui.root.querySelectorAll(".drop-ok, .dragging")) node.classList.remove("drop-ok", "dragging");
    });
  }

  /** What other devices sent here since a page last looked, one bar message for all. */
  async function readInbox(): Promise<void> {
    const polled = await pollInboxOnOpen(adapter, transport).catch(() => null);
    // Another page or the worker holds the inbox right now: it reports what it
    // applies, so this poll says nothing, and certainly not an error.
    if (!polled || polled.result.busy) return;
    const text = noticeText(polled.notices);
    if (text) say({ tone: polled.notices.some((notice) => notice.refused.length > 0 || notice.notFound > 0) ? "error" : "success", text });
    if (polled.result.applied > 0 || polled.notices.length > 0) await refresh();
    const problem = status?.kind === "ready" ? status.state.lastError : null;
    // Said once per problem, not on every visit: the error stays in the sync state.
    if (problem?.code === "move_expired") {
      const shown = await adapter.sessionGet("sessionsMoveExpiredSeen").catch(() => null);
      if (shown !== problem.at) {
        await adapter.sessionSet({ sessionsMoveExpiredSeen: problem.at }).catch(() => undefined);
        say({ tone: "error", text: t("moveExpired", tabsPhrase(problem.tabs ?? 0)) });
      }
    }
  }

  function noticeText(notices: InboxNotice[]): string {
    const sum = (pick: (notice: InboxNotice) => number): number => notices.reduce((total, notice) => total + pick(notice), 0);
    const parts: string[] = [];
    const opened = sum((notice) => notice.opened);
    const closed = sum((notice) => notice.closed);
    const missing = sum((notice) => notice.notFound);
    const refused = sum((notice) => notice.refused.length);
    if (opened > 0) parts.push(t("inboxOpened", tabsPhrase(opened)));
    if (closed > 0) parts.push(t("inboxClosed", tabsPhrase(closed)));
    if (missing > 0) parts.push(t("inboxNotFound", tabsPhrase(missing)));
    if (refused > 0) parts.push(t("inboxRefused", tabsPhrase(refused)));
    return parts.join(" ");
  }

  /* Page ---------------------------------------------------------------------------- */

  const ready = refresh();
  void ready.then(readInbox);

  return {
    refresh,
    paint(latest: Settings): void {
      const rescan = latest.includeIncognito !== settings.includeIncognito;
      settings = latest;
      exportPanel.paint(latest);
      if (rescan) void readLocal().then(render);
    },
    showDevice(deviceId: string): void {
      expanded.add(`b:${deviceId}`);
      void refresh().then(() => {
        const row = ui.root.querySelector<HTMLElement>(`[data-key="b:${CSS.escape(deviceId)}"]`);
        row?.scrollIntoView({ block: "start" });
        row?.querySelector<HTMLButtonElement>(".tog")?.focus({ preventScroll: true });
      });
    },
    focusImport(): void {
      ui.importButton.focus();
      // Again once the first list is painted, which can take focus with it.
      void ready.then(() => ui.importButton.focus());
    },
    open: openSession,
    say,
  };
}

/** The address as a row shows it: whole, without `https://`, cut by CSS with an ellipsis. */
function withoutScheme(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readable(epoch: number): string {
  const when = new Date(epoch);
  if (Number.isNaN(when.getTime())) return "";
  return when.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function readableDay(epoch: number): string {
  const when = new Date(epoch);
  if (Number.isNaN(when.getTime())) return "";
  return when.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function longTime(epoch: number): string {
  return new Date(epoch).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** "Mon 15 Dec, 01:30": the name a save gets when the person did not type one. */
function stamp(): string {
  return stampOf(new Date());
}

/** The format an import was read as, as one of the counted names, or `other`. */
function importFormat(id: string): (typeof EVENTS.import_done.format)[number] {
  return (EVENTS.import_done.format as readonly string[]).includes(id) ? (id as (typeof EVENTS.import_done.format)[number]) : "other";
}
