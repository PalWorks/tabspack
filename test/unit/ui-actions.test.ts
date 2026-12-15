// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Sessions page's one-action-at-a-time guard, and what Remove duplicates
 * says when it stops part way, decided without a browser.
 *
 * What it protects: a second press of Open, Save, Combine or Copy to while the
 * first runs does nothing, so nothing opens, saves or sends twice; the guard is
 * freed however the first action ends, so the page never stays stuck; a
 * failure after some duplicates went is an error that keeps Undo, never a
 * success painted over the error.
 *
 * What green does not prove: that the busy button looks busy and keeps its
 * size, which `npm run smoke` checks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { actionGuard } from "../../src/ui/shared/action-guard.js";
import { duplicatesOutcome } from "../../src/ui/manager/sessions-model.js";

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve = (): void => undefined;
  let reject = (_error: Error): void => undefined;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("a second press while the first action runs is ignored, then the guard is free again", async () => {
  const guard = actionGuard();
  const gate = deferred();
  let runs = 0;
  const first = guard.run("so:s:1", async () => {
    runs += 1;
    await gate.promise;
  });
  assert.equal(guard.current, "so:s:1");
  // The same button twice, and another action, both while the first runs.
  assert.equal(await guard.run("so:s:1", async () => void (runs += 1)), false);
  assert.equal(await guard.run("bar-save", async () => void (runs += 1)), false);
  assert.equal(runs, 1);
  gate.resolve();
  assert.equal(await first, true);
  assert.equal(guard.current, null);
  assert.equal(await guard.run("bar-save", async () => void (runs += 1)), true);
  assert.equal(runs, 2);
});

test("an action that throws frees the guard and passes the error on", async () => {
  const guard = actionGuard();
  const ends: string[] = [];
  await assert.rejects(
    guard.run("bar-combine", async () => {
      throw new Error("quota");
    }, { start: () => ends.push("start"), end: () => ends.push("end") }),
    /quota/,
  );
  assert.equal(guard.current, null);
  assert.deepEqual(ends, ["start", "end"]);
  assert.equal(await guard.run("bar-combine", async () => undefined), true);
});

test("start and end run once each, around the action, and not for an ignored press", async () => {
  const guard = actionGuard();
  const calls: string[] = [];
  const gate = deferred();
  const first = guard.run("bar-copy", () => gate.promise, { start: () => calls.push("start"), end: () => calls.push(`end:${guard.current}`) });
  await guard.run("bar-copy", async () => undefined, { start: () => calls.push("start again"), end: () => calls.push("end again") });
  gate.resolve();
  await first;
  // The page repaints in `end`, and must see the guard already free.
  assert.deepEqual(calls, ["start", "end:null"]);
});

test("Remove duplicates: a failure part way is an error that still counts what went", () => {
  assert.equal(duplicatesOutcome(3, true), "partial");
  assert.equal(duplicatesOutcome(0, true), "failed");
  assert.equal(duplicatesOutcome(3, false), "removed");
  assert.equal(duplicatesOutcome(0, false), "nothing");
});
