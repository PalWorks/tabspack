// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Two sync interface helpers in `src/ui/shared/sync-view.ts`, run in node with
 * stand-ins for the input and the buttons.
 *
 * What it protects: a code field emptied by the page after a wrong code still
 * signs in by itself when the next six digits are pasted; and Approve and Not
 * me on one join request cannot both run, come back usable however the answer
 * ends, and report a throw rather than swallow it.
 *
 * What green does not prove: how the real popup and Settings pages look while
 * busy, which `npm run smoke` and a manual check cover.
 */
import "../tools/webext-globals.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { joinAnswerGuard, wireCodeInput } from "../../src/ui/shared/sync-view.js";

class FakeInput extends EventTarget {
  value = "";
  type(text: string): void {
    this.value = text;
    this.dispatchEvent(new Event("input"));
  }
}

test("a code field cleared after a wrong code signs in again when the next code is pasted", () => {
  const input = new FakeInput();
  let completed = 0;
  const field = wireCodeInput(input as unknown as HTMLInputElement, () => undefined, () => void (completed += 1));
  input.type("123 456");
  assert.equal(input.value, "123456");
  assert.equal(completed, 1);
  // The page empties it after the server said the code was wrong.
  field.clear();
  assert.equal(input.value, "");
  input.type("654321");
  assert.equal(completed, 2, "the pasted code counts as complete");
});

test("without clear, the field still completes once per six digits typed", () => {
  const input = new FakeInput();
  let completed = 0;
  wireCodeInput(input as unknown as HTMLInputElement, () => undefined, () => void (completed += 1));
  input.type("12345");
  input.type("123456");
  input.type("1234567");
  assert.equal(completed, 1);
});

test("Approve and Not me on one request: the second press waits, both buttons come back, a throw is reported", async () => {
  const answer = joinAnswerGuard();
  const approve = { disabled: false };
  const deny = { disabled: false };
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let runs = 0;
  const first = answer("j1", [approve, deny], async () => {
    runs += 1;
    await gate;
  }, () => undefined);
  assert.equal(approve.disabled && deny.disabled, true, "both buttons wait");
  assert.equal(await answer("j1", [approve, deny], async () => void (runs += 1), () => undefined), false, "Not me while Approve runs");
  assert.equal(await answer("j2", [{ disabled: false }], async () => void (runs += 1), () => undefined), true, "another request is its own");
  release();
  assert.equal(await first, true);
  assert.equal(runs, 2);
  assert.equal(approve.disabled || deny.disabled, false);

  let failed = 0;
  assert.equal(await answer("j1", [approve, deny], async () => { throw new Error("offline"); }, () => void (failed += 1)), true);
  assert.equal(failed, 1);
  assert.equal(approve.disabled || deny.disabled, false, "usable again after a throw");
});
