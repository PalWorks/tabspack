// SPDX-License-Identifier: AGPL-3.0-only
/**
 * T-710. The support message, and the one promise that makes a form acceptable
 * in a product whose headline is that nothing leaves your device: what is sent
 * is exactly what is shown, and none of it is about your tabs. ADR-035.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  composeDevicesMessage,
  composeSupportMessage,
  isDevicesSendable,
  type DevicesDraft,
  diagnosticLines,
  isSendable,
  mailtoUrl,
  replyToLooksUsable,
  MAILTO_LIMIT,
  type SupportContext,
  type SupportDraft,
} from "../../src/core/support.js";

const context: SupportContext = {
  extensionVersion: "0.0.3",
  browser: "Microsoft Edge",
  browserVersion: "153",
  os: "linux",
  tabGroups: false,
  recoverSuspended: true,
  unloadRestored: true,
};

const draft: SupportDraft = {
  topic: "broken",
  message: "The preview did not appear after I chose a file.",
  replyTo: "",
  includeContext: true,
};

test("the message is the user's words, and the subject names the topic", () => {
  const composed = composeSupportMessage(draft, context);
  assert.equal(composed.subject, "TabsPack 0.0.3: Something is broken");
  assert.ok(composed.body.startsWith("The preview did not appear after I chose a file."));
});

test("the diagnostics are the lines the interface shows, and nothing else", () => {
  const composed = composeSupportMessage(draft, context);
  assert.deepEqual(composed.diagnostics, diagnosticLines(context));
  for (const line of composed.diagnostics) {
    assert.ok(composed.body.includes(line), `${line} is in the body it was shown for`);
  }
});

test("switching the diagnostics off leaves them out entirely", () => {
  const composed = composeSupportMessage({ ...draft, includeContext: false }, context);
  for (const line of diagnosticLines(context)) {
    assert.equal(composed.body.includes(line), false, `${line} must not travel when it was switched off`);
  }
  assert.equal(composed.body.trim(), draft.message);
});

/*
 * The rule the whole feature rests on. A support message that quietly carried a
 * tab address would break the one promise on the store listing, so it is a test
 * rather than a habit.
 */
test("nothing about the user's tabs is ever in the message", () => {
  const composed = composeSupportMessage(
    { ...draft, message: "it broke", replyTo: "someone@example.com" },
    context,
  );
  const forbidden = ["http://", "https://", "tabs open", "windows open", "favIconUrl"];
  for (const needle of forbidden) {
    assert.equal(composed.body.includes(needle), false, `"${needle}" must never appear`);
  }
  assert.ok(composed.body.includes("Reply to: someone@example.com"), "the address the user typed does travel");
});

test("a reply address travels only when the user gives one", () => {
  assert.equal(composeSupportMessage(draft, context).body.includes("Reply to:"), false);
});

test("an empty or tiny message is not sendable", () => {
  assert.equal(isSendable({ ...draft, message: "" }), false);
  assert.equal(isSendable({ ...draft, message: "   " }), false);
  assert.equal(isSendable({ ...draft, message: "broken" }), false, "six characters is not a report");
  assert.equal(isSendable(draft), true);
});

test("an address is checked for the shape that makes a reply possible, and no more", () => {
  assert.equal(replyToLooksUsable(""), true, "no address is a choice, not an error");
  assert.equal(replyToLooksUsable("someone@example.com"), true);
  assert.equal(replyToLooksUsable("someone+tag@sub.example.co.uk"), true);
  assert.equal(replyToLooksUsable("someone"), false);
  assert.equal(replyToLooksUsable("someone@"), false);
  assert.equal(replyToLooksUsable("someone@example"), false);
});

test("a mailto carries the whole message, and refuses rather than truncate", () => {
  const url = mailtoUrl("support@example.com", composeSupportMessage(draft, context));
  assert.ok(url && url.startsWith("mailto:support%40example.com?"));
  assert.ok(url.includes(encodeURIComponent("Something is broken")));

  const huge = composeSupportMessage({ ...draft, message: "x".repeat(4000) }, context);
  assert.equal(
    mailtoUrl("support@example.com", huge),
    null,
    "a truncated bug report is worse than none, so the interface offers Copy instead",
  );
  assert.ok(MAILTO_LIMIT > 1000, "the limit is a real one, not a token");
});

/* T-718: the Devices pane's message ----------------------------------------- */

const devices: DevicesDraft = {
  scenario: "  My research tabs were on the work laptop and I was at home.  ",
  devices: " Chrome at work, Firefox at home ",
  frequency: "weekly",
  price: "yes",
  replyTo: "",
  includeContext: false,
};

test("the devices message is one labelled line per field, in a fixed order", () => {
  const composed = composeDevicesMessage(devices, context);
  assert.equal(composed.subject, "TabsPack 0.0.3: Tabs on all my devices");
  assert.equal(
    composed.body,
    "What happened: My research tabs were on the work laptop and I was at home.\n" +
      "Devices and browsers: Chrome at work, Firefox at home\n" +
      "How often: Weekly\n" +
      "Price: Yes at $29 a year\n",
  );
});

test("empty optional fields leave no line behind, and a reply address adds one", () => {
  const bare = composeDevicesMessage({ ...devices, devices: "   " }, context).body;
  assert.equal(bare.includes("Devices and browsers"), false);
  assert.equal(bare.includes("Reply to"), false);
  const withReply = composeDevicesMessage({ ...devices, replyTo: " a@example.com ", price: "free" }, context).body;
  assert.match(withReply, /\nPrice: Only if free\nReply to: a@example.com\n$/);
});

test("diagnostics follow a blank line only when the user leaves them on", () => {
  const composed = composeDevicesMessage({ ...devices, includeContext: true }, context);
  assert.ok(composed.body.endsWith(`\n\n${diagnosticLines(context).join("\n")}\n`));
});

test("a devices message needs ten characters of what happened", () => {
  assert.equal(isDevicesSendable({ ...devices, scenario: "   short  " }), false);
  assert.equal(isDevicesSendable(devices), true);
});
