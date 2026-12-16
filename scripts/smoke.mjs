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
import { runHubChecks } from "./lib/smoke-hub.mjs";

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

/** A real 1 by 1 PNG, for an attachment that must be accepted. */
const SMOKE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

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

/*
 * T-728: anonymous usage counts. Every batch is caught here and answered as
 * the relay would, so nothing leaves the machine, and its body is kept for the
 * checks near the end of this context.
 */
const eventRequests = [];
await context.route("https://tabspack-support.palworks.ai/v1/events", async (route) => {
  const request = route.request();
  if (request.method() === "OPTIONS") {
    await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } });
    return;
  }
  eventRequests.push({ method: request.method(), body: request.postData() ?? "" });
  await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } });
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
  // T-727: the popup is a sync hub. A fresh install is signed out: one reason, one button.
  await popup.waitForSelector("#hero:not([hidden])", { timeout: 10_000 });
  check("signed out, the popup offers Turn on sync", ((await popup.textContent("#turn-on")) ?? "") === "Turn on sync");
  check("with Save open tabs and Open TabsPack beside each other", (await popup.isVisible("#save")) && (await popup.isVisible("#open-manager")));
  check("popup loads without a console error", errors.length === 0, errors[0]);
  // ADR-068: one line about the tab in front. Auto sleep is off on a fresh install.
  await popup.waitForSelector("#sleep-line:not([hidden])", { timeout: 10_000 });
  check(
    "the popup offers Sort tabs, by site unless the person chose another way (ADR-070)",
    ((await popup.textContent("#sort-tabs")) ?? "") === "Sort tabs" && (await popup.inputValue("#sort-mode")) === "site",
  );
  check("the popup's sleep line says auto sleep is off, with Turn on", ((await popup.textContent("#sleep-text")) ?? "") === "Auto sleep is off" && ((await popup.textContent("#sleep-action")) ?? "") === "Turn on");

  await popup.screenshot({ path: path.join(shots, "popup-light.png") });
  await popup.emulateMedia({ colorScheme: "dark" });
  await settle(popup);
  await popup.screenshot({ path: path.join(shots, "popup-dark.png") });
  // A page can go dark while a control does not: the tokens are on :root, but a
  // button's own colour and border are separate declarations that read them.
  const darkInk = await popup.evaluate(() => {
    const style = getComputedStyle(document.querySelector("#open-manager"));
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

  /*
   * Export, from the Sessions page's Export icon now that the popup no longer
   * exports (T-727). The on disk name cannot be observed here: Playwright
   * intercepts downloads and renames them into its own artifacts directory,
   * and the blob URL's suggested name is a UUID either way. What this check can
   * prove is that the download was started by this extension through the
   * downloads API rather than by an anchor fallback. The filename itself is
   * covered deterministically by the naming unit tests.
   */
  const exporter = await context.newPage();
  await exporter.goto(`chrome-extension://${extensionId}/manager.html`);
  await exporter.click("#export-toggle");
  await exporter.waitForSelector("#export-panel:not([hidden])");
  const download = exporter.waitForEvent("download", { timeout: 15_000 });
  await exporter.click("#export-run");
  const file = await download;
  let record = null;
  if (worker) {
    for (let attempt = 0; attempt < 40 && !record; attempt += 1) {
      record = await worker.evaluate(async () => {
        const items = await chrome.downloads.search({ orderBy: ["-startTime"], limit: 1 });
        const item = items[0];
        return item ? { byExtensionId: item.byExtensionId ?? null, state: item.state } : null;
      });
      if (!record) await exporter.waitForTimeout(250);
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
  await exporter.close();

  /**
   * The popup's ways out. Files cannot be picked in a popup at all, so Export
   * or import a file lands on Sessions with the Import icon focused; the
   * settings button has to reach the settings page.
   */
  const arriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#files");
  const handoff = await arriving;
  await handoff.waitForLoadState("domcontentloaded");
  await handoff
    .waitForFunction(() => document.activeElement?.id === "import-file", { timeout: 10_000 })
    .catch(() => undefined);
  const onSessions = await handoff.getAttribute("#tab-sessions", "aria-selected");
  check("Export or import a file opens the manager on Sessions", onSessions === "true", `aria-selected=${onSessions}`);
  const landedOn = await handoff.evaluate(() => document.activeElement?.id ?? "");
  check("and arrives with the Import icon focused, one key from the file picker", landedOn === "import-file", landedOn);
  check("the address is cleaned, so a reload does not repeat the hand-off", !handoff.url().includes("#import"), handoff.url());
  await handoff.close();

  /* T-719, T-727: as a fresh install shows sync: signed out, no device list --------- */
  check("signed out, there is no device list", await popup.isHidden("#sync"));
  const actionHeight = await popup.evaluate(() => document.querySelector("#turn-on")?.getBoundingClientRect().height ?? 0);
  check("Turn on sync is at least a 40px target", actionHeight >= 40, String(actionHeight));

  const syncArriving = context.waitForEvent("page", { timeout: 15_000 });
  await popup.click("#turn-on");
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
  await syncPage.waitForSelector("#sync-flow:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
  check(
    "Turn on sync arrives with the two-line sign in open and the email focused",
    (await syncPage.isVisible("#sync-email-form")) && (await syncPage.evaluate(() => document.activeElement?.id)) === "sync-email",
  );
  check(
    "the device list and Start fresh wait for a sign in",
    (await syncPage.isHidden("#sync-device-list")) && (await syncPage.isHidden("#sync-reset")),
  );
  await syncPage.fill("#sync-email", "not-an-address");
  await syncPage.click("#sync-email-send");
  check(
    "a malformed address is said next to the field, and nothing is asked",
    (await syncPage.isVisible("#sync-email-error")) && (await syncPage.isHidden("#sync-code-form")),
    (await syncPage.textContent("#sync-email-error")) ?? "",
  );
  await syncPage.fill("#sync-email", "someone@example.com");
  check("typing again clears it", await syncPage.isHidden("#sync-email-error"));
  await syncPage.screenshot({ path: path.join(shots, "settings-sync-signed-out.png"), fullPage: true });
  const codeBox = await syncPage.evaluate(() => {
    const form = document.querySelector("#sync-code-form");
    form.hidden = false;
    const box = document.querySelector("#sync-code").getBoundingClientRect();
    form.hidden = true;
    return { width: Math.round(box.width), height: Math.round(box.height) };
  });
  check("the code box sits on one 40px line", codeBox.width === 160 && codeBox.height === 40, JSON.stringify(codeBox));
  /*
   * Email me a code is deliberately not pressed with a good address here: with
   * no host permission Chrome puts up its own bubble, which no script can
   * answer. The hub block at the end presses it against a stand-in server, and
   * scripts/e2e-sync.mjs signs in for real.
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
    "the settings button opens the manager on the settings pane",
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
      return { hidden: bar.hidden, tone: bar.dataset.tone ?? "", text: ((bar.querySelector(".fb-text") ?? bar.querySelector(".sel-count .bl") ?? bar.querySelector(".sel-count"))?.textContent ?? "").trim() };
    });
  /**
   * Audit F2: presses a button twice in one go, as a double click does, and
   * reports whether the first press made it busy at the size it had.
   */
  const pressTwice = (selector) =>
    manager.evaluate((css) => {
      const button = document.querySelector(css);
      if (!button) return { found: false, busy: false, disabled: false, sameSize: false };
      const before = button.getBoundingClientRect();
      button.click();
      const now = document.querySelector(css) ?? button;
      const after = now.getBoundingClientRect();
      const state = { found: true, busy: now.getAttribute("aria-busy") === "true", disabled: now.disabled, sameSize: before.width === after.width && before.height === after.height };
      button.click();
      now.click();
      return state;
    }, selector);
  /** Waits for the bar to say something; on a timeout the run goes on and the bar is printed. */
  const waitBar = (tone, pattern, timeout = 15_000) =>
    waitBarRaw(tone, pattern, timeout).then(
      () => true,
      async () => {
        const seen = await barState();
        check(`the bar says ${tone}: ${pattern.source}`, false, JSON.stringify(seen));
        return false;
      },
    );
  const waitBarRaw = (tone, pattern, timeout) =>
    manager.waitForFunction(
      ([want, source]) => {
        const bar = document.querySelector("#feedback-bar");
        const text = (bar.querySelector(".fb-text") ?? bar.querySelector(".sel-count .bl") ?? bar.querySelector(".sel-count"))?.textContent ?? "";
        return !bar.hidden && bar.dataset.tone === want && new RegExp(source).test(text);
      },
      [tone, pattern.source],
      { timeout },
    );
  const windowCount = () => worker.evaluate(async () => (await chrome.windows.getAll({})).length);
  /** Makes the page read everything again, as coming back to it does, and waits for Open now to repaint. */
  const reread = () =>
    manager.evaluate(
      () =>
        new Promise((resolve) => {
          const list = document.querySelector("#open-now");
          const seen = new MutationObserver(() => {
            seen.disconnect();
            setTimeout(resolve, 100);
          });
          seen.observe(list, { childList: true });
          document.dispatchEvent(new Event("visibilitychange"));
          setTimeout(() => resolve(), 3_000);
        }),
    );

  const rail = await manager.$$eval("#tasks [role='tab']", (nodes) => nodes.map((node) => node.textContent.trim()));
  check("the rail has four items: Sessions, Settings, Support, About", rail.join() === "Sessions,Settings,Support,About", rail.join());
  const titleRow = await manager.evaluate(() =>
    [...document.querySelector("#panel-sessions .titlebar").children]
      .filter((node) => node.tagName !== "INPUT" && (node.offsetParent !== null || node.classList.contains("theme-slot")))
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
  // Owner review item 4: a small browser mark, not a coloured letter, and a monitor for a computer not called a laptop.
  const marks = await manager.evaluate(() => {
    const mark = document.querySelector("#open-now .profile-row svg.bmark");
    const box = mark?.getBoundingClientRect();
    return { mark: mark?.getAttribute("class") ?? "", size: box ? `${box.width}x${box.height}` : "", letters: document.querySelectorAll("#open-now .brb").length, monitor: document.querySelector("#open-now .dev .devico path")?.getAttribute("d") ?? "" };
  });
  check("the browser profile row shows the Chrome mark at 20 px, with no letter badge", /bmark-chrome/.test(marks.mark) && marks.size === "20x20" && marks.letters === 0, JSON.stringify(marks));
  check("and the computer heading a desktop monitor", marks.monitor.startsWith("M3 4h18v12H3z"), marks.monitor);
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
  const boxHit = await firstWindow.locator(".ck-hit").evaluate((node) => node.getBoundingClientRect().toJSON());
  check("the window's box sits in a 40 px square to click", boxHit.width >= 40 && boxHit.height >= 40, JSON.stringify(boxHit));
  const rows = await manager.$$eval("#open-now .inner .trow[data-k]", (nodes) =>
    nodes.map((node) => ({
      time: node.querySelector(".tm .lg")?.textContent ?? "",
      unknown: node.querySelector(".tm .visually-hidden")?.textContent ?? "",
      address: node.querySelector(".dm-text")?.textContent ?? "",
      full: node.querySelector(".dm-text")?.getAttribute("title") ?? "",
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
  const savePress = await pressTwice("#feedback-bar [data-f='bar-save']");
  check("Save shows busy while it works, at the size it had", savePress.busy && savePress.disabled && savePress.sameSize, JSON.stringify(savePress));
  await waitBar("success", /^Saved 3 tabs as "/);
  check("Save says what it saved and under what name", true, (await barState()).text);
  check("a double press of Save saves once", (await manager.$$("#saved .session-row")).length === 1, String((await manager.$$("#saved .session-row")).length));
  check("the new Saved row is tinted where it landed", (await manager.$$("#saved .session-row.is-arrived")).length === 1);
  check("the bar offers Undo", (await manager.$("#feedback-bar .fb-undo")) !== null);
  // T-722 audit: the page repaints the bar on every change, and the tint's own
  // repaint comes 1.6 s later. Neither may move focus off Undo or insert the
  // live line again, which a screen reader would read twice.
  await manager.focus("#feedback-bar .fb-undo");
  await manager.evaluate(() => (document.querySelector("#feedback-bar .fb-line").smokeMark = true));
  await reread();
  await manager.waitForTimeout(1_900);
  const steady = await manager.evaluate(() => ({
    focus: document.activeElement?.classList.contains("fb-undo") === true,
    same: document.querySelector("#feedback-bar .fb-line")?.smokeMark === true,
    lines: document.querySelectorAll("#feedback-bar [role=status]").length,
  }));
  check("a repaint keeps focus on Undo", steady.focus, JSON.stringify(steady));
  check("and keeps the one live line it announced, rather than inserting it again", steady.same && steady.lines === 1, JSON.stringify(steady));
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
  // T-722 audit: choosing tabs while an error shows still answers. The
  // selection takes the slot and the error folds to a chip beside it.
  await tabRows.nth(0).locator("input").check();
  bar = await barState();
  check("choosing a tab while an error shows brings up the selection bar", bar.tone === "selection" && bar.text === "1 tab chosen", JSON.stringify(bar));
  check("with the error folded to a 1 problem chip beside it", ((await manager.textContent("#feedback-bar .fb-chip")) ?? "").trim() === "1 problem");
  await manager.screenshot({ path: path.join(shots, "sessions-error-chip.png") });
  await manager.click("#feedback-bar .fb-chip");
  check("the chip opens the error again", (await barState()).tone === "error");
  await tabRows.nth(1).locator("input").check();
  check("a new choice folds it again", (await barState()).tone === "selection" && (await manager.$("#feedback-bar .fb-chip")) !== null);
  await manager.click("#feedback-bar [data-f='bar-clear']");
  bar = await barState();
  check("clearing the choice shows the error in full until it is dismissed", bar.tone === "error" && /^Could not import package\.json/.test(bar.text), JSON.stringify(bar));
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
  // A double press: the second is ignored while the first opens, so two windows open, not four.
  const openKey = await smokeRow.getAttribute("data-key");
  const openPress = await pressTwice(`[data-f="so:${openKey}"]`);
  check("Open shows busy while it works, at the size it had", openPress.busy && openPress.disabled && openPress.sameSize, JSON.stringify(openPress));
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
  const restoreText = (await manager.textContent("#sessions-dialog-body")) ?? "";
  check("Details shows the restore report and the address that could not open", /Restored 6 tabs/.test(restoreText) && /chrome:\/\/settings/.test(restoreText), restoreText.slice(0, 200));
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

  /*
   * The bar after Open: "Opened N tabs asleep in W windows" when the browser left
   * every tab asleep, "Opened N tabs in W windows, K asleep" when it loaded some
   * (the tab in front, pinned tabs), "Opened N tabs in W windows" when none slept.
   * The matrix checks K against the browser; here any of the three is right.
   */
  const openedLine = (n, win, tail = "") =>
    new RegExp(`^Opened ${n} tabs? (asleep in ${win}|in ${win}(, \\d+ asleep)?)${tail}$`);
  /* T-722 audit: Open on a session whose tabs are already open says so in grey, with a way out. */
  const windowIds = () => worker.evaluate(async () => (await chrome.windows.getAll({})).map((win) => win.id));
  const keepWindows = await windowIds();
  const onetabRow = manager.locator("#saved .session-row", { hasText: "onetab" });
  await onetabRow.hover();
  await onetabRow.getByRole("button", { name: "Open onetab" }).click();
  await waitBar("success", openedLine(5, "\\d windows?"), 30_000);
  await onetabRow.hover();
  await onetabRow.getByRole("button", { name: "Open onetab" }).click();
  await waitBar("neutral", /^All 5 tabs are already open$/, 30_000);
  check("Open on tabs already open says so in the neutral tone, not as an error", true, (await barState()).text);
  const anywayLabel = await manager.$$eval("#feedback-bar .fb-btn", (nodes) => nodes.map((node) => node.textContent.trim()));
  check("and offers Open anyway", anywayLabel.includes("Open anyway"), anywayLabel.join(", "));
  // One of them closes: the next Open opens that one and offers the rest.
  await worker.evaluate(async (keep) => {
    const made = (await chrome.windows.getAll({ populate: true })).filter((win) => !keep.includes(win.id));
    const tab = made[0]?.tabs?.[1];
    if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
  }, keepWindows);
  await onetabRow.hover();
  await onetabRow.getByRole("button", { name: "Open onetab" }).click();
  await waitBar("success", openedLine(1, "1 window", "; 4 were already open"), 30_000);
  check("a partial Open says how many were already open", true, (await barState()).text);
  const tooLabel = await manager.$$eval("#feedback-bar .fb-btn", (nodes) => nodes.map((node) => node.textContent.trim()));
  check("and offers Open those too", tooLabel.includes("Open those too"), tooLabel.join(", "));
  const beforeToo = await windowCount();
  await manager.locator("#feedback-bar .fb-btn", { hasText: "Open those too" }).click();
  await waitBar("success", openedLine(4, "\\d windows?"), 30_000);
  check("Open those too opens exactly those, in new windows", (await windowCount()) > beforeToo);
  await worker.evaluate(async (keep) => {
    for (const win of await chrome.windows.getAll({})) if (!keep.includes(win.id)) await chrome.windows.remove(win.id);
  }, keepWindows);

  /* Rename and delete, from More, with Undo. */
  await smokeRow.hover();
  await smokeRow.getByRole("button", { name: "More for Smoke pack" }).click();
  await manager.getByRole("menuitem", { name: "Rename" }).click();
  const renameBox = await manager.$eval("#saved .rename", (node) => Math.round(node.getBoundingClientRect().height));
  check("the Saved rename field is one 40 px line, like every other field", renameBox === 40, String(renameBox));
  await manager.fill("#saved .rename", "Renamed pa");
  await reread();
  const typing = await manager.evaluate(() => {
    const field = document.querySelector("#saved .rename");
    return { there: Boolean(field), value: field?.value ?? "", focused: document.activeElement === field };
  });
  check("a repaint mid-rename keeps the field, what was typed and the focus", typing.there && typing.value === "Renamed pa" && typing.focused, JSON.stringify(typing));
  const storedName = await worker.evaluate(async () => (await chrome.storage.local.get("snapshots")).snapshots?.map((meta) => meta.name) ?? []);
  check("and saves nothing until Enter", !storedName.includes("Renamed pa"), storedName.join(", "));
  await manager.fill("#saved .rename", "Renamed pack");
  await manager.press("#saved .rename", "Enter");
  await waitBar("success", /^Renamed to "Renamed pack"$/);
  check("Rename works inline, Enter saves", (await manager.textContent("#saved")).includes("Renamed pack"));
  const renamedRow = manager.locator("#saved .session-row", { hasText: "Renamed pack" });
  await renamedRow.hover();
  await renamedRow.getByRole("button", { name: "More for Renamed pack" }).click();
  await manager.getByRole("menuitem", { name: "Export" }).click();
  await manager.waitForSelector("#export-panel:not([hidden])");
  await manager.keyboard.press("Escape");
  const backTo = await manager.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  check("closing a session's Export puts focus back on that row's More", backTo === "More for Renamed pack", backTo);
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
  // T-722 audit: the export title counts after the filters, so a duplicate left out is not counted.
  const openTotal = Number(await manager.textContent("#open-now .sechead .n"));
  await manager.click("#export-toggle");
  await manager.waitForFunction((total) => /^Export all (\d+) open tabs$/.test(document.querySelector("#export-title").textContent) && Number(/\d+/.exec(document.querySelector("#export-title").textContent)[0]) < total, openTotal, { timeout: 5_000 }).catch(() => undefined);
  const exportTitle = (await manager.textContent("#export-title")) ?? "";
  check("Export all counts the tabs the file will hold, after leaving out duplicates", Number(/\d+/.exec(exportTitle)?.[0]) < openTotal, `${exportTitle} of ${openTotal}`);
  await manager.keyboard.press("Escape");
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
  const combinePress = await pressTwice("#feedback-bar [data-f='bar-combine']");
  check("Combine shows busy while it works", combinePress.busy && combinePress.disabled, JSON.stringify(combinePress));
  await waitBar("success", /^Combined 2 sessions into one/);
  check("the combined session is named in the new words", ((await manager.textContent("#saved")) ?? "").includes("Combined, 2 sessions"));
  check("Combine leaves one session in place of two, even pressed twice", (await manager.$$("#saved .session-row")).length === savedBefore - 1);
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
  // Owner review item 6: plain words, grouped by computer then browser profile, wide enough for every name.
  const readCopy = () =>
    manager.evaluate(() => {
      const node = document.querySelector("#feedback-bar .copy-pop");
      const box = node.getBoundingClientRect();
      return {
        title: node.querySelector(".copy-title")?.textContent ?? "",
        computer: node.querySelector(".copy-computer")?.textContent.trim() ?? "",
        computerIcon: node.querySelectorAll(".copy-computer svg").length,
        browser: node.querySelector(".copy-browser")?.textContent.trim() ?? "",
        marks: node.querySelectorAll(".copy-browser svg.bmark, .copy-profile svg.bmark").length,
        targets: [...node.querySelectorAll(".copy-target .copy-name")].map((name) => name.textContent.trim()),
        profiles: node.querySelectorAll(".copy-profile").length,
        boxes: [...node.querySelectorAll(".copy-check")].map((label) => label.textContent.trim()),
        width: Math.round(box.width),
        height: Math.round(box.height),
        inView: box.left >= 0 && box.right <= innerWidth && box.top >= 0,
        vh: innerHeight,
        sideways: [...node.querySelectorAll(".copy-list")].some((list) => list.scrollWidth > list.clientWidth + 1),
        cut: [...node.querySelectorAll(".copy-name")].some((name) => name.scrollWidth > name.clientWidth + 1),
      };
    });
  const pop = await readCopy();
  check(
    "Copy to is titled Copy to, and lists windows as Window 1 with no new window rows",
    pop.title === "Copy to" && pop.targets.includes("Window 1") && !pop.targets.some((label) => /new window/i.test(label)),
    JSON.stringify(pop.targets),
  );
  check(
    "under the computer with its icon, then the browser mark with browser and profile",
    /This computer/.test(pop.computer) && pop.computerIcon === 1 && pop.browser === "Chrome · Default" && pop.marks >= 1,
    JSON.stringify(pop),
  );
  check(
    "Copy to is large, within the screen, and nothing in it is cut or scrolls sideways",
    pop.width > 400 && pop.width <= 560 && pop.height <= Math.ceil(pop.vh * 0.7) && pop.inView && !pop.sideways && !pop.cut,
    JSON.stringify({ width: pop.width, height: pop.height, sideways: pop.sideways, cut: pop.cut }),
  );
  check("its two boxes say In a new window and Move instead of copy", pop.boxes.join("|") === "In a new window|Move instead of copy", pop.boxes.join("|"));
  await manager.check("#feedback-bar [data-f='copy-new']");
  const fresh = await readCopy();
  check("In a new window turns the list into one row per browser profile", fresh.profiles >= 1 && fresh.targets.every((label) => label === "Chrome · Default"), JSON.stringify(fresh.targets));
  await manager.check("#feedback-bar .copy-move input");
  await manager.keyboard.press("Escape");
  await manager.click("#feedback-bar [data-f='bar-copy']");
  check(
    "both boxes are unticked again when Copy to reopens",
    !(await manager.isChecked("#feedback-bar .copy-move input")) && !(await manager.isChecked("#feedback-bar [data-f='copy-new']")),
  );
  await manager.screenshot({ path: path.join(shots, "sessions-copy-to.png") });
  await manager.setViewportSize({ width: 360, height: 800 });
  const sheet = await readCopy();
  check("on a phone Copy to is a sheet at the bottom, with nothing cut", sheet.width === 360 && sheet.inView && !sheet.sideways && !sheet.cut, JSON.stringify(sheet));
  await manager.screenshot({ path: path.join(shots, "sessions-copy-to-360.png") });
  await manager.setViewportSize({ width: 1280, height: 900 });
  await manager.check("#feedback-bar [data-f='copy-new']");
  await manager.locator("#feedback-bar .copy-profile").first().click();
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

  /*
   * T-722 audit: a choice belongs to its tab. Three tabs at the end of a
   * window; the last but one is chosen; the first closes elsewhere. After the
   * page reads again, the same tab is chosen, not the one that moved into its
   * place; when it closes too, nothing is chosen.
   */
  const choicePages = [];
  for (const url of ["https://example.com/closes-first", "https://example.com/kept-choice", "https://example.com/after-choice"]) {
    const page = await context.newPage();
    await page.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: `<title>${url}</title>ok` }));
    await page.goto(url).catch(() => undefined);
    choicePages.push(page);
  }
  await manager.bringToFront();
  await reread();
  const showEverything = () =>
    manager.evaluate(async () => {
      for (let round = 0; round < 6; round += 1) {
        const closed = [...document.querySelectorAll("#open-now .window-row .tog[aria-expanded='false']")];
        const more = [...document.querySelectorAll("#open-now .more-tabs")];
        if (closed.length + more.length === 0) return;
        for (const node of [...closed, ...more]) node.click();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
  await showEverything();
  const keptRow = manager.locator("#open-now .trow[data-k]", { hasText: "example.com/kept-choice" });
  await keptRow.locator("input").check();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://example.com/closes-first" });
    if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
  });
  await reread();
  await showEverything();
  const chosenNow = await manager.$$eval("#open-now .trow[data-k] input:checked", (boxes) => boxes.map((box) => box.closest(".trow").querySelector(".dm-text")?.textContent ?? ""));
  check("after a tab closes elsewhere, the chosen tab is still the one chosen", chosenNow.join() === "example.com/kept-choice", chosenNow.join(", "));
  check("and the bar still counts one", (await barState()).text === "1 tab chosen", JSON.stringify(await barState()));
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://example.com/kept-choice" });
    if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
  });
  await reread();
  await showEverything();
  const chosenAfter = await manager.$$eval("#open-now .trow[data-k] input:checked", (boxes) => boxes.length);
  check("when the chosen tab itself closes, nothing is chosen, not its neighbour", chosenAfter === 0 && (await barState()).tone !== "selection", JSON.stringify(await barState()));
  for (const page of choicePages) await page.close().catch(() => undefined);
  await manager.bringToFront();

  /*
   * Owner review items 2, 3 and 5: a tab parked by a suspender is shown, looked
   * up and acted on as the page it stands for, keeps its moon, and its address
   * copies from the cell. The suspender page is this extension's own id with a
   * path that does not exist: the address has the shape every suspender uses.
   */
  const parkedUrl = `chrome-extension://${extensionId}/suspended.html#ttl=Parked%20article&pos=0&uri=https://example.org/parked-article`;
  await worker.evaluate(async (url) => {
    await chrome.tabs.create({ url, active: false });
    // The address is reported once the page has committed, even a page that is not there.
    for (let wait = 0; wait < 50; wait += 1) {
      if ((await chrome.tabs.query({})).some((tab) => tab.url === url)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, parkedUrl);
  await manager.bringToFront();
  await reread();
  await showEverything();
  const parkedRow = manager.locator("#open-now .trow[data-k]", { hasText: "example.org/parked-article" });
  /*
   * The Sessions page builds its rows again whenever it refreshes, and a row
   * caught mid-rebuild is detached under a scroll. The locator finds the new
   * row on the next try, so a detached element is tried again, twice at most.
   */
  const reveal = async (locator) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await locator.scrollIntoViewIfNeeded({ timeout: 5_000 });
        return;
      } catch (error) {
        if (attempt >= 2 || !/not attached/.test(String(error))) throw error;
        await manager.waitForTimeout(300);
      }
    }
  };
  await parkedRow.waitFor({ timeout: 5_000 }).catch(() => undefined);
  const parked = await parkedRow.evaluate((node) => ({
    address: node.querySelector(".dm-text")?.textContent ?? "",
    full: node.querySelector(".dm-text")?.getAttribute("title") ?? "",
    title: node.querySelector(".tt")?.firstChild?.textContent ?? "",
    moon: node.querySelector(".zz")?.getAttribute("title") ?? "",
    icon: node.querySelector(".tab-avatar")?.textContent ?? "",
    any: document.querySelector("#open-now")?.textContent.includes("suspended.html") ?? true,
  })).catch((error) => ({ error: String(error) }));
  check(
    "a parked tab shows the real address and title, and the suspender's address nowhere",
    parked.address === "example.org/parked-article" && parked.full === "https://example.org/parked-article" && parked.title === "Parked article" && parked.any === false,
    JSON.stringify(parked),
  );
  check("it keeps the moon, whose tooltip says a suspender parked it", /parked by a tab suspender/.test(parked.moon ?? ""), parked.moon);
  check("its site icon is looked up by the real page: initials of the real title, not of the suspender", parked.icon === "PA", parked.icon);
  await reveal(parkedRow);
  await parkedRow.hover();
  await manager.screenshot({ path: path.join(shots, "sessions-parked-1280.png") });
  await manager.setViewportSize({ width: 360, height: 800 });
  // The page repaints when it crosses the phone width; the row is found again after.
  await manager.waitForTimeout(300);
  await reveal(parkedRow);
  await manager.screenshot({ path: path.join(shots, "sessions-parked-360.png") });
  await manager.setViewportSize({ width: 1280, height: 900 });
  await manager.waitForTimeout(300);
  await parkedRow.hover();
  const copyButton = parkedRow.locator(".copy-addr");
  const copyState = await copyButton.evaluate((node) => ({ label: node.getAttribute("aria-label"), tip: node.title, shown: getComputedStyle(node).opacity, size: `${node.getBoundingClientRect().width}x${node.getBoundingClientRect().height}` }));
  check("hovering the address shows a 40 px Copy address button", copyState.label === "Copy address" && copyState.tip === "Copy address" && copyState.shown === "1" && copyState.size === "40x40", JSON.stringify(copyState));
  await manager.mouse.move(5, 5);
  await settle(manager);
  const hiddenCopy = await copyButton.evaluate((node) => getComputedStyle(node).opacity);
  check("and hides it again when the pointer leaves", hiddenCopy === "0", hiddenCopy);
  // A page of an extension may write the clipboard but not read it back, so what the adapter writes is watched instead.
  await manager.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    window.__copied = [];
    navigator.clipboard.writeText = (text) => {
      window.__copied.push(text);
      return write(text);
    };
  });
  await parkedRow.hover();
  await copyButton.click();
  await waitBar("success", /^Address copied$/);
  const clip = await manager.evaluate(() => window.__copied.join(" | "));
  check("Copy address puts the real address on the clipboard, and the bar says Address copied", clip === "https://example.org/parked-article", clip);
  check("the box of the row was not ticked by the copy", !(await parkedRow.locator("input[type=checkbox]").isChecked()));
  // Copy to a new window opens the page itself; nothing says no extension may open the address.
  await parkedRow.locator("input[type=checkbox]").check();
  await manager.click("#feedback-bar [data-f='bar-copy']");
  await manager.check("#feedback-bar [data-f='copy-new']");
  await manager.locator("#feedback-bar .copy-profile").first().click();
  await waitBar("success", /^1 tab copied to a new window$|copied to a new window/);
  const realOpen = await worker.evaluate(async () => (await chrome.tabs.query({})).filter((tab) => (tab.url || tab.pendingUrl || "") === "https://example.org/parked-article").length);
  check("Copy to of a parked tab opens the real page, and succeeds", realOpen === 1, String(realOpen));
  await worker.evaluate(async (url) => {
    const ids = (await chrome.tabs.query({})).filter((tab) => [url, "https://example.org/parked-article"].includes(tab.url || tab.pendingUrl || "")).map((tab) => tab.id);
    if (ids.length > 0) await chrome.tabs.remove(ids);
  }, parkedUrl);
  await manager.locator("#feedback-bar .fb-close").click().catch(() => undefined);
  await reread();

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
  await waitBar("success", openedLine(12, "1 window"), 30_000);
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
    tag: document.querySelector("#open-now .window-row .profile-tag") ? "shown" : "none",
  }));
  check("at 360 px Sessions has no sideways scroll", phone.sideways <= 0, `${phone.sideways} px`);
  check("on a phone tab rows drop the address and the title row shows icons only", phone.address === "none" && phone.labels === "none", JSON.stringify(phone));
  check("window rows carry no profile tag: the browser profile row above says it", phone.tag === "none", phone.tag);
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
    "the three file commands have their shortcuts, and the sleep and sort commands none (ADR-068, ADR-070)",
    JSON.stringify(declared) ===
      JSON.stringify([
        "export-all-windows:Alt+Shift+E",
        "export-current-window:Alt+Shift+D",
        "keep-awake:",
        "save-snapshot:Alt+Shift+S",
        "sleep-other-windows:",
        "sleep-others:",
        "sleep-right:",
        "sleep-tab:",
        "sort-window:",
        "undo-sort:",
      ]),
    JSON.stringify(declared),
  );
  check("the Sessions page threw nothing during the run", managerErrors.length === 0, managerErrors.join(" | "));

  /* Settings, Support and About, lane 4 of the Sessions redesign ----------- */

  const options = await context.newPage();
  const optionErrors = [];
  options.on("pageerror", (error) => optionErrors.push(String(error)));
  await options.goto(`chrome-extension://${extensionId}/manager.html#settings`);
  await options.waitForSelector("#autosave");
  await options.setViewportSize({ width: 1100, height: 1000 });
  check("the settings pane loads without a console error", optionErrors.length === 0, optionErrors[0]);
  // ADR-068: the Sleep card, off by default, with its sentence; nothing cut on a phone.
  const sleepCard = await options.evaluate(() => ({
    on: document.querySelector("#sleep-switch")?.getAttribute("aria-checked"),
    sentence: document.querySelector("#sleep-desc")?.textContent ?? "",
    after: document.querySelector("#sleep-after")?.value,
  }));
  check(
    "Settings has a Sleep card, off by default, saying a sleeping tab loses unsaved typing",
    sleepCard.on === "false" && /anything typed and not saved is lost/.test(sleepCard.sentence) && sleepCard.after === "60",
    JSON.stringify(sleepCard),
  );
  await options.setViewportSize({ width: 360, height: 900 });
  await settle(options);
  const sleepWide = await options.evaluate(() => document.documentElement.scrollWidth);
  check("the Sleep card fits a 360 px phone with no sideways scroll", sleepWide <= 360, String(sleepWide));
  await options.locator("#sleep").screenshot({ path: path.join(shots, "settings-sleep-360.png") });
  await options.locator("#sorting").screenshot({ path: path.join(shots, "settings-sorting-360.png") });
  const sortingCard = await options.evaluate(() => ({
    mode: document.querySelector("#sort-mode-setting")?.value,
    dupes: document.querySelector("#sort-dupes")?.getAttribute("aria-checked"),
  }));
  check("Settings has a Sorting card: by site, closing duplicates off", sortingCard.mode === "site" && sortingCard.dupes === "false", JSON.stringify(sortingCard));
  await options.setViewportSize({ width: 1100, height: 1000 });
  await settle(options);
  check(
    "an address with #settings arrives on the settings pane",
    await options.evaluate(() => document.querySelector("#panel-settings")?.hasAttribute("hidden") === false),
  );
  const untranslated = await options.$$eval("[data-i18n]", (nodes) =>
    nodes.filter((node) => (node.textContent ?? "").trim() === (node.getAttribute("data-i18n") ?? "")).length,
  );
  check("every string on the page came from _locales", untranslated === 0, `${untranslated} keys showed as themselves`);
  check("the theme button moved into the Settings title row", (await options.$("#panel-settings .titlebar #theme-cycle")) !== null);
  check(
    "no restore speed, suspender or asleep switches are left (ADR-058)",
    (await options.$("#opt-recover")) === null && (await options.$("#restore-speed")) === null && (await options.$("#panel-settings .segmented")) === null,
  );

  /** What the page's own bar shows now. */
  const pageBar = (id) =>
    options.evaluate((selector) => {
      const bar = document.querySelector(selector);
      return { hidden: bar.hidden, tone: bar.dataset.tone ?? "", text: (bar.querySelector(".fb-text")?.textContent ?? "").trim() };
    }, id);
  const stored = () => worker.evaluate(async () => (await chrome.storage.local.get("settings")).settings ?? {});

  // Sync: one switch. Off, pressing it opens the sign in where it is.
  check("signed out, the sync switch is off", (await options.getAttribute("#sync-switch", "aria-checked")) === "false");
  const switchBox = await options.$eval("#sync-switch", (node) => node.getBoundingClientRect().toJSON());
  check("the sync switch is itself a 40 px target", switchBox.height >= 40 && switchBox.width >= 40, JSON.stringify(switchBox));
  check("and the sign in waits for it", await options.isHidden("#sync-flow"));
  await options.click("#sync-switch");
  check(
    "pressing it opens the sign in inline, with the email field focused",
    (await options.isVisible("#sync-email-form")) && (await options.evaluate(() => document.activeElement?.id)) === "sync-email",
  );
  check("the switch reads on while signing in", (await options.getAttribute("#sync-switch", "aria-checked")) === "true");
  await options.click("#sync-switch");
  check("pressing it again closes the sign in", await options.isHidden("#sync-flow"));

  // Saving: the interval menu.
  await options.selectOption("#autosave", "15");
  await options.waitForTimeout(300);
  check("choosing every 15 minutes stores 15", (await stored()).autoSnapshotMinutes === 15, JSON.stringify((await stored()).autoSnapshotMinutes));
  const intervalBar = await pageBar("#settings-bar");
  check("and the bar says so", intervalBar.tone === "success" && /every 15 minutes/.test(intervalBar.text), JSON.stringify(intervalBar));
  await options.selectOption("#autosave", "custom");
  check("Custom shows a number and a unit on the same line", (await options.isVisible("#autosave-number")) && (await options.isVisible("#autosave-unit")));
  const sameLine = await options.evaluate(() => {
    const a = document.querySelector("#autosave-number").getBoundingClientRect();
    const b = document.querySelector("#autosave-unit").getBoundingClientRect();
    return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) < 4;
  });
  check("side by side", sameLine);
  await options.fill("#autosave-number", "0");
  await options.dispatchEvent("#autosave-number", "change");
  await options.waitForTimeout(200);
  check(
    "0 minutes is refused inline, next to the field, and nothing is stored",
    (await options.isVisible("#autosave-error")) && (await options.getAttribute("#autosave-number", "aria-invalid")) === "true" && (await stored()).autoSnapshotMinutes === 15,
    await options.textContent("#autosave-error"),
  );
  await options.selectOption("#autosave-unit", "days");
  await options.fill("#autosave-number", "8");
  await options.dispatchEvent("#autosave-number", "change");
  await options.waitForTimeout(200);
  check("8 days is over a week, refused", (await options.isVisible("#autosave-error")) && (await stored()).autoSnapshotMinutes === 15);
  await options.selectOption("#autosave-unit", "hours");
  await options.fill("#autosave-number", "2");
  await options.dispatchEvent("#autosave-number", "change");
  await options.waitForTimeout(300);
  check("2 hours is stored as 120 minutes and the error goes", (await stored()).autoSnapshotMinutes === 120 && (await options.isHidden("#autosave-error")));
  await options.reload();
  await options.waitForSelector("#autosave");
  check(
    "after a reload the custom interval shows as 2 hours",
    (await options.inputValue("#autosave")) === "custom" && (await options.inputValue("#autosave-number")) === "2" && (await options.inputValue("#autosave-unit")) === "hours",
  );
  // Keep the last N.
  await options.fill("#autosave-keep", "60");
  await options.dispatchEvent("#autosave-keep", "change");
  await options.waitForTimeout(200);
  check("keeping 60 is refused inline (1 to 50)", (await options.isVisible("#keep-error")) && (await stored()).autoSnapshotKeep === 10);
  await options.fill("#autosave-keep", "20");
  await options.dispatchEvent("#autosave-keep", "change");
  await options.waitForTimeout(300);
  check("keeping 20 is stored", (await stored()).autoSnapshotKeep === 20 && (await options.isHidden("#keep-error")));
  // A stored 75, which an older version could keep, shows as it is and is not flagged.
  await options.evaluate(() => document.activeElement?.blur());
  await worker.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, autoSnapshotKeep: 75 } });
  });
  await options.waitForFunction(() => document.querySelector("#autosave-keep").value === "75", null, { timeout: 5_000 }).catch(() => undefined);
  await options.dispatchEvent("#autosave-keep", "input");
  await options.dispatchEvent("#autosave-keep", "change");
  check(
    "a stored 75 shows in the keep field without an error, and stays",
    (await options.inputValue("#autosave-keep")) === "75" && (await options.isHidden("#keep-error")) && (await options.getAttribute("#autosave-keep", "aria-invalid")) !== "true" && (await stored()).autoSnapshotKeep === 75,
  );
  await options.fill("#autosave-keep", "20");
  await options.dispatchEvent("#autosave-keep", "change");
  await options.waitForTimeout(300);

  await options.waitForSelector("#shortcuts li");
  const shortcuts = await options.textContent("#shortcuts");
  check("settings lists the keyboard shortcuts the browser reports", /Alt\+Shift\+E/.test(shortcuts ?? ""), shortcuts ?? "");
  const shortcutsArriving = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
  await options.click("#shortcuts-change");
  const shortcutsPage = await shortcutsArriving;
  await shortcutsPage?.waitForLoadState("domcontentloaded").catch(() => undefined);
  check(
    "Change opens the browser's own shortcuts page",
    (shortcutsPage?.url() ?? "").startsWith("chrome://extensions/shortcuts") && (await options.isHidden("#shortcuts-fallback")),
    shortcutsPage?.url() ?? "no page opened",
  );
  await shortcutsPage?.close();

  // About: the version with What's new, and Privacy.
  await options.click("#tab-about");
  const version = await options.textContent("#version");
  check("about names the version", /^TabsPack \d+\.\d+\.\d+$/.test(version ?? ""), version ?? "");
  check("the theme button follows to the About title row", (await options.$("#panel-about .titlebar #theme-cycle")) !== null);
  const aboutArriving = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
  await context.route("https://palworks.github.io/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "privacy" }));
  await options.click("#about-privacy");
  const aboutPage = await aboutArriving;
  await aboutPage?.waitForURL(/palworks\.github\.io/, { timeout: 10_000 }).catch(() => undefined);
  check("Read opens the privacy policy as a page, not a request", (aboutPage?.url() ?? "").startsWith("https://palworks.github.io/tabspack/privacy/"), aboutPage?.url() ?? "none");
  await aboutPage?.close();
  check("What's new is offered beside the version", await options.isVisible("#about-whats-new"));
  for (const theme of ["light", "dark"]) {
    await options.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await settle(options);
    await options.screenshot({ path: path.join(shots, `about-${theme}.png`), fullPage: true });
  }
  await options.evaluate(() => delete document.documentElement.dataset.theme);
  await options.click("#tab-settings");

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
  check("the choice is stored", (await stored()).theme === "light", String((await stored()).theme));

  await options.click("#reset");
  await options.waitForTimeout(300);
  const afterReset = await stored();
  check(
    "reset puts every setting back",
    afterReset.theme === "system" && afterReset.autoSnapshotMinutes === 30 && afterReset.autoSnapshotKeep === 10 && afterReset.openPlaceholder === true,
    JSON.stringify(afterReset),
  );
  const resetBar = await pageBar("#settings-bar");
  check("the bar says so, with Undo", resetBar.tone === "success" && (await options.isVisible("#settings-bar .fb-undo")), JSON.stringify(resetBar));
  check("the interval menu repaints to every 30 minutes", (await options.inputValue("#autosave")) === "30");
  await options.screenshot({ path: path.join(shots, "settings-light.png"), fullPage: true });
  check("the theme button follows the reset back to System", /^Theme: System/.test((await options.getAttribute("#theme-cycle", "aria-label")) ?? ""));
  await options.click("#settings-bar .fb-undo");
  await options.waitForTimeout(300);
  const afterUndo = await stored();
  check("Undo puts back the settings the reset replaced", afterUndo.theme === "light" && afterUndo.autoSnapshotKeep === 20, JSON.stringify(afterUndo));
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
    const small = [];
    for (const pane of ["sessions", "settings", "support", "about"]) {
      document.querySelector(`#tab-${pane}`).click();
      const scope = pane === "sessions" ? "#panel-sessions .titlebar button, #panel-sessions .tog, #panel-sessions .ib" : `#panel-${pane} button, #panel-${pane} select, #panel-${pane} input:not([type=checkbox]):not([type=file])`;
      for (const node of document.querySelectorAll(scope)) {
        if (node.offsetParent === null || node.getAttribute("aria-hidden") === "true") continue;
        const box = node.getBoundingClientRect();
        // A switch draws a 26 px track inside a button that is itself 40 px tall: the button is measured.
        const height = box.height;
        if (height < 40 || (node.matches(".ib") && box.width < 40)) small.push(`${pane}:${node.id || node.className}`);
      }
    }
    return small;
  });
  check("every control on every page is a 40px target on a phone", targetsSmall.length === 0, targetsSmall.join(", "));
  await options.setViewportSize({ width: 1100, height: 1000 });

  /* Support, with the extension as it installs: no host permission ------- */
  await options.click("#tab-support");
  check("Support has a subject with the suggested placeholder", (await options.getAttribute("#support-subject", "placeholder")) === "Something is broken / Idea / Question");
  await options.click("#support-send");
  await options.waitForTimeout(300);
  const errorsShown = await options.evaluate(() =>
    ["#support-subject-error", "#support-message-error", "#support-email-error"].map((id) => !document.querySelector(id).hidden),
  );
  check("Send on an empty form shows an error next to each field", errorsShown.every(Boolean), JSON.stringify(errorsShown));
  check("and focus goes to the first one", (await options.evaluate(() => document.activeElement?.id)) === "support-subject");
  check("the fields say they are invalid", (await options.getAttribute("#support-email", "aria-invalid")) === "true");
  await options.fill("#support-subject", "Preview missing");
  await options.fill("#support-message", "The preview did not appear after I chose a file.");
  await options.fill("#support-email", "not-an-address");
  await options.waitForTimeout(150);
  check(
    "fixing a field clears its error as it is typed, and a bad email keeps its own",
    (await options.isHidden("#support-subject-error")) && (await options.isHidden("#support-message-error")) && /incomplete/.test((await options.textContent("#support-email-error")) ?? ""),
    await options.textContent("#support-email-error"),
  );
  check("the counter follows the message", (await options.textContent("#support-count")) === "48 / 4000", await options.textContent("#support-count"));
  await options.setInputFiles("#support-files", [
    { name: "screenshot.png", mimeType: "image/png", buffer: SMOKE_PNG },
    { name: "drawing.png", mimeType: "image/png", buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>") },
  ]);
  await options.waitForSelector("#support-file-list .file", { timeout: 5_000 }).catch(() => undefined);
  const files = await options.$$eval("#support-file-list .file", (nodes) => nodes.map((node) => node.querySelector(".file-name")?.textContent));
  check("a real PNG is attached, with a thumbnail and its size", files.join() === "screenshot.png" && (await options.$("#support-file-list img.file-thumb")) !== null, files.join());
  const fileRefusal = (await options.textContent("#support-files-error")) ?? "";
  check("an SVG named .png is refused by its first bytes, inline", /"drawing\.png" is not a PNG/.test(fileRefusal) && (await options.isVisible("#support-files-error")), fileRefusal);
  for (const theme of ["light", "dark"]) {
    await options.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await settle(options);
    await options.screenshot({ path: path.join(shots, `support-${theme}.png`), fullPage: true });
  }
  await options.evaluate(() => delete document.documentElement.dataset.theme);
  await options.click("#support-file-list .ib");
  check("remove takes the file off, and focus returns to Attach", (await options.$$("#support-file-list .file")).length === 0 && (await options.evaluate(() => document.activeElement?.id)) === "support-attach");
  check("the review card offers the Chrome Web Store", ((await options.textContent("#rate-button")) ?? "").includes("Chrome Web Store"));
  check("its stars are decorative: hidden from assistive technology and the tab order", (await options.getAttribute("#rate-stars", "aria-hidden")) === "true" && (await options.getAttribute("#rate-stars", "tabindex")) === "-1");
  const reviewArriving = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
  await context.route("https://chromewebstore.google.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "store" }));
  await options.click("#rate-stars");
  const reviewPage = await reviewArriving;
  await reviewPage?.waitForURL(/chromewebstore/, { timeout: 10_000 }).catch(() => undefined);
  check("the stars open the review page", (reviewPage?.url() ?? "").startsWith("https://chromewebstore.google.com/detail/"), reviewPage?.url() ?? "none");
  await reviewPage?.close();

  const diagnostics = (await options.textContent("#support-diagnostics")) ?? "";
  check("the details name the browser", /Chrom/i.test(diagnostics), diagnostics);
  check(
    "and carry nothing about the tabs",
    !/example\.com|http/i.test(diagnostics) && !/\b\d+ tabs?\b/i.test(diagnostics),
    diagnostics,
  );

  /*
   * Send is not pressed with a valid form here. With no host permission Chrome
   * puts up its own permission bubble, which is browser chrome no script can
   * answer, so the granted path is exercised in a second context below. An
   * invalid form asks for nothing, which is what was pressed above.
   */
  const noHost = await options.evaluate(() =>
    chrome.permissions.contains({ origins: ["https://tabspack-support.palworks.ai/*"] }),
  );
  check("a default install holds no host permission at all", noHost === false, String(noHost));
  check("the Support page threw nothing", optionErrors.length === 0, optionErrors.join(" | "));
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

  /* Anonymous usage counts, T-728 and ADR-063 ----------------------------- */
  console.log("smoke: anonymous usage counts");
  const usageSwitch = () => options.getAttribute("#usage-switch", "aria-checked");
  await options.waitForFunction(() => document.querySelector("#usage-switch")?.getAttribute("aria-checked") === "true", null, { timeout: 5_000 }).catch(() => undefined);
  check("on Chrome, usage counts are on by default, with a switch in Settings", (await usageSwitch()) === "true", await usageSwitch());
  const usageBox = await options.locator("#usage-switch").boundingBox();
  check("the switch is at least 40px to press", (usageBox?.height ?? 0) >= 40 || (usageBox?.width ?? 0) >= 40, JSON.stringify(usageBox));
  const queued = await worker.evaluate(async () => (await chrome.storage.local.get("analyticsQueue")).analyticsQueue ?? []);
  check("using TabsPack queued events locally, and sent nothing yet", queued.length > 0 && eventRequests.length === 0, `${queued.length} queued, ${eventRequests.length} sent`);
  const fireFlush = () => worker.evaluate(() => chrome.alarms.create("analytics-flush", { when: Date.now() + 200 }));
  await fireFlush();
  for (let waited = 0; waited < 10_000 && eventRequests.length === 0; waited += 200) await new Promise((resolve) => setTimeout(resolve, 200));
  check("the flush sends one batched request to /v1/events", eventRequests.length === 1, String(eventRequests.length));
  const sentBatch = JSON.parse(eventRequests[0]?.body || "{}");
  const allowedEvent = /^(installed|updated|daily_active|popup_opened|manager_opened|session_saved|session_restored|export_done|import_done|sync_signin_started|sync_signed_in|device_approved|tabs_copied|tabs_moved|support_sent|settings_changed|error_shown)$/;
  check(
    "it carries only the allowed keys",
    JSON.stringify(Object.keys(sentBatch).sort()) === JSON.stringify(["browser", "events", "id", "locale", "v", "ver"]) &&
      (sentBatch.events ?? []).every((event) => allowedEvent.test(event.name) && Object.keys(event).sort().join() === "name,props" && Object.values(event.props).every((value) => /^[a-z0-9_+-]+$/.test(value))),
    eventRequests[0]?.body,
  );
  check("and no address, title or host from any tab", !/example\.(com|org)|https?:|chrome-extension:/i.test(eventRequests[0]?.body ?? ""), eventRequests[0]?.body);
  check("the queue is gone once sent", (await worker.evaluate(async () => (await chrome.storage.local.get("analyticsQueue")).analyticsQueue ?? null)) === null);

  await options.click("#usage-switch");
  await options.waitForFunction(() => document.querySelector("#usage-switch")?.getAttribute("aria-checked") === "false", null, { timeout: 5_000 }).catch(() => undefined);
  const offState = await worker.evaluate(async () => (await chrome.storage.local.get(["analytics", "analyticsQueue"])));
  check("turned off, the install id and the queue are deleted at once", JSON.stringify(offState) === JSON.stringify({ analytics: { enabled: false } }), JSON.stringify(offState));
  const popupAgain = await context.newPage();
  await popupAgain.goto(`chrome-extension://${extensionId}/popup.html`);
  await popupAgain.waitForSelector("#hero:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
  await options.click("#tab-about");
  await options.click("#tab-settings");
  await new Promise((resolve) => setTimeout(resolve, 500));
  const stillQueued = await worker.evaluate(async () => (await chrome.storage.local.get("analyticsQueue")).analyticsQueue ?? null);
  check("while off, using TabsPack queues nothing", stillQueued === null, JSON.stringify(stillQueued));
  await fireFlush();
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  check("and no request reaches /v1/events", eventRequests.length === 1, String(eventRequests.length));
  await popupAgain.close();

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
  // Usage counts are answered and kept out of the support checks below: T-728.
  await context2.route("https://tabspack-support.palworks.ai/v1/events", (route) => route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } }));
  await context2.route("https://tabspack-support.palworks.ai/v1/support", async (route) => {
    seen.push({ url: route.request().url(), body: route.request().postData() });
    await route.fulfill({
      status: answer,
      contentType: "application/json",
      body: JSON.stringify({ ok: answer < 400 }),
    });
  });

  // The sync host is granted in this copy too; no request to it may leave the machine.
  await context2.route("https://tabspack-sync.palworks.ai/**", (route) => route.abort());

  try {
    const id2 = unpackedExtensionId(granted);
    const page = await context2.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    await page.goto(`chrome-extension://${id2}/manager.html#support`);
    await page.waitForSelector("#support-send");
    const supportBar = () => page.evaluate(() => document.querySelector("#support-bar .fb-text")?.textContent ?? "");

    await page.fill("#support-subject", "Preview missing");
    await page.fill("#support-message", "The preview did not appear after I chose a file.");
    await page.fill("#support-email", "someone@example.com");
    await page.setInputFiles("#support-files", [{ name: "screenshot.png", mimeType: "image/png", buffer: SMOKE_PNG }]);
    await page.waitForSelector("#support-file-list .file");
    const before = await page.evaluate(() => document.querySelector("#support-send").getBoundingClientRect().width);
    await page.click("#support-send");
    const during = await page.evaluate(() => ({
      text: document.querySelector("#support-send").textContent,
      width: document.querySelector("#support-send").getBoundingClientRect().width,
    }));
    check("Send keeps its width while it works", during.width === before, JSON.stringify({ before, during }));
    await page.waitForFunction(() => /Sent/.test(document.querySelector("#support-bar .fb-text")?.textContent ?? ""), null, {
      timeout: 10_000,
    });

    check("a granted host sends, and the bar says so", true, await supportBar());
    check(
      "the subject, message and attachment are cleared, so the same report cannot go twice",
      (await page.inputValue("#support-message")) === "" && (await page.inputValue("#support-subject")) === "" && (await page.$$("#support-file-list .file")).length === 0,
    );
    check("exactly one request left", seen.length === 1, String(seen.length));
    check("and it went to the pinned endpoint", seen[0]?.url === "https://tabspack-support.palworks.ai/v1/support", seen[0]?.url);

    const payload = JSON.parse(seen[0]?.body ?? "{}");
    check(
      "carrying the T-725 fields and nothing else",
      JSON.stringify(Object.keys(payload).sort()) === JSON.stringify(["attachments", "body", "replyTo", "subject", "v", "website"]),
      Object.keys(payload).join(","),
    );
    check("the subject typed, prefixed", payload.subject === "[TabsPack] Preview missing", payload.subject);
    check("the attachment as its sniffed type, in base64", payload.attachments?.length === 1 && payload.attachments[0].mime === "image/png" && payload.attachments[0].data === SMOKE_PNG.toString("base64"));
    check("with the honeypot empty", payload.website === "");
    check(
      "and nothing about the tabs anywhere in it",
      !/example\.com\/one|example\.com\/two|favicon|windowId/i.test(seen[0]?.body ?? ""),
    );

    // A relay that refuses must not lose the message.
    answer = 500;
    await page.fill("#support-subject", "Second report");
    await page.fill("#support-message", "A second report, for the failure path.");
    await page.setInputFiles("#support-files", [{ name: "screenshot.png", mimeType: "image/png", buffer: SMOKE_PNG }]);
    await page.waitForSelector("#support-file-list .file");
    await page.click("#support-send");
    await page.waitForFunction(
      () => /email app|clipboard/i.test(document.querySelector("#support-bar .fb-text")?.textContent ?? ""),
      null,
      { timeout: 10_000 },
    );
    const fallback = await supportBar();
    check("a refusal falls back to the mail app rather than failing", true, fallback);
    check("and says the attachments were not included", /attachments were not included/.test(fallback), fallback);
    check(
      "and the message is still there to send",
      (await page.inputValue("#support-message")) === "A second report, for the failure path." && (await page.$$("#support-file-list .file")).length === 1,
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

    /* Signed in, through seeded storage: the naming card and the device list (T-724) */
    const seedSync = (confirmed) =>
      page.evaluate(async (confirmed) => {
        const now = Date.now();
        const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await new Promise((resolve, reject) => {
          const opening = indexedDB.open("tabspack-sync", 1);
          opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
          opening.onerror = reject;
          opening.onsuccess = () => {
            const tx = opening.result.transaction("keys", "readwrite");
            tx.objectStore("keys").put(key, "data");
            tx.oncomplete = () => {
              opening.result.close();
              resolve();
            };
          };
        });
        const label = (computer, profile, browser, os) => ({ name: computer, computer, profile, browser, os, extensionVersion: "1.3.0" });
        const device = (deviceId, l, ago) => ({ deviceId, keyId: "k1", counter: 3, size: 900, updatedAt: now - ago, lastSeenAt: now - ago, label: l, read: "ok" });
        await chrome.storage.local.set({
          syncState: {
            accountId: "acct", deviceId: "self", deviceName: "", email: "you@example.com", keyId: "k1", lastUploadAt: now - 60_000,
            lastSignature: null, counter: 3, seenCounters: {}, lastError: null, computer: "", profile: "", namesConfirmed: confirmed,
          },
          syncToken: "token",
          syncCache: {
            fetchedAt: now, self: "self", cap: 10,
            devices: [
              device("self", label("Linux computer", "Default", "Chrome", "Linux"), 60_000),
              device("d2", label("Home PC", "Work", "Chrome", "Linux"), 120_000),
              device("d3", label("Office laptop", "Work", "Edge", "Windows"), 180_000),
            ],
          },
        });
      }, confirmed);
    await seedSync(false);
    await page.goto(`chrome-extension://${id2}/manager.html#settings`);
    await page.waitForSelector("#naming-card:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
    check("signed in with the key and never named, the naming card shows", await page.isVisible("#naming-card"));
    check(
      "at the top of the page that shows, under its title row",
      await page.evaluate(() => document.querySelector("#panel-settings .titlebar")?.nextElementSibling?.id === "naming-card"),
    );
    const choices = await page.$$eval("#naming-card .naming-choice", (nodes) => nodes.map((node) => node.textContent.trim()));
    check("it offers the computers the other devices are on, and a new one", choices.join() === "Home PC,Office laptop,A new computer", choices.join());
    check("the new name is prefilled with the default", (await page.inputValue("#naming-card input[type=text]")) === "Linux computer");
    check("and the profile with Default", (await page.inputValue("#naming-card input[id$=-profile]")) === "Default");
    const namingSmall = await page.$$eval("#naming-card button, #naming-card .naming-choice, #naming-card input[type=text]", (nodes) =>
      nodes.filter((node) => node.getBoundingClientRect().height < 40).length,
    );
    check("every target on the card is 40px", namingSmall === 0, String(namingSmall));
    await page.click("#tab-support");
    check("it follows to the page that shows", await page.evaluate(() => document.querySelector("#panel-support .titlebar")?.nextElementSibling?.id === "naming-card"));
    await page.click("#tab-settings");
    for (const [width, theme] of [[1280, "light"], [1280, "dark"], [360, "light"], [360, "dark"]]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
      await settle(page);
      await page.screenshot({ path: path.join(shots, `naming-card-${width}-${theme}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.check("#naming-card input[value='Home PC']");
    await page.fill("#naming-card input[id$=-profile]", "Personal");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#naming-card", { state: "hidden", timeout: 10_000 }).catch(() => undefined);
    const named = await page.evaluate(async () => (await chrome.storage.local.get("syncState")).syncState);
    check(
      "Save stores both names through setDeviceNames and closes the card",
      named?.computer === "Home PC" && named?.profile === "Personal" && named?.namesConfirmed === true && (await page.isHidden("#naming-card")),
      JSON.stringify({ computer: named?.computer, profile: named?.profile, confirmed: named?.namesConfirmed }),
    );
    await page.waitForFunction(() => /Personal profile on Home PC/.test(document.querySelector("#settings-bar .fb-text")?.textContent ?? ""), null, { timeout: 5_000 }).catch(() => undefined);
    check("and the bar says how this browser now shows", /Personal profile on Home PC/.test((await page.textContent("#settings-bar")) ?? ""));

    // The device list, grouped by computer.
    await page.waitForSelector("#sync-device-list .dgroup", { timeout: 10_000 }).catch(() => undefined);
    const groups = await page.$$eval("#sync-device-list .dgroup", (nodes) =>
      nodes.map((node) => `${node.querySelector(".dhead .set-label")?.textContent}:${node.querySelectorAll(".drow").length}`),
    );
    check("the device list is grouped by computer, this browser's first", groups.join() === "Home PC:2,Office laptop:1", groups.join());
    check("the sync switch is on", (await page.getAttribute("#sync-switch", "aria-checked")) === "true");
    check("this browser's computer has a pencil", (await page.$("#sync-device-list .dgroup:first-child .dhead button[data-pen='computer']")) !== null);
    const bins = await page.$$eval("#sync-device-list .drow", (rows) => rows.map((row) => (row.querySelector(".tag") ? "self" : "") + (row.querySelector("button[aria-label^='Remove']") ? "bin" : "")));
    check("every other browser profile has a bin, and this one none", bins.join() === "self,bin,bin", bins.join());
    for (const [width, theme] of [[1280, "light"], [1280, "dark"], [360, "light"], [360, "dark"]]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
      await settle(page);
      await page.screenshot({ path: path.join(shots, `settings-devices-${width}-${theme}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.click("#sync-device-list button[aria-label^='Remove Edge']");
    check("Remove takes the row away at once", (await page.$$("#sync-device-list .drow")).length === 2);
    check("with Undo in the bar", await page.isVisible("#settings-bar .fb-undo"));
    await page.click("#settings-bar .fb-undo");
    check("Undo puts it back, and nothing was sent", (await page.$$("#sync-device-list .drow")).length === 3);
    // Owner review item 1: the rename field is one line, 40 px, inline with its row, at both widths.
    const marksInList = await page.$$eval("#sync-device-list .drow svg.bmark", (nodes) => nodes.map((node) => node.getAttribute("class")));
    check("each browser profile in the device list shows its browser's mark", marksInList.length === 3 && marksInList.filter((name) => /bmark-chrome/.test(name)).length === 2 && marksInList.some((name) => /bmark-edge/.test(name)), marksInList.join(" | "));
    const laptopIcon = await page.$$eval("#sync-device-list .dhead .devico path", (nodes) => nodes.map((node) => node.getAttribute("d")));
    check("a computer named a laptop gets a laptop, the others a monitor", laptopIcon[0]?.startsWith("M3 4h18v12H3z") && laptopIcon[1]?.startsWith("M5 5h14v10H5z"), laptopIcon.join(" | "));
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.click("#sync-device-list button[data-pen='computer']");
      const field = await page.$eval("#sync-device-list .dhead .dname-input", (node) => {
        const box = node.getBoundingClientRect();
        const row = node.closest(".dhead").getBoundingClientRect();
        return { width: Math.round(box.width), height: Math.round(box.height), inRow: box.left >= row.left && box.right <= row.right, focused: document.activeElement === node };
      });
      check(`at ${width} px the computer's rename field is one 40 px line inside its row, focused`, field.height === 40 && field.width >= 120 && field.width <= 320 && field.inRow && field.focused, JSON.stringify(field));
      await page.screenshot({ path: path.join(shots, `settings-rename-${width}.png`), fullPage: true });
      await page.fill("#sync-device-list .dhead .dname-input", "Not kept");
      await page.keyboard.press("Escape");
      const after = await page.$eval("#sync-device-list .dgroup:first-child .dhead .set-label", (node) => node.textContent);
      check(`at ${width} px Escape cancels the rename and puts the pencil back`, after === "Home PC" && (await page.$("#sync-device-list .dname-input")) === null, after);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.click("#sync-device-list button[data-pen='profile']");
    const profileField = await page.$eval("#sync-device-list .dname-input", (node) => Math.round(node.getBoundingClientRect().height));
    check("the profile's rename field is 40 px too", profileField === 40, String(profileField));
    await page.fill("#sync-device-list .dname-input", "Work");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(500);
    const renamed = await page.evaluate(async () => (await chrome.storage.local.get("syncState")).syncState);
    check("the pencil renames this browser's profile through setDeviceNames", renamed?.profile === "Work" && renamed?.computer === "Home PC", JSON.stringify(renamed?.profile));
    check("the Settings page threw nothing", pageErrors.length === 0, pageErrors.join(" | "));

    // The popup: the names, and the card when they were never asked.
    await seedSync(false);
    const popup2 = await context2.newPage();
    await popup2.setViewportSize({ width: 360, height: 700 });
    await popup2.goto(`chrome-extension://${id2}/popup.html`);
    await popup2.waitForSelector("#naming-card:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
    check("the popup shows the naming card too", await popup2.isVisible("#naming-card"));
    for (const theme of ["light", "dark"]) {
      await popup2.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
      await settle(popup2);
      await popup2.screenshot({ path: path.join(shots, `popup-naming-${theme}.png`), fullPage: true });
    }
    await popup2.keyboard.press("Tab");
    await popup2.focus("#naming-card .naming-close");
    await popup2.keyboard.press("Escape");
    await popup2.waitForSelector("#naming-card", { state: "hidden", timeout: 5_000 }).catch(() => undefined);
    const dismissed = await popup2.evaluate(async () => (await chrome.storage.local.get("syncState")).syncState);
    check("Escape closes it, keeps the defaults and is not asked again", dismissed?.namesConfirmed === true && dismissed?.computer === "", JSON.stringify(dismissed?.namesConfirmed));
    // The sync host is refused in this context: the cached list stays, and the line says offline.
    await popup2.waitForFunction(() => /^Offline/.test(document.querySelector("#who-status")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => undefined);
    const offlineLine = (await popup2.textContent("#who-status")) ?? "";
    check("offline, the popup says so and keeps the cached devices", /^Offline · As of /.test(offlineLine) && (await popup2.$$(".hub-dev")).length === 2, offlineLine);
    const rowsText = await popup2.$$eval(".hub-dev", (nodes) => nodes.map((node) => node.textContent));
    check("and every other device by computer, browser and profile", rowsText.some((text) => /Office laptop/.test(text) && /Edge · Work/.test(text)), rowsText.join(" | "));

    // T-722 audit: with sync on, a Recent row says which computer it came from.
    await page.evaluate(async () => {
      const text = JSON.stringify({ format: "tabspack", schemaVersion: 1, exportedAt: "2026-09-27T10:00:00+00:00", windows: [{ id: "w1", tabs: [{ index: 0, url: "https://example.com/r", title: "R" }] }] });
      await chrome.storage.local.set({ recoverySessions: [{ capturedAt: Date.parse("2026-09-27T18:00:00Z"), signature: "r", windows: 1, tabs: 1, text }] });
    });
    await page.goto(`chrome-extension://${id2}/manager.html`);
    await page.waitForSelector("#recent .session-row", { timeout: 10_000 }).catch(() => undefined);
    await page.waitForFunction(() => /· (Home PC|Linux computer)$/.test(document.querySelector("#recent .session-row .rmeta")?.textContent ?? ""), null, { timeout: 5_000 }).catch(() => undefined);
    const recentMeta = (await page.textContent("#recent .session-row .rmeta")) ?? "";
    check("with sync on, a Recent row ends with the computer it came from", /^1 window · 1 tab · .+ · (Home PC|Linux computer)$/.test(recentMeta), recentMeta);
  } finally {
    await context2.close();
    await rm(profile2, { recursive: true, force: true });
    await rm(granted, { recursive: true, force: true });
  }
}

/* The popup as a sync hub, and the two-line sign in, T-727 ------------------ */
console.log("smoke: the popup as a sync hub and the two-line sign in");
await runHubChecks({
  chromium,
  launch: { ...(executablePath ? { executablePath } : { channel: "chrome" }), headless: !headed, env: desktop.env },
  extension,
  root,
  shots,
  check,
  settle,
  unpackedExtensionId,
});

if (failures.length > 0) {
  console.error(`\nsmoke: ${failures.length} check${failures.length === 1 ? "" : "s"} failed`);
  process.exit(1);
}
console.log("smoke: all checks passed");
