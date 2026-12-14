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

declare const worker: {
  fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response>;
};

export default worker;
