// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Chrome Web Store artwork: five screenshots, the marquee and the small
 * promo tile, plus a padded store icon.
 *
 *   node scripts/gen-store-art.mjs              capture the interface, then compose
 *   node scripts/gen-store-art.mjs --compose    compose from the last captures only
 *   node scripts/gen-store-art.mjs --capture    capture only
 *
 * Two stages, and the split is the point.
 *
 * **Capture** runs the real, built extension in a real Chromium and photographs
 * its real pages: the popup (a sync hub since T-727, ADR-062), the export pane,
 * the import preview, a restore and the snapshots pane. The session in them is the demo one in
 * assets/promo/demo-session.mjs. Every page request is answered here with a page
 * carrying the demo title, so a capture run never reaches the internet, and the
 * browser is given no way to start a desktop application
 * (scripts/lib/no-mail-client.mjs).
 *
 * One thing is staged and it is said here rather than hidden: the last-opened
 * time of each tab. A browser sets that itself and no API can, so the export
 * pane is fed the demo session's ages through a wrapper on `windows.getAll`.
 * The page, the code and the wording are the shipped ones.
 *
 * **Compose** lays the captures into designed frames, from
 * assets/promo/art.html, and writes the PNGs the dashboard takes into
 * assets/store/. Composing is cheap and deterministic, so a change of headline
 * does not need a browser session.
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { quietDesktop } from "./lib/no-mail-client.mjs";
import { demoIndex, demoPack } from "../assets/promo/demo-session.mjs";
import { fakeSync, makeDataKey } from "./lib/fake-sync.mjs";

const root = path.resolve(import.meta.dirname, "..");
const captures = path.join(root, "assets", "promo", "captures");
const store = path.join(root, "assets", "store");
const composeOnly = process.argv.includes("--compose");
const captureOnly = process.argv.includes("--capture");

const require = createRequire(import.meta.url);
let chromium;
try {
  const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
  ({ chromium } = require(require.resolve("playwright", { paths: [globalRoot, root] })));
} catch {
  console.log("store-art: playwright is not installed, skipping");
  process.exit(0);
}

function bundledChromium() {
  const base = path.join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(base)) return null;
  const builds = readdirSync(base)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const build of builds) {
    const candidate = path.join(base, build, "chrome-linux64", "chrome");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function unpackedId(absolutePath) {
  const digest = createHash("sha256").update(absolutePath, "utf8").digest("hex");
  return [...digest.slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

const executablePath = bundledChromium();
const desktop = await quietDesktop();

/* ----------------------------------------------------------------------- */
/* Capture                                                                  */
/* ----------------------------------------------------------------------- */

/** A device label as the extension seals it (ADR-059). */
const label = (computer, profile, browser, os) => ({ name: computer, computer, profile, browser, os, extensionVersion: "1.3.0" });

async function capture() {
  if (!existsSync(path.join(root, "dist", "chrome", "manifest.json"))) {
    console.error("store-art: run npm run build first");
    process.exit(1);
  }
  await rm(captures, { recursive: true, force: true });
  await mkdir(captures, { recursive: true });

  /*
   * A copy of the build with two things granted up front, because no driver
   * can answer a browser's own permission prompt: tab groups, so the groups
   * show as the product draws them, and the sync host, so the signed-in
   * pages can talk to the stand-in server below.
   */
  const work = await mkdtemp(path.join(tmpdir(), "tabspack-art-"));
  const ext = path.join(work, "ext");
  await cp(path.join(root, "dist", "chrome"), ext, { recursive: true });
  const manifestPath = path.join(ext, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.permissions = [...new Set([...(manifest.permissions ?? []), "tabGroups"])];
  manifest.optional_permissions = (manifest.optional_permissions ?? []).filter((p) => p !== "tabGroups");
  manifest.host_permissions = [...new Set([...(manifest.host_permissions ?? []), ...(manifest.optional_host_permissions ?? [])])];
  delete manifest.optional_host_permissions;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  const id = unpackedId(ext);

  const now = Date.now();
  const packs = [
    { file: "Thesis research.tabspack.json", body: demoPack(now) },
    { file: "Lisbon trip.tabspack.json", body: demoPack(now - 9 * 86_400_000, ["Lisbon"]) },
  ];
  for (const pack of packs) await writeFile(path.join(work, pack.file), `${JSON.stringify(pack.body, null, 2)}\n`);

  /*
   * The other two devices on the account, answered by the same stand-in the
   * smoke run uses (scripts/lib/fake-sync.mjs): real envelopes sealed under a
   * data key that this browser is also given, so the pages decrypt them with
   * the shipped code. Nothing reaches the sync server.
   */
  const { key, raw } = await makeDataKey();
  const server = await fakeSync({
    key,
    accountId: "acct",
    keyId: "k1",
    self: "self",
    devices: [
      { deviceId: "self", label: label("Laptop", "Personal", "Chrome", "macOS"), pack: null, counter: 3, updatedAt: now - 20_000 },
      { deviceId: "d2", label: label("Office PC", "Work", "Edge", "Windows"), pack: demoPack(now, ["Work"]), counter: 5, updatedAt: now - 4 * 60_000 },
      { deviceId: "d3", label: label("Home desktop", "Default", "Firefox", "Windows"), pack: demoPack(now, ["Lisbon"]), counter: 2, updatedAt: now - 2 * 3_600_000 },
    ],
  });

  const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    headless: true,
    deviceScaleFactor: 2,
    viewport: { width: 1200, height: 860 },
    colorScheme: "light",
    env: desktop.env,
    args: [
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      // No hostname resolves: a request the routes below miss dies here.
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });

  const index = demoIndex();
  const byHref = new Map([...index].map(([url, tab]) => [new URL(url).href, tab]));
  await context.route(/^https?:\/\//, (route) => {
    const tab = byHref.get(new URL(route.request().url()).href);
    const title = tab ? tab.title : "Page";
    return route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><meta charset="utf-8"><title>${title.replace(/</g, "&lt;")}</title><body style="font:16px system-ui;padding:40px">${title.replace(/</g, "&lt;")}</body>`,
    });
  });

  // Registered after the catch-all, because Playwright tries the newest route first.
  await context.route("https://tabspack-sync.palworks.ai/**", (route) => server.handle(route));
  await context.route("https://tabspack-support.palworks.ai/**", (route) => route.abort());

  // The staged ages, as before: a browser sets lastAccessed itself and no API can.
  const ages = Object.fromEntries([...byHref].map(([href, tab]) => [href, tab.days]));
  await context.addInitScript(({ ages, now }) => {
    if (location.protocol !== "chrome-extension:") return;
    const api = globalThis.chrome?.windows;
    if (!api || api.__staged) return;
    const stage = (wins) => {
      for (const win of wins ?? []) {
        for (const tab of win.tabs ?? []) {
          let href = tab.url;
          try { href = new URL(tab.url).href; } catch {}
          if (href in ages) tab.lastAccessed = now - ages[href] * 86_400_000;
        }
      }
      return wins;
    };
    const original = api.getAll.bind(api);
    const staged = (...args) => {
      const last = args[args.length - 1];
      if (typeof last === "function") return original(...args.slice(0, -1), (wins) => last(stage(wins)));
      return Promise.resolve(original(...args)).then(stage);
    };
    try { api.getAll = staged; } catch {}
    if (api.getAll !== staged) Object.defineProperty(api, "getAll", { value: staged, configurable: true, writable: true });
    api.__staged = true;
  }, { ages, now });

  /*
   * The manager is photographed at 960 CSS pixels wide, not a desktop's 1200:
   * the store shows a screenshot at 1280 by 800 with the words beside it, and
   * a narrower page keeps the interface's own text readable at that size.
   */
  const MANAGER_WIDTH = 960;
  const meta = { network: "", managerWidth: MANAGER_WIDTH };
  const themes = ["light", "dark"];
  const settle = async (page) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
  };
  const boxOf = (page, ...selectors) => page.evaluate((sels) => {
    const rs = sels.map((s) => document.querySelector(s)?.getBoundingClientRect()).filter(Boolean);
    const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
    const right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
    return { x, y: y + window.scrollY, width: right - x, height: bottom - y };
  }, selectors);
  const themed = async (page, name, shoot) => {
    for (const theme of themes) {
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
      await settle(page);
      await shoot(path.join(captures, `${name}-${theme}.png`));
    }
    await page.evaluate(() => delete document.documentElement.dataset.theme);
  };

  try {
    if (context.serviceWorkers().length === 0) await context.waitForEvent("serviceworker", { timeout: 15_000 });
    const manager = context.pages()[0] ?? (await context.newPage());
    for (const p of context.pages()) if (p !== manager) await p.close().catch(() => {});
    // Set before the manager joins the demo window below: after that move Playwright can no longer resize it.
    await manager.setViewportSize({ width: MANAGER_WIDTH, height: 860 });
    await manager.goto(`chrome-extension://${id}/manager.html#about`);

    // Signed in and named, with the data key, as smoke-hub.mjs does it; usage counts off.
    await manager.evaluate(async ({ raw, now }) => {
      const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
      const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
      await new Promise((resolve, reject) => {
        const opening = indexedDB.open("tabspack-sync", 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
        opening.onerror = reject;
        opening.onsuccess = () => {
          const tx = opening.result.transaction("keys", "readwrite");
          tx.objectStore("keys").put(key, "data");
          tx.oncomplete = () => { opening.result.close(); resolve(); };
        };
      });
      await chrome.storage.local.set({
        analytics: { enabled: false },
        syncState: {
          accountId: "acct", deviceId: "self", deviceName: "", email: "alex@example.com", keyId: "k1", lastUploadAt: now - 20_000,
          lastSignature: null, counter: 3, seenCounters: {}, lastError: null, computer: "Laptop", profile: "Personal", namesConfirmed: true,
        },
        syncToken: "token",
      });
    }, { raw, now });

    // This browser's own window: the Thesis session, with its pins and groups, as a person would have it open.
    const thesis = (await import("../assets/promo/demo-session.mjs")).DEMO_WINDOWS[0];
    const groups = (await import("../assets/promo/demo-session.mjs")).DEMO_GROUPS;
    await manager.evaluate(async ({ tabs, groups }) => {
      const self = await chrome.tabs.getCurrent();
      const win = await chrome.windows.create({ url: tabs.map((t) => t.url), focused: true });
      const created = (await chrome.tabs.query({ windowId: win.id })).sort((a, b) => a.index - b.index);
      for (const [i, t] of tabs.entries()) if (t.pinned) await chrome.tabs.update(created[i].id, { pinned: true });
      const byGroup = new Map();
      for (const [i, t] of tabs.entries()) if (t.group) byGroup.set(t.group, [...(byGroup.get(t.group) ?? []), created[i].id]);
      for (const [title, ids] of byGroup) {
        const gid = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: win.id } });
        await chrome.tabGroups.update(gid, { title, color: groups[title].color, collapsed: groups[title].collapsed });
      }
      const active = tabs.findIndex((t) => t.active);
      if (active >= 0) await chrome.tabs.update(created[active].id, { active: true });
      // The manager joins that window, as it would for a person, and the empty start window goes.
      const others = (await chrome.tabs.query({ windowId: self.windowId })).filter((t) => t.id !== self.id);
      await chrome.tabs.move(self.id, { windowId: win.id, index: -1 });
      for (const t of others) await chrome.tabs.remove(t.id).catch(() => {});
      await chrome.tabs.update(self.id, { active: true });
    }, { tabs: thesis.tabs, groups });
    /*
     * Playwright attaches to a new window's tabs only after their first
     * navigation, which the route therefore misses (and the resolver rule
     * kills). A reload, once attached, goes through the route.
     */
    await manager.waitForTimeout(1500);
    await manager.evaluate(async () => {
      for (const t of await chrome.tabs.query({})) if (/^https?:/.test(t.url || t.pendingUrl || "")) await chrome.tabs.reload(t.id);
    });
    // Every tab settles its demo title before anything is photographed.
    await manager.waitForFunction(async (count) => {
      const tabs = (await chrome.tabs.query({})).filter((t) => /^https?:/.test(t.url || t.pendingUrl || ""));
      return tabs.length >= count && tabs.every((t) => t.status === "complete" && t.title && !/^[\w.-]+\.[a-z]{2,}$/.test(t.title));
    }, thesis.tabs.length, { timeout: 30_000, polling: 500 }).catch(() => console.log("store-art: some titles did not settle"));

    /*
     * The other staged value: when each tab was opened. The worker keeps that
     * note itself (ADR-055) and here it would say "just now" for every tab, so
     * the note is rewritten with the demo session's ages, by address.
     */
    await manager.evaluate(async ({ ages, now }) => {
      const map = {};
      for (const t of await chrome.tabs.query({})) {
        const url = t.url || t.pendingUrl || "";
        let href = url;
        try { href = new URL(url).href; } catch {}
        const days = ages[href];
        map[String(t.id)] = { at: days === undefined ? now - 3_600_000 : now - days * 86_400_000 - 3 * 3_600_000, exact: true, url };
      }
      await chrome.storage.local.set({ tabOpened: map });
    }, { ages, now });

    // Proof, not assertion: every tab is still at its demo address, so nothing reached a server.
    const sent = new Set([...byHref.keys()]);
    const stray = (await manager.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.pendingUrl || t.url)))
      .filter((u) => !u.startsWith("chrome-extension://") && !u.startsWith("chrome-error://") && !sent.has((() => { try { return new URL(u).href; } catch { return u; } })()));
    if (stray.length > 0) throw new Error(`store-art: tabs moved off their demo address: ${stray.join(", ")}`);
    meta.network = "no tab left its demo address";

    // Two saved sessions, added the way a person adds a file: the import button on Sessions.
    await manager.goto(`chrome-extension://${id}/manager.html#sessions`);
    await manager.reload();
    await manager.waitForSelector("#open-now .row", { timeout: 20_000 });
    for (const pack of packs) {
      await manager.setInputFiles("#import-input", path.join(work, pack.file));
      await manager.waitForTimeout(1500);
    }
    const sessionsPage = async () => {
      await manager.goto(`chrome-extension://${id}/manager.html#sessions`);
      await manager.reload();
      await manager.waitForFunction(() => document.querySelectorAll("#open-now .profile-row").length >= 3 && document.querySelectorAll("#saved .row").length >= 2, null, { timeout: 20_000 });
      await settle(manager);
    };

    /* 1. The popup, signed in: the hub with the other two devices. */
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 360, height: 300 });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.waitForSelector(".hub-tab", { timeout: 20_000 });
    await settle(popup);
    meta.popup = { status: await popup.textContent("#who-status") };
    await themed(popup, "popup", async (file) => {
      const height = await popup.evaluate(() => Math.ceil(document.body.scrollHeight));
      await popup.screenshot({ path: file, clip: { x: 0, y: 0, width: 360, height } });
    });
    meta.popup.height = await popup.evaluate(() => Math.ceil(document.body.scrollHeight));
    await popup.close();

    /* 2. Sessions, Open now: this browser's window open to its tabs, the other two devices below. */
    await sessionsPage();
    await manager.click('button.tog[aria-label="Show windows in Edge, Work profile"]').catch(() => undefined);
    await manager.waitForTimeout(500);
    await settle(manager);
    meta.open = { card: await boxOf(manager, "#open-now"), page: await manager.evaluate(() => document.documentElement.scrollHeight) };
    await themed(manager, "sessions", (file) => manager.screenshot({ path: file, fullPage: true }));
    await sessionsPage();
    await manager.click('button.tog[aria-label="Show tabs in window 1"]');
    await manager.waitForSelector("#open-now .trow", { timeout: 10_000 });
    await settle(manager);

    /* 3. Copy to another device: two tabs chosen, the Copy to menu open. */
    const ticks = manager.locator("#open-now .trow input.ck");
    await ticks.nth(3).check();
    await ticks.nth(4).check();
    await manager.click('#feedback-bar button.fb-btn:has-text("Copy to")');
    await manager.waitForTimeout(600);
    meta.copy = {
      menu: await manager.evaluate(() => {
        const m = document.querySelector("#feedback-bar .copy-wrap [role=menu], #feedback-bar .copy-wrap .menu, #feedback-bar .pop, .copy-pop");
        if (!m) return null;
        const r = m.getBoundingClientRect();
        return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height, text: m.innerText.slice(0, 400) };
      }),
      bar: await boxOf(manager, "#feedback-bar"),
      rows: await boxOf(manager, "#open-now .nest"),
      viewport: await manager.evaluate(() => ({ scrollY: window.scrollY, h: window.innerHeight })),
    };
    await themed(manager, "copy", (file) => manager.screenshot({ path: file }));

    /* 4. A saved session, open to its windows and groups. */
    await sessionsPage();
    await manager.click('#saved button.tog >> nth=1');
    await manager.waitForTimeout(800);
    await settle(manager);
    meta.saved = { card: await boxOf(manager, "#saved") };
    await themed(manager, "saved", (file) => manager.screenshot({ path: file, fullPage: true }));

    /* 5. Settings: sync on, the devices on the account, and the privacy switches. */
    await manager.goto(`chrome-extension://${id}/manager.html#settings`);
    await manager.reload();
    await manager.waitForFunction(() => /Office PC/.test(document.querySelector("#panel-settings")?.innerText ?? ""), null, { timeout: 20_000 }).catch(() => console.log("store-art: the device list did not show"));
    await settle(manager);
    meta.settings = { card: await boxOf(manager, "#panel-settings section.sec[aria-labelledby=sync-title]"), page: await manager.evaluate(() => document.documentElement.scrollHeight) };
    await themed(manager, "settings", (file) => manager.screenshot({ path: file, fullPage: true }));

    await writeFile(path.join(captures, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
    console.log("store-art: captured", Object.keys(meta).join(", "));
  } finally {
    await context.close();
    await rm(work, { recursive: true, force: true });
  }
}

/* ----------------------------------------------------------------------- */
/* Compose                                                                  */
/* ----------------------------------------------------------------------- */

const OUTPUTS = [
  { q: "slide=1", file: "screenshot-1-tabs-on-every-device-1280x800.png", w: 1280, h: 800 },
  { q: "slide=2", file: "screenshot-2-one-page-for-every-tab-1280x800.png", w: 1280, h: 800 },
  { q: "slide=3", file: "screenshot-3-copy-or-move-between-browsers-1280x800.png", w: 1280, h: 800 },
  { q: "slide=4", file: "screenshot-4-everything-comes-back-1280x800.png", w: 1280, h: 800 },
  { q: "slide=5", file: "screenshot-5-private-by-design-1280x800.png", w: 1280, h: 800 },
  { q: "tile=marquee", file: "promo-marquee-1400x560.png", w: 1400, h: 560 },
  { q: "tile=small", file: "promo-small-440x280.png", w: 440, h: 280 },
  { q: "tile=icon", file: "store-icon-128.png", w: 128, h: 128, transparent: true },
];

async function compose() {
  for (const need of ["popup-light.png", "sessions-light.png", "copy-light.png", "saved-light.png", "settings-light.png", "meta.json"]) {
    if (!existsSync(path.join(captures, need))) {
      console.error(`store-art: ${need} is missing, run without --compose first`);
      process.exit(1);
    }
  }
  await mkdir(store, { recursive: true });
  const meta = JSON.parse(await readFile(path.join(captures, "meta.json"), "utf8"));
  const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), env: desktop.env });
  const errors = [];
  try {
    for (const out of OUTPUTS) {
      const page = await browser.newPage({ viewport: { width: out.w, height: out.h }, deviceScaleFactor: 1 });
      page.on("pageerror", (e) => errors.push(`${out.q}: ${e}`));
      page.on("console", (m) => m.type() === "error" && errors.push(`${out.q}: ${m.text()}`));
      // Where things sit on a capture, measured during capture, so a highlight
      // lands on the real element rather than a guess.
      await page.addInitScript((m) => { window.__META__ = m; }, meta);
      await page.goto(`${pathToFileURL(path.join(root, "assets", "promo", "art.html")).href}?${out.q}`);
      await page.waitForSelector("body[data-ready='1']", { timeout: 15_000 });
      await page.screenshot({ path: path.join(store, out.file), omitBackground: Boolean(out.transparent) });
      await page.close();
      console.log(`store-art: ${out.file}`);
    }
  } finally {
    await browser.close();
  }
  if (errors.length > 0) {
    console.error(`store-art: ${errors.length} page error(s)\n  ${errors.join("\n  ")}`);
    process.exit(1);
  }
}

/*
 * The website's product shots, cut from the same captures so the site and the
 * store never show two different versions of the product. Each is a 960 by
 * 600 CSS pixel window of the 2x capture, written at 1280 by 800, in both
 * themes; the popup is written as captured.
 */
async function website() {
  const meta = JSON.parse(await readFile(path.join(captures, "meta.json"), "utf8"));
  const img = path.join(root, "website", "assets", "img");
  const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), env: desktop.env });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const cut = async (src, y, out) => {
    const scale = 1280 / meta.managerWidth;
    // A page beside the captures, because a blank page may not load a file.
    const frame = path.join(captures, ".cut.html");
    await writeFile(frame, `<!doctype html><style>html,body{margin:0;overflow:hidden;width:1280px;height:800px}img{position:absolute;left:0;top:${-Math.max(0, y) * scale}px;width:1280px}</style><img src="${src}">`);
    await page.goto(pathToFileURL(frame).href);
    await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
    await rm(frame, { force: true });
    await page.screenshot({ path: path.join(img, out) });
    console.log(`store-art: website/assets/img/${out}`);
  };
  try {
    for (const theme of ["light", "dark"]) {
      await cut(`sessions-${theme}.png`, 0, `manager-${theme}.png`);
      await cut(`saved-${theme}.png`, meta.saved.card.y - 72, `import-${theme}.png`);
      await cut(`copy-${theme}.png`, (meta.copy.menu?.y ?? 200) - 90, `copy-${theme}.png`);
      await cp(path.join(captures, `popup-${theme}.png`), path.join(img, `popup-${theme}.png`));
      console.log(`store-art: website/assets/img/popup-${theme}.png`);
    }
  } finally {
    await browser.close();
  }
}

if (!composeOnly) await capture();
if (!captureOnly) {
  await compose();
  await website();
}
