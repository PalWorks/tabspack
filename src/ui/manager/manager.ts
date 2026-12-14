// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The manager page: the whole of TabsPack outside the popup. Four destinations
 * on one rail, Sessions, Settings, Support and About (ADR-056). A popup cannot
 * host a file dialog, which is why all file work lives here (ADR-009).
 *
 * This file is the shell: the rail, the address, the one theme button that
 * moves into the title row of whichever page shows, and the settings every
 * page reads. Sessions is `sessions-page.ts`; Settings is `settings-panel.ts`
 * and `sync-panel.ts`; Support is `support-panel.ts`.
 */
import { realAdapter } from "../../core/adapter/index.js";
import { loadSettings, saveSettings, type Settings } from "../../core/settings.js";
import type { Scope } from "../../types/session.js";
import { must } from "../shared/dom.js";
import { applyI18n, t } from "../shared/i18n.js";
import { applyTheme } from "../shared/theme.js";
import { initThemeSwitch } from "../shared/theme-switch.js";
import { initTabs, type TabSet } from "../shared/tabs.js";
import { initGroupsCallout } from "../shared/groups-callout.js";
import { initSettingsPanel } from "./settings-panel.js";
import { initSyncPanel } from "./sync-panel.js";
import { initSupportPanel } from "./support-panel.js";
import { initRatingAsk } from "./rating-panel.js";
import { initRecoveryPanel } from "./recovery-panel.js";
import { initSessionsPage, type SessionsPage } from "./sessions-page.js";
import { buildExport } from "../../core/export.js";
import { savePayload } from "../shared/save.js";
import { tabs as tabsPhrase } from "../shared/wording.js";

const adapter = realAdapter;

/** The four panes, and the only names the address may carry. */
const PANES = ["sessions", "settings", "support", "about"] as const;
/** Retired panes whose addresses still arrive from old links and bookmarks. */
const RETIRED = ["export", "import", "snapshots", "devices"];

let settings: Settings;
let sessions: SessionsPage | null = null;

void start().catch((error: unknown) => {
  document.body.prepend(Object.assign(document.createElement("p"), { className: "startup-error", textContent: t("startupFailed", describe(error)) }));
});

async function start(): Promise<void> {
  // Read before the rail writes the address, which would wipe an intent such as #import.
  const arrival = location.hash;
  applyI18n();
  settings = await loadSettings(adapter);
  applyTheme(settings.theme);
  const cycle = must<HTMLButtonElement>("#theme-cycle");
  const themeSwitch = initThemeSwitch({ cycle }, settings.theme, (theme) => {
    settings.theme = theme;
    void saveSettings(adapter, { theme });
  });

  const tabs = initTabs(
    must<HTMLDivElement>("#tasks"),
    {
      sessions: must<HTMLDivElement>("#panel-sessions"),
      settings: must<HTMLDivElement>("#panel-settings"),
      support: must<HTMLDivElement>("#panel-support"),
      about: must<HTMLDivElement>("#panel-about"),
    },
    paneFromHash(),
    (id) => {
      rememberPane(id);
      placeTheme(id);
      revealTab(id);
    },
  );

  const rating = initRatingAsk([must<HTMLDivElement>("#sessions-rating")], adapter);
  // Asked for at the top of Sessions, where a group's name would be lost: ADR-030.
  const groupsCallout = initGroupsCallout(must<HTMLDivElement>("#groups-callout"), adapter, {
    intent: "export",
    onGranted: () => void sessions?.refresh(),
  });
  sessions = initSessionsPage(adapter, settings, {
    goToSettings: () => {
      tabs.select("settings");
      must<HTMLElement>("#sync-title").scrollIntoView({ block: "start" });
      document.querySelector<HTMLElement>("#sync-email:not([hidden])")?.focus({ preventScroll: true });
    },
    rating,
    groupsCallout,
  });
  const recovery = initRecoveryPanel(adapter, settings, { open: (session, label) => sessions?.open(session, label) ?? Promise.resolve() });
  const settingsPanel = initSettingsPanel(adapter, settings);
  initSyncPanel(adapter, { changed: () => void sessions?.refresh() });
  initSupportPanel(adapter, settings);

  adapter.onStorageChanged((keys) => {
    if (!keys.includes("settings")) return;
    void (async () => {
      const latest = await loadSettings(adapter);
      if (JSON.stringify(latest) === JSON.stringify(settings)) return;
      settings = latest;
      applyTheme(settings.theme);
      themeSwitch(settings.theme);
      settingsPanel.paint(settings);
      recovery.paint(settings);
      sessions?.paint(settings);
    })();
  });

  // A second visit to the same address, which is what the gear does when this
  // page is already open, changes the fragment and nothing else.
  window.addEventListener("hashchange", () => {
    const hash = location.hash;
    const pane = paneFromHash();
    if (pane !== tabs.current()) tabs.select(pane);
    void runHashAction(tabs, hash);
  });
  await runHashAction(tabs, arrival);
}

/** The theme button sits at the end of the title row of the page that shows. */
function placeTheme(id: string): void {
  const slot = document.querySelector(`#panel-${id} .theme-slot`);
  if (slot) slot.appendChild(must<HTMLButtonElement>("#theme-cycle"));
}

/** On a phone the rail is a row of buttons, so the current one is brought into view. */
function revealTab(id: string): void {
  if (!matchMedia("(max-width: 760px)").matches) return;
  document.querySelector(`#tab-${id}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Which pane an address asks for. The retired ones, and anything unknown, mean Sessions. */
function paneFromHash(): string {
  const name = location.hash.replace(/^#/, "").split("=")[0] ?? "";
  return (PANES as readonly string[]).includes(name) ? name : "sessions";
}

/**
 * The address follows the pane, so a reload comes back where the user was.
 * `replaceState` rather than a push: a rail is not browsing.
 */
function rememberPane(id: string): void {
  if (location.hash === `#${id}`) return;
  history.replaceState(null, "", id === "sessions" ? location.pathname : `#${id}`);
}

/**
 * Addresses that carry an intent rather than a destination.
 *
 * `#devices=<id>` comes from the popup's Other devices: that browser profile,
 * open and in view on Sessions. Nothing opens until Open is pressed there.
 *
 * `#import` comes from the popup's import button: a popup cannot host a file
 * picker, so it lands here with the Import icon focused, one key from it.
 *
 * `#export=...` comes from a keyboard command on a browser that cannot write a
 * file from the background. Doing it on arrival is the point: the user already
 * asked for it. It is rewritten afterwards, so a reload does not repeat it.
 *
 * The retired panes' own addresses land on Sessions, and the address is
 * cleaned so a reload does not carry them on.
 */
async function runHashAction(tabs: TabSet, hash: string): Promise<void> {
  const device = /^#devices=([A-Za-z0-9_-]+)$/.exec(hash);
  if (device) {
    history.replaceState(null, "", location.pathname);
    tabs.select("sessions");
    sessions?.showDevice(device[1] as string);
    return;
  }
  if (hash === "#import") {
    history.replaceState(null, "", location.pathname);
    tabs.select("sessions");
    sessions?.focusImport();
    return;
  }
  const match = /^#export=(all_windows|current_window|current_tab|selection)$/.exec(hash);
  if (match) {
    history.replaceState(null, "", location.pathname);
    tabs.select("sessions");
    await exportOnArrival(match[1] as Scope);
    return;
  }
  const name = hash.replace(/^#/, "");
  if (RETIRED.includes(name)) {
    history.replaceState(null, "", location.pathname);
    tabs.select("sessions");
  }
}

/** The keyboard command's export, with the scope it asked for and the saved settings. */
async function exportOnArrival(scope: Scope): Promise<void> {
  try {
    const payload = await buildExport(adapter, { ...settings, scope });
    const count = payload.session.windows.reduce((sum, win) => sum + win.tabs.length, 0);
    if (count === 0) {
      sessions?.say({ tone: "error", text: t("nothingInScope") });
      return;
    }
    const outcome = await savePayload(adapter, payload);
    if (outcome.error) {
      sessions?.say({ tone: "error", text: t("barExportFailed", outcome.error) });
      return;
    }
    sessions?.say({ tone: "success", text: t("barExported", tabsPhrase(count), payload.filename) });
  } catch (error) {
    sessions?.say({ tone: "error", text: t("barExportFailed", describe(error)) });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
