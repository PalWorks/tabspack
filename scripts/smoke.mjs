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
   * button lands on Sessions with the Import icon focused; the gear has to
   * reach the settings page. Both are one click from the launcher.
   */
  const arriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#import");
  const handoff = await arriving;
  await handoff.waitForLoadState("domcontentloaded");
  await handoff
    .waitForFunction(() => document.activeElement?.id === "import-file", { timeout: 10_000 })
    .catch(() => undefined);
  const onSessions = await handoff.getAttribute("#tab-sessions", "aria-selected");
  check("import in the popup opens the manager on Sessions", onSessions === "true", `aria-selected=${onSessions}`);
  const landedOn = await handoff.evaluate(() => document.activeElement?.id ?? "");
  check("and arrives with the Import icon focused, one key from the file picker", landedOn === "import-file", landedOn);
  check("the address is cleaned, so a reload does not repeat the hand-off", !handoff.url().includes("#import"), handoff.url());
  await handoff.close();

  /* T-719: Other devices, as a fresh install shows them: signed out --------- */
  await popup.waitForFunction(() => !document.querySelector("#sync-action")?.hidden, { timeout: 10_000 }).catch(() => undefined);
  check("the popup shows an Other devices section", await popup.isVisible("#sync"));
  const syncAction = (await popup.textContent("#sync-action")) ?? "";
  check("signed out, it offers to turn sync on, with a label", syncAction === "Turn on sync", syncAction);
  const actionHeight = await popup.evaluate(() => document.querySelector("#sync-action")?.getBoundingClientRect().height ?? 0);
  check("that button is at least a 40px target", actionHeight >= 40, String(actionHeight));
  check("and no device rows are shown", (await popup.$$("#sync-list li")).length === 0);

  const syncArriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#sync-action");
  const syncPage = await syncArriving;
  await syncPage.waitForLoadState("domcontentloaded");
  await syncPage
    .waitForFunction(() => document.querySelector("#tab-settings")?.getAttribute("aria-selected") === "true", {
      timeout: 10_000,
    })
    .catch(() => undefined);
  check(
    "Turn on sync opens the manager on Settings, where sync now lives (T-722)",
    syncPage.url().endsWith("/manager.html#settings") && (await syncPage.getAttribute("#tab-settings", "aria-selected")) === "true",
    syncPage.url(),
  );
  await syncPage.waitForSelector("#sync-signin:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
  check("signed out, sync is the sign in, step 1 of 2", (await syncPage.textContent("#sync-step")) === "Step 1 of 2");
  check(
    "the device list and the account card wait for a sign in",
    (await syncPage.isHidden("#sync-devices")) && (await syncPage.isHidden("#sync-account")),
  );
  check("Email me a code waits for an address", await syncPage.isDisabled("#sync-email-send"));
  await syncPage.fill("#sync-email", "not-an-address");
  check("a malformed address keeps it waiting", await syncPage.isDisabled("#sync-email-send"));
  await syncPage.fill("#sync-email", "someone@example.com");
  check("a real address enables it", !(await syncPage.isDisabled("#sync-email-send")));
  await syncPage.screenshot({ path: path.join(shots, "settings-sync-signed-out.png"), fullPage: true });
  const codeBox = await syncPage.evaluate(() => {
    const form = document.querySelector("#sync-code-form");
    form.hidden = false;
    const box = document.querySelector("#sync-code").getBoundingClientRect();
    form.hidden = true;
    return { width: Math.round(box.width), height: Math.round(box.height) };
  });
  check("the code field is 200 wide and 52 tall", codeBox.width === 200 && codeBox.height === 52, JSON.stringify(codeBox));
  /*
   * Email me a code is deliberately not pressed: with no host permission Chrome
   * puts up its own bubble, which no script can answer, and a smoke run must
   * not ask a real server to send mail. scripts/e2e-sync.mjs covers sign in.
   */
  const syncHost = await syncPage.evaluate(() =>
    chrome.permissions.contains({ origins: ["https://tabspack-sync.palworks.ai/*"] }).catch(() => false),
  );
  check("a fresh install holds no permission for the sync host", syncHost === false, String(syncHost));
  await syncPage.close();

  const settingsArriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#open-settings");
  const settingsPage = await settingsArriving;
  await settingsPage.waitForLoadState("domcontentloaded");
  await settingsPage
    .waitForFunction(() => document.querySelector("#tab-settings")?.getAttribute("aria-selected") === "true", {
      timeout: 10_000,
    })
    .catch(() => undefined);
  check(
    "the gear opens the manager on the settings pane",
    settingsPage.url().endsWith("/manager.html#settings") &&
      (await settingsPage.getAttribute("#tab-settings", "aria-selected")) === "true",
    settingsPage.url(),
  );
  await settingsPage.close();

  /* The Sessions page, T-722 -------------------------------------------------- */

  const manager = await context.newPage();
  const managerErrors = [];
  manager.on("pageerror", (error) => managerErrors.push(String(error)));
  manager.on("dialog", (dialog) => dialog.accept().catch(() => undefined));
  await manager.setViewportSize({ width: 1280, height: 900 });
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await manager.waitForSelector("#open-now .window-row", { timeout: 10_000 });
  check("manager loads without a console error", managerErrors.length === 0, managerErrors[0]);

  /** What the bar at the bottom shows now: its tone and its words. */
  const barState = () =>
    manager.evaluate(() => {
      const bar = document.querySelector("#feedback-bar");
      return { hidden: bar.hidden, tone: bar.dataset.tone ?? "", text: (bar.querySelector(".fb-text, .sel-count .bl")?.textContent ?? "").trim() };
    });
  const waitBar = (tone, pattern, timeout = 15_000) =>
    manager.waitForFunction(
      ([want, source]) => {
        const bar = document.querySelector("#feedback-bar");
        const text = bar.querySelector(".fb-text, .sel-count .bl")?.textContent ?? "";
        return !bar.hidden && bar.dataset.tone === want && new RegExp(source).test(text);
      },
      [tone, pattern.source],
      { timeout },
    );
  const windowCount = () => worker.evaluate(async () => (await chrome.windows.getAll({})).length);

  const rail = await manager.$$eval("#tasks [role='tab']", (nodes) => nodes.map((node) => node.textContent.trim()));
  check("the rail has four items: Sessions, Settings, Support, About", rail.join() === "Sessions,Settings,Support,About", rail.join());
  const titleRow = await manager.evaluate(() =>
    [...document.querySelector("#panel-sessions .titlebar").children]
      .filter((node) => node.offsetParent !== null || node.classList.contains("theme-slot"))
      .map((node) => node.id || node.className),
  );
  check(
    "the title row is Sessions, Duplicates, Combine, a divider, Import, Export, then the theme",
    JSON.stringify(titleRow) === JSON.stringify(["pane-title", "duplicates", "combine", "sep", "import-file", "export-wrap", "theme-slot"]) &&
      (await manager.$("#panel-sessions .theme-slot #theme-cycle")) !== null,
    JSON.stringify(titleRow),
  );
  const themeName = (await manager.getAttribute("#theme-cycle", "aria-label")) ?? "";
  check("the theme button names the theme in force", /^Theme: System/.test(themeName), themeName);
  check(
    "the System icon is a half filled circle, not a monitor",
    (await manager.$("#theme-cycle svg[data-icon='system'] circle")) !== null,
  );
  await manager.click("#theme-cycle");
  await manager.waitForFunction(() => document.documentElement.dataset.theme === "light", null, { timeout: 5_000 });
  check("one press steps the theme to Light", true);
  await manager.click("#theme-cycle");
  await manager.click("#theme-cycle");
  await manager.waitForFunction(() => document.documentElement.dataset.theme === undefined, null, { timeout: 5_000 });

  /* Open now: this browser, open by default, with its windows. */
  const computer = (await manager.textContent("#open-now .dev")) ?? "";
  check("Open now starts with this computer, its system, profiles and tabs", /This computer/.test(computer) && /1 browser profile/.test(computer) && /\d+ tabs/.test(computer), computer);
  const profileRow = (await manager.textContent("#open-now .profile-row")) ?? "";
  check("a browser profile row says which browser and that it is this one", /Chrome/.test(profileRow) && /Default profile/.test(profileRow) && /This browser/.test(profileRow), profileRow);
  check(
    "this browser's row starts open, so every window shows",
    (await manager.getAttribute("#open-now .profile-row .tog", "aria-expanded")) === "true" && (await manager.$$("#open-now .window-row")).length >= 1,
  );
  check("signed out, one quiet line points to Settings", /See tabs from your other computers here/.test((await manager.textContent("#open-now .offline")) ?? ""));
  const firstWindow = manager.locator("#open-now .window-row").first();
  const windowLine = (await firstWindow.textContent()) ?? "";
  check("a window row counts its tabs and says which window this is", /Window 1/.test(windowLine) && /\d+ tabs/.test(windowLine) && /This window/.test(windowLine), windowLine);
  await firstWindow.locator(".tog").click();
  check("its chevron turns when it opens", (await firstWindow.locator(".tog").getAttribute("aria-expanded")) === "true");
  const rows = await manager.$$eval("#open-now .inner .trow[data-k]", (nodes) =>
    nodes.map((node) => ({
      time: node.querySelector(".tm .lg")?.textContent ?? "",
      unknown: node.querySelector(".tm .visually-hidden")?.textContent ?? "",
      address: node.querySelector(".dm")?.textContent ?? "",
      full: node.querySelector(".dm")?.getAttribute("title") ?? "",
      length: node.querySelector(".du")?.textContent ?? "",
      icon: node.querySelector(".tab-avatar")?.textContent ?? "",
      box: Boolean(node.querySelector("input[type=checkbox]")),
    })),
  );
  const timed = rows.filter((row) => row.time !== "");
  check(
    "each tab shows when it opened as 06-Dec, 14:30, or says it is unknown",
    rows.length >= 3 && rows.every((row) => /^\d{2}-\S{3,5}, \d{2}:\d{2}$/.test(row.time) || row.unknown === "Opened time unknown"),
    JSON.stringify(rows.slice(0, 3)),
  );
  check("and how long it has been open", timed.every((row) => /^\d+(m|h|d|w)/.test(row.length)), timed.map((row) => row.length).join(" "));
  check(
    "the address shows without its scheme, and whole on hover",
    rows.some((row) => row.address === "example.com/one" && row.full === "https://example.com/one"),
    rows.map((row) => row.address).join(" "),
  );
  check("every tab has a box to choose it and a site icon", rows.every((row) => row.box && row.icon !== ""), "");

  /* Choosing: a click, then Shift-click for a range, and the bar. */
  const tabRows = manager.locator("#open-now .inner .trow[data-k]");
  await tabRows.nth(1).locator("input").check();
  let bar = await barState();
  check("choosing a tab brings up the selection bar", bar.tone === "selection" && bar.text === "1 tab chosen", JSON.stringify(bar));
  await tabRows.nth(3).click({ modifiers: ["Shift"] });
  bar = await barState();
  check("Shift-click chooses the range in screen order", bar.text === "3 tabs chosen", JSON.stringify(bar));
  check(
    "the window's box shows that some of its tabs are chosen",
    await firstWindow.locator("input[type=checkbox]").evaluate((box) => box.indeterminate === true),
  );
  const barButtons = await manager.$$eval("#feedback-bar button", (nodes) => nodes.map((node) => node.getAttribute("aria-label") || node.textContent.trim()));
  check("the bar offers clear, Copy to, Export and Save", ["Clear choice", "Copy to…", "Export", "Save"].every((label) => barButtons.includes(label)), barButtons.join(", "));

  /* Export: the panel names the scope and keeps every export setting under More options. */
  await manager.click("#feedback-bar [data-f='bar-export']");
  await manager.waitForSelector("#export-panel:not([hidden])");
  check("the export panel says what it exports", (await manager.textContent("#export-title")) === "Export 3 chosen tabs", (await manager.textContent("#export-title")) ?? "");
  check("the settings start folded under More options", await manager.isHidden("#export-options"));
  await manager.click("#export-more");
  const settingIds = ["opt-titles", "opt-favicons", "opt-incognito", "opt-dedupe", "opt-pinned", "opt-web", "opt-stale", "opt-stale-days", "opt-sort", "opt-sort-desc", "opt-exclude"];
  const present = await manager.evaluate((ids) => ids.filter((id) => document.getElementById(id)?.offsetParent), settingIds);
  check("every existing export setting is kept there", present.length === settingIds.length, settingIds.filter((id) => !present.includes(id)).join(", "));
  const incognitoHint = (await manager.textContent("#incognito-hint")) ?? "";
  check("private windows is disabled with a stated reason", (await manager.isDisabled("#opt-incognito")) && incognitoHint.length > 0, incognitoHint);
  check("the age window is dead until its box is ticked", await manager.isDisabled("#opt-stale-days"));
  await manager.click("#opt-stale");
  check("ticking it wakes the window and states the exemptions", !(await manager.isDisabled("#opt-stale-days")) && (await manager.isVisible("#stale-hint")));
  await manager.waitForTimeout(200);
  const staleStored = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings?.staleDays);
  check("and the setting is stored the moment it changes, 3 months by default", staleStored === 90, String(staleStored));
  await manager.click("#opt-stale");
  await manager.click("#export-copy");
  await waitBar("success", /^Copied 3 tabs$/);
  check("Copy puts the chosen tabs on the clipboard and the bar says so", true, JSON.stringify(await barState()));
  check("the panel closes after it exports", await manager.isHidden("#export-panel"));
  await manager.screenshot({ path: path.join(shots, "sessions-export-done.png") });

  /* Save: the chosen tabs become a Saved session, tinted where it lands, with Undo. */
  bar = await barState();
  check("the choice is kept after an export, so it can be saved too", bar.tone === "success" || bar.tone === "selection", JSON.stringify(bar));
  await tabRows.nth(1).locator("input").uncheck();
  await tabRows.nth(1).locator("input").check();
  await manager.click("#feedback-bar [data-f='bar-save']");
  await waitBar("success", /^Saved 3 tabs as "/);
  check("Save says what it saved and under what name", true, (await barState()).text);
  check("the new Saved row is tinted where it landed", (await manager.$$("#saved .session-row.is-arrived")).length === 1);
  check("the bar offers Undo", (await manager.$("#feedback-bar .fb-undo")) !== null);
  await manager.click("#feedback-bar .fb-undo");
  await manager.waitForFunction(() => document.querySelectorAll("#saved .session-row").length === 0, null, { timeout: 5_000 });
  check("Undo takes the save back", true);
  await waitBar("success", /^Undone$/);

  /* Import: a file joins Saved and nothing opens. */
  const packPath = path.join(root, ".tmp", "smoke-pack.tabspack.json");
  await mkdir(path.dirname(packPath), { recursive: true });
  await writeFile(packPath, `${JSON.stringify(SMOKE_PACK, null, 2)}\n`, "utf8");
  const beforeImport = await windowCount();
  await manager.setInputFiles("#import-input", packPath);
  await waitBar("success", /^Added "Smoke pack" to Saved, 7 tabs\. Nothing has opened\.$/);
  check("Import adds the file to Saved and says nothing opened", true);
  check("and nothing did", (await windowCount()) === beforeImport, `${beforeImport} then ${await windowCount()}`);
  check("the imported session is tinted in Saved", (await manager.$$("#saved .session-row.is-arrived")).length === 1);
  const savedMeta = (await manager.textContent("#saved .session-row .rmeta")) ?? "";
  check("its row counts windows and tabs", /2 windows · 7 tabs/.test(savedMeta), savedMeta);

  const foreign = path.join(root, "test", "fixtures", "foreign", "onetab.txt");
  await manager.setInputFiles("#import-input", foreign);
  await waitBar("success", /^Added "onetab" to Saved, 5 tabs/);
  check("another tab manager's export is recognised by its shape and saved too", true);
  await manager.setInputFiles("#import-input", path.join(root, "package.json"));
  await waitBar("error", /^Could not import package\.json/);
  check("a file that is not a pack is refused, and the bar stays until it is read", true);
  await manager.click("#feedback-bar .fb-btn");
  await manager.waitForSelector("#sessions-dialog[open]");
  const refusal = (await manager.textContent("#sessions-dialog-body")) ?? "";
  check("Details opens the existing report view with the reason", refusal.length > 20, refusal.slice(0, 120));
  await manager.keyboard.press("Escape");
  await manager.click("#feedback-bar .fb-close");

  /* Open: straight away, asleep, through the restore engine, with Undo and the report. */
  const windowsBefore = await windowCount();
  const smokeRow = manager.locator("#saved .session-row", { hasText: "Smoke pack" });
  await smokeRow.hover();
  await smokeRow.getByRole("button", { name: "Open Smoke pack" }).click();
  await waitBar("error", /^6 tabs opened, 1 could not open$/, 30_000);
  check("Open reports what opened and what could not", true, (await barState()).text);
  const state = await worker.evaluate(async () => {
    const windows = await chrome.windows.getAll({ populate: true });
    const groups = chrome.tabGroups ? await chrome.tabGroups.query({}) : [];
    return {
      windows: windows.length,
      tabs: windows.flatMap((win) =>
        (win.tabs ?? []).map((tab) => ({ url: tab.url || tab.pendingUrl || "", pinned: tab.pinned, index: tab.index, groupId: tab.groupId, discarded: tab.discarded })),
      ),
      groups: groups.map((group) => ({ title: group.title, color: group.color })),
    };
  });
  check("two new windows were opened", state.windows === windowsBefore + 2, `${windowsBefore} before, ${state.windows} after`);
  const restoredUrls = state.tabs.map((tab) => tab.url);
  for (const url of [
    "https://example.com/pinned",
    "https://example.com/grouped-a",
    "https://example.com/grouped-b",
    "https://example.com/plain",
    "https://example.net/second-window",
    "https://example.com/was-suspended",
  ]) {
    check(`opened ${url}`, restoredUrls.some((candidate) => candidate.startsWith(url)), restoredUrls.join(" "));
  }
  check("no suspender page was opened, only the page it stood for", restoredUrls.every((url) => !url.includes("suspended.html")));
  check("a chrome:// address was not opened", restoredUrls.every((url) => !url.startsWith("chrome://settings")));
  const pinned = state.tabs.filter((tab) => tab.pinned);
  check("the pinned tab is pinned and holds index 0", pinned.length === 1 && pinned[0].index === 0, JSON.stringify(pinned));
  const grouped = state.tabs.filter((tab) => typeof tab.groupId === "number" && tab.groupId > -1);
  check("both tabs of the group are grouped", grouped.length === 2, JSON.stringify(grouped));
  check("the new windows are tinted where they landed", (await manager.$$("#open-now .window-row.is-arrived")).length >= 1);
  await manager.click("#feedback-bar .fb-btn");
  await manager.waitForSelector("#sessions-dialog[open]");
  const report = (await manager.textContent("#sessions-dialog-body")) ?? "";
  check("Details shows the restore report and the address that could not open", /Restored 6 tabs/.test(report) && /chrome:\/\/settings/.test(report), report.slice(0, 200));
  await manager.screenshot({ path: path.join(shots, "sessions-open-details.png") });
  await manager.click("#sessions-dialog .dialog-foot .btn");

  let placeholder = null;
  for (let attempt = 0; attempt < 40 && !placeholder; attempt += 1) {
    placeholder = context.pages().find((page) => page.url().includes("placeholder.html")) ?? null;
    if (!placeholder) await manager.waitForTimeout(250);
  }
  check("the placeholder page opened", placeholder !== null, context.pages().map((page) => page.url()).join(" "));
  if (placeholder) {
    await placeholder.waitForSelector(".url-address", { timeout: 10_000 });
    const listed = await placeholder.$$eval(".url-address", (nodes) => nodes.map((node) => node.textContent));
    check("the placeholder page lists the address it could not open", listed.includes("chrome://settings/"), listed.join(" "));
    check("the placeholder page has no links, so nothing dangerous is one click away", (await placeholder.$$eval("a", (nodes) => nodes.length)) === 0);
  }
  await manager.bringToFront();
  await manager.click("#feedback-bar .fb-undo");
  await waitBar("success", /^Undone$/);
  check("Undo closes the windows Open made", (await windowCount()) === windowsBefore, `${windowsBefore} then ${await windowCount()}`);

  /* Rename and delete, from More, with Undo. */
  await smokeRow.hover();
  await smokeRow.getByRole("button", { name: "More for Smoke pack" }).click();
  await manager.getByRole("menuitem", { name: "Rename" }).click();
  await manager.fill("#saved .rename", "Renamed pack");
  await manager.press("#saved .rename", "Enter");
  await waitBar("success", /^Renamed to "Renamed pack"$/);
  check("Rename works inline, Enter saves", (await manager.textContent("#saved")).includes("Renamed pack"));
  const renamedRow = manager.locator("#saved .session-row", { hasText: "Renamed pack" });
  await renamedRow.hover();
  await renamedRow.getByRole("button", { name: "More for Renamed pack" }).click();
  await manager.getByRole("menuitem", { name: "Delete" }).click();
  await waitBar("success", /^Deleted "Renamed pack"$/);
  check("Delete takes the row away at once", !(await manager.textContent("#saved")).includes("Renamed pack"));
  await manager.click("#feedback-bar .fb-undo");
  await manager.waitForFunction(() => document.querySelector("#saved")?.textContent?.includes("Renamed pack"), null, { timeout: 5_000 });
  check("and Undo brings it back", true);

  /* Duplicates: open tabs here, repeats in a saved session, and repeated sessions. */
  const dupe = await context.newPage();
  await dupe.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>dup</title>ok" }));
  await dupe.goto("https://example.com/one").catch(() => undefined);
  await manager.bringToFront();
  await manager.reload();
  await manager.waitForSelector("#open-now .window-row");
  await manager.waitForFunction(() => !document.querySelector("#duplicates-count")?.hidden, null, { timeout: 5_000 });
  const badge = Number(await manager.textContent("#duplicates-count"));
  check("Duplicates carries a count badge", badge >= 1, String(badge));
  const tabsBefore = await worker.evaluate(async () => (await chrome.tabs.query({})).length);
  await manager.click("#duplicates");
  await manager.waitForSelector("#sessions-dialog[open]");
  const dupText = (await manager.textContent("#sessions-dialog-body")) ?? "";
  check("the dialog lists tabs open more than once, all ticked", /Open more than once in this browser/.test(dupText) && (await manager.$$("#sessions-dialog-body input:not(:checked)")).length === 0, dupText.slice(0, 120));
  await manager.screenshot({ path: path.join(shots, "sessions-duplicates.png") });
  await manager.click("#dup-remove");
  await waitBar("success", /^Removed \d+ duplicates?$/);
  const tabsAfter = await worker.evaluate(async () => (await chrome.tabs.query({})).length);
  check("Remove closes the extra copies and keeps the first", tabsAfter < tabsBefore, `${tabsBefore} then ${tabsAfter}`);

  /* Combine: pick two saved sessions, one comes out, Undo puts both back. */
  const savedBefore = (await manager.$$("#saved .session-row")).length;
  await manager.click("#combine");
  await waitBar("selection", /./).catch(() => undefined);
  check("Combine asks for two or more", /Pick two or more saved sessions/.test((await manager.textContent("#feedback-bar")) ?? ""));
  const picks = manager.locator("#saved .session-row input[type=checkbox]");
  await picks.nth(0).check();
  await picks.nth(1).check();
  await manager.click("#feedback-bar [data-f='bar-combine']");
  await waitBar("success", /^Combined 2 snapshots into one/);
  check("Combine leaves one session in place of two", (await manager.$$("#saved .session-row")).length === savedBefore - 1);
  await manager.click("#feedback-bar .fb-undo");
  await manager.waitForFunction((count) => document.querySelectorAll("#saved .session-row").length === count, savedBefore, { timeout: 5_000 });
  check("and Undo puts both back", true);

  /*
   * Copy to and dragging. Both go through lane 2's transferTabs. Until that
   * lands the interface answers "not ready", and the page must say so in red
   * with Details rather than pretend: the check takes either honest outcome.
   */
  await manager.locator("#open-now .window-row").first().locator(".tog").click().catch(() => undefined);
  if ((await manager.locator("#open-now .window-row").first().locator(".tog").getAttribute("aria-expanded")) !== "true") {
    await manager.locator("#open-now .window-row").first().locator(".tog").click();
  }
  await manager.locator("#open-now .inner .trow[data-k]").nth(1).locator("input").check();
  await manager.click("#feedback-bar [data-f='bar-copy']");
  const targets = await manager.$$eval("#feedback-bar .copy-target", (nodes) => nodes.map((node) => node.textContent.trim()));
  check("Copy to lists every window of every browser profile, and a new window", targets.some((label) => /Window 1$/.test(label)) && targets.some((label) => /new window$/.test(label)), targets.join(" | "));
  check("with a Move instead box", (await manager.textContent("#feedback-bar .copy-move")).includes("Move instead"));
  await manager.screenshot({ path: path.join(shots, "sessions-copy-to.png") });
  await manager.locator("#feedback-bar .copy-target", { hasText: "new window" }).click();
  await manager.waitForFunction(() => ["success", "error", "neutral"].includes(document.querySelector("#feedback-bar")?.dataset.tone ?? ""), null, { timeout: 15_000 });
  const copied = await barState();
  check(
    "Copy to reports its outcome in the bar, green when copied, red with the reason when not",
    (copied.tone === "success" && /copied to a new window/.test(copied.text)) || (copied.tone === "error" && /^Could not copy 1 tab/.test(copied.text)),
    JSON.stringify(copied),
  );
  if (copied.tone === "error") await manager.click("#feedback-bar .fb-close");

  // Drag: a tab onto a window row copies, and Shift while dropping moves. The pill says which.
  const hint = await manager.evaluate(() => {
    const row = document.querySelector("#open-now .inner .trow[data-k]");
    const target = document.querySelector("#open-now .window-row");
    const data = new DataTransfer();
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data }));
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data, clientX: 300, clientY: 300 }));
    const copy = document.querySelector("#drag-hint").textContent;
    const ok = target.classList.contains("drop-ok");
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data, shiftKey: true, clientX: 300, clientY: 300 }));
    const move = document.querySelector("#drag-hint").textContent;
    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: data }));
    return { copy, move, ok };
  });
  check("dragging a tab over a window shows the pill: copy, hold Shift to move", hint.copy === "Copy 1 tab here · hold Shift to move" && hint.ok, JSON.stringify(hint));
  check("and with Shift held it says move", hint.move === "Move 1 tab here", hint.move);
  await manager.locator("#feedback-bar .fb-close").click().catch(() => undefined);

  /* The recovery offer and Recent sessions, now at the top of Sessions and in Recent. */
  const lost = Array.from({ length: 12 }, (_, index) => ({ index, url: `https://lost.example/${index}`, title: `Lost ${index}` }));
  const lostPack = { format: "tabspack", schemaVersion: 1, exportedAt: "2026-09-27T10:00:00+00:00", windows: [{ id: "w1", tabs: lost }] };
  await worker.evaluate(async (text) => {
    const at = (day) => Date.parse(`2026-09-2${day}T18:00:00Z`);
    await chrome.storage.local.set({
      recoveryPrevious: { capturedAt: Date.parse("2026-09-27T10:00:00Z"), signature: "x", windows: 1, tabs: 12, text },
      recoveryOffer: { capturedAt: Date.parse("2026-09-27T10:00:00Z"), missingTabs: 12, totalTabs: 12, wholeWindows: 1 },
      recoverySessions: [
        { capturedAt: at(7), signature: "r2", windows: 1, tabs: 12, text },
        { capturedAt: at(6), signature: "r1", windows: 1, tabs: 12, text },
      ],
    });
  }, JSON.stringify(lostPack));
  await manager.goto(`chrome-extension://${extensionId}/manager.html#snapshots`);
  await manager.waitForSelector("#recovery-offer:not([hidden])", { timeout: 10_000 });
  check("an old #snapshots address lands on Sessions", (await manager.getAttribute("#tab-sessions", "aria-selected")) === "true" && !manager.url().includes("#"), manager.url());
  const offerText = (await manager.textContent("#recovery-offer")) ?? "";
  check("a lost session is offered at the top of Sessions, with its count", /12 tabs from your last session/.test(offerText), offerText.slice(0, 100));
  check(
    "the offer sits above Open now",
    await manager.evaluate(() => Boolean(document.querySelector("#recovery-offer").compareDocumentPosition(document.querySelector("#open-now")) & Node.DOCUMENT_POSITION_FOLLOWING)),
  );
  check("Recent lists the last sessions", (await manager.$$("#recent .session-row")).length === 2);
  await manager.screenshot({ path: path.join(shots, "sessions-recovery.png"), fullPage: true });
  const beforeOffer = await windowCount();
  await manager.click("#recovery-offer .btn-primary");
  await waitBar("success", /^Opened 12 tabs asleep in 1 window$/, 30_000);
  check("Open on the offer opens the missing tabs, asleep, and says so", (await windowCount()) === beforeOffer + 1);
  const offerGone = await worker.evaluate(async () => (await chrome.storage.local.get("recoveryOffer")).recoveryOffer ?? null);
  check("acting on the offer clears it", offerGone === null, JSON.stringify(offerGone));
  await manager.click("#feedback-bar .fb-undo");
  await waitBar("success", /^Undone$/);
  const recentRow = manager.locator("#recent .session-row").first();
  await recentRow.hover();
  await recentRow.locator("[data-more]").click();
  await manager.getByRole("menuitem", { name: "Save" }).click();
  await waitBar("success", /^Saved 12 tabs as "Session until/);
  check("Save on a recent session keeps it in Saved and takes it out of Recent", (await manager.$$("#recent .session-row")).length === 1);

  /* Screenshots at 1280 and 360, light and dark, for review against the preview. */
  await manager.locator("#open-now .window-row").first().locator(".tog").click();
  await manager.evaluate(() => window.scrollTo(0, 0));
  await manager.screenshot({ path: path.join(shots, "sessions-1280-light.png"), fullPage: true });
  await manager.emulateMedia({ colorScheme: "dark" });
  await settle(manager);
  await manager.screenshot({ path: path.join(shots, "sessions-1280-dark.png"), fullPage: true });
  await manager.setViewportSize({ width: 360, height: 800 });
  await settle(manager);
  await manager.screenshot({ path: path.join(shots, "sessions-360-dark.png"), fullPage: true });
  await manager.emulateMedia({ colorScheme: "light" });
  await settle(manager);
  await manager.screenshot({ path: path.join(shots, "sessions-360-light.png"), fullPage: true });
  const phone = await manager.evaluate(() => ({
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    address: getComputedStyle(document.querySelector("#open-now .trow .dm") ?? document.body).display,
    labels: getComputedStyle(document.querySelector("#duplicates .lbl-wide")).display,
    tag: getComputedStyle(document.querySelector("#open-now .profile-tag") ?? document.body).display,
  }));
  check("at 360 px Sessions has no sideways scroll", phone.sideways <= 0, `${phone.sideways} px`);
  check("on a phone tab rows drop the address and the title row shows icons only", phone.address === "none" && phone.labels === "none", JSON.stringify(phone));
  check("and the window rows drop the profile tag", phone.tag === "none", phone.tag);
  await manager.setViewportSize({ width: 1280, height: 900 });
  await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((key) => key.startsWith("snapshot:") || key.startsWith("recovery") || key === "snapshots" || key === "autoSnapshotState");
    await chrome.storage.local.remove(keys);
  });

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
      JSON.stringify(["export-all-windows:Alt+Shift+E", "export-current-window:Alt+Shift+D", "save-snapshot:Alt+Shift+S"]),
    JSON.stringify(declared),
  );
  check("the Sessions page threw nothing during the run", managerErrors.length === 0, managerErrors.join(" | "));

  /* Settings and About, now panes of the manager page, M5 and T-511 -------- */

  const options = await context.newPage();
  const optionErrors = [];
  options.on("pageerror", (error) => optionErrors.push(String(error)));
  await options.goto(`chrome-extension://${extensionId}/manager.html#settings`);
  await options.waitForSelector("#opt-recover");
  await options.setViewportSize({ width: 1100, height: 1000 });
  check("the settings pane loads without a console error", optionErrors.length === 0, optionErrors[0]);
  check(
    "an address with #settings arrives on the settings pane",
    await options.evaluate(() => document.querySelector("#panel-settings")?.hasAttribute("hidden") === false),
  );
  const untranslated = await options.$$eval("[data-i18n]", (nodes) =>
    nodes.filter((node) => (node.textContent ?? "").trim() === (node.getAttribute("data-i18n") ?? "")).length,
  );
  check("every string on the page came from _locales", untranslated === 0, `${untranslated} keys showed as themselves`);
  check("the theme button moved into the Settings title row", (await options.$("#panel-settings .titlebar #theme-cycle")) !== null);

  await options.waitForSelector("#shortcuts li");
  const shortcuts = await options.textContent("#shortcuts");
  check("settings lists the keyboard shortcuts the browser reports", /Alt\+Shift\+E/.test(shortcuts ?? ""), shortcuts ?? "");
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
  check("the theme button follows to the About title row", (await options.$("#panel-about .titlebar #theme-cycle")) !== null);
  await options.click("#tab-settings");

  check("the Appearance card is gone from Settings", (await options.$("#panel-settings [data-value='dark']")) === null);
  check("sync's sign in sits on Settings until lane 4 rebuilds it", await options.isVisible("#sync-signin"));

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
  await options.waitForTimeout(300);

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

  // The theme button steps System, Light, Dark; two presses from System is Dark.
  await options.click("#theme-cycle");
  await options.click("#theme-cycle");
  await options.waitForTimeout(400);
  const themed = await options.getAttribute("html", "data-theme");
  const background = await options.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const cycleName = (await options.getAttribute("#theme-cycle", "aria-label")) ?? "";
  check(
    "stepping to dark applies it at once, and the button says so",
    themed === "dark" && background === "rgb(22, 24, 28)" && /^Theme: Dark/.test(cycleName),
    `${themed} ${background} ${cycleName}`,
  );
  await options.screenshot({ path: path.join(shots, "settings-dark.png"), fullPage: true });
  await options.click("#theme-cycle");
  await options.click("#theme-cycle");
  await options.waitForTimeout(300);
  const storedTheme = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings?.theme);
  check("the choice is stored", storedTheme === "light", String(storedTheme));

  await options.click("#speed-custom > summary");
  await options.fill("#opt-batch", "7");
  await options.dispatchEvent("#opt-batch", "change");
  await options.waitForTimeout(300);
  const batch = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings?.restoreBatchSize);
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
  check("a number outside its range falls back to the default and the field says so", clamped === "8", clamped);

  await options.click("#reset");
  await options.waitForTimeout(300);
  const afterReset = await worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings);
  check(
    "reset puts every setting back",
    afterReset?.theme === "system" && afterReset?.restoreBatchSize === 8 && afterReset?.openPlaceholder === true,
    JSON.stringify(afterReset),
  );
  await options.screenshot({ path: path.join(shots, "settings-light.png"), fullPage: true });
  check("the theme button follows the reset back to System", /^Theme: System/.test((await options.getAttribute("#theme-cycle", "aria-label")) ?? ""));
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

  /* A phone: no pane may scroll sideways at 360 or 320, and the rail's buttons are 40px targets. */
  for (const width of [360, 320]) {
    await options.setViewportSize({ width, height: 800 });
    const sideways = [];
    for (const pane of ["sessions", "settings", "support", "about"]) {
      await options.click(`#tab-${pane}`);
      const over = await options.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) sideways.push(`${pane} ${over}px`);
    }
    check(`no pane scrolls sideways at ${width} px`, sideways.length === 0, sideways.join(", "));
  }
  const chips = await options.$$eval("#tasks .nav", (nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  check("the rail's buttons are 40px targets on a phone", chips.every((height) => height >= 40), chips.join(", "));
  const targetsSmall = await options.evaluate(() => {
    document.querySelector("#tab-sessions").click();
    return [...document.querySelectorAll("#panel-sessions .titlebar button, #panel-sessions .tog, #panel-sessions .ib")]
      .filter((node) => node.offsetParent !== null)
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width < 40 || box.height < 40).length;
  });
  check("every button in the Sessions title row and rows is a 40px target", targetsSmall === 0, `${targetsSmall} smaller`);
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
  // After the reset the theme is System: two steps make it Dark.
  await options.click("#theme-cycle");
  await options.click("#theme-cycle");
  await manager.waitForFunction(() => document.documentElement.dataset.theme === "dark", {
    timeout: 5_000,
  });
  check("a setting changed here reaches a manager page that is already open", true);
  check(
    "and that page's own theme button repaints to match",
    /^Theme: Dark/.test((await manager.getAttribute("#theme-cycle", "aria-label")) ?? ""),
  );
  await options.click("#theme-cycle");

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
