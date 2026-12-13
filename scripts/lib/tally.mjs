// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Counting the demand test's keys, T-718. Pure, so the unit suite can check it
 * without Cloudflare. A key is `<product>/<kind>/<ISO time>/<random>`, written
 * by `countFeedback` in `server/support-worker/worker.js`.
 */

/** The prefixes the demand test reads. Support messages are not part of it. */
export const TALLY_PREFIXES = ["tabspack-demand/", "tabspack/sync-interest/"];

/**
 * Counts per `<product>/<kind>` for keys at or after `since` (a `YYYY-MM-DD`
 * date, UTC midnight, or null for everything). Keys of another shape are
 * skipped and counted, so a change in the worker's key format shows up as a
 * number rather than as a quietly smaller total.
 */
export function tally(names, since = null) {
  const from = since === null ? -Infinity : Date.parse(`${since}T00:00:00Z`);
  if (Number.isNaN(from)) throw new Error(`not a date: ${since}`);
  const counts = {};
  let skipped = 0;
  for (const name of names) {
    const [product, kind, at] = String(name).split("/");
    const t = Date.parse(at ?? "");
    if (!product || !kind || Number.isNaN(t)) {
      skipped += 1;
      continue;
    }
    if (t < from) continue;
    const bucket = `${product}/${kind}`;
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  return { counts, skipped };
}
