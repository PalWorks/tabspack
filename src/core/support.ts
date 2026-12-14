// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The support message, composed here so that what is sent can be tested and,
 * more to the point, shown to the user before it goes anywhere.
 *
 * TabsPack's promise is that your tabs never leave the device. A support form
 * is the one thing a user sends themselves, so it is held to the rule that
 * makes that safe: **the message is exactly what is on screen.** No field is
 * added on the way out, nothing is collected in the background, and the
 * diagnostics are a short list the user can read and switch off. No tab
 * address, no tab title and no count of either ever appears in it, by either
 * route it can leave by: ADR-035, ADR-039.
 */

/**
 * The topic chips of the form before T-725. The subject box replaces them; the
 * labels stay only so the current form keeps working until it is rebuilt.
 */
export type SupportTopic = "broken" | "idea" | "question" | "other";

export interface SupportContext {
  /** From `adapter.platform()`. */
  extensionVersion: string;
  browser: string;
  browserVersion: string;
  os: string;
  /** Whether the optional tab groups permission is granted. */
  tabGroups: boolean;
  /** The handful of settings that change what the product does. */
  recoverSuspended: boolean;
  unloadRestored: boolean;
}

export interface SupportDraft {
  /** What the person typed in the subject box: 1 to `SUBJECT_MAX` characters. */
  subject: string;
  /** What the user typed. The whole point of the form. */
  message: string;
  /** Required since T-725: a report nobody can answer is half a report. ADR-061. */
  replyTo: string;
  /** Whether the lines in `diagnostics` are attached. */
  includeContext: boolean;
}

export interface ComposedMessage {
  subject: string;
  body: string;
  /** The diagnostic lines on their own, so the interface can show them. */
  diagnostics: string[];
}

/** Where support mail goes, by every route. */
export const SUPPORT_ADDRESS = "support@palworks.ai";

/** The longest subject the form accepts. The relay cuts at 200, so this always fits. */
export const SUBJECT_MAX = 120;

/**
 * The shortest message that can be a report. `MIN_BODY` in
 * `server/support-worker/worker.js` is the same number, and a unit test fails
 * the build if they drift apart.
 */
export const MIN_MESSAGE_LENGTH = 10;

/**
 * The prefix every support subject carries, so the inbox can file it. The relay
 * adds it to a subject that lacks it, and this side adds it first, so the
 * subject on screen, in the mail client and in the inbox is the same string.
 */
export const SUBJECT_PREFIX = "[TabsPack]";

export const TOPIC_LABELS: Record<SupportTopic, string> = {
  broken: "Something is broken",
  idea: "A suggestion",
  question: "A question",
  other: "Something else",
};

/** Line breaks and control characters out, runs of space folded: a subject is one line. */
export function cleanSubject(subject: string): string {
  return subject.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * The email address is only checked for the shape that makes a reply possible.
 * A stricter rule rejects real addresses, and the cost of a wrong one is a
 * reply that bounces. It is required: empty is not valid.
 */
export function emailLooksValid(email: string): boolean {
  const value = email.trim();
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export type SupportProblem = "subject" | "message" | "email" | "attachments";

/** Which fields stop the draft being sent, in form order, for inline errors. */
export function draftProblems(draft: SupportDraft): SupportProblem[] {
  const problems: SupportProblem[] = [];
  const subject = cleanSubject(draft.subject);
  if (subject.length < 1 || subject.length > SUBJECT_MAX) problems.push("subject");
  if (draft.message.trim().length < MIN_MESSAGE_LENGTH) problems.push("message");
  if (!emailLooksValid(draft.replyTo)) problems.push("email");
  return problems;
}

/** A draft with nothing in it is not a message, and the button says so. */
export function isSendable(draft: SupportDraft): boolean {
  return draftProblems(draft).length === 0;
}

export function diagnosticLines(context: SupportContext): string[] {
  return [
    `TabsPack ${context.extensionVersion}`,
    `${context.browser} ${context.browserVersion} on ${context.os}`,
    `Tab groups permission: ${context.tabGroups ? "granted" : "not granted"}`,
    `Recover suspended tabs: ${context.recoverSuspended ? "on" : "off"}`,
    `Open tabs asleep: ${context.unloadRestored ? "on" : "off"}`,
  ];
}

export function composeSupportMessage(draft: SupportDraft, context: SupportContext): ComposedMessage {
  const diagnostics = diagnosticLines(context);
  const parts = [draft.message.trim()];

  if (draft.replyTo.trim() !== "") parts.push(`Reply to: ${draft.replyTo.trim()}`);
  if (draft.includeContext) parts.push(diagnostics.join("\n"));

  return {
    subject: `${SUBJECT_PREFIX} ${cleanSubject(draft.subject)}`,
    // A blank line between blocks, and nothing else added. What the user reads
    // on screen and what leaves are the same string.
    body: `${parts.join("\n\n")}\n`,
    diagnostics,
  };
}

/**
 * A `mailto:` address for the composed message.
 *
 * This was the only route in the first version, and it is now the second of
 * two: `core/relay.ts` sends directly, and this is what Send falls back to
 * when the relay is declined, unreachable, busy or refused, as well as being a
 * button of its own for people who would rather send it themselves. It needs
 * no permission and makes no request. ADR-035, ADR-039.
 *
 * Mail clients and the browsers that hand off to them disagree about how long a
 * `mailto:` may be, and a truncated bug report is worse than none, so a long
 * message is refused here rather than silently cut. The interface offers Copy
 * instead.
 */
export const MAILTO_LIMIT = 1800;

export function mailtoUrl(to: string, message: ComposedMessage): string | null {
  const url = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.body)}`;
  return url.length > MAILTO_LIMIT ? null : url;
}

/*
 * The Devices pane, T-718. A short form asking whether cross-device tabs are
 * worth building, sent by exactly the same route as a support message. It is
 * held to the same rule: the body is the text on screen, composed here, and
 * nothing is added on the way out. The labels are English constants, like
 * `TOPIC_LABELS`, because the message is read by the maintainer in English
 * whatever language the interface shows (ADR-022). The pane shows this exact
 * string as its preview, so preview and body cannot drift apart.
 */

/** The planned price the form asks about. The site's founding page says the same. */
export const DEVICES_PLANNED_PRICE = "$29 a year";

/**
 * The subject's topic. `kindForSubject` in `server/support-worker/worker.js`
 * matches it exactly to count these messages apart, and a unit test ties the
 * two together: change one and the build fails.
 */
export const DEVICES_SUBJECT_LABEL = "Tabs on all my devices";

export type DevicesFrequency = "daily" | "weekly" | "monthly" | "rarely";
export type DevicesPrice = "yes" | "cheaper" | "free";

export interface DevicesDraft {
  /** What happened, in the user's words. Required. */
  scenario: string;
  /** Free text, optional: "Chrome at work, Firefox at home". */
  devices: string;
  frequency: DevicesFrequency;
  price: DevicesPrice;
  replyTo: string;
  includeContext: boolean;
}

export const DEVICE_FIELD_LABELS = {
  scenario: "What happened",
  devices: "Devices and browsers",
  frequency: "How often",
  price: "Price",
  replyTo: "Reply to",
} as const;

export const DEVICE_FREQUENCY_LABELS: Record<DevicesFrequency, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  rarely: "Rarely",
};

export const DEVICE_PRICE_LABELS: Record<DevicesPrice, string> = {
  yes: `Yes at ${DEVICES_PLANNED_PRICE}`,
  cheaper: "Only if cheaper",
  free: "Only if free",
};

/** The same bar as a support message: ten characters of what happened. */
export function isDevicesSendable(draft: DevicesDraft): boolean {
  return draft.scenario.trim().length >= 10;
}

export function composeDevicesMessage(draft: DevicesDraft, context: SupportContext): ComposedMessage {
  const diagnostics = diagnosticLines(context);
  const lines = [`${DEVICE_FIELD_LABELS.scenario}: ${draft.scenario.trim()}`];
  if (draft.devices.trim() !== "") lines.push(`${DEVICE_FIELD_LABELS.devices}: ${draft.devices.trim()}`);
  lines.push(`${DEVICE_FIELD_LABELS.frequency}: ${DEVICE_FREQUENCY_LABELS[draft.frequency]}`);
  lines.push(`${DEVICE_FIELD_LABELS.price}: ${DEVICE_PRICE_LABELS[draft.price]}`);
  if (draft.replyTo.trim() !== "") lines.push(`${DEVICE_FIELD_LABELS.replyTo}: ${draft.replyTo.trim()}`);

  const parts = [lines.join("\n")];
  if (draft.includeContext) parts.push(diagnostics.join("\n"));

  return {
    subject: `TabsPack ${context.extensionVersion}: ${DEVICES_SUBJECT_LABEL}`,
    body: `${parts.join("\n\n")}\n`,
    diagnostics,
  };
}
