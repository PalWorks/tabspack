// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The theme switch, in the header of every page rather than on a settings card,
 * ADR-054. One stored value, `settings.theme`, and two shapes of control over
 * it: a three way radio group where there is room, and one button that steps
 * System, Light, Dark where there is not. Both shapes are in the markup and CSS
 * shows one, so the choice of shape needs no script and survives a resize.
 *
 * Writes the moment it changes and applies through `applyTheme`. A change made
 * on another page arrives through `storage.onChanged`, and the page calls
 * `paint` with it, so every open switch shows what is in force.
 */
import type { Theme } from "../../core/settings.js";
import { all } from "./dom.js";
import { t } from "./i18n.js";
import { initSegmented } from "./segmented.js";
import { applyTheme } from "./theme.js";

export const THEME_ORDER: readonly Theme[] = ["system", "light", "dark"];

const LABEL_KEY: Record<Theme, string> = {
  system: "themeSystem",
  light: "themeLight",
  dark: "themeDark",
};

/** The one after this one, wrapping, which is what the cycling button does. */
export function nextTheme(theme: Theme): Theme {
  const at = THEME_ORDER.indexOf(theme);
  return THEME_ORDER[(at + 1) % THEME_ORDER.length] ?? "system";
}

export interface ThemeSwitchParts {
  /** The radio group, with one `button[data-value]` per theme. */
  group?: HTMLElement | null;
  /** The cycling button, holding one `svg[data-icon]` per theme and an optional `[data-label]`. */
  cycle?: HTMLButtonElement | null;
}

export function initThemeSwitch(
  parts: ThemeSwitchParts,
  initial: Theme,
  save: (theme: Theme) => void,
): (theme: Theme) => void {
  let current = initial;

  const choose = (theme: Theme): void => {
    current = theme;
    applyTheme(theme);
    paint(theme);
    save(theme);
  };

  const selectInGroup = parts.group
    ? initSegmented(parts.group, initial, (value) => choose(value as Theme))
    : () => undefined;

  parts.cycle?.addEventListener("click", () => choose(nextTheme(current)));

  function paint(theme: Theme): void {
    current = theme;
    selectInGroup(theme);
    const cycle = parts.cycle;
    if (!cycle) return;
    const label = t(LABEL_KEY[theme]);
    for (const svg of all<SVGElement>("svg[data-icon]", cycle)) {
      svg.toggleAttribute("hidden", svg.dataset.icon !== theme);
    }
    const text = cycle.querySelector<HTMLElement>("[data-label]");
    if (text) text.textContent = label;
    cycle.setAttribute("aria-label", t("themeCycleAria", label));
    cycle.title = t("themeCycleAria", label);
  }

  paint(initial);
  return paint;
}
