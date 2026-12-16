// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Settings, Sorting: ADR-070, FR-524, FR-525. What the popup's Sort tabs does
 * and the four choices around it. Ordering groups by name needs the optional
 * `tabGroups`, asked for in the click that turns it on and before any other
 * await, because a browser refuses a request made outside the gesture.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { track, type EventProps } from "../../core/analytics.js";
import { saveSettings, type Settings } from "../../core/settings.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import type { FeedbackBar } from "./feedback-bar.js";

export interface SortPanel {
  paint(latest: Settings): void;
}

type Key = NonNullable<EventProps<"settings_changed">["key"]>;

export function initSortPanel(adapter: BrowserAdapter, settings: Settings, bar: FeedbackBar): SortPanel {
  const ui = {
    mode: must<HTMLSelectElement>("#sort-mode-setting"),
    inside: must<HTMLButtonElement>("#sort-inside"),
    pinned: must<HTMLButtonElement>("#sort-pinned"),
    groups: must<HTMLButtonElement>("#sort-groups"),
    dupes: must<HTMLButtonElement>("#sort-dupes"),
  };

  const set = (button: HTMLButtonElement, on: boolean): void => button.setAttribute("aria-checked", String(on));
  const isOn = (button: HTMLButtonElement): boolean => button.getAttribute("aria-checked") === "true";

  function paint(latest: Settings): void {
    ui.mode.value = latest.sortMode;
    set(ui.inside, latest.sortInside);
    set(ui.pinned, latest.sortPinned);
    set(ui.groups, latest.sortGroupsByName);
    set(ui.dupes, latest.sortDupes);
  }

  async function save(patch: Partial<Settings>, key: Key): Promise<void> {
    paint(await saveSettings(adapter, patch));
    void track(adapter, "settings_changed", { key });
  }

  ui.mode.addEventListener("change", () => void save({ sortMode: ui.mode.value as Settings["sortMode"] }, "sort_mode"));
  ui.inside.addEventListener("click", () => void save({ sortInside: !isOn(ui.inside) }, "sort_inside"));
  ui.pinned.addEventListener("click", () => void save({ sortPinned: !isOn(ui.pinned) }, "sort_pinned"));
  ui.dupes.addEventListener("click", () => void save({ sortDupes: !isOn(ui.dupes) }, "sort_dupes"));
  ui.groups.addEventListener("click", () => {
    if (isOn(ui.groups)) {
      void save({ sortGroupsByName: false }, "sort_groups_by_name");
      return;
    }
    const granted = adapter.requestPermissions(["tabGroups"]).catch(() => false);
    void (async () => {
      if (!(await granted)) {
        bar.say({ tone: "error", text: t("sortGroupsDeclined") });
        return;
      }
      await save({ sortGroupsByName: true }, "sort_groups_by_name");
    })();
  });

  paint(settings);
  return { paint };
}
