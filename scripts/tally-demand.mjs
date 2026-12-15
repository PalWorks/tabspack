// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Totals for the cross-device demand test, T-718, over any period. The ops
 * dashboard reads the shared feedback log over 30 days only; this reads every
 * key the relay has kept (400 days) and prints a count per kind.
 *
 *   npm run relay:tally                       everything
 *   npm run relay:tally -- --since 2026-12-01  from that date, UTC
 *
 * Needs `CLOUDFLARE_ACCOUNT_ID` and `FEEDBACK_LOG_KV_ID`, read from
 * `server/support-worker/.env` exactly as `scripts/deploy-relay.mjs` reads them,
 * and a wrangler login. It only lists keys: it reads no value and writes nothing.
 *
 * Clicks are counted, not people, and a `-u` kind is a click whose browser did
 * not mark it as the user's own. People are counted by hand, privately, never
 * in this repository.
 */
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { TALLY_PREFIXES, tally } from "./lib/tally.mjs";

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "server", "support-worker");

const env = { ...process.env };
const file = await readFile(path.join(dir, ".env"), "utf8").catch(() => "");
for (const line of file.split("\n")) {
  const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (match && !line.trimStart().startsWith("#")) env[match[1]] ??= match[2];
}
const missing = ["CLOUDFLARE_ACCOUNT_ID", "FEEDBACK_LOG_KV_ID"].filter((key) => !env[key]);
if (missing.length > 0) {
  console.error(`relay:tally: ${missing.join(" and ")} not set, in server/support-worker/.env or the environment.`);
  process.exit(1);
}

const sinceAt = process.argv.indexOf("--since");
const since = sinceAt === -1 ? null : (process.argv[sinceAt + 1] ?? "");

const names = [];
for (const prefix of TALLY_PREFIXES) {
  const run = spawnSync(
    "npx",
    ["--yes", "wrangler@4.173.1", "kv", "key", "list", "--namespace-id", env.FEEDBACK_LOG_KV_ID, "--prefix", prefix, "--remote"],
    // From the repository root, not the worker's folder: there, wrangler would
    // read the committed `wrangler.toml` template and its placeholder account
    // id. Here it takes CLOUDFLARE_ACCOUNT_ID from the environment instead.
    { cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status !== 0) {
    console.error(run.stderr || `relay:tally: wrangler exited ${run.status}`);
    process.exit(1);
  }
  const listed = JSON.parse(run.stdout.slice(run.stdout.indexOf("[")));
  for (const key of listed) names.push(key.name);
}

const { counts, skipped } = tally(names, since);
console.log(`Counted keys ${since === null ? "since the start" : `since ${since} (UTC)`}:`);
const rows = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
if (rows.length === 0) console.log("  none");
for (const [bucket, count] of rows) console.log(`  ${bucket.padEnd(44)} ${count}`);
if (skipped > 0) console.log(`  (${skipped} keys of an unexpected shape were skipped)`);
console.log("Reconcile tabspack/sync-interest with the private ledger of people before reading it as demand.");
