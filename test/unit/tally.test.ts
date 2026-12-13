// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-718. The demand test's counter, as `npm run relay:tally` uses it. Pure: the
 * wrangler call that lists the keys is not under test here, and is checked by
 * running the command once after a deploy (docs/MANUAL-CHECKS.md).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { tally } from "../../scripts/lib/tally.mjs";

const keys = [
  "tabspack-demand/pay-click-site/2026-12-02T10:00:00.000Z/aaaaaaaa",
  "tabspack-demand/pay-click-site/2026-12-03T10:00:00.000Z/bbbbbbbb",
  "tabspack-demand/pay-click-site-u/2026-12-03T11:00:00.000Z/cccccccc",
  "tabspack/sync-interest/2026-11-30T23:59:59.000Z/dddddddd",
];

test("counts each product and kind, the unverified bucket apart", () => {
  const { counts, skipped } = tally(keys);
  assert.deepEqual(counts, {
    "tabspack-demand/pay-click-site": 2,
    "tabspack-demand/pay-click-site-u": 1,
    "tabspack/sync-interest": 1,
  });
  assert.equal(skipped, 0);
});

test("--since starts at UTC midnight of that date", () => {
  assert.deepEqual(tally(keys, "2026-12-01").counts, {
    "tabspack-demand/pay-click-site": 2,
    "tabspack-demand/pay-click-site-u": 1,
  });
});

test("a key of another shape is reported, not silently dropped", () => {
  assert.equal(tally([...keys, "garbage", "tabspack/kind/not-a-date/x"]).skipped, 2);
});

test("a bad date is refused rather than read as everything", () => {
  assert.throws(() => tally(keys, "December"), /not a date/);
});
