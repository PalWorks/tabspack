// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sync on the Settings page, tasks T-719, T-720 and T-724, rebuilt by lane 4
 * of the Sessions redesign (ADR-056, ADR-059).
 *
 * One switch. Off and pressed, it opens the sign in where it is, in two lines
 * (T-727): an email and "Email me a code", then in the same place a 6 digit
 * box that signs in on the sixth digit, with Send again and Change email
 * under it. Then the first device makes the key by itself and every
 * later one shows a two digit number and waits to be approved on a device that
 * already syncs (ADR-053). On, it is the list of devices, grouped by computer:
 * each computer with its icon and name, each browser profile beneath it with
 * its browser, profile name and when it last synced. This browser's computer
 * and profile can be renamed here through `setDeviceNames`; every other
 * browser profile has a bin. Above the list, a banner for each browser waiting
 * to join.
 *
 * Removing a device and turning sync off cannot be taken back by the server,
 * so both are deferred: the row goes at once with Undo in the bar, and the
 * request is made when the message leaves without Undo being pressed, or when
 * the page is hidden. Undo is honest because nothing has happened yet.
 *
 * The sync host is asked for inside the click on "Email me a code", with
 * nothing awaited before it, because Chromium honours a permission request only
 * inside the gesture that caused it.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { syncErrorCode, track } from "../../core/analytics.js";
import {
  approveJoinRequest,
  codeLooksUsable,
  denyJoinRequest,
  emailLooksUsable,
  listJoinRequests,
  pollJoin,
  refreshDevices,
  removeDevice,
  requestCode,
  requestResetCode,
  runSync,
  rejoin,
  setUpKey,
  signOut,
  startFresh,
  syncStatus,
  verifyCode,
  osName,
  type KeyStep,
  type PendingJoin,
  type SyncStatus,
} from "../../core/sync/engine.js";
import { randomId } from "../../core/sync/crypto.js";
import { deviceNames, labelComputer, labelProfile, setDeviceNames } from "../../core/sync/names.js";
import { loadCache, type CachedDevice, type SyncCache } from "../../core/sync/state.js";
import { SYNC_DATA_COLLECTION, SYNC_PERMISSION, createTransport } from "../../core/sync/transport.js";
import { el, must } from "../shared/dom.js";
import { clearReport, renderError, renderNote, renderSuccess } from "../shared/report-view.js";
import { ago, errorText, joinWords, renderJoinRequests, wireCodeInput } from "../shared/sync-view.js";
import { plural, t } from "../shared/i18n.js";
import type { FeedbackBar } from "./feedback-bar.js";
import { groupByComputer } from "./sessions-model.js";
import { browserMark, computerIcon, stroke } from "./sessions-icons.js";

export interface SyncPanel {
  /** Paints sync again: the Settings page was shown, or the Sessions page changed something. */
  render(): Promise<void>;
  /** "Turn on sync" from Sessions or the popup: the sign in, open, with the email field focused. */
  turnOn(): void;
}

export interface SyncHooks {
  /** Something the Sessions page shows changed: devices, names, signed in or out. */
  changed(): void;
  /** The key just arrived, or the page opened with names never asked: show the naming card. */
  askNames(): void;
}

type Step = "email" | "code" | "join";

/** How often a waiting browser asks whether it was approved, while the page shows. */
const POLL_MS = 3000;

/** A browser profile in the list: this one from its own state, the others from the cache. */
interface ProfileRow {
  deviceId: string;
  self: boolean;
  computer: string;
  profile: string;
  browser: string;
  os: string;
  syncedAt: number | null;
  read: CachedDevice["read"];
}

export function initSyncPanel(adapter: BrowserAdapter, bar: FeedbackBar, hooks: SyncHooks): SyncPanel {
  const ui = {
    toggle: must<HTMLButtonElement>("#sync-switch"),
    line: must<HTMLSpanElement>("#sync-line"),
    flow: must<HTMLDivElement>("#sync-flow"),
    emailForm: must<HTMLFormElement>("#sync-email-form"),
    email: must<HTMLInputElement>("#sync-email"),
    emailSend: must<HTMLButtonElement>("#sync-email-send"),
    emailSendLabel: must<HTMLSpanElement>("#sync-email-send-label"),
    emailError: must<HTMLParagraphElement>("#sync-email-error"),
    codeForm: must<HTMLFormElement>("#sync-code-form"),
    codeSent: must<HTMLParagraphElement>("#sync-code-sent"),
    codeError: must<HTMLParagraphElement>("#sync-code-error"),
    code: must<HTMLInputElement>("#sync-code"),
    codeResend: must<HTMLButtonElement>("#sync-code-resend"),
    codeBack: must<HTMLButtonElement>("#sync-code-back"),
    join: must<HTMLDivElement>("#sync-join"),
    joinTitle: must<HTMLHeadingElement>("#sync-join-title"),
    joinLead: must<HTMLParagraphElement>("#sync-join-lead"),
    joinNumber: must<HTMLParagraphElement>("#sync-join-number"),
    joinStatus: must<HTMLParagraphElement>("#sync-join-status"),
    joinStatusText: must<HTMLSpanElement>("#sync-join-status-text"),
    joinRetry: must<HTMLButtonElement>("#sync-join-retry"),
    fresh: must<HTMLDetailsElement>("#sync-fresh"),
    freshCodeRow: must<HTMLDivElement>("#sync-fresh-code-row"),
    freshCode: must<HTMLInputElement>("#sync-fresh-code"),
    freshStart: must<HTMLButtonElement>("#sync-fresh-start"),
    signinReport: must<HTMLDivElement>("#sync-signin-report"),

    requests: must<HTMLDivElement>("#sync-requests"),
    report: must<HTMLDivElement>("#sync-report"),
    fix: must<HTMLButtonElement>("#sync-fix"),
    list: must<HTMLUListElement>("#sync-device-list"),

    account: must<HTMLDetailsElement>("#sync-reset"),
    resetSend: must<HTMLButtonElement>("#sync-reset-send"),
    resetCode: must<HTMLInputElement>("#sync-reset-code"),
    resetConfirm: must<HTMLButtonElement>("#sync-reset-confirm"),
    accountReport: must<HTMLDivElement>("#sync-account-report"),
  };

  const transport = createTransport();
  /** The sign in in progress. Held in the page, because nothing about it is worth keeping. */
  let pendingEmail = "";
  let pendingDevice = "";
  /** The switch was pressed while signed out: the sign in shows. */
  let signingIn = false;
  let busy = false;
  let poller: ReturnType<typeof setInterval> | null = null;
  let status: SyncStatus | null = null;
  let cache: SyncCache | null = null;
  let self: { computer: string; profile: string; confirmed: boolean } | null = null;
  let browser = "";
  let os = "";
  /** Removals and a sign out waiting for their Undo to run out. */
  const removing = new Set<string>();
  let leaving = false;
  /** Which name is being edited in place. */
  let editing: "computer" | "profile" | null = null;
  /** The list is fetched once per showing, not on every paint. */
  let fetching: Promise<void> | null = null;

  /* The switch ----------------------------------------------------------------------- */

  ui.toggle.addEventListener("click", () => {
    if (busy) return;
    if (!status || status.kind === "signed_out") {
      if (signingIn) {
        signingIn = false;
        pendingEmail = "";
        pendingDevice = "";
        clearReport(ui.signinReport);
        paint();
        return;
      }
      turnOn();
      return;
    }
    if (leaving) return;
    turnOff();
  });

  function turnOn(): void {
    if (status && status.kind !== "signed_out") return;
    signingIn = true;
    paint();
    if (!ui.emailForm.hidden) ui.email.focus();
  }

  /** Sign out, deferred until the Undo in the bar runs out. */
  function turnOff(): void {
    leaving = true;
    paint();
    bar.say({
      tone: "success",
      text: t("syncOffPending"),
      undo: async () => {
        leaving = false;
        paint();
      },
      settle: () => void leave(),
    });
  }

  async function leave(): Promise<void> {
    if (!leaving) return;
    const result = await signOut(adapter, transport);
    leaving = false;
    if (!result.ok) {
      bar.say({ tone: "error", text: result.error.code === "offline" ? t("syncErrSignOutOffline") : errorText(result.error) });
      await render();
      return;
    }
    cache = null;
    ui.email.value = "";
    hooks.changed();
    await render();
  }

  /* Sign in ------------------------------------------------------------------------ */

  // A mistake is said next to the field once the person asks to send, and
  // goes away as soon as they type again.
  ui.email.addEventListener("input", () => fieldError(ui.email, ui.emailError, null));
  ui.emailForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) return;
    if (!emailLooksUsable(ui.email.value)) {
      fieldError(ui.email, ui.emailError, t("syncErrEmailShape"));
      ui.email.focus();
      return;
    }
    // First, synchronously, inside the click: see the header.
    const permitted = adapter.requestOrigins([SYNC_PERMISSION], SYNC_DATA_COLLECTION).catch(() => false);
    void sendCode(permitted);
  });

  // No Sign in button: the sixth digit signs in.
  const codeField = wireCodeInput(
    ui.code,
    () => fieldError(ui.code, ui.codeError, null),
    () => {
      if (!busy) void checkCode();
    },
  );
  ui.codeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !codeLooksUsable(ui.code.value)) return;
    void checkCode();
  });
  ui.codeResend.addEventListener("click", () => {
    const permitted = adapter.requestOrigins([SYNC_PERMISSION], SYNC_DATA_COLLECTION).catch(() => false);
    void sendCode(permitted, true);
  });
  ui.codeBack.addEventListener("click", () => {
    if (busy) return;
    clearReport(ui.signinReport);
    pendingEmail = "";
    pendingDevice = "";
    showStep("email");
    ui.email.focus();
  });

  ui.joinRetry.addEventListener("click", () => {
    void working(ui.joinRetry, async () => {
      clearReport(ui.signinReport);
      paintKeyStep(await rejoin(adapter, transport));
    });
  });
  const freshField = wireCodeInput(
    ui.freshCode,
    () => undefined,
    () => undefined,
  );
  ui.freshStart.addEventListener("click", () => void beginFresh());

  /* Signed in ----------------------------------------------------------------------- */

  ui.fix.addEventListener("click", () => {
    // Asked for in the click, as at sign in.
    const permitted = adapter.requestOrigins([SYNC_PERMISSION], SYNC_DATA_COLLECTION).catch(() => false);
    void (async () => {
      if (!(await permitted)) {
        renderError(ui.report, t("syncErrPermission"));
        return;
      }
      await render();
    })();
  });

  ui.resetSend.addEventListener("click", () => void sendResetCode());
  const resetField = wireCodeInput(
    ui.resetCode,
    (ready) => (ui.resetConfirm.disabled = busy || !ready),
    () => ui.resetConfirm.focus(),
  );
  ui.resetConfirm.addEventListener("click", () => void reset());

  // Coming back from the email app is when a new code, a join request or a changed device matters.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      // A deferred removal or sign out becomes final when the page goes away.
      bar.settle();
      return;
    }
    void render();
  });

  void start();

  async function start(): Promise<void> {
    const platform = await adapter.platform().catch(() => null);
    browser = platform?.browser ?? "";
    os = platform ? osName(platform.os) : "";
    await render();
  }

  /** Paints whichever state sync is in, from storage, then fetches what it needs. */
  async function render(): Promise<void> {
    status = await syncStatus(adapter);
    if (status.kind !== "needs_key") stopPolling();
    if (status.kind !== "signed_out") signingIn = false;
    cache = status.kind === "signed_out" ? null : await loadCache(adapter);
    self = status.kind === "signed_out" ? null : await deviceNames(adapter);
    paint();
    if (status.kind === "needs_key") {
      showStep("join");
      paintWaiting(status.reason === "key_mismatch", t("syncJoinPreparing"));
      paintKeyStep(await setUpKey(adapter, transport));
      return;
    }
    if (status.kind === "ready") {
      // After the list is fetched, so the card can offer the computers the other devices are on.
      await refresh();
      if (self && !self.confirmed) hooks.askNames();
    }
  }

  /** Lays the section out for the state it is in. Fetches nothing. */
  function paint(): void {
    const kind = status?.kind ?? "signed_out";
    const on = (kind !== "signed_out" && !leaving) || signingIn;
    ui.toggle.setAttribute("aria-checked", on ? "true" : "false");
    ui.line.textContent =
      kind === "signed_out" || leaving
        ? t(signingIn ? "syncLineSigningIn" : "syncLineOff")
        : kind === "needs_key"
          ? t("syncLineJoining")
          : t("syncLineOn", status && status.kind !== "signed_out" ? status.state.email : "");

    ui.flow.hidden = !(signingIn || (kind === "needs_key" && !leaving));
    if (signingIn && !busy) {
      showStep(pendingEmail && pendingDevice ? "code" : "email");
      if (status?.kind === "signed_out" && status.reason === "unauthorized") renderNote(ui.signinReport, t("syncErrUnauthorized"));
    }
    if (status?.kind === "signed_out" && !ui.email.value) ui.email.value = status.email;

    const listed = kind === "ready" && !leaving;
    ui.list.hidden = !listed;
    ui.account.hidden = !listed;
    ui.fix.hidden = kind !== "no_permission" || leaving;
    if (kind === "no_permission" && !leaving) renderError(ui.report, t("syncErrNoPermission"));
    else if (!listed) clearReport(ui.report);
    if (!listed) renderJoinRequests(ui.requests, [], () => undefined);
    if (listed) paintList();
    else ui.list.replaceChildren();
  }

  /* Getting the key: made here, or approved on another device ------------------------ */

  function paintWaiting(again: boolean, words: string): void {
    const shown = joinWords(again);
    ui.joinTitle.textContent = shown.title;
    ui.joinLead.textContent = shown.lead;
    ui.joinNumber.textContent = "";
    ui.joinNumber.hidden = true;
    ui.joinStatus.hidden = false;
    ui.joinStatus.dataset.state = "busy";
    ui.joinStatusText.textContent = words;
    ui.joinRetry.hidden = true;
  }

  function paintKeyStep(step: KeyStep): void {
    if (step.kind === "ready") {
      stopPolling();
      void finishKey(step.created);
      return;
    }
    if (step.kind === "error") {
      stopPolling();
      renderError(ui.signinReport, errorText(step.error));
      ui.joinStatus.hidden = true;
      ui.joinRetry.hidden = false;
      if (step.error.code === "unauthorized") void render();
      return;
    }
    showStep("join");
    const words = joinWords(step.kind === "rejoin" ? true : step.again);
    ui.joinTitle.textContent = words.title;
    ui.joinLead.textContent = words.lead;
    ui.joinRetry.textContent = t(step.kind === "rejoin" ? "syncJoinAskToJoin" : "syncJoinRetry");
    if (step.kind === "rejoin") {
      // Started fresh elsewhere: nothing is asked until the person presses the button.
      stopPolling();
      ui.joinLead.textContent = t("syncJoinRejoinLead");
      ui.joinNumber.hidden = true;
      ui.joinStatus.hidden = true;
      ui.joinRetry.hidden = false;
      return;
    }
    if (step.kind === "denied") {
      stopPolling();
      ui.joinNumber.hidden = true;
      ui.joinStatus.hidden = true;
      ui.joinRetry.hidden = false;
      renderError(ui.signinReport, t("syncJoinDenied"));
      return;
    }
    ui.joinNumber.hidden = false;
    ui.joinNumber.textContent = step.number;
    ui.joinNumber.setAttribute("aria-label", t("syncJoinNumberLabel", step.number));
    ui.joinStatus.hidden = false;
    ui.joinStatus.dataset.state = "waiting";
    ui.joinStatusText.textContent = t("syncJoinWaiting");
    ui.joinRetry.hidden = true;
    startPolling();
  }

  function startPolling(): void {
    if (poller) return;
    poller = setInterval(() => {
      if (document.visibilityState !== "visible" || busy) return;
      void pollJoin(adapter, transport).then(paintKeyStep);
    }, POLL_MS);
  }

  function stopPolling(): void {
    if (poller) clearInterval(poller);
    poller = null;
  }

  /** The key is here: send this browser's tabs at once, show the list, and ask for names. */
  async function finishKey(created: boolean): Promise<void> {
    clearReport(ui.signinReport);
    await runSync(adapter, transport).catch(() => undefined);
    bar.say({ tone: "success", text: t(created ? "syncDoneCreatedLead" : "syncDoneJoinedLead") });
    hooks.changed();
    await render();
  }

  async function beginFresh(): Promise<void> {
    const code = ui.freshCodeRow.hidden ? null : ui.freshCode.value;
    if (code !== null && !codeLooksUsable(code)) {
      ui.freshCode.focus();
      return;
    }
    await working(ui.freshStart, async () => {
      clearReport(ui.signinReport);
      stopPolling();
      const result = await startFresh(adapter, transport, code);
      if (!result.ok) {
        if (result.error.code === "reauth_required") {
          const sent = await requestResetCode(adapter, transport);
          ui.freshCodeRow.hidden = false;
          renderNote(ui.signinReport, sent.ok ? t("syncFreshNeedsCode") : errorText(sent.error));
          ui.freshCode.focus();
          return;
        }
        renderError(ui.signinReport, errorText(result.error));
        if (result.error.code === "unauthorized") await render();
        else startPolling();
        return;
      }
      freshField.clear();
      ui.freshCodeRow.hidden = true;
      ui.fresh.open = false;
      await finishKey(true);
    });
  }

  /**
   * The two lines of the sign in share one place: the email form, then the
   * code form in its stead. Neither carries a step count any more (T-727).
   */
  function showStep(step: Step): void {
    const wasCode = !ui.codeForm.hidden;
    ui.emailForm.hidden = step !== "email";
    ui.codeForm.hidden = step !== "code";
    ui.join.hidden = step !== "join";
    if (step === "code" && !wasCode) {
      ui.codeSent.textContent = t("syncCodeSentTo", pendingEmail);
      fieldError(ui.code, ui.codeError, null);
    }
  }

  /** An inline error under its field, tied to it for a screen reader; null clears it. */
  function fieldError(input: HTMLInputElement, holder: HTMLParagraphElement, text: string | null): void {
    holder.textContent = text ?? "";
    holder.hidden = text === null;
    if (text === null) input.removeAttribute("aria-invalid");
    else input.setAttribute("aria-invalid", "true");
  }

  /** The send button's busy look: a spinner and "Sending", at the width it had. */
  function sending(on: boolean): void {
    ui.emailSend.style.minWidth = on ? `${ui.emailSend.offsetWidth}px` : "";
    ui.emailSend.disabled = on;
    if (on) ui.emailSend.setAttribute("aria-busy", "true");
    else ui.emailSend.removeAttribute("aria-busy");
    (ui.emailSend.querySelector(".sync-spinner") as HTMLElement).hidden = !on;
    ui.emailSendLabel.textContent = t(on ? "syncSending" : "syncEmailSend");
  }

  async function sendCode(permitted: Promise<boolean>, again = false): Promise<void> {
    if (busy) return;
    busy = true;
    const email = again ? pendingEmail : ui.email.value.trim();
    const where = again ? { input: ui.code, holder: ui.codeError } : { input: ui.email, holder: ui.emailError };
    if (again) ui.codeResend.disabled = true;
    else sending(true);
    clearReport(ui.signinReport);
    fieldError(where.input, where.holder, null);
    try {
      if (!(await permitted)) {
        fieldError(where.input, where.holder, t("syncErrPermission"));
        void track(adapter, "error_shown", { code: "sync_permission" });
        return;
      }
      const sent = await requestCode(transport, email);
      if (!sent.ok) {
        fieldError(where.input, where.holder, errorText(sent.error));
        void track(adapter, "error_shown", { code: syncErrorCode(sent.error.code) });
        return;
      }
      if (!again) void track(adapter, "sync_signin_started");
      pendingEmail = email;
      pendingDevice = pendingDevice || randomId();
      showStep("code");
      if (again) ui.codeSent.textContent = t("syncCodeSent", email);
      codeField.clear();
      ui.code.readOnly = false;
      ui.code.focus();
    } catch (error) {
      fieldError(where.input, where.holder, error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
      if (again) ui.codeResend.disabled = false;
      else sending(false);
    }
  }

  /** The sixth digit landed: sign in, saying so where the code was sent. */
  async function checkCode(): Promise<void> {
    if (busy) return;
    busy = true;
    const sentLine = ui.codeSent.textContent ?? "";
    clearReport(ui.signinReport);
    ui.code.readOnly = true;
    ui.code.setAttribute("aria-busy", "true");
    ui.codeResend.disabled = true;
    ui.codeBack.disabled = true;
    ui.codeSent.replaceChildren(el("span", { class: "sync-spinner", attrs: { "aria-hidden": "true" } }), document.createTextNode(t("syncSigningIn")));
    const settle = (): void => {
      busy = false;
      ui.code.readOnly = false;
      ui.code.removeAttribute("aria-busy");
      ui.codeResend.disabled = false;
      ui.codeBack.disabled = false;
    };
    try {
      const verified = await verifyCode(adapter, transport, {
        email: pendingEmail,
        code: ui.code.value,
        deviceId: pendingDevice,
        deviceName: "",
      });
      if (!verified.ok) {
        void track(adapter, "error_shown", { code: syncErrorCode(verified.error.code) });
        settle();
        ui.codeSent.textContent = sentLine;
        if (verified.error.code === "device_cap") {
          pendingDevice = "";
          showStep("email");
          fieldError(ui.email, ui.emailError, errorText(verified.error));
          ui.email.focus();
          return;
        }
        fieldError(ui.code, ui.codeError, errorText(verified.error));
        codeField.clear();
        ui.code.focus();
        return;
      }
      pendingEmail = "";
      pendingDevice = "";
      signingIn = false;
      void track(adapter, "sync_signed_in");
      codeField.clear();
      ui.fresh.open = false;
      ui.freshCodeRow.hidden = true;
      settle();
      ui.codeSent.textContent = sentLine;
      status = await syncStatus(adapter);
      paint();
      showStep("join");
      paintWaiting(false, t("syncJoinPreparing"));
      paintKeyStep(await setUpKey(adapter, transport));
    } catch (error) {
      settle();
      ui.codeSent.textContent = sentLine;
      fieldError(ui.code, ui.codeError, error instanceof Error ? error.message : String(error));
    }
  }

  /* Approving other browsers --------------------------------------------------------- */

  async function paintRequests(): Promise<void> {
    const listed = await listJoinRequests(adapter, transport);
    if (!listed.ok) return;
    renderJoinRequests(ui.requests, listed.value, (request, approve, button) => {
      void working(button, async () => {
        const pending = listed.value.find((candidate) => candidate.joinId === request.joinId) as PendingJoin;
        const result = approve
          ? await approveJoinRequest(adapter, transport, pending)
          : await denyJoinRequest(adapter, transport, pending.joinId);
        if (!result.ok) {
          bar.say({ tone: "error", text: errorText(result.error) });
          void track(adapter, "error_shown", { code: syncErrorCode(result.error.code) });
        } else {
          bar.say({ tone: "success", text: t(approve ? "syncRequestApproved" : "syncRequestDenied") });
          if (approve) void track(adapter, "device_approved");
        }
        await paintRequests();
      });
    });
  }

  /* The device list ------------------------------------------------------------------ */

  async function refresh(): Promise<void> {
    if (fetching) return fetching;
    fetching = (async () => {
      const view = await refreshDevices(adapter, transport);
      if (view.status.kind !== "ready") {
        status = view.status;
        paint();
        return;
      }
      status = view.status;
      cache = view.cache;
      if (view.error?.code === "offline" && !cache) renderError(ui.report, t("syncErrOfflineNoList"));
      else if (view.error) renderError(ui.report, errorText(view.error, cache?.fetchedAt ?? null));
      else {
        const problem = view.status.state.lastError;
        if (problem && problem.code !== "offline") renderError(ui.report, errorText(problem));
        else clearReport(ui.report);
      }
      paint();
      hooks.changed();
      if (!view.error) await paintRequests();
    })().finally(() => {
      fetching = null;
    });
    return fetching;
  }

  function rows(): ProfileRow[] {
    if (!status || status.kind !== "ready") return [];
    const selfId = status.state.deviceId;
    const own = cache?.devices.find((device) => device.deviceId === selfId)?.label ?? null;
    const list: ProfileRow[] = [
      {
        deviceId: selfId,
        self: true,
        computer: self?.computer || labelComputer(own) || t("thisComputer"),
        profile: self?.profile || labelProfile(own),
        browser: own?.browser || browser,
        os: own?.os || os,
        syncedAt: status.state.lastUploadAt,
        read: "ok",
      },
    ];
    for (const device of cache?.devices ?? []) {
      if (device.deviceId === selfId || removing.has(device.deviceId)) continue;
      list.push({
        deviceId: device.deviceId,
        self: false,
        computer: labelComputer(device.label) || t("syncUnnamedDevice"),
        profile: labelProfile(device.label),
        browser: device.label?.browser ?? "",
        os: device.label?.os ?? "",
        syncedAt: device.updatedAt,
        read: device.read,
      });
    }
    return list;
  }

  /** Every browser profile under its computer, this browser's computer first. */
  function paintList(): void {
    const groups = groupByComputer(rows(), (row) => row.computer);
    const items: HTMLLIElement[] = [];
    for (const group of groups) {
      const mine = group.members.some((row) => row.self);
      const item = el("li", { class: "dgroup" });
      const head = el("div", { class: "set dhead" });
      head.appendChild(withClass(computerIcon(group.computer, 18), "devico"));
      const words = el("div", { class: "stx" });
      if (mine && editing === "computer") words.appendChild(nameField("computer", group.computer));
      else words.appendChild(el("span", { class: "set-label", text: group.computer }));
      const system = group.members.find((row) => row.os)?.os ?? "";
      words.appendChild(
        el("span", { class: "set-desc", text: [system, plural(group.members.length, "browserProfiles")].filter(Boolean).join(" · ") }),
      );
      head.appendChild(words);
      const acts = el("div", { class: "dacts" });
      if (mine && editing !== "computer") {
        acts.appendChild(iconButton("pen", t("renameComputer", group.computer), t("renameTip"), () => edit("computer"), "computer"));
      }
      head.appendChild(acts);
      item.appendChild(head);

      const profiles = el("ul", { class: "dprofiles" });
      for (const row of group.members) profiles.appendChild(profileItem(row));
      item.appendChild(profiles);
      items.push(item);
    }
    ui.list.replaceChildren(...items);
    if (groups.length === 1 && groups[0]?.members.length === 1) {
      ui.list.appendChild(el("li", { class: "hint dempty", text: t("syncNoOtherDevices") }));
    }
    ui.list.querySelector<HTMLInputElement>(".dname-input")?.focus();
  }

  function profileItem(row: ProfileRow): HTMLLIElement {
    const item = el("li", { class: "set drow" });
    if (row.read !== "ok" && row.read !== "empty") item.dataset.read = row.read;
    item.appendChild(browserMark(row.browser));
    const words = el("div", { class: "stx" });
    const name = el("span", { class: "set-label dname" });
    name.appendChild(el("span", { text: row.browser || t("syncUnnamedDevice") }));
    if (row.self && editing === "profile") name.appendChild(nameField("profile", row.profile));
    else name.appendChild(el("span", { class: "sub2", text: t("profileTag", row.profile) }));
    if (row.self) name.appendChild(el("span", { class: "tag", text: t("thisBrowser") }));
    words.appendChild(name);
    const meta =
      row.read === "unreadable"
        ? t("syncCantRead")
        : row.syncedAt
          ? t("syncedWhen", ago(row.syncedAt))
          : row.read === "empty" && !row.self
            ? t("syncWaitingShort")
            : t("syncedNotYet");
    words.appendChild(el("span", { class: "set-desc", text: meta }));
    item.appendChild(words);

    const acts = el("div", { class: "dacts" });
    const label = t("profileOn", row.browser || t("syncUnnamedDevice"), row.profile, row.computer);
    if (row.self) {
      if (editing !== "profile") acts.appendChild(iconButton("pen", t("renameProfile", row.profile), t("renameTip"), () => edit("profile"), "profile"));
    } else {
      acts.appendChild(iconButton("bin", t("removeDeviceNamed", label), t("removeTip"), () => remove(row, label)));
    }
    item.appendChild(acts);
    return item;
  }

  /** A name being edited in place: Enter saves, Escape cancels, leaving the field saves. */
  function nameField(which: "computer" | "profile", value: string): HTMLInputElement {
    const input = el("input", {
      class: "input dname-input",
      attrs: {
        type: "text",
        maxlength: "80",
        autocomplete: "off",
        spellcheck: "false",
        "aria-label": t(which === "computer" ? "computerNameLabel" : "profileNameLabel"),
      },
    });
    input.value = value;
    let done = false;
    const finish = (save: boolean): void => {
      if (done) return;
      done = true;
      editing = null;
      const next = input.value.trim();
      if (!save || next === "" || next === value) {
        paintList();
        focusPen(which);
        return;
      }
      void rename(which, next);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
    queueMicrotask(() => input.select());
    return input;
  }

  function edit(which: "computer" | "profile"): void {
    editing = which;
    paintList();
  }

  function focusPen(which: "computer" | "profile"): void {
    ui.list.querySelector<HTMLButtonElement>(`button[data-pen="${which}"]`)?.focus();
  }

  async function rename(which: "computer" | "profile", next: string): Promise<void> {
    const current = self ?? (await deviceNames(adapter));
    if (!current) return;
    const names = which === "computer" ? { computer: next, profile: current.profile } : { computer: current.computer, profile: next };
    // Shown at once; the label is sealed and uploaded behind it.
    self = { ...current, ...names, confirmed: true };
    paintList();
    focusPen(which);
    const stored = await setDeviceNames(adapter, names, transport).catch(() => false);
    if (!stored) {
      bar.say({ tone: "error", text: t("deviceRenameFailed") });
      await render();
      return;
    }
    const siblings = which === "computer" && rows().some((row) => !row.self && row.computer === current.computer);
    bar.say({
      tone: "success",
      text: which === "computer" ? t(siblings ? "computerRenamedOthers" : "computerRenamed", next) : t("profileRenamed", next),
    });
    hooks.changed();
  }

  /** The row goes now; the device is removed when the Undo runs out. */
  function remove(row: ProfileRow, label: string): void {
    removing.add(row.deviceId);
    paintList();
    ui.list.querySelector<HTMLElement>("button")?.focus();
    bar.say({
      tone: "success",
      text: t("deviceRemovedPending", label),
      undo: async () => {
        removing.delete(row.deviceId);
        paintList();
      },
      settle: () => void commitRemoval(row.deviceId, label),
    });
  }

  async function commitRemoval(deviceId: string, label: string): Promise<void> {
    const result = await removeDevice(adapter, transport, deviceId);
    removing.delete(deviceId);
    if (!result.ok) {
      bar.say({ tone: "error", text: t("deviceRemoveFailed", label, errorText(result.error)) });
      if (result.error.code === "unauthorized") await render();
      else paintList();
      return;
    }
    cache = await loadCache(adapter);
    paintList();
    hooks.changed();
  }

  /* Start fresh, from a device that syncs --------------------------------------------- */

  async function sendResetCode(): Promise<void> {
    await working(ui.resetSend, async () => {
      clearReport(ui.accountReport);
      const sent = await requestResetCode(adapter, transport);
      if (!sent.ok) {
        renderError(ui.accountReport, errorText(sent.error));
        return;
      }
      const now = await syncStatus(adapter);
      renderSuccess(ui.accountReport, t("syncCodeSent", now.kind === "signed_out" ? now.email : now.state.email));
      ui.resetCode.focus();
    });
  }

  async function reset(): Promise<void> {
    if (!codeLooksUsable(ui.resetCode.value)) return;
    await working(ui.resetConfirm, async () => {
      clearReport(ui.accountReport);
      const result = await startFresh(adapter, transport, ui.resetCode.value);
      if (!result.ok) {
        renderError(ui.accountReport, errorText(result.error));
        if (result.error.code === "unauthorized") await render();
        return;
      }
      resetField.clear();
      ui.account.open = false;
      cache = null;
      hooks.changed();
      bar.say({ tone: "success", text: t("syncResetDone") });
      await render();
    });
  }

  /** Keeps a button's width while it works, and stops a second press. */
  async function working(button: HTMLButtonElement, run: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    const label = button.textContent ?? "";
    button.style.minWidth = `${button.offsetWidth}px`;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = t("working");
    try {
      await run();
    } catch (error) {
      renderError(ui.flow.hidden ? ui.report : ui.signinReport, error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
      button.removeAttribute("aria-busy");
      if (button.textContent === t("working")) button.textContent = label;
      button.style.minWidth = "";
      button.disabled = false;
      ui.resetConfirm.disabled = !codeLooksUsable(ui.resetCode.value);
    }
  }

  return { render, turnOn };
}

/** A 40 px icon button with a tooltip and an accessible name. */
function iconButton(icon: "pen" | "bin", label: string, tip: string, run: () => void, pen?: "computer" | "profile"): HTMLButtonElement {
  const button = el("button", { class: "ib", attrs: { type: "button", "aria-label": label, title: tip } });
  if (pen) button.dataset.pen = pen;
  button.appendChild(stroke(icon, 18));
  button.addEventListener("click", run);
  return button;
}

function withClass<T extends Element>(node: T, name: string): T {
  node.classList.add(name);
  return node;
}
