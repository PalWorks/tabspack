// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The recovery offer, B-102 and ADR-049: after a start that lost a meaningful
 * part of the previous session, a callout at the top of the Sessions page says
 * how many tabs are missing and offers to open them.
 *
 * Nothing opens on its own. Open is pressed on a callout that says what will
 * open, and it opens through the Sessions page, asleep, with Undo and the
 * restore's report: ADR-057. The rest of what this module held, the Automatic
 * protection card and the recent sessions list, moved with T-722: the recent
 * sessions are the Recent list on Sessions, and saving settings are lane 4's.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { OFFER_KEY, dismissOffer, readOffer, readPrevious } from "../../core/durability.js";
import type { Settings } from "../../core/settings.js";
import type { Session } from "../../types/session.js";
import { el, icon, ICON, must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";
import { tabs as tabsPhrase } from "../shared/wording.js";

export interface RecoveryHooks {
  /** Opens the missing tabs asleep, with Undo. */
  open(session: Session, label: string): Promise<void>;
}

export interface RecoveryPanel {
  paint(latest: Settings): void;
}

export function initRecoveryPanel(adapter: BrowserAdapter, initial: Settings, hooks: RecoveryHooks): RecoveryPanel {
  let settings = initial;
  const host = must<HTMLDivElement>("#recovery-offer");

  const title = el("p", { class: "callout-title" });
  const text = el("p", { class: "callout-text" });
  const glyph = icon(ICON.warn, 18);
  glyph.classList.add("callout-icon");
  const body = el("div", { class: "callout-body" });
  body.append(title, text);
  const actions = el("div", { class: "callout-actions" });
  const open = el("button", { class: "btn btn-primary", text: t("recoveryOpen"), attrs: { type: "button" } });
  const later = el("button", { class: "btn btn-secondary", text: t("recoveryDismiss"), attrs: { type: "button" } });
  open.addEventListener("click", () => void openLost());
  later.addEventListener("click", () => void closeOffer());
  actions.append(open, later);
  host.classList.add("callout");
  host.dataset.tone = "warn";
  host.setAttribute("role", "status");
  host.append(glyph, body, actions);

  async function paintOffer(): Promise<void> {
    const offer = await readOffer(adapter);
    host.hidden = offer === null;
    if (!offer) return;
    title.textContent = t("recoveryOfferTitle", tabsPhrase(offer.missingTabs));
    text.textContent = t("recoveryOfferOpenText", readable(offer.capturedAt));
  }

  async function openLost(): Promise<void> {
    open.disabled = true;
    try {
      const found = await readPrevious(adapter, settings);
      await closeOffer();
      if (found) await hooks.open(found.missing, t("autoSnapshotName", readable(found.record.capturedAt)));
    } finally {
      open.disabled = false;
    }
  }

  async function closeOffer(): Promise<void> {
    host.hidden = true;
    await dismissOffer(adapter);
    await adapter.setBadge("", 0);
    await adapter.setActionTitle("");
  }

  adapter.onStorageChanged((keys) => {
    if (keys.includes(OFFER_KEY)) void paintOffer();
  });
  void paintOffer();

  return {
    paint(latest: Settings): void {
      settings = latest;
    },
  };
}

function readable(epoch: number): string {
  const when = new Date(epoch);
  if (Number.isNaN(when.getTime())) return "";
  return when.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
