// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The popup's one line about the tab in front, ADR-068 and FR-521: when it
 * will sleep, or why it stays awake, with the one fix that applies. The rest
 * of sleep sits behind More, so the popup stays a sync hub (ADR-062).
 *
 * `lineFor` is pure and decides the words and the action; `initSleepLine`
 * reads the browser and wires the buttons.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { track } from "../../core/analytics.js";
import { loadSettings, saveSettings, type Settings } from "../../core/settings.js";
import { SLEEP_CAP, dueCount, heldByFloor, minutesUntilSleep, whyAwake, type SleepContext, type SleepTab } from "../../core/sleep.js";
import {
  pauseSleep,
  pausedUntil,
  sleepAvailable,
  sleepContext,
  sleepScope,
  sleepThisTab,
  toSleepTab,
  toggleKeepAwake,
} from "../../core/sleep-run.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { tabs as tabsPhrase } from "../shared/wording.js";

export type LineAction = "sleepNow" | "sleepAnyway" | "allow" | "removeSite" | "turnOn" | "resume" | null;

export interface Line {
  /** The message key and its substitutions. */
  key: string;
  subs: string[];
  action: LineAction;
}

/** "about 25 min" or "about 2 h", as the message's `time`. */
export function timePhrase(minutes: number): string {
  if (minutes < 60) return t("sleepMinutes", String(Math.max(1, minutes)));
  return t("sleepHours", String(Math.round(minutes / 60)));
}

/** What the line says about this tab, and which one fix it offers. */
export function lineFor(input: {
  tab: SleepTab | null;
  windowTabs: readonly SleepTab[];
  allTabs: readonly SleepTab[];
  ctx: SleepContext;
  settings: Settings;
  available: boolean;
  pausedUntil: number | null;
}): Line {
  const { tab, ctx, settings } = input;
  if (!tab) return { key: "sleepAwakeSpecial", subs: [], action: null };
  if (!input.available) return { key: "sleepUnavailable", subs: [], action: null };
  if (!settings.sleepEnabled) return { key: "sleepIsOff", subs: [], action: "turnOn" };
  if (input.pausedUntil !== null) {
    const at = new Date(input.pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return { key: "sleepPausedUntil", subs: [at], action: "resume" };
  }
  const reason = whyAwake(tab, ctx, "auto", { ignoreActive: true });
  switch (reason) {
    case "special":
      return { key: "sleepAwakeSpecial", subs: [], action: null };
    case "unsettled":
      return { key: "sleepAwakeLoading", subs: [], action: null };
    case "pinned":
      return { key: "sleepAwakePinned", subs: [], action: "sleepAnyway" };
    case "audible":
      return { key: "sleepAwakeAudible", subs: [], action: "sleepAnyway" };
    case "keepAwake":
      return { key: "sleepAwakeKept", subs: [], action: "allow" };
    case "neverSite":
      return { key: "sleepAwakeSite", subs: [], action: "removeSite" };
    default:
      break;
  }
  const due = dueCount(input.allTabs, ctx);
  if (due > SLEEP_CAP) return { key: "sleepDue", subs: [String(due)], action: "sleepNow" };
  if (heldByFloor({ ...tab, active: false }, input.windowTabs, ctx)) return { key: "sleepAwakeFloor", subs: [], action: "sleepNow" };
  const minutes = minutesUntilSleep(tab, ctx) ?? settings.sleepAfterMinutes;
  return { key: "sleepIn", subs: [timePhrase(minutes)], action: "sleepNow" };
}

const ACTION_KEYS: Record<Exclude<LineAction, null>, string> = {
  sleepNow: "sleepNow",
  sleepAnyway: "sleepAnyway",
  allow: "sleepAllow",
  removeSite: "sleepRemoveSite",
  turnOn: "sleepTurnOn",
  resume: "sleepResume",
};

/** Removes the lines of the never-sleep list that cover this address. */
export function withoutSite(list: string, url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return list;
  }
  return list
    .split(/\r?\n/)
    .filter((line) => {
      const h = line.trim().toLowerCase();
      if (!h || /[/*:]/.test(h)) return true;
      return !(host === h || host.endsWith(`.${h}`));
    })
    .join("\n");
}

export function initSleepLine(adapter: BrowserAdapter, say: (tone: "success" | "error", text: string) => void): void {
  const ui = {
    root: must<HTMLDivElement>("#sleep-line"),
    text: must<HTMLParagraphElement>("#sleep-text"),
    action: must<HTMLButtonElement>("#sleep-action"),
    others: must<HTMLButtonElement>("#sleep-others"),
    keep: must<HTMLButtonElement>("#sleep-keep"),
    pause: must<HTMLButtonElement>("#sleep-pause"),
    more: must<HTMLDetailsElement>("#sleep-more"),
  };
  let tab: SleepTab | null = null;
  let current: Line | null = null;
  let busy = false;

  async function paint(): Promise<void> {
    const [raw] = await adapter.queryTabs({ active: true, currentWindow: true });
    tab = raw ? toSleepTab(raw) : null;
    const settings = await loadSettings(adapter);
    const ctx = await sleepContext(adapter, settings);
    const windows = await adapter.getWindows(true);
    const allTabs = windows
      .filter((win) => !win.type || win.type === "normal")
      .flatMap((win) => (win.tabs ?? []).map((r) => toSleepTab({ ...r, windowId: r.windowId ?? win.id })))
      .filter((x): x is SleepTab => x !== null);
    current = lineFor({
      tab,
      windowTabs: allTabs.filter((x) => x.windowId === tab?.windowId),
      allTabs,
      ctx,
      settings,
      available: await sleepAvailable(adapter),
      pausedUntil: await pausedUntil(adapter),
    });
    ui.text.textContent = t(current.key, ...current.subs);
    ui.action.hidden = current.action === null;
    if (current.action) ui.action.textContent = t(ACTION_KEYS[current.action]);
    ui.keep.textContent = t(tab && !tab.autoDiscardable ? "sleepAllow" : "sleepKeepThis");
    ui.keep.disabled = !tab;
    ui.pause.hidden = !settings.sleepEnabled || (await pausedUntil(adapter)) !== null;
    ui.root.hidden = false;
  }

  async function run(work: () => Promise<string | null>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const text = await work();
      if (text) say("success", text);
    } catch (error) {
      say("error", t("sleepFailed", error instanceof Error ? error.message : String(error)));
    } finally {
      busy = false;
      await paint().catch(() => undefined);
    }
  }

  ui.action.addEventListener("click", () => {
    const action = current?.action;
    if (!action || !tab) return;
    const target = tab;
    void run(async () => {
      if (action === "turnOn") {
        await adapter.openExtensionPage("manager.html#settings=sleep");
        return null;
      }
      if (action === "resume") {
        await pauseSleep(adapter, 0);
        return t("sleepResumed");
      }
      if (action === "allow") {
        await toggleKeepAwake(adapter, target.id);
        return t("sleepAllowed");
      }
      if (action === "removeSite") {
        const settings = await loadSettings(adapter);
        await saveSettings(adapter, { sleepNeverSites: withoutSite(settings.sleepNeverSites, target.url) });
        return t("sleepSiteRemoved", new URL(target.url).hostname);
      }
      const outcome = await sleepThisTab(adapter, target.id);
      void track(adapter, "sleep_used", { via: "popup" });
      return t(outcome === "slept" ? "sleepSleptThis" : outcome === "only-tab" ? "sleepOnlyTab" : "sleepRefused");
    });
  });

  ui.others.addEventListener("click", () => {
    if (!tab) return;
    const target = tab;
    ui.more.open = false;
    void run(async () => {
      const count = await sleepScope(adapter, "others", target.windowId, target.id);
      void track(adapter, "sleep_used", { via: "popup" });
      return t("sleepSleptOthers", tabsPhrase(count));
    });
  });

  ui.keep.addEventListener("click", () => {
    if (!tab) return;
    const target = tab;
    ui.more.open = false;
    void run(async () => t((await toggleKeepAwake(adapter, target.id)) ? "sleepKept" : "sleepAllowed"));
  });

  ui.pause.addEventListener("click", () => {
    ui.more.open = false;
    void run(async () => {
      await pauseSleep(adapter, Date.now() + 60 * 60_000);
      return t("sleepPaused");
    });
  });

  void paint().catch(() => undefined);
}
