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
  EVENTS_BURST?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  POSTHOG_PROJECT_TOKEN?: string;
  GA4_API_SECRET?: string;
  GA4_MEASUREMENT_ID?: string;
  /** T-729: the shared `palworks-feedback` D1 database. */
  FEEDBACK_DB?: D1DatabaseLike;
  /** T-729: Google Chat incoming webhook for short notices. The URL is the credential. */
  GCHAT_WEBHOOK_URL?: string;
  /** Secret: the "TP: System Health" Google Chat webhook. Absent, no alert is sent. */
  HEALTH_WEBHOOK_URL?: string;
}

export const HEALTH_EVERY_MS: number;
export function dailyPurge(env: WorkerEnv, now?: number): Promise<boolean>;
export function purgeFeedback(env: WorkerEnv, now?: number): Promise<void>;
export function readCapped(request: Request, max: number): Promise<Uint8Array | null>;
export function health(env: WorkerEnv, kind: string, detail: string, now?: number): Promise<boolean>;
export function resetHealth(): void;

export type { D1DatabaseLike } from "../sync-worker/worker.js";
import type { D1DatabaseLike } from "../sync-worker/worker.js";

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

export type SniffedMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "video/mp4" | "video/webm";
export const MAX_SUBJECT: number;
export const MIN_BODY: number;
export const SUBJECT_PREFIX: string;
export const MAX_REQUEST_BYTES: number;
export const ATTACHMENT_LIMITS: { maxFiles: number; imageBytes: number; videoBytes: number; totalBytes: number };
export const ATTACHMENT_EXTENSIONS: Record<SniffedMime, string>;
export const PNG_DROPPED_CHUNKS: string[];
export function mailSubject(raw: unknown): { subject: string; topic: string };
export function sniff(head: Uint8Array): SniffedMime | null;
export function fromBase64(data: string): Uint8Array;
export function toBase64(bytes: Uint8Array): string;
export function inspectAttachments(
  list: unknown,
): { ok: true; files: { mime: SniffedMime; data: string }[] } | { ok: false; status: number; reason: string };
export function finishAttachments(files: { mime: SniffedMime; data: string }[]): { filename: string; content: string }[] | null;
export function stripJpeg(bytes: Uint8Array): Uint8Array | null;
export function stripPng(bytes: Uint8Array): Uint8Array | null;

export interface CheckedBatch {
  id: string;
  ver: string;
  browser: string;
  locale: string;
  events: { name: string; props: Record<string, string> }[];
}
export const EVENT_SCHEMA: Record<string, Record<string, string[]>>;
export const EVENT_LIMITS: { maxBytes: number; maxEvents: number };
export const BATCH_KEYS: string[];
export const BROWSERS: string[];
export const POSTHOG_ENDPOINT: string;
export const GA4_ENDPOINT: string;
export function validateBatch(payload: unknown): { ok: true; batch: CheckedBatch } | { ok: false; reason: string };
export function posthogBody(batch: CheckedBatch, token: string, now?: Date): { api_key: string; batch: Record<string, unknown>[] };
export function ga4Bodies(batch: CheckedBatch): { client_id: string; non_personalized_ads: boolean; events: { name: string; params: Record<string, unknown> }[] }[];

export interface UninstallContext {
  v: string;
  b: string;
  l: string;
  d: string;
  a: string;
  s: string;
  c: string;
}
export interface UninstallEntry {
  reason: string;
  comment: string;
  email: string;
  ctx: UninstallContext;
}
export const UNINSTALL_REASONS: Record<string, string>;
export const DAY_BUCKETS: string[];
export const USE_BUCKETS: string[];
export const FEEDBACK_LIMITS: {
  maxBytes: number;
  comment: number;
  chatChars: number;
  chatPerDay: number;
  mailPerDay: number;
  rowsPerDay: number;
  keepDays: number;
  chatTimeoutMs: number;
  mailTimeoutMs: number;
};
export function isChatWebhook(value: unknown): value is string;
export function chatUrl(webhook: string, threadKey: string): string;
export function checkContext(raw: unknown): UninstallContext;
export function checkUninstall(payload: unknown): { ok: true; value: UninstallEntry } | { ok: false; reason: string };
export function routeNotice(notice?: { text?: string; attachments?: number }): "chat" | "email";
export function chatSafe(text: string): string;
export function chatLine(entry: UninstallEntry): string;
export function uninstallEvent(
  name: string,
  ctx: UninstallContext,
  extra: Record<string, unknown>,
  token: string,
  now?: Date,
): { api_key: string; batch: { event: string; distinct_id: string; timestamp: string; properties: Record<string, unknown> }[] };

declare const worker: {
  scheduled(event: { cron?: string; scheduledTime?: number }, env: WorkerEnv, ctx: WorkerContext): Promise<void>;
  fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response>;
};

export default worker;
