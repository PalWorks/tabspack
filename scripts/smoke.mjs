// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Local smoke check against a real Chromium with the built extension loaded.
 *
 *   node scripts/smoke.mjs [--headed] [--shots=dir]
 *
 * This is a developer aid, not part of `npm test`: it needs a browser and
 * Playwright, which CI does not install. It exercises the popup and the manager
 * page against the real extension APIs, because a green unit suite proves
 * nothing about a permission, a badge or a tab strip. It skips cleanly when
 * Playwright is not installed.
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { quietDesktop } from "./lib/no-mail-client.mjs";

const root = path.resolve(import.meta.dirname, "..");
const shotsArg = process.argv.find((a) => a.startsWith("--shots="));
const shots = shotsArg ? path.resolve(shotsArg.split("=")[1]) : path.join(root, ".tmp", "shots");
const headed = process.argv.includes("--headed");

// Lets the sync request watch below see requests from the service worker too.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= "1";

const require = createRequire(import.meta.url);
let chromium;
try {
  const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
  ({ chromium } = require(require.resolve("playwright", { paths: [globalRoot, root] })));
} catch {
  console.log("smoke: playwright is not installed, skipping");
  process.exit(0);
}

/** The newest chromium-<build> directory Playwright has downloaded, if any. */
function findBundledChromium() {
  const base = path.join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(base)) return null;
  const builds = readdirSync(base)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const build of builds) {
    const candidate = path.join(base, build, "chrome-linux64", "chrome");
    if (existsSync(candidate)) return candidate;
    const mac = path.join(base, build, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium");
    if (existsSync(mac)) return mac;
  }
  return null;
}

function unpackedExtensionId(absolutePath) {
  const digest = createHash("sha256").update(absolutePath, "utf8").digest("hex");
  return [...digest.slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

/**
 * A small pack with everything the restore engine has to get right: a pinned tab,
 * a group with a title and a colour, an active tab, a second window, and one
 * address no extension is allowed to open.
 */
const SMOKE_PACK = {
  format: "tabspack",
  schemaVersion: 1,
  exportedAt: "2026-09-24T08:29:40+00:00",
  name: "Smoke pack",
  counts: { windows: 2, tabs: 7, groups: 1 },
  windows: [
    {
      id: "w1",
      type: "normal",
      focused: true,
      groups: [{ id: "g1", title: "Reading", color: "green" }],
      tabs: [
        { index: 0, url: "https://example.com/pinned", title: "Pinned reference", pinned: true },
        { index: 1, url: "https://example.com/grouped-a", title: "Grouped A", groupId: "g1", active: true },
        { index: 2, url: "https://example.com/grouped-b", title: "Grouped B", groupId: "g1" },
        { index: 3, url: "https://example.com/plain", title: "Plain page" },
        { index: 4, url: "chrome://settings/", title: "Settings" },
      ],
    },
    {
      id: "w2",
      type: "normal",
      tabs: [
        { index: 0, url: "https://example.net/second-window", title: "Second window", active: true },
        {
          index: 1,
          // What a tab suspender leaves behind. ADR-023: the address inside it is
          // the tab, and the restore has to open that.
          url: "chrome-extension://ahkbmjhfoplmfkpncgoedjgkajkehcgo/suspended.html#ttl=%F0%9F%92%A4%20Parked&pos=0&uri=https://example.com/was-suspended",
          title: "💤 Parked",
        },
      ],
    },
  ],
};

/** The folded list of notes under the restore report, opened so it can be read. */
async function managerIssueText(page) {
  const details = await page.$("#restore-issues details");
  if (!details) return "";
  await details.evaluate((node) => node.setAttribute("open", "open"));
  return (await page.textContent("#restore-issues")) ?? "";
}

const failures = [];
function check(name, condition, detail) {
  if (condition) console.log(`  ok    ${name}`);
  else {
    console.error(`  FAIL  ${name}${detail ? `: ${detail}` : ""}`);
    failures.push(name);
  }
}

/**
 * Waits for every running transition to finish. Colour changes take --dur-fast,
 * and a screenshot or a computed style read inside that window reports the
 * colour being left behind: a dark shot taken this way shows light button text
 * and reads as a theme bug that is not there.
 */
async function settle(page) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
}

/*
 * No test run may start a desktop application. The mail fallback test used to
 * open the maintainer's mail client on every run, and the first fix, a Chromium
 * preference, was measured not to stop it. See scripts/lib/no-mail-client.mjs
 * for what does, and why.
 */
const desktop = await quietDesktop();

const profile = await mkdtemp(path.join(tmpdir(), "tabspack-profile-"));
await rm(shots, { recursive: true, force: true });
await mkdir(shots, { recursive: true });

const extension = path.join(root, "dist", "chrome");
/**
 * Playwright's bundled Chromium is used rather than the system Chrome, because
 * current Chrome releases ignore --load-extension entirely, and rather than the
 * bundled headless shell, which cannot load extensions at all. Extensions also
 * require a persistent context, never a plain browser launch.
 */
const executablePath = findBundledChromium();
const context = await chromium.launchPersistentContext(profile, {
  ...(executablePath ? { executablePath } : { channel: "chrome" }),
  headless: !headed,
  env: desktop.env,
  args: [
    // Recent Chrome ignores --load-extension unless this hardening feature is
    // turned off. Without it the browser starts with no extension at all.
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
  ],
});

/*
 * T-719: a default install makes no sync request. Every request to the sync
 * host from any page of this context is recorded and refused, and the count
 * is checked at the end of the run. Service worker requests are included where
 * Playwright can see them, which is what the environment flag at the top asks.
 */
const syncRequests = [];
await context.route("https://tabspack-sync.palworks.ai/**", async (route) => {
  syncRequests.push(route.request().url());
  await route.abort();
});
context.on("request", (request) => {
  if (request.url().startsWith("https://tabspack-sync.palworks.ai")) syncRequests.push(request.url());
});

try {
  // An unpacked extension's id is derived from its absolute path, so it can be
  // computed rather than waited for: in headless Chrome the service worker may
  // not start until a page wakes it.
  const extensionId = unpackedExtensionId(extension);
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 5_000 }).catch(() => null));
  console.log(`smoke: extension ${extensionId}${worker ? " (service worker running)" : ""}`);

  // A session worth exporting: three tabs, one of them pinned by the browser.
  const pages = [
    "https://example.com/one",
    "https://example.com/two",
    "https://example.com/three",
  ];
  for (const url of pages) {
    const page = await context.newPage();
    await page.route("**/*", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: `<title>${url}</title>ok` }),
    );
    await page.goto(url).catch(() => undefined);
  }

  const popup = await context.newPage();
  const errors = [];
  popup.on("pageerror", (error) => errors.push(String(error)));
  popup.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => !document.querySelector("#export")?.hasAttribute("disabled"), {
    timeout: 10_000,
  });

  const summary = await popup.textContent("#summary");
  const exportLabel = await popup.textContent("#export");
  check("popup reports a tab count", /\d+ tabs?/.test(summary ?? ""), summary ?? "");
  check("primary button names the action and the count", /^Export \d+ tabs?$/.test(exportLabel ?? ""), exportLabel ?? "");
  check("popup loads without a console error", errors.length === 0, errors[0]);

  await popup.screenshot({ path: path.join(shots, "popup-light.png") });
  await popup.emulateMedia({ colorScheme: "dark" });
  await settle(popup);
  await popup.screenshot({ path: path.join(shots, "popup-dark.png") });
  // A page can go dark while a control does not: the tokens are on :root, but a
  // button's own colour and border are separate declarations that read them.
  const darkInk = await popup.evaluate(() => {
    const style = getComputedStyle(document.querySelector("#import"));
    return `${style.color} on ${style.borderColor}`;
  });
  check("dark reaches a button's own ink and border, not only the page", darkInk === "rgb(232, 234, 237) on rgb(118, 125, 138)", darkInk);
  await popup.emulateMedia({ colorScheme: "light" });
  await settle(popup);

  /*
   * T-721: the popup's theme button steps System, Light, Dark, stores each
   * step, and says which one is in force in its name.
   */
  const popupThemeName = await popup.getAttribute("#theme-cycle", "aria-label");
  check("the popup's theme button names the theme in force", popupThemeName === "Theme: System. Change theme", popupThemeName ?? "");
  await popup.click("#theme-cycle");
  await popup.waitForFunction(() => document.documentElement.dataset.theme === "light", null, { timeout: 5_000 });
  const popupStored = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings?.theme);
  check(
    "one press steps to Light, applies it and stores it",
    popupStored === "light" && (await popup.getAttribute("#theme-cycle", "aria-label")) === "Theme: Light. Change theme",
    String(popupStored),
  );
  await popup.click("#theme-cycle");
  await popup.click("#theme-cycle");
  await popup.waitForFunction(() => document.documentElement.dataset.theme === undefined, null, { timeout: 5_000 });
  check("and two more come back round to System", (await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings?.theme)) === "system");
  const popupTargets = await popup.$$eval("#theme-cycle, #open-settings", (nodes) =>
    nodes.map((node) => `${node.getBoundingClientRect().width}x${node.getBoundingClientRect().height}`),
  );
  check("both header buttons are 40px targets", popupTargets.every((size) => size === "40x40"), popupTargets.join(", "));

  // Keyboard path: the segmented control must behave like a radio group.
  await popup.focus("#scope button[aria-checked='true']");
  await popup.keyboard.press("ArrowRight");
  const checked = await popup.getAttribute("#scope button[data-value='current_window']", "aria-checked");
  check("arrow keys move the segmented selection", checked === "true", `aria-checked=${checked}`);

  const download = popup.waitForEvent("download", { timeout: 15_000 });
  await popup.click("#export");
  const file = await download;

  /**
   * The on disk name cannot be observed here: Playwright intercepts downloads
   * and renames them into its own artifacts directory, and the blob URL's
   * suggested name is a UUID either way. What this check can prove is that the
   * download was started by this extension through the downloads API rather
   * than by an anchor fallback. The filename itself is covered deterministically
   * by the naming unit tests.
   */
  let record = null;
  if (worker) {
    for (let attempt = 0; attempt < 40 && !record; attempt += 1) {
      record = await worker.evaluate(async () => {
        const items = await chrome.downloads.search({ orderBy: ["-startTime"], limit: 1 });
        const item = items[0];
        return item ? { byExtensionId: item.byExtensionId ?? null, state: item.state } : null;
      });
      if (!record) await popup.waitForTimeout(250);
    }
  }
  check(
    "export starts a download through the downloads API",
    record !== null && record.byExtensionId === extensionId,
    JSON.stringify(record),
  );

  const stream = await file.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  check("the file declares the format and version", parsed.format === "tabspack" && parsed.schemaVersion === 1);
  check("the file carries the open tabs", (parsed.counts?.tabs ?? 0) >= 3, JSON.stringify(parsed.counts));
  check(
    "provenance names the browser it came from",
    typeof parsed.source?.browser === "string" && parsed.source.browser.length > 0,
    JSON.stringify(parsed.source),
  );

  await popup.waitForSelector("#report .headline");
  const report = await popup.textContent("#report");
  check("the report states the outcome", /Saved \d+ tabs?/.test(report ?? ""), report ?? "");
  check(
    "a successful export is reported as a success, not a warning",
    (await popup.getAttribute("#report", "data-tone")) === "success",
    (await popup.getAttribute("#report", "data-tone")) ?? "",
  );
  await popup.screenshot({ path: path.join(shots, "popup-after-export.png") });

  /*
   * The toolbar, which is the only surface a user sees when the page that did
   * the work is behind another window: ADR-033.
   */
  const toolbar = await worker.evaluate(async () => ({
    text: await chrome.action.getBadgeText({}),
    colour: await chrome.action.getBadgeBackgroundColor({}),
    title: await chrome.action.getTitle({}),
  }));
  check(
    "the toolbar badge carries the count in the success colour",
    /^\d+$/.test(toolbar.text) && JSON.stringify(toolbar.colour) === JSON.stringify([21, 128, 61, 255]),
    `${toolbar.text} ${JSON.stringify(toolbar.colour)}`,
  );
  check(
    "the toolbar tooltip says what happened, with the file name",
    /^Exported \d+ tabs? to .+\.tabspack\.json$/.test(toolbar.title),
    toolbar.title,
  );

  /**
   * The popup's two ways out. Import cannot happen in a popup at all, so the
   * button has to land on the import task with the picker ready; the gear has to
   * reach the settings page. Both are one click from the launcher, so both are
   * checked here rather than assumed.
   */
  const arriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#import");
  const handoff = await arriving;
  await handoff.waitForLoadState("domcontentloaded");
  await handoff
    .waitForFunction(() => document.querySelector("#tab-import")?.getAttribute("aria-selected") === "true", {
      timeout: 10_000,
    })
    .catch(() => undefined);
  const onImport = await handoff.getAttribute("#tab-import", "aria-selected");
  check("import in the popup opens the manager on the import task", onImport === "true", `aria-selected=${onImport}`);
  check("the address names the pane, so a reload comes back to it", handoff.url().endsWith("#import"), handoff.url());
  const landedOn = await handoff.evaluate(() => document.activeElement?.id ?? "");
  check("the import task arrives with the file button focused", landedOn === "choose-file", landedOn);
  await handoff.close();

  /* T-719: Other devices, as a fresh install shows them: signed out --------- */
  await popup.waitForFunction(() => !document.querySelector("#sync-action")?.hidden, { timeout: 10_000 }).catch(() => undefined);
  check("the popup shows an Other devices section", await popup.isVisible("#sync"));
  const syncAction = (await popup.textContent("#sync-action")) ?? "";
  check("signed out, it offers to turn sync on, with a label", syncAction === "Turn on sync", syncAction);
  const actionHeight = await popup.evaluate(() => document.querySelector("#sync-action")?.getBoundingClientRect().height ?? 0);
  check("that button is at least a 40px target", actionHeight >= 40, String(actionHeight));
  check("and no device rows are shown", (await popup.$$("#sync-list li")).length === 0);

  const devicesArriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#sync-action");
  const devicesPage = await devicesArriving;
  await devicesPage.waitForLoadState("domcontentloaded");
  await devicesPage
    .waitForFunction(() => document.querySelector("#tab-devices")?.getAttribute("aria-selected") === "true", {
      timeout: 10_000,
    })
    .catch(() => undefined);
  const onDevices = await devicesPage.getAttribute("#tab-devices", "aria-selected");
  check(
    "Turn on sync opens the manager on the Devices pane",
    devicesPage.url().endsWith("/manager.html#devices") && onDevices === "true",
    `${devicesPage.url()} aria-selected=${onDevices}`,
  );
  await devicesPage.waitForSelector("#sync-signin:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
  check("signed out, the pane is the sign in, step 1 of 2", (await devicesPage.textContent("#sync-step")) === "Step 1 of 2");
  check(
    "the device list and the account card wait for a sign in",
    (await devicesPage.isHidden("#sync-devices")) && (await devicesPage.isHidden("#sync-account")),
  );
  check("Email me a code waits for an address", await devicesPage.isDisabled("#sync-email-send"));
  await devicesPage.fill("#sync-email", "not-an-address");
  check("a malformed address keeps it waiting", await devicesPage.isDisabled("#sync-email-send"));
  await devicesPage.fill("#sync-email", "someone@example.com");
  check("a real address enables it", !(await devicesPage.isDisabled("#sync-email-send")));
  check(
    "the T-718 question is gone",
    (await devicesPage.$("#devices-scenario")) === null && (await devicesPage.$("#devices-founding")) === null,
  );
  await devicesPage.screenshot({ path: path.join(shots, "devices-signed-out.png"), fullPage: true });
  // T-720: the code field is a 200 by 52 box, not the 180px square a flex
  // basis once made of it inside the column form.
  const codeBox = await devicesPage.evaluate(() => {
    const form = document.querySelector("#sync-code-form");
    form.hidden = false;
    const box = document.querySelector("#sync-code").getBoundingClientRect();
    form.hidden = true;
    return { width: Math.round(box.width), height: Math.round(box.height) };
  });
  check("the code field is 200 wide and 52 tall", codeBox.width === 200 && codeBox.height === 52, JSON.stringify(codeBox));
  check("no passphrase field is left in the pane", (await devicesPage.$("#sync-pass")) === null);
  /*
   * Email me a code is deliberately not pressed: with no host permission Chrome
   * puts up its own bubble, which no script can answer, and a smoke run must
   * not ask a real server to send mail. scripts/e2e-sync.mjs covers sign in.
   */
  const syncHost = await devicesPage.evaluate(() =>
    chrome.permissions.contains({ origins: ["https://tabspack-sync.palworks.ai/*"] }).catch(() => false),
  );
  check("a fresh install holds no permission for the sync host", syncHost === false, String(syncHost));
  await devicesPage.close();

  const settingsArriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#open-settings");
  const settingsPage = await settingsArriving;
  await settingsPage.waitForLoadState("domcontentloaded");
  await settingsPage
    .waitForFunction(() => document.querySelector("#tab-settings")?.getAttribute("aria-selected") === "true", {
      timeout: 10_000,
    })
    .catch(() => undefined);
  const onSettings = await settingsPage.getAttribute("#tab-settings", "aria-selected");
  check(
    "the gear opens the manager on the settings pane",
    settingsPage.url().endsWith("/manager.html#settings") && onSettings === "true",
    `${settingsPage.url()} aria-selected=${onSettings}`,
  );
  await settingsPage.close();

  const manager = await context.newPage();
  const managerErrors = [];
  manager.on("pageerror", (error) => managerErrors.push(String(error)));
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await manager.waitForFunction(() => !document.querySelector("#export")?.hasAttribute("disabled"), {
    timeout: 10_000,
  });
  await manager.setViewportSize({ width: 1100, height: 900 });
  check("manager loads without a console error", managerErrors.length === 0, managerErrors[0]);

  const incognitoDisabled = await manager.isDisabled("#opt-incognito");
  const incognitoHint = await manager.textContent("#incognito-hint");
  check(
    "private windows is disabled with a stated reason",
    incognitoDisabled && (incognitoHint ?? "").length > 0,
    incognitoHint ?? "",
  );

  /*
   * Tab age, B-202. A fresh profile is the strongest case for the half of this
   * feature that matters: every tab was opened seconds ago, so the honest answer
   * is to say nothing and remove nothing. A feature that reported ages here, or
   * dropped a tab here, would be wrong in the direction that loses data.
   */
  const beforeStale = await manager.textContent("#summary");
  check("no age line when every tab is recent", await manager.isHidden("#age"), beforeStale ?? "");
  check("the age window is dead until the filter is on", await manager.isDisabled("#opt-stale-days"));
  check("the exemptions are not stated until they apply", await manager.isHidden("#stale-hint"));

  await manager.click("#opt-stale");
  await manager.waitForFunction(() => document.querySelector("#opt-stale-days")?.disabled === false, {
    timeout: 10_000,
  });
  check("ticking the filter wakes the window", !(await manager.isDisabled("#opt-stale-days")));
  check("and states the two exemptions", await manager.isVisible("#stale-hint"));
  check(
    "the window defaults to 3 months",
    (await manager.inputValue("#opt-stale-days")) === "90",
    await manager.inputValue("#opt-stale-days"),
  );
  const afterStale = await manager.textContent("#summary");
  check(
    "a filter for tabs older than 3 months removes none of today's tabs",
    afterStale === beforeStale,
    `${beforeStale} then ${afterStale}`,
  );

  // 320 px is the narrowest viewport the design contract covers, and the field
  // is a label plus a select that must wrap as one unit rather than overflow.
  await manager.setViewportSize({ width: 320, height: 900 });
  const narrowOverflow = await manager.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  check("the export pane does not scroll sideways at 320 px", narrowOverflow <= 0, `${narrowOverflow} px`);
  await manager.screenshot({ path: path.join(shots, "manager-stale-320.png"), fullPage: true });
  await manager.setViewportSize({ width: 1100, height: 900 });

  /*
   * The one link a fresh profile cannot exercise: the sentence for a tab that is
   * genuinely old. No test profile can hold a tab from three months ago, so the
   * count and the wording are proved separately. The counts are unit tested; this
   * asks the browser to render the phrase with a substitution, which is the only
   * part that could fail silently and show a raw key to a user.
   */
  const agePhrases = await manager.evaluate(() => [
    chrome.i18n.getMessage("unit_age_older_other", ["47"]),
    chrome.i18n.getMessage("unit_age_unknown_other", ["8"]),
    chrome.i18n.getMessage("unit_removed_stale_other", ["47"]),
  ]);
  check(
    "the age phrases render with their count, not as a raw key",
    agePhrases.every((phrase) => /\d/.test(phrase) && !phrase.startsWith("unit_")),
    agePhrases.join(" | "),
  );

  await manager.click("#opt-stale");
  await manager.waitForFunction(() => document.querySelector("#opt-stale-days")?.disabled === true, {
    timeout: 10_000,
  });
  check("unticking puts it back to off", await manager.isHidden("#stale-hint"));

  /*
   * The export preview: the tabs the file will hold, as a tree, where unticking
   * a tab leaves it out of the export. The export collects the tabs again, so
   * this proves the untick survives that, not just that the tree repaints.
   */
  const exportRows = await manager.$$eval("#export-tree .tree-row.kind-tab .tree-detail", (nodes) =>
    nodes.map((node) => node.textContent ?? ""),
  );
  check(
    "the export preview lists the tabs in scope",
    ["example.com/one", "example.com/two", "example.com/three"].every((url) => exportRows.includes(url)),
    exportRows.join(", "),
  );
  const uncheckedFill = await manager.evaluate(() => {
    const box = [...document.querySelectorAll("#export-body input[type=checkbox]")].find((node) => !node.checked && !node.disabled);
    return box ? getComputedStyle(box).backgroundColor : "none";
  });
  check("an unticked box is an empty light box, not a filled one", uncheckedFill === "rgb(255, 255, 255)", uncheckedFill);
  const labelBefore = (await manager.textContent("#export")) ?? "";
  await manager.click("#export-tree .tree-row.kind-tab:has(.tree-detail:text-is('example.com/two'))");
  const labelAfter = (await manager.textContent("#export")) ?? "";
  const countOf = (label) => Number((/\d+/.exec(label) ?? ["0"])[0]);
  check(
    "unticking a tab takes one off the export button",
    countOf(labelAfter) === countOf(labelBefore) - 1,
    `${labelBefore} then ${labelAfter}`,
  );

  await manager.click("#copy");
  // A textarea's value is not a child node, so :empty never changes: poll the
  // value instead.
  await manager.waitForFunction(
    () => (document.querySelector("#output")?.value ?? "").length > 0,
    { timeout: 10_000 },
  );
  const output = await manager.inputValue("#output");
  await manager.waitForSelector("#report .headline", { timeout: 10_000 });
  const managerReport = await manager.textContent("#report");
  check(
    "the manager states the outcome of a copy",
    /Copied \d+ tabs?/.test(managerReport ?? ""),
    managerReport ?? "",
  );
  check("the output panel shows the exact bytes", output.trimStart().startsWith("{"), output.slice(0, 40));
  check("the unticked tab is not in the file", !output.includes("example.com/two") && output.includes("example.com/one"));
  check("and the report says it was left out", /you unticked/.test(managerReport ?? ""), managerReport ?? "");
  check(
    "the settings fold to one line after an export",
    (await manager.isHidden("#export-body")) && (await manager.isVisible("#settings-toggle")) &&
      ((await manager.textContent("#settings-summary")) ?? "").length > 0,
    (await manager.textContent("#settings-summary")) ?? "",
  );
  await manager.click("#settings-toggle");
  check("and one button opens them again", await manager.isVisible("#export-body"));
  await manager.click("#export-tree .tree-row.kind-tab:has(.tree-detail:text-is('example.com/two'))");
  await manager.screenshot({ path: path.join(shots, "manager-light.png"), fullPage: true });
  await manager.emulateMedia({ colorScheme: "dark" });
  await settle(manager);
  await manager.screenshot({ path: path.join(shots, "manager-dark.png"), fullPage: true });
  await manager.emulateMedia({ colorScheme: "light" });

  /* Import and restore, M2 ------------------------------------------------ */

  const packPath = path.join(root, ".tmp", "smoke", "smoke.tabspack.json");
  await mkdir(path.dirname(packPath), { recursive: true });
  await writeFile(packPath, `${JSON.stringify(SMOKE_PACK, null, 2)}\n`, "utf8");

  await manager.click("#tab-import");
  check(
    "the import task opens",
    (await manager.isVisible("#dropzone")) && !(await manager.isVisible("#panel-export")),
  );

  await manager.setInputFiles("#file", packPath);
  await manager.waitForSelector("#preview:not([hidden])", { timeout: 10_000 });
  const fileMeta = await manager.textContent("#file-meta");
  check(
    "the preview states what is in the file",
    /2 windows · 7 tabs · 1 group/.test(fileMeta ?? ""),
    fileMeta ?? "",
  );
  check(
    "a suspended tab is recovered on import, and the file line says so",
    /1 recovered from a tab suspender/.test(fileMeta ?? ""),
    fileMeta ?? "",
  );
  const previewUrls = await manager.$$eval("#tree .tree-row .tree-detail", (nodes) =>
    nodes.map((node) => node.textContent ?? ""),
  );
  check(
    "the preview shows the real address, not the suspender's",
    previewUrls.some((url) => url.includes("example.com/was-suspended")) &&
      previewUrls.every((url) => !url.includes("suspended.html")),
    previewUrls.join(" "),
  );

  const rows = await manager.$$eval("#tree .tree-row", (nodes) =>
    nodes.map((node) => ({
      kind: node.className,
      checked: node.getAttribute("aria-checked"),
      text: node.textContent ?? "",
    })),
  );
  check("the preview tree renders the pack", rows.length >= 6, `${rows.length} rows`);

  /*
   * Twice in a row, because a user reported an import that read the file and
   * then showed no list, and had to be repeated to work. The preview is now
   * revealed before the tree measures itself, and a throw anywhere in the read
   * reaches the screen instead of becoming an unhandled rejection: ADR-031.
   */
  check(
    "the intake folds away once there is a pack to look at",
    (await manager.getAttribute("#intake", "data-collapsed")) === "true",
  );
  await manager.setInputFiles("#file", packPath);
  await manager.waitForSelector("#preview:not([hidden])", { timeout: 10_000 });
  const secondRows = await manager.$$eval("#tree .tree-row", (nodes) => nodes.length);
  check("a second import of the same file shows its list too", secondRows >= 6, `${secondRows} rows`);
  await manager.click("#intake-toggle");
  check(
    "choose another file brings the drop target back",
    (await manager.getAttribute("#intake", "data-collapsed")) === "false" &&
      (await manager.isVisible("#dropzone")),
  );
  await manager.setInputFiles("#file", packPath);
  await manager.waitForSelector("#preview:not([hidden])", { timeout: 10_000 });
  check(
    "an address no extension can open is flagged rather than hidden",
    rows.some((row) => row.text.includes("cannot be opened")),
    rows.map((row) => row.text).join(" | "),
  );
  const beforeSelection = await manager.textContent("#selection-count");
  check(
    "the selection count names what will be skipped and why",
    /7 of 7 selected · 1 will be skipped · 1 cannot be opened/.test(beforeSelection ?? ""),
    beforeSelection ?? "",
  );

  // Keyboard: one tab stop into the tree, then arrows and space.
  await manager.focus("#tree");
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press(" ");
  const afterKeyboard = await manager.textContent("#selection-count");
  const groupRowState = await manager.getAttribute("#tree .tree-row.kind-group", "aria-checked");
  check(
    "space on a group row deselects the whole group",
    /5 of 7 selected/.test(afterKeyboard ?? "") && groupRowState === "false",
    `${afterKeyboard ?? ""} aria-checked=${groupRowState}`,
  );
  await manager.keyboard.press(" ");
  check(
    "pressing it again selects the group back",
    /7 of 7 selected/.test((await manager.textContent("#selection-count")) ?? ""),
    (await manager.textContent("#selection-count")) ?? "",
  );

  /*
   * The callout is built in script now and shared with the export pane, so the
   * button is found inside it rather than by an id of its own: ADR-030.
   */
  let groupsAllowed = false;
  if (await manager.isVisible("#groups-permission")) {
    check(
      "the tab groups callout sits at the top of the pane, before the cards",
      await manager.evaluate(() => {
        const callout = document.querySelector("#groups-permission");
        const firstCard = document.querySelector("#panel-import .card");
        return Boolean(
          callout &&
            firstCard &&
            callout.classList.contains("callout") &&
            callout.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
    );
    manager.on("dialog", (dialog) => dialog.accept().catch(() => undefined));
    await manager.click("#groups-permission button");
    await manager.waitForTimeout(800);
    groupsAllowed = !(await manager.isVisible("#groups-permission"));
  } else {
    groupsAllowed = true;
  }
  const permissionState = await worker.evaluate(
    async () => await chrome.permissions.contains({ permissions: ["tabGroups"] }),
  );
  console.log(
    `smoke: tab groups permission ${groupsAllowed ? "granted" : "not granted"} (browser reports ${permissionState})`,
  );

  const restoreLabel = await manager.textContent("#restore");
  check("the restore button names what it will do", /^Restore 6 tabs$/.test(restoreLabel ?? ""), restoreLabel ?? "");

  /**
   * The shipped default is to restore every tab unloaded, ADR-024, and the
   * control has to arrive saying so. It is then turned off for the restore
   * itself, because `chrome.tabs.discard` takes this headless Chromium down on
   * the first call: measured, one tab is enough. That is a limit of the rig and
   * not of the product, it is recorded in docs/LIMITATIONS.md Table L3, and
   * unloading on a real browser is a line in the manual matrix, T-507.
   */
  check("restored tabs are unloaded by default", await manager.isChecked("#opt-unload"));
  check(
    "the threshold is disabled while everything is unloaded",
    await manager.isDisabled("#opt-threshold"),
  );
  await manager.uncheck("#opt-unload");
  await manager.waitForFunction(
    () => document.querySelector("#opt-threshold")?.hasAttribute("disabled") === false,
    { timeout: 5_000 },
  );

  const windowsBefore = await worker.evaluate(async () => (await chrome.windows.getAll({})).length);
  await manager.click("#restore");
  // The same live region carries progress first, so wait for the outcome itself.
  await manager.waitForFunction(
    () => /Restored/.test(document.querySelector("#restore-report")?.textContent ?? ""),
    { timeout: 30_000 },
  );
  const restoreReport = await manager.textContent("#restore-report");
  check("the restore report states the outcome", /Restored 6 tabs/.test(restoreReport ?? ""), restoreReport ?? "");

  const state = await worker.evaluate(async () => {
    const windows = await chrome.windows.getAll({ populate: true });
    const groups = chrome.tabGroups ? await chrome.tabGroups.query({}) : [];
    return {
      windows: windows.length,
      tabs: windows.flatMap((win) =>
        (win.tabs ?? []).map((tab) => ({
          url: tab.url || tab.pendingUrl || "",
          pinned: tab.pinned,
          index: tab.index,
          groupId: tab.groupId,
          windowId: tab.windowId,
        })),
      ),
      groups: groups.map((group) => ({ title: group.title, color: group.color, collapsed: group.collapsed })),
    };
  });

  check(
    "two new windows were opened",
    state.windows === windowsBefore + 2,
    `${windowsBefore} before, ${state.windows} after`,
  );
  const restoredUrls = state.tabs.map((tab) => tab.url);
  for (const url of [
    "https://example.com/pinned",
    "https://example.com/grouped-a",
    "https://example.com/grouped-b",
    "https://example.com/plain",
    "https://example.net/second-window",
    "https://example.com/was-suspended",
  ]) {
    check(`restored ${url}`, restoredUrls.some((candidate) => candidate.startsWith(url)), restoredUrls.join(" "));
  }
  check(
    "no suspender page was restored, only the page it stood for",
    restoredUrls.every((url) => !url.includes("suspended.html")),
    restoredUrls.join(" "),
  );
  check(
    "a chrome:// address was not restored",
    restoredUrls.every((url) => !url.startsWith("chrome://settings")),
    restoredUrls.join(" "),
  );
  const pinned = state.tabs.filter((tab) => tab.pinned);
  check(
    "the pinned tab is pinned and holds index 0",
    pinned.length === 1 && pinned[0].index === 0,
    JSON.stringify(pinned),
  );

  const grouped = state.tabs.filter((tab) => typeof tab.groupId === "number" && tab.groupId > -1);
  if (permissionState) {
    check(
      "the group is restored with its title and colour",
      state.groups.some((group) => group.title === "Reading" && group.color === "green"),
      JSON.stringify(state.groups),
    );
    check("both tabs of the group are in it", grouped.length === 2, JSON.stringify(grouped));
  } else {
    // Real behaviour found here: tabs.group needs no permission, so the tabs are
    // grouped, and only the title and colour are refused.
    check(
      "without the tab groups permission the tabs are still grouped and the report says what was lost",
      grouped.length === 2 && /titles and colours were not applied/.test(await managerIssueText(manager)),
      `${grouped.length} grouped, notes: ${(await managerIssueText(manager)).slice(0, 200)}`,
    );
  }

  // A tab opened by the extension in another window takes a moment to appear as
  // a page here, and reports no URL until it does.
  let placeholder = null;
  for (let attempt = 0; attempt < 40 && !placeholder; attempt += 1) {
    placeholder = context.pages().find((page) => page.url().includes("placeholder.html")) ?? null;
    if (!placeholder) await manager.waitForTimeout(250);
  }
  check("the placeholder page opened", placeholder !== null, context.pages().map((page) => page.url()).join(" "));
  if (placeholder) {
    await placeholder.waitForSelector(".url-address", { timeout: 10_000 });
    const listed = await placeholder.$$eval(".url-address", (nodes) => nodes.map((node) => node.textContent));
    check(
      "the placeholder page lists the address it could not open",
      listed.includes("chrome://settings/"),
      listed.join(" "),
    );
    const links = await placeholder.$$eval("a", (nodes) => nodes.length);
    check("the placeholder page has no links, so nothing dangerous is one click away", links === 0);
    await placeholder.screenshot({ path: path.join(shots, "placeholder.png"), fullPage: true });
  }

  /* Search and the foreign formats, M3 ----------------------------------- */

  await manager.fill("#tree-search", "grouped");
  const searching = await manager.textContent("#selection-count");
  const shownRows = await manager.$$eval("#tree .tree-row", (nodes) =>
    nodes.map((node) => node.textContent ?? ""),
  );
  check(
    "search narrows the tree to the matches and their windows",
    /2 shown/.test(searching ?? "") && shownRows.every((row) => !row.includes("Plain page")),
    `${searching ?? ""} | ${shownRows.join(" / ")}`,
  );
  await manager.click("#select-none");
  const afterNone = await manager.textContent("#selection-count");
  check(
    "select none acts on what the search shows, not on the whole pack",
    /5 of 7 selected/.test(afterNone ?? ""),
    afterNone ?? "",
  );
  await manager.fill("#tree-search", "");
  await manager.click("#select-all");

  const foreign = path.join(root, "test", "fixtures", "foreign", "onetab.txt");
  await manager.setInputFiles("#file", foreign);
  await manager.waitForFunction(
    () => /onetab\.txt · \d+ windows/.test(document.querySelector("#file-meta")?.textContent ?? ""),
    { timeout: 10_000 },
  );
  const foreignMeta = await manager.textContent("#file-meta");
  const foreignFidelity = await manager.textContent("#fidelity");
  check(
    "a OneTab export is recognised by its shape, under any name",
    /2 windows · 5 tabs/.test(foreignMeta ?? ""),
    foreignMeta ?? "",
  );
  check(
    "the preview states what the source format could not carry",
    /OneTab export/.test(foreignFidelity ?? "") && /Not carried by this format/.test(foreignFidelity ?? ""),
    foreignFidelity ?? "",
  );
  await manager.screenshot({ path: path.join(shots, "manager-foreign.png"), fullPage: true });

  await manager.setInputFiles("#file", packPath);
  await manager.waitForFunction(
    () => /7 tabs/.test(document.querySelector("#file-meta")?.textContent ?? ""),
    { timeout: 10_000 },
  );

  /**
   * NFR-005: the manager page opens a 5000 tab file. Measured here rather than
   * asserted, and it also proves the preview is virtualised: a tree holding five
   * thousand tabs must keep only a screenful of rows in the document.
   */
  const bigPack = path.join(root, "test", "fixtures", "synthetic", "synthetic-5000.tabspack.json");
  if (existsSync(bigPack)) {
    const started = Date.now();
    await manager.setInputFiles("#file", bigPack);
    await manager.waitForFunction(
      () => /5000 tabs/.test(document.querySelector("#file-meta")?.textContent ?? ""),
      { timeout: 60_000 },
    );
    const elapsed = Date.now() - started;
    const domRows = await manager.$$eval("#tree .tree-row", (nodes) => nodes.length);
    check(
      `a 5000 tab pack previews in ${elapsed} ms without freezing`,
      elapsed < 5_000,
      `${elapsed} ms`,
    );
    check(
      "the preview is virtualised, so only a screenful of rows is in the document",
      domRows > 0 && domRows < 80,
      `${domRows} rows in the document`,
    );
    const bigSelection = await manager.textContent("#selection-count");
    check("the selection count matches the file", /5000 of 5000 selected/.test(bigSelection ?? ""), bigSelection ?? "");
    await manager.setInputFiles("#file", packPath);
    await manager.waitForFunction(
      () => /7 tabs/.test(document.querySelector("#file-meta")?.textContent ?? ""),
      { timeout: 10_000 },
    );
  } else {
    console.log("smoke: no 5000 tab fixture, run npm run fixtures for the NFR-005 check");
  }

  /* Snapshots and keyboard commands, M4 ---------------------------------- */

  await manager.click("#tab-snapshots");
  check("the snapshots task opens", await manager.isVisible("#save-snapshot"));

  await manager.fill("#snapshot-name", "Smoke snapshot");
  await manager.click("#save-snapshot");
  await manager.waitForSelector(".snapshot", { timeout: 10_000 });
  const snapshotMeta = await manager.textContent(".snapshot-meta");
  const usageLine = await manager.textContent("#snapshot-usage");
  check(
    "a snapshot records the windows and tabs it saved",
    /\d+ windows? · \d+ tabs/.test(snapshotMeta ?? ""),
    snapshotMeta ?? "",
  );
  check("storage use is reported against the cap", /of about 10\.0 MB used/.test(usageLine ?? ""), usageLine ?? "");

  const stored = await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const index = all.snapshots ?? [];
    const bodies = Object.keys(all).filter((key) => key.startsWith("snapshot:"));
    return { entries: index.length, bodies: bodies.length, name: index[0]?.name ?? "" };
  });
  check(
    "the snapshot is in storage as an index entry and a body",
    stored.entries === 1 && stored.bodies === 1 && stored.name === "Smoke snapshot",
    JSON.stringify(stored),
  );

  /**
   * A keyboard command is fired by the browser itself, and no test driver can
   * press a browser level shortcut, so what is checked here is everything up to
   * that line: the commands are declared with their suggested keys, the browser
   * lists them where a user can rebind them, and the worker has a listener
   * waiting. Pressing the keys is a manual matrix case in docs/TESTING.md.
   */
  const listening = await worker.evaluate(() => chrome.commands.onCommand.hasListeners?.() ?? true);
  check("the worker is listening for keyboard commands", listening === true, String(listening));

  const declared = await worker.evaluate(async () =>
    (await chrome.commands.getAll())
      .filter((command) => !command.name.startsWith("_"))
      .map((command) => `${command.name}:${command.shortcut}`)
      .sort(),
  );
  check(
    "all three commands are declared with a shortcut the browser accepted",
    JSON.stringify(declared) ===
      JSON.stringify([
        "export-all-windows:Alt+Shift+E",
        "export-current-window:Alt+Shift+D",
        "save-snapshot:Alt+Shift+S",
      ]),
    JSON.stringify(declared),
  );

  await manager.click(".snapshot-actions button");
  await manager.waitForFunction(
    () => /Smoke snapshot/.test(document.querySelector("#file-meta")?.textContent ?? ""),
    { timeout: 10_000 },
  );
  check(
    "previewing a snapshot opens it in the import task, where the restore lives",
    await manager.isVisible("#tree"),
  );

  await manager.click("#tab-snapshots");
  await manager.screenshot({ path: path.join(shots, "manager-snapshots.png"), fullPage: true });
  /*
   * T-721: Preview and Export stay in sight, the other two are behind More,
   * and More says whether it is open.
   */
  check("compare and delete start behind More", await manager.isHidden(".snapshot-more-items"));
  await manager.click(".snapshot-more");
  check(
    "More opens them and says so",
    (await manager.isVisible(".snapshot-more-items")) &&
      (await manager.getAttribute(".snapshot-more", "aria-expanded")) === "true",
  );
  const tagsLabel = await manager.textContent(".snapshot-tags-label");
  check("the tags field carries a full label of its own", tagsLabel === "Tags", tagsLabel ?? "");
  await manager.click(".snapshot-actions button:last-child");
  const armed = await manager.textContent(".snapshot-actions button:last-child");
  check("deleting asks once before it deletes", /Delete for good/.test(armed ?? ""), armed ?? "");
  await manager.click(".snapshot-actions button:last-child");
  await manager.waitForFunction(() => document.querySelectorAll(".snapshot").length === 0, {
    timeout: 5_000,
  });
  const afterDelete = await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return {
      entries: (all.snapshots ?? []).length,
      bodies: Object.keys(all).filter((key) => key.startsWith("snapshot:")).length,
    };
  });
  check(
    "deleting removes the body as well as the list entry",
    afterDelete.entries === 0 && afterDelete.bodies === 0,
    JSON.stringify(afterDelete),
  );

  /*
   * M9 on the Snapshots pane: comparing (B-103), tidying (B-103), repeated
   * addresses (B-201) and combining (B-201), against real stored snapshots.
   * Three saves of one session and a fourth after a tab opens.
   */
  const saveNamed = async (name) => {
    const before = await manager.locator("#snapshot-list > li").count();
    await manager.fill("#snapshot-name", name);
    await manager.click("#save-snapshot");
    await manager.waitForFunction((n) => document.querySelectorAll("#snapshot-list > li").length === n, before + 1, { timeout: 10_000 });
  };
  await saveNamed("M9 one");
  await saveNamed("M9 two");
  await saveNamed("M9 three");
  const extraTab = await context.newPage();
  await extraTab.goto("https://example.com/four").catch(() => undefined);
  await manager.bringToFront();
  await saveNamed("M9 four");

  await manager.click("#snapshot-list > li:first-child .snapshot-more");
  await manager.click("#snapshot-list > li:first-child .snapshot-actions button:has-text('Compare')");
  await manager.waitForSelector("#snapshot-analysis:not([hidden])", { timeout: 5_000 });
  const compared = (await manager.textContent("#snapshot-analysis")) ?? "";
  check("comparing a snapshot with the one before names the tab added", /1 tab added/.test(compared), compared.slice(0, 120));

  await manager.click("#tidy-snapshots");
  await manager.waitForSelector("#snapshot-analysis .danger", { timeout: 5_000 });
  const tidyText = (await manager.textContent("#snapshot-analysis")) ?? "";
  check("tidy proposes the two unchanged snapshots, by name", /M9 one/.test(tidyText) && /M9 two/.test(tidyText) && !/M9 three/.test(tidyText), tidyText.slice(0, 160));
  await manager.click("#snapshot-analysis .danger");
  await manager.waitForFunction(() => document.querySelectorAll("#snapshot-list > li").length === 2, null, { timeout: 5_000 });
  check("and deletes only those, after the confirmation", true);

  await saveNamed("M9 five");
  await manager.click("#overlap-snapshots");
  await manager.waitForSelector("#snapshot-analysis:not([hidden])", { timeout: 5_000 });
  const overlapText = (await manager.textContent("#snapshot-analysis")) ?? "";
  check("repeated addresses are found across three snapshots", /addresses are in three or more snapshots/.test(overlapText), overlapText.slice(0, 120));

  const picks = manager.locator("#snapshot-list .snapshot-select");
  await picks.nth(0).check();
  await picks.nth(1).check();
  check("combine wakes once two snapshots are ticked", !(await manager.isDisabled("#combine-snapshots")));
  await manager.click("#combine-snapshots");
  await manager.waitForFunction(() => document.querySelectorAll("#snapshot-list > li").length === 4, null, { timeout: 5_000 });
  const combinedText = (await manager.textContent("#snapshot-analysis")) ?? "";
  check("combining saves one more snapshot and leaves the originals", /each address once/.test(combinedText), combinedText.slice(0, 120));
  await extraTab.close();

  /* Automatic protection: the settings reach the worker's alarms. */
  check("the recovery copy is on from install, with no prompt", await manager.isChecked("#opt-recovery"));
  await manager.check("#opt-recovery");
  await manager.selectOption("#opt-auto-interval", "1");
  await manager.waitForFunction(() => document.querySelector("#opt-auto-keep")?.disabled === false, null, { timeout: 5_000 });
  let alarm = null;
  for (let attempt = 0; attempt < 20 && !alarm; attempt += 1) {
    alarm = await worker.evaluate(async () => (await chrome.alarms.get("tabspack-auto")) ?? null);
    if (!alarm) await manager.waitForTimeout(150);
  }
  check("turning automatic snapshots on schedules the worker's alarm", alarm?.periodInMinutes === 60, JSON.stringify(alarm));
  await manager.selectOption("#opt-auto-interval", "0");
  await manager.uncheck("#opt-recovery");

  /*
   * The recovery offer, B-102. The worker's start check is proved in the unit
   * tests and in the matrix, where a real browser is killed and relaunched.
   * Here the offer it leaves is seeded, and the page has to show it, preview
   * exactly the missing tabs, and clear the toolbar when dismissed.
   */
  const lost = Array.from({ length: 12 }, (_, index) => ({ index, url: `https://lost.example/${index}`, title: `Lost ${index}` }));
  const lostPack = { format: "tabspack", schemaVersion: 1, exportedAt: "2026-09-27T10:00:00+00:00", windows: [{ id: "w1", tabs: lost }] };
  await worker.evaluate(async (text) => {
    await chrome.storage.local.set({
      recoveryPrevious: { capturedAt: Date.parse("2026-09-27T10:00:00Z"), signature: "x", windows: 1, tabs: 12, text },
      recoveryOffer: { capturedAt: Date.parse("2026-09-27T10:00:00Z"), missingTabs: 12, totalTabs: 12, wholeWindows: 1 },
    });
  }, JSON.stringify(lostPack));
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await manager.waitForSelector("#recovery-offer:not([hidden])", { timeout: 10_000 });
  const offerText = (await manager.textContent("#recovery-offer")) ?? "";
  check("a lost session is offered at the top of the manager, with its count", /12 tabs from your last session/.test(offerText), offerText.slice(0, 100));
  await manager.click("#recovery-offer .btn-primary");
  await manager.waitForFunction(() => /12 tabs/.test(document.querySelector("#file-meta")?.textContent ?? ""), null, { timeout: 10_000 });
  check("and opens in the import preview, not straight into the browser", await manager.isVisible("#preview"));
  const offerGone = await worker.evaluate(async () => (await chrome.storage.local.get("recoveryOffer")).recoveryOffer ?? null);
  check("acting on the offer clears it", offerGone === null, JSON.stringify(offerGone));

  /* Recent sessions, B-104: listed on the Snapshots pane, and one can be kept for good. */
  await worker.evaluate(async (text) => {
    const at = (hour) => Date.parse(`2026-09-2${hour}T18:00:00Z`);
    await chrome.storage.local.set({
      recoverySessions: [
        { capturedAt: at(7), signature: "r2", windows: 1, tabs: 12, text },
        { capturedAt: at(6), signature: "r1", windows: 1, tabs: 12, text },
      ],
    });
  }, JSON.stringify(lostPack));
  await manager.goto(`chrome-extension://${extensionId}/manager.html#snapshots`);
  await manager.waitForFunction(() => document.querySelectorAll("#recent-sessions > li.snapshot").length === 2, null, { timeout: 10_000 });
  check("recent sessions are listed on the Snapshots pane, newest first", true);
  await manager.locator("#recent-sessions > li.snapshot").first().getByRole("button", { name: "Keep as snapshot" }).click();
  await manager.waitForFunction(() => document.querySelectorAll("#recent-sessions > li.snapshot").length === 1, null, { timeout: 5_000 });
  // Filed under the time the session ended, so it sorts among the snapshots by that date.
  const names = await manager.$$eval("#snapshot-list .snapshot-name", (inputs) => inputs.map((input) => input.value));
  check("keeping one makes it a snapshot and takes it out of the rolling list", names.some((name) => /^Session until/.test(name)), names.join(" | "));
  // Leave the store as the rest of the run expects it: no snapshots, no offer.
  await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((key) => key.startsWith("snapshot:") || key.startsWith("recovery") || key === "snapshots" || key === "autoSnapshotState");
    await chrome.storage.local.remove(keys);
  });

  await manager.click("#tab-import");
  await manager.setInputFiles("#file", packPath);
  await manager.waitForFunction(
    () => /7 tabs/.test(document.querySelector("#file-meta")?.textContent ?? ""),
    { timeout: 10_000 },
  );

  await manager.screenshot({ path: path.join(shots, "manager-import.png"), fullPage: true });
  await manager.emulateMedia({ colorScheme: "dark" });
  await settle(manager);
  await manager.screenshot({ path: path.join(shots, "manager-import-dark.png"), fullPage: true });

  /* Settings and About, now panes of the manager page, M5 and T-511 -------- */

  const options = await context.newPage();
  const optionErrors = [];
  options.on("pageerror", (error) => optionErrors.push(String(error)));
  await options.goto(`chrome-extension://${extensionId}/manager.html#settings`);
  await options.waitForSelector("#opt-recover");
  await options.setViewportSize({ width: 1100, height: 1000 });
  check("the settings pane loads without a console error", optionErrors.length === 0, optionErrors[0]);

  const settingsPaneShown = await options.evaluate(
    () => document.querySelector("#panel-settings")?.hasAttribute("hidden") === false,
  );
  check("an address with #settings arrives on the settings pane", settingsPaneShown === true);

  const untranslated = await options.$$eval("[data-i18n]", (nodes) =>
    nodes.filter((node) => (node.textContent ?? "").trim() === (node.getAttribute("data-i18n") ?? "")).length,
  );
  check("every string on the page came from _locales", untranslated === 0, `${untranslated} keys showed as themselves`);

  /*
   * The settings a task owns stay with that task: there is exactly one widget
   * per setting now, which is the whole point of the merge. ADR-028.
   */
  const duplicated = await options.$$eval(
    "#panel-settings input, #panel-settings select",
    (nodes) => nodes.map((node) => node.id),
  );
  const alsoOnATask = await options.$$eval(
    "#panel-export input, #panel-export select, #panel-import input, #panel-import select",
    (nodes) => nodes.map((node) => node.id),
  );
  const overlap = duplicated.filter((id) => id !== "" && alsoOnATask.includes(id));
  check("no setting has a second widget on another pane", overlap.length === 0, overlap.join(", "));

  await options.waitForSelector("#shortcuts li");
  const shortcuts = await options.textContent("#shortcuts");
  check(
    "settings lists the keyboard shortcuts the browser reports",
    /Alt\+Shift\+E/.test(shortcuts ?? ""),
    shortcuts ?? "",
  );
  /*
   * Chromium has no API for its shortcut editor, but lets an extension open
   * the page itself; the adapter probes rather than asks which browser this is.
   */
  const shortcutsArriving = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
  await options.click("#shortcuts-change");
  const shortcutsPage = await shortcutsArriving;
  await shortcutsPage?.waitForLoadState("domcontentloaded").catch(() => undefined);
  check(
    "Change in browser opens the browser's own shortcuts page",
    (shortcutsPage?.url() ?? "").startsWith("chrome://extensions/shortcuts") && (await options.isHidden("#shortcuts-fallback")),
    shortcutsPage?.url() ?? "no page opened",
  );
  await shortcutsPage?.close();
  await options.click("#tab-about");
  const version = await options.textContent("#version");
  check("about names the version", /\d+\.\d+\.\d+/.test(version ?? ""), version ?? "");
  await options.click("#tab-settings");

  /* T-721: the settings pane as rows, and the theme in the header. */
  check("the Appearance card is gone from Settings", (await options.$("#panel-settings [data-value='dark']")) === null);
  const syncLine = await options.textContent("#settings-sync-status");
  check("the sync row says Off on a fresh install", syncLine === "Off", syncLine ?? "");
  await options.click("#settings-manage-devices");
  check(
    "Manage devices goes to the Devices pane",
    (await options.getAttribute("#tab-devices", "aria-selected")) === "true",
  );
  await options.click("#tab-settings");

  const recoverBefore = await options.getAttribute("#opt-recover", "aria-checked");
  await options.click("#opt-recover");
  await options.waitForTimeout(300);
  const recoverStored = await worker.evaluate(
    async () => (await chrome.storage.local.get("settings")).settings?.recoverSuspended,
  );
  check(
    "the suspended tabs switch flips and stores the setting",
    recoverBefore === "true" && recoverStored === false &&
      (await options.getAttribute("#opt-recover", "aria-checked")) === "false",
    `${recoverBefore} then ${recoverStored}`,
  );
  await options.click("#opt-recover");

  const speedNow = await options.getAttribute("#restore-speed button[aria-checked='true']", "data-value");
  check("restore speed reads Balanced on a fresh install", speedNow === "balanced", speedNow ?? "");
  await options.click("#restore-speed button[data-value='gentle']");
  await options.waitForTimeout(300);
  const gentle = await worker.evaluate(async () => {
    const stored = (await chrome.storage.local.get("settings")).settings;
    return `${stored?.restoreBatchSize}/${stored?.restoreDelayMs}`;
  });
  check("Gentle stores its pair of numbers", gentle === "4/150", gentle);
  check("and Custom is not offered while a preset is in force", await options.isHidden("#restore-speed button[data-value='custom']"));

  await options.click("#theme-switch button[data-value='dark']");
  // The controls transition for 120 ms, and a screenshot taken inside that reads
  // as a bug in every later review of it.
  await options.waitForTimeout(400);
  const themed = await options.getAttribute("html", "data-theme");
  const background = await options.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const selected = await options.$$eval("#theme-switch button", (nodes) =>
    nodes.filter((node) => node.getAttribute("aria-checked") === "true").map((node) => node.dataset.value),
  );
  check(
    "choosing dark applies it at once, and the control says so",
    themed === "dark" && background === "rgb(22, 24, 28)" && selected.join() === "dark",
    `${themed} ${background} ${selected.join()}`,
  );
  await options.screenshot({ path: path.join(shots, "settings-dark.png"), fullPage: true });

  await options.click("#theme-switch button[data-value='light']");
  const storedTheme = await worker.evaluate(
    async () => (await chrome.storage.local.get("settings")).settings?.theme,
  );
  check("the choice is stored", storedTheme === "light", String(storedTheme));

  await options.click("#speed-custom > summary");
  await options.fill("#opt-batch", "7");
  await options.dispatchEvent("#opt-batch", "change");
  await options.waitForTimeout(300);
  const batch = await worker.evaluate(
    async () => (await chrome.storage.local.get("settings")).settings?.restoreBatchSize,
  );
  check("a number setting is stored as a number", batch === 7, String(batch));
  check(
    "a pair that matches no preset shows as Custom",
    (await options.getAttribute("#restore-speed button[aria-checked='true']", "data-value")) === "custom" &&
      (await options.isVisible("#restore-speed button[data-value='custom']")),
  );

  await options.fill("#opt-batch", "99999");
  await options.dispatchEvent("#opt-batch", "change");
  await options.waitForTimeout(300);
  const clamped = await options.inputValue("#opt-batch");
  check(
    "a number outside its range falls back to the default and the field says so",
    clamped === "8",
    clamped,
  );

  /* The restore settings are on the pane that restores, and they persist. */
  await options.click("#tab-import");
  await options.setInputFiles("#file", packPath);
  await options.waitForSelector("#preview:not([hidden])");
  await options.uncheck("#opt-placeholder");
  await options.waitForTimeout(300);
  const placeholderOff = await worker.evaluate(
    async () => (await chrome.storage.local.get("settings")).settings?.openPlaceholder,
  );
  check("a restore setting is saved from the pane that uses it", placeholderOff === false, String(placeholderOff));
  await options.check("#opt-placeholder");
  await options.click("#tab-settings");

  await options.click("#reset");
  await options.waitForTimeout(300);
  const afterReset = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  check(
    "reset puts every setting back",
    afterReset?.theme === "system" && afterReset?.restoreBatchSize === 8 && afterReset?.openPlaceholder === true,
    JSON.stringify(afterReset),
  );
  await options.screenshot({ path: path.join(shots, "settings-light.png"), fullPage: true });
  check(
    "the header switch follows the reset back to System",
    (await options.getAttribute("#theme-switch button[aria-checked='true']", "data-value")) === "system",
  );
  await options.click("#settings-report .undo");
  await options.waitForTimeout(300);
  const afterUndo = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  check(
    "Undo puts back the settings the reset replaced",
    afterUndo?.theme === "light" && afterUndo?.restoreBatchSize === 8 && afterUndo?.restoreDelayMs === 150,
    JSON.stringify(afterUndo),
  );
  await options.click("#reset");
  await options.waitForTimeout(300);

  /*
   * T-721: a phone. No pane may scroll sideways at 360 or at 320, the rail is a
   * row of chips, and every chip is a 40px target.
   */
  for (const width of [360, 320]) {
    await options.setViewportSize({ width, height: 800 });
    const sideways = [];
    for (const pane of ["export", "import", "snapshots", "devices", "settings", "support", "about"]) {
      await options.click(`#tab-${pane}`);
      const over = await options.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) sideways.push(`${pane} ${over}px`);
    }
    check(`no pane scrolls sideways at ${width} px`, sideways.length === 0, sideways.join(", "));
  }
  const chips = await options.$$eval("#tasks .tab", (nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  check("the rail's chips are 40px targets on a phone", chips.every((height) => height >= 40), chips.join(", "));
  check("the header shows one theme button on a phone", (await options.isVisible("#theme-cycle")) && (await options.isHidden("#theme-switch")));
  await options.setViewportSize({ width: 1100, height: 1000 });
  await options.click("#tab-settings");

  /* Support, with the extension as it installs: no host permission ------- */
  await options.click("#tab-support");
  const sendOff = await options.isDisabled("#support-send");
  const mailOff = await options.isDisabled("#support-mail");
  check("neither send is offered until there is something to send", sendOff && mailOff);

  await options.fill("#support-message", "The preview did not appear after I chose a file.");
  await options.waitForTimeout(150);
  check("a real message enables both routes", !(await options.isDisabled("#support-send")));

  await options.fill("#support-reply", "not-an-address");
  await options.waitForTimeout(150);
  check(
    "a malformed reply address blocks both routes, not just one",
    (await options.isDisabled("#support-send")) && (await options.isDisabled("#support-mail")),
  );
  await options.fill("#support-reply", "someone@example.com");
  await options.waitForTimeout(150);
  check("a good one unblocks them", !(await options.isDisabled("#support-send")));

  const diagnostics = (await options.textContent("#support-diagnostics")) ?? "";
  check("the diagnostics name the browser", /Chrom/i.test(diagnostics), diagnostics);
  check(
    "and carry nothing about the tabs",
    !/example\.com|http/i.test(diagnostics) && !/\b\d+ tabs?\b/i.test(diagnostics),
    diagnostics,
  );

  /*
   * Send is deliberately not pressed here. With no host permission Chrome puts
   * up its own permission bubble, which is browser chrome no script can answer,
   * so the granted path is exercised in a second context below where the host
   * is already held. What is checked here is the route that needs nothing.
   */
  const noHost = await options.evaluate(() =>
    chrome.permissions.contains({ origins: ["https://tabspack-support.palworks.ai/*"] }),
  );
  check("a default install holds no host permission at all", noHost === false, String(noHost));
  // Back to where the rest of this run expects to be.
  await options.click("#tab-settings");

  // T-501: a setting takes effect on a surface that is already open.
  await options.click("#theme-switch button[data-value='dark']");
  await manager.waitForFunction(() => document.documentElement.dataset.theme === "dark", {
    timeout: 5_000,
  });
  check("a setting changed here reaches a manager page that is already open", true);
  check(
    "and that page's own theme switch repaints to match",
    (await manager.getAttribute("#theme-switch button[aria-checked='true']", "data-value")) === "dark",
  );
  await options.click("#theme-switch button[data-value='system']");

  check("a fresh install made no request to the sync host", syncRequests.length === 0, syncRequests.join(", "));

  console.log(`smoke: screenshots in ${path.relative(root, shots)}`);
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}

/* The relay, in a browser that has already granted the host ---------------- */

/*
 * A second context, loading a copy of the build whose optional host permission
 * has been promoted to a required one. This is the only way to reach the code
 * that runs after a user has agreed: Chrome answers `permissions.request` with
 * its own bubble, which is browser chrome and no script can click it.
 *
 * What is being tested is real. `requestOrigins` runs, `contains` answers true,
 * and `sendViaRelay` makes an actual request out of an actual extension page.
 * Only the consent is simulated, and only because a machine cannot give it.
 * The relay itself is intercepted, because a smoke run must not mail anybody.
 */
{
  const granted = path.join(root, ".tmp", "smoke-ext-granted");
  await rm(granted, { recursive: true, force: true });
  await cp(extension, granted, { recursive: true });
  const manifestPath = path.join(granted, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_host_permissions;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const profile2 = await mkdtemp(path.join(tmpdir(), "tabspack-relay-"));
  const context2 = await chromium.launchPersistentContext(profile2, {
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    headless: !headed,
    env: desktop.env,
    args: [
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      `--disable-extensions-except=${granted}`,
      `--load-extension=${granted}`,
    ],
  });

  /** Every request the page made to the relay, and what the relay answered. */
  const seen = [];
  let answer = 200;
  await context2.route("https://tabspack-support.palworks.ai/**", async (route) => {
    seen.push({ url: route.request().url(), body: route.request().postData() });
    await route.fulfill({
      status: answer,
      contentType: "application/json",
      body: JSON.stringify({ ok: answer < 400 }),
    });
  });

  try {
    const id2 = unpackedExtensionId(granted);
    const page = await context2.newPage();
    await page.goto(`chrome-extension://${id2}/manager.html#support`);
    await page.waitForSelector("#support-send");

    await page.fill("#support-message", "The preview did not appear after I chose a file.");
    await page.fill("#support-reply", "someone@example.com");
    await page.waitForTimeout(150);
    await page.click("#support-send");
    await page.waitForFunction(() => /Sent/.test(document.querySelector("#support-report")?.textContent ?? ""), {
      timeout: 10_000,
    });

    check("a granted host sends, and the page says so", true, (await page.textContent("#support-report")) ?? "");
    check("the message box is cleared, so the same report cannot go twice", (await page.inputValue("#support-message")) === "");
    check("exactly one request left", seen.length === 1, String(seen.length));
    check("and it went to the pinned endpoint", seen[0]?.url === "https://tabspack-support.palworks.ai/v1/support", seen[0]?.url);

    const payload = JSON.parse(seen[0]?.body ?? "{}");
    check(
      "carrying exactly four fields",
      JSON.stringify(Object.keys(payload).sort()) === JSON.stringify(["body", "replyTo", "subject", "website"]),
      Object.keys(payload).join(","),
    );
    check("with the honeypot empty", payload.website === "");
    check(
      "and nothing about the tabs anywhere in it",
      !/example\.com\/one|example\.com\/two|favicon|windowId/i.test(seen[0]?.body ?? ""),
    );

    // A relay that refuses must not lose the message.
    answer = 500;
    await page.fill("#support-message", "A second report, for the failure path.");
    await page.waitForTimeout(150);
    await page.click("#support-send");
    await page.waitForFunction(
      () => /email app|clipboard/i.test(document.querySelector("#support-report")?.textContent ?? ""),
      { timeout: 10_000 },
    );
    check("a refusal falls back to the mail app rather than failing", true, (await page.textContent("#support-report")) ?? "");
    check(
      "and the message is still there to send",
      (await page.inputValue("#support-message")) === "A second report, for the failure path.",
    );
    // The handoff reached the desktop boundary, and stopped there. Before the
    // stand-ins, this is the line that opened the maintainer's mail client.
    const handed = await desktop.handedOff();
    const mail = handed.filter((line) => line.includes("mailto:"));
    check(
      "the fallback hands a mailto to the desktop, addressed to support",
      mail.length >= 1 && mail.every((line) => line.includes("mailto:support%40palworks.ai") || line.includes("mailto:support@palworks.ai")),
      mail[0]?.slice(0, 80) ?? "nothing handed off",
    );
    check(
      "and carries the message the user wrote",
      mail.some((line) => line.includes(encodeURIComponent("A second report, for the failure path."))),
    );
  } finally {
    await context2.close();
    await rm(profile2, { recursive: true, force: true });
    await rm(granted, { recursive: true, force: true });
  }
}

if (failures.length > 0) {
  console.error(`\nsmoke: ${failures.length} check${failures.length === 1 ? "" : "s"} failed`);
  process.exit(1);
}
console.log("smoke: all checks passed");
