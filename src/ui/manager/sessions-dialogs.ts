// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The two dialogs of the Sessions page, task T-722: Details, which shows the
 * existing report view for an action the bar summarised, and Duplicates.
 *
 * Both are the native `<dialog>` opened modally, so focus moves in, stays in,
 * and returns to the button that opened it, and Escape closes it, without a
 * line of focus trapping here.
 */
import { clear, el, must } from "../shared/dom.js";
import { plural, t } from "../shared/i18n.js";
import { stroke } from "./sessions-icons.js";
import type { DuplicateSet } from "./sessions-model.js";

function dialogParts(): { dialog: HTMLDialogElement; title: HTMLHeadingElement; hint: HTMLParagraphElement; body: HTMLDivElement; foot: HTMLDivElement } {
  return {
    dialog: must<HTMLDialogElement>("#sessions-dialog"),
    title: must<HTMLHeadingElement>("#sessions-dialog-title"),
    hint: must<HTMLParagraphElement>("#sessions-dialog-hint"),
    body: must<HTMLDivElement>("#sessions-dialog-body"),
    foot: must<HTMLDivElement>("#sessions-dialog-foot"),
  };
}

let wired = false;

function open(title: string, hint: string): ReturnType<typeof dialogParts> {
  const parts = dialogParts();
  if (!wired) {
    wired = true;
    must<HTMLButtonElement>("#sessions-dialog-close").addEventListener("click", () => parts.dialog.close());
    // A press on the dim area outside the box closes it, as a scrim does.
    parts.dialog.addEventListener("click", (event) => {
      if (event.target === parts.dialog) parts.dialog.close();
    });
  }
  parts.title.textContent = title;
  parts.hint.textContent = hint;
  parts.hint.hidden = hint === "";
  clear(parts.body);
  clear(parts.foot);
  return parts;
}

function show(dialog: HTMLDialogElement): void {
  if (!dialog.open) dialog.showModal();
}

/** The report view, in a dialog: `fill` paints it with the shared renderers. */
export function showDetails(title: string, fill: (body: HTMLElement) => void): void {
  const parts = open(title, "");
  fill(parts.body);
  const done = el("button", { class: "btn btn-primary", text: t("dialogDone"), attrs: { type: "button" } });
  done.addEventListener("click", () => parts.dialog.close());
  parts.foot.appendChild(done);
  show(parts.dialog);
  done.focus();
}

/** One line per item, for a list of addresses or of phrases. */
export function linesInto(body: HTMLElement, lines: string[]): void {
  const list = el("ul", { class: "dialog-list" });
  for (const line of lines) list.appendChild(el("li", { text: line }));
  body.appendChild(list);
}

export interface SavedDuplicates {
  id: string;
  name: string;
  extra: number;
}

export interface RepeatedSession {
  id: string;
  name: string;
  when: string;
}

export interface DuplicatesChoice {
  open: DuplicateSet[];
  saved: SavedDuplicates[];
  repeats: RepeatedSession[];
}

/**
 * Duplicates, item 10: tabs open more than once in this browser (the first
 * copy kept), repeats inside each saved session, and saved sessions that hold
 * exactly what the one before held (the existing tidy candidates). Everything
 * starts ticked; untick to keep. The button counts what will go.
 */
export function showDuplicates(found: DuplicatesChoice, remove: (chosen: DuplicatesChoice) => void): void {
  const total = count(found);
  const parts = open(t("dupTitle"), total > 0 ? t("dupHint") : t("dupNone"));
  const boxes: { box: HTMLInputElement; weight: number; apply: (chosen: DuplicatesChoice) => void }[] = [];

  const section = (heading: string): HTMLElement => {
    parts.body.appendChild(el("h4", { class: "dup-head", text: heading }));
    const list = el("div", { class: "dup-list" });
    parts.body.appendChild(list);
    return list;
  };
  const row = (list: HTMLElement, text: string, meta: string, weight: number, apply: (chosen: DuplicatesChoice) => void): void => {
    const label = el("label", { class: "dup" });
    const box = el("input", { attrs: { type: "checkbox" } });
    box.checked = true;
    label.appendChild(box);
    label.appendChild(el("span", { class: "dup-text", text }));
    label.appendChild(el("span", { class: "dup-meta", text: meta }));
    list.appendChild(label);
    boxes.push({ box, weight, apply });
    box.addEventListener("change", paint);
  };

  if (found.open.length > 0) {
    const list = section(t("dupOpenHead"));
    for (const set of found.open) {
      row(list, set.title || set.url, t("dupCopies", String(set.copies.length)), set.copies.length - 1, (chosen) => chosen.open.push(set));
    }
  }
  if (found.saved.length > 0) {
    const list = section(t("dupSavedHead"));
    for (const entry of found.saved) {
      row(list, entry.name, plural(entry.extra, "dupExtra"), entry.extra, (chosen) => chosen.saved.push(entry));
    }
  }
  if (found.repeats.length > 0) {
    const list = section(t("dupRepeatsHead"));
    for (const entry of found.repeats) {
      row(list, entry.name, entry.when, 1, (chosen) => chosen.repeats.push(entry));
    }
  }

  const cancel = el("button", { class: "btn btn-secondary", text: t("cancelButton"), attrs: { type: "button" } });
  cancel.addEventListener("click", () => parts.dialog.close());
  const ok = el("button", { class: "btn btn-primary", attrs: { type: "button", id: "dup-remove" } });
  ok.addEventListener("click", () => {
    const chosen: DuplicatesChoice = { open: [], saved: [], repeats: [] };
    for (const entry of boxes) if (entry.box.checked) entry.apply(chosen);
    parts.dialog.close();
    if (count(chosen) > 0) remove(chosen);
  });
  if (total > 0) parts.foot.appendChild(cancel);
  parts.foot.appendChild(ok);

  function paint(): void {
    const n = boxes.reduce((sum, entry) => sum + (entry.box.checked ? entry.weight : 0), 0);
    ok.textContent = n > 0 ? plural(n, "dupRemove") : t("dialogDone");
  }
  paint();
  show(parts.dialog);
  (boxes[0]?.box ?? ok).focus();
}

/** What removing these would take away: extra tabs, plus one per repeated session. */
export function count(found: DuplicatesChoice): number {
  return (
    found.open.reduce((sum, set) => sum + set.copies.length - 1, 0) +
    found.saved.reduce((sum, entry) => sum + entry.extra, 0) +
    found.repeats.length
  );
}

/** The close glyph for the dialog's own header button, built once at load. */
export function decorateDialogClose(): void {
  const close = must<HTMLButtonElement>("#sessions-dialog-close");
  if (!close.querySelector("svg")) close.appendChild(stroke("close", 20));
}

