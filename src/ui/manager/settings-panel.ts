// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Settings and About panes, task T-511, laid out as rows by T-721.
 *
 * These used to be a page of their own, `options.html`, which held a second copy
 * of fifteen controls that already existed on Export and Import and wrote the
 * same stored values. Two widgets for one setting is one truth too many, so the
 * settings that belong to a task now live only with that task, and what is left
 * here is what belongs to no task at all: ADR-028. The theme moved out to the
 * page header, where it is always in reach, and is not repeated here: ADR-054.
 *
 * Every control writes the moment it changes. There is no Save button, because a
 * settings page with one invents a state where what you see is not what is in
 * force, and then has to defend it with a dialog on the way out.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import {
  DEFAULT_SETTINGS,
  RESTORE_SPEEDS,
  restoreSpeedOf,
  saveSettings,
  type RestoreSpeed,
  type Settings,
} from "../../core/settings.js";
import { loadCache, loadState, CACHE_KEY, STATE_KEY } from "../../core/sync/state.js";
import { el, must } from "../shared/dom.js";
import { plural, t } from "../shared/i18n.js";
import { renderSuccess } from "../shared/report-view.js";
import { initSegmented } from "../shared/segmented.js";
import { applyTheme } from "../shared/theme.js";

/** Who made it. A link, never a request: nothing on any page loads from here. */
const MAKER_URL = "https://palworks.ai";

/** How long Undo stays offered after a reset. */
const UNDO_MS = 10_000;

export interface SettingsPanel {
  /** Repaints when a setting changes somewhere else, through `storage.onChanged`. */
  paint(latest: Settings): void;
}

export interface SettingsPanelHooks {
  /** The sync row's button: the Devices pane owns everything about sync. */
  openDevices(): void;
}

export function initSettingsPanel(adapter: BrowserAdapter, settings: Settings, hooks: SettingsPanelHooks): SettingsPanel {
  const ui = {
    recover: must<HTMLButtonElement>("#opt-recover"),
    speed: must<HTMLDivElement>("#restore-speed"),
    speedCustom: must<HTMLButtonElement>("#restore-speed button[data-value='custom']"),
    customBox: must<HTMLDetailsElement>("#speed-custom"),
    batch: must<HTMLInputElement>("#opt-batch"),
    delay: must<HTMLInputElement>("#opt-delay"),
    reset: must<HTMLButtonElement>("#reset"),
    report: must<HTMLDivElement>("#settings-report"),
    shortcuts: must<HTMLUListElement>("#shortcuts"),
    shortcutsChange: must<HTMLButtonElement>("#shortcuts-change"),
    shortcutsFallback: must<HTMLParagraphElement>("#shortcuts-fallback"),
    syncStatus: must<HTMLSpanElement>("#settings-sync-status"),
    manageDevices: must<HTMLButtonElement>("#settings-manage-devices"),
    version: must<HTMLSpanElement>("#version"),
    maker: must<HTMLAnchorElement>("#maker-link"),
  };

  let current = settings;
  let undoTimer: ReturnType<typeof setTimeout> | null = null;

  const selectSpeed = initSegmented(ui.speed, restoreSpeedOf(current), (value) => {
    if (value === "custom") {
      // Custom is a state, not a preset: choosing it opens the two numbers.
      ui.customBox.open = true;
      ui.batch.focus();
      return;
    }
    void persist({ ...RESTORE_SPEEDS[value as RestoreSpeed] }).then(() => paint(current));
  });

  paint(current);
  void fillAbout();
  void paintSync();

  ui.recover.addEventListener("click", () => {
    const next = ui.recover.getAttribute("aria-checked") !== "true";
    ui.recover.setAttribute("aria-checked", next ? "true" : "false");
    void persist({ recoverSuspended: next });
  });
  bindNumber(ui.batch, "restoreBatchSize");
  bindNumber(ui.delay, "restoreDelayMs");

  ui.manageDevices.addEventListener("click", () => hooks.openDevices());
  ui.shortcutsChange.addEventListener("click", () => {
    void adapter.openShortcutSettings().then((opened) => {
      ui.shortcutsFallback.hidden = opened;
    });
  });

  // The sync line follows sign in and sign out on the Devices pane, or in
  // another window, without this pane knowing anything about how sync works.
  adapter.onStorageChanged((keys) => {
    if (keys.includes(STATE_KEY) || keys.includes(CACHE_KEY)) void paintSync();
  });

  ui.reset.addEventListener("click", () => {
    void (async () => {
      const previous = current;
      current = await saveSettings(adapter, { ...DEFAULT_SETTINGS });
      applyTheme(current.theme);
      paint(current);
      offerUndo(previous);
    })();
  });

  /**
   * Reset is the one control here that changes more than one thing, so it is
   * the one that can be taken back: Undo rather than a confirmation dialog,
   * because the action is reversible and a dialog would be one more click on
   * every reset to protect against the rare mistaken one.
   */
  function offerUndo(previous: Settings): void {
    if (undoTimer) clearTimeout(undoTimer);
    renderSuccess(ui.report, t("optionsResetDone"));
    const undo = el("button", { class: "btn btn-secondary undo", text: t("undoButton") });
    undo.type = "button";
    undo.addEventListener("click", () => {
      if (undoTimer) clearTimeout(undoTimer);
      void (async () => {
        current = await saveSettings(adapter, previous);
        applyTheme(current.theme);
        paint(current);
        renderSuccess(ui.report, t("optionsResetUndone"));
      })();
    });
    ui.report.querySelector(".headline")?.appendChild(undo);
    undoTimer = setTimeout(() => {
      undo.remove();
      undoTimer = null;
    }, UNDO_MS);
  }

  function paint(latest: Settings): void {
    current = latest;
    ui.recover.setAttribute("aria-checked", latest.recoverSuspended ? "true" : "false");
    ui.batch.value = String(latest.restoreBatchSize);
    ui.delay.value = String(latest.restoreDelayMs);
    const speed = restoreSpeedOf(latest);
    ui.speedCustom.hidden = speed !== "custom";
    selectSpeed(speed);
  }

  /**
   * A number outside its range falls back to the default rather than being
   * clamped, so the field is repainted with what was actually stored: the core
   * decides, and the page shows the decision.
   */
  function bindNumber(node: HTMLInputElement, key: "restoreBatchSize" | "restoreDelayMs"): void {
    node.addEventListener("change", () => {
      void (async () => {
        const value = Number(node.value);
        current = await saveSettings(adapter, {
          [key]: Number.isFinite(value) ? value : undefined,
        } as Partial<Settings>);
        paint(current);
        renderSuccess(ui.report, t("optionsSaved"));
      })();
    });
  }

  async function persist(patch: Partial<Settings>): Promise<void> {
    if (undoTimer) clearTimeout(undoTimer);
    current = await saveSettings(adapter, patch);
    renderSuccess(ui.report, t("optionsSaved"));
  }

  /** Read only: "Off", or who is signed in and how many devices they have. */
  async function paintSync(): Promise<void> {
    const [state, cache] = await Promise.all([
      loadState(adapter).catch(() => null),
      loadCache(adapter).catch(() => null),
    ]);
    ui.syncStatus.textContent = state
      ? t("settingsSyncOn", state.email, plural(cache?.devices.length ?? 1, "devices"))
      : t("settingsSyncOff");
  }

  /** The version, and the keys the browser says it accepted. */
  async function fillAbout(): Promise<void> {
    const platform = await adapter.platform().catch(() => null);
    ui.version.textContent = t("optionsVersion", platform?.extensionVersion ?? "");
    /*
     * Set here rather than in the markup so the address is in one place and the
     * lint rule about remote resources still has something to check. It is a
     * link the user clicks, never anything this page loads: ADR-037.
     */
    ui.maker.href = MAKER_URL;

    // The browser owns these keys, and the user may have changed them, so they
    // are read from it rather than restated here.
    const commands = await adapter.listCommands().catch(() => []);
    ui.shortcuts.replaceChildren();
    if (commands.length === 0) {
      ui.shortcuts.appendChild(el("li", { text: t("shortcutsNone") }));
      return;
    }
    for (const command of commands) {
      const item = el("li");
      item.appendChild(el("span", { text: command.description }));
      item.appendChild(el("kbd", { text: command.shortcut === "" ? t("shortcutUnset") : command.shortcut }));
      ui.shortcuts.appendChild(item);
    }
  }

  return { paint };
}
