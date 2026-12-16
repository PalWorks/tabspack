// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Support page, tasks T-710, T-715 and T-725 (ADR-061), rebuilt by lane 4
 * of the Sessions redesign.
 *
 * On the left, a form: a subject, a message with a counter, a required email,
 * up to three screenshots or a recording, and whether to include the version
 * and browser details. On the right, a smaller card asking for a review.
 *
 * Everything about sending is `sendSupport` in `core/relay.ts`: it checks the
 * draft, asks for the relay's origin, posts the message with its files, and
 * falls back to the mail client and then the clipboard. It is called directly
 * inside the click on Send, with nothing awaited before it, because Chromium
 * honours a permission request only inside the gesture that caused it. That is
 * why every attached file is read when it is attached, not when Send is pressed.
 *
 * A file's type is decided by its first bytes (`checkAttachments` on the first
 * `SNIFF_BYTES`), never by its name, as soon as it is attached, so a refusal is
 * said next to the drop zone rather than after a send. The relay decides again
 * on its own. What was typed is never cleared by an error; only a message that
 * was actually sent clears the form, so the same report cannot go twice.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { track } from "../../core/analytics.js";
import {
  ATTACHMENT_LIMITS,
  SNIFF_BYTES,
  checkAttachments,
  type AttachmentCheck,
  type AttachmentKind,
  type AttachmentRefusal,
} from "../../core/attachments.js";
import { reviewUrl } from "../../core/rating.js";
import { sendSupport, supportDraftOf, type SupportRequest, type SupportResult } from "../../core/relay.js";
import {
  SUBJECT_MAX,
  SUPPORT_ADDRESS,
  diagnosticLines,
  draftProblems,
  type SupportContext,
  type SupportProblem,
} from "../../core/support.js";
import { el, must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import type { FeedbackBar } from "./feedback-bar.js";
import { stroke } from "./sessions-icons.js";

/**
 * The longest message the box takes. The relay keeps 8,000 characters of body,
 * which this leaves room in for the reply address and the details.
 */
const MESSAGE_MAX = 4000;

const MB = 1024 * 1024;

/** A file the form holds: accepted by its first bytes, and read whole. */
interface Attached {
  name: string;
  size: number;
  kind: AttachmentKind;
  bytes: Uint8Array;
  /** An object URL for the thumbnail, images only. */
  url: string | null;
}

export function initSupportPanel(adapter: BrowserAdapter, bar: FeedbackBar): void {
  const ui = {
    form: must<HTMLFormElement>("#support-form"),
    subject: must<HTMLInputElement>("#support-subject"),
    subjectError: must<HTMLSpanElement>("#support-subject-error"),
    message: must<HTMLTextAreaElement>("#support-message"),
    count: must<HTMLSpanElement>("#support-count"),
    messageError: must<HTMLSpanElement>("#support-message-error"),
    email: must<HTMLInputElement>("#support-email"),
    emailError: must<HTMLSpanElement>("#support-email-error"),
    drop: must<HTMLDivElement>("#support-drop"),
    dropHint: must<HTMLSpanElement>("#support-drop-hint"),
    attach: must<HTMLButtonElement>("#support-attach"),
    picker: must<HTMLInputElement>("#support-files"),
    files: must<HTMLUListElement>("#support-file-list"),
    filesError: must<HTMLSpanElement>("#support-files-error"),
    include: must<HTMLInputElement>("#support-include"),
    diagnostics: must<HTMLPreElement>("#support-diagnostics"),
    send: must<HTMLButtonElement>("#support-send"),
    stars: must<HTMLButtonElement>("#rate-stars"),
    rate: must<HTMLButtonElement>("#rate-button"),
    rateCard: must<HTMLElement>("#rate-card"),
  };

  const attached: Attached[] = [];
  /** Files still being read. Send waits for none of them, so it says so instead. */
  let reading = 0;
  let busy = false;
  /** Fields whose error is showing: they are checked again as they are typed in. */
  const flagged = new Set<SupportProblem>();

  ui.subject.maxLength = SUBJECT_MAX;
  ui.message.maxLength = MESSAGE_MAX;
  ui.dropHint.textContent = t(
    "supportDropHint",
    String(ATTACHMENT_LIMITS.imageBytes / MB),
    String(ATTACHMENT_LIMITS.videoBytes / MB),
    String(ATTACHMENT_LIMITS.maxFiles),
  );
  paintCount();
  void fillDiagnostics();
  void wireReview();

  ui.message.addEventListener("input", () => {
    paintCount();
    recheck();
  });
  ui.subject.addEventListener("input", recheck);
  ui.email.addEventListener("input", recheck);
  ui.include.addEventListener("change", () => {
    ui.diagnostics.dataset.off = ui.include.checked ? "false" : "true";
  });

  ui.attach.addEventListener("click", () => ui.picker.click());
  ui.picker.addEventListener("change", () => {
    const list = [...(ui.picker.files ?? [])];
    ui.picker.value = "";
    void add(list);
  });
  for (const type of ["dragenter", "dragover"]) {
    ui.drop.addEventListener(type, (event) => {
      event.preventDefault();
      ui.drop.classList.add("over");
    });
  }
  ui.drop.addEventListener("dragleave", (event) => {
    if (!ui.drop.contains(event.relatedTarget as Node | null)) ui.drop.classList.remove("over");
  });
  ui.drop.addEventListener("drop", (event) => {
    event.preventDefault();
    ui.drop.classList.remove("over");
    void add([...(event.dataTransfer?.files ?? [])]);
  });

  ui.form.addEventListener("submit", (event) => {
    event.preventDefault();
    send();
  });

  /* Sending --------------------------------------------------------------------------- */

  function request(): SupportRequest {
    return {
      subject: ui.subject.value,
      message: ui.message.value,
      email: ui.email.value,
      includeDiagnostics: ui.include.checked,
      attachments: attached.map((file) => ({ name: file.name, bytes: file.bytes })),
    };
  }

  /** Called inside the click: `sendSupport` asks for the origin before its first await. */
  function send(): void {
    if (busy) return;
    if (reading > 0) {
      showError(ui.filesError, null, t("supportStillReading"));
      return;
    }
    const pending = sendSupport(adapter, request());
    busy = true;
    ui.send.style.minWidth = `${ui.send.offsetWidth}px`;
    ui.send.disabled = true;
    ui.send.setAttribute("aria-busy", "true");
    ui.send.textContent = t("supportSending");
    void pending
      .then(outcome, (error: unknown) => {
        bar.say({ tone: "error", text: error instanceof Error ? error.message : t("supportFailedRetry", SUPPORT_ADDRESS) });
      })
      .finally(() => {
        busy = false;
        ui.send.disabled = false;
        ui.send.removeAttribute("aria-busy");
        ui.send.textContent = t("supportSend");
        ui.send.style.minWidth = "";
      });
  }

  function outcome(result: SupportResult): void {
    switch (result.outcome) {
      case "invalid":
        showProblems(result.problems, result.attachments);
        return;
      case "sent":
        void track(adapter, "support_sent", { route: "relay" });
        bar.say({ tone: "success", text: t("supportSentReply", ui.email.value.trim()) });
        clearSent();
        return;
      case "mail_client":
        void track(adapter, "support_sent", { route: "mail_client" });
        bar.say({ tone: "neutral", text: joinSentences(why(result.why), t("supportHandedOff", SUPPORT_ADDRESS), leftOut(result.attachmentsLeftOut)) });
        return;
      case "clipboard":
        void track(adapter, "support_sent", { route: "clipboard" });
        bar.say({
          tone: "neutral",
          text: joinSentences(
            why(result.why),
            t(result.because === "too_long" ? "supportTooLong" : "supportNoMailApp"),
            t("supportCopied", SUPPORT_ADDRESS),
            leftOut(result.attachmentsLeftOut),
          ),
        });
        return;
      case "failed":
        void track(adapter, "error_shown", { code: "support_failed" });
        bar.say({
          tone: "error",
          text: t("supportFailedRetry", SUPPORT_ADDRESS),
          // A click on Retry is a fresh gesture, so the origin can be asked for again.
          action: { label: t("barRetry"), run: () => send() },
        });
        return;
    }
  }

  /** Why the message went another way, or nothing when the relay was not the problem. */
  function why(reason: "denied" | "busy" | "refused" | "unreachable"): string {
    if (reason === "denied") return t("supportRelayDeniedShort");
    if (reason === "busy") return t("supportRelayBusyShort");
    return t("supportRelayFailedShort");
  }

  function leftOut(count: number): string {
    return count > 0 ? t("supportAttachmentsLeftOut") : "";
  }

  function joinSentences(...parts: string[]): string {
    return parts.filter(Boolean).join(" ");
  }

  /** Sent, so the same report cannot go twice. The email stays: it is the same person. */
  function clearSent(): void {
    ui.subject.value = "";
    ui.message.value = "";
    for (const file of attached) if (file.url) URL.revokeObjectURL(file.url);
    attached.length = 0;
    flagged.clear();
    paintFiles();
    paintCount();
    for (const [node, field] of fieldErrors()) showError(node, field, null);
    showError(ui.filesError, null, null);
  }

  /* Inline errors --------------------------------------------------------------------- */

  function fieldErrors(): [HTMLSpanElement, HTMLInputElement | HTMLTextAreaElement][] {
    return [
      [ui.subjectError, ui.subject],
      [ui.messageError, ui.message],
      [ui.emailError, ui.email],
    ];
  }

  function problemText(problem: SupportProblem): string {
    switch (problem) {
      case "subject":
        return t("supportSubjectMissing");
      case "message":
        return t("supportMessageShort");
      case "email":
        return ui.email.value.trim() === "" ? t("supportEmailMissing") : t("supportEmailBad");
      default:
        return "";
    }
  }

  function showProblems(problems: SupportProblem[], checks: AttachmentCheck[]): void {
    flagged.clear();
    for (const problem of problems) flagged.add(problem);
    showError(ui.subjectError, ui.subject, problems.includes("subject") ? problemText("subject") : null);
    showError(ui.messageError, ui.message, problems.includes("message") ? problemText("message") : null);
    showError(ui.emailError, ui.email, problems.includes("email") ? problemText("email") : null);
    const refused = checks.filter((check): check is Extract<AttachmentCheck, { ok: false }> => !check.ok);
    showError(ui.filesError, null, refused.length > 0 ? refused.map((check) => refusalText(check.name, check.reason)).join(" ") : null);
    const first = problems[0];
    if (first === "subject") ui.subject.focus();
    else if (first === "message") ui.message.focus();
    else if (first === "email") ui.email.focus();
    else if (first === "attachments") ui.attach.focus();
  }

  /** A field already marked wrong clears the moment it is right. */
  function recheck(): void {
    if (flagged.size === 0) return;
    const now = new Set(draftProblems(supportDraftOf(request())));
    for (const [problem, node, field] of [
      ["subject", ui.subjectError, ui.subject],
      ["message", ui.messageError, ui.message],
      ["email", ui.emailError, ui.email],
    ] as const) {
      if (!flagged.has(problem)) continue;
      if (now.has(problem)) showError(node, field, problemText(problem));
      else {
        flagged.delete(problem);
        showError(node, field, null);
      }
    }
  }

  function showError(node: HTMLElement, field: HTMLInputElement | HTMLTextAreaElement | null, text: string | null): void {
    node.textContent = text ?? "";
    node.hidden = text === null;
    field?.setAttribute("aria-invalid", text === null ? "false" : "true");
  }

  function paintCount(): void {
    ui.count.textContent = t("supportCount", String(ui.message.value.length), String(MESSAGE_MAX));
  }

  /* Attachments ----------------------------------------------------------------------- */

  /**
   * Each new file is judged by its first bytes together with the ones already
   * attached, so the limit on count and on total size is the same one
   * `sendSupport` applies. Accepted files are then read whole.
   */
  async function add(list: File[]): Promise<void> {
    if (list.length === 0) return;
    showError(ui.filesError, null, null);
    reading += list.length;
    try {
      const heads = await Promise.all(list.map(async (file) => new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())));
      const checks = checkAttachments([
        ...attached.map((file) => ({ name: file.name, size: file.size, head: file.bytes.subarray(0, SNIFF_BYTES) })),
        ...list.map((file, index) => ({ name: file.name, size: file.size, head: heads[index] as Uint8Array })),
      ]).slice(attached.length);
      const problems: string[] = [];
      for (const [index, check] of checks.entries()) {
        const file = list[index] as File;
        if (!check.ok) {
          problems.push(refusalText(file.name, check.reason));
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        attached.push({
          name: file.name,
          size: file.size,
          kind: check.kind,
          bytes,
          url: check.kind === "image" ? URL.createObjectURL(new Blob([bytes], { type: check.mime })) : null,
        });
      }
      paintFiles();
      if (problems.length > 0) showError(ui.filesError, null, problems.join(" "));
      if (flagged.has("attachments") && problems.length === 0) flagged.delete("attachments");
    } catch {
      showError(ui.filesError, null, t("supportFileUnreadable"));
    } finally {
      reading -= list.length;
    }
  }

  function refusalText(name: string, reason: AttachmentRefusal): string {
    switch (reason) {
      case "type":
        return t("supportFileType", name);
      case "too_large":
        return t("supportFileTooLarge", name, String(ATTACHMENT_LIMITS.imageBytes / MB), String(ATTACHMENT_LIMITS.videoBytes / MB));
      case "too_many":
        return t("supportFileTooMany", String(ATTACHMENT_LIMITS.maxFiles));
      case "total_too_large":
        return t("supportFileTotal", name, String(ATTACHMENT_LIMITS.totalBytes / MB));
    }
  }

  function paintFiles(): void {
    const items = attached.map((file, index) => {
      const item = el("li", { class: "file" });
      if (file.url) {
        const image = el("img", { class: "file-thumb", attrs: { alt: "", src: file.url } });
        item.appendChild(image);
      } else {
        const video = el("span", { class: "file-thumb file-video", attrs: { "aria-hidden": "true" } });
        video.appendChild(stroke("play", 18));
        item.appendChild(video);
      }
      const words = el("span", { class: "file-words" });
      words.appendChild(el("span", { class: "file-name", text: file.name, attrs: { title: file.name } }));
      words.appendChild(el("span", { class: "file-size", text: size(file.size) }));
      item.appendChild(words);
      const remove = el("button", {
        class: "ib",
        attrs: { type: "button", "aria-label": t("supportFileRemove", file.name), title: t("supportFileRemoveTip") },
      });
      remove.appendChild(stroke("bin", 18));
      remove.addEventListener("click", () => {
        const [gone] = attached.splice(index, 1);
        if (gone?.url) URL.revokeObjectURL(gone.url);
        showError(ui.filesError, null, null);
        paintFiles();
        // Focus stays in the list, or returns to Attach when the list is empty.
        const left = ui.files.querySelectorAll<HTMLButtonElement>("button");
        (left[Math.min(index, left.length - 1)] ?? ui.attach).focus();
      });
      item.appendChild(remove);
      return item;
    });
    ui.files.replaceChildren(...items);
    ui.files.hidden = items.length === 0;
    ui.attach.disabled = attached.length >= ATTACHMENT_LIMITS.maxFiles;
  }

  function size(bytes: number): string {
    if (bytes < MB) return t("sizeKb", String(Math.max(1, Math.round(bytes / 1024))));
    return t("sizeMb", (bytes / MB).toFixed(1));
  }

  /* The details, shown before they go anywhere: ADR-035 -------------------------------- */

  async function fillDiagnostics(): Promise<void> {
    const [platform, tabGroups] = await Promise.all([
      adapter.platform().catch(() => null),
      adapter.hasPermissions(["tabGroups"]).catch(() => false),
    ]);
    const context: SupportContext = {
      extensionVersion: platform?.extensionVersion ?? "",
      browser: platform?.browser ?? "",
      browserVersion: platform?.browserVersion ?? "",
      os: platform?.os ?? "",
      tabGroups,
      // Always on since ADR-058, and `sendSupport` says so in the same words.
      recoverSuspended: true,
      unloadRestored: true,
    };
    ui.diagnostics.textContent = diagnosticLines(context).join("\n");
    ui.diagnostics.dataset.off = ui.include.checked ? "false" : "true";
  }

  /* The review card -------------------------------------------------------------------- */

  async function wireReview(): Promise<void> {
    /*
     * Each browser's own listing where one exists, so Firefox sends people to
     * AMO. A browser with none of its own, Edge for now, installs from the
     * Chrome Web Store, so its reviews go there.
     */
    const browser = (await adapter.platform().catch(() => null))?.browser ?? "";
    const own = reviewUrl(browser);
    const url = own ?? reviewUrl("chrome");
    if (url === null) {
      ui.rateCard.hidden = true;
      return;
    }
    if (own !== null && /firefox/i.test(browser)) ui.rate.textContent = t("rateButtonFirefox");
    const open = (): void => void adapter.openExternal(url).catch(() => undefined);
    ui.stars.addEventListener("click", open);
    ui.rate.addEventListener("click", open);
  }
}
