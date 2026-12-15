// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Deploys the sync worker, T-719.
 *
 *   node scripts/deploy-sync.mjs [--dry-run]
 *
 * `server/sync-worker/wrangler.toml` is committed with placeholders where the
 * Cloudflare account id, the D1 database id and the R2 bucket name would be.
 * None is a credential, but this is a public repository and there is no reason
 * to publish which account anything runs on. They live in `.env` next to the
 * worker, which is not committed.
 *
 * This renders one into the other, applies any pending D1 migrations, deploys,
 * and deletes the rendered file whether or not either step worked. With
 * `--dry-run` it applies nothing and asks wrangler for a dry-run build only.
 *
 * The secrets, `RESEND_API_KEY` and `CODE_PEPPER`, are in none of this. They
 * live in Cloudflare, set once with `wrangler secret put`, and survive every
 * deploy.
 */
import { spawnSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "server", "sync-worker");
const template = path.join(dir, "wrangler.toml");
const generated = path.join(dir, "wrangler.generated.toml");
const KEYS = ["CLOUDFLARE_ACCOUNT_ID", "SYNC_D1_ID", "SYNC_R2_BUCKET"];
const dryRun = process.argv.includes("--dry-run");

/**
 * `.env` wins over the real environment, which only fills what `.env` leaves
 * out (so CI can supply them as secrets). A shell variable exported for
 * another Cloudflare account must never move a deploy there.
 */
async function values() {
  const env = { ...process.env };
  const file = await readFile(path.join(dir, ".env"), "utf8").catch(() => "");
  for (const line of file.split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trimStart().startsWith("#")) {
      if (process.env[match[1]] && process.env[match[1]] !== match[2]) {
        console.warn(`deploy: ${match[1]} in the shell differs from .env; using .env`);
      }
      env[match[1]] = match[2];
    }
  }
  return env;
}

const env = await values();
const missing = KEYS.filter((key) => !env[key]);
if (missing.length > 0) {
  console.error(
    `deploy-sync: ${missing.join(", ")} not set.\n` +
      `Create server/sync-worker/.env with them (see server/sync-worker/README.md), or set them in the environment.`,
  );
  process.exit(1);
}

let config = await readFile(template, "utf8");
for (const key of KEYS) config = config.replaceAll(`__${key}__`, env[key]);
const left = config.match(/__([A-Z0-9_]+)__/);
if (left) {
  console.error(`deploy-sync: the config still wants ${left[1]}`);
  process.exit(1);
}

function wrangler(args) {
  const run = spawnSync("npx", ["--yes", "wrangler@4.173.1", ...args, "--config", generated], {
    cwd: dir,
    stdio: "inherit",
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
  });
  return run.status ?? 1;
}

console.log(`deploy-sync: Cloudflare account ${env.CLOUDFLARE_ACCOUNT_ID}`);
await writeFile(generated, config, "utf8");
try {
  if (dryRun) {
    console.log("deploy-sync: dry run, so no D1 migration is applied.");
    process.exitCode = wrangler(["deploy", "--dry-run"]);
  } else {
    // The schema before the code, so a new worker never meets an old table.
    const migrated = wrangler(["d1", "migrations", "apply", "DB", "--remote"]);
    process.exitCode = migrated === 0 ? wrangler(["deploy"]) : migrated;
  }
} finally {
  // Deleted whether or not the deploy worked: a file holding these ids should
  // not outlive the command that needed it.
  await rm(generated, { force: true });
}
