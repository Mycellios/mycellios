import { readFileSync } from "node:fs";
import type { Sql } from "postgres";
import { contributionCreditSchemaSql } from "../../src/economy/contribution-credit-wallet.js";
import { expiringPromotionSchemaSql } from "../../src/economy/promotional-credits.js";

/** Isolated test schema with the canonical contribution ledger, API usage and wallet tables. */
export async function createContributionSchema(sql: Sql, schema: string) {
  await sql.unsafe(`CREATE SCHEMA ${schema}`);
  const source = readFileSync(new URL("../../src/storage/database.ts", import.meta.url), "utf8");
  // API admission reads jobs to ignore reservations whose job already ended (concurrency slots).
  for (const table of ["workers", "jobs", "economic_contribution_evidence", "economic_accounts", "pricing_policies", "economic_settlements",
    "economic_ledger_entries", "economic_settlement_receipts", "node_ownership", "economic_node_reputation", "api_accounts", "api_keys", "api_usage"]) {
    const ddl = source.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n      \\);`))?.[0];
    if (!ddl) throw new Error(`Canonical DDL missing: ${table}`);
    await sql.unsafe(`SET search_path TO ${schema}; ` + ddl.replace(/\bINTEGER\b/g, "BIGINT"));
  }
  await sql.unsafe(`SET search_path TO ${schema}; CREATE TABLE schema_meta(version integer); INSERT INTO schema_meta VALUES(33);
    CREATE TABLE api_operator_funded_usage(usage_id text);` + contributionCreditSchemaSql + expiringPromotionSchemaSql);
}
