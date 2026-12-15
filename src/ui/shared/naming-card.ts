// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The naming card, task T-724 and ADR-059: asked once on each browser profile,
 * as soon as it can read the account, which is right after it makes the key or
 * right after its approval opens it. Only then can it read the other devices'
 * labels, and so offer the computers already known.
 *
 * Two questions, both prefilled, so pressing Save without reading anything is a
 * fine answer: which computer this is (a known one, or a new name prefilled
 * with "<OS> computer"), and a name for this profile (prefilled "Default").
 * Closing the card keeps the defaults and counts as an answer too, through
 * `setNamesConfirmed`, so it is not asked again.
 *
 * The same card on the manager page and in the popup. It is built from nodes,
 * never markup, and every target in it is 40 px.
 *
 * Save closes the card only when the names were stored. A refusal (`false`)
 * or a failure keeps the card open with what was typed, says so under the
 * button, and the button becomes Retry.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { syncStatus } from "../../core/sync/engine.js";
import { deviceNames, knownComputers, labelComputer, setDeviceNames, setNamesConfirmed } from "../../core/sync/names.js";
import { loadCache } from "../../core/sync/state.js";
import { el } from "./dom.js";
import { t } from "./i18n.js";

export interface NamingCard {
  /** Shows the card when this browser holds the key and has not answered yet. Resolves true when it shows. */
  check(): Promise<boolean>;
  /** Whether the card is on screen. */
  showing(): boolean;
}

export interface NamingHooks {
  /** The card was answered or closed. `saved` carries the names when Save was pressed. */
  done(saved: { computer: string; profile: string } | null): void;
  /** Where focus goes when the card closes while it held focus. */
  focusAfter?(): HTMLElement | null;
}

let counter = 0;

export function initNamingCard(host: HTMLElement, adapter: BrowserAdapter, hooks: NamingHooks): NamingCard {
  const id = `naming-${++counter}`;
  let busy = false;

  host.classList.add("naming");
  host.setAttribute("role", "region");
  host.setAttribute("aria-labelledby", `${id}-title`);
  host.hidden = true;

  async function check(): Promise<boolean> {
    const status = await syncStatus(adapter);
    if (status.kind !== "ready") {
      host.hidden = true;
      return false;
    }
    const names = await deviceNames(adapter);
    if (!names || names.confirmed) {
      host.hidden = true;
      return false;
    }
    if (!host.hidden) return true;
    const cache = await loadCache(adapter);
    // The computers the other devices are on. This browser's own label, which
    // carries the default until now, is the "new name" field rather than a choice.
    const others = new Set<string>();
    for (const device of cache?.devices ?? []) {
      if (device.deviceId === cache?.self) continue;
      const name = labelComputer(device.label);
      if (name) others.add(name);
    }
    const known = knownComputers(cache).filter((name) => others.has(name));
    paint(known, names);
    host.hidden = false;
    return true;
  }

  function paint(known: string[], names: { computer: string; profile: string }): void {
    host.replaceChildren();

    const head = el("div", { class: "naming-head" });
    head.appendChild(el("h2", { class: "naming-title", text: t("namingTitle"), attrs: { id: `${id}-title` } }));
    const close = el("button", {
      class: "naming-close",
      attrs: { type: "button", "aria-label": t("namingClose"), title: t("namingClose") },
    });
    close.appendChild(cross());
    head.appendChild(close);
    host.appendChild(head);
    host.appendChild(el("p", { class: "naming-lead", text: t("namingLead") }));

    const form = el("form", { class: "naming-form", attrs: { novalidate: "" } });
    const newName = el("input", {
      class: "naming-input",
      attrs: {
        id: `${id}-computer`,
        type: "text",
        maxlength: "80",
        autocomplete: "off",
        spellcheck: "false",
      },
    });
    newName.value = known.includes(names.computer) ? "" : names.computer;
    let choose: () => string;

    if (known.length === 0) {
      // Nothing to pick from: the question is the name field itself.
      const field = el("div", { class: "naming-field" });
      field.appendChild(el("label", { class: "naming-label", text: t("namingComputerLabel"), attrs: { for: newName.id } }));
      field.appendChild(newName);
      form.appendChild(field);
      choose = () => newName.value;
    } else {
      const set = el("fieldset", { class: "naming-choices" });
      set.appendChild(el("legend", { class: "naming-label", text: t("namingComputerLabel") }));
      const radios: HTMLInputElement[] = [];
      const option = (value: string, label: string, checked: boolean): HTMLLabelElement => {
        const line = el("label", { class: "naming-choice" });
        const radio = el("input", { attrs: { type: "radio", name: `${id}-pick`, value } });
        radio.checked = checked;
        radios.push(radio);
        line.append(radio, el("span", { text: label }));
        return line;
      };
      const current = known.includes(names.computer) ? names.computer : "";
      for (const name of known) set.appendChild(option(name, name, name === current));
      const fresh = option("", t("namingNewComputer"), current === "");
      set.appendChild(fresh);
      newName.setAttribute("aria-label", t("namingNewComputerName"));
      const nameRow = el("div", { class: "naming-new" });
      nameRow.appendChild(newName);
      set.appendChild(nameRow);
      const freshRadio = radios[radios.length - 1] as HTMLInputElement;
      const sync = (): void => {
        newName.disabled = !freshRadio.checked;
      };
      for (const radio of radios) radio.addEventListener("change", sync);
      // Typing a name is choosing a new computer; a click on the field enables it first.
      nameRow.addEventListener("pointerdown", () => {
        if (!freshRadio.checked) {
          freshRadio.checked = true;
          sync();
        }
      });
      sync();
      form.appendChild(set);
      choose = () => radios.find((radio) => radio.checked)?.value || newName.value;
    }

    const profileField = el("div", { class: "naming-field" });
    const profile = el("input", {
      class: "naming-input",
      attrs: { id: `${id}-profile`, type: "text", maxlength: "80", autocomplete: "off", spellcheck: "false" },
    });
    profile.value = names.profile;
    profileField.appendChild(el("label", { class: "naming-label", text: t("namingProfileLabel"), attrs: { for: profile.id } }));
    profileField.appendChild(profile);
    profileField.appendChild(el("span", { class: "naming-hint", text: t("namingProfileHint") }));
    form.appendChild(profileField);

    const save = el("button", { class: "btn btn-primary naming-save", text: t("namingSave"), attrs: { type: "submit" } });
    form.appendChild(save);
    const problem = el("p", { class: "naming-error", attrs: { id: `${id}-error`, role: "alert" } });
    problem.hidden = true;
    form.appendChild(problem);
    host.appendChild(form);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      save.style.minWidth = `${save.offsetWidth}px`;
      save.disabled = true;
      save.setAttribute("aria-busy", "true");
      save.textContent = t("working");
      const given = { computer: choose().trim() || names.computer, profile: profile.value.trim() || names.profile };
      const failed = (): void => {
        busy = false;
        save.removeAttribute("aria-busy");
        save.disabled = false;
        save.textContent = t("retryAction");
        save.style.minWidth = "";
        problem.textContent = t("namingSaveFailed");
        problem.hidden = false;
        save.setAttribute("aria-describedby", problem.id);
        save.focus();
      };
      void setDeviceNames(adapter, given)
        .then((stored) => {
          busy = false;
          if (stored) finish(given);
          else failed();
        })
        .catch(failed);
    });
    close.addEventListener("click", () => void dismiss());
    host.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void dismiss();
      }
    });
  }

  // Escape with nothing focused closes the card too: in the popup focus starts
  // on the page itself, not in the card (found in the live check, row 10).
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || host.hidden) return;
    const active = document.activeElement;
    if (active && active !== document.body && !host.contains(active)) return;
    event.preventDefault();
    void dismiss();
  });

  async function dismiss(): Promise<void> {
    if (busy) return;
    busy = true;
    await setNamesConfirmed(adapter).catch(() => false);
    busy = false;
    finish(null);
  }

  function finish(saved: { computer: string; profile: string } | null): void {
    const hadFocus = host.contains(document.activeElement);
    host.hidden = true;
    host.replaceChildren();
    hooks.done(saved);
    // Focus would otherwise fall to the body, which a keyboard user then has to tab back from.
    if (hadFocus) hooks.focusAfter?.()?.focus();
  }

  return { check, showing: () => !host.hidden };
}

/** The close glyph, built as nodes like every icon here. */
function cross(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [name, value] of Object.entries({
    width: "18",
    height: "18",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "aria-hidden": "true",
    focusable: "false",
  })) {
    svg.setAttribute(name, value);
  }
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M6 6l12 12 M18 6L6 18");
  svg.appendChild(path);
  return svg;
}
