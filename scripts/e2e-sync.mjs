// SPDX-License-Identifier: AGPL-3.0-only
/**
 * End to end check of cross-browser sync, tasks T-719, T-720 and T-723: two Chromium profiles
 * with the built extension, against the sync worker running locally under
 * `wrangler dev`.
 *
 *   npm run build && node scripts/e2e-sync.mjs [--headed]
 *
 * The flow: profile A signs in with an email and the code, makes the key by
 * itself and uploads its tabs; profile B signs in with the same email, shows a
 * two digit number and waits; profile A shows a banner with the same number
 * and approves it; profile B receives the key, names itself on the naming
 * card (which offers A's computer), sees profile A in its device list on
 * Settings and A's tabs under Open now on the Sessions page, where Open all
 * opens them asleep and Undo closes them again (ADR-057, ADR-059). Sign in
 * starts from the one sync switch on Settings, as a person does it.
 * docs/SYNC.md is the contract both sides are checked against.
 *
 * Then copy and move between the two (T-723, ADR-060), through the inbox on
 * the same local worker: A copies a tab into B's window, B picks it up on
 * opening a page and creates it asleep; B moves one of A's tabs to itself,
 * and A closes it on its next poll; A moves a tab to a new window on B, and
 * A's own tab closes only after B has applied it and uploaded; and inside B,
 * a move between its own windows keeps the same tab and Undo puts it back. The Sessions
 * page that will offer this is built in another task, so these steps drive
 * the extension's own `transferTabs` and `pollInboxOnOpen` through a helper
 * page, `e2e-transfer.html`, that this script bundles from `src/` into the
 * test copy of the build only. It exposes those functions and the real
 * adapter on the page and nothing else; the shipped build has no such page.
 *
 * How it reaches the code without a backdoor. The worker mails the code
 * through Resend and has no route that reveals it, and this script adds none.
 * Instead it runs the worker behind a small entry module, generated into
 * `.tmp/e2e-sync/` and never deployed, that replaces `fetch` for the one
 * Resend address only: the mail is printed to wrangler's log as
 * `TABSPACK_E2E_CODE <email> <code>` instead of being sent. Everything else
 * is the worker as committed, with local D1 and R2. The deployed worker is
 * untouched, because the entry module exists only here.
 *
 * How the extension reaches a local worker. The extension only ever talks to
 * `https://tabspack-sync.palworks.ai`. The script loads a copy of the build
 * whose manifest grants that host up front (consent is browser chrome no
 * script can click, as in the smoke run), and forwards every request to that
 * host to the local worker through Playwright's routing. The extension's own
 * code is unchanged.
 *
 * It skips, with a message, when Playwright is missing or when
 * `server/sync-worker/` does not exist yet. `SYNC_WORKER_DIR` points it at
 * another copy of the worker. The rate limit of one code per email per minute
 * is real, so the second sign in waits for it: a run takes a little over a
 * minute.
 */
import { execFileSync, execSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { build as esbuild } from "esbuild";

// Lets the routing below see requests from the extension's service worker too.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= "1";

const root = path.resolve(import.meta.dirname, "..");
const headed = process.argv.includes("--headed");
const SYNC_ORIGIN = "https://tabspack-sync.palworks.ai";
const PORT = Number(process.env.E2E_SYNC_PORT ?? 8799);
const EMAIL = "e2e-sync@example.com";
const workerDir = path.resolve(process.env.SYNC_WORKER_DIR ?? path.join(root, "server", "sync-worker"));

if (!existsSync(path.join(workerDir, "worker.js")) || !existsSync(path.join(workerDir, "wrangler.toml"))) {
  console.log(`e2e-sync: no sync worker at ${path.relative(root, workerDir) || workerDir}, skipping. It is built in its own task; run this once it exists.`);
  process.exit(0);
}

const require = createRequire(import.meta.url);
let chromium;
try {
  const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
  ({ chromium } = require(require.resolve("playwright", { paths: [globalRoot, root] })));
} catch {
  console.log("e2e-sync: playwright is not installed, skipping");
  process.exit(0);
}

const extension = path.join(root, "dist", "chrome");
if (!existsSync(path.join(extension, "manifest.json"))) {
  console.error("e2e-sync: dist/chrome is missing, run npm run build first");
  process.exit(1);
}

const failures = [];
function check(name, condition, detail) {
  if (condition) console.log(`  ok    ${name}`);
  else {
    console.error(`  FAIL  ${name}${detail ? `: ${detail}` : ""}`);
    failures.push(name);
  }
}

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

/* The worker, locally ------------------------------------------------------------- */

const work = path.join(root, ".tmp", "e2e-sync");
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });

const entry = path.join(work, "entry.mjs");
await writeFile(
  entry,
  `// Generated by scripts/e2e-sync.mjs. Never deployed: see the header there.
import worker from ${JSON.stringify(path.join(workerDir, "worker.js"))};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === "https://api.resend.com/emails") {
    const mail = JSON.parse(init.body);
    const code = /\\b(\\d{6})\\b/.exec(mail.subject ?? "")?.[1] ?? "";
    console.log("TABSPACK_E2E_CODE " + (mail.to?.[0] ?? "") + " " + code);
    return new Response(JSON.stringify({ id: "e2e" }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(input, init);
};
export default worker;
`,
);

/*
 * The committed config with its deploy placeholders filled with local values,
 * no route, and dummy secrets: under `wrangler dev` D1 and R2 are local files
 * in .tmp, and the mail never leaves.
 */
let toml = await readFile(path.join(workerDir, "wrangler.toml"), "utf8");
toml = toml
  .replace(/^main\s*=.*$/m, `main = ${JSON.stringify(entry)}`)
  .replace(/^account_id\s*=.*$/m, "")
  .replace(/^routes\s*=\s*\[[\s\S]*?\]\s*$/m, "")
  .replace(/__SYNC_D1_ID__/g, "00000000-0000-0000-0000-000000000000")
  .replace(/__SYNC_R2_BUCKET__/g, "tabspack-sync-e2e")
  .replace(/^migrations_dir\s*=.*$/m, `migrations_dir = ${JSON.stringify(path.join(workerDir, "migrations"))}`)
  .replace(/^\[vars\]\s*$/m, `[vars]\nRESEND_API_KEY = "e2e-not-a-key"\nCODE_PEPPER = "e2e-pepper-not-a-secret-0123456789abcdef"`);
const config = path.join(work, "wrangler.toml");
await writeFile(config, toml);
const persist = path.join(work, "state");

/*
 * Wrangler is not a dependency of this repository. `npx wrangler@4.173.1` is
 * used because the worker's compatibility date is newer than older wrangler
 * releases' local runtime supports; E2E_WRANGLER names another command.
 */
const [wrangler, ...wranglerArgs] = (process.env.E2E_WRANGLER ?? "npx --yes wrangler@4.173.1").split(" ");
try {
  execFileSync(wrangler, [...wranglerArgs, "d1", "migrations", "apply", "tabspack-sync", "--local", "--config", config, "--persist-to", persist], {
    cwd: work,
    stdio: "pipe",
    env: { ...process.env, CI: "1" },
  });
} catch (error) {
  console.error(`e2e-sync: applying the D1 migrations failed:\n${error.stdout ?? ""}${error.stderr ?? ""}`);
  process.exit(1);
}

let log = "";
const dev = spawn(wrangler, [...wranglerArgs, "dev", "--config", config, "--port", String(PORT), "--ip", "127.0.0.1", "--local", "--persist-to", persist], {
  cwd: work,
  env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
dev.stdout.on("data", (chunk) => (log += chunk));
dev.stderr.on("data", (chunk) => (log += chunk));

async function until(test, timeoutMs, what) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await test();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The newest code wrangler printed for the address, newer than `after` codes already seen. */
async function codeFor(email, seen) {
  return await until(
    () => {
      const codes = [...log.matchAll(/TABSPACK_E2E_CODE (\S+) (\d{6})/g)].filter((m) => m[1] === email).map((m) => m[2]);
      return codes.length > seen ? codes[codes.length - 1] : null;
    },
    15_000,
    `a code for ${email} in the worker log`,
  );
}

const profiles = [];
let exitCode = 0;
try {
  await until(
    async () => {
      try {
        const answer = await fetch(`http://127.0.0.1:${PORT}/v1/nothing-here`);
        return answer.status === 404;
      } catch {
        return false;
      }
    },
    60_000,
    "wrangler dev to answer",
  );
  console.log(`e2e-sync: worker running locally on port ${PORT}`);

  /* The extension, granted the sync host ---------------------------------------- */

  const granted = path.join(work, "ext");
  await cp(extension, granted, { recursive: true });
  const manifestPath = path.join(granted, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = [`${SYNC_ORIGIN}/*`];
  manifest.optional_host_permissions = (manifest.optional_host_permissions ?? []).filter((host) => host !== `${SYNC_ORIGIN}/*`);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  /*
   * The transfer helper page, test copy only: the extension's own transfer and
   * inbox code, bundled from src/ exactly as the build bundles a page, with the
   * real adapter, exposed on the page for page.evaluate.
   */
  const helperEntry = path.join(work, "e2e-transfer.ts");
  const src = (file) => JSON.stringify(path.join(root, "src", file));
  await writeFile(
    helperEntry,
    `// Generated by scripts/e2e-sync.mjs into the test copy of the build only.
import { realAdapter } from ${src("core/adapter/index.ts")};
import { transferTabs } from ${src("core/transfer.ts")};
import { localWindows, pollInboxOnOpen } from ${src("core/sync/inbox.ts")};
import { openDevice } from ${src("core/sync/engine.ts")};
import { loadMoves, loadState } from ${src("core/sync/state.ts")};
import { createTransport } from ${src("core/sync/transport.ts")};
globalThis.__tabspack = { realAdapter, transferTabs, localWindows, pollInboxOnOpen, openDevice, loadMoves, loadState, createTransport };
`,
  );
  await esbuild({
    entryPoints: [helperEntry],
    outfile: path.join(granted, "e2e-transfer.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome110"],
    logLevel: "silent",
  });
  await writeFile(
    path.join(granted, "e2e-transfer.html"),
    `<!doctype html><meta charset="utf-8"><title>e2e transfer</title><script src="e2e-transfer.js"></script>\n`,
  );
  const extensionId = unpackedExtensionId(granted);
  const executablePath = findBundledChromium();

  async function launch(name, urls) {
    const profile = await mkdtemp(path.join(tmpdir(), `tabspack-e2e-${name}-`));
    const context = await chromium.launchPersistentContext(profile, {
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      headless: !headed,
      args: [
        "--disable-features=DisableLoadExtensionCommandLineSwitch",
        `--disable-extensions-except=${granted}`,
        `--load-extension=${granted}`,
      ],
    });
    profiles.push({ context, profile });
    const forwarded = [];
    await context.route(`${SYNC_ORIGIN}/**`, async (route) => {
      const request = route.request();
      const local = request.url().replace(SYNC_ORIGIN, `http://127.0.0.1:${PORT}`);
      forwarded.push(`${request.method()} ${new URL(request.url()).pathname}`);
      try {
        const response = await route.fetch({ url: local });
        await route.fulfill({ response });
      } catch {
        await route.abort();
      }
    });
    // T-728: usage counts never leave a test run.
    await context.route("https://tabspack-support.palworks.ai/**", (route) => route.abort());
    // Every example page, including a tab the extension creates on its own.
    await context.route(/^https:\/\/example\.(com|org)\//, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: `<title>${route.request().url()}</title>ok` }),
    );
    for (const url of urls) {
      const page = await context.newPage();
      await page.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: `<title>${url}</title>ok` }));
      await page.goto(url).catch(() => undefined);
    }
    return { context, forwarded };
  }

  async function signIn(context, { name, seen }) {
    const page = await context.newPage();
    // The popup's Turn on sync lands here: Settings, with the sign in open.
    await page.goto(`chrome-extension://${extensionId}/manager.html#settings=sync`);
    await page.waitForSelector("#sync-email-form:not([hidden])", { timeout: 15_000 });
    await page.fill("#sync-email", EMAIL);
    await page.click("#sync-email-send");
    await page.waitForSelector("#sync-code-form:not([hidden])", { timeout: 15_000 }).catch(async () => {
      throw new Error(`${name}: no code step. Report: ${await page.textContent("#sync-signin-report")}`);
    });
    const code = await codeFor(EMAIL, seen);
    // Pasted with a space, the way a code is often copied from an email; the
    // sixth digit signs in without pressing anything.
    await page.fill("#sync-code", `${code.slice(0, 3)} ${code.slice(3)}`);
    return page;
  }

  /** The naming card (ADR-059): a new computer called `name`, and the profile left as Default. */
  async function nameAndFinish(page, name) {
    await page.waitForSelector("#naming-card:not([hidden])", { timeout: 30_000 }).catch(async () => {
      throw new Error(`${name}: sync did not turn on. Report: ${await page.textContent("#sync-signin-report")}`);
    });
    const choices = await page.$$eval("#naming-card .naming-choice", (nodes) => nodes.map((node) => node.textContent.trim()));
    await page.fill("#naming-card input[id$='-computer']", name);
    await page.click("#naming-card .naming-save");
    await page.waitForSelector("#naming-card", { state: "hidden", timeout: 30_000 });
    await page.waitForSelector("#sync-device-list:not([hidden])", { timeout: 30_000 });
    return choices;
  }

  /** Settings fetches the device list and join requests when it is shown. */
  async function showSettingsAgain(page) {
    await page.click("#tab-sessions");
    await page.click("#tab-settings");
  }

  /* Profile A ------------------------------------------------------------------------ */
  const a = await launch("a", ["https://example.com/from-a-one", "https://example.com/from-a-two"]);
  const startedA = Date.now();
  const pageA = await signIn(a.context, { name: "Profile A", seen: 0 });
  await pageA.waitForSelector("#naming-card:not([hidden])", { timeout: 30_000 });
  check("A: the first device makes the key by itself, with no number to match", await pageA.isHidden("#sync-join"));
  check("A: no passphrase field anywhere", (await pageA.$("#sync-pass")) === null);
  check("A: the naming card asks right after the key is made", await pageA.isVisible("#naming-card"));
  const choicesA = await nameAndFinish(pageA, "Profile A");
  check("A: with no other device, the computer is a name field, not a choice", choicesA.length === 0, choicesA.join());
  check(
    "A: the switch is on and says so",
    (await pageA.getAttribute("#sync-switch", "aria-checked")) === "true" && /^On as /.test((await pageA.textContent("#sync-line")) ?? ""),
  );
  await pageA.waitForFunction(() => /Profile A/.test(document.querySelector("#sync-device-list .dhead")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => undefined);
  check("A: its device list names its computer as given", /Profile A/.test((await pageA.textContent("#sync-device-list")) ?? ""));
  check("A: its record went to the worker", a.forwarded.some((line) => line.startsWith("PUT /v1/devices/")), a.forwarded.join(", "));
  await pageA.screenshot({ path: path.join(work, "a-devices.png"), fullPage: true });

  /* Profile B, after the one-code-a-minute limit -------------------------------------- */
  const wait = 61_000 - (Date.now() - startedA);
  if (wait > 0) {
    console.log(`e2e-sync: waiting ${Math.ceil(wait / 1000)} s for the per email code limit`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const b = await launch("b", ["https://example.org/on-b"]);
  const pageB = await signIn(b.context, { name: "Profile B", seen: 1 });
  await pageB.waitForSelector("#sync-join-number:not([hidden])", { timeout: 30_000 }).catch(async () => {
    throw new Error(`B: no number to match. Report: ${await pageB.textContent("#sync-signin-report")}`);
  });
  const numberB = ((await pageB.textContent("#sync-join-number")) ?? "").trim();
  check("B: asks to be approved, with a two digit number", /^\d{2}$/.test(numberB), numberB);
  check("B: and says it is waiting", /Waiting for approval/.test((await pageB.textContent("#sync-join-status")) ?? ""));
  await pageB.screenshot({ path: path.join(work, "b-waiting.png"), fullPage: true });

  // A sees the banner when Settings is shown again, with the same number, and approves.
  await showSettingsAgain(pageA);
  await pageA.waitForSelector("#sync-requests .sync-request", { timeout: 15_000 });
  const numberA = ((await pageA.textContent("#sync-requests .sync-number")) ?? "").trim();
  check("A: the banner shows the number B shows", numberA === numberB, `${numberA} vs ${numberB}`);
  await pageA.screenshot({ path: path.join(work, "a-banner.png"), fullPage: true });
  const popupA = await a.context.newPage();
  await popupA.goto(`chrome-extension://${extensionId}/popup.html`);
  await popupA.waitForSelector("#sync-requests .sync-request", { timeout: 15_000 });
  check("A: the popup shows the same number in a compact banner above everything else", (await popupA.textContent("#sync-requests .sync-number"))?.trim() === numberB && (await popupA.$("#sync-requests .sync-request.compact")) !== null);
  await popupA.close();
  await pageA.click("#sync-requests .btn-primary");
  await pageA.waitForFunction(() => document.querySelector("#sync-requests")?.hidden === true, null, { timeout: 15_000 });
  check("A: the banner goes once approved", true);

  const choicesB = await nameAndFinish(pageB, "Profile B");
  check("B: the naming card offers A's computer as a choice, once it can read the labels", choicesB.includes("Profile A"), choicesB.join());
  check("B: approved, it holds the key and the switch is on", (await pageB.getAttribute("#sync-switch", "aria-checked")) === "true");
  await pageB.waitForFunction(() => /Profile A/.test(document.querySelector("#sync-device-list")?.textContent ?? ""), null, {
    timeout: 15_000,
  });
  check("B: sees Profile A in its device list", true);
  const groupsB = await pageB.$$eval("#sync-device-list .dhead .set-label", (nodes) => nodes.map((node) => node.textContent));
  check("B: grouped by computer, its own first", groupsB[0] === "Profile B" && groupsB.includes("Profile A"), groupsB.join());
  await pageB.screenshot({ path: path.join(work, "b-devices.png"), fullPage: true });

  // A's tabs are under Open now on Sessions. Open all opens them here, asleep, and Undo closes them.
  await pageB.click("#tab-sessions");
  const openAll = pageB.locator("#open-now .dev", { hasText: "Profile A" }).locator("xpath=following-sibling::*[1]").locator("[data-f^='oa:']");
  await openAll.waitFor({ state: "attached", timeout: 15_000 });
  const tabsBefore = await pageB.evaluate(async () => (await chrome.tabs.query({})).length);
  await openAll.evaluate((button) => button.click());
  // A's record also holds its start page and its own TabsPack pages, which no
  // extension may open, so the outcome may be partial; either way Undo is offered.
  await pageB.waitForFunction(() => /^Opened \d+ tabs? asleep|^\d+ tabs? opened, \d+ could not open/.test(document.querySelector("#feedback-bar .fb-text")?.textContent ?? ""), null, {
    timeout: 20_000,
  });
  check("B: the bar says what Open all opened", true, await pageB.textContent("#feedback-bar .fb-text"));
  const openedHere = await pageB.evaluate(async () =>
    (await chrome.tabs.query({})).filter((tab) => /from-a-(one|two)$/.test(tab.url || tab.pendingUrl || "")).map((tab) => tab.discarded),
  );
  check("B: Open all opens A's pages here at once", openedHere.length >= 2, JSON.stringify(openedHere));
  await pageB.screenshot({ path: path.join(work, "b-sessions.png"), fullPage: true });
  await pageB.click("#feedback-bar .fb-undo");
  const fromA = () =>
    pageB.evaluate(async () => (await chrome.tabs.query({})).filter((tab) => /from-a-(one|two)$/.test(tab.url || tab.pendingUrl || "")).length);
  for (let attempt = 0; attempt < 30 && (await fromA()) > 0; attempt += 1) await pageB.waitForTimeout(500);
  const left = await fromA();
  check("B: Undo closes what Open all opened", left === 0, `${left} of A's pages still open, ${tabsBefore} tabs before`);

  // The popup reads the same list, cached then refreshed.
  const popup = await b.context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => /Profile A/.test(document.querySelector("#sync-list")?.textContent ?? ""), null, { timeout: 15_000 });
  check("B: the popup lists Profile A under Tabs from other devices", true);
  // T-727: the first device with tabs opens by itself, like the browser's own history menu.
  // Wait for the row's tabs to load first: the first loaded row opens by itself, and a click racing that would close it.
  await popup.waitForFunction(() => /\d+ tabs?/.test(document.querySelector("#sync-list .hub-dev-meta")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => undefined);
  if ((await popup.getAttribute("#sync-list .hub-dev", "aria-expanded")) !== "true") await popup.click("#sync-list .hub-dev");
  // Each tab's tooltip carries its address, the first four tabs show.
  const hubAddresses = () => popup.$$eval("#sync-list .hub-tab", (nodes) => nodes.map((node) => node.getAttribute("title") ?? "").join(" | "));
  await popup.waitForFunction(() => /from-a-(one|two)/.test([...document.querySelectorAll("#sync-list .hub-tab")].map((node) => node.title).join(" ")), null, { timeout: 15_000 }).catch(() => undefined);
  check("B: the row shows A's tabs, decrypted", /from-a-(one|two)/.test(await hubAddresses()), `${await hubAddresses()} / ${(await popup.textContent("#sync-list")) ?? ""}`);
  check("B: the status line says synced", /^Synced /.test((await popup.textContent("#who-status")) ?? ""), (await popup.textContent("#who-status")) ?? "");
  await popup.screenshot({ path: path.join(work, "b-popup.png") });

  /* Copy and move between the two, T-723 --------------------------------------------- */

  async function helper(context) {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/e2e-transfer.html`);
    await page.waitForFunction(() => typeof globalThis.__tabspack === "object", null, { timeout: 10_000 });
    return page;
  }
  const helperA = await helper(a.context);
  const helperB = await helper(b.context);
  const idOf = (page) => page.evaluate(async () => (await globalThis.__tabspack.loadState(globalThis.__tabspack.realAdapter)).deviceId);
  const idA = await idOf(helperA);
  const idB = await idOf(helperB);
  /** Every address open in that browser, with whether it is asleep. */
  const tabsOf = (page) =>
    page.evaluate(async () =>
      (await globalThis.__tabspack.realAdapter.queryTabs({})).map((tab) => ({ url: tab.url || tab.pendingUrl || "", asleep: tab.discarded === true })),
    );
  /** A pick of this browser's own tab, by the end of its address. */
  const localPick = (page, ending) =>
    page.evaluate(async (end) => {
      const layout = await globalThis.__tabspack.localWindows(globalThis.__tabspack.realAdapter);
      for (const [w, win] of layout.entries()) {
        for (const [t, tab] of win.tabs.entries()) if (tab.url.endsWith(end)) return { deviceId: "this", w, t, url: tab.url, tabId: tab.tabId, title: "" };
      }
      return null;
    }, ending);
  const transfer = (page, picks, destination, move) =>
    page.evaluate(
      async ({ picks, destination, move }) => {
        const result = await globalThis.__tabspack.transferTabs(globalThis.__tabspack.realAdapter, picks, destination, move);
        return { done: result.done, pending: result.pending, failed: result.failed, undo: typeof result.undo === "function" };
      },
      { picks, destination, move },
    );
  const poll = (page) =>
    page.evaluate(async () => {
      const { result, notices } = await globalThis.__tabspack.pollInboxOnOpen(globalThis.__tabspack.realAdapter);
      return { applied: result.applied, error: result.error, moves: result.moves, notices };
    });

  // 1. A copies one of its tabs into B's first window.
  const two = await localPick(helperA, "/from-a-two");
  check("T-723 A: finds its own tab by position", two !== null);
  const copied = await transfer(helperA, [two], { deviceId: idB, w: 0 }, false);
  check("T-723 A: a copy to B is pending, with no Undo", copied.pending === 1 && copied.done === 0 && !copied.undo && copied.failed.length === 0, JSON.stringify(copied));
  const polledCopy = await poll(helperB);
  check("T-723 B: opening a page applies the command", polledCopy.applied === 1 && polledCopy.notices[0]?.opened === 1, JSON.stringify(polledCopy));
  const afterCopy = await tabsOf(helperB);
  const copiedTab = afterCopy.find((tab) => tab.url.endsWith("/from-a-two"));
  check("T-723 B: the copy is there, asleep", copiedTab?.asleep === true, JSON.stringify(afterCopy));
  check("T-723 A: a copy leaves A's tab open", (await tabsOf(helperA)).some((tab) => tab.url.endsWith("/from-a-two")));

  // 2. B moves one of A's tabs to itself: created on B, then a close A applies.
  // Before any window on A closes, so the positions in A's last record still hold.
  const remotePick = await helperB.evaluate(async (deviceId) => {
    const t = globalThis.__tabspack;
    const opened = await t.openDevice(t.realAdapter, t.createTransport(), deviceId, { recoverSuspended: false });
    if (!opened.ok) return null;
    for (const [w, win] of opened.session.windows.entries()) {
      for (const [i, tab] of win.tabs.entries()) if (tab.url.endsWith("/from-a-two")) return { deviceId, w, t: i, url: tab.url, title: tab.title };
    }
    return null;
  }, idA);
  check("T-723 B: finds A's tab in A's record", remotePick !== null);
  const pulled = await transfer(helperB, [remotePick], { deviceId: "this", w: "new" }, true);
  check("T-723 B: moving A's tab here is done at once", pulled.done === 1 && pulled.pending === 0 && !pulled.undo, JSON.stringify(pulled));
  const closedOnA = await poll(helperA);
  check("T-723 A: the close arrives and closes from-a-two", closedOnA.applied === 1 && closedOnA.notices[0]?.closed === 1, JSON.stringify(closedOnA));
  check("T-723 A: from-a-two is gone from A", !(await tabsOf(helperA)).some((tab) => tab.url.endsWith("/from-a-two")));
  // 3. A moves a tab to a new window on B: A's tab closes only once B has it.
  const one = await localPick(helperA, "/from-a-one");
  const moved = await transfer(helperA, [one], { deviceId: idB, w: "new" }, true);
  check("T-723 A: a move to B is pending", moved.pending === 1, JSON.stringify(moved));
  const early = await poll(helperA);
  check("T-723 A: before B has looked, nothing closes here", early.moves.waiting === 1 && (await tabsOf(helperA)).some((tab) => tab.url.endsWith("/from-a-one")), JSON.stringify(early.moves));
  const polledMove = await poll(helperB);
  check("T-723 B: the move lands in a new window", polledMove.applied === 1 && polledMove.notices[0]?.window === "new", JSON.stringify(polledMove));
  check("T-723 B: holds from-a-one now", (await tabsOf(helperB)).some((tab) => tab.url.endsWith("/from-a-one")));
  const finished = await poll(helperA);
  check("T-723 A: once B's record holds it, A's tab closes", finished.moves.completed === 1 && finished.moves.closed === 1, JSON.stringify(finished.moves));
  check("T-723 A: from-a-one is gone from A", !(await tabsOf(helperA)).some((tab) => tab.url.endsWith("/from-a-one")));
  check("T-723 A: nothing left waiting", (await helperA.evaluate(async () => (await globalThis.__tabspack.loadMoves(globalThis.__tabspack.realAdapter)).length)) === 0);

  // 4. Inside B: a move between its own windows is tabs.move, the same tab, with an Undo that puts it back.
  const local = await helperB.evaluate(async () => {
    const t = globalThis.__tabspack;
    const adapter = t.realAdapter;
    const where = async (tabId) => (await adapter.getTab(tabId))?.windowId ?? null;
    const layout = await t.localWindows(adapter);
    const w = layout.findIndex((win) => win.tabs.some((tab) => tab.url.endsWith("/on-b")));
    const tab = layout[w]?.tabs.find((entry) => entry.url.endsWith("/on-b"));
    if (!tab) return null;
    const home = await where(tab.tabId);
    const pick = { deviceId: "this", w, t: layout[w].tabs.indexOf(tab), url: tab.url, tabId: tab.tabId };
    const result = await t.transferTabs(adapter, [pick], { deviceId: "this", w: "new" }, true);
    const away = await where(tab.tabId);
    await result.undo?.();
    const back = await where(tab.tabId);
    return { done: result.done, undo: typeof result.undo === "function", home, away, back };
  });
  check(
    "T-723 B: a move inside this browser keeps the tab, lands in a new window, and Undo puts it back",
    local !== null && local.done === 1 && local.undo && local.away !== local.home && local.back === local.home,
    JSON.stringify(local),
  );
  check(
    "T-723 the worker carried opaque commands only",
    a.forwarded.some((line) => /^POST \/v1\/devices\/[^/]+\/inbox$/.test(line)) && b.forwarded.some((line) => line === "GET /v1/inbox"),
    [...a.forwarded, ...b.forwarded].filter((line) => /inbox|outbox/.test(line)).join(", "),
  );

  console.log(`e2e-sync: screenshots in ${path.relative(root, work)}`);
} catch (error) {
  console.error(`e2e-sync: ${error instanceof Error ? error.message : String(error)}`);
  failures.push("run");
} finally {
  for (const { context, profile } of profiles) {
    await context.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
  // npx starts wrangler as a child, so the whole process group is stopped.
  try {
    process.kill(-dev.pid, "SIGTERM");
  } catch {
    dev.kill("SIGTERM");
  }
  if (failures.length > 0) {
    console.error(`\ne2e-sync: ${failures.length} check${failures.length === 1 ? "" : "s"} failed. Worker log tail:\n${log.slice(-3000)}`);
    exitCode = 1;
  } else {
    console.log("e2e-sync: all checks passed");
  }
}
process.exit(exitCode);
