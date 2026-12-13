// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The manager page: the whole of TabsPack outside the popup. Five destinations on
 * one rail, Export, Import, Snapshots, Settings and About, because a settings
 * page of its own held a second copy of fifteen controls that already existed
 * here and wrote the same stored values: ADR-028. A popup cannot host a file
 * dialog, which is why all file work lives here (ADR-009).
 *
 * This file wires the export task and the rail. The import task is
 * `import-panel.ts`, the preview tree it drives is `preview-tree.ts`, snapshots
 * are `snapshot-panel.ts` and the last two panes are `settings-panel.ts`.
 *
 * The export pane is two cards. Settings first, which fold to one line after an
 * export the way the import intake folds after a file loads (ADR-031), then
 * the preview: the tabs the file will hold, as the same tree the import pane
 * uses, where unticking a tab leaves it out. The exact bytes of the last export
 * stay one click away under it, because reading them is still the honesty
 * mechanism of the product.
 */
import { realAdapter } from "../../core/adapter/index.js";
import { buildExport, collectFiltered, type ExportPayload } from "../../core/export.js";
import { buildExportReport, formatBytes, totalRemoved } from "../../core/report.js";
import {
  loadSettings,
  saveSettings,
  type ExportFormat,
  type Settings,
  type SortMode,
} from "../../core/settings.js";
import { countSession, type Session } from "../../types/session.js";
import { tabIdentities } from "../../core/filters.js";
import { PreviewTree, tabId, type TreeStrings } from "./preview-tree.js";
import { DEFAULT_STALE_DAYS, worthReporting } from "../../core/staleness.js";
import type { Scope } from "../../types/session.js";
import { must } from "../shared/dom.js";
import { applyI18n, t } from "../shared/i18n.js";
import { applyTheme } from "../shared/theme.js";
import { initThemeSwitch } from "../shared/theme-switch.js";
import { ageLine, countsLine, groups as groupsPhrase, tabs as tabsPhrase } from "../shared/wording.js";
import { initTabs } from "../shared/tabs.js";
import { initImportPanel } from "./import-panel.js";
import { initSnapshotPanel } from "./snapshot-panel.js";
import { initSettingsPanel } from "./settings-panel.js";
import { initDevicesPanel, type DevicesPanel } from "./devices-panel.js";
import { initSupportPanel } from "./support-panel.js";
import { initRatingAsk } from "./rating-panel.js";
import { initRecoveryPanel } from "./recovery-panel.js";
import { initGroupsCallout } from "../shared/groups-callout.js";
import { readSnapshotSession, type SnapshotMeta } from "../../core/snapshots.js";
import { TABSPACK_SOURCE } from "../../core/import.js";
import { clearReport, renderError, renderExportReport, renderNote } from "../shared/report-view.js";
import { copyPayload, savePayload } from "../shared/save.js";
import { initSegmented } from "../shared/segmented.js";
import { initNotifier } from "../shared/notify.js";

const adapter = realAdapter;

const ui = {
  scope: must<HTMLDivElement>("#scope"),
  format: must<HTMLSelectElement>("#format"),
  formatNote: must<HTMLSpanElement>("#format-note"),
  titles: must<HTMLInputElement>("#opt-titles"),
  favicons: must<HTMLInputElement>("#opt-favicons"),
  incognito: must<HTMLInputElement>("#opt-incognito"),
  incognitoLabel: must<HTMLLabelElement>("#opt-incognito-label"),
  incognitoHint: must<HTMLSpanElement>("#incognito-hint"),
  dedupe: must<HTMLInputElement>("#opt-dedupe"),
  web: must<HTMLInputElement>("#opt-web"),
  pinned: must<HTMLInputElement>("#opt-pinned"),
  sort: must<HTMLSelectElement>("#opt-sort"),
  sortDesc: must<HTMLInputElement>("#opt-sort-desc"),
  exclude: must<HTMLTextAreaElement>("#opt-exclude"),
  stale: must<HTMLInputElement>("#opt-stale"),
  staleDays: must<HTMLSelectElement>("#opt-stale-days"),
  staleHint: must<HTMLSpanElement>("#stale-hint"),
  age: must<HTMLParagraphElement>("#age"),
  exportButton: must<HTMLButtonElement>("#export"),
  copyButton: must<HTMLButtonElement>("#copy"),
  summary: must<HTMLSpanElement>("#summary"),
  report: must<HTMLDivElement>("#report"),
  output: must<HTMLTextAreaElement>("#output"),
  outputMeta: must<HTMLParagraphElement>("#output-meta"),
  settingsCard: must<HTMLElement>("#export-settings"),
  settingsToggle: must<HTMLButtonElement>("#settings-toggle"),
  settingsSummary: must<HTMLParagraphElement>("#settings-summary"),
  search: must<HTMLInputElement>("#export-search"),
  selectAll: must<HTMLButtonElement>("#export-select-all"),
  selectNone: must<HTMLButtonElement>("#export-select-none"),
  selection: must<HTMLSpanElement>("#export-selection"),
  tree: must<HTMLDivElement>("#export-tree"),
};

const FORMAT_NOTES: Record<ExportFormat, string> = {
  tabspack: "formatNotePack",
  urls: "formatNoteUrls",
  flatjson: "formatNoteFlat",
};

let settings: Settings;
let available = 0;
/** The tabs in scope after the filters, as the preview shows them. */
let inScope: Session | null = null;
/**
 * Tabs the user unticked, by `tabIdentities`, so the choice survives a
 * settings change that reloads the tree and survives the export collecting
 * the tabs again.
 */
let unticked = new Set<string>();
let tree: PreviewTree | null = null;
let settingsPanel: { paint(latest: Settings): void } | null = null;
let groupsCallout: { update(groups: number): Promise<void> } | null = null;
let rating: { used(action: "export" | "restore"): void } | null = null;
let importPanelRef: { paint(latest: Settings): void } | null = null;
let recoveryPanel: { paint(latest: Settings): void } | null = null;
let devicesPanel: DevicesPanel | null = null;
const notify = initNotifier(adapter);
/** Repaints the scope control when a setting changes somewhere else. */
let scope: (value: string) => void = () => undefined;
/** Repaints the header's theme switch when the theme changes somewhere else. */
let themeSwitch: (theme: Settings["theme"]) => void = () => undefined;

/**
 * The phone layout of DESIGN section 4, which the export pane opens folded in:
 * on a 360px screen the options would push the tabs and the Export button a
 * long scroll down, and most people export with the options they already have.
 */
const PHONE = "(max-width: 600px)";

void start().catch((error: unknown) => renderError(ui.report, t("startupFailed", describe(error))));

async function start(): Promise<void> {
  applyI18n();
  settings = await loadSettings(adapter);
  applyTheme(settings.theme);
  themeSwitch = initThemeSwitch(
    { group: must<HTMLDivElement>("#theme-switch"), cycle: must<HTMLButtonElement>("#theme-cycle") },
    settings.theme,
    (theme) => {
      settings.theme = theme;
      void saveSettings(adapter, { theme });
    },
  );
  paintSettings();
  await gateIncognito();

  const tabs = initTabs(
    must<HTMLDivElement>("#tasks"),
    {
      export: must<HTMLDivElement>("#panel-export"),
      import: must<HTMLDivElement>("#panel-import"),
      snapshots: must<HTMLDivElement>("#panel-snapshots"),
      settings: must<HTMLDivElement>("#panel-settings"),
      devices: must<HTMLDivElement>("#panel-devices"),
      support: must<HTMLDivElement>("#panel-support"),
      about: must<HTMLDivElement>("#panel-about"),
    },
    paneFromHash(),
    (id) => {
      rememberPane(id);
      revealTab(id);
    },
  );
  /*
   * Created before the import panel, which reports its own finished restores
   * into it: ADR-036. Two hosts, one per pane that can finish an action.
   */
  rating = initRatingAsk(
    [must<HTMLDivElement>("#export-rating"), must<HTMLDivElement>("#import-rating")],
    adapter,
  );
  const importPanel = initImportPanel(adapter, settings, rating);
  importPanelRef = importPanel;
  settingsPanel = initSettingsPanel(adapter, settings, {
    openDevices: () => {
      tabs.select("devices");
      must<HTMLButtonElement>("#tab-devices").focus();
    },
  });
  initSupportPanel(adapter, settings);

  /*
   * Asked for here, before the export, because this is where it is lost.
   * Without the permission the `browser.tabGroups` namespace does not exist, so
   * the collector never reads a title or a colour and the file carries bare
   * membership. The tabs come back in the right clusters with no names, and
   * until now nothing said why: ADR-030.
   */
  groupsCallout = initGroupsCallout(must<HTMLDivElement>("#export-groups-callout"), adapter, {
    intent: "export",
    onGranted: () => void refresh(),
  });

  const openInPreview = async (session: Session, label: string): Promise<void> => {
    tabs.select("import");
    await importPanel.showSession(session, TABSPACK_SOURCE, label);
  };
  const saveText = async (text: string, filename: string): Promise<void> => {
    await savePayload(adapter, {
      format: "tabspack",
      text,
      filename,
      mime: "application/json;charset=utf-8",
      bytes: text.length,
      session: { windows: [], source: {}, capturedAt: 0 },
      removed: { scheme: 0, pinned: 0, stale: 0, excluded: 0, duplicate: 0, unticked: 0 },
      recovered: 0,
    });
  };
  recoveryPanel = initRecoveryPanel(adapter, settings, { preview: openInPreview, save: saveText });
  // T-719. A remote device's tabs reach the same preview as a file: nothing
  // opens until Restore, DOMAIN business rule 4.
  devicesPanel = initDevicesPanel(adapter, settings, { preview: openInPreview });

  initSnapshotPanel(adapter, settings, {
    previewSession: openInPreview,
    async preview(meta: SnapshotMeta): Promise<void> {
      const session = await readSnapshotSession(adapter, meta.id);
      if (!session) throw new Error("That snapshot could not be read.");
      tabs.select("import");
      await importPanel.showSession(session, TABSPACK_SOURCE, meta.name);
    },
    save: saveText,
  });

  watchSettings();
  // A second visit to the same address, which is what the gear does when this
  // page is already open, changes the fragment and nothing else.
  window.addEventListener("hashchange", () => {
    const pane = paneFromHash();
    if (pane !== tabs.current()) tabs.select(pane);
  });
  await runHashAction(tabs.select);

  scope = initSegmented(ui.scope, settings.scope, (value) => {
    settings.scope = value as Scope;
    void persist({ scope: settings.scope });
  });

  ui.format.addEventListener("change", () => {
    settings.format = ui.format.value as ExportFormat;
    ui.formatNote.textContent = t(FORMAT_NOTES[settings.format]);
    void persist({ format: settings.format });
  });

  bindToggle(ui.titles, "textIncludeTitles");
  bindToggle(ui.favicons, "keepFavicons");
  bindToggle(ui.incognito, "includeIncognito");
  bindToggle(ui.dedupe, "dedupe");
  bindToggle(ui.web, "webPagesOnly");
  bindToggle(ui.pinned, "skipPinned");
  bindToggle(ui.sortDesc, "sortDesc");

  ui.sort.addEventListener("change", () => {
    settings.sort = ui.sort.value as SortMode;
    void persist({ sort: settings.sort });
  });

  /*
   * One stored number, two controls. The checkbox writes the chosen window or
   * zero; the select writes its own value and is dead while the checkbox is off.
   * Storing a separate "enabled" flag would let the two disagree, and the
   * disagreement would only ever show up as tabs missing from an export.
   */
  ui.stale.addEventListener("change", () => {
    settings.staleDays = ui.stale.checked ? Number(ui.staleDays.value) : 0;
    paintStale();
    void persist({ staleDays: settings.staleDays });
  });
  ui.staleDays.addEventListener("change", () => {
    if (!ui.stale.checked) return;
    settings.staleDays = Number(ui.staleDays.value);
    void persist({ staleDays: settings.staleDays });
  });

  /**
   * The exclude list is applied when the field loses focus or the user presses
   * enter, not on every keystroke: recollecting every tab on each character
   * would make typing a pattern feel like wading.
   */
  ui.exclude.addEventListener("change", () => {
    settings.excludeList = ui.exclude.value;
    void persist({ excludeList: settings.excludeList });
  });

  ui.exportButton.addEventListener("click", () => void run("save"));
  ui.copyButton.addEventListener("click", () => void run("copy"));

  const strings: TreeStrings = {
    tabs: tabsPhrase,
    groups: groupsPhrase,
    pinned: (count) => t("pinnedCount", String(count)),
    window: (ordinal) => t("windowOrdinal", String(ordinal)),
    unnamedGroup: t("unnamedGroup"),
  };
  treeStrings = strings;
  tree = new PreviewTree(ui.tree, { onSelectionChange: () => rememberSelection(), idPrefix: "x-" });
  ui.selectAll.addEventListener("click", () => tree?.setAll(true));
  ui.selectNone.addEventListener("click", () => tree?.setAll(false));
  ui.search.addEventListener("input", () => {
    tree?.setQuery(ui.search.value);
    paintSelection();
  });
  ui.settingsToggle.addEventListener("click", () => {
    foldSettings(false);
    ui.format.focus();
  });
  /*
   * The preview is of tabs that change while this page sits in the background.
   * Coming back to it is when a stale list would mislead, so that is when it
   * is read again. Unticked tabs keep their state by identity.
   */
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });

  if (matchMedia(PHONE).matches) foldSettings(true);

  await refresh();
}

/**
 * On a phone the rail is a row of chips that scrolls sideways, so the current
 * one is brought into view rather than left off the edge of the screen.
 */
function revealTab(id: string): void {
  if (!matchMedia(PHONE).matches) return;
  document.querySelector(`#tab-${id}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

let treeStrings: TreeStrings | null = null;

/**
 * Folds the settings to one line after an export, like the import intake after
 * a file loads: the user's next question is about the tabs, not the options.
 * The line says what the options are, so nothing is hidden, and one button
 * opens them again.
 */
function foldSettings(folded: boolean): void {
  ui.settingsCard.dataset.collapsed = folded ? "true" : "false";
  ui.settingsToggle.hidden = !folded;
  ui.settingsToggle.setAttribute("aria-expanded", folded ? "false" : "true");
  ui.settingsSummary.hidden = !folded;
  if (folded) ui.settingsSummary.textContent = settingsLine();
}

/** The chosen options in the words the controls themselves use. */
function settingsLine(): string {
  const text = (node: Element | null | undefined): string => (node?.textContent ?? "").trim();
  const parts = [
    text(ui.scope.querySelector('[aria-checked="true"]')),
    text(ui.format.selectedOptions[0]),
  ];
  for (const box of [ui.dedupe, ui.web, ui.pinned]) {
    if (box.checked) parts.push(text(box.closest("label")));
  }
  if (ui.stale.checked) parts.push(`${text(ui.stale.closest("label"))} ${text(ui.staleDays.selectedOptions[0])}`);
  if (ui.sort.value !== "natural") parts.push(text(ui.sort.selectedOptions[0]));
  if (ui.exclude.value.trim() !== "") parts.push(text(document.querySelector('label[for="opt-exclude"]')));
  return parts.filter(Boolean).join(" · ");
}

/** Reads the tree's ticks back into identities, then repaints the counts. */
function rememberSelection(): void {
  if (!tree || !inScope) return;
  const selected = tree.selectedTabIds();
  const next = new Set<string>();
  for (const win of inScope.windows) {
    const ids = tabIdentities(win);
    win.tabs.forEach((tab, position) => {
      if (!selected.has(tabId(win, tab))) next.add(ids[position] as string);
    });
  }
  unticked = next;
  paintSelection();
}

/** How many tabs the export will hold, which is what the buttons promise. */
function paintSelection(): void {
  if (!tree || !inScope) return;
  const chosen = tree.selectedCount();
  available = chosen;
  const parts = [t("selectedOf", String(chosen), String(tree.totalSelectable()))];
  if (tree.searching()) parts.push(t("shownCount", String(tree.shownCount())));
  ui.selection.textContent = parts.join(" · ");
  ui.exportButton.textContent = chosen === 0 ? t("exportButton") : t("exportButtonCount", tabsPhrase(chosen));
  setEnabled(chosen > 0);
}

/** Loads the tree with what is in scope and re-applies the user's unticks. */
function paintTree(session: Session): void {
  inScope = session;
  if (!tree || !treeStrings) return;
  tree.load(session, { blocked: new Map(), strings: treeStrings });
  const present = new Set<string>();
  const clear: string[] = [];
  for (const win of session.windows) {
    const ids = tabIdentities(win);
    win.tabs.forEach((tab, position) => {
      const identity = ids[position] as string;
      present.add(identity);
      if (unticked.has(identity)) clear.push(tabId(win, tab));
    });
  }
  // An untick for a tab that is no longer here would make every count lie.
  unticked = new Set([...unticked].filter((identity) => present.has(identity)));
  tree.deselect(clear);
  if (ui.search.value.trim() !== "") tree.setQuery(ui.search.value);
  paintSelection();
}

/** The seven panes, and the only names the address is allowed to carry. */
const PANES = ["export", "import", "snapshots", "devices", "settings", "support", "about"] as const;

/** Which pane an address asks for. Anything unknown means the first one. */
function paneFromHash(): string {
  const name = location.hash.replace(/^#/, "").split("=")[0] ?? "";
  return (PANES as readonly string[]).includes(name) ? name : "export";
}

/**
 * The address follows the pane, so a reload comes back where the user was and a
 * pane can be linked to. `replaceState` rather than a push: a rail is not
 * browsing, and filling the back button with five entries would be.
 */
function rememberPane(id: string): void {
  if (location.hash === `#${id}`) return;
  history.replaceState(null, "", id === "export" ? location.pathname : `#${id}`);
}

/**
 * Three addresses that carry an intent rather than a destination.
 *
 * `#devices=<id>` comes from Open all in the popup's Other devices: that
 * device's tabs, decrypted and loaded like a file, in the import preview.
 *
 * `#import` comes from the popup's import button: a popup cannot host a file
 * picker, so it sends the user here, and landing on the control that opens the
 * picker makes the next step one key.
 *
 * `#export=...` comes from a keyboard command on a browser that cannot write a
 * file from the background. Doing it on arrival is the point: the user already
 * asked for it, and the alternative is a page that arrives with a button they
 * have to press again. It is the one address that is rewritten afterwards, so a
 * reload is a visit rather than a repeat of an action asked for once.
 */
async function runHashAction(select: (id: string) => void): Promise<void> {
  // The popup's Open all: one device's tabs, straight into the import preview.
  const device = /^#devices=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (device) {
    history.replaceState(null, "", `${location.pathname}#devices`);
    await devicesPanel?.openDevice(device[1] as string);
    return;
  }
  if (location.hash === "#import") {
    select("import");
    must<HTMLButtonElement>("#choose-file").focus();
    return;
  }
  const match = /^#export=(all_windows|current_window|current_tab|selection)$/.exec(location.hash);
  if (!match) return;
  history.replaceState(null, "", location.pathname);
  settings.scope = match[1] as Scope;
  select("export");
  // The control has to show the scope the export is about to use, or the page
  // says one thing and does another.
  scope(settings.scope);
  await refresh();
  await run("save");
}

/**
 * Another manager tab or a keyboard command can change a setting while this page
 * is open. Rather than have two versions of the truth,
 * the page re reads them when storage says they changed, and repaints only when
 * something actually differs: otherwise the page's own writes would bounce back
 * and recollect every tab for nothing.
 */
function watchSettings(): void {
  adapter.onStorageChanged((keys) => {
    if (!keys.includes("settings")) return;
    void (async () => {
      const latest = await loadSettings(adapter);
      if (JSON.stringify(latest) === JSON.stringify(settings)) return;
      const rescan =
        latest.scope !== settings.scope ||
        latest.dedupe !== settings.dedupe ||
        latest.webPagesOnly !== settings.webPagesOnly ||
        latest.skipPinned !== settings.skipPinned ||
        latest.excludeList !== settings.excludeList ||
        latest.sort !== settings.sort ||
        latest.sortDesc !== settings.sortDesc ||
        latest.includeIncognito !== settings.includeIncognito;
      settings = latest;
      applyTheme(settings.theme);
      themeSwitch(settings.theme);
      paintSettings();
      settingsPanel?.paint(settings);
      // The restore controls write settings too, so they have to follow one
      // changed elsewhere. Without this, Reset in Settings left the import
      // pane showing values the next restore would not have used.
      importPanelRef?.paint(settings);
      recoveryPanel?.paint(settings);
      scope(settings.scope);
      if (rescan) await refresh();
    })();
  });
}

function paintSettings(): void {
  ui.format.value = settings.format;
  ui.formatNote.textContent = t(FORMAT_NOTES[settings.format]);
  ui.titles.checked = settings.textIncludeTitles;
  ui.favicons.checked = settings.keepFavicons;
  ui.incognito.checked = settings.includeIncognito;
  ui.dedupe.checked = settings.dedupe;
  ui.web.checked = settings.webPagesOnly;
  ui.pinned.checked = settings.skipPinned;
  ui.sort.value = settings.sort;
  ui.sortDesc.checked = settings.sortDesc;
  ui.exclude.value = settings.excludeList;
  paintStale();
}

/**
 * The window is a select rather than a number box, because "not opened in 37
 * days" is not a thing anybody means, and four choices cannot be typed wrong.
 * Zero is the off state, so the checkbox and the select are two views of one
 * stored number rather than two settings that can disagree.
 */
function paintStale(): void {
  const on = settings.staleDays > 0;
  ui.stale.checked = on;
  ui.staleDays.disabled = !on;
  ui.staleDays.value = String(on ? settings.staleDays : DEFAULT_STALE_DAYS);
  ui.staleHint.hidden = !on;
}

/**
 * A control that cannot work is disabled with a visible reason beside it, never
 * hidden: docs/DESIGN.md section 4.
 */
async function gateIncognito(): Promise<void> {
  const allowed = await adapter.isAllowedIncognitoAccess();
  if (allowed) {
    ui.incognitoHint.textContent = "";
    return;
  }
  ui.incognito.checked = false;
  ui.incognito.disabled = true;
  ui.incognitoLabel.dataset.disabled = "true";
  ui.incognitoHint.textContent = t("privateWindowsHint");
  if (settings.includeIncognito) {
    settings.includeIncognito = false;
    await saveSettings(adapter, { includeIncognito: false });
  }
}

function bindToggle(input: HTMLInputElement, key: keyof Settings): void {
  input.addEventListener("change", () => {
    (settings as unknown as Record<string, unknown>)[key] = input.checked;
    void persist({ [key]: input.checked } as Partial<Settings>);
  });
}

async function persist(patch: Partial<Settings>): Promise<void> {
  await saveSettings(adapter, patch);
  clearReport(ui.report);
  await refresh();
}

async function refresh(): Promise<void> {
  try {
    const { session, removed, age } = await collectFiltered(adapter, settings);
    const counts = countSession(session);
    ui.summary.textContent = countsLine(counts);
    paintTree(session);
    // Nothing is said when every tab is recent or when the browser gave no
    // dates at all: a line that always appears is a line nobody reads. B-202.
    const say = worthReporting(age);
    ui.age.hidden = !say;
    ui.age.textContent = say ? ageLine(age) : "";
    // The scope's own groups, which is what the permission would add names to.
    await groupsCallout?.update(counts.groups);
    if (counts.tabs === 0) {
      renderNote(ui.report, t(totalRemoved(removed) > 0 ? "filtersEmptiedScope" : "nothingInScope"));
    }
  } catch (error) {
    available = 0;
    inScope = null;
    setEnabled(false);
    ui.summary.textContent = t("tabsUnavailable");
    ui.age.hidden = true;
    renderError(ui.report, describe(error));
  }
}

async function run(mode: "save" | "copy"): Promise<void> {
  if (available === 0) return;
  const button = mode === "save" ? ui.exportButton : ui.copyButton;
  const label = button.textContent ?? "";
  setEnabled(false);
  button.textContent = t("working");
  button.setAttribute("aria-busy", "true");
  clearReport(ui.report);
  notify.working("export");

  try {
    const payload = await buildExport(adapter, settings, { unticked });
    showOutput(payload);
    const outcome = mode === "save" ? await savePayload(adapter, payload) : await copyPayload(adapter, payload);
    if (outcome.error) {
      renderError(ui.report, outcome.error);
      notify.failed("export", t("badgeExportFailed"));
      return;
    }
    const report = buildExportReport({
      session: payload.session,
      removed: payload.removed,
      recovered: payload.recovered,
      format: payload.format,
      bytes: payload.bytes,
      filename: payload.filename,
      saved: outcome.saved,
    });
    renderExportReport(ui.report, report);
    foldSettings(true);
    rating?.used("export");
    // The manager page is often behind other windows, so the toolbar has to
    // carry the outcome too: ADR-033.
    notify.done(
      "export",
      report.tabs,
      outcome.saved
        ? t("badgeExported", tabsPhrase(report.tabs), report.filename)
        : t("badgeCopied", tabsPhrase(report.tabs)),
    );
  } catch (error) {
    renderError(ui.report, describe(error));
    notify.failed("export", t("badgeExportFailed"));
  } finally {
    button.removeAttribute("aria-busy");
    button.textContent = label;
    setEnabled(available > 0);
  }
}

/** Large outputs are truncated in the view, and the view says so. */
const PREVIEW_LIMIT = 200_000;

function showOutput(payload: ExportPayload): void {
  const counts = countSession(payload.session);
  const truncated = payload.text.length > PREVIEW_LIMIT;
  ui.output.value = truncated
    ? `${payload.text.slice(0, PREVIEW_LIMIT)}\n\n${t("outputTruncated")}`
    : payload.text;
  ui.outputMeta.textContent = `${tabsPhrase(counts.tabs)} · ${formatBytes(payload.bytes)} · ${payload.filename}`;
}

function setEnabled(enabled: boolean): void {
  ui.exportButton.disabled = !enabled;
  ui.copyButton.disabled = !enabled;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
