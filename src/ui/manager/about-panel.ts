// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The About page, lane 4 of the Sessions redesign: the version with What's
 * new, the privacy promise with a link to the policy, and who made it.
 *
 * Every address here is a page the person chooses to open, handed to the
 * browser through the adapter. Nothing on this page loads from the network:
 * ADR-037. Each address is also in the lint allowlist, which is the reminder
 * that it is a real one.
 */
import type { BrowserAdapter } from "../../core/adapter/types.js";
import { must } from "../shared/dom.js";
import { t } from "../shared/i18n.js";

/** Who made it. */
const MAKER_URL = "https://palworks.ai";
/** The change log, the same file the release notes come from. */
const CHANGES_URL = "https://github.com/PalWorks/tabspack/blob/main/CHANGELOG.md";
/** The privacy policy as the site publishes it. */
export const PRIVACY_URL = "https://palworks.github.io/tabspack/privacy/";

export function initAboutPanel(adapter: BrowserAdapter): void {
  const version = must<HTMLSpanElement>("#version");
  const maker = must<HTMLAnchorElement>("#maker-link");
  maker.href = MAKER_URL;
  must<HTMLButtonElement>("#about-whats-new").addEventListener("click", () => void adapter.openExternal(CHANGES_URL).catch(() => undefined));
  must<HTMLButtonElement>("#about-privacy").addEventListener("click", () => void adapter.openExternal(PRIVACY_URL).catch(() => undefined));
  void adapter
    .platform()
    .then((platform) => {
      version.textContent = t("aboutVersion", platform.extensionVersion);
    })
    .catch(() => {
      version.textContent = t("brandName");
    });
}
