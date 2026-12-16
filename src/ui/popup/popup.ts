// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The popup is a sync hub, task T-727: the account and where sync stands, a
 * browser waiting to join, Save open tabs and Open TabsPack, then the tabs of
 * the other devices one click away, like a browser's own history menu.
 * Signed out, one reason to turn sync on and one button. Files, settings and
 * everything that needs thought live on the manager page, per docs/DESIGN.md
 * section 1.
 */
import { realAdapter } from "../../core/adapter/index.js";
import { bucket, track } from "../../core/analytics.js";
import { noteUse } from "../../core/uninstall.js";
import { collectSession } from "../../core/collect.js";
import { readOffer } from "../../core/durability.js";
import { loadSettings, saveSettings, type Settings } from "../../core/settings.js";
import { saveSnapshot } from "../../core/snapshots.js";
import { syncStatus } from "../../core/sync/engine.js";
import { deviceNames } from "../../core/sync/names.js";
import { countSession } from "../../types/session.js";
import { must } from "../shared/dom.js";
import { applyI18n, t } from "../shared/i18n.js";
import { clearReport, renderError, renderSuccess } from "../shared/report-view.js";
import { applyTheme } from "../shared/theme.js";
import { initThemeSwitch } from "../shared/theme-switch.js";
import { tabs as tabsPhrase } from "../shared/wording.js";
import { recovered, stampOf } from "../manager/sessions-model.js";
import { initSleepLine } from "./sleep-line.js";
import { initSortRow } from "./sort-row.js";
import { initSyncSection } from "./sync-section.js";

const adapter = realAdapter;

const ui = {
  report: must<HTMLDivElement>("#report"),
  save: must<HTMLButtonElement>("#save"),
  saveLabel: must<HTMLSpanElement>("#save-label"),
  open: must<HTMLButtonElement>("#open-manager"),
  files: must<HTMLButtonElement>("#files"),
  help: must<HTMLButtonElement>("#help"),
  settings: must<HTMLButtonElement>("#open-settings"),
};

let settings: Settings;
let saving = false;

// A failure while wiring the page would otherwise leave it looking ready and
// doing nothing.
void start().catch((error: unknown) => renderError(ui.report, t("startupFailed", describe(error))));

async function start(): Promise<void> {
  applyI18n();
  settings = await loadSettings(adapter);
  applyTheme(settings.theme);
  // One button that steps System, Light, Dark: the popup has no room for three.
  const paintTheme = initThemeSwitch({ cycle: must<HTMLButtonElement>("#theme-cycle") }, settings.theme, (theme) => {
    settings.theme = theme;
    void saveSettings(adapter, { theme });
    void track(adapter, "settings_changed", { key: "theme" });
  });
  void track(adapter, "popup_opened");
  void noteUse(adapter);

  ui.save.addEventListener("click", () => void saveOpenTabs());
  ui.open.addEventListener("click", () => void adapter.openExtensionPage("manager.html"));
  /**
   * A popup closes when a file picker takes focus, so files are the manager's:
   * this lands on Sessions with Import focused, Export beside it.
   */
  ui.files.addEventListener("click", () => void adapter.openExtensionPage("manager.html#import"));
  ui.help.addEventListener("click", () => void adapter.openExtensionPage("manager.html#support"));
  ui.settings.addEventListener("click", () => void adapter.openOptions());

  initSyncSection(adapter, {
    // Signed out, Turn on sync is the one primary action; signed in, Save is.
    signedIn: (on) => {
      ui.save.classList.toggle("btn-primary", on);
      ui.save.classList.toggle("btn-secondary", !on);
    },
    say: (tone, text) => (tone === "success" ? renderSuccess(ui.report, text) : renderError(ui.report, text)),
  });

  // ADR-068: when the tab in front will sleep, or why it stays awake.
  initSleepLine(adapter, (tone, text) => (tone === "success" ? renderSuccess(ui.report, text) : renderError(ui.report, text)));
  // ADR-070: Sort tabs, with Undo for 30 seconds.
  initSortRow(adapter, (tone, text) => (tone === "success" ? renderSuccess(ui.report, text) : renderError(ui.report, text)));

  // A start that lost tabs, B-102. The manager holds the offer and the preview.
  void readOffer(adapter).then((offer) => {
    if (!offer) return;
    must<HTMLParagraphElement>("#recovery-text").textContent = t("recoveryOfferTitle", tabsPhrase(offer.missingTabs));
    must<HTMLDivElement>("#recovery").hidden = false;
  });
  must<HTMLButtonElement>("#recovery-open").addEventListener("click", () => void adapter.openExtensionPage("manager.html"));

  // The options page may be open in another tab while this popup is.
  adapter.onStorageChanged((keys) => {
    if (!keys.includes("settings")) return;
    void (async () => {
      const latest = await loadSettings(adapter);
      if (latest.theme === settings.theme) return;
      settings = latest;
      applyTheme(settings.theme);
      paintTheme(settings.theme);
    })();
  });
}

/**
 * Every open tab of this browser as one Saved session, named by the time, the
 * way Save on the Sessions page names it. Private windows stay out, as there.
 * A parked tab is saved as the page it stands for (ADR-058).
 */
async function saveOpenTabs(): Promise<void> {
  if (saving) return;
  saving = true;
  const label = ui.saveLabel.textContent ?? "";
  // The width is held, so the button does not jump while it works.
  ui.save.style.minWidth = `${ui.save.offsetWidth}px`;
  ui.save.disabled = true;
  ui.save.setAttribute("aria-busy", "true");
  ui.saveLabel.textContent = t("working");
  clearReport(ui.report);
  try {
    const collected = await collectSession(adapter, { scope: "all_windows", includeIncognito: false });
    const session = recovered(collected);
    const count = countSession(session).tabs;
    if (count === 0) {
      renderError(ui.report, t("nothingOpenToSave"));
      return;
    }
    // Where it was saved, while sync is on and this browser is named, as the Sessions page writes it.
    const [status, names] = await Promise.all([syncStatus(adapter), deviceNames(adapter)]);
    if (status.kind === "ready" && names?.computer) session.source = { ...session.source, deviceName: names.computer, profile: names.profile };
    await saveSnapshot(adapter, session, { name: stampOf(new Date()) });
    renderSuccess(ui.report, t("popupSaved", tabsPhrase(count)));
    void track(adapter, "session_saved", { from: "popup", tabs: bucket(count) });
  } catch (error) {
    renderError(ui.report, t("saveFailed", describe(error)));
    void track(adapter, "error_shown", { code: "save_failed" });
  } finally {
    saving = false;
    ui.saveLabel.textContent = label;
    ui.save.removeAttribute("aria-busy");
    ui.save.disabled = false;
    ui.save.style.minWidth = "";
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
