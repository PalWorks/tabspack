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
 * neutral or success message, never an error until it is dismissed, because
 * an error the person has not read is the one thing that must not vanish.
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
  let selection: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let remaining = 0;
  let startedAt = 0;
  let paused = false;
  /** Which came last, the choice or the message: the newer one shows (errors aside). */
  let messageNewer = false;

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
      message = null;
      messageNewer = false;
      paint();
    }, ms);
  }

  function paint(): void {
    host.replaceChildren();
    const slot = current();
    host.hidden = slot === "none";
    host.dataset.showing = slot;
    if (slot === "selection" && selection) {
      host.dataset.tone = "selection";
      host.appendChild(selection);
      return;
    }
    if (!message) {
      delete host.dataset.tone;
      return;
    }
    host.dataset.tone = message.tone;
    // A fresh node each time, so a screen reader announces it: changing the
    // role of a live region in place is not reliably read out.
    const line = el("div", { class: "fb-line" });
    line.setAttribute("role", message.tone === "error" ? "alert" : "status");
    if (message.tone !== "error") line.setAttribute("aria-live", "polite");
    const glyph = stroke(message.tone === "success" ? "check" : message.tone === "error" ? "alert" : "info", 18);
    glyph.classList.add("fb-icon");
    line.appendChild(glyph);
    line.appendChild(el("span", { class: "fb-text", text: message.text }));
    host.appendChild(line);

    const actions = el("div", { class: "fb-actions" });
    const shown = message;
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
    host.appendChild(actions);
  }

  function button(label: string, run: () => void): HTMLButtonElement {
    const node = el("button", { class: "fb-btn", text: label, attrs: { type: "button" } });
    node.addEventListener("click", run);
    return node;
  }

  function current(): "selection" | FeedbackTone | "none" {
    if (message?.tone === "error") return "error";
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
    messageNewer = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (feedback.tone !== "error") arm(feedback.tone === "neutral" ? NEUTRAL_MS : feedback.undo ? UNDO_MS : SUCCESS_MS);
    paint();
  }

  function dismiss(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    settleCurrent();
    message = null;
    paused = false;
    paint();
  }

  return {
    say,
    setSelection(content: HTMLElement | null, changed = false): void {
      // A new choice takes the slot from a success or a neutral message; the
      // same choice painted again does not, so an outcome is never hidden by
      // the bar it came from.
      const fresh = content !== null && (selection === null || changed);
      if (fresh && message && message.tone !== "error") {
        if (timer) clearTimeout(timer);
        timer = null;
        settleCurrent();
        message = null;
      }
      if (fresh) messageNewer = false;
      selection = content;
      paint();
    },
    showing: current,
    dismiss,
    settle: settleCurrent,
  };
}
