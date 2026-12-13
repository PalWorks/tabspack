// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Types for `worker.js`, so the unit suite can import the deployed worker as it
 * is. The worker itself stays plain JavaScript, which is what Cloudflare runs.
 */

export interface WorkerEnv {
  RESEND_API_KEY?: string;
  BURST?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  COUNTERS?: KvLike;
  FEEDBACK_LOG?: KvLike;
}

export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

export const GO_EVENTS: Record<string, { kind: string; page: string }>;
export const GO_SOURCES: string[];
export function goTarget(event: string, src: string, verified: boolean): { kind: string; location: string } | null;
export function kindForSubject(subject: string): "sync-interest" | "support";

declare const worker: {
  fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response>;
};

export default worker;
