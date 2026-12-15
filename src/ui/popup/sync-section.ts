// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The popup as a sync hub, task T-727, after the owner-approved preview
 * (docs/plans/sessions-redesign-preview-v5.html). It owns everything about
 * sync the popup shows:
 *
 * - The account at the top: the email's letter and the email, and one status
 *   line that says honestly where sync stands (hub-model.ts decides it).
 * - Signed out, a hero with one reason and one button, Turn on sync, which
 *   opens the sign in on Settings: a popup closes the moment the person
 *   switches to their email for the code.
 * - A compact banner for each browser waiting to join, with Approve and Not
 *   me and the number to compare (ADR-053), and this browser's own number
 *   while it waits to be approved.
 * - Tabs from other devices, like the browser's own history menu: a row per
 *   browser profile (computer icon, browser mark, name, how many tabs, when
 *   it last sent), opening in place to its first tabs. Clicking a tab opens
 *   it in this window through the restore engine, asleep and behind the tab
 *   in front, like every open (ADR-024, ADR-057, ADR-058). "Show all" hands
 *   the device to the Sessions page.
 *
 * The list is shown from the cache at once, then refreshed, because the popup
 * is open for seconds and a spinner would be all it showed. A parked tab is
 * shown, looked up and opened as the page it stands for (sessions-model.ts).
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { syncErrorCode, track } from "../../core/analytics.js";
import { DEFAULT_RESTORE_POLICY, restoreSession } from "../../core/restore.js";
import {
  approveJoinRequest,
  denyJoinRequest,
  listJoinRequests,
  openDevice,
  pollJoin,
  refreshDevices,
  rejoin,
  runSync,
  setUpKey,
  syncStatus,
  type KeyStep,
  type PendingJoin,
  type SyncStatus,
} from "../../core/sync/engine.js";
import { labelComputer, labelProfile } from "../../core/sync/names.js";
import { loadCache, type CachedDevice, type SyncCache } from "../../core/sync/state.js";
import { createTransport, type SyncError } from "../../core/sync/transport.js";
import type { Session } from "../../types/session.js";
import { clear, el, must } from "../shared/dom.js";
import { plural, t } from "../shared/i18n.js";
import { initNamingCard } from "../shared/naming-card.js";
import { ago, clock, errorText, joinAnswerGuard, joinWords, renderJoinRequests, tabAvatar } from "../shared/sync-view.js";
import { tabs as tabsPhrase } from "../shared/wording.js";
import { browserMark, computerIcon, stroke } from "../manager/sessions-icons.js";
import { hostOf, initialsOf, pickFromSession, recovered, sessionWindows, tintOf, type TabView } from "../manager/sessions-model.js";
import { FIRST_TABS, hubLine, initialOf, worthListing, type HubLine } from "./hub-model.js";

/** How often a waiting browser asks whether it was approved, while the popup is open. */
const POLL_MS = 3000;

export interface HubHooks {
  /** Signed in or not: the popup decides which button is primary. */
  signedIn(on: boolean): void;
  /** One line of feedback under the actions. */
  say(tone: "success" | "error", text: string): void;
}

type Loaded =
  | { state: "loading" }
  | { state: "ok"; session: Session; tabs: TabView[] }
  | { state: "note"; text: string };

export function initSyncSection(adapter: BrowserAdapter, hooks: HubHooks): void {
  const ui = {
    avatar: must<HTMLSpanElement>("#avatar"),
    avatarMark: must<HTMLImageElement>("#avatar-mark"),
    avatarLetter: must<HTMLSpanElement>("#avatar-letter"),
    whoName: must<HTMLSpanElement>("#who-name"),
    whoDot: must<HTMLSpanElement>("#who-dot"),
    whoStatus: must<HTMLSpanElement>("#who-status"),
    hero: must<HTMLElement>("#hero"),
    heroMarks: must<HTMLDivElement>("#hero-marks"),
    turnOn: must<HTMLButtonElement>("#turn-on"),
    note: must<HTMLParagraphElement>("#sync-note"),
    action: must<HTMLButtonElement>("#sync-action"),
    section: must<HTMLElement>("#sync"),
    list: must<HTMLUListElement>("#sync-list"),
    requests: must<HTMLDivElement>("#sync-requests"),
    join: must<HTMLDivElement>("#sync-join"),
    joinTitle: must<HTMLParagraphElement>("#sync-join-title"),
    joinLead: must<HTMLParagraphElement>("#sync-join-lead"),
    joinNumber: must<HTMLParagraphElement>("#sync-join-number"),
    joinStatus: must<HTMLParagraphElement>("#sync-join-status"),
    joinStatusText: must<HTMLSpanElement>("#sync-join-status-text"),
    joinRetry: must<HTMLButtonElement>("#sync-join-retry"),
    freshOpen: must<HTMLButtonElement>("#sync-fresh-open"),
  };
  const transport = createTransport();
  let poller: ReturnType<typeof setInterval> | null = null;
  let status: SyncStatus | null = null;
  let cache: SyncCache | null = null;
  let refreshing = false;
  let error: SyncError | null = null;
  /** Each other device's tabs, fetched once per opening of the popup. */
  const loaded = new Map<string, Loaded>();
  const expanded = new Set<string>();
  /** The first readable device opens by itself, once, as in the preview. */
  let opened = false;
  let opening = false;
  /** Where the action button goes. */
  let actionTarget = "manager.html#settings";
  /** One answer at a time per join request, across its Approve and Not me. */
  const answerJoin = joinAnswerGuard();

  ui.heroMarks.append(stroke("laptop", 20), stroke("computer", 20), browserMark("chrome", 18), browserMark("edge", 18), browserMark("firefox", 18));
  ui.turnOn.addEventListener("click", () => void adapter.openExtensionPage("manager.html#settings=sync"));
  ui.action.addEventListener("click", () => void adapter.openExtensionPage(actionTarget));
  ui.freshOpen.addEventListener("click", () => void adapter.openExtensionPage("manager.html#settings"));
  ui.joinRetry.addEventListener("click", () => {
    ui.joinRetry.disabled = true;
    void rejoin(adapter, transport)
      .then(paintKey)
      .finally(() => (ui.joinRetry.disabled = false));
  });

  const naming = initNamingCard(must<HTMLElement>("#naming-card"), adapter, {
    done: (saved) => {
      if (saved) say(t("namingSaved", saved.profile, saved.computer));
    },
    focusAfter: () => must<HTMLButtonElement>("#save"),
  });

  void start();

  async function start(): Promise<void> {
    status = await syncStatus(adapter);
    cache = status.kind === "signed_out" ? null : await loadCache(adapter);
    error = null;
    refreshing = status.kind === "ready";
    paint();
    if (status.kind === "needs_key") {
      paintKey(await setUpKey(adapter, transport));
      return;
    }
    if (status.kind !== "ready") return;
    const view = await refreshDevices(adapter, transport);
    refreshing = false;
    status = view.status;
    cache = view.cache;
    error = view.error;
    paint();
    if (status.kind !== "ready") return;
    // The key may have arrived since this browser was last named: ask once, here,
    // after the list is fetched so the card can offer the computers already known.
    await naming.check();
    if (error) return;
    void paintRequests();
    await Promise.all(others().map((device) => load(device)));
  }

  /* The account and the status line -------------------------------------------------- */

  function paint(): void {
    const kind = status?.kind ?? "signed_out";
    const signedIn = kind !== "signed_out";
    hooks.signedIn(signedIn);
    const email = status && status.kind !== "signed_out" ? status.state.email : "";
    ui.avatarMark.hidden = signedIn;
    ui.avatarLetter.hidden = !signedIn;
    ui.avatarLetter.textContent = signedIn ? initialOf(email) : "";
    ui.avatar.classList.toggle("on", signedIn);
    ui.whoName.textContent = signedIn ? email : t("brandName");
    ui.whoName.title = signedIn ? email : "";

    const line = hubLine({
      status: kind,
      refreshing,
      error: error?.code ?? (status?.kind === "ready" ? (status.state.lastError?.code ?? null) : null),
      fetchedAt: cache?.fetchedAt ?? null,
      lastUploadAt: status && status.kind !== "signed_out" ? status.state.lastUploadAt : null,
      devices: cache?.devices.length ?? 0,
    });
    ui.whoDot.dataset.dot = line.dot;
    ui.whoStatus.textContent = lineText(line, status);

    ui.hero.hidden = signedIn;
    ui.note.hidden = true;
    ui.action.hidden = true;
    if (kind === "signed_out") {
      const again = status?.kind === "signed_out" && status.reason === "unauthorized";
      ui.turnOn.textContent = t(again ? "syncSignInAgainAction" : "syncTurnOn");
      if (again) say(t("syncErrUnauthorized"));
    } else if (kind === "no_permission") {
      say(t("syncErrNoPermission"));
      showAction(t("syncAllowAction"), "manager.html#settings");
    } else if (kind === "ready" && error) {
      if (error.code === "offline") {
        if (!cache) say(t("syncErrOfflineNoList"));
      } else say(errorText(error, cache?.fetchedAt ?? null));
    }
    if (kind !== "needs_key") ui.join.hidden = true;
    if (kind !== "ready") renderJoinRequests(ui.requests, [], () => undefined);
    paintList();
  }

  function lineText(line: HubLine, current: SyncStatus | null): string {
    switch (line.kind) {
      case "off":
        return t(current?.kind === "signed_out" && current.reason === "unauthorized" ? "popupSignedOut" : "popupSyncOff");
      case "joining":
        return t("syncJoinWaiting");
      case "paused":
        return t("popupSyncPaused");
      case "syncing":
        return joinParts([t("popupSyncing"), line.devices > 0 ? plural(line.devices, "devices") : ""]);
      case "offline":
        return joinParts([t("popupOffline"), line.at ? t("syncAsOf", clock(line.at)) : ""]);
      case "problem":
        return t("popupSyncProblem");
      case "synced": {
        const when = line.at === null ? "" : Date.now() - line.at < 60_000 ? t("popupSyncedJustNow") : t("popupSyncedAgo", ago(line.at));
        return joinParts([when, plural(line.devices, "devices")]);
      }
    }
  }

  function say(text: string): void {
    ui.note.textContent = text;
    ui.note.hidden = false;
  }

  function showAction(label: string, target: string): void {
    actionTarget = target;
    ui.action.textContent = label;
    ui.action.hidden = false;
  }

  /* Approving other browsers: a compact banner on top --------------------------------- */

  async function paintRequests(): Promise<void> {
    const listed = await listJoinRequests(adapter, transport);
    if (!listed.ok) return;
    renderJoinRequests(
      ui.requests,
      listed.value,
      (request, approve, button) => {
        // Approve and Not me answer one request: while either works, both wait.
        const both = [...(button.parentElement?.querySelectorAll("button") ?? [button])];
        void (async () => {
          const ran = await answerJoin(
            request.joinId,
            both,
            async () => {
              const pending = listed.value.find((candidate) => candidate.joinId === request.joinId) as PendingJoin;
              const result = approve
                ? await approveJoinRequest(adapter, transport, pending)
                : await denyJoinRequest(adapter, transport, pending.joinId);
              if (!result.ok) {
                hooks.say("error", errorText(result.error));
                void track(adapter, "error_shown", { code: syncErrorCode(result.error.code) });
              } else {
                hooks.say("success", t(approve ? "syncRequestApproved" : "syncRequestDenied"));
                if (approve) void track(adapter, "device_approved");
              }
            },
            () => hooks.say("error", t("syncErrServer")),
          );
          if (ran) await paintRequests().catch(() => undefined);
        })();
      },
      { compact: true },
    );
  }

  /* This browser waiting to be approved -------------------------------------------- */

  function paintKey(step: KeyStep): void {
    if (step.kind === "ready") {
      stopPolling();
      ui.join.hidden = true;
      void (async () => {
        await runSync(adapter, transport).catch(() => undefined);
        await start();
      })();
      return;
    }
    if (step.kind === "error") {
      stopPolling();
      ui.join.hidden = true;
      say(errorText(step.error));
      showAction(t("syncFinishSetUp"), "manager.html#settings");
      return;
    }
    const words = joinWords(step.kind === "rejoin" ? true : step.again);
    ui.join.hidden = false;
    ui.joinTitle.textContent = words.title;
    ui.joinLead.textContent = words.lead;
    ui.joinRetry.textContent = t(step.kind === "rejoin" ? "syncJoinAskToJoin" : "syncJoinRetry");
    if (step.kind === "denied" || step.kind === "rejoin") {
      stopPolling();
      ui.joinNumber.hidden = true;
      ui.joinStatus.hidden = true;
      ui.joinLead.textContent = t(step.kind === "rejoin" ? "syncJoinRejoinLead" : "syncJoinDenied");
      ui.joinRetry.hidden = false;
      return;
    }
    ui.joinNumber.hidden = false;
    ui.joinNumber.textContent = step.number;
    ui.joinNumber.setAttribute("aria-label", t("syncJoinNumberLabel", step.number));
    ui.joinStatus.hidden = false;
    ui.joinStatusText.textContent = t("syncJoinWaiting");
    ui.joinRetry.hidden = true;
    if (!poller) poller = setInterval(() => void pollJoin(adapter, transport).then(paintKey), POLL_MS);
  }

  function stopPolling(): void {
    if (poller) clearInterval(poller);
    poller = null;
  }

  /* Tabs from other devices ---------------------------------------------------------- */

  function others(): CachedDevice[] {
    return (cache?.devices ?? []).filter((device) => device.deviceId !== cache?.self);
  }

  async function load(device: CachedDevice): Promise<void> {
    if (device.read !== "ok") return;
    loaded.set(device.deviceId, { state: "loading" });
    const result = await openDevice(adapter, transport, device.deviceId).catch(() => null);
    if (!result) loaded.set(device.deviceId, { state: "note", text: t("syncErrServer") });
    else if (result.ok) {
      const tabs = sessionWindows(result.session, device.deviceId).flatMap((win) => win.tabs).filter((tab) => worthListing(tab.realUrl));
      loaded.set(device.deviceId, { state: "ok", session: result.session, tabs });
      if (!opened && tabs.length > 0) {
        opened = true;
        expanded.add(device.deviceId);
      }
    } else if (result.reason === "transport") loaded.set(device.deviceId, { state: "note", text: errorText(result.error, cache?.fetchedAt ?? null) });
    else loaded.set(device.deviceId, { state: "note", text: t(result.reason === "rolled_back" ? "syncRolledBack" : result.reason === "unreadable" ? "syncCantReadHint" : "syncDeviceEmpty") });
    paintList();
  }

  function paintList(): void {
    const ready = status?.kind === "ready";
    ui.section.hidden = !ready || !cache;
    if (ui.section.hidden) return;
    // A focused row keeps focus across a repaint.
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.["f"];
    clear(ui.list);
    const devices = others();
    if (devices.length === 0) {
      ui.list.appendChild(el("li", { class: "hub-empty", text: refreshing ? t("syncRefreshing") : t("syncNoOtherDevices") }));
      return;
    }
    for (const device of devices) ui.list.appendChild(row(device));
    if (focusKey) ui.list.querySelector<HTMLElement>(`[data-f="${CSS.escape(focusKey)}"]`)?.focus();
  }

  function row(device: CachedDevice): HTMLLIElement {
    const item = el("li", { class: "hub-device" });
    const open = expanded.has(device.deviceId);
    const name = labelComputer(device.label) || t("syncUnnamedDevice");
    const head = el("button", {
      class: "hub-dev",
      attrs: { type: "button", "aria-expanded": String(open), "aria-controls": `hub-tabs-${device.deviceId}`, "data-f": `d:${device.deviceId}` },
    });
    const icon = computerIcon(name, 18);
    icon.classList.add("hub-dev-icon");
    head.appendChild(icon);
    const words = el("span", { class: "hub-dev-words" });
    words.appendChild(el("span", { class: "hub-dev-name", text: name }));
    words.appendChild(el("span", { class: "hub-dev-meta", text: deviceMeta(device) }));
    head.appendChild(words);
    if (device.label?.browser) head.appendChild(browserMark(device.label.browser, 16));
    const chevron = stroke("chevron", 16, 2.4);
    chevron.classList.add("hub-chev");
    head.appendChild(chevron);
    if (device.read === "unreadable" || device.read === "rolled_back") head.dataset.read = device.read;
    head.addEventListener("click", () => {
      // The person chose; a late load no longer opens a row on its own.
      opened = true;
      if (expanded.has(device.deviceId)) expanded.delete(device.deviceId);
      else expanded.add(device.deviceId);
      paintList();
    });
    item.appendChild(head);
    if (open) item.appendChild(tabsOf(device));
    return item;
  }

  /** "Edge · Work · 6 tabs · 2 minutes ago". */
  function deviceMeta(device: CachedDevice): string {
    if (device.read === "unreadable") return t("syncCantRead");
    const parts: string[] = [];
    if (device.label) parts.push(device.label.browser || t("syncUnnamedDevice"), labelProfile(device.label));
    const got = loaded.get(device.deviceId);
    if (got?.state === "ok") parts.push(tabsPhrase(got.tabs.length));
    parts.push(device.updatedAt ? ago(device.updatedAt) : t("syncNeverUpdated"));
    return joinParts(parts);
  }

  function tabsOf(device: CachedDevice): HTMLElement {
    const body = el("div", { class: "hub-tabs", attrs: { id: `hub-tabs-${device.deviceId}` } });
    const got = loaded.get(device.deviceId);
    if (device.read === "unreadable") return note(body, t("syncCantReadHint"));
    if (device.read === "rolled_back") return note(body, t("syncRolledBack"));
    // No record and no readable label: a browser that signed in but never got the key, such as one left from before Start fresh.
    if (device.read === "empty") return note(body, t("syncDeviceWaiting"));
    if (!got) return note(body, error ? errorText(error, cache?.fetchedAt ?? null) : t("syncLoadingTabs"));
    if (got.state === "loading") return note(body, t("syncLoadingTabs"));
    if (got.state === "note") return note(body, got.text);
    if (got.tabs.length === 0) return note(body, t("syncDeviceEmpty"));
    for (const tab of got.tabs.slice(0, FIRST_TABS)) body.appendChild(tabButton(got.session, tab));
    if (got.tabs.length > FIRST_TABS) {
      const all = el("button", {
        class: "hub-more",
        text: t("popupShowAll", tabsPhrase(got.tabs.length)),
        attrs: { type: "button", "data-f": `all:${device.deviceId}` },
      });
      all.addEventListener("click", () => void adapter.openExtensionPage(`manager.html#devices=${encodeURIComponent(device.deviceId)}`));
      body.appendChild(all);
    }
    return body;
  }

  function tabButton(session: Session, tab: TabView): HTMLButtonElement {
    const title = tab.title || hostOf(tab.realUrl);
    const button = el("button", {
      class: "hub-tab",
      attrs: { type: "button", title: `${title}\n${tab.realUrl}`, "aria-label": t("popupOpenTab", title), "data-f": `t:${tab.key}` },
    });
    // A parked tab is shown, looked up and opened as the page it stands for.
    const icon = tabAvatar(tab.realUrl, (page) => adapter.faviconUrl(page), initialsOf(tab.title, tab.realUrl));
    icon.dataset.tint = String(tintOf(tab.realUrl));
    button.appendChild(icon);
    button.appendChild(el("span", { class: "hub-tab-title", text: title }));
    button.appendChild(el("span", { class: "hub-tab-host", text: hostOf(tab.realUrl) }));
    button.addEventListener("click", () => void openHere(session, tab, button));
    return button;
  }

  /**
   * One tab of another device, into this window, asleep and behind the tab in
   * front: the restore engine's `intoWindow`, as copying into a window does
   * (T-723). Unpinned, because one page opened from a menu is an ordinary tab.
   * An address already open is not opened twice, and says so.
   */
  async function openHere(session: Session, tab: TabView, button: HTMLButtonElement): Promise<void> {
    if (opening) return;
    opening = true;
    button.setAttribute("aria-busy", "true");
    try {
      const picked = recovered(pickFromSession(session, [tab], Date.now()));
      for (const win of picked.windows) for (const one of win.tabs) one.pinned = false;
      const current = await adapter.getCurrentWindow(false).catch(() => null);
      const report = await restoreSession(adapter, picked, {
        ...DEFAULT_RESTORE_POLICY,
        unloadRestored: true,
        openPlaceholder: false,
        ...(current?.id !== undefined ? { intoWindow: current.id } : {}),
      });
      if (report.restored > 0) hooks.say("success", t("popupOpenedHere", tab.title || hostOf(tab.realUrl)));
      else if (report.duplicates > 0) hooks.say("success", t("popupAlreadyOpen"));
      else hooks.say("error", t("popupOpenFailed", report.unopenable[0]?.explanation ?? t("syncErrServer")));
    } catch (failure) {
      hooks.say("error", t("popupOpenFailed", failure instanceof Error ? failure.message : String(failure)));
    } finally {
      opening = false;
      button.removeAttribute("aria-busy");
    }
  }

  function note(body: HTMLElement, text: string): HTMLElement {
    body.appendChild(el("p", { class: "hub-note", text }));
    return body;
  }
}

function joinParts(parts: string[]): string {
  return parts.filter((part) => part !== "").join(" · ");
}
