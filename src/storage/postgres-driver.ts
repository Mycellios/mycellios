import { AsyncLocalStorage } from "node:async_hooks";
import postgres from "postgres";
import { postgresBindMarkers, type SqlDriver, type SqlRow, type SqlStatement, type SqlValue } from "./sql-driver.js";

type Connection = postgres.Sql | postgres.TransactionSql;
const LOCK_NAMESPACE = 1297695564;
const LOCK_KEY = 1;

/**
 * A session-level advisory lock held on its own connection for as long as the lock is
 * held. Closing that connection (or the process) releases it in PostgreSQL itself.
 */
export interface AdvisorySessionLock {
  tryAcquire(): Promise<boolean>;
  /** True only while the acquiring session is still connected and holds the lock. */
  held(): Promise<boolean>;
  release(): Promise<void>;
}

class PostgresSessionLock implements AdvisorySessionLock {
  private session: postgres.Sql | null = null;

  constructor(private readonly url: string, private readonly namespace: number, private readonly key: number) {}

  async tryAcquire(): Promise<boolean> {
    await this.release();
    // Never recycled by idle or lifetime timers: a replaced connection would drop the lock.
    const session = postgres(this.url, {
      max: 1,
      prepare: false,
      connect_timeout: 10,
      max_lifetime: null,
      connection: { application_name: "mycellios-coordinator-leader", statement_timeout: 5000 },
      onnotice: () => undefined,
    });
    try {
      const [row] = await session`SELECT pg_try_advisory_lock(${this.namespace}, ${this.key}) AS acquired`;
      if (row?.acquired === true) {
        this.session = session;
        return true;
      }
    } catch {
      // Unreachable database: stay a follower and retry.
    }
    await session.end({ timeout: 1 }).catch(() => undefined);
    return false;
  }

  async held(): Promise<boolean> {
    const session = this.session;
    if (!session) return false;
    try {
      // A transparent reconnect would be a new backend without the lock; pid binds the check.
      const [row] = await session`SELECT EXISTS (
        SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()
          AND classid = CAST(CAST(${this.namespace} AS BIGINT) AS oid)
          AND objid = CAST(CAST(${this.key} AS BIGINT) AS oid) AND objsubid = 2
      ) AS held`;
      return row?.held === true;
    } catch {
      return false;
    }
  }

  async release(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (!session) return;
    await session`SELECT pg_advisory_unlock(${this.namespace}, ${this.key})`.catch(() => undefined);
    await session.end({ timeout: 2 }).catch(() => undefined);
  }
}

function exactInteger(value: string): number {
  const integer = BigInt(value);
  if (integer > BigInt(Number.MAX_SAFE_INTEGER) || integer < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError("Database integer exceeds the current application's safe number contract");
  }
  return Number(integer);
}

/** Native async transactions on the PostgreSQL database managed by Supabase. */
export class PostgresDriver implements SqlDriver {
  readonly dialect = "postgres" as const;
  private readonly context = new AsyncLocalStorage<postgres.TransactionSql>();
  private readonly sql: postgres.Sql;
  private closed = false;

  constructor(private readonly url: string, readonly schema = "mycellios") {
    if (!/^[a-z_][a-z_0-9]*$/.test(schema)) throw new Error("Invalid application database schema");
    let parsed: URL;
    try { parsed = new URL(url); }
    catch { throw new Error("Invalid PostgreSQL connection configuration"); }
    if (!["postgres:", "postgresql:"].includes(parsed.protocol)) throw new Error("PostgreSQL URL required");
    this.sql = postgres(url, {
      max: 8,
      prepare: false,
      connect_timeout: 10,
      idle_timeout: 20,
      connection: {
        application_name: "mycellios-coordinator", extra_float_digits: 3,
        search_path: '"' + schema + '",pg_catalog',
        statement_timeout: 15000,
        idle_in_transaction_session_timeout: 30000,
      },
      types: {
        bigint: postgres.BigInt,
        // SUM(bigint) is numeric in PostgreSQL. Retain exact integers through
        // protocol parsing; reject overflow in the awaited query, never a socket callback.
        exactNumeric: { to: 1700, from: [1700], serialize: String, parse: (value: string) => /^-?\d+$/.test(value) ? BigInt(value) : Number(value) },
      },
      onnotice: () => undefined,
    });
  }

  private connection(): Connection {
    if (this.closed) throw new Error("Database is closed");
    return this.context.getStore() ?? this.sql;
  }

  private async execute(query: string, values: SqlValue[]) {
    // Node SQLite rejects undefined/nonfinite values; do not silently coerce them.
    for (const value of values) {
      if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new Error("Invalid SQL parameter");
    }
    let statement = query;
    if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(statement)) {
      if (/\bON\s+CONFLICT\b/i.test(statement)) throw new Error("Ambiguous INSERT conflict policy");
      statement = statement.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, "INSERT INTO").replace(/;\s*$/, "") + " ON CONFLICT DO NOTHING";
    }
    if (/^\s*PRAGMA\b/i.test(statement) || /\bINSERT\s+OR\s+REPLACE\b/i.test(statement)) {
      throw new Error("SQLite-only SQL cannot execute in server PostgreSQL mode");
    }
    // Decimal strings bind to the column's native BIGINT without rounding.
    const parameters = values.map((value) => typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? Buffer.from(value) : value);
    const rows = await this.connection().unsafe(postgresBindMarkers(statement, parameters.length), parameters);
    for (const row of rows) {
      for (const [name, value] of Object.entries(row)) {
        if (typeof value === "bigint") row[name] = exactInteger(String(value));
        else if (typeof value === "number" && !Number.isFinite(value)) throw new RangeError("Non-finite database number");
      }
    }
    return rows;
  }

  async exec(query: string): Promise<void> {
    await this.connection().unsafe(query).simple();
  }

  prepare(query: string): SqlStatement {
    return {
      get: async (...values) => (await this.execute(query, values))[0] as SqlRow | undefined,
      all: async (...values) => Array.from(await this.execute(query, values)) as SqlRow[],
      run: async (...values) => ({ changes: (await this.execute(query, values)).count }),
    };
  }

  async transaction<T>(operation: () => T | Promise<T>): Promise<T> {
    const existing = this.context.getStore();
    if (existing) {
      // A savepoint prevents a caught nested SQL error from poisoning its parent.
      return await existing.savepoint(async (savepoint) => await this.context.run(savepoint, operation)) as T;
    }
    const result = await this.sql.begin(async (transaction) => {
      // Preserve SQLite BEGIN IMMEDIATE's serialization for multi-statement writes.
      // This lock is shared across coordinator instances, not a process-local mutex.
      await transaction`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE},${LOCK_KEY})`;
      return await this.context.run(transaction, operation);
    });
    return result as T;
  }

  /** A dedicated session lock; `namespace` must differ from the transaction lock's. */
  sessionAdvisoryLock(namespace: number, key: number): AdvisorySessionLock {
    if (namespace === LOCK_NAMESPACE) throw new Error("Session lock namespace collides with the transaction lock");
    if (![namespace, key].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff)) {
      throw new Error("Invalid advisory lock key");
    }
    return new PostgresSessionLock(this.url, namespace, key);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.sql.end({ timeout: 5 });
  }
}
