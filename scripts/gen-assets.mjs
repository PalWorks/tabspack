// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The icon set, task T-504, redrawn for the T mark under T-730 and ADR-065.
 *
 *   node scripts/gen-assets.mjs
 *
 * The source is a vector, `assets/icon.svg`, with a cut of its own for 16 px,
 * `assets/icon-16.svg`. The T is geometric, so unlike the illustrated mark it
 * replaced (ADR-065 explains the earlier raster master), every size is drawn
 * straight from the vector by the same Chromium the smoke run uses, with no
 * downscale and no sharpening pass. The 16 px cut drops the amber line and the
 * shadow band, which at that size would only blur the T.
 *
 * Written:
 *   assets/icons/icon-16|32|48|128.png   the manifest and toolbar icons
 *   assets/icon.png                      512 px, read by the store art, the
 *                                        social card and the promo pages
 *   assets/store/logo-300x300.png        Edge's store logo
 *   website/assets/img/icon-128.png      the site's favicon and header mark
 *
 * The script skips cleanly when Playwright is not installed.
 */
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);

let chromium;
try {
  const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
  ({ chromium } = require(require.resolve("playwright", { paths: [globalRoot, root] })));
} catch {
  console.log("assets: playwright is not installed, skipping");
  process.exit(0);
}

const ICON_SIZES = [16, 32, 48, 128];

/** The full Chromium Playwright downloaded, as the smoke run uses. */
function findBundledChromium() {
  const base = path.join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(base)) return null;
  for (const build of readdirSync(base)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))) {
    for (const candidate of [
      path.join(base, build, "chrome-linux64", "chrome"),
      path.join(base, build, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const svgUri = async (name) => `data:image/svg+xml;base64,${(await readFile(path.join(root, "assets", name))).toString("base64")}`;
const mark = await svgUri("icon.svg");
const mark16 = await svgUri("icon-16.svg");

const executablePath = findBundledChromium();
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const page = await browser.newPage();

/** The vector drawn at exactly `size` CSS pixels on a transparent page. */
async function draw(uri, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="${uri}" alt="">`, { waitUntil: "load" });
  await page.screenshot({ path: file, omitBackground: true });
}

try {
  const iconDir = path.join(root, "assets", "icons");
  await mkdir(iconDir, { recursive: true });
  for (const size of ICON_SIZES) {
    await draw(size <= 16 ? mark16 : mark, size, path.join(iconDir, `icon-${size}.png`));
    console.log(`assets: icons/icon-${size}.png`);
  }
  await draw(mark, 512, path.join(root, "assets", "icon.png"));
  console.log("assets: icon.png");
  await mkdir(path.join(root, "website", "assets", "img"), { recursive: true });
  await draw(mark, 128, path.join(root, "website", "assets", "img", "icon-128.png"));
  console.log("assets: website/assets/img/icon-128.png");

  // Edge's 300 by 300 logo: the mark on a plain ground and nothing else.
  await page.setViewportSize({ width: 300, height: 300 });
  await page.setContent(`<!doctype html><style>html,body{margin:0;width:300px;height:300px;background:#EEF2FF;display:flex;align-items:center;justify-content:center}img{width:220px;height:220px}</style><img src="${mark}" alt="">`, { waitUntil: "load" });
  await page.screenshot({ path: path.join(root, "assets", "store", "logo-300x300.png") });
  console.log("assets: store/logo-300x300.png");
} finally {
  await browser.close();
}
