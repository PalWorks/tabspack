// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Just enough of an extension's globals for a `src/ui/shared` module to load in
 * node: the polyfill refuses to load without a runtime id. Import it first;
 * messages come back as their key, so a test can tell which one was used.
 */
const runtime = { id: "test-extension" };
const fake = { runtime, i18n: { getMessage: (key: string) => key } };
const scope = globalThis as unknown as Record<string, unknown>;
scope["chrome"] ??= fake;
scope["browser"] ??= fake;
export {};
