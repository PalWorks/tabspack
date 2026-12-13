// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The pure halves of the network rules in `scripts/lint.mjs`, taken out so a
 * test can feed them fixtures (`test/unit/lint-rules.test.ts`). Each takes a
 * file's text and returns findings; reading files and printing stay in
 * lint.mjs. ADR-039, ADR-051.
 */

/** Comments are stripped before scanning so prose never trips a rule. */
export function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\n]*/g, (match, prefix) => prefix + " ".repeat(match.length - prefix.length));
}

export function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

const normal = (file) => file.replaceAll("\\", "/");

/**
 * No request from anywhere in `src/`, except `fetch` in the files named in
 * `fetchFiles` (exactly the relay and the sync transport). No remote URL that
 * is not on the allowlist. A fetch file may not spell out the other fetch
 * file's origin, so each one talks to its own address only.
 *
 * @param {string} file path relative to the repository root
 * @param {string} raw the file's text
 * @param {{ fetchFiles: Record<string, string>, allowlist: string[] }} options
 *   `fetchFiles` maps each file allowed to fetch to the one origin it may use
 */
export function networkFindings(file, raw, { fetchFiles, allowlist }) {
  const findings = [];
  const name = normal(file);
  const source = name.endsWith(".ts") ? stripComments(raw) : raw;
  const ownOrigin = fetchFiles[name];
  const banned = /\b(fetch|XMLHttpRequest|EventSource|WebSocket|importScripts)\s*\(/g;
  for (const match of source.matchAll(banned)) {
    // `fetch` in a named file is the point of that file. Every other
    // transport, even there, is still forbidden.
    if (ownOrigin !== undefined && match[1] === "fetch") continue;
    findings.push({ line: lineOf(source, match.index), rule: "no-network", detail: `${match[1]} is forbidden: NFR-006` });
  }
  const otherOrigins = Object.entries(fetchFiles)
    .filter(([other]) => other !== name)
    .map(([, origin]) => origin)
    .filter(Boolean);
  for (const match of source.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
    const url = match[0];
    if (ownOrigin !== undefined && otherOrigins.some((origin) => url === origin || url.startsWith(`${origin}/`))) {
      findings.push({
        line: lineOf(source, match.index),
        rule: "no-network",
        detail: `${name} may only reach ${ownOrigin}, not ${url}: ADR-051`,
      });
      continue;
    }
    if (allowlist.includes(url)) continue;
    // `https://${host}` is a scheme being put in front of a value, not a
    // hardcoded remote resource. Anything with a host spelled out still fails.
    if (/^https?:\/\/\$\{/.test(url)) continue;
    findings.push({ line: lineOf(source, match.index), rule: "no-remote-resource", detail: `remote URL ${url}` });
  }
  return findings;
}

/**
 * Counted links (`/v1/go/`, ADR-050) are retired by ADR-051. The relay keeps
 * the route, and nothing in `src/` may link to it.
 */
export function countedLinkFindings(file, source) {
  const findings = [];
  for (const match of source.matchAll(/\/v1\/go\/[^\s"'`)]*/g)) {
    findings.push({
      line: lineOf(source, match.index),
      rule: "counted-link",
      detail: `${match[0]}: the extension links no counted link since ADR-051`,
    });
  }
  return findings;
}

/**
 * `optional_host_permissions` must be exactly the given origins, each as
 * `<origin>/*`, in that order, and no required host permission at all.
 */
export function hostPermissionFindings(manifest, origins) {
  const findings = [];
  const expected = origins.map((origin) => `${origin}/*`);
  if (manifest.host_permissions) {
    findings.push({ line: 1, rule: "manifest", detail: "a required host permission is never allowed" });
  }
  const found = manifest.optional_host_permissions ?? [];
  const same = found.length === expected.length && expected.every((value, index) => found[index] === value);
  if (!same) {
    findings.push({
      line: 1,
      rule: "manifest",
      detail: `optional_host_permissions must be exactly ${JSON.stringify(expected)}, found ${found.join(", ") || "none"}`,
    });
  }
  return findings;
}

/**
 * A committed worker config names the host its origin constant names, and
 * carries no account scoped id: only the listed placeholders.
 */
export function wranglerFindings(toml, { host, placeholders, rule }) {
  const findings = [];
  const route = /pattern\s*=\s*"([^"]+)"/.exec(toml)?.[1];
  if (route !== host) {
    findings.push({ line: 1, rule, detail: `route is ${route ?? "missing"}, expected ${host}` });
  }
  // 32 hex digits is an account or KV id; a D1 database id is a dashed UUID.
  const ids = /\b[0-9a-f]{32}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
  for (const match of toml.matchAll(ids)) {
    findings.push({
      line: lineOf(toml, match.index),
      rule: "no-deploy-ids",
      detail: "an account scoped id is committed here: move it to .env and use a __PLACEHOLDER__",
    });
  }
  // Any id key holds a placeholder, whatever shape the real value would take.
  for (const match of toml.matchAll(/^\s*(account_id|database_id|id)\s*=\s*"([^"]*)"/gm)) {
    if (/^__[A-Z0-9_]+__$/.test(match[2])) continue;
    findings.push({
      line: lineOf(toml, match.index),
      rule: "no-deploy-ids",
      detail: `${match[1]} must be a __PLACEHOLDER__, rendered from .env at deploy time`,
    });
  }
  for (const key of placeholders) {
    if (!toml.includes(key)) {
      findings.push({ line: 1, rule: "no-deploy-ids", detail: `${key} is missing, so nothing will be filled in` });
    }
  }
  return findings;
}
