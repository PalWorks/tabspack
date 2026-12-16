// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Project rules that a general purpose linter would not know about.
 *
 * These are the hard rules from AGENTS.md section 2, enforced rather than
 * trusted. A purpose built script is used instead of an eslint plugin because
 * every rule here is specific to this codebase and this way there is no
 * dependency, no config and no plugin API between the rule and its reason.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { files as walkFiles } from "./lib/walk.mjs";
import {
  countedLinkFindings,
  hostPermissionFindings,
  lineOf,
  networkFindings,
  stripComments,
  wranglerFindings,
} from "./lib/lint-rules.mjs";

const root = path.resolve(import.meta.dirname, "..");
const failures = [];

/**
 * The support relay's address, read from the one file that declares it rather
 * than written here a second time. It also appears in both manifests and in
 * the worker's own route, and `ruleNoDeployIds` below fails the build if any
 * of them disagree: a Send button pointing at a host nobody deployed is a
 * silent failure, and the only cheap defence is to refuse to build. ADR-039.
 */
const RELAY_ORIGIN = (
  /RELAY_ORIGIN = "([^"]+)"/.exec(await readFile(path.join(root, "src/core/relay.ts"), "utf8")) ?? []
)[1];

/**
 * The sync server's address, ADR-051, read the same way from the second and
 * last file allowed to make a request. It must exist: a missing transport is
 * a failure with a message, not a crash and not a silent pass.
 */
const SYNC_FILE = "src/core/sync/transport.ts";
const SYNC_ORIGIN = (
  /SYNC_ORIGIN = "([^"]+)"/.exec((await readFile(path.join(root, SYNC_FILE), "utf8").catch(() => "")) ?? "") ?? []
)[1];

function fail(file, line, rule, detail) {
  failures.push({ file, line, rule, detail });
}

async function files(pattern) {
  return await walkFiles(pattern, root);
}

function lines(source) {
  return source.split("\n");
}

const ADAPTER_DIR = "src/core/adapter/";

async function ruleAdapterBoundary() {
  for (const file of await files("src/**/*.ts")) {
    if (file.replaceAll("\\", "/").startsWith(ADAPTER_DIR)) continue;
    const source = stripComments(await readFile(path.join(root, file), "utf8"));
    for (const match of source.matchAll(/(?<![\w.$])(browser|chrome)\s*\./g)) {
      fail(file, lineOf(source, match.index), "adapter-boundary", `${match[1]}.* is only allowed inside ${ADAPTER_DIR}`);
    }
  }
}

async function ruleNoHtmlInjection() {
  const banned = /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(/g;
  for (const file of await files("src/**/*.ts")) {
    const source = stripComments(await readFile(path.join(root, file), "utf8"));
    for (const match of source.matchAll(banned)) {
      fail(file, lineOf(source, match.index), "no-html-injection", "build DOM nodes and set textContent instead");
    }
  }
}

/*
 * The rule forbids remote *resources*: anything the extension would load, which
 * is what makes "no network request of any kind" true. A page the user clicks
 * through to is a navigation, not a resource, and these are the only ones.
 *
 * The store review pages are not here yet, because `src/core/rating.ts` has no
 * listing to link to until something is published: ADR-036. Adding one means
 * adding it here too, which is the reminder that it is a real address.
 */
const NETWORK_ALLOWLIST = [
  "http://www.w3.org/2000/svg",
  // Who made it, linked once at the foot of About: ADR-037.
  "https://palworks.ai",
  // About's What's new and Privacy: pages the person chooses to open, never loaded.
  "https://github.com/PalWorks/tabspack/blob/main/CHANGELOG.md",
  "https://palworks.github.io/tabspack/privacy/",
  // The page the browser opens after TabsPack is removed. The browser opens it,
  // the extension never requests it: T-729, ADR-064.
  "https://palworks.github.io/tabspack/uninstall/",
  // The Chrome Web Store listing, where the rating ask sends people: ADR-036.
  // A link the user follows, not a request the extension makes.
  "https://chromewebstore.google.com/detail/tabspack-cross-browser-ta/bgomldlmhkecjeceibdphdkoencnghjm/reviews",
  // The AMO listing, the same for Firefox, live since 1.1.0.
  "https://addons.mozilla.org/firefox/addon/tabspack/reviews/",
  // The support relay, which is the one request the extension can make, and
  // only after the user presses Send and grants the host: ADR-039.
  RELAY_ORIGIN,
  // The sync server, the second and last address, reached only after the user
  // signs in and grants the host: ADR-051.
  SYNC_ORIGIN,
].filter(Boolean);

/**
 * The only two files allowed to make a request, each to its own one origin,
 * so "TabsPack talks to exactly two addresses, from exactly two places, and
 * both are optional" is a fact a reviewer can check in a minute rather than a
 * claim they have to take on trust: ADR-039, ADR-051.
 */
const NETWORK_FILE = "src/core/relay.ts";
const FETCH_FILES = { [NETWORK_FILE]: RELAY_ORIGIN, [SYNC_FILE]: SYNC_ORIGIN };

async function ruleNoNetwork() {
  for (const file of await files("src/**/*.{ts,html,css}")) {
    const raw = await readFile(path.join(root, file), "utf8");
    for (const finding of networkFindings(file, raw, { fetchFiles: FETCH_FILES, allowlist: NETWORK_ALLOWLIST })) {
      fail(file, finding.line, finding.rule, finding.detail);
    }
  }
}

/**
 * Counted links, T-718 and ADR-050, retired by ADR-051. The relay still has
 * the `/v1/go/` route, and the extension links none: any `/v1/go/` anywhere
 * in `src/` fails the build, because linking one again is an ADR, not an edit.
 */
async function ruleCountedLinks() {
  for (const file of await files("src/**/*.{ts,html,css}")) {
    const source = await readFile(path.join(root, file), "utf8");
    for (const finding of countedLinkFindings(file, source)) fail(file, finding.line, finding.rule, finding.detail);
  }
}

async function ruleNoUnexplainedAny() {
  for (const file of await files("src/**/*.ts")) {
    const raw = await readFile(path.join(root, file), "utf8");
    const stripped = lines(stripComments(raw));
    const original = lines(raw);
    stripped.forEach((line, index) => {
      if (!/(:|<|as)\s*any\b/.test(line)) return;
      const hasReason = /\/\//.test(original[index] ?? "") || /\/[/*]/.test(original[index - 1] ?? "");
      if (!hasReason) fail(file, index + 1, "explain-any", "any needs a comment naming the reason");
    });
  }
}

/**
 * T-503: every string the interface shows comes from `_locales/en/messages.json`.
 * Two halves to that promise, both checked here: no key without an entry, and no
 * English sentence written straight into the markup or into a DOM call.
 */
async function ruleI18n() {
  const locale = JSON.parse(await readFile(path.join(root, "_locales", "en", "messages.json"), "utf8"));
  const known = new Set(Object.keys(locale));
  const used = new Set();

  const note = (file, line, key) => {
    // `@@ui_locale` and the other `@@` names are the browser's own predefined
    // messages, never entries of ours: ADR-063 reads the interface language.
    if (key.startsWith("@@")) return;
    used.add(key);
    if (!known.has(key)) fail(file, line, "i18n-missing-key", `${key} has no entry in _locales/en/messages.json`);
  };

  for (const file of await files("src/ui/**/*.ts")) {
    const source = stripComments(await readFile(path.join(root, file), "utf8"));
    for (const match of source.matchAll(/\bt\(\s*"([^"]+)"/g)) {
      note(file, lineOf(source, match.index), match[1]);
    }
    // plural(count, "tabs") reads two entries, one per form.
    for (const match of source.matchAll(/\bplural(?:Unit)?\(\s*[^,]+,\s*"([^"]+)"/g)) {
      note(file, lineOf(source, match.index), `unit_${match[1]}_one`);
      note(file, lineOf(source, match.index), `unit_${match[1]}_other`);
    }
    for (const match of source.matchAll(/\bplural(?:Unit)?\(\s*[^,]+,\s*`([^`$]+)`/g)) {
      note(file, lineOf(source, match.index), `unit_${match[1]}_one`);
    }
  }

  for (const file of await files("src/ui/**/*.html")) {
    const source = await readFile(path.join(root, file), "utf8");
    for (const match of source.matchAll(/data-i18n="([^"]+)"/g)) {
      note(file, lineOf(source, match.index), match[1]);
    }
    for (const match of source.matchAll(/data-i18n-attr="([^"]+)"/g)) {
      for (const pair of match[1].split(",")) {
        const key = pair.split(":")[1]?.trim();
        if (key) note(file, lineOf(source, match.index), key);
      }
    }
    for (const [line, text] of visibleText(source)) {
      fail(file, line, "i18n-hardcoded-html", `"${text.slice(0, 40)}" is not marked with data-i18n`);
    }
  }

  for (const file of await files("src/ui/**/*.ts")) {
    const source = stripComments(await readFile(path.join(root, file), "utf8"));
    for (const match of source.matchAll(/\.textContent\s*=\s*"([^"]{2,})"/g)) {
      fail(file, lineOf(source, match.index), "i18n-hardcoded", `"${match[1]}" should come from _locales`);
    }
    for (const match of source.matchAll(/text:\s*"([^"]{2,})"/g)) {
      fail(file, lineOf(source, match.index), "i18n-hardcoded", `"${match[1]}" should come from _locales`);
    }
  }

  /**
   * Keys the interface looks up by a name it builds at runtime, from a report's
   * own vocabulary. The families are listed rather than guessed at, so adding one
   * is a deliberate line here.
   */
  const DYNAMIC = [/^unit_removed_/, /^unit_restore_/, /^unit_diff_/, /^cmd/, /^extName$/, /^extDescription$/];

  // The worker has no page, so it reads its few strings, the toolbar tooltips,
  // through the adapter. Those lookups count as uses, and must name real keys.
  for (const file of [...(await files("src/background/**/*.ts")), ...(await files("src/core/**/*.ts"))]) {
    const source = stripComments(await readFile(path.join(root, file), "utf8"));
    for (const match of source.matchAll(/getMessage\(\s*"([^"]+)"/g)) {
      note(file, lineOf(source, match.index), match[1]);
    }
  }

  // A key named anywhere in the interface counts as used, which covers the ones
  // chosen by a ternary or held in a table.
  for (const file of await files("src/ui/**/*.ts")) {
    const source = stripComments(await readFile(path.join(root, file), "utf8"));
    for (const match of source.matchAll(/"([A-Za-z][\w]*)"/g)) {
      if (known.has(match[1])) used.add(match[1]);
    }
  }

  const unused = [...known].filter(
    (key) => !used.has(key) && !DYNAMIC.some((pattern) => pattern.test(key)),
  );
  for (const key of unused) {
    fail("_locales/en/messages.json", 1, "i18n-unused-key", `${key} is not used anywhere`);
  }
}

/**
 * Text a person would read, with the element that holds it. Written as a small
 * scanner rather than a parser: these files are hand written, simple, and the
 * rule only has to catch a sentence somebody forgot to mark.
 */
function visibleText(html) {
  const found = [];
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "));
  const body = withoutComments.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, (match) =>
    match.replace(/[^\n]/g, " "),
  );
  const pattern = /<([a-zA-Z][\w-]*)([^>]*)>([^<]*)/g;
  for (const match of body.matchAll(pattern)) {
    const attributes = match[2] ?? "";
    const text = (match[3] ?? "").trim();
    if (text === "" || !/[a-zA-Z]{2}/.test(text)) continue;
    if (attributes.includes("data-i18n")) continue;
    found.push([body.slice(0, match.index).split("\n").length, text]);
  }
  return found;
}

async function ruleManifests() {
  // `alarms` since M9: the worker's only way to wake later, for the recovery
  // copy and automatic snapshots. It carries no install warning. ADR-048.
  const base = ["tabs", "storage", "downloads", "alarms"];
  const allowedOptional = ["tabGroups", "offscreen", "sessions"];
  for (const target of ["chrome", "firefox"]) {
    // `favicon` on Chromium only, since T-720: it lets an extension page show
    // the browser's own cached icon for a page from `/_favicon/`, a local
    // address, so a tab list shows icons without any remote image. No install
    // warning. Firefox has no such permission and would reject the key. ADR-055.
    //
    // The right-click items since 1.4.0, ADR-069: `contextMenus` on Chromium,
    // `menus` on Gecko. Measured with no install warning on Chrome 158, Edge
    // 158 (getPermissionWarningsByManifest) and Firefox 161 (no prompt string
    // for it), 2026-12-16.
    const required = target === "chrome" ? [...base, "favicon", "contextMenus"] : [...base, "menus"];
    const file = `manifest.${target}.json`;
    const manifest = JSON.parse(await readFile(path.join(root, file), "utf8"));
    if (manifest.manifest_version !== 3) fail(file, 1, "manifest", "manifest_version must be 3");
    const permissions = manifest.permissions ?? [];
    if (permissions.length !== required.length || required.some((p) => !permissions.includes(p))) {
      fail(file, 1, "manifest", `permissions must be exactly ${required.join(", ")}, found ${permissions.join(", ") || "none"}`);
    }
    for (const optional of manifest.optional_permissions ?? []) {
      if (!allowedOptional.includes(optional)) {
        fail(file, 1, "manifest", `optional permission ${optional} is not in the agreed set`);
      }
    }
    // Exactly two optional hosts, the relay and the sync server, and never a
    // required one: ADR-039, ADR-051.
    // Without SYNC_ORIGIN there is nothing to compare against, and
    // `ruleSyncOrigin` already fails the build saying why.
    if (SYNC_ORIGIN) {
      for (const finding of hostPermissionFindings(manifest, [RELAY_ORIGIN, SYNC_ORIGIN])) {
        fail(file, finding.line, finding.rule, finding.detail);
      }
    }
    if (manifest.content_scripts) fail(file, 1, "manifest", "content scripts are never allowed");
    const csp = manifest.content_security_policy?.extension_pages ?? "";
    if (!csp.includes("script-src 'self'") || !csp.includes("object-src 'none'")) {
      fail(file, 1, "manifest", "extension_pages CSP must pin script-src to self and object-src to none");
    }
  }
}

/**
 * The fourth copy of the address: the worker's own route. A deploy that lands
 * somewhere the extension is not allowed to reach is a support form that
 * silently never works, and nothing else in the build would notice.
 */
/**
 * The committed worker config must carry no account scoped identifier. They
 * are not credentials and Cloudflare says they are safe to commit; this
 * repository is public and there is still no reason to publish which account
 * anything runs on. They live in an uncommitted `.env` and are rendered in at
 * deploy time by `scripts/deploy-relay.mjs`, and the only way that stays true
 * is if something fails the build when it does not.
 */
async function ruleNoDeployIds() {
  const file = "server/support-worker/wrangler.toml";
  const toml = await readFile(path.join(root, file), "utf8");
  if (!RELAY_ORIGIN) {
    fail("src/core/relay.ts", 1, "relay-origin", "RELAY_ORIGIN could not be read");
    return;
  }
  const findings = wranglerFindings(toml, {
    host: new URL(RELAY_ORIGIN).host,
    placeholders: ["__CLOUDFLARE_ACCOUNT_ID__", "__COUNTERS_KV_ID__", "__FEEDBACK_LOG_KV_ID__", "__FEEDBACK_D1_ID__"],
    rule: "relay-origin",
  });
  for (const finding of findings) fail(file, finding.line, finding.rule, finding.detail);
}

/**
 * The same two checks for the sync worker, ADR-051: its route is the host
 * `SYNC_ORIGIN` names, and its committed config holds placeholders, never an
 * account, database or bucket id.
 */
async function ruleSyncOrigin() {
  const file = "server/sync-worker/wrangler.toml";
  if (!SYNC_ORIGIN) {
    fail(SYNC_FILE, 1, "sync-origin", `SYNC_ORIGIN could not be read: ${SYNC_FILE} must declare export const SYNC_ORIGIN = "https://..."`);
    return;
  }
  const toml = await readFile(path.join(root, file), "utf8").catch(() => null);
  if (toml === null) {
    fail(file, 1, "sync-origin", `${file} is missing, so nothing deploys the host ${SYNC_FILE} names`);
    return;
  }
  const findings = wranglerFindings(toml, {
    host: new URL(SYNC_ORIGIN).host,
    placeholders: ["__CLOUDFLARE_ACCOUNT_ID__"],
    rule: "sync-origin",
  });
  for (const finding of findings) fail(file, finding.line, finding.rule, finding.detail);
}

/**
 * The format's canonical URL resolves.
 *
 * `schema/tabspack.v1.schema.json` declares a `$id`, and a `$id` is the address
 * a second implementer goes to. Until T-717 it pointed at `tabspack.dev`, which
 * was never registered: the canonical address of our own file format returned
 * nothing and was available for anybody to buy. So three things are checked
 * together, because any one of them alone can drift.
 *
 *   1. the `$id` is the site's own origin, read from `scripts/gen-site.mjs`
 *   2. the path it claims is the path the site actually publishes
 *   3. the published copy is byte identical to the committed schema
 *
 * ADR-043.
 */
async function ruleSchemaId() {
  const schemaFile = "schema/tabspack.v1.schema.json";
  const siteFile = "scripts/gen-site.mjs";
  const site = /const SITE = "([^"]+)"/.exec(await readFile(path.join(root, siteFile), "utf8"))?.[1];
  if (!site) {
    fail(siteFile, 1, "schema-id", "SITE could not be read");
    return;
  }

  const raw = await readFile(path.join(root, schemaFile), "utf8");
  const id = JSON.parse(raw).$id;
  const expected = `${site}${schemaFile}`;
  if (id !== expected) {
    fail(schemaFile, lineOf(raw, raw.indexOf("$id")), "schema-id", `$id is ${id ?? "missing"}, expected ${expected}`);
  }

  const published = await readFile(path.join(root, "website", schemaFile), "utf8").catch(() => null);
  if (published === null) {
    fail(siteFile, 1, "schema-id", `the $id resolves to nothing: website/${schemaFile} is not published`);
  } else if (published !== raw) {
    fail(siteFile, 1, "schema-id", `website/${schemaFile} differs from the committed schema, run \`npm run site\``);
  }
}

/**
 * The `tabspack` npm package, B-502, is compiled from src/package/index.ts and
 * everything it imports. If any of that reaches the browser boundary, the
 * interface or the worker, the package would ship browser code to people
 * running it in node. Followed transitively, because the import that breaks it
 * is never the one in index.ts.
 */
async function rulePackageBoundary() {
  const entry = "src/package/index.ts";
  const seen = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = await readFile(path.join(root, file), "utf8").catch(() => null);
    if (text === null) {
      fail(entry, 1, "package-boundary", `${file} is imported and does not exist`);
      continue;
    }
    for (const match of text.matchAll(/^(?:import|export)[^"']*?from\s+["'](\.[^"']+)["']/gm)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1].replace(/\.js$/, ".ts")));
      if (/^src\/(core\/adapter\/|ui\/|background\/)/.test(target)) {
        fail(file, lineOf(text, match.index), "package-boundary", `the npm package reaches ${target}, which is browser code`);
        continue;
      }
      queue.push(target);
    }
  }
}

await rulePackageBoundary();
await ruleAdapterBoundary();
await ruleNoHtmlInjection();
await ruleNoNetwork();
await ruleCountedLinks();
await ruleNoUnexplainedAny();
await ruleI18n();
await ruleManifests();
await ruleNoDeployIds();
await ruleSyncOrigin();
await ruleSchemaId();

if (failures.length === 0) {
  console.log("lint: clean");
  process.exit(0);
}

for (const failure of failures) {
  console.error(`${failure.file}:${failure.line}  ${failure.rule}  ${failure.detail}`);
}
console.error(`\nlint: ${failures.length} problem${failures.length === 1 ? "" : "s"}`);
process.exit(1);
