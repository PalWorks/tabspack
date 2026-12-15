// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Settings page apart from sync, task T-726 and ADR-058: Saving (how often
 * sessions are saved automatically and how many of those saves are kept), the
 * keyboard shortcut, and Reset.
 *
 * Saving, opening asleep, recovering a suspender's address and restore speed
 * are not settings any more (ADR-058), so there is no switch for any of them
 * and nothing here explains their absence. What is left is a choice of
 * interval: 5, 15 or 30 minutes, an hour, a day, a week, or Custom, which
 * shows a number and a unit on the same line, checked as it is typed.
 *
 * Every control writes the moment it holds a valid value. A value out of range
 * is not stored: the field keeps what was typed, says what is allowed next to
 * it, and the setting in force stays what it was until the value is fixed.
 * Reset is the one control that changes more than one thing, so it is the one
 * with Undo, in the page's bar.
 *
 * Privacy holds one switch, anonymous usage counts (T-728, ADR-063). It is
 * not a setting in `Settings`, so Reset leaves it as the person chose. Where
 * the build declares Firefox's data consent, turning it on asks the browser
 * first, inside the click, and a refusal leaves it off. Turning it off deletes
 * the queue and the install id at once.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { ANALYTICS_KEY, DATA_COLLECTION, analyticsOn, setAnalytics, track } from "../../core/analytics.js";
import {
  AUTO_SNAPSHOT_KEEP_MAX,
  AUTO_SNAPSHOT_KEEP_MIN,
  AUTO_SNAPSHOT_KEEP_STORED_MAX,
  AUTO_SNAPSHOT_MINUTES_MAX,
  AUTO_SNAPSHOT_MINUTES_MIN,
  AUTO_SNAPSHOT_PRESETS,
  DEFAULT_SETTINGS,
  saveSettings,
  type Settings,
} from "../../core/settings.js";
import { el, must } from "../shared/dom.js";
import { plural, t } from "../shared/i18n.js";
import { applyTheme } from "../shared/theme.js";
import type { FeedbackBar } from "./feedback-bar.js";
import { PRIVACY_URL } from "./about-panel.js";

export interface SettingsPanel {
  /** Repaints when a setting changes somewhere else, through `storage.onChanged`. */
  paint(latest: Settings): void;
}

type Unit = "minutes" | "hours" | "days";
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440 };

/** The custom interval in the largest unit that holds it exactly: 120 is 2 hours, 90 is 90 minutes. */
export function customParts(minutes: number): { value: number; unit: Unit } {
  if (minutes % UNIT_MINUTES.days === 0) return { value: minutes / UNIT_MINUTES.days, unit: "days" };
  if (minutes % UNIT_MINUTES.hours === 0) return { value: minutes / UNIT_MINUTES.hours, unit: "hours" };
  return { value: minutes, unit: "minutes" };
}

/** Minutes for a typed number and unit, or null when it is not a whole number inside 1 minute to 7 days. */
export function customMinutes(raw: string, unit: Unit): number | null {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(value)) return null;
  const minutes = value * UNIT_MINUTES[unit];
  return minutes >= AUTO_SNAPSHOT_MINUTES_MIN && minutes <= AUTO_SNAPSHOT_MINUTES_MAX ? minutes : null;
}

export function initSettingsPanel(adapter: BrowserAdapter, settings: Settings, bar: FeedbackBar): SettingsPanel {
  const ui = {
    interval: must<HTMLSelectElement>("#autosave"),
    custom: must<HTMLSpanElement>("#autosave-custom"),
    number: must<HTMLInputElement>("#autosave-number"),
    unit: must<HTMLSelectElement>("#autosave-unit"),
    intervalError: must<HTMLSpanElement>("#autosave-error"),
    keep: must<HTMLInputElement>("#autosave-keep"),
    keepError: must<HTMLSpanElement>("#keep-error"),
    reset: must<HTMLButtonElement>("#reset"),
    shortcuts: must<HTMLUListElement>("#shortcuts"),
    shortcutsChange: must<HTMLButtonElement>("#shortcuts-change"),
    shortcutsFallback: must<HTMLParagraphElement>("#shortcuts-fallback"),
    usage: must<HTMLButtonElement>("#usage-switch"),
    usagePolicy: must<HTMLButtonElement>("#usage-policy"),
  };

  let current = settings;
  ui.keep.min = String(AUTO_SNAPSHOT_KEEP_MIN);
  ui.keep.max = String(AUTO_SNAPSHOT_KEEP_MAX);

  paint(current);
  void fillShortcuts();
  void paintUsage();
  adapter.onStorageChanged((keys) => {
    if (keys.includes(ANALYTICS_KEY)) void paintUsage();
  });

  ui.usagePolicy.addEventListener("click", () => void adapter.openExternal(PRIVACY_URL).catch(() => undefined));
  ui.usage.addEventListener("click", () => {
    const turningOn = ui.usage.getAttribute("aria-checked") !== "true";
    if (!turningOn) {
      showUsage(false);
      void (async () => {
        try {
          await setAnalytics(adapter, false);
        } catch (error) {
          await usageFailed(error);
          return;
        }
        // The stored switch is what stops counting; giving the consent back is tidying.
        await adapter.removeDataCollection(DATA_COLLECTION).catch(() => undefined);
        bar.say({ tone: "success", text: t("usageOff") });
      })();
      return;
    }
    // Inside the click, before any await: Firefox honours the request only here.
    const allowed = adapter.requestDataCollection(DATA_COLLECTION).catch(() => false);
    void (async () => {
      if (!(await allowed)) {
        showUsage(false);
        bar.say({ tone: "error", text: t("usageDeclined") });
        return;
      }
      try {
        await setAnalytics(adapter, true);
      } catch (error) {
        await usageFailed(error);
        return;
      }
      showUsage(true);
      bar.say({ tone: "success", text: t("usageOn") });
    })();
  });

  /** A switch that could not be stored shows what is stored, never what was asked. */
  async function usageFailed(error: unknown): Promise<void> {
    await paintUsage();
    bar.say({ tone: "error", text: t("usageSwitchFailed", error instanceof Error ? error.message : String(error)) });
  }

  ui.interval.addEventListener("change", () => {
    if (ui.interval.value === "custom") {
      // Custom starts from the interval in force, in its own unit, and waits to be changed.
      const parts = customParts(current.autoSnapshotMinutes);
      ui.number.value = String(parts.value);
      ui.unit.value = parts.unit;
      ui.custom.hidden = false;
      showError(ui.intervalError, ui.number, null);
      ui.number.focus();
      ui.number.select();
      return;
    }
    ui.custom.hidden = true;
    showError(ui.intervalError, ui.number, null);
    void storeInterval(Number(ui.interval.value));
  });

  const checkCustom = (store: boolean): void => {
    const minutes = customMinutes(ui.number.value, ui.unit.value as Unit);
    showError(ui.intervalError, ui.number, minutes === null ? t("autosaveRange") : null);
    if (store && minutes !== null && minutes !== current.autoSnapshotMinutes) void storeInterval(minutes);
  };
  ui.number.addEventListener("input", () => checkCustom(false));
  ui.number.addEventListener("change", () => checkCustom(true));
  ui.unit.addEventListener("change", () => checkCustom(true));

  ui.keep.addEventListener("input", () => {
    showError(ui.keepError, ui.keep, keepValue() === null ? t("keepRange", String(AUTO_SNAPSHOT_KEEP_MIN), String(AUTO_SNAPSHOT_KEEP_MAX)) : null);
  });
  ui.keep.addEventListener("change", () => {
    const keep = keepValue();
    showError(ui.keepError, ui.keep, keep === null ? t("keepRange", String(AUTO_SNAPSHOT_KEEP_MIN), String(AUTO_SNAPSHOT_KEEP_MAX)) : null);
    if (keep === null || keep === current.autoSnapshotKeep) return;
    void (async () => {
      current = await saveSettings(adapter, { autoSnapshotKeep: keep });
      void track(adapter, "settings_changed", { key: "autosave_keep" });
      bar.say({ tone: "success", text: plural(current.autoSnapshotKeep, "keepSaves") });
    })();
  });

  ui.shortcutsChange.addEventListener("click", () => {
    void adapter.openShortcutSettings().then((opened) => {
      ui.shortcutsFallback.hidden = opened;
    });
  });

  /*
   * Undo rather than a confirmation dialog, because the action is reversible
   * and a dialog would be one more click on every reset to protect against the
   * rare mistaken one.
   */
  ui.reset.addEventListener("click", () => {
    void (async () => {
      const previous = current;
      current = await saveSettings(adapter, { ...DEFAULT_SETTINGS });
      applyTheme(current.theme);
      paint(current);
      void track(adapter, "settings_changed", { key: "reset" });
      bar.say({
        tone: "success",
        text: t("optionsResetDone"),
        undo: async () => {
          current = await saveSettings(adapter, previous);
          applyTheme(current.theme);
          paint(current);
        },
      });
    })();
  });

  /**
   * 1 to 50 for a new entry. A stored value above 50, up to the 100 an older
   * version could keep, is the setting in force: it shows and stays valid as it
   * is, without an error, until the person changes it.
   */
  function keepValue(): number | null {
    const value = Number(ui.keep.value);
    if (ui.keep.value.trim() === "" || !Number.isInteger(value) || value < AUTO_SNAPSHOT_KEEP_MIN) return null;
    if (value <= AUTO_SNAPSHOT_KEEP_MAX) return value;
    return value === current.autoSnapshotKeep && value <= AUTO_SNAPSHOT_KEEP_STORED_MAX ? value : null;
  }

  async function storeInterval(minutes: number): Promise<void> {
    current = await saveSettings(adapter, { autoSnapshotMinutes: minutes });
    void track(adapter, "settings_changed", { key: "autosave_interval" });
    bar.say({ tone: "success", text: t("autosaveSaved", every(current.autoSnapshotMinutes)) });
  }

  /** "every 15 minutes", "every 2 hours", in the words the menu uses. */
  function every(minutes: number): string {
    const parts = customParts(minutes);
    if (parts.unit === "days") return plural(parts.value, "everyDays");
    if (parts.unit === "hours") return plural(parts.value, "everyHours");
    return plural(parts.value, "everyMinutes");
  }

  /** An error next to its field, tied to it for assistive technology; null clears it. */
  function showError(node: HTMLElement, field: HTMLInputElement, text: string | null): void {
    node.textContent = text ?? "";
    node.hidden = text === null;
    field.setAttribute("aria-invalid", text === null ? "false" : "true");
  }

  function paint(latest: Settings): void {
    current = latest;
    const minutes = latest.autoSnapshotMinutes;
    const preset = (AUTO_SNAPSHOT_PRESETS as readonly number[]).includes(minutes);
    // A custom field being typed into is left alone by a repaint from elsewhere.
    if (!(document.activeElement === ui.number && !ui.custom.hidden)) {
      ui.interval.value = preset ? String(minutes) : "custom";
      ui.custom.hidden = preset;
      if (!preset) {
        const parts = customParts(minutes);
        ui.number.value = String(parts.value);
        ui.unit.value = parts.unit;
      }
      showError(ui.intervalError, ui.number, null);
    }
    if (document.activeElement !== ui.keep) {
      // The field's own limit stretches to a stored value above 50, so the browser does not flag it either.
      ui.keep.max = String(Math.max(AUTO_SNAPSHOT_KEEP_MAX, latest.autoSnapshotKeep));
      ui.keep.value = String(latest.autoSnapshotKeep);
      showError(ui.keepError, ui.keep, null);
    }
  }

  function showUsage(on: boolean): void {
    ui.usage.setAttribute("aria-checked", on ? "true" : "false");
  }

  /** The switch as it stands: stored or default, and the browser's own consent where it has one. */
  async function paintUsage(): Promise<void> {
    showUsage(await analyticsOn(adapter).catch(() => false));
  }

  /** The keys the browser says it accepted. It owns them, and the user may have changed them. */
  async function fillShortcuts(): Promise<void> {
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
