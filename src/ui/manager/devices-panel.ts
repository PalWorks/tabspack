/**
 * The Devices pane, task T-718.
 *
 * TabsPack does not sync tabs between devices, and this pane says so in its
 * first line. It asks whether that would be worth building, and how much it
 * would be worth, in a short form that leaves by the same two routes as a
 * support message: the relay first, the user's own mail app for every outcome
 * that is not `sent`. Nothing is sent until Send is pressed, and what is sent
 * is the preview on screen, composed once in `core/support.ts`. ADR-039,
 * ADR-050.
 *
 * After a message leaves, by either route, one link is offered: the founding
 * plan on the TabsPack site. It is an ordinary link the user follows, through
 * the relay host so the visit is counted by event, source and time. The
 * extension itself makes no request for it.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { FOUNDING_LINK, RELAY_PERMISSION, sendViaRelay, type RelayOutcome } from "../../core/relay.js";
import {
  composeDevicesMessage,
  isDevicesSendable,
  mailtoUrl,
  replyToLooksUsable,
  type ComposedMessage,
  type DevicesDraft,
  type DevicesFrequency,
  type DevicesPrice,
  type SupportContext,
} from "../../core/support.js";
import type { Settings } from "../../core/settings.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { clearReport, renderError, renderNote, renderSuccess } from "../shared/report-view.js";
import { initSegmented } from "../shared/segmented.js";

/** Where these messages go, by either route. The same inbox as support. */
const SUPPORT_ADDRESS = "support@palworks.ai";

export function initDevicesPanel(adapter: BrowserAdapter, settings: Settings): void {
  const ui = {
    scenario: must<HTMLTextAreaElement>("#devices-scenario"),
    devices: must<HTMLInputElement>("#devices-devices"),
    frequency: must<HTMLDivElement>("#devices-frequency"),
    price: must<HTMLDivElement>("#devices-price"),
    reply: must<HTMLInputElement>("#devices-reply"),
    replyHint: must<HTMLSpanElement>("#devices-reply-hint"),
    include: must<HTMLInputElement>("#devices-include"),
    preview: must<HTMLPreElement>("#devices-preview"),
    send: must<HTMLButtonElement>("#devices-send"),
    mail: must<HTMLButtonElement>("#devices-mail"),
    report: must<HTMLDivElement>("#devices-report"),
    thanks: must<HTMLDivElement>("#devices-thanks"),
    founding: must<HTMLAnchorElement>("#devices-founding"),
  };

  ui.founding.href = FOUNDING_LINK;

  let frequency: DevicesFrequency = "weekly";
  let price: DevicesPrice = "yes";
  /** True while a send is in flight, so a double click cannot send twice. */
  let busy = false;
  let context: SupportContext = {
    extensionVersion: "",
    browser: "",
    browserVersion: "",
    os: "",
    tabGroups: false,
    recoverSuspended: settings.recoverSuspended,
    unloadRestored: settings.unloadRestored,
  };

  initSegmented(ui.frequency, frequency, (value) => {
    frequency = value as DevicesFrequency;
    paint();
  });
  initSegmented(ui.price, price, (value) => {
    price = value as DevicesPrice;
    paint();
  });

  for (const field of [ui.scenario, ui.devices, ui.reply]) field.addEventListener("input", paint);
  ui.include.addEventListener("change", paint);

  ui.send.addEventListener("click", () => {
    // Asked for first, with nothing awaited before it: Chromium honours a
    // permission request only inside the click that caused it. The same
    // order, and the same data consent, as the Support pane.
    const carries = [
      "personalCommunications",
      ...(ui.reply.value.trim() !== "" ? ["personallyIdentifyingInfo"] : []),
      ...(ui.include.checked ? ["technicalAndInteraction"] : []),
    ];
    const permitted = adapter.requestOrigins([RELAY_PERMISSION], carries).catch(() => false);
    void send(permitted);
  });
  ui.mail.addEventListener("click", () => void handOff(compose(), null));

  void load();

  async function load(): Promise<void> {
    const [platform, tabGroups] = await Promise.all([
      adapter.platform().catch(() => null),
      adapter.hasPermissions(["tabGroups"]).catch(() => false),
    ]);
    context = {
      extensionVersion: platform?.extensionVersion ?? "",
      browser: platform?.browser ?? "",
      browserVersion: platform?.browserVersion ?? "",
      os: platform?.os ?? "",
      tabGroups,
      recoverSuspended: settings.recoverSuspended,
      unloadRestored: settings.unloadRestored,
    };
    paint();
  }

  function draft(): DevicesDraft {
    return {
      scenario: ui.scenario.value,
      devices: ui.devices.value,
      frequency,
      price,
      replyTo: ui.reply.value,
      includeContext: ui.include.checked,
    };
  }

  function compose(): ComposedMessage {
    return composeDevicesMessage(draft(), context);
  }

  /** The preview is the composed body itself, so it cannot differ from what is sent. */
  function paint(): void {
    const current = draft();
    ui.preview.textContent = compose().body;

    const usable = replyToLooksUsable(current.replyTo);
    ui.replyHint.textContent = usable ? t("supportReplyHint") : t("supportReplyBad");
    ui.replyHint.dataset.tone = usable ? "" : "warn";

    const ready = isDevicesSendable(current) && usable && !busy;
    ui.send.disabled = !ready;
    ui.mail.disabled = !ready;
  }

  async function send(permitted: Promise<boolean>): Promise<void> {
    if (busy) return;
    const composed = compose();
    const replyTo = ui.reply.value.trim();

    busy = true;
    paint();
    clearReport(ui.report);
    ui.thanks.hidden = true;

    try {
      if (!(await permitted)) {
        await handOff(composed, t("supportRelayDenied"));
        return;
      }

      renderNote(ui.report, t("supportSending"));
      const outcome = await sendViaRelay({ subject: composed.subject, body: composed.body, replyTo });

      if (outcome === "sent") {
        renderSuccess(ui.report, replyTo === "" ? t("devicesSentNoReply") : t("supportSentReply", replyTo));
        ui.scenario.value = "";
        ui.thanks.hidden = false;
        return;
      }

      await handOff(composed, reasonFor(outcome));
    } finally {
      busy = false;
      paint();
    }
  }

  function reasonFor(outcome: RelayOutcome): string {
    return outcome === "busy" ? t("supportRelayBusy") : t("supportRelayFailed");
  }

  /** The mail app route. The founding link is shown after it too, never put in the mail. */
  async function handOff(composed: ComposedMessage, why: string | null): Promise<void> {
    const say = (sentence: string) => (why === null ? sentence : `${why} ${sentence}`);
    const url = mailtoUrl(SUPPORT_ADDRESS, composed);
    if (url === null) {
      renderNote(ui.report, say(t("supportTooLong")));
      await copy(composed, why);
      ui.thanks.hidden = false;
      return;
    }
    try {
      await adapter.openExternal(url);
      if (why === null) renderSuccess(ui.report, t("supportHandedOff", SUPPORT_ADDRESS));
      else renderNote(ui.report, say(t("supportHandedOff", SUPPORT_ADDRESS)));
    } catch {
      renderNote(ui.report, say(t("supportNoMailApp")));
      await copy(composed, why);
    }
    ui.thanks.hidden = false;
  }

  async function copy(composed: ComposedMessage, why: string | null): Promise<void> {
    try {
      await adapter.copyText(`To: ${SUPPORT_ADDRESS}\nSubject: ${composed.subject}\n\n${composed.body}`);
      const sentence = t("supportCopied", SUPPORT_ADDRESS);
      if (why === null) renderSuccess(ui.report, sentence);
      else renderNote(ui.report, `${why} ${sentence}`);
    } catch (error) {
      renderError(ui.report, error instanceof Error ? error.message : t("supportFailed"));
    }
  }
}
