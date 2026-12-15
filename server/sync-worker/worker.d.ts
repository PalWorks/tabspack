// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Types for `worker.js`, so the unit suite can import the deployed worker as it
 * is. The worker itself stays plain JavaScript, which is what Cloudflare runs.
 * Only the parts of D1 and R2 the worker calls are described.
 */

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: { changes: number; last_row_id: number };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<D1Result[]>;
  exec(sql: string): Promise<unknown>;
}

export interface R2ObjectLike {
  body: ReadableStream<Uint8Array> | Uint8Array;
  customMetadata?: Record<string, string>;
}

export interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectLike | null>;
  delete(keys: string | string[]): Promise<void>;
}

export interface SyncEnv {
  DB: D1DatabaseLike;
  RECORDS: R2BucketLike;
  RESEND_API_KEY?: string;
  CODE_PEPPER?: string;
  SYNC_MAIL_FROM?: string;
  DEVICE_CAP?: string | number;
  MAX_RECORD_BYTES?: string | number;
  MAX_ACCOUNT_BYTES?: string | number;
  STALE_DAYS?: string | number;
  MAIL_DAILY_CAP?: string | number;
  MAX_COMMAND_BYTES?: string | number;
  INBOX_MAX_PENDING?: string | number;
  COMMAND_TTL_DAYS?: string | number;
  MAX_ACCOUNT_COMMAND_BYTES?: string | number;
  /** Secret: the "TP: System Health" Google Chat webhook. Absent, no alert is sent. */
  HEALTH_WEBHOOK_URL?: string;
  /** Unit suite only: the clock, so expiry is tested without sleeping. */
  NOW?: () => number;
}

export interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

export function purge(env: SyncEnv): Promise<{ devices: number }>;
export const HEALTH_EVERY_MS: number;
export function health(env: SyncEnv, kind: string, detail: string): Promise<boolean>;
export function resetHealth(): void;

declare const worker: {
  fetch(request: Request, env: SyncEnv, ctx: WorkerContext): Promise<Response>;
  scheduled(event: { cron?: string; scheduledTime?: number }, env: SyncEnv, ctx: WorkerContext): Promise<void>;
};

export default worker;
