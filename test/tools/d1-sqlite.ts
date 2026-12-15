// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Cloudflare D1 and R2, as far as the sync worker uses them, in node. T-719.
 *
 * D1 is SQLite, so the fake is real SQLite (`node:sqlite`) loaded with the
 * worker's own migration: a query the worker gets wrong fails here the way it
 * would fail on D1, which a hand written fake of the tables could not promise.
 * The shape copied is D1's: `prepare().bind().first()/all()/run()`, `batch()`
 * as one transaction, `exec()`. Binding `undefined` throws, as D1 does.
 *
 * `node:sqlite` is passed in rather than imported, because node 20 has no such
 * module and the suite must still load there and skip.
 *
 * R2 is a map of bytes with switches to make a put or a delete fail.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1Result,
  R2BucketLike,
  R2ObjectLike,
} from "../../server/sync-worker/worker.js";

export type DatabaseSyncClass = typeof DatabaseSync;

const MIGRATIONS = path.resolve("server", "sync-worker", "migrations");

type Value = string | number | bigint | null | Uint8Array;

export class D1Sqlite implements D1DatabaseLike {
  readonly db: DatabaseSync;

  constructor(Database: DatabaseSyncClass, migrations = MIGRATIONS) {
    this.db = new Database(":memory:");
    // Every migration in order, as `wrangler d1 migrations apply` runs them.
    for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
      this.db.exec(readFileSync(path.join(migrations, file), "utf8"));
    }
  }

  prepare(sql: string): D1PreparedStatementLike {
    return new Statement(this.db, sql, []);
  }

  async batch(statements: D1PreparedStatementLike[]): Promise<D1Result[]> {
    this.db.exec("BEGIN");
    try {
      const results = statements.map((statement) => (statement as Statement).runSync());
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(sql: string): Promise<{ count: number }> {
    this.db.exec(sql);
    return { count: 1 };
  }

  /** Test-side reads, bypassing the worker. */
  rows<T = Record<string, unknown>>(sql: string, ...values: Value[]): T[] {
    return this.db.prepare(sql).all(...values) as T[];
  }
}

class Statement implements D1PreparedStatementLike {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly values: Value[],
  ) {}

  bind(...values: unknown[]): D1PreparedStatementLike {
    for (const value of values) {
      if (value === undefined) throw new Error(`D1_TYPE_ERROR: undefined bound in ${this.sql}`);
    }
    return new Statement(this.db, this.sql, values as Value[]);
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.values) as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    if (column === undefined) return { ...row } as T;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: ${column}`);
    return (row[column] ?? null) as T | null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const results = this.db.prepare(this.sql).all(...this.values) as Record<string, unknown>[];
    return { results: results.map((row) => ({ ...row }) as T), success: true, meta: { changes: 0, last_row_id: 0 } };
  }

  async run(): Promise<D1Result> {
    return this.runSync();
  }

  runSync(): D1Result {
    const done = this.db.prepare(this.sql).run(...this.values);
    return {
      results: [],
      success: true,
      meta: { changes: Number(done.changes), last_row_id: Number(done.lastInsertRowid) },
    };
  }
}

export class FakeR2 implements R2BucketLike {
  objects = new Map<string, { bytes: Uint8Array; customMetadata: Record<string, string> }>();
  failPut = false;
  failDelete = false;

  async put(
    key: string,
    value: Uint8Array,
    options?: { customMetadata?: Record<string, string> },
  ): Promise<unknown> {
    if (this.failPut) throw new Error("r2 put failed");
    this.objects.set(key, { bytes: new Uint8Array(value), customMetadata: { ...(options?.customMetadata ?? {}) } });
    return { key };
  }

  async get(key: string): Promise<R2ObjectLike | null> {
    const object = this.objects.get(key);
    if (object === undefined) return null;
    return { body: new Uint8Array(object.bytes), customMetadata: { ...object.customMetadata } };
  }

  async delete(keys: string | string[]): Promise<void> {
    if (this.failDelete) throw new Error("r2 delete failed");
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}
