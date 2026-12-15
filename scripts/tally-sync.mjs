// SPDX-License-Identifier: AGPL-3.0-only
/**
 * How many people use sync, T-719. Aggregate counts only: accounts, and
 * devices seen in the last 7 and 30 days. It prints no id, no email and no
 * per-account figure, and it writes nothing.
 *
 *   npm run sync:tally
 *
 * Needs `CLOUDFLARE_ACCOUNT_ID` and `SYNC_D1_ID`, read from
 * `server/sync-worker/.env` exactly as `scripts/deploy-sync.mjs` reads them,
 * and a wrangler login.
 */
import { spawnSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "server", "sync-worker");

const env = { ...process.env };
const file = await readFile(path.join(dir, ".env"), "utf8").catch(() => "");
for (const line of file.split("\n")) {
  const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (match && !line.trimStart().startsWith("#")) env[match[1]] ??= match[2];
}
const missing = ["CLOUDFLARE_ACCOUNT_ID", "SYNC_D1_ID"].filter((key) => !env[key]);
if (missing.length > 0) {
  console.error(`sync:tally: ${missing.join(" and ")} not set, in server/sync-worker/.env or the environment.`);
  process.exit(1);
}

const DAY_MS = 86_400_000;
const now = Date.now();
// Only COUNT(*) leaves the database: nothing in this query can name a person.
const sql =
  "SELECT (SELECT COUNT(*) FROM accounts) AS accounts, " +
  `(SELECT COUNT(*) FROM devices WHERE last_seen_at >= ${now - 7 * DAY_MS}) AS devices_7d, ` +
  `(SELECT COUNT(*) FROM devices WHERE last_seen_at >= ${now - 30 * DAY_MS}) AS devices_30d`;

// A minimal config of its own, rendered and deleted like the deploy's, so
// wrangler resolves the database through its binding on the pinned account and
// never reads the committed template with its placeholders.
const generated = path.join(dir, "wrangler.tally.generated.toml");
await writeFile(
  generated,
  `name = "tabspack-sync"\naccount_id = "${env.CLOUDFLARE_ACCOUNT_ID}"\n\n` +
    `[[d1_databases]]\nbinding = "DB"\ndatabase_name = "tabspack-sync"\ndatabase_id = "${env.SYNC_D1_ID}"\n`,
  "utf8",
);
let run;
try {
  run = spawnSync(
    "npx",
    ["--yes", "wrangler@4.173.1", "d1", "execute", "DB", "--remote", "--json", "--config", generated, "--command", sql],
    { cwd: dir, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
} finally {
  await rm(generated, { force: true });
}
if (run.status !== 0) {
  console.error(run.stderr || `sync:tally: wrangler exited ${run.status}`);
  process.exit(1);
}
const parsed = JSON.parse(run.stdout.slice(run.stdout.indexOf("[")));
const row = parsed[0]?.results?.[0] ?? {};
console.log("Sync, as of now (UTC):");
console.log(`  accounts                         ${Number(row.accounts ?? 0)}`);
console.log(`  devices seen in the last 7 days  ${Number(row.devices_7d ?? 0)}`);
console.log(`  devices seen in the last 30 days ${Number(row.devices_30d ?? 0)}`);
