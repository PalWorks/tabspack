// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Settings, Sleep: ADR-068, FR-519 to FR-523.
 *
 * One switch, off by default, whose sentence says what sleep costs: a
 * sleeping tab reloads, and anything typed and not saved is lost. Under it the
 * time a tab may go unused, then More: the per-window floor, pinned tabs,
 * collapsed groups and the never-sleep list. Every control writes the moment
 * it holds a valid value; a value out of range is not stored and says what is
 * allowed beside it, as Saving does.
 *
 * Where the browser has no `tabs.discard` or no `storage.session`, the switch
 * is disabled and the card says so, rather than offering a feature that looks
 * on and never acts.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { track, type EventProps } from "../../core/analytics.js";
import {
  SLEEP_AFTER_MAX,
  SLEEP_AFTER_MIN,
  SLEEP_AFTER_PRESETS,
  SLEEP_KEEP_AWAKE_MAX,
  saveSettings,
  type Settings,
} from "../../core/settings.js";
import { sleepAvailable } from "../../core/sleep-run.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import type { FeedbackBar } from "./feedback-bar.js";

/** Seen once: the "New" tag on the card goes after the person has looked at it. */
const SEEN_KEY = "sleepCardSeen";

export interface SleepPanel {
  paint(latest: Settings): void;
  /** Brings the card into view with the switch focused: the popup's Turn on lands here. */
  reveal(): void;
}

/** Minutes for a typed number, or null when it is not a whole number in range. */
export function sleepMinutes(raw: string): number | null {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(value)) return null;
  return value >= SLEEP_AFTER_MIN && value <= SLEEP_AFTER_MAX ? value : null;
}

export function initSleepPanel(adapter: BrowserAdapter, settings: Settings, bar: FeedbackBar): SleepPanel {
  const ui = {
    section: must<HTMLElement>("#sleep"),
    tag: must<HTMLSpanElement>("#sleep-new"),
    toggle: must<HTMLButtonElement>("#sleep-switch"),
    unavailable: must<HTMLSpanElement>("#sleep-unavailable"),
    after: must<HTMLSelectElement>("#sleep-after"),
    afterNumber: must<HTMLInputElement>("#sleep-after-number"),
    afterError: must<HTMLSpanElement>("#sleep-after-error"),
    keep: must<HTMLInputElement>("#sleep-keep"),
    keepError: must<HTMLSpanElement>("#sleep-keep-error"),
    pinned: must<HTMLButtonElement>("#sleep-pinned"),
    groups: must<HTMLButtonElement>("#sleep-groups"),
    sites: must<HTMLTextAreaElement>("#sleep-sites"),
  };
  let current = settings;

  void sleepAvailable(adapter).then((available) => {
    ui.unavailable.hidden = available;
    ui.toggle.disabled = !available;
  });
  void adapter.storageGet({ [SEEN_KEY]: false }).then((stored) => {
    ui.tag.hidden = stored[SEEN_KEY] === true;
    if (!stored[SEEN_KEY]) void adapter.storageSet({ [SEEN_KEY]: true });
  });

  function setSwitch(button: HTMLButtonElement, on: boolean): void {
    button.setAttribute("aria-checked", String(on));
  }

  function paint(latest: Settings): void {
    current = latest;
    setSwitch(ui.toggle, latest.sleepEnabled);
    const preset = (SLEEP_AFTER_PRESETS as readonly number[]).includes(latest.sleepAfterMinutes);
    ui.after.value = preset ? String(latest.sleepAfterMinutes) : "custom";
    ui.afterNumber.hidden = preset;
    if (!preset && document.activeElement !== ui.afterNumber) ui.afterNumber.value = String(latest.sleepAfterMinutes);
    if (document.activeElement !== ui.keep) ui.keep.value = String(latest.sleepKeepAwake);
    setSwitch(ui.pinned, latest.sleepSkipPinned);
    setSwitch(ui.groups, latest.sleepCollapsedGroups);
    if (document.activeElement !== ui.sites) ui.sites.value = latest.sleepNeverSites;
  }

  async function save(patch: Partial<Settings>, key: NonNullable<EventProps<"settings_changed">["key"]>): Promise<void> {
    current = await saveSettings(adapter, patch);
    paint(current);
    void track(adapter, "settings_changed", { key });
  }

  ui.toggle.addEventListener("click", () => {
    const on = ui.toggle.getAttribute("aria-checked") !== "true";
    setSwitch(ui.toggle, on);
    void (async () => {
      await save({ sleepEnabled: on }, "sleep_enabled");
      void track(adapter, "sleep_toggled", { on: on ? "yes" : "no" });
      const hours = current.sleepAfterMinutes / 60;
      const time = Number.isInteger(hours) ? t("sleepHours", String(hours)) : t("sleepMinutes", String(current.sleepAfterMinutes));
      bar.say({ tone: "success", text: on ? t("sleepOn", time) : t("sleepOff") });
    })();
  });

  ui.after.addEventListener("change", () => {
    if (ui.after.value === "custom") {
      ui.afterNumber.hidden = false;
      ui.afterNumber.value = String(current.sleepAfterMinutes);
      ui.afterNumber.focus();
      return;
    }
    ui.afterError.hidden = true;
    void save({ sleepAfterMinutes: Number(ui.after.value) }, "sleep_after");
  });

  ui.afterNumber.addEventListener("input", () => {
    const minutes = sleepMinutes(ui.afterNumber.value);
    ui.afterError.hidden = minutes !== null;
    ui.afterNumber.setAttribute("aria-invalid", String(minutes === null));
    if (minutes === null) {
      ui.afterError.textContent = t("sleepAfterError");
      return;
    }
    void save({ sleepAfterMinutes: minutes }, "sleep_after");
  });

  ui.keep.addEventListener("input", () => {
    const value = Number(ui.keep.value);
    const ok = ui.keep.value.trim() !== "" && Number.isInteger(value) && value >= 0 && value <= SLEEP_KEEP_AWAKE_MAX;
    ui.keepError.hidden = ok;
    ui.keep.setAttribute("aria-invalid", String(!ok));
    if (!ok) {
      ui.keepError.textContent = t("sleepKeepError");
      return;
    }
    void save({ sleepKeepAwake: value }, "sleep_keep_awake");
  });

  ui.pinned.addEventListener("click", () => {
    const on = ui.pinned.getAttribute("aria-checked") !== "true";
    setSwitch(ui.pinned, on);
    void save({ sleepSkipPinned: on }, "sleep_pinned");
  });

  ui.groups.addEventListener("click", () => {
    const on = ui.groups.getAttribute("aria-checked") !== "true";
    if (!on) {
      setSwitch(ui.groups, false);
      void save({ sleepCollapsedGroups: false }, "sleep_groups");
      return;
    }
    // Inside the click, before any await: the browser honours a request only here.
    const granted = adapter.requestPermissions(["tabGroups"]).catch(() => false);
    void (async () => {
      if (!(await granted)) {
        setSwitch(ui.groups, false);
        bar.say({ tone: "error", text: t("sleepGroupsDeclined") });
        return;
      }
      setSwitch(ui.groups, true);
      await save({ sleepCollapsedGroups: true }, "sleep_groups");
    })();
  });

  let sitesTimer: ReturnType<typeof setTimeout> | undefined;
  ui.sites.addEventListener("input", () => {
    clearTimeout(sitesTimer);
    sitesTimer = setTimeout(() => void save({ sleepNeverSites: ui.sites.value }, "sleep_sites"), 400);
  });

  paint(current);

  return {
    paint,
    reveal() {
      ui.section.scrollIntoView({ block: "start" });
      ui.toggle.focus({ preventScroll: true });
    },
  };
}
