// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-719, ADR-051. The network rules of `scripts/lint.mjs`, fed fixtures.
 *
 * What is protected: TabsPack may make a request from exactly two files, each
 * to its own one origin, both optional host permissions, and links no counted
 * `/v1/go/` address. What is rejected: a third file that fetches, a third
 * origin in source or in a manifest, a fetch file reaching the other file's
 * origin, any counted link, and a committed deploy id. What green does not
 * prove: that lint.mjs walks every file (it calls these same functions over
 * `src/`), or anything about the deployed hosts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countedLinkFindings,
  hostPermissionFindings,
  networkFindings,
  wranglerFindings,
} from "../../scripts/lib/lint-rules.mjs";

const RELAY = "https://tabspack-support.palworks.ai";
const SYNC = "https://tabspack-sync.palworks.ai";
const fetchFiles = { "src/core/relay.ts": RELAY, "src/core/sync/transport.ts": SYNC };
const options = { fetchFiles, allowlist: [RELAY, SYNC, "https://palworks.ai"] };

const rules = (findings: { rule: string }[]) => findings.map((finding) => finding.rule);

test("fetch is allowed in exactly the relay and the sync transport", () => {
  const relay = `export const RELAY_ORIGIN = "${RELAY}";\nawait fetch(\`\${RELAY_ORIGIN}/v1/support\`);\n`;
  const sync = `export const SYNC_ORIGIN = "${SYNC}";\nawait fetch(\`\${SYNC_ORIGIN}/v1/devices\`);\n`;
  assert.deepEqual(networkFindings("src/core/relay.ts", relay, options), []);
  assert.deepEqual(networkFindings("src/core/sync/transport.ts", sync, options), []);
});

test("a third file that fetches fails", () => {
  const source = `await fetch(\`\${SYNC_ORIGIN}/v1/devices\`);\n`;
  const findings = networkFindings("src/core/sync/engine.ts", source, options);
  assert.deepEqual(rules(findings), ["no-network"]);
  assert.equal(findings[0]?.line, 1);
});

test("other transports stay banned even in the two fetch files", () => {
  const source = `new WebSocket("wss://x");\nnew XMLHttpRequest();\n`;
  assert.deepEqual(rules(networkFindings("src/core/sync/transport.ts", source, options)), ["no-network", "no-network"]);
  assert.equal(networkFindings("src/core/relay.ts", "XMLHttpRequest();", options).length, 1);
});

test("a third origin fails, in source and in a manifest", () => {
  const source = `const THIRD = "https://tabspack-other.palworks.ai";\n`;
  assert.deepEqual(rules(networkFindings("src/core/sync/transport.ts", source, options)), ["no-remote-resource"]);
  assert.deepEqual(rules(networkFindings("src/ui/popup/popup.ts", source, options)), ["no-remote-resource"]);

  const manifest = {
    optional_host_permissions: [`${RELAY}/*`, `${SYNC}/*`, "https://tabspack-other.palworks.ai/*"],
  };
  assert.deepEqual(rules(hostPermissionFindings(manifest, [RELAY, SYNC])), ["manifest"]);
});

test("each fetch file reaches only its own origin", () => {
  const source = `await fetch("${SYNC}/v1/devices");\n`;
  const findings = networkFindings("src/core/relay.ts", source, options);
  assert.deepEqual(rules(findings), ["no-network"]);
  assert.match(findings[0]?.detail ?? "", /may only reach/);
});

test("the manifest hosts are exactly the relay and the sync origin, optional", () => {
  assert.deepEqual(hostPermissionFindings({ optional_host_permissions: [`${RELAY}/*`, `${SYNC}/*`] }, [RELAY, SYNC]), []);
  assert.equal(hostPermissionFindings({ optional_host_permissions: [`${RELAY}/*`] }, [RELAY, SYNC]).length, 1);
  const required = { host_permissions: [`${SYNC}/*`], optional_host_permissions: [`${RELAY}/*`, `${SYNC}/*`] };
  assert.deepEqual(rules(hostPermissionFindings(required, [RELAY, SYNC])), ["manifest"]);
});

test("any /v1/go/ link in src fails, the old founding link included", () => {
  const source = `export const FOUNDING_LINK = \`\${RELAY_ORIGIN}/v1/go/founding?src=ext\`;\n`;
  const findings = countedLinkFindings("src/core/relay.ts", source);
  assert.deepEqual(rules(findings), ["counted-link"]);
  assert.equal(countedLinkFindings("src/ui/manager/devices.html", `<a href="${RELAY}/v1/go/pay">`).length, 1);
  assert.deepEqual(countedLinkFindings("src/core/relay.ts", `const x = "${RELAY}/v1/support";`), []);
});

test("a worker config names its host and holds only placeholders", () => {
  const good = [
    `account_id = "__CLOUDFLARE_ACCOUNT_ID__"`,
    `routes = [ { pattern = "tabspack-sync.palworks.ai", custom_domain = true } ]`,
    `[[d1_databases]]`,
    `binding = "DB"`,
    `database_id = "__SYNC_D1_ID__"`,
  ].join("\n");
  const check = (toml: string) =>
    wranglerFindings(toml, { host: "tabspack-sync.palworks.ai", placeholders: ["__CLOUDFLARE_ACCOUNT_ID__"], rule: "sync-origin" });
  assert.deepEqual(check(good), []);
  assert.deepEqual(rules(check(good.replace("tabspack-sync", "tabspack-support"))), ["sync-origin"]);
  const uuid = good.replace("__SYNC_D1_ID__", "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b");
  assert.ok(rules(check(uuid)).includes("no-deploy-ids"));
  const hex = good.replace("__CLOUDFLARE_ACCOUNT_ID__", "0123456789abcdef0123456789abcdef");
  assert.ok(rules(check(hex)).includes("no-deploy-ids"));
});
