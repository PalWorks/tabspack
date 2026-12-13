// SPDX-License-Identifier: AGPL-3.0-only
/**
 * End to end check of cross-browser sync, tasks T-719 and T-720: two Chromium profiles
 * with the built extension, against the sync worker running locally under
 * `wrangler dev`.
 *
 *   npm run build && node scripts/e2e-sync.mjs [--headed]
 *
 * The flow: profile A signs in with an email and the code, makes the key by
 * itself and uploads its tabs; profile B signs in with the same email, shows a
 * two digit number and waits; profile A shows a banner with the same number
 * and approves it; profile B receives the key, sees profile A in its device
 * list with A's tabs, and Open all lands those tabs in the import preview,
 * where nothing has opened yet. docs/SYNC.md is the contract both sides are
 * checked against.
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
 * Wrangler is not a dependency of this repository. `npx wrangler@latest` is
 * used because the worker's compatibility date is newer than older wrangler
 * releases' local runtime supports; E2E_WRANGLER names another command.
 */
const [wrangler, ...wranglerArgs] = (process.env.E2E_WRANGLER ?? "npx --yes wrangler@latest").split(" ");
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
    for (const url of urls) {
      const page = await context.newPage();
      await page.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: `<title>${url}</title>ok` }));
      await page.goto(url).catch(() => undefined);
    }
    return { context, forwarded };
  }

  async function signIn(context, { name, seen }) {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/manager.html#devices`);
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

  async function nameAndFinish(page, name) {
    await page.waitForSelector("#sync-done-form:not([hidden])", { timeout: 30_000 }).catch(async () => {
      throw new Error(`${name}: sync did not turn on. Report: ${await page.textContent("#sync-signin-report")}`);
    });
    await page.fill("#sync-device-name", name);
    await page.click("#sync-done-submit");
    await page.waitForSelector("#sync-devices:not([hidden])", { timeout: 30_000 });
  }

  /* Profile A ------------------------------------------------------------------------ */
  const a = await launch("a", ["https://example.com/from-a-one", "https://example.com/from-a-two"]);
  const startedA = Date.now();
  const pageA = await signIn(a.context, { name: "Profile A", seen: 0 });
  await pageA.waitForSelector("#sync-done-form:not([hidden])", { timeout: 30_000 });
  check("A: the first device makes the key by itself, with no number to match", await pageA.isHidden("#sync-join"));
  check("A: no passphrase field anywhere", (await pageA.$("#sync-pass")) === null);
  await nameAndFinish(pageA, "Profile A");
  check("A: sync is on and the pane says so", /Sync is on/.test((await pageA.textContent("#sync-report")) ?? ""));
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

  // A sees the banner on Refresh, with the same number, and approves.
  await pageA.click("#sync-refresh");
  await pageA.waitForSelector("#sync-requests .sync-request", { timeout: 15_000 });
  const numberA = ((await pageA.textContent("#sync-requests .sync-number")) ?? "").trim();
  check("A: the banner shows the number B shows", numberA === numberB, `${numberA} vs ${numberB}`);
  await pageA.screenshot({ path: path.join(work, "a-banner.png"), fullPage: true });
  const popupA = await a.context.newPage();
  await popupA.goto(`chrome-extension://${extensionId}/popup.html`);
  await popupA.waitForSelector("#sync-requests .sync-request", { timeout: 15_000 });
  check("A: the popup shows the same banner above everything else", (await popupA.textContent("#sync-requests .sync-number"))?.trim() === numberB);
  await popupA.close();
  await pageA.click("#sync-requests .btn-primary");
  await pageA.waitForFunction(() => document.querySelector("#sync-requests")?.hidden === true, null, { timeout: 15_000 });
  check("A: the banner goes once approved", true);

  await nameAndFinish(pageB, "Profile B");
  check("B: approved, it holds the key and syncs", /Sync is on/.test((await pageB.textContent("#sync-report")) ?? ""));
  await pageB.waitForFunction(() => /Profile A/.test(document.querySelector("#sync-device-list")?.textContent ?? ""), null, {
    timeout: 15_000,
  });
  check("B: sees Profile A in its device list", true);
  await pageB.waitForSelector("#sync-detail-body:not([hidden])", { timeout: 15_000 });
  const detail = (await pageB.textContent("#sync-detail-name")) ?? "";
  check("B: Profile A is chosen and its tabs are shown", detail.includes("Profile A"), detail);
  const treeText = (await pageB.textContent("#sync-tree")) ?? "";
  check("B: the tree holds A's tabs", /from-a-one/.test(treeText) && /from-a-two/.test(treeText), treeText.slice(0, 200));
  await pageB.screenshot({ path: path.join(work, "b-devices.png"), fullPage: true });

  const tabsBefore = b.context.pages().length;
  await pageB.click("#sync-open-all");
  await pageB.waitForFunction(() => document.querySelector("#tab-import")?.getAttribute("aria-selected") === "true", null, {
    timeout: 10_000,
  });
  await pageB.waitForSelector("#preview:not([hidden])", { timeout: 10_000 });
  const meta = (await pageB.textContent("#file-meta")) ?? "";
  // A's capture also holds the browser's start tab and A's own manager page, so
  // the count is not pinned here; the two pages A opened must both be there.
  const previewTree = (await pageB.textContent("#tree")) ?? "";
  check("B: Open all lands in the import preview, labelled with the device", meta.startsWith("Profile A") && /\d+ tabs/.test(meta), meta);
  check("B: the preview holds A's pages", /from-a-one/.test(previewTree) && /from-a-two/.test(previewTree), previewTree.slice(0, 200));
  check("B: and nothing has opened yet", b.context.pages().length === tabsBefore, `${tabsBefore} -> ${b.context.pages().length}`);
  await pageB.screenshot({ path: path.join(work, "b-preview.png"), fullPage: true });

  // The popup reads the same list, cached then refreshed.
  const popup = await b.context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => /Profile A/.test(document.querySelector("#sync-list")?.textContent ?? ""), null, { timeout: 15_000 });
  check("B: the popup lists Profile A under Other devices", true);
  await popup.click("#sync-list .sync-device");
  await popup.waitForFunction(() => /from-a-one/.test(document.querySelector("#sync-list")?.textContent ?? ""), null, { timeout: 15_000 });
  check("B: expanding the row shows A's tabs", true);
  await popup.screenshot({ path: path.join(work, "b-popup.png") });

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
