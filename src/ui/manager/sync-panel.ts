// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sync on the Settings page, tasks T-719 and T-720, moved here from the retired
 * Devices pane by T-722 (ADR-056): sign in, getting the key, approving other
 * browsers, the list of devices with Remove, and the account. The devices'
 * tabs are on the Sessions page now, under Open now. Lane 4 rebuilds this
 * section; until then it works exactly as it did on the Devices pane.
 *
 * Signed out, it is a two step sign in: an email, and the code sent to it.
 * Then the first device makes the key by itself, and every later one shows a
 * two digit number and waits to be approved on a device that already syncs
 * (ADR-053). Signed in, it is the list of devices, and above it a banner for
 * each browser waiting to join.
 *
 * The sync host is asked for inside the click on "Email me a code", with
 * nothing awaited before it, because Chromium honours a permission request only
 * inside the gesture that caused it. The Firefox data consent and its retry for
 * versions 115 to 139 are in the adapter, as for the support pane.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import {
  approveJoinRequest,
  askToJoin,
  codeLooksUsable,
  denyJoinRequest,
  emailLooksUsable,
  listJoinRequests,
  osName,
  pollJoin,
  refreshDevices,
  removeDevice,
  renameDevice,
  requestCode,
  requestResetCode,
  runSync,
  setUpKey,
  signOut,
  startFresh,
  syncStatus,
  verifyCode,
  type KeyStep,
  type PendingJoin,
  type SyncStatus,
} from "../../core/sync/engine.js";
import { randomId } from "../../core/sync/crypto.js";
import { loadCache, type CachedDevice, type SyncCache } from "../../core/sync/state.js";
import { SYNC_DATA_COLLECTION, SYNC_PERMISSION, createTransport, type SyncError } from "../../core/sync/transport.js";
import { clear, el, must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { clearReport, renderError, renderNote, renderSuccess } from "../shared/report-view.js";
import {
  browserOnOs,
  clock,
  deviceMeta,
  deviceName,
  errorText,
  joinWords,
  renderJoinRequests,
  wireCodeInput,
} from "../shared/sync-view.js";

export interface SyncPanel {
  /** Paints sync again, after the Sessions page refreshed or signed in elsewhere. */
  render(): Promise<void>;
}

type Step = "email" | "code" | "join" | "done";

/** How often a waiting browser asks whether it was approved, while the page shows. */
const POLL_MS = 3000;

export function initSyncPanel(adapter: BrowserAdapter, hooks: { changed(): void }): SyncPanel {
  const ui = {
    signin: must<HTMLElement>("#sync-signin"),
    step: must<HTMLParagraphElement>("#sync-step"),
    emailForm: must<HTMLFormElement>("#sync-email-form"),
    email: must<HTMLInputElement>("#sync-email"),
    emailSend: must<HTMLButtonElement>("#sync-email-send"),
    codeForm: must<HTMLFormElement>("#sync-code-form"),
    codeSent: must<HTMLParagraphElement>("#sync-code-sent"),
    code: must<HTMLInputElement>("#sync-code"),
    codeSubmit: must<HTMLButtonElement>("#sync-code-submit"),
    codeResend: must<HTMLButtonElement>("#sync-code-resend"),
    codeBack: must<HTMLButtonElement>("#sync-code-back"),
    signinLegend: must<HTMLHeadingElement>("#sync-signin-legend"),
    signinLead: must<HTMLParagraphElement>("#sync-signin-lead"),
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
    doneForm: must<HTMLFormElement>("#sync-done-form"),
    doneLead: must<HTMLParagraphElement>("#sync-done-lead"),
    deviceName: must<HTMLInputElement>("#sync-device-name"),
    doneSubmit: must<HTMLButtonElement>("#sync-done-submit"),
    signinReport: must<HTMLDivElement>("#sync-signin-report"),

    requests: must<HTMLDivElement>("#sync-requests"),

    devices: must<HTMLElement>("#sync-devices"),
    status: must<HTMLSpanElement>("#sync-status"),
    refresh: must<HTMLButtonElement>("#sync-refresh"),
    report: must<HTMLDivElement>("#sync-report"),
    fix: must<HTMLButtonElement>("#sync-fix"),
    list: must<HTMLUListElement>("#sync-device-list"),

    account: must<HTMLElement>("#sync-account"),
    accountLine: must<HTMLParagraphElement>("#sync-account-line"),
    signout: must<HTMLButtonElement>("#sync-signout"),
    resetSend: must<HTMLButtonElement>("#sync-reset-send"),
    resetCode: must<HTMLInputElement>("#sync-reset-code"),
    resetConfirm: must<HTMLButtonElement>("#sync-reset-confirm"),
    accountReport: must<HTMLDivElement>("#sync-account-report"),
  };

  const transport = createTransport();
  /** The sign in in progress. Held in the page, because nothing about it is worth keeping. */
  let pendingEmail = "";
  let pendingDevice = "";
  let busy = false;
  /** The 3 s poll while this browser waits to be approved. */
  let poller: ReturnType<typeof setInterval> | null = null;
  /** Shown once after the key arrived, so the device can be named. */
  let doneShown = false;
  let defaultName = "";
  let cache: SyncCache | null = null;
  /** The device whose Remove was pressed once, waiting for the second press. */
  let armed: string | null = null;

  /* Sign in ------------------------------------------------------------------------ */

  ui.email.addEventListener("input", () => paintEmail());
  ui.emailForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !emailLooksUsable(ui.email.value)) return;
    // First, synchronously, inside the click: see the header.
    const permitted = adapter.requestOrigins([SYNC_PERMISSION], SYNC_DATA_COLLECTION).catch(() => false);
    void sendCode(permitted);
  });

  wireCodeInput(
    ui.code,
    (ready) => (ui.codeSubmit.disabled = busy || !ready),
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
    clearReport(ui.signinReport);
    showStep("email");
    ui.email.focus();
  });

  ui.joinRetry.addEventListener("click", () => {
    void working(ui.joinRetry, async () => {
      clearReport(ui.signinReport);
      paintKeyStep(await askToJoin(adapter, transport));
    });
  });
  wireCodeInput(
    ui.freshCode,
    () => undefined,
    () => undefined,
  );
  ui.freshStart.addEventListener("click", () => void beginFresh());

  ui.doneForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void working(ui.doneSubmit, async () => {
      const name = ui.deviceName.value.trim();
      if (name !== "") await renameDevice(adapter, transport, name).catch(() => undefined);
      doneShown = false;
      await render({ tone: "success", text: t("syncNowOn") });
      hooks.changed();
    });
  });

  /* Signed in ----------------------------------------------------------------------- */

  ui.refresh.addEventListener("click", () => void refresh());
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

  ui.signout.addEventListener("click", () => void leave());
  ui.resetSend.addEventListener("click", () => void sendResetCode());
  wireCodeInput(
    ui.resetCode,
    (ready) => (ui.resetConfirm.disabled = busy || !ready),
    () => ui.resetConfirm.focus(),
  );
  ui.resetConfirm.addEventListener("click", () => void reset());

  // Coming back from the email app is when a new code or a changed device matters.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !ui.devices.hidden) void refresh();
  });

  void start();

  async function start(): Promise<void> {
    const platform = await adapter.platform().catch(() => null);
    defaultName = platform ? browserOnOs(platform.browser, osName(platform.os)) : "";
    await render();
  }

  /** Paints whichever state sync is in, from storage, then fetches what it needs. */
  async function render(note?: { tone: "success" | "note"; text: string }): Promise<void> {
    const status = await syncStatus(adapter);
    if (status.kind !== "needs_key") stopPolling();
    if (status.kind === "ready" && doneShown) return;
    ui.signin.hidden = status.kind === "ready" || status.kind === "no_permission";
    ui.devices.hidden = status.kind !== "ready" && status.kind !== "no_permission";
    ui.account.hidden = status.kind === "signed_out";
    if (status.kind !== "signed_out") paintAccount(status);
    if (status.kind !== "ready") renderJoinRequests(ui.requests, [], () => undefined);

    if (status.kind === "signed_out") {
      ui.email.value = ui.email.value || status.email;
      showStep(pendingEmail && pendingDevice ? "code" : "email");
      if (status.reason === "unauthorized") renderNote(ui.signinReport, t("syncErrUnauthorized"));
      else if (note) say(ui.signinReport, note);
      return;
    }
    if (status.kind === "needs_key") {
      showStep("join");
      paintWaiting(status.reason === "key_mismatch", t("syncJoinPreparing"));
      if (note) say(ui.signinReport, note);
      paintKeyStep(await setUpKey(adapter, transport));
      return;
    }
    if (status.kind === "no_permission") {
      clear(ui.list);
      renderError(ui.report, t("syncErrNoPermission"));
      ui.fix.textContent = t("syncAllowAction");
      ui.fix.hidden = false;
      ui.status.textContent = "";
      return;
    }
    ui.fix.hidden = true;
    clearReport(ui.report);
    if (note) say(ui.report, note);
    cache = await loadCache(adapter);
    paintList();
    await refresh(note !== undefined);
  }

  /* Getting the key: made here, or approved on another device ------------------------ */

  function paintWaiting(again: boolean, status: string): void {
    const words = joinWords(again);
    ui.joinTitle.textContent = words.title;
    ui.joinLead.textContent = words.lead;
    ui.joinNumber.textContent = "";
    ui.joinNumber.hidden = true;
    ui.joinStatus.hidden = false;
    ui.joinStatus.dataset.state = "busy";
    ui.joinStatusText.textContent = status;
    ui.joinRetry.hidden = true;
  }

  /** Paints where getting the key stands, and keeps polling while it waits. */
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
    const words = joinWords(step.again);
    ui.joinTitle.textContent = words.title;
    ui.joinLead.textContent = words.lead;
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

  /** The key is here: send this browser's tabs at once, then let it be named. */
  async function finishKey(created: boolean): Promise<void> {
    clearReport(ui.signinReport);
    await runSync(adapter, transport).catch(() => undefined);
    const status = await syncStatus(adapter);
    doneShown = true;
    ui.signin.hidden = false;
    ui.devices.hidden = true;
    ui.account.hidden = true;
    showStep("done");
    ui.doneLead.textContent = t(created ? "syncDoneCreatedLead" : "syncDoneJoinedLead");
    ui.deviceName.value = (status.kind === "signed_out" ? "" : status.state.deviceName) || defaultName;
    ui.doneSubmit.focus();
  }

  /** Start fresh from the join screen: the sign in just done is fresh enough, or a code. */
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
      ui.freshCode.value = "";
      ui.freshCodeRow.hidden = true;
      ui.fresh.open = false;
      await finishKey(true);
    });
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
        if (!result.ok) renderError(ui.report, errorText(result.error));
        else renderSuccess(ui.report, t(approve ? "syncRequestApproved" : "syncRequestDenied"));
        await paintRequests();
      });
    });
  }

  function say(node: HTMLElement, note: { tone: "success" | "note"; text: string }): void {
    if (note.tone === "success") renderSuccess(node, note.text);
    else renderNote(node, note.text);
  }

  function showStep(step: Step): void {
    const signingIn = step === "email" || step === "code";
    ui.emailForm.hidden = step !== "email";
    ui.codeForm.hidden = step !== "code";
    ui.join.hidden = step !== "join";
    ui.doneForm.hidden = step !== "done";
    ui.step.hidden = !signingIn;
    ui.signinLegend.hidden = !signingIn;
    ui.signinLead.hidden = !signingIn;
    ui.step.textContent = signingIn ? t("syncStep", String(step === "email" ? 1 : 2)) : "";
    if (step === "email") paintEmail();
    if (step === "code") ui.codeSent.textContent = t("syncCodeSentTo", pendingEmail);
  }

  function paintEmail(): void {
    ui.emailSend.disabled = busy || !emailLooksUsable(ui.email.value);
  }

  async function sendCode(permitted: Promise<boolean>, again = false): Promise<void> {
    const email = again ? pendingEmail : ui.email.value.trim();
    const button = again ? ui.codeResend : ui.emailSend;
    await working(button, async () => {
      clearReport(ui.signinReport);
      if (!(await permitted)) {
        renderError(ui.signinReport, t("syncErrPermission"));
        return;
      }
      const sent = await requestCode(transport, email);
      if (!sent.ok) {
        renderError(ui.signinReport, errorText(sent.error));
        return;
      }
      pendingEmail = email;
      pendingDevice = pendingDevice || randomId();
      showStep("code");
      if (again) renderSuccess(ui.signinReport, t("syncCodeSent", email));
      ui.code.value = "";
      ui.codeSubmit.disabled = true;
      ui.code.focus();
    });
  }

  async function checkCode(): Promise<void> {
    await working(ui.codeSubmit, async () => {
      clearReport(ui.signinReport);
      const verified = await verifyCode(adapter, transport, {
        email: pendingEmail,
        code: ui.code.value,
        deviceId: pendingDevice,
        deviceName: defaultName,
      });
      if (!verified.ok) {
        renderError(ui.signinReport, errorText(verified.error));
        if (verified.error.code === "device_cap") {
          pendingDevice = "";
          showStep("email");
        }
        return;
      }
      pendingEmail = "";
      pendingDevice = "";
      ui.code.value = "";
      ui.fresh.open = false;
      ui.freshCodeRow.hidden = true;
      showStep("join");
      paintWaiting(false, t("syncJoinPreparing"));
      paintKeyStep(await setUpKey(adapter, transport));
    });
  }

  /* The device list ------------------------------------------------------------------ */

  async function refresh(quiet = false): Promise<void> {
    if (ui.devices.hidden) return;
    ui.status.textContent = t("syncRefreshing");
    ui.refresh.disabled = true;
    try {
      const view = await refreshDevices(adapter, transport);
      if (view.status.kind !== "ready") {
        await render();
        return;
      }
      cache = view.cache;
      ui.status.textContent = view.error ? t("syncAsOf", clock(cache?.fetchedAt ?? Date.now())) : t("syncUpdatedNow");
      if (view.error?.code === "offline" && !cache) renderError(ui.report, t("syncErrOfflineNoList"));
      else if (view.error) renderError(ui.report, errorText(view.error, cache?.fetchedAt ?? null));
      else if (!quiet) paintProblem(view.status);
      paintAccount(view.status);
      paintList();
      hooks.changed();
      if (!view.error) await paintRequests();
    } finally {
      ui.refresh.disabled = false;
    }
  }

  /** Why the last upload did not go, when it did not: too many tabs, a full account. */
  function paintProblem(status: SyncStatus): void {
    const problem = status.kind === "ready" ? status.state.lastError : null;
    if (problem && problem.code !== "offline") renderError(ui.report, errorText(problem));
    else clearReport(ui.report);
  }

  function paintAccount(status: SyncStatus): void {
    if (status.kind === "signed_out") return;
    ui.accountLine.textContent = t("syncSignedInAs", status.state.email, status.state.deviceName || defaultName);
  }

  /** Each device, this one first, with Remove on every other one. */
  function paintList(): void {
    clear(ui.list);
    const devices = cache?.devices ?? [];
    const self = cache?.self ?? "";
    const ordered = [...devices].sort((a, b) => (a.deviceId === self ? -1 : b.deviceId === self ? 1 : 0));
    for (const device of ordered) {
      const item = el("li", { class: "sync-device" });
      if (device.read !== "ok" && device.read !== "empty") item.dataset.read = device.read;
      const words = el("div", { class: "sync-device-words" });
      words.appendChild(el("span", { class: "sync-device-name", text: deviceName(device) }));
      words.appendChild(
        el("span", {
          class: "sync-device-meta",
          text: device.read === "unreadable" ? t("syncCantRead") : deviceMeta(device),
        }),
      );
      item.appendChild(words);
      if (device.deviceId === self) item.appendChild(el("span", { class: "sync-badge", text: t("syncThisDevice") }));
      else {
        const remove = el("button", { class: "btn btn-secondary danger", attrs: { type: "button" } });
        remove.textContent = t(armed === device.deviceId ? "syncRemoveConfirm" : "syncRemoveDevice");
        remove.dataset.armed = armed === device.deviceId ? "true" : "false";
        remove.setAttribute("aria-label", `${remove.textContent}: ${deviceName(device)}`);
        remove.addEventListener("click", () => void removeOne(device, remove));
        item.appendChild(remove);
      }
      ui.list.appendChild(item);
    }
    if (ordered.length <= 1) ui.list.appendChild(el("li", { class: "hint", text: t("syncNoOtherDevices") }));
  }

  /** Two presses, because a removed device is signed out and its tabs leave the server. */
  async function removeOne(device: CachedDevice, button: HTMLButtonElement): Promise<void> {
    if (armed !== device.deviceId) {
      armed = device.deviceId;
      paintList();
      return;
    }
    await working(button, async () => {
      const result = await removeDevice(adapter, transport, device.deviceId);
      if (!result.ok) {
        renderError(ui.report, problemSentence(result.error));
        if (result.error.code === "unauthorized") await render();
        return;
      }
      renderSuccess(ui.report, t("syncRemoved", deviceName(device)));
      cache = await loadCache(adapter);
      hooks.changed();
    });
    armed = null;
    paintList();
  }

  /* Leaving ------------------------------------------------------------------------- */

  async function leave(): Promise<void> {
    await working(ui.signout, async () => {
      clearReport(ui.accountReport);
      const result = await signOut(adapter, transport);
      if (!result.ok) {
        renderError(ui.accountReport, result.error.code === "offline" ? t("syncErrSignOutOffline") : errorText(result.error));
        return;
      }
      cache = null;
      ui.email.value = "";
      hooks.changed();
      await render({ tone: "success", text: t("syncSignedOutDone") });
    });
  }

  async function sendResetCode(): Promise<void> {
    await working(ui.resetSend, async () => {
      clearReport(ui.accountReport);
      const sent = await requestResetCode(adapter, transport);
      if (!sent.ok) {
        renderError(ui.accountReport, errorText(sent.error));
        return;
      }
      const status = await syncStatus(adapter);
      renderSuccess(ui.accountReport, t("syncCodeSent", status.kind === "signed_out" ? status.email : status.state.email));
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
      ui.resetCode.value = "";
      must<HTMLDetailsElement>("#sync-reset").open = false;
      cache = null;
      hooks.changed();
      await render({ tone: "success", text: t("syncResetDone") });
    });
  }

  function problemSentence(error: SyncError): string {
    return errorText(error, cache?.fetchedAt ?? null);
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
      renderError(ui.signin.hidden ? ui.report : ui.signinReport, error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
      button.removeAttribute("aria-busy");
      // A step that relabelled the button, such as Unlock becoming Turn on sync, keeps its new label.
      if (button.textContent === t("working")) button.textContent = label;
      button.style.minWidth = "";
      button.disabled = false;
      paintEmail();
      ui.codeSubmit.disabled = !codeLooksUsable(ui.code.value);
      ui.resetConfirm.disabled = !codeLooksUsable(ui.resetCode.value);
    }
  }

  return {
    render: () => render(),
  };
}
