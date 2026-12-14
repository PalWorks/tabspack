// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The popup's Other devices section, task T-719. Like the device menu of a
 * browser: each of your other devices, what it is and how fresh, and its tabs
 * one click away. It is shown from the cached list at once, then refreshed,
 * because the popup is open for seconds and a spinner would be all it showed.
 *
 * Nothing here opens a tab. Open all hands the device to the manager page,
 * which opens it in the import preview: DOMAIN business rule 4. Signing in also
 * happens there, because a popup closes the moment the person switches to
 * their email for the code.
 *
 * T-720: a browser waiting to be approved shows its two digit number here
 * too, and a browser that syncs shows a banner above everything else for each
 * browser waiting to join, with Approve and Not me. Start fresh needs a code
 * the popup would lose, so it opens Settings.
 *
 * T-724 (ADR-059): every device is named by its computer and its browser
 * profile, this one included, and the naming card is asked here when the key
 * arrives while the popup is the page that is open. Every link goes to the
 * Sessions page or to Settings, where sync lives since T-722.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import {
  approveJoinRequest,
  askToJoin,
  denyJoinRequest,
  listJoinRequests,
  openDevice,
  pollJoin,
  refreshDevices,
  runSync,
  setUpKey,
  syncStatus,
  type DevicesView,
  type KeyStep,
  type PendingJoin,
  type SyncStatus,
} from "../../core/sync/engine.js";
import { deviceNames, labelComputer, labelProfile } from "../../core/sync/names.js";
import { loadCache, type CachedDevice } from "../../core/sync/state.js";
import { createTransport } from "../../core/sync/transport.js";
import type { Session } from "../../types/session.js";
import { clear, el, must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { initNamingCard } from "../shared/naming-card.js";
import {
  ago,
  clock,
  errorText,
  hostOf,
  joinWords,
  renderJoinRequests,
  tabAvatar,
  tabTimes,
  tabTimesLine,
} from "../shared/sync-view.js";
import { formatDuration } from "../../core/opened.js";
import { shortUrl } from "../manager/sessions-model.js";

/** Tabs shown before "Show N more", so a device with 300 tabs does not become the popup. */
const FIRST_TABS = 5;
/** Tabs shown after it, still bounded: the full list is the manager's job. */
const MORE_TABS = 50;
/** How often a waiting browser asks whether it was approved, while the popup is open. */
const POLL_MS = 3000;

export function initSyncSection(adapter: BrowserAdapter): void {
  const ui = {
    manage: must<HTMLButtonElement>("#sync-manage"),
    note: must<HTMLParagraphElement>("#sync-note"),
    action: must<HTMLButtonElement>("#sync-action"),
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
    self: must<HTMLParagraphElement>("#sync-self"),
  };
  let poller: ReturnType<typeof setInterval> | null = null;
  const transport = createTransport();
  /** Sessions already fetched this time the popup is open, by device. */
  const sessions = new Map<string, Session | "unreadable" | "rolled_back" | "missing">();
  let expanded: string | null = null;

  const naming = initNamingCard(must<HTMLElement>("#naming-card"), adapter, {
    done: (saved) => {
      if (saved) {
        ui.note.textContent = t("namingSaved", saved.profile, saved.computer);
        ui.note.hidden = false;
      }
      void paintSelf();
    },
    focusAfter: () => ui.manage,
  });
  /** Where the action button goes: the sign in itself when signed out, Settings otherwise. */
  let actionTarget = "manager.html#settings";

  // T-722: other devices' tabs are on Sessions, and sync itself, with the device list, is on Settings.
  ui.manage.addEventListener("click", () => void adapter.openExtensionPage("manager.html#settings"));
  ui.action.addEventListener("click", () => void adapter.openExtensionPage(actionTarget));
  ui.freshOpen.addEventListener("click", () => void adapter.openExtensionPage("manager.html#settings"));
  ui.joinRetry.addEventListener("click", () => {
    ui.joinRetry.disabled = true;
    void askToJoin(adapter, transport)
      .then(paintKey)
      .finally(() => (ui.joinRetry.disabled = false));
  });

  void start();

  async function start(): Promise<void> {
    const status = await syncStatus(adapter);
    paint({ status, cache: status.kind === "signed_out" ? null : await loadCache(adapter), error: null }, true);
    if (status.kind === "needs_key") {
      paintKey(await setUpKey(adapter, transport));
      return;
    }
    if (status.kind !== "ready") return;
    await paintSelf();
    const view = await refreshDevices(adapter, transport);
    paint(view, false);
    // The key may have arrived since this browser was last named: ask once, here,
    // after the list is fetched so the card can offer the computers already known.
    await naming.check();
    if (!view.error) await paintRequests();
  }

  /** This browser's own names, the line above the other devices. */
  async function paintSelf(): Promise<void> {
    const names = await deviceNames(adapter);
    const platform = await adapter.platform().catch(() => null);
    ui.self.hidden = names === null;
    if (names) ui.self.textContent = t("syncThisBrowserNamed", platform?.browser || t("thisBrowser"), names.profile, names.computer);
  }

  /* Approving other browsers: a banner above everything else ------------------------ */

  async function paintRequests(): Promise<void> {
    const listed = await listJoinRequests(adapter, transport);
    if (!listed.ok) return;
    renderJoinRequests(ui.requests, listed.value, (request, approve, button) => {
      button.disabled = true;
      void (async () => {
        const pending = listed.value.find((candidate) => candidate.joinId === request.joinId) as PendingJoin;
        const result = approve
          ? await approveJoinRequest(adapter, transport, pending)
          : await denyJoinRequest(adapter, transport, pending.joinId);
        button.disabled = false;
        if (!result.ok) {
          ui.note.textContent = errorText(result.error);
          ui.note.hidden = false;
        }
        await paintRequests();
      })();
    });
  }

  /* Waiting to be approved ---------------------------------------------------------- */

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
    ui.note.hidden = true;
    ui.action.hidden = true;
    if (step.kind === "error") {
      stopPolling();
      ui.join.hidden = true;
      ui.note.textContent = errorText(step.error);
      ui.note.hidden = false;
      ui.action.textContent = t("syncFinishSetUp");
      ui.action.hidden = false;
      return;
    }
    const words = joinWords(step.again);
    ui.join.hidden = false;
    ui.joinTitle.textContent = words.title;
    ui.joinLead.textContent = words.lead;
    if (step.kind === "denied") {
      stopPolling();
      ui.joinNumber.hidden = true;
      ui.joinStatus.hidden = true;
      ui.joinLead.textContent = t("syncJoinDenied");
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

  function paint(view: DevicesView, fromCache: boolean): void {
    const { status, cache, error } = view;
    ui.note.hidden = true;
    ui.action.hidden = true;
    if (status.kind !== "ready") ui.self.hidden = true;
    clear(ui.list);

    const action = actionFor(status);
    if (action && status.kind === "needs_key") return;
    if (action) {
      ui.note.textContent = action.note;
      ui.note.hidden = false;
      ui.action.textContent = action.label;
      ui.action.hidden = false;
      return;
    }
    if (error) {
      ui.note.textContent =
        error.code === "offline" && !cache ? t("syncErrOfflineNoList") : errorText(error, cache?.fetchedAt ?? null);
      ui.note.hidden = false;
    } else if (fromCache && cache) {
      ui.note.textContent = t("syncAsOf", clock(cache.fetchedAt));
      ui.note.hidden = false;
    } else if (fromCache) {
      ui.note.textContent = t("syncRefreshing");
      ui.note.hidden = false;
    }
    const others = (cache?.devices ?? []).filter((device) => device.deviceId !== cache?.self);
    if (cache && others.length === 0 && !fromCache) {
      ui.note.textContent = t("syncNoOtherDevices");
      ui.note.hidden = false;
    }
    for (const device of others) ui.list.appendChild(row(device));
  }

  function actionFor(status: SyncStatus): { note: string; label: string } | null {
    switch (status.kind) {
      case "signed_out":
        actionTarget = "manager.html#settings=sync";
        return status.reason === "unauthorized"
          ? { note: t("syncErrUnauthorized"), label: t("syncSignInAgainAction") }
          : { note: t("syncPopupSignedOut"), label: t("syncTurnOn") };
      case "needs_key":
        // The join block below speaks for itself; nothing to add here.
        return { note: "", label: "" };
      case "no_permission":
        actionTarget = "manager.html#settings";
        return { note: t("syncErrNoPermission"), label: t("syncAllowAction") };
      default:
        return null;
    }
  }

  function row(device: CachedDevice): HTMLLIElement {
    const item = el("li", { class: "sync-item" });
    const readable = device.read === "ok";
    const head = el("button", {
      class: "sync-device",
      attrs: { type: "button", "aria-expanded": String(expanded === device.deviceId), "aria-controls": `sync-tabs-${device.deviceId}` },
    });
    // Named by its computer, then its browser and profile: ADR-059.
    head.appendChild(el("span", { class: "sync-device-name", text: labelComputer(device.label) || t("syncUnnamedDevice") }));
    head.appendChild(
      el("span", {
        class: "sync-device-meta",
        text: device.read === "unreadable" ? t("syncCantRead") : profileMeta(device),
      }),
    );
    const body = el("div", { class: "sync-tabs", attrs: { id: `sync-tabs-${device.deviceId}` } });
    body.hidden = expanded !== device.deviceId;
    head.addEventListener("click", () => {
      const open = expanded !== device.deviceId;
      expanded = open ? device.deviceId : null;
      for (const other of ui.list.querySelectorAll<HTMLButtonElement>(".sync-device")) other.setAttribute("aria-expanded", "false");
      for (const other of ui.list.querySelectorAll<HTMLDivElement>(".sync-tabs")) other.hidden = true;
      head.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
      if (open) void fill(body, device);
    });
    item.append(head, body);
    if (!readable && device.read !== "empty") head.dataset.read = device.read;
    if (expanded === device.deviceId) void fill(body, device);
    return item;
  }

  async function fill(body: HTMLDivElement, device: CachedDevice): Promise<void> {
    clear(body);
    if (device.read === "unreadable") return say(body, t("syncCantReadHint"));
    if (device.read === "rolled_back") return say(body, t("syncRolledBack"));
    if (device.read === "empty") return say(body, t("syncDeviceEmpty"));
    let found = sessions.get(device.deviceId);
    if (!found) {
      say(body, t("syncLoadingTabs"));
      const opened = await openDevice(adapter, transport, device.deviceId);
      if (opened.ok) found = opened.session;
      else if (opened.reason === "transport") {
        clear(body);
        return say(body, errorText(opened.error));
      } else found = opened.reason === "rolled_back" ? "rolled_back" : opened.reason === "unreadable" ? "unreadable" : "missing";
      sessions.set(device.deviceId, found);
      clear(body);
    }
    if (found === "unreadable") return say(body, t("syncCantReadHint"));
    if (found === "rolled_back") return say(body, t("syncRolledBack"));
    if (found === "missing") return say(body, t("syncDeviceEmpty"));
    renderTabs(body, device, found);
  }

  function renderTabs(body: HTMLDivElement, device: CachedDevice, session: Session): void {
    const tabs = session.windows.flatMap((win) => win.tabs);
    const list = el("ul", { class: "sync-tab-list" });
    const add = (from: number, to: number): void => {
      for (const tab of tabs.slice(from, to)) {
        const times = tabTimes(tab, (ms) => formatDuration(ms));
        const line = el("li", { class: "sync-tab" });
        if (times.title) line.title = times.title;
        line.appendChild(tabAvatar(tab.url, (url) => adapter.faviconUrl(url)));
        const words = el("span", { class: "sync-tab-words" });
        words.appendChild(el("span", { class: "sync-tab-title", text: tab.title || shortUrl(tab.url) }));
        words.appendChild(el("span", { class: "sync-tab-url", text: hostOf(tab.url) }));
        if (times.line) words.appendChild(tabTimesLine(times, "sync-tab-meta"));
        line.appendChild(words);
        list.appendChild(line);
      }
    };
    add(0, FIRST_TABS);
    body.appendChild(list);

    const buttons = el("div", { class: "sync-tab-actions" });
    const rest = Math.min(tabs.length, MORE_TABS) - FIRST_TABS;
    if (rest > 0) {
      const more = el("button", { class: "btn btn-secondary", text: t("syncShowMore", String(rest)), attrs: { type: "button" } });
      more.addEventListener("click", () => {
        add(FIRST_TABS, MORE_TABS);
        more.remove();
      });
      buttons.appendChild(more);
    }
    const all = el("button", { class: "btn btn-primary sync-open-all", text: t("syncOpenAll"), attrs: { type: "button" } });
    all.addEventListener("click", () => void adapter.openExtensionPage(`manager.html#devices=${encodeURIComponent(device.deviceId)}`));
    buttons.appendChild(all);
    body.appendChild(buttons);
  }

  /** "Edge, Work profile · Updated 3 minutes ago". */
  function profileMeta(device: CachedDevice): string {
    const parts: string[] = [];
    if (device.label) parts.push(t("browserProfile", device.label.browser || t("syncUnnamedDevice"), labelProfile(device.label)));
    parts.push(device.updatedAt ? t("syncUpdatedAgo", ago(device.updatedAt)) : t("syncNeverUpdated"));
    return parts.join(" · ");
  }

  function say(body: HTMLDivElement, text: string): void {
    body.appendChild(el("p", { class: "sync-tabs-note", text }));
  }
}
