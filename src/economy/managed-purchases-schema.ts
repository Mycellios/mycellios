/** Apply separately as migration owner. No runtime DDL and no native inference evidence. */
export const managedPurchasesSchemaSql = `
CREATE TABLE IF NOT EXISTS economic_vast_consent (
  account_id TEXT PRIMARY KEY, notice TEXT NOT NULL, accepted BOOLEAN NOT NULL, updated_at BIGINT NOT NULL
);
ALTER TABLE economic_vast_consent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON economic_vast_consent FROM PUBLIC;
CREATE TABLE IF NOT EXISTS economic_managed_purchases (
  usage_id TEXT PRIMARY KEY REFERENCES economic_credit_holds(id),
  account_id TEXT NOT NULL, key_digest TEXT NOT NULL, request_digest TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, maximum_usd TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','submitted','uncertain','settled','released')),
  provider_receipt_id TEXT, upstream_usd TEXT, upstream_microunits BIGINT,
  fee_microunits BIGINT, total_microunits BIGINT,
  receipt_digest TEXT, response_json TEXT, pending_receipt_json TEXT, remote_job_json TEXT, created_at BIGINT NOT NULL,
  UNIQUE(account_id,key_digest),
  CHECK(state <> 'settled' OR (provider_receipt_id IS NOT NULL AND receipt_digest IS NOT NULL
    AND upstream_microunits >= 0 AND fee_microunits >= 0
    AND total_microunits = upstream_microunits + fee_microunits))
);
CREATE UNIQUE INDEX IF NOT EXISTS economic_managed_receipt_identity
  ON economic_managed_purchases(provider,provider_receipt_id) WHERE provider_receipt_id IS NOT NULL;
REVOKE ALL ON economic_managed_purchases FROM PUBLIC;
ALTER TABLE economic_managed_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS remote_job_json TEXT;
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS poll_until BIGINT NOT NULL DEFAULT 0;
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS settled_at BIGINT;
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS operator_sponsored BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS safety_stop BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS economic_managed_safety_stop ON economic_managed_purchases(provider) WHERE safety_stop=true;
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS funding_cost_basis_points BIGINT NOT NULL DEFAULT 0 CHECK(funding_cost_basis_points BETWEEN 0 AND 100000);
ALTER TABLE economic_managed_purchases ADD COLUMN IF NOT EXISTS funding_cost_microunits BIGINT NOT NULL DEFAULT 0 CHECK(funding_cost_microunits >= 0);
ALTER TABLE economic_managed_purchases DROP CONSTRAINT IF EXISTS economic_managed_purchases_check;
ALTER TABLE economic_managed_purchases DROP CONSTRAINT IF EXISTS managed_purchase_total;
ALTER TABLE economic_managed_purchases ADD CONSTRAINT managed_purchase_total CHECK(state <> 'settled' OR
 (provider_receipt_id IS NOT NULL AND receipt_digest IS NOT NULL AND upstream_microunits IS NOT NULL AND upstream_microunits >= 0
  AND fee_microunits IS NOT NULL AND fee_microunits >= 0 AND total_microunits IS NOT NULL
  AND total_microunits = upstream_microunits + funding_cost_microunits + fee_microunits));
ALTER TABLE economic_credit_holds DROP CONSTRAINT IF EXISTS economic_credit_holds_amount_microunits_check;
ALTER TABLE economic_credit_holds ADD CONSTRAINT economic_credit_holds_amount_microunits_check CHECK(amount_microunits >= 0);
`;

/** The migration owner names the coordinator's existing native DB role; no browser grants. */
export function managedPurchasesAccessSchemaSql(runtimeRole: string): string {
  if (!/^[a-z_][a-z_0-9]{0,62}$/.test(runtimeRole)) throw new Error("managed_runtime_role_invalid");
  return `DO $access$ DECLARE role_name text; BEGIN
    FOR role_name IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON economic_managed_purchases,economic_vast_consent FROM %I',role_name);
    END LOOP;
  END;$access$;
  DROP POLICY IF EXISTS managed_native_access ON economic_vast_consent;
  CREATE POLICY managed_native_access ON economic_vast_consent TO "${runtimeRole}" USING (true) WITH CHECK (true);
  GRANT SELECT,INSERT,UPDATE ON economic_vast_consent TO "${runtimeRole}";
  DROP POLICY IF EXISTS managed_native_access ON economic_managed_purchases;
  CREATE POLICY managed_native_access ON economic_managed_purchases TO "${runtimeRole}" USING (true) WITH CHECK (true);
  GRANT SELECT,INSERT,UPDATE ON economic_managed_purchases TO "${runtimeRole}";`;
}
