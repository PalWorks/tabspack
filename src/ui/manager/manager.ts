// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The manager page: the whole of TabsPack outside the popup. Four destinations
 * on one rail, Sessions, Settings, Support and About (ADR-056). A popup cannot
 * host a file dialog, which is why all file work lives here (ADR-009).
 *
 * This file is the shell: the rail, the address, the one theme button that
 * moves into the title row of whichever page shows, the naming card that
 * moves to the top of it, and the settings every page reads. Sessions is
 * `sessions-page.ts`; Settings is `settings-panel.ts` and `sync-panel.ts`;
 * Support is `support-panel.ts`; About is `about-panel.ts`.
 */
import { realAdapter } from "../../core/adapter/index.js";
import { track } from "../../core/analytics.js";
import { noteUse } from "../../core/uninstall.js";
import { loadSettings, saveSettings, type Settings } from "../../core/settings.js";
import type { Scope } from "../../types/session.js";
import { must } from "../shared/dom.js";
import { applyI18n, t } from "../shared/i18n.js";
import { applyTheme } from "../shared/theme.js";
import { initThemeSwitch } from "../shared/theme-switch.js";
import { initTabs, type TabSet } from "../shared/tabs.js";
import { initGroupsCallout } from "../shared/groups-callout.js";
import { initSettingsPanel } from "./settings-panel.js";
import { initSleepPanel, type SleepPanel } from "./sleep-panel.js";
import { initSortPanel } from "./sort-panel.js";
import { initSyncPanel, type SyncPanel } from "./sync-panel.js";
import { syncStatus } from "../../core/sync/engine.js";
import { initSupportPanel } from "./support-panel.js";
import { initAboutPanel } from "./about-panel.js";
import { initFeedbackBar, type Feedback } from "./feedback-bar.js";
import { initNamingCard, type NamingCard } from "../shared/naming-card.js";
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
let syncPanel: SyncPanel | null = null;
let naming: NamingCard | null = null;
let sleepPanel: SleepPanel | null = null;
let shownPane = "";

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
    void track(adapter, "settings_changed", { key: "theme" });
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
      placeNaming(id);
      revealTab(id);
      // Once per page shown, not per click on the page already showing.
      if (id !== shownPane) void track(adapter, "manager_opened", { page: id as (typeof PANES)[number] });
      void noteUse(adapter);
      shownPane = id;
      // The device list and any browser waiting to join are fetched when Settings shows.
      if (id === "settings") void syncPanel?.render();
    },
  );
  placeNaming(tabs.current());

  const settingsBar = initFeedbackBar(must<HTMLDivElement>("#settings-bar"));
  const supportBar = initFeedbackBar(must<HTMLDivElement>("#support-bar"));
  /** Whichever page shows has the bar an outcome is said in. */
  const sayHere = (feedback: Feedback): void => {
    const pane = tabs.current();
    if (pane === "settings") settingsBar.say(feedback);
    else if (pane === "support") supportBar.say(feedback);
    else if (pane === "sessions") sessions?.say(feedback);
  };

  const rating = initRatingAsk([must<HTMLDivElement>("#sessions-rating")], adapter);
  // Asked for at the top of Sessions, where a group's name would be lost: ADR-030.
  const groupsCallout = initGroupsCallout(must<HTMLDivElement>("#groups-callout"), adapter, {
    intent: "export",
    onGranted: () => void sessions?.refresh(),
  });
  sessions = initSessionsPage(adapter, settings, {
    goToSettings: () => turnOnSync(tabs),
    rating,
    groupsCallout,
  });
  const recovery = initRecoveryPanel(adapter, settings, { open: (session, label) => sessions?.open(session, label) ?? Promise.resolve() });
  const settingsPanel = initSettingsPanel(adapter, settings, settingsBar);
  sleepPanel = initSleepPanel(adapter, settings, settingsBar);
  const sortPanel = initSortPanel(adapter, settings, settingsBar);
  naming = initNamingCard(must<HTMLElement>("#naming-card"), adapter, {
    done: (saved) => {
      if (saved) sayHere({ tone: "success", text: t("namingSaved", saved.profile, saved.computer) });
      void syncPanel?.render();
      void sessions?.refresh();
    },
    focusAfter: () => document.querySelector<HTMLElement>(`#tab-${tabs.current()}`),
  });
  // The footer says what is true now: local only, or encrypted before it syncs.
  const trust = document.querySelector<HTMLElement>(".page-trust");
  const paintTrust = async (): Promise<void> => {
    if (!trust) return;
    const status = await syncStatus(adapter).catch(() => null);
    trust.textContent = t(status && status.kind !== "signed_out" ? "trustLineSynced" : "trustLine");
  };
  void paintTrust();
  syncPanel = initSyncPanel(adapter, settingsBar, {
    changed: () => {
      void sessions?.refresh();
      void paintTrust();
    },
    askNames: () => void naming?.check(),
  });
  initSupportPanel(adapter, supportBar);
  initAboutPanel(adapter);

  adapter.onStorageChanged((keys) => {
    if (!keys.includes("settings")) return;
    void (async () => {
      const latest = await loadSettings(adapter);
      if (JSON.stringify(latest) === JSON.stringify(settings)) return;
      settings = latest;
      applyTheme(settings.theme);
      themeSwitch(settings.theme);
      settingsPanel.paint(settings);
      sleepPanel?.paint(settings);
      sortPanel.paint(settings);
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

/** The naming card, while it shows, sits at the top of the page that shows, under its title row. */
function placeNaming(id: string): void {
  const card = must<HTMLElement>("#naming-card");
  const titlebar = document.querySelector(`#panel-${id} .titlebar`);
  if (titlebar && titlebar.nextElementSibling !== card) titlebar.after(card);
}

/** "Turn on sync" from Sessions or the popup: Settings, with the sign in open. */
function turnOnSync(tabs: TabSet): void {
  tabs.select("settings");
  syncPanel?.turnOn();
  must<HTMLElement>("#sync-title").scrollIntoView({ block: "start" });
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
 * `#settings=sync` comes from the popup's Turn on sync: Settings, with the
 * sign in open and the email field focused.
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
  if (hash === "#settings=sleep") {
    history.replaceState(null, "", "#settings");
    tabs.select("settings");
    sleepPanel?.reveal();
    return;
  }
  if (hash === "#settings=sync") {
    history.replaceState(null, "", "#settings");
    turnOnSync(tabs);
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
