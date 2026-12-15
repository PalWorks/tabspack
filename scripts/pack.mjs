// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The archives each store wants, and the one a person can actually install.
 *
 *   node scripts/pack.mjs            every artefact
 *   node scripts/pack.mjs --only=firefox
 *
 * Four things land in `dist/artifacts/`:
 *
 *   tabspack-<version>-chrome.zip    upload to the Chrome Web Store
 *   tabspack-<version>-edge.zip      upload to Edge Add-ons, same bytes
 *   tabspack-<version>-firefox.xpi   upload to AMO, and see the note below
 *   tabspack-<version>-source.zip    the source archive AMO asks for when a
 *                                    submission is built rather than plain
 *
 * **The Firefox note, because it cost a user an afternoon.** A `.xpi` is a zip,
 * and release Firefox will not install one that Mozilla has not signed:
 * `about:addons` answers "This add-on could not be installed because it appears
 * to be corrupt", which says nothing about signing and sends you looking for a
 * broken file. There is no build that changes that. The two routes that work
 * are in `docs/store/submission.md`, and the short version is: use
 * `about:debugging` for a temporary install, or run Developer Edition with
 * `xpinstall.signatures.required` off. See ADR-034.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist", "artifacts");
const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "--only=all").split("=")[1];

const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const version = pkg.version;

if (!existsSync(path.join(root, "dist", "chrome")) || !existsSync(path.join(root, "dist", "firefox"))) {
  console.error("pack: run npm run build first");
  process.exit(1);
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

/** Zips the contents of a directory, not the directory itself, which is what every store wants. */
function zipDir(dir, archive) {
  execFileSync("zip", ["-r", "-q", "-X", archive, "."], { cwd: dir });
}

/*
 * No key ships. Every built file and every tracked file that goes into the
 * source archive is scanned for credential shapes first, and the run fails on
 * a match (SECURITY.md). Public-by-design ids (the GA measurement id) are not
 * credentials and are not matched.
 */
const KEY_SHAPES = [
  ["Google API key", /AIza[0-9A-Za-z_-]{35}/],
  ["secret key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["Resend key", /\bre_[A-Za-z0-9]{20,}/],
  ["PostHog project token", /\bphc_[A-Za-z0-9]{20,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["JSON web token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["Chat webhook", /chat\.googleapis\.com\/v1\/spaces\/[^\s"'`]*key=[A-Za-z0-9_-]{20,}/],
];

function scanFile(file, shown) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return KEY_SHAPES.filter(([, shape]) => shape.test(text)).map(([name]) => `${shown}: looks like a ${name}`);
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const leaks = [];
for (const target of ["chrome", "firefox"]) {
  for (const file of walk(path.join(root, "dist", target))) {
    if (file.endsWith(".map")) leaks.push(`${path.relative(root, file)}: a source map must not ship`);
    else leaks.push(...scanFile(file, path.relative(root, file)));
  }
}
if (only === "all" || only === "source") {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root }).toString().split("\0").filter(Boolean);
  for (const file of tracked) {
    if (/\.(png|jpe?g|gif|webp|ico|mp4|webm|zip|xpi|docx|pdf|woff2?)$/i.test(file)) continue;
    leaks.push(...scanFile(path.join(root, file), file));
  }
}
if (leaks.length > 0) {
  console.error(`pack: refused, ${leaks.length} possible key${leaks.length === 1 ? "" : "s"}:\n  ${leaks.join("\n  ")}`);
  process.exit(1);
}

const made = [];

if (only === "all" || only === "chrome" || only === "edge") {
  const chrome = path.join(out, `tabspack-${version}-chrome.zip`);
  zipDir(path.join(root, "dist", "chrome"), chrome);
  made.push(chrome);
  // Edge takes the same package. Copied rather than symlinked, because the
  // upload form reads a file and a dashboard is not the place to discover that.
  const edge = path.join(out, `tabspack-${version}-edge.zip`);
  execFileSync("cp", [chrome, edge]);
  made.push(edge);
}

if (only === "all" || only === "firefox") {
  const xpi = path.join(out, `tabspack-${version}-firefox.xpi`);
  zipDir(path.join(root, "dist", "firefox"), xpi);
  made.push(xpi);
}

if (only === "all" || only === "source") {
  /*
   * AMO reviews the source of anything it cannot read directly, and this build
   * is bundled by esbuild, so the archive has to hold everything needed to
   * reproduce `dist/firefox`. Git decides what is in it, so an ignored file
   * cannot leak into a public archive by accident.
   */
  const source = path.join(out, `tabspack-${version}-source.zip`);
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root })
    .toString()
    .split("\0")
    .filter(Boolean);
  execFileSync("zip", ["-q", "-X", source, ...tracked], { cwd: root });
  made.push(source);
}

for (const file of made) {
  const { size } = await stat(file);
  console.log(`pack: ${path.relative(root, file)} · ${(size / 1024).toFixed(0)} KB`);
}
console.log(`pack: ${made.length} artefact${made.length === 1 ? "" : "s"} for version ${version}`);
