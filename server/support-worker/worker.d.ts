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

declare const worker: {
  fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response>;
};

export default worker;
