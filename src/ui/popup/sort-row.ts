// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The popup's Sort tabs, ADR-070 and FR-524, FR-525: one button that sorts the
 * window in front by the mode beside it, and a line with Undo for 30 seconds.
 * The sort runs here, in the click, through the shared `applySort`; if the
 * popup closes half way, the worker-side record lets the next popup show the
 * result and, while it lasts, Undo.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { track } from "../../core/analytics.js";
import { loadSettings, saveSettings, type Settings } from "../../core/settings.js";
import { UNDO_MS, applySort, readResult, readUndo, undoSort, type SortOutcome, type SortResult } from "../../core/sort-run.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { tabs as tabsPhrase } from "../shared/wording.js";

/** The words for a result, from the message file. */
export function resultText(result: SortResult): string {
  if (result.kind === "undo") {
    const back = t("sortUndone");
    return result.missed > 0 ? `${back} ${t("sortMissed", String(result.missed))}` : back;
  }
  const main = result.closed > 0 ? t("sortDoneClosed", tabsPhrase(result.moved), String(result.closed)) : t("sortDone", tabsPhrase(result.moved));
  return result.missed > 0 ? `${main} ${t("sortMissed", String(result.missed))}` : main;
}

export function initSortRow(adapter: BrowserAdapter, say: (tone: "success" | "error", text: string) => void): void {
  const ui = {
    button: must<HTMLButtonElement>("#sort-tabs"),
    mode: must<HTMLSelectElement>("#sort-mode"),
    result: must<HTMLDivElement>("#sort-result"),
    text: must<HTMLParagraphElement>("#sort-text"),
    undo: must<HTMLButtonElement>("#sort-undo"),
  };
  let busy = false;
  let undoTimer: ReturnType<typeof setTimeout> | undefined;

  function show(result: SortResult, undoable: boolean): void {
    ui.text.textContent = resultText(result);
    ui.undo.hidden = !undoable;
    ui.result.hidden = false;
    clearTimeout(undoTimer);
    if (undoable) undoTimer = setTimeout(() => (ui.undo.hidden = true), Math.max(0, UNDO_MS - (Date.now() - result.at)));
  }

  function failed(outcome: Exclude<SortOutcome, { ok: true }>): void {
    say("error", outcome.reason === "busy" ? t("sortBusy") : outcome.reason === "expired" ? t("sortExpired") : t("sortFailed", outcome.reason));
  }

  void (async () => {
    const settings: Settings = await loadSettings(adapter);
    ui.mode.value = settings.sortMode;
    // A sort the popup closed on, or the one before: said again, with Undo while it lasts.
    const last = await readResult(adapter);
    if (last) show(last, last.kind === "sort" && (await readUndo(adapter)) !== null);
  })();

  ui.mode.addEventListener("change", () => {
    const value = ui.mode.value as Settings["sortMode"];
    void saveSettings(adapter, { sortMode: value });
    void track(adapter, "settings_changed", { key: "sort_mode" });
  });

  ui.button.addEventListener("click", () => {
    if (busy) return;
    busy = true;
    ui.button.style.minWidth = `${ui.button.offsetWidth}px`;
    ui.button.disabled = true;
    ui.button.setAttribute("aria-busy", "true");
    void (async () => {
      try {
        const [front] = await adapter.queryTabs({ active: true, currentWindow: true });
        if (typeof front?.windowId !== "number") return;
        const outcome = await applySort(adapter, front.windowId);
        if (outcome.ok) {
          show(outcome.result, true);
          void track(adapter, "sort_used", { via: "popup" });
        } else failed(outcome);
      } catch (error) {
        say("error", t("sortFailed", error instanceof Error ? error.message : String(error)));
      } finally {
        busy = false;
        ui.button.disabled = false;
        ui.button.removeAttribute("aria-busy");
        ui.button.style.minWidth = "";
      }
    })();
  });

  ui.undo.addEventListener("click", () => {
    ui.undo.disabled = true;
    void (async () => {
      try {
        const outcome = await undoSort(adapter);
        if (outcome.ok) show(outcome.result, false);
        else failed(outcome);
      } finally {
        ui.undo.disabled = false;
      }
    })();
  });
}
