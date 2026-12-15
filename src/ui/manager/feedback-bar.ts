// SPDX-License-Identifier: AGPL-3.0-only
/**
 * One bar at the bottom of the Sessions page, task T-722: the dark selection
 * bar while tabs are chosen, and in the same slot, every action's outcome.
 *
 * One message at a time. Success is green with a check and goes after about
 * 5 seconds, 10 when it offers Undo; neutral is grey with an info glyph and
 * goes after about 6; an error is red with an alert glyph and stays until it
 * is dismissed. A timer pauses while the pointer or focus is on the bar.
 * Never colour alone: the glyph and the words change too.
 *
 * The selection and the message share the slot. A new choice replaces a
 * neutral or success message. An error is never lost to a choice: while tabs
 * are chosen it folds into a "1 problem" chip beside the selection, which opens
 * it again, and when the choice is cleared the error is back in full until it
 * is dismissed, because an error the person has not read is the one thing that
 * must not vanish.
 *
 * The page repaints the bar on every change of the list, so a repaint that
 * finds the slot already showing the same thing touches nothing: focus on Undo
 * stays where it is, and a live region is created once, in `say`, so a screen
 * reader reads each message once rather than on every repaint.
 */
import { el } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { stroke } from "./sessions-icons.js";

export type FeedbackTone = "success" | "error" | "neutral";

export interface Feedback {
  tone: FeedbackTone;
  text: string;
  /** Reverses the action. Offered as Undo. */
  undo?: () => Promise<void>;
  /** Opens the existing report view with the whole story. */
  details?: () => void;
  /** A next step other than Undo, such as Retry. */
  action?: { label: string; run: () => void };
  /**
   * Runs once when the message leaves the slot without Undo being pressed: it
   * timed out, was dismissed, or another message took its place. This is the
   * moment a deferred action becomes final, such as removing a device on
   * Settings, so Undo can be offered for something the server cannot undo.
   */
  settle?: () => void;
}

const SUCCESS_MS = 5_000;
const UNDO_MS = 10_000;
const NEUTRAL_MS = 6_000;

export interface FeedbackBar {
  say(feedback: Feedback): void;
  /** The selection bar's content, or null when nothing is chosen. */
  setSelection(content: HTMLElement | null, changed?: boolean): void;
  /** What is in the slot now, for the page and for the smoke run. */
  showing(): "selection" | FeedbackTone | "none";
  dismiss(): void;
  /** Makes the current message's deferred action final now: the page is being hidden. */
  settle(): void;
}

export function initFeedbackBar(host: HTMLElement): FeedbackBar {
  let message: Feedback | null = null;
  /** The message's nodes, built once in `say`: the live line and its actions. */
  let messageNodes: HTMLElement[] = [];
  /** The folded form of a standing error, shown beside a selection. */
  let chip: HTMLButtonElement | null = null;
  let selection: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let remaining = 0;
  let startedAt = 0;
  let paused = false;
  /** Which came last, the choice or the message: the newer one shows. */
  let messageNewer = false;
  /** A standing error shown in full over a selection, until the choice changes. */
  let errorOpen = false;

  host.addEventListener("pointerenter", () => pause(true));
  host.addEventListener("pointerleave", () => pause(false));
  host.addEventListener("focusin", () => pause(true));
  host.addEventListener("focusout", (event) => {
    if (!host.contains(event.relatedTarget as Node | null)) pause(false);
  });

  function pause(on: boolean): void {
    if (on === paused) return;
    paused = on;
    if (!message || message.tone === "error") return;
    if (on) {
      if (timer) clearTimeout(timer);
      timer = null;
      remaining = Math.max(1_000, remaining - (Date.now() - startedAt));
    } else {
      arm(remaining);
    }
  }

  function arm(ms: number): void {
    if (timer) clearTimeout(timer);
    remaining = ms;
    startedAt = Date.now();
    if (paused) return;
    timer = setTimeout(() => {
      timer = null;
      settleCurrent();
      clearMessage();
      paint();
    }, ms);
  }

  function clearMessage(): void {
    message = null;
    messageNodes = [];
    chip = null;
    messageNewer = false;
    errorOpen = false;
  }

  /** Puts the slot's nodes in place, and touches nothing when they already are. */
  function paint(): void {
    const slot = current();
    host.hidden = slot === "none";
    host.dataset.showing = slot;
    let nodes: HTMLElement[] = [];
    if (slot === "selection" && selection) {
      host.dataset.tone = "selection";
      nodes = message?.tone === "error" && chip ? [selection, chip] : [selection];
    } else if (message) {
      host.dataset.tone = message.tone;
      nodes = messageNodes;
    } else {
      delete host.dataset.tone;
    }
    const children = [...host.children];
    if (children.length === nodes.length && children.every((child, index) => child === nodes[index])) return;
    const hadFocus = host.contains(document.activeElement);
    host.replaceChildren(...nodes);
    // Focus that lived in what just left goes to the first control left, not the page.
    if (hadFocus && !host.contains(document.activeElement)) host.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
  }

  /** The message's nodes, made once: a fresh live region is what a screen reader announces. */
  function build(shown: Feedback): HTMLElement[] {
    const line = el("div", { class: "fb-line" });
    line.setAttribute("role", shown.tone === "error" ? "alert" : "status");
    if (shown.tone !== "error") line.setAttribute("aria-live", "polite");
    const glyph = stroke(shown.tone === "success" ? "check" : shown.tone === "error" ? "alert" : "info", 18);
    glyph.classList.add("fb-icon");
    line.appendChild(glyph);
    line.appendChild(el("span", { class: "fb-text", text: shown.text }));

    const actions = el("div", { class: "fb-actions" });
    if (shown.details) actions.appendChild(button(t("barDetails"), () => shown.details?.()));
    if (shown.action) actions.appendChild(button(shown.action.label, () => shown.action?.run()));
    if (shown.undo) {
      const undo = button(t("undoButton"), () => {
        undo.disabled = true;
        // Undone, so the deferred action it would have made final never runs.
        delete shown.settle;
        void (shown.undo as () => Promise<void>)()
          .then(() => say({ tone: "success", text: t("barUndone") }))
          .catch((error: unknown) => say({ tone: "error", text: error instanceof Error ? error.message : String(error) }));
      });
      undo.classList.add("fb-undo");
      actions.appendChild(undo);
    }
    const close = el("button", { class: "fb-close", attrs: { type: "button", "aria-label": t("barDismiss"), title: t("barDismiss") } });
    close.appendChild(stroke("close", 18));
    close.addEventListener("click", () => dismiss());
    actions.appendChild(close);
    return [line, actions];
  }

  /** "1 problem", beside the selection: no live role, the error was announced when it came. */
  function buildChip(shown: Feedback): HTMLButtonElement {
    const node = el("button", {
      class: "fb-chip",
      attrs: { type: "button", "aria-label": t("barProblemOpen", shown.text), title: shown.text, "data-f": "bar-problem" },
    });
    const glyph = stroke("alert", 16);
    glyph.classList.add("fb-icon");
    node.appendChild(glyph);
    node.appendChild(el("span", { text: t("barProblemChip") }));
    node.addEventListener("click", () => {
      errorOpen = true;
      paint();
      host.querySelector<HTMLElement>(".fb-actions button")?.focus({ preventScroll: true });
    });
    return node;
  }

  function button(label: string, run: () => void): HTMLButtonElement {
    const node = el("button", { class: "fb-btn", text: label, attrs: { type: "button" } });
    node.addEventListener("click", run);
    return node;
  }

  function current(): "selection" | FeedbackTone | "none" {
    if (message?.tone === "error") return selection && !errorOpen ? "selection" : "error";
    if (message && (messageNewer || !selection)) return message.tone;
    return selection ? "selection" : "none";
  }

  /** The current message's deferred action becomes final, once. */
  function settleCurrent(): void {
    const settle = message?.settle;
    if (!settle || !message) return;
    delete message.settle;
    settle();
  }

  function say(feedback: Feedback): void {
    settleCurrent();
    message = feedback;
    messageNodes = build(feedback);
    chip = feedback.tone === "error" ? buildChip(feedback) : null;
    messageNewer = true;
    // A new error shows in full even over a choice, once; the next choice folds it.
    errorOpen = feedback.tone === "error";
    if (timer) clearTimeout(timer);
    timer = null;
    if (feedback.tone !== "error") arm(feedback.tone === "neutral" ? NEUTRAL_MS : feedback.undo ? UNDO_MS : SUCCESS_MS);
    paint();
  }

  function dismiss(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    settleCurrent();
    clearMessage();
    paused = false;
    paint();
  }

  return {
    say,
    setSelection(content: HTMLElement | null, changed = false): void {
      // A new choice takes the slot from a success or a neutral message and
      // folds an error into its chip; the same choice painted again does
      // neither, so an outcome is never hidden by the bar it came from.
      const fresh = content !== null && (selection === null || changed);
      if (fresh && message && message.tone !== "error") {
        if (timer) clearTimeout(timer);
        timer = null;
        settleCurrent();
        clearMessage();
      }
      if (fresh) {
        messageNewer = false;
        errorOpen = false;
      }
      // The same selection, painted again, keeps the nodes in place and with them focus.
      if (!(content && selection && content.isEqualNode(selection))) selection = content;
      paint();
    },
    showing: current,
    dismiss,
    settle: settleCurrent,
  };
}
