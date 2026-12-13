// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Devices pane, tasks T-719 and T-720: sign in, getting the key, approving
 * other browsers, and the tabs of your other devices.
 *
 * Signed out, it is a two step sign in: an email, and the code sent to it.
 * Then the first device makes the key by itself, and every later one shows a
 * two digit number and waits to be approved on a device that already syncs
 * (ADR-053). Signed in, it is two columns: the devices on the left, the chosen
 * device's windows and tabs on the right, with a tick on each, and above them
 * a banner for each browser waiting to join. Open selected and Open all go to
 * the import preview, never straight to tabs: DOMAIN business rule 4.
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
  openDevice,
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
import { formatDuration } from "../../core/opened.js";
import { judgeUrl } from "../../core/urls.js";
import type { Settings } from "../../core/settings.js";
import type { Session, SessionWindow } from "../../types/session.js";
import { clear, el, must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { clearReport, renderError, renderNote, renderSuccess } from "../shared/report-view.js";
import {
  browserOnOs,
  clock,
  deviceMeta,
  deviceName,
  errorText,
  hostOf,
  joinWords,
  tabAvatar,
  tabTimes,
  tabTimesLine,
  renderJoinRequests,
  wireCodeInput,
} from "../shared/sync-view.js";
import { groups as groupsPhrase, tabs as tabsPhrase } from "../shared/wording.js";
import { PreviewTree, tabId, type TreeStrings } from "./preview-tree.js";

export interface DevicesPanel {
  /** Opens a device straight into the import preview: the popup's Open all. */
  openDevice(deviceId: string): Promise<void>;
}

type Step = "email" | "code" | "join" | "done";

/** How often a waiting browser asks whether it was approved, while the page shows. */
const POLL_MS = 3000;

export function initDevicesPanel(
  adapter: BrowserAdapter,
  settings: Settings,
  hooks: { preview(session: Session, label: string): Promise<void> },
): DevicesPanel {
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
    detailName: must<HTMLHeadingElement>("#sync-detail-name"),
    detailMeta: must<HTMLParagraphElement>("#sync-detail-meta"),
    remove: must<HTMLButtonElement>("#sync-remove"),
    detailNote: must<HTMLParagraphElement>("#sync-detail-note"),
    detailBody: must<HTMLDivElement>("#sync-detail-body"),
    selectAll: must<HTMLButtonElement>("#sync-select-all"),
    selectNone: must<HTMLButtonElement>("#sync-select-none"),
    selection: must<HTMLSpanElement>("#sync-selection"),
    tree: must<HTMLDivElement>("#sync-tree"),
    openSelected: must<HTMLButtonElement>("#sync-open-selected"),
    openAll: must<HTMLButtonElement>("#sync-open-all"),

    account: must<HTMLElement>("#sync-account"),
    accountLine: must<HTMLParagraphElement>("#sync-account-line"),
    signout: must<HTMLButtonElement>("#sync-signout"),
    resetSend: must<HTMLButtonElement>("#sync-reset-send"),
    resetCode: must<HTMLInputElement>("#sync-reset-code"),
    resetConfirm: must<HTMLButtonElement>("#sync-reset-confirm"),
    accountReport: must<HTMLDivElement>("#sync-account-report"),
  };

  const transport = createTransport();
  const strings: TreeStrings = {
    tabs: tabsPhrase,
    groups: groupsPhrase,
    pinned: (count) => t("pinnedCount", String(count)),
    window: (ordinal) => t("windowOrdinal", String(ordinal)),
    unnamedGroup: t("unnamedGroup"),
  };
  // T-720: each tab with its icon, its host, and when it was opened and last
  // used. Taller rows on a phone, where the times wrap under the host.
  const narrow = window.matchMedia("(max-width: 600px)");
  const tree = new PreviewTree(ui.tree, {
    onSelectionChange: () => paintSelection(),
    idPrefix: "d-",
    rowHeight: () => (narrow.matches ? 88 : 52),
    decorateTab: (tab) => {
      const times = tabTimes(tab, (ms) => formatDuration(ms));
      return {
        lead: tabAvatar(tab.url, (url) => adapter.faviconUrl(url)),
        meta: tabTimesLine(times, "tree-meta"),
        title: times.title,
        detail: hostOf(tab.url),
      };
    },
  });
  narrow.addEventListener("change", () => tree.relayout());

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
  let selected: string | null = null;
  /** The chosen device's tabs, as the preview will get them. */
  let shown: { deviceId: string; session: Session; name: string } | null = null;
  let removeArmed = false;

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
  ui.selectAll.addEventListener("click", () => tree.setAll(true));
  ui.selectNone.addEventListener("click", () => tree.setAll(false));
  ui.openSelected.addEventListener("click", () => {
    if (!shown) return;
    const picked = pick(shown.session, tree.selectedTabIds());
    void hooks.preview(picked, shown.name);
  });
  ui.openAll.addEventListener("click", () => {
    if (shown) void hooks.preview(shown.session, shown.name);
  });
  ui.remove.addEventListener("click", () => void removeSelected());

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
      showDetail(null);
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

  function paintList(): void {
    clear(ui.list);
    const devices = cache?.devices ?? [];
    const self = cache?.self ?? "";
    const ordered = [...devices].sort((a, b) => (a.deviceId === self ? -1 : b.deviceId === self ? 1 : 0));
    if (!selected || !devices.some((device) => device.deviceId === selected)) {
      selected = ordered.find((device) => device.deviceId !== self)?.deviceId ?? ordered[0]?.deviceId ?? null;
    }
    for (const device of ordered) {
      const item = el("li");
      const button = el("button", { class: "sync-device", attrs: { type: "button" } });
      if (device.deviceId === selected) button.setAttribute("aria-current", "true");
      if (device.read !== "ok" && device.read !== "empty") button.dataset.read = device.read;
      button.appendChild(el("span", { class: "sync-device-name", text: deviceName(device) }));
      button.appendChild(
        el("span", {
          class: "sync-device-meta",
          text: device.read === "unreadable" ? t("syncCantRead") : deviceMeta(device),
        }),
      );
      if (device.deviceId === self) button.appendChild(el("span", { class: "sync-badge", text: t("syncThisDevice") }));
      button.addEventListener("click", () => {
        selected = device.deviceId;
        paintList();
      });
      item.appendChild(button);
      ui.list.appendChild(item);
    }
    if (ordered.length === 0) ui.list.appendChild(el("li", { class: "hint", text: t("syncNoOtherDevices") }));
    const current = devices.find((device) => device.deviceId === selected) ?? null;
    if (current?.deviceId !== shown?.deviceId) void showDetail(current);
    else if (current) paintDetailHead(current);
  }

  function paintDetailHead(device: CachedDevice): void {
    const self = device.deviceId === cache?.self;
    ui.detailName.textContent = self ? `${deviceName(device)} · ${t("syncThisDevice")}` : deviceName(device);
    ui.detailMeta.textContent = deviceMeta(device);
    ui.remove.hidden = self;
    armRemove(false);
  }

  async function showDetail(device: CachedDevice | null): Promise<void> {
    shown = null;
    ui.detailBody.hidden = true;
    ui.openSelected.disabled = true;
    if (!device) {
      ui.detailName.textContent = "";
      ui.detailMeta.textContent = "";
      ui.remove.hidden = true;
      ui.detailNote.textContent = (cache?.devices.length ?? 0) > 0 ? t("syncPickDevice") : "";
      return;
    }
    paintDetailHead(device);
    if (device.read === "unreadable") return note(t("syncCantReadHint"));
    if (device.read === "rolled_back") return note(t("syncRolledBack"));
    if (device.read === "empty") return note(t("syncDeviceEmpty"));
    note(t("syncLoadingTabs"));
    const opened = await openDevice(adapter, transport, device.deviceId, { recoverSuspended: settings.recoverSuspended });
    if (selected !== device.deviceId) return;
    if (!opened.ok) {
      if (opened.reason === "transport") note(errorText(opened.error));
      else if (opened.reason === "rolled_back") note(t("syncRolledBack"));
      else note(t("syncCantReadHint"));
      if (opened.reason !== "transport") {
        cache = await loadCache(adapter);
        const row = ui.list.querySelector<HTMLButtonElement>('.sync-device[aria-current="true"] .sync-device-meta');
        if (row && opened.reason === "unreadable") row.textContent = t("syncCantRead");
      }
      return;
    }
    shown = { deviceId: device.deviceId, session: opened.session, name: deviceName(device) };
    ui.detailNote.textContent = "";
    ui.detailBody.hidden = false;
    const fileAccess = await adapter.isAllowedFileSchemeAccess().catch(() => false);
    const blocked = new Map<string, string>();
    for (const win of opened.session.windows) {
      for (const tab of win.tabs) {
        if (!judgeUrl(tab.url, { fileAccess }).openable) blocked.set(tabId(win, tab), t("cannotBeOpenedFlag"));
      }
    }
    tree.load(opened.session, { blocked, strings });
    paintSelection();
  }

  function note(text: string): void {
    ui.detailNote.textContent = text;
  }

  function paintSelection(): void {
    const chosen = tree.selectedCount();
    ui.selection.textContent = t("selectedOf", String(chosen), String(tree.totalSelectable()));
    ui.openSelected.textContent = chosen > 0 ? t("syncOpenSelectedCount", tabsPhrase(chosen)) : t("syncOpenSelected");
    ui.openSelected.disabled = chosen === 0;
  }

  function armRemove(on: boolean): void {
    removeArmed = on;
    ui.remove.dataset.armed = on ? "true" : "false";
    ui.remove.textContent = t(on ? "syncRemoveConfirm" : "syncRemoveDevice");
  }

  /** Two presses, because a removed device is signed out and its tabs leave the server. */
  async function removeSelected(): Promise<void> {
    const device = cache?.devices.find((candidate) => candidate.deviceId === selected);
    if (!device || device.deviceId === cache?.self) return;
    if (!removeArmed) {
      armRemove(true);
      return;
    }
    await working(ui.remove, async () => {
      const result = await removeDevice(adapter, transport, device.deviceId);
      if (!result.ok) {
        renderError(ui.report, problemSentence(result.error));
        if (result.error.code === "unauthorized") await render();
        return;
      }
      renderSuccess(ui.report, t("syncRemoved", deviceName(device)));
      selected = null;
      cache = await loadCache(adapter);
      paintList();
    });
    armRemove(false);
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
      selected = null;
      shown = null;
      ui.email.value = "";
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
      selected = null;
      shown = null;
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
    async openDevice(deviceId: string): Promise<void> {
      const opened = await openDevice(adapter, transport, deviceId, { recoverSuspended: settings.recoverSuspended });
      if (!opened.ok) {
        selected = deviceId;
        await render();
        return;
      }
      const device = (await loadCache(adapter))?.devices.find((candidate) => candidate.deviceId === deviceId);
      await hooks.preview(opened.session, device ? deviceName(device) : t("syncUnnamedDevice"));
    },
  };
}

/**
 * The chosen tabs only, in their windows, with only the groups they still use.
 * Positions are renumbered and opener links dropped, because they pointed at
 * tabs that may not be coming.
 */
function pick(session: Session, chosen: Set<string>): Session {
  const windows: SessionWindow[] = [];
  for (const win of session.windows) {
    const tabs = win.tabs.filter((tab) => chosen.has(tabId(win, tab))).map((tab, index) => ({ ...tab, index, openerIndex: null }));
    if (tabs.length === 0) continue;
    const used = new Set(tabs.map((tab) => tab.groupKey).filter(Boolean));
    windows.push({ ...win, tabs, groups: win.groups.filter((group) => used.has(group.key)) });
  }
  return { ...session, windows };
}
