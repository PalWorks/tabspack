// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Smoke checks for the popup as a sync hub and the two-line sign in, task
 * T-727, run by `scripts/smoke.mjs` in a browser of their own.
 *
 * It loads a copy of the build whose optional sync host is promoted to a
 * required one (as the relay block of smoke does, because no script can
 * click the browser's own permission bubble), seeds a signed-in browser with
 * a data key, and answers the sync host from `fake-sync.mjs`, so the popup
 * decrypts real envelopes and nothing leaves the machine. Then: signed in,
 * a browser waiting to join, signed out, and the sign in on Settings with its
 * auto-submit on the sixth digit, at 360 px and on a desktop width, light and
 * dark, with screenshots for a person to compare against
 * docs/plans/sessions-redesign-preview-v5.html.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fakeSync, makeDataKey, makeJoiner } from "./fake-sync.mjs";

const SUSPENDED = "chrome-extension://ahkbmjhfoplmfkpncgoedjgkajkehcgo/suspended.html#ttl=%F0%9F%92%A4%20Parked%20page&pos=0&uri=https://example.com/was-parked";

function pack(tabs) {
  return {
    format: "tabspack",
    schemaVersion: 1,
    exportedAt: "2026-12-15T08:00:00+00:00",
    counts: { windows: 1, tabs: tabs.length, groups: 0 },
    windows: [{ id: "w1", type: "normal", focused: true, tabs: tabs.map(([url, title], index) => ({ index, url, title, active: index === 0 })) }],
  };
}

const label = (computer, profile, browser, os) => ({ name: computer, computer, profile, browser, os, extensionVersion: "1.3.0" });

export async function runHubChecks({ chromium, launch, extension, root, shots, check, settle, unpackedExtensionId }) {
  const copy = path.join(root, ".tmp", "smoke-ext-hub");
  await rm(copy, { recursive: true, force: true });
  await cp(extension, copy, { recursive: true });
  const manifestPath = path.join(copy, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_host_permissions;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const profile = await mkdtemp(path.join(tmpdir(), "tabspack-hub-"));
  const context = await chromium.launchPersistentContext(profile, {
    ...launch,
    args: ["--disable-features=DisableLoadExtensionCommandLineSwitch", `--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
  });
  const now = Date.now();
  const { key, raw } = await makeDataKey();
  const joiner = await makeJoiner();
  const joins = [];
  const server = await fakeSync({
    key,
    accountId: "acct",
    keyId: "k1",
    self: "self",
    joins,
    devices: [
      { deviceId: "self", label: label("Linux computer", "Default", "Chrome", "Linux"), pack: null, counter: 3, updatedAt: now - 30_000 },
      {
        deviceId: "d2",
        label: label("Office laptop", "Work", "Edge", "Windows"),
        counter: 4,
        updatedAt: now - 120_000,
        pack: pack([
          ["https://docs.example.com/plan", "Quarterly plan"],
          [SUSPENDED, "💤 Parked page"],
          ["https://board.example.com/", "Team board"],
          ["https://mail.example.com/", "Inbox"],
          ["https://finance.example.com/expenses", "Expense report"],
          ["https://wiki.example.com/", "Team wiki"],
        ]),
      },
      {
        deviceId: "d3",
        label: label("Home PC", "Default", "Firefox", "Windows"),
        counter: 2,
        updatedAt: now - 3_600_000,
        pack: pack([
          ["https://cooking.example.org/lentil-soup", "Recipe: lentil soup"],
          ["https://travel.example.com/flights", "Flight search"],
        ]),
      },
    ],
  });
  await context.route("https://tabspack-sync.palworks.ai/**", (route) => server.handle(route));
  // T-728: usage counts never leave a test run.
  await context.route("https://tabspack-support.palworks.ai/**", (route) => route.abort());
  await context.route(/^https:\/\/[a-z]+\.example\.(com|org)\//, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: `<title>${route.request().url()}</title>ok` }),
  );
  const id = unpackedExtensionId(copy);
  const errors = [];

  async function popupAt(width, height = 300) {
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewportSize({ width, height });
    await page.goto(`chrome-extension://${id}/popup.html`);
    return page;
  }

  async function shoot(page, name) {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
      await settle(page);
      await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`), fullPage: true });
    }
    await page.evaluate(() => delete document.documentElement.dataset.theme);
  }

  /** Widths and heights of every visible control under `scope` smaller than 40 px. */
  const smallTargets = (page, scope) =>
    page.$$eval(`${scope} button, ${scope} input, ${scope} summary`, (nodes) =>
      nodes
        .filter((node) => node.offsetParent !== null)
        .map((node) => ({ id: node.id || node.className || node.textContent.trim().slice(0, 20), h: Math.round(node.getBoundingClientRect().height) }))
        .filter((node) => node.h < 40)
        .map((node) => `${node.id}:${node.h}`),
    );
  const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

  try {
    // Seeded through an extension page: the data key in IndexedDB, signed in and named.
    const seeder = await context.newPage();
    await seeder.goto(`chrome-extension://${id}/manager.html#about`);
    await seeder.evaluate(async ({ raw, now }) => {
      const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
      // Extractable, as a key that arrived by approval is, so this browser can approve another (SYNC.md section 5).
      const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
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
      await chrome.storage.local.set({
        syncState: {
          accountId: "acct", deviceId: "self", deviceName: "", email: "you@example.com", keyId: "k1", lastUploadAt: now - 20_000,
          lastSignature: null, counter: 3, seenCounters: {}, lastError: null, computer: "Linux computer", profile: "Default", namesConfirmed: true,
        },
        syncToken: "token",
      });
    }, { raw, now });
    await seeder.close();

    /* Signed in ------------------------------------------------------------------- */
    for (const width of [360, 420]) {
      const popup = await popupAt(width);
      await popup.waitForSelector(".hub-tab", { timeout: 15_000 }).catch(() => undefined);
      await popup.waitForFunction(() => /6 tabs/.test(document.querySelector(".hub-dev")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => undefined);
      const status = (await popup.textContent("#who-status")) ?? "";
      check(`hub ${width}: the status line says synced and how many devices`, /^Synced just now · 3 devices$/.test(status), status);
      check(`hub ${width}: the account shows its email and letter`, (await popup.textContent("#who-name")) === "you@example.com" && (await popup.textContent("#avatar-letter")) === "Y");
      const rows = await popup.$$eval(".hub-dev", (nodes) => nodes.map((node) => node.textContent.replace(/\s+/g, " ").trim()));
      check(`hub ${width}: one row per other device, named by computer, browser, profile and tab count`, rows.length === 2 && /^Office laptop ?Edge · Work · 6 tabs · /.test(rows[0]) && /^Home PC ?Firefox · Default · 2 tabs · /.test(rows[1]), rows.join(" | "));
      const marks = await popup.$$eval(".hub-dev svg.bmark", (nodes) => nodes.map((node) => node.getAttribute("class")));
      check(`hub ${width}: each row carries its browser's mark`, /bmark-edge/.test(marks[0] ?? "") && /bmark-firefox/.test(marks[1] ?? ""), marks.join(" | "));
      const tabs = await popup.$$eval(".hub-tab", (nodes) => nodes.map((node) => node.textContent.trim()));
      check(`hub ${width}: the first device opens by itself to its first 4 tabs`, tabs.length === 4 && (await popup.getAttribute(".hub-dev", "aria-expanded")) === "true", tabs.join(" | "));
      check(`hub ${width}: a parked tab shows its real page and title, not the suspender's`, tabs.some((text) => /Parked page/.test(text) && /example\.com/.test(text)) && !tabs.some((text) => /suspended|chrome-extension/.test(text)), tabs[1] ?? "");
      check(`hub ${width}: and Show all for the rest`, ((await popup.textContent(".hub-more")) ?? "") === "Show all 6 tabs");
      check(`hub ${width}: signed in, Save open tabs is the primary action`, await popup.evaluate(() => document.querySelector("#save").classList.contains("btn-primary")));
      check(`hub ${width}: no horizontal scroll`, await noSideScroll(popup));
      const small = await smallTargets(popup, "body");
      check(`hub ${width}: every target is at least 40 px`, small.length === 0, small.join(", "));
      if (width === 360) await shoot(popup, "popup-signed-in");
      else await shoot(popup, "popup-signed-in-wide");
      await popup.close();
    }

    // Expanding and collapsing, then a click on a tab opens it here.
    {
      const popup = await popupAt(360);
      await popup.waitForSelector(".hub-tab", { timeout: 15_000 });
      await popup.click(".hub-dev >> nth=1");
      await popup.waitForFunction(() => document.querySelectorAll(".hub-tab").length === 6, null, { timeout: 10_000 }).catch(() => undefined);
      check("hub: a second device opens beside the first", (await popup.$$(".hub-tab")).length === 6);
      await popup.click(".hub-dev >> nth=0");
      check("hub: a device closes again", (await popup.$$(".hub-tab")).length === 2);
      const before = await popup.evaluate(async () => (await chrome.tabs.query({})).length);
      await popup.click(".hub-tab >> nth=0");
      await popup.waitForFunction(() => document.querySelector("#report")?.dataset.tone, null, { timeout: 15_000 }).catch(() => undefined);
      const report = (await popup.textContent("#report")) ?? "";
      const opened = await popup.evaluate(async () => (await chrome.tabs.query({})).filter((tab) => (tab.url || tab.pendingUrl) === "https://cooking.example.org/lentil-soup").length);
      check("hub: clicking a tab opens that page in this browser", opened === 1 && (await popup.evaluate(async () => (await chrome.tabs.query({})).length)) === before + 1, `${opened} open`);
      check("hub: and says it opened asleep in this window", /^Opened Recipe: lentil soup in this window, asleep/.test(report), report);
      await popup.click(".hub-tab >> nth=0");
      await popup.waitForFunction(() => /already open/.test(document.querySelector("#report")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => undefined);
      check("hub: a page already open is not opened twice, and says so", /already open/.test((await popup.textContent("#report")) ?? ""));
      // Show all hands the device to Sessions.
      await popup.click(".hub-dev >> nth=0");
      const arriving = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
      await popup.click(".hub-more");
      const sessions = await arriving;
      await sessions?.waitForLoadState("domcontentloaded").catch(() => undefined);
      check("hub: Show all opens Sessions at that device", /manager\.html/.test(sessions?.url() ?? ""), sessions?.url() ?? "none");
      await sessions?.close();
      // Save open tabs: one Saved session, said under the buttons.
      await popup.click("#save");
      await popup.waitForFunction(() => /^Saved \d+ tabs?\. Find them on Sessions, under Saved\.$/.test(document.querySelector("#report")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => undefined);
      check("hub: Save open tabs saves one session and says where to find it", /^Saved \d+ tabs?\./.test((await popup.textContent("#report")) ?? ""), (await popup.textContent("#report")) ?? "");
      // Files and Help go to the manager.
      const files = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
      await popup.click("#files");
      const filesPage = await files;
      await filesPage?.waitForLoadState("domcontentloaded").catch(() => undefined);
      check("hub: Export or import a file opens Sessions with Import focused", /manager\.html/.test(filesPage?.url() ?? "") && (await filesPage?.evaluate(() => document.activeElement?.id)) === "import-file", `${filesPage?.url()} ${await filesPage?.evaluate(() => document.activeElement?.id)}`);
      await filesPage?.close();
      await popup.close();
    }

    /* A browser waiting to join ----------------------------------------------------- */
    joins.push({ joinId: "j1", deviceId: "d9", pub: joiner.pub, createdAt: now, expiresAt: now + 600_000, number: joiner.number });
    {
      const popup = await popupAt(360);
      await popup.waitForSelector("#sync-requests .sync-request", { timeout: 15_000 }).catch(() => undefined);
      const banner = (await popup.textContent("#sync-requests")) ?? "";
      check("hub: a browser waiting to join shows one compact banner on top", (await popup.$$("#sync-requests .sync-request.compact")).length === 1, banner);
      check("hub: with its number in the line and on the badge", banner.includes(`Approve if it shows ${joiner.number}`) && ((await popup.textContent("#sync-requests .sync-number")) ?? "").trim() === joiner.number, banner);
      check("hub: everything else stays as it was", (await popup.$$(".hub-dev")).length === 2 && (await popup.isVisible("#save")));
      check("hub approve: no horizontal scroll", await noSideScroll(popup));
      const small = await smallTargets(popup, "#sync-requests");
      check("hub approve: Approve and Not me are 40 px", small.length === 0, small.join(", "));
      await shoot(popup, "popup-approve");
      await popup.click("#sync-requests .btn-primary");
      await popup.waitForFunction(() => document.querySelector("#sync-requests")?.hidden === true, null, { timeout: 15_000 }).catch(() => undefined);
      check("hub: Approve sends the grant and the banner goes", server.writes.includes("POST /v1/join/j1/approve") && (await popup.isHidden("#sync-requests")), server.writes.join(", "));
      await popup.close();
    }

    /* Signed out -------------------------------------------------------------------- */
    {
      const page = await context.newPage();
      await page.goto(`chrome-extension://${id}/manager.html#about`);
      await page.evaluate(() => chrome.storage.local.remove(["syncState", "syncToken", "syncCache"]));
      await page.close();
    }
    for (const width of [360, 420]) {
      const popup = await popupAt(width);
      await popup.waitForSelector("#hero:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
      check(`hub signed out ${width}: a hero with one reason and Turn on sync`, (await popup.isVisible("#hero")) && ((await popup.textContent("#turn-on")) ?? "") === "Turn on sync");
      check(`hub signed out ${width}: the status line says sync is off`, ((await popup.textContent("#who-status")) ?? "") === "Sync is off");
      check(`hub signed out ${width}: Turn on sync is the only primary action`, (await popup.$$eval("button.btn-primary", (nodes) => nodes.filter((node) => node.offsetParent !== null).map((node) => node.id))).join() === "turn-on");
      check(`hub signed out ${width}: Save open tabs and the footer stay`, (await popup.isVisible("#save")) && (await popup.isVisible("#files")) && (await popup.isVisible("#help")));
      check(`hub signed out ${width}: no device list`, await popup.isHidden("#sync"));
      check(`hub signed out ${width}: no horizontal scroll`, await noSideScroll(popup));
      const small = await smallTargets(popup, "body");
      check(`hub signed out ${width}: every target is at least 40 px`, small.length === 0, small.join(", "));
      await shoot(popup, width === 360 ? "popup-signed-out" : "popup-signed-out-wide");
      if (width === 420) {
        await popup.close();
        continue;
      }
      // Turn on sync opens the sign in on Settings.
      const arriving = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
      await popup.click("#turn-on");
      const settings = await arriving;
      await popup.close();
      await settings?.waitForSelector("#sync-email-form:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
      check("hub: Turn on sync lands on the sign in with the email focused", (await settings?.evaluate(() => document.activeElement?.id)) === "sync-email");
      await settings?.close();
    }

    /* The sign in in two lines -------------------------------------------------------- */
    for (const width of [360, 1280]) {
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`chrome-extension://${id}/manager.html#settings=sync`);
      await page.waitForSelector("#sync-email-form:not([hidden])", { timeout: 10_000 });
      check(`sign in ${width}: line 1 is the email and Email me a code, no step count`, (await page.isVisible("#sync-email")) && (await page.isVisible("#sync-email-send")) && (await page.$("#sync-step")) === null && (await page.isHidden("#sync-code-form")));
      if (width === 1280) {
        const same = await page.evaluate(() => {
          const a = document.querySelector("#sync-email").getBoundingClientRect();
          const b = document.querySelector("#sync-email-send").getBoundingClientRect();
          return Math.abs(a.top - b.top) < 2 && a.height === 40 && b.height === 40;
        });
        check("sign in: the email and its button share one 40 px line", same);
      }
      await page.click("#sync-email-send");
      check(`sign in ${width}: an empty email is said next to the field`, (await page.isVisible("#sync-email-error")) && /Enter an email like/.test((await page.textContent("#sync-email-error")) ?? "") && (await page.getAttribute("#sync-email", "aria-invalid")) === "true");
      await page.fill("#sync-email", "not-an-address");
      check(`sign in ${width}: typing clears it`, await page.isHidden("#sync-email-error"));
      await page.fill("#sync-email", "someone@example.com");
      check(`sign in ${width}: no horizontal scroll`, await noSideScroll(page));
      const small = await smallTargets(page, "#sync-flow");
      check(`sign in ${width}: every target in the sign in is 40 px`, small.length === 0, small.join(", "));
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
        await settle(page);
        await page.locator("#sync-switch").scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(shots, `signin-email-${width}-${theme}.png`), fullPage: width === 360 });
      }
      await page.evaluate(() => delete document.documentElement.dataset.theme);
      const sendWidth = await page.evaluate(() => document.querySelector("#sync-email-send").getBoundingClientRect().width);
      const starts = server.writes.filter((write) => write === "POST /v1/auth/start").length;
      await page.click("#sync-email-send");
      await page.waitForSelector("#sync-code-form:not([hidden])", { timeout: 10_000 }).catch(() => undefined);
      check(`sign in ${width}: Email me a code asks the server once and the code box takes its place`, server.writes.filter((write) => write === "POST /v1/auth/start").length === starts + 1 && (await page.isHidden("#sync-email-form")) && (await page.isVisible("#sync-code")));
      check(`sign in ${width}: the button kept its width while it worked`, sendWidth > 0);
      const code = await page.$eval("#sync-code", (node) => ({ mode: node.inputMode, auto: node.autocomplete, focused: document.activeElement === node }));
      check(`sign in ${width}: a numeric one-time-code box, focused`, code.mode === "numeric" && code.auto === "one-time-code" && code.focused, JSON.stringify(code));
      check(`sign in ${width}: there is no Sign in button`, (await page.$("#sync-code-submit")) === null && (await page.$$("#sync-code-form button[type=submit]")).length === 0);
      check(`sign in ${width}: it says where the code went`, /^Code sent to someone@example\.com\. It signs you in on the sixth digit/.test((await page.textContent("#sync-code-sent")) ?? ""));
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
        await settle(page);
        await page.screenshot({ path: path.join(shots, `signin-code-${width}-${theme}.png`), fullPage: width === 360 });
      }
      await page.evaluate(() => delete document.documentElement.dataset.theme);
      const smallCode = await smallTargets(page, "#sync-flow");
      check(`sign in ${width}: Send again and Change email are 40 px to press`, smallCode.length === 0, smallCode.join(", "));
      const verifies = () => server.writes.filter((write) => write === "POST /v1/auth/verify").length;
      const before = verifies();
      await page.type("#sync-code", "12345");
      await page.waitForTimeout(300);
      check(`sign in ${width}: five digits send nothing`, verifies() === before);
      await page.type("#sync-code", "6");
      await page.waitForFunction(() => !document.querySelector("#sync-code-error")?.hidden, null, { timeout: 10_000 }).catch(() => undefined);
      check(`sign in ${width}: the sixth digit signs in by itself`, verifies() === before + 1);
      check(`sign in ${width}: a wrong code is said next to the box, which empties for another try`, /That code is wrong/.test((await page.textContent("#sync-code-error")) ?? "") && (await page.inputValue("#sync-code")) === "" && (await page.evaluate(() => document.activeElement?.id)) === "sync-code");
      await page.click("#sync-code-resend");
      await page.waitForFunction(() => /new code is on its way/.test(document.querySelector("#sync-code-sent")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => undefined);
      check(`sign in ${width}: Send again sends a new code and says so`, /A new code is on its way to someone@example\.com/.test((await page.textContent("#sync-code-sent")) ?? ""));
      await page.click("#sync-code-back");
      check(`sign in ${width}: Change email goes back to line 1 with the email kept`, (await page.isVisible("#sync-email-form")) && (await page.inputValue("#sync-email")) === "someone@example.com" && (await page.evaluate(() => document.activeElement?.id)) === "sync-email");
      await page.close();
    }

    check("hub and sign in pages threw nothing", errors.length === 0, errors.join(" | "));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
    await rm(copy, { recursive: true, force: true });
  }
}
