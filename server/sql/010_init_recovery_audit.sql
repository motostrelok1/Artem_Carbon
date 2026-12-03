-- 010: audited reconciliation of a lost T-Bank /Init response by OrderId.
-- No cardholder data, bank tokens, secret credentials or raw bank payloads.
CREATE TABLE IF NOT EXISTS payment_recovery_audit(
 id BIGSERIAL PRIMARY KEY,
 order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
 provider_payment_id TEXT NOT NULL,
 bank_status TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK (outcome IN (
  'linked_pending','paid','cancelled','manual_review'
 )),
 recovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payment_recovery_audit_time_idx
 ON payment_recovery_audit(recovered_at DESC);
GRANT SELECT,INSERT ON payment_recovery_audit TO artems_app;
GRANT USAGE,SELECT ON SEQUENCE payment_recovery_audit_id_seq TO artems_app;
