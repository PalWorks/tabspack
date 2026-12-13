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
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { openDevice, refreshDevices, syncStatus, type DevicesView, type SyncStatus } from "../../core/sync/engine.js";
import { loadCache, type CachedDevice, type SyncCache } from "../../core/sync/state.js";
import { createTransport } from "../../core/sync/transport.js";
import type { Session } from "../../types/session.js";
import { clear, el, must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { clock, deviceMeta, deviceName, errorText } from "../shared/sync-view.js";
import { shortUrl } from "../manager/preview-tree.js";

/** Tabs shown before "Show N more", so a device with 300 tabs does not become the popup. */
const FIRST_TABS = 5;
/** Tabs shown after it, still bounded: the full list is the manager's job. */
const MORE_TABS = 50;

export function initSyncSection(adapter: BrowserAdapter): void {
  const ui = {
    manage: must<HTMLButtonElement>("#sync-manage"),
    note: must<HTMLParagraphElement>("#sync-note"),
    action: must<HTMLButtonElement>("#sync-action"),
    list: must<HTMLUListElement>("#sync-list"),
  };
  const transport = createTransport();
  /** Sessions already fetched this time the popup is open, by device. */
  const sessions = new Map<string, Session | "unreadable" | "rolled_back" | "missing">();
  let expanded: string | null = null;

  ui.manage.addEventListener("click", () => void adapter.openExtensionPage("manager.html#devices"));
  ui.action.addEventListener("click", () => void adapter.openExtensionPage("manager.html#devices"));

  void start();

  async function start(): Promise<void> {
    const status = await syncStatus(adapter);
    paint({ status, cache: status.kind === "signed_out" ? null : await loadCache(adapter), error: null }, true);
    if (status.kind !== "ready") return;
    paint(await refreshDevices(adapter, transport), false);
  }

  function paint(view: DevicesView, fromCache: boolean): void {
    const { status, cache, error } = view;
    ui.note.hidden = true;
    ui.action.hidden = true;
    clear(ui.list);

    const action = actionFor(status);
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
        return status.reason === "unauthorized"
          ? { note: t("syncErrUnauthorized"), label: t("syncSignInAgainAction") }
          : { note: t("syncPopupSignedOut"), label: t("syncTurnOn") };
      case "needs_passphrase":
        return status.reason === "key_mismatch"
          ? { note: t("syncErrKeyMismatch"), label: t("syncEnterPassphraseAction") }
          : { note: t("syncCreateLead"), label: t("syncEnterPassphraseAction") };
      case "no_permission":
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
    head.appendChild(el("span", { class: "sync-device-name", text: deviceName(device) }));
    head.appendChild(
      el("span", {
        class: "sync-device-meta",
        text: device.read === "unreadable" ? t("syncCantRead") : deviceMeta(device),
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
        const line = el("li", { class: "sync-tab" });
        line.appendChild(el("span", { class: "sync-tab-title", text: tab.title || shortUrl(tab.url) }));
        line.appendChild(el("span", { class: "sync-tab-url", text: shortUrl(tab.url) }));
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

  function say(body: HTMLDivElement, text: string): void {
    body.appendChild(el("p", { class: "sync-tabs-note", text }));
  }
}
