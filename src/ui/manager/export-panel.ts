// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The export panel, task T-722 item 8: a small dialog under the Export icon in
 * the Sessions title row. It is opened by that icon, by a window's Export, by a
 * session's Export, and by the selection bar, and its title says which ("Export
 * 3 chosen tabs", "Export all 32 open tabs", "Export Window 2, 12 tabs").
 *
 * File type first, then "More options": every export setting the Export pane
 * had, kept and moved (ADR-056): titles, site icons, private windows; leaving
 * out duplicates, pinned tabs, browser pages and tabs not opened for a while;
 * order and reverse; exclude patterns. Each writes its setting the moment it
 * changes, as before (ADR-028).
 *
 * The title counts what the file will hold, after the filters: it is shown at
 * once with the count before them, then counted again through the same
 * recovery and filters the export runs, and again whenever an option changes,
 * so "Export all 6 open tabs" never writes 5.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { bucket, track } from "../../core/analytics.js";
import { renderExport } from "../../core/export.js";
import { applyFilters } from "../../core/filters.js";
import { buildExportReport, totalRemoved } from "../../core/report.js";
import { saveSettings, type ExportFormat, type Settings, type SortMode } from "../../core/settings.js";
import { DEFAULT_STALE_DAYS } from "../../core/staleness.js";
import { unsuspendSession } from "../../core/unsuspend.js";
import { countSession, type Session } from "../../types/session.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { copyPayload, savePayload } from "../shared/save.js";
import { removedPhrases, tabs as tabsPhrase } from "../shared/wording.js";
import type { Feedback } from "./feedback-bar.js";

export interface ExportScope {
  /** The title for a count of tabs: "Export 3 chosen tabs". */
  title: (tabs: number) => string;
  /** The count before the filters, shown until the filtered count is known. */
  tabs: number;
  session: () => Promise<Session>;
}

/**
 * Where focus goes when the panel closes. A function when the opener lives in
 * a list the page rebuilds, so the button found is the one on screen then.
 */
export type Opener = HTMLElement | (() => HTMLElement | null);

export interface ExportPanel {
  open(scope: ExportScope, opener?: Opener): void;
  close(): void;
  isOpen(): boolean;
  paint(latest: Settings): void;
}

export interface ExportHooks {
  say(feedback: Feedback): void;
  /** The whole export report, in the details dialog. */
  details(payload: { headline: string; lines: string[] }): void;
  exported(tabs: number, filename: string, saved: boolean): void;
  failed(): void;
}

export function initExportPanel(adapter: BrowserAdapter, initial: Settings, hooks: ExportHooks): ExportPanel {
  let settings = initial;
  const ui = {
    panel: must<HTMLDivElement>("#export-panel"),
    title: must<HTMLHeadingElement>("#export-title"),
    format: must<HTMLSelectElement>("#format"),
    more: must<HTMLButtonElement>("#export-more"),
    options: must<HTMLDivElement>("#export-options"),
    titles: must<HTMLInputElement>("#opt-titles"),
    favicons: must<HTMLInputElement>("#opt-favicons"),
    incognito: must<HTMLInputElement>("#opt-incognito"),
    incognitoLabel: must<HTMLLabelElement>("#opt-incognito-label"),
    incognitoHint: must<HTMLSpanElement>("#incognito-hint"),
    dedupe: must<HTMLInputElement>("#opt-dedupe"),
    web: must<HTMLInputElement>("#opt-web"),
    pinned: must<HTMLInputElement>("#opt-pinned"),
    stale: must<HTMLInputElement>("#opt-stale"),
    staleDays: must<HTMLSelectElement>("#opt-stale-days"),
    staleHint: must<HTMLSpanElement>("#stale-hint"),
    sort: must<HTMLSelectElement>("#opt-sort"),
    sortDesc: must<HTMLInputElement>("#opt-sort-desc"),
    exclude: must<HTMLTextAreaElement>("#opt-exclude"),
    run: must<HTMLButtonElement>("#export-run"),
    copy: must<HTMLButtonElement>("#export-copy"),
    toggle: must<HTMLButtonElement>("#export-toggle"),
  };

  let scope: ExportScope | null = null;
  let returnTo: Opener | null = null;
  /** Which count is current, so a slow one never overwrites a newer title. */
  let counting = 0;
  /** True while Save or Copy runs. */
  let running = false;

  paint(settings);
  void gateIncognito();

  ui.more.addEventListener("click", () => {
    const open = ui.options.hidden;
    ui.options.hidden = !open;
    ui.more.setAttribute("aria-expanded", open ? "true" : "false");
  });
  ui.format.addEventListener("change", () => persist({ format: ui.format.value as ExportFormat }));
  bind(ui.titles, "textIncludeTitles");
  bind(ui.favicons, "keepFavicons");
  bind(ui.incognito, "includeIncognito");
  bind(ui.dedupe, "dedupe");
  bind(ui.web, "webPagesOnly");
  bind(ui.pinned, "skipPinned");
  bind(ui.sortDesc, "sortDesc");
  ui.sort.addEventListener("change", () => persist({ sort: ui.sort.value as SortMode }));
  // One stored number, two controls: zero is off. A separate flag could disagree.
  ui.stale.addEventListener("change", () => {
    persist({ staleDays: ui.stale.checked ? Number(ui.staleDays.value) : 0 });
    paintStale();
  });
  ui.staleDays.addEventListener("change", () => {
    if (ui.stale.checked) persist({ staleDays: Number(ui.staleDays.value) });
  });
  ui.exclude.addEventListener("change", () => persist({ excludeList: ui.exclude.value }));

  ui.run.addEventListener("click", () => void run("save"));
  ui.copy.addEventListener("click", () => void run("copy"));

  ui.panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (ui.panel.hidden) return;
    const target = event.target as Node;
    if (ui.panel.contains(target) || ui.toggle.contains(target)) return;
    close();
  });

  function bind(input: HTMLInputElement, key: keyof Settings): void {
    input.addEventListener("change", () => persist({ [key]: input.checked } as Partial<Settings>));
  }

  function persist(patch: Partial<Settings>): void {
    settings = { ...settings, ...patch };
    void saveSettings(adapter, patch);
    void recount();
  }

  /** What the export would write, after recovery and the filters: the same steps as `run`. */
  function filtered(taken: Session, now: number): ReturnType<typeof applyFilters> & { recovered: number } {
    // Recovery runs before the filters, never after: a suspender's page reads
    // as an extension page, which "web pages only" would drop. ADR-023.
    const { session: real, recovered } = settings.recoverSuspended ? unsuspendSession(taken) : { session: taken, recovered: 0 };
    return { ...applyFilters(real, settings, { now }), recovered };
  }

  async function recount(): Promise<void> {
    const current = scope;
    if (!current || ui.panel.hidden) return;
    const mine = (counting += 1);
    try {
      const { session } = filtered(await current.session(), Date.now());
      if (mine === counting && scope === current) ui.title.textContent = current.title(countSession(session).tabs);
    } catch {
      /* the title keeps the count before the filters; Export says what went wrong */
    }
  }

  function paint(latest: Settings): void {
    settings = latest;
    ui.format.value = settings.format;
    ui.titles.checked = settings.textIncludeTitles;
    ui.favicons.checked = settings.keepFavicons;
    if (!ui.incognito.disabled) ui.incognito.checked = settings.includeIncognito;
    ui.dedupe.checked = settings.dedupe;
    ui.web.checked = settings.webPagesOnly;
    ui.pinned.checked = settings.skipPinned;
    ui.sort.value = settings.sort;
    ui.sortDesc.checked = settings.sortDesc;
    ui.exclude.value = settings.excludeList;
    paintStale();
  }

  function paintStale(): void {
    const on = settings.staleDays > 0;
    ui.stale.checked = on;
    ui.staleDays.disabled = !on;
    ui.staleDays.value = String(on ? settings.staleDays : DEFAULT_STALE_DAYS);
    ui.staleHint.hidden = !on;
  }

  /** Disabled with its reason beside it, never hidden: DESIGN section 4. */
  async function gateIncognito(): Promise<void> {
    if (await adapter.isAllowedIncognitoAccess().catch(() => false)) return;
    ui.incognito.checked = false;
    ui.incognito.disabled = true;
    ui.incognitoLabel.dataset.disabled = "true";
    ui.incognitoHint.textContent = t("privateWindowsHint");
    ui.incognitoHint.hidden = false;
  }

  function open(next: ExportScope, opener?: HTMLElement): void {
    scope = next;
    returnTo = opener ?? null;
    ui.title.textContent = next.title(next.tabs);
    ui.panel.hidden = false;
    ui.toggle.setAttribute("aria-expanded", "true");
    ui.format.focus({ preventScroll: true });
    ui.panel.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    void recount();
  }

  function close(): void {
    if (ui.panel.hidden) return;
    ui.panel.hidden = true;
    ui.toggle.setAttribute("aria-expanded", "false");
    const back = typeof returnTo === "function" ? returnTo() : returnTo;
    returnTo = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }

  async function run(mode: "save" | "copy"): Promise<void> {
    if (!scope || running) return;
    running = true;
    const button = mode === "save" ? ui.run : ui.copy;
    const other = mode === "save" ? ui.copy : ui.run;
    const label = button.textContent ?? "";
    button.style.minWidth = `${button.offsetWidth}px`;
    button.disabled = true;
    // One export at a time: Save and Copy would each render the whole file.
    other.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = t("working");
    try {
      const when = new Date();
      const { session, removed, recovered } = filtered(await scope.session(), when.getTime());
      const counts = countSession(session);
      if (counts.tabs === 0) {
        hooks.say({
          tone: "error",
          text: t(totalRemoved(removed) > 0 ? "filtersEmptiedScope" : "nothingInScope"),
        });
        return;
      }
      const payload = renderExport(session, removed, settings, when, recovered);
      const outcome = mode === "save" ? await savePayload(adapter, payload) : await copyPayload(adapter, payload);
      if (outcome.error) {
        hooks.say({ tone: "error", text: t("barExportFailed", outcome.error) });
        hooks.failed();
        void track(adapter, "error_shown", { code: "export_failed" });
        return;
      }
      const report = buildExportReport({ ...payload, saved: outcome.saved });
      const extra = [...removedPhrases(removed), ...(recovered > 0 ? [t("barRecovered", String(recovered))] : [])];
      close();
      hooks.say({
        tone: "success",
        text: outcome.saved
          ? t("barExported", tabsPhrase(report.tabs), report.filename)
          : t("barCopied", tabsPhrase(report.tabs)),
        ...(extra.length > 0
          ? { details: () => hooks.details({ headline: t("barExported", tabsPhrase(report.tabs), report.filename), lines: extra }) }
          : {}),
      });
      hooks.exported(report.tabs, report.filename, outcome.saved);
      void track(adapter, "export_done", { format: settings.format, to: outcome.saved ? "file" : "clipboard", tabs: bucket(report.tabs) });
    } catch (error) {
      hooks.say({ tone: "error", text: t("barExportFailed", error instanceof Error ? error.message : String(error)) });
      hooks.failed();
      void track(adapter, "error_shown", { code: "export_failed" });
    } finally {
      button.removeAttribute("aria-busy");
      button.textContent = label;
      button.style.minWidth = "";
      button.disabled = false;
      other.disabled = false;
      running = false;
    }
  }

  return { open, close, paint, isOpen: () => !ui.panel.hidden };
}
