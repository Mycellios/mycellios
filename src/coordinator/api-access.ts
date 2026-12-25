import { DIRECT_MUSE } from "../contracts/managed-provider.js";
import { profiles } from "../contracts/standalone-gguf.js";
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { parseOperatorQuotaModels } from "../core/operator-quota-config.js";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { ChatCompletionRequest } from "../contracts/types.js";
import { newId } from "../core/ids.js";
import { estimateInputTokens } from "../core/request.js";
import type { AuthenticatedNetworkUser } from "./supabase-auth.js";
import type { MeshDatabase } from "../storage/database.js";

export const API_KEY_PREFIX = "myc_live_";
/** Longest a request can stay admitted: the 1 h maximum deadline plus capacity waits, with margin. */
export const LIVE_USAGE_WINDOW_MS = 2 * 60 * 60_000;

export interface ApiAccessLimits {
  starterTokens: number;
  requestsPerMinute: number;
  maxConcurrent: number;
  maxActiveKeys: number;
}

const accountLimitFileSchema = z.object({
  schema: z.literal("mycellios-api-account-limits/1"),
  accounts: z.record(z.string().uuid(), z.object({
    maxConcurrent: z.number().int().min(1).max(64).optional(),
    requestsPerMinute: z.number().int().min(1).max(6_000).optional(),
    /** Audit: who approved the override, when and why. */
    approvedBy: z.string().min(1).max(200),
    approvedAt: z.string().datetime(),
    reason: z.string().min(1).max(500),
  }).strict()),
}).strict();

/**
 * Reads operator-approved account overrides from a JSON file, re-checked at
 * most every 10 s. A missing file means no overrides; an invalid file keeps
 * the last valid overrides so a bad edit cannot silently lower limits.
 */
export function fileAccountLimitOverrides(path: string, now = () => Date.now()): () => ApiAccountLimitOverrides {
  let cached: ApiAccountLimitOverrides = {};
  let checkedAt = -Infinity;
  let modifiedAt = -1;
  return () => {
    if (now() - checkedAt < 10_000) return cached;
    checkedAt = now();
    try {
      const stat = statSync(path);
      if (stat.mtimeMs === modifiedAt) return cached;
      const parsed = accountLimitFileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      cached = Object.fromEntries(Object.entries(parsed.accounts).map(([userId, entry]) => [userId, {
        ...(entry.maxConcurrent ? { maxConcurrent: entry.maxConcurrent } : {}),
        ...(entry.requestsPerMinute ? { requestsPerMinute: entry.requestsPerMinute } : {}),
      }]));
      modifiedAt = stat.mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") { cached = {}; modifiedAt = -1; }
    }
    return cached;
  };
}

/** Operator-approved per-account overrides of the shared request limits. */
export type ApiAccountLimitOverrides = Readonly<Record<string, Readonly<Partial<Pick<ApiAccessLimits, "maxConcurrent" | "requestsPerMinute">>>>>;

export interface ApiAccount {
  userId: string;
  tokenBalance: number;
  usdMicros: number;
  lifetimeInputTokens: number;
  lifetimeOutputTokens: number;
  requestCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ApiKeyRecord {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface ApiKeyCreation extends ApiKeyRecord {
  secret: string;
}

export type ApiRequestPrincipal =
  | { kind: "system" }
  | {
      kind: "user";
      userId: string;
      email: string | null;
      emailVerified?: boolean;
      role: AuthenticatedNetworkUser["role"];
    }
  | ApiKeyPrincipal;

export interface ApiKeyPrincipal {
  kind: "api_key";
  userId: string;
  apiKeyId: string;
}

export interface ApiUsageReservation {
  id: string;
  userId: string;
  reservedTokens: number;
  remainingTokens: number;
  rateLimit: {
    limit: number;
    remaining: number;
    resetAt: number;
  };
}

export interface ApiUsageRecord {
  id: string;
  apiKeyId: string | null;
  jobId: string | null;
  sessionId: string | null;
  model: string;
  reservedTokens: number;
  inputTokens: number;
  outputTokens: number;
  status: "pending" | "completed" | "failed";
  errorCode: string | null;
  createdAt: number;
  completedAt: number | null;
}

interface ApiAccountRow {
  user_id: string;
  token_balance: number;
  usd_micros: number;
  lifetime_input_tokens: number;
  lifetime_output_tokens: number;
  request_count: number;
  created_at: number;
  updated_at: number;
}

interface ApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  secret_hash: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

interface ApiUsageRow {
  id: string;
  user_id: string;
  api_key_id: string | null;
  job_id: string | null;
  session_id: string | null;
  model: string;
  reserved_tokens: number;
  input_tokens: number;
  output_tokens: number;
  status: "pending" | "completed" | "failed";
  error_code: string | null;
  created_at: number;
  completed_at: number | null;
}

export class ApiAccessError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiAccessError";
  }
}

export class ApiAccessManager {
  constructor(
    private readonly database: MeshDatabase,
    readonly limits: ApiAccessLimits,
    private readonly operatorQuotaModels: Readonly<Record<string, readonly string[]>> = parseOperatorQuotaModels(process.env.MYCELLIOS_API_OPERATOR_QUOTA_MODELS_JSON),
    private readonly contributionFundingEnabled = false,
    private readonly accountOverrides: () => ApiAccountLimitOverrides = () => ({}),
  ) {}

  /** Effective limits for one account; overrides may only raise shared limits. */
  limitsFor(userId: string): Pick<ApiAccessLimits, "maxConcurrent" | "requestsPerMinute"> {
    const override = this.accountOverrides()[userId] ?? {};
    return {
      maxConcurrent: Math.max(this.limits.maxConcurrent, override.maxConcurrent ?? 0),
      requestsPerMinute: Math.max(this.limits.requestsPerMinute, override.requestsPerMinute ?? 0),
    };
  }

  async getOrCreateAccount(userId: string): Promise<ApiAccount> {
    // Every authenticated request lands here. An existing account is a plain read:
    // taking the serialized write transaction for it queued reads behind all writers.
    const known = await this.accountRow(userId);
    if (known) return accountFromRow(known);
    return (await this.database.transaction(async () => {
      const existing = (await this.accountRow(userId));
      if (existing) return accountFromRow(existing);
      const now = Date.now();
      (await this.database.raw.prepare(
        `INSERT INTO api_accounts(
           user_id, token_balance, usd_micros, lifetime_input_tokens,
           lifetime_output_tokens, request_count, created_at, updated_at
         ) VALUES (?, ?, 0, 0, 0, 0, ?, ?)`,
      ).run(userId, userId.startsWith("dev:") ? 0 : this.limits.starterTokens, now, now));
      return accountFromRow((await this.accountRow(userId))!);
    }));
  }

  async listKeys(userId: string): Promise<ApiKeyRecord[]> {
    (await this.getOrCreateAccount(userId));
    const rows = (await this.database.raw.prepare(
      `SELECT id, user_id, name, prefix, secret_hash, created_at, last_used_at, revoked_at
       FROM api_keys
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC`,
    ).all(userId)) as unknown as ApiKeyRow[];
    return rows.map(keyFromRow);
  }

  async createKey(userId: string, name: string): Promise<ApiKeyCreation> {
    if (userId.startsWith("dev:")) throw new ApiAccessError("dev_free_only", "Dev accounts cannot create API keys.", 403);
    return (await this.database.transaction(async () => {
      (await this.getOrCreateAccount(userId));
      const active = (await this.database.raw.prepare(
        "SELECT COUNT(*) AS count FROM api_keys WHERE user_id = ? AND revoked_at IS NULL",
      ).get(userId)) as { count: number };
      if (Number(active.count) >= this.limits.maxActiveKeys) {
        throw new ApiAccessError(
          "api_key_limit_reached",
          `An account can have at most ${this.limits.maxActiveKeys} active API keys.`,
          409,
        );
      }
      const id = newId("key");
      const prefix = randomBytes(8).toString("base64url").slice(0, 10);
      const secret = randomBytes(32).toString("base64url");
      const token = `${API_KEY_PREFIX}${prefix}_${secret}`;
      const now = Date.now();
      (await this.database.raw.prepare(
        `INSERT INTO api_keys(
           id, user_id, name, prefix, secret_hash, created_at, last_used_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
      ).run(id, userId, name, prefix, hashApiKey(token), now));
      return {
        id,
        userId,
        name,
        prefix,
        createdAt: now,
        lastUsedAt: null,
        revokedAt: null,
        secret: token,
      };
    }));
  }

  async revokeKey(userId: string, keyId: string): Promise<boolean> {
    const result = (await this.database.raw.prepare(
      `UPDATE api_keys
       SET revoked_at = ?
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
    ).run(Date.now(), keyId, userId));
    return Number(result.changes) === 1;
  }

  async authenticateKey(token: string): Promise<ApiKeyPrincipal | null> {
    const match = /^myc_live_([A-Za-z0-9_-]{10})_[A-Za-z0-9_-]{43}$/.exec(token);
    if (!match) return null;
    const row = (await this.database.raw.prepare(
      `SELECT id, user_id, name, prefix, secret_hash, created_at, last_used_at, revoked_at
       FROM api_keys
       WHERE prefix = ? AND revoked_at IS NULL
       LIMIT 1`,
    ).get(match[1]!)) as ApiKeyRow | undefined;
    if (!row || row.user_id.startsWith("dev:") || !verifyApiKeyHash(token, row.secret_hash)) return null;
    if (!row.secret_hash.startsWith("scrypt$")) {
      (await this.database.raw.prepare("UPDATE api_keys SET secret_hash = ? WHERE id = ? AND secret_hash = ?")
        .run(hashApiKey(token), row.id, row.secret_hash));
    }
    (await this.getOrCreateAccount(row.user_id));
    return { kind: "api_key", userId: row.user_id, apiKeyId: row.id };
  }

  async beginUsage(
    userId: string,
    apiKeyId: string | null,
    request: ChatCompletionRequest,
    contributionFunded = false,
    managedProvider?: string,
  ): Promise<ApiUsageReservation> {
    if (contributionFunded && !this.contributionFundingEnabled)
      throw new ApiAccessError("unsupported_funding_mode", "Contribution funding is unavailable.", 503);
    (await this.finalizeLeakedUsage(userId));
    return (await this.database.transaction(async () => {
      const account = (await this.getOrCreateAccount(userId));
      const now = Date.now();
      const limits = this.limitsFor(userId);
      const windowStart = now - 60_000;
      const recentRows = (await this.database.raw.prepare(
        `SELECT created_at
         FROM api_usage
         WHERE user_id = ? AND created_at >= ?
         ORDER BY created_at ASC`,
      ).all(userId, windowStart)) as unknown as Array<{ created_at: number }>;
      if (recentRows.length >= limits.requestsPerMinute) {
        const resetAt = Number(recentRows[0]!.created_at) + 60_000;
        throw new ApiAccessError(
          "rate_limit_exceeded",
          "The account request limit has been reached. Retry after the current minute window.",
          429,
          Math.max(1, Math.ceil((resetAt - now) / 1_000)),
        );
      }
      // Only reservations that can still be running hold a concurrency slot. A
      // pending row whose job already ended, or older than any request can
      // live, is a leaked reservation; counting it would block the account
      // permanently once leaks reach its limit.
      // Only a trusted, zero-price Muse quote can use the dedicated GPU pool.
      // Leave room for four waiters per account without filling all 48 node reservations.
      const muse = contributionFunded && managedProvider === "direct-free" && request.model === DIRECT_MUSE;
      if (request.model === DIRECT_MUSE && !muse)
        throw new ApiAccessError("unsupported_funding_mode", "Use the managed free Muse route.", 400);
      const maxConcurrent = muse ? profiles.muse.slots + 4 : limits.maxConcurrent;
      const pending = (await this.database.raw.prepare(
        `SELECT COUNT(*) AS count FROM api_usage u
         WHERE u.user_id = ? AND u.status = 'pending' AND u.created_at >= ?
           AND u.model ${muse ? '=' : '<>'} ?
           AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = u.job_id
             AND j.status IN ('completed', 'failed', 'cancelled', 'expired'))`,
      ).get(userId, now - LIVE_USAGE_WINDOW_MS, DIRECT_MUSE)) as { count: number };
      if (Number(pending.count) >= maxConcurrent) {
        throw new ApiAccessError(
          "concurrency_limit_exceeded",
          `The account can run at most ${maxConcurrent} concurrent requests.`,
          429,
          1,
        );
      }
      const operatorFunded = apiKeyId !== null
        && Object.hasOwn(this.operatorQuotaModels, apiKeyId)
        && this.operatorQuotaModels[apiKeyId]!.includes(request.model);
      const reservedTokens = operatorFunded || contributionFunded ? 0 : estimateInputTokens(request) + (request.max_tokens ?? 256);
      if (account.tokenBalance < reservedTokens) {
        throw new ApiAccessError(
          "insufficient_token_balance",
          `This request needs up to ${reservedTokens} tokens but the account has ${account.tokenBalance}.`,
          402,
        );
      }
      const id = newId("use");
      (await this.database.raw.prepare(
        `INSERT INTO api_usage(
           id, user_id, api_key_id, job_id, session_id, model, reserved_tokens,
           input_tokens, output_tokens, status, error_code, created_at, completed_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, 0, 0, 'pending', NULL, ?, NULL)`,
      ).run(
        id,
        userId,
        apiKeyId,
        request.session_id ?? null,
        request.model,
        reservedTokens,
        now,
      ));
      if (contributionFunded) await this.database.raw.prepare("INSERT INTO api_contribution_funded_usage(usage_id) VALUES (?)").run(id);
      if (operatorFunded) {
        (await this.database.raw.prepare("INSERT INTO api_operator_funded_usage(usage_id) VALUES (?)").run(id));
      }
      (await this.database.raw.prepare(
        "UPDATE api_accounts SET token_balance = token_balance - ?, updated_at = ? WHERE user_id = ?",
      ).run(reservedTokens, now, userId));
      if (apiKeyId) {
        (await this.database.raw.prepare(
          "UPDATE api_keys SET last_used_at = ? WHERE id = ? AND user_id = ?",
        ).run(now, apiKeyId, userId));
      }
      return {
        id,
        userId,
        reservedTokens,
        remainingTokens: account.tokenBalance - reservedTokens,
        rateLimit: {
          limit: limits.requestsPerMinute,
          remaining: Math.max(0, limits.requestsPerMinute - recentRows.length - 1),
          resetAt: recentRows.length === 0 ? now + 60_000 : Number(recentRows[0]!.created_at) + 60_000,
        },
      };
    }));
  }

  async attachJob(usageId: string, jobId: string, sessionId: string): Promise<void> {
    (await this.database.raw.prepare(
      `UPDATE api_usage
       SET job_id = ?, session_id = ?
       WHERE id = ? AND status = 'pending'`,
    ).run(jobId, sessionId, usageId));
  }

  async completeUsage(usageId: string, inputTokens: number, outputTokens: number): Promise<ApiAccount | null> {
    return (await this.database.transaction(async () => {
      const usage = (await this.usageRow(usageId));
      if (!usage || usage.status !== "pending") return null;
      const now = Date.now();
      const operatorFunded = (await this.database.raw.prepare(
        "SELECT 1 FROM api_operator_funded_usage WHERE usage_id = ?",
      ).get(usageId)) !== undefined;
      const contributionFunded = this.contributionFundingEnabled && (await this.database.raw.prepare("SELECT 1 FROM api_contribution_funded_usage WHERE usage_id=?").get(usageId)) !== undefined;
      const actualTokens = operatorFunded || contributionFunded ? 0 : Math.max(0, inputTokens) + Math.max(0, outputTokens);
      const refund = Math.max(0, usage.reserved_tokens - actualTokens);
      const additionalCharge = Math.max(0, actualTokens - usage.reserved_tokens);
      (await this.database.raw.prepare(
        `UPDATE api_accounts
         SET token_balance = ${this.database.raw.dialect === "postgres" ? "GREATEST" : "MAX"}(0, token_balance + ? - ?),
             lifetime_input_tokens = lifetime_input_tokens + ?,
             lifetime_output_tokens = lifetime_output_tokens + ?,
             request_count = request_count + 1,
             updated_at = ?
         WHERE user_id = ?`,
      ).run(refund, additionalCharge, inputTokens, outputTokens, now, usage.user_id));
      (await this.database.raw.prepare(
        `UPDATE api_usage
         SET input_tokens = ?, output_tokens = ?, status = 'completed',
             error_code = NULL, completed_at = ?
         WHERE id = ?`,
      ).run(inputTokens, outputTokens, now, usageId));
      return accountFromRow((await this.accountRow(usage.user_id))!);
    }));
  }

  async failUsage(usageId: string, errorCode: string): Promise<ApiAccount | null> {
    return (await this.database.transaction(async () => {
      const usage = (await this.usageRow(usageId));
      if (!usage || usage.status !== "pending") return null;
      const now = Date.now();
      (await this.database.raw.prepare(
        `UPDATE api_accounts
         SET token_balance = token_balance + ?, updated_at = ?
         WHERE user_id = ?`,
      ).run(usage.reserved_tokens, now, usage.user_id));
      (await this.database.raw.prepare(
        `UPDATE api_usage
         SET status = 'failed', error_code = ?, completed_at = ?
         WHERE id = ?`,
      ).run(errorCode.slice(0, 120), now, usageId));
      return accountFromRow((await this.accountRow(usage.user_id))!);
    }));
  }

  /**
   * Closes an account's token-funded reservations that outlived any request
   * (LIVE_USAGE_WINDOW_MS) without being finalized, e.g. after a settlement
   * error between job completion and completeUsage. A completed job is billed
   * from its recorded token counts, exactly as the request path would; any
   * other outcome (failed, cancelled, expired or never attached) refunds the
   * reservation. Contribution-funded and managed rows keep their own
   * credit-hold recovery and are never touched here; live jobs are left alone.
   */
  async finalizeLeakedUsage(userId: string, now = Date.now()): Promise<number> {
    const rows = (await this.database.raw.prepare(
      `SELECT u.id, j.status AS job_status, j.input_tokens, j.output_tokens
       FROM api_usage u LEFT JOIN jobs j ON j.id = u.job_id
       WHERE u.user_id = ? AND u.status = 'pending' AND u.created_at < ?
         ${this.contributionFundingEnabled ? "AND NOT EXISTS (SELECT 1 FROM api_contribution_funded_usage f WHERE f.usage_id = u.id)" : ""}
         AND (j.id IS NULL OR j.status IN ('completed', 'failed', 'cancelled', 'expired'))
       ORDER BY u.created_at ASC
       LIMIT 50`,
    ).all(userId, now - LIVE_USAGE_WINDOW_MS)) as unknown as Array<{
      id: string; job_status: string | null; input_tokens: number | null; output_tokens: number | null;
    }>;
    for (const row of rows) {
      if (row.job_status === "completed") {
        (await this.completeUsage(row.id, Number(row.input_tokens ?? 0), Number(row.output_tokens ?? 0)));
      } else {
        (await this.failUsage(row.id, row.job_status ? `usage_finalization_lost_${row.job_status}` : "usage_finalization_lost"));
      }
    }
    return rows.length;
  }

  /** Startup-only settlement after job recovery; never refunds or changes limits. */
  async reconcileRestartedZeroTokenUsage(): Promise<number> {
    const result = await this.database.raw.prepare(
      `UPDATE api_usage SET status = 'failed', error_code = 'coordinator_restarted', completed_at = ?
       WHERE status = 'pending' AND reserved_tokens = 0 AND job_id IN (
         SELECT id FROM jobs WHERE status = 'failed' AND failure_code = 'coordinator_restarted'
         AND input_tokens = 0 AND output_tokens = 0
       )`,
    ).run(Date.now());
    return Number(result.changes);
  }

  async listUsage(userId: string, limit = 25): Promise<ApiUsageRecord[]> {
    const rows = (await this.database.raw.prepare(
      `SELECT id, user_id, api_key_id, job_id, session_id, model, reserved_tokens,
              input_tokens, output_tokens, status, error_code, created_at, completed_at
       FROM api_usage
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    ).all(userId, Math.max(1, Math.min(100, limit)))) as unknown as ApiUsageRow[];
    return rows.map(usageFromRow);
  }

  async userOwnsJob(userId: string, jobId: string): Promise<boolean> {
    const row = (await this.database.raw.prepare(
      "SELECT 1 AS found FROM api_usage WHERE user_id = ? AND job_id = ? LIMIT 1",
    ).get(userId, jobId)) as { found: number } | undefined;
    return row?.found === 1;
  }

  async userOwnsSession(userId: string, sessionId: string): Promise<boolean> {
    const row = (await this.database.raw.prepare(
      `SELECT 1 AS found FROM api_usage WHERE user_id = ? AND session_id = ?
       AND NOT EXISTS (SELECT 1 FROM api_usage WHERE session_id = ? AND user_id <> ?)
       LIMIT 1`,
    ).get(userId, sessionId, sessionId, userId)) as { found: number } | undefined;
    return row?.found === 1;
  }

  /** Recheck immediately before dispatch because capacity waits can admit other callers. */
  async assertSessionAccess(userId: string | null, sessionId?: string): Promise<void> {
    if (!sessionId) return;
    const foreignUsage = (await this.database.raw.prepare(
      `SELECT 1 FROM api_usage WHERE session_id = ?
       AND (CAST(? AS TEXT) IS NULL OR user_id <> ?) LIMIT 1`,
    ).get(sessionId, userId, userId));
    const unownedConversation = userId !== null && !(await this.userOwnsSession(userId, sessionId))
      && (await this.database.raw.prepare(
        "SELECT 1 FROM inference_conversations WHERE session_id = ? LIMIT 1",
      ).get(sessionId));
    if (foreignUsage || unownedConversation) {
      throw new ApiAccessError("session_not_found", "The requested session was not found", 404);
    }
  }

  async grantTokens(userId: string, amount: number): Promise<ApiAccount> {
    return (await this.database.transaction(async () => {
      (await this.getOrCreateAccount(userId));
      (await this.database.raw.prepare(
        `UPDATE api_accounts
         SET token_balance = token_balance + ?, updated_at = ?
         WHERE user_id = ?`,
      ).run(amount, Date.now(), userId));
      return accountFromRow((await this.accountRow(userId))!);
    }));
  }

  private async accountRow(userId: string): Promise<ApiAccountRow | undefined> {
    return (await this.database.raw.prepare(
      `SELECT user_id, token_balance, usd_micros, lifetime_input_tokens,
              lifetime_output_tokens, request_count, created_at, updated_at
       FROM api_accounts WHERE user_id = ?`,
    ).get(userId)) as ApiAccountRow | undefined;
  }

  private async usageRow(usageId: string): Promise<ApiUsageRow | undefined> {
    return (await this.database.raw.prepare(
      `SELECT id, user_id, api_key_id, job_id, session_id, model, reserved_tokens,
              input_tokens, output_tokens, status, error_code, created_at, completed_at
       FROM api_usage WHERE id = ?`,
    ).get(usageId)) as ApiUsageRow | undefined;
  }
}

export function apiAccountJson(account: ApiAccount, limits: ApiAccessLimits): Record<string, unknown> {
  return {
    user_id: account.userId,
    token_balance: account.tokenBalance,
    usd_balance: (account.usdMicros / 1_000_000).toFixed(2),
    lifetime_input_tokens: account.lifetimeInputTokens,
    lifetime_output_tokens: account.lifetimeOutputTokens,
    request_count: account.requestCount,
    limits: {
      requests_per_minute: limits.requestsPerMinute,
      max_concurrent: limits.maxConcurrent,
      max_active_keys: limits.maxActiveKeys,
    },
    created_at: new Date(account.createdAt).toISOString(),
    updated_at: new Date(account.updatedAt).toISOString(),
  };
}

export function apiKeyJson(key: ApiKeyRecord): Record<string, unknown> {
  return {
    id: key.id,
    name: key.name,
    prefix: `${API_KEY_PREFIX}${key.prefix}`,
    created_at: new Date(key.createdAt).toISOString(),
    last_used_at: key.lastUsedAt === null ? null : new Date(key.lastUsedAt).toISOString(),
    revoked_at: key.revokedAt === null ? null : new Date(key.revokedAt).toISOString(),
  };
}

export function apiUsageJson(usage: ApiUsageRecord): Record<string, unknown> {
  return {
    id: usage.id,
    api_key_id: usage.apiKeyId,
    job_id: usage.jobId,
    session_id: usage.sessionId,
    model: usage.model,
    reserved_tokens: usage.reservedTokens,
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    total_tokens: usage.inputTokens + usage.outputTokens,
    status: usage.status,
    error_code: usage.errorCode,
    created_at: new Date(usage.createdAt).toISOString(),
    completed_at: usage.completedAt === null ? null : new Date(usage.completedAt).toISOString(),
  };
}

export function hashApiKey(token: string): string {
  const salt = randomBytes(16);
  const digest = scryptSync(token, salt, 32);
  return `scrypt$${salt.toString("hex")}$${digest.toString("hex")}`;
}

function verifyApiKeyHash(token: string, stored: string): boolean {
  const encoded = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(stored);
  if (encoded) {
    const actual = scryptSync(token, Buffer.from(encoded[1]!, "hex"), 32);
    return timingSafeEqual(Buffer.from(encoded[2]!, "hex"), actual);
  }
  return constantTimeHashEqual(
    stored,
    createHash("sha256").update(token, "utf8").digest("hex"),
  );
}

function constantTimeHashEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(left) || !/^[a-f0-9]{64}$/.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function accountFromRow(row: ApiAccountRow): ApiAccount {
  return {
    userId: row.user_id,
    tokenBalance: Number(row.token_balance),
    usdMicros: Number(row.usd_micros),
    lifetimeInputTokens: Number(row.lifetime_input_tokens),
    lifetimeOutputTokens: Number(row.lifetime_output_tokens),
    requestCount: Number(row.request_count),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function keyFromRow(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    prefix: row.prefix,
    createdAt: Number(row.created_at),
    lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
  };
}

function usageFromRow(row: ApiUsageRow): ApiUsageRecord {
  return {
    id: row.id,
    apiKeyId: row.api_key_id,
    jobId: row.job_id,
    sessionId: row.session_id,
    model: row.model,
    reservedTokens: Number(row.reserved_tokens),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    status: row.status,
    errorCode: row.error_code,
    createdAt: Number(row.created_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
  };
}
