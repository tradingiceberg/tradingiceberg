-- Migration 0016: Preserve anonymized billing_orders accounting rows on user deletion (GDPR Art. 17)
-- Changes billing_orders.user_id from NOT NULL + ON DELETE CASCADE to nullable + ON DELETE SET NULL.

PRAGMA foreign_keys=OFF;

CREATE TABLE IF NOT EXISTS billing_orders_v2 (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_email TEXT NOT NULL,
  provider TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  tier TEXT NOT NULL,
  duration_days INTEGER,
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  provider_order_id TEXT,
  provider_payment_id TEXT,
  checkout_url TEXT,
  invoice_number TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL,
  paid_at_ms INTEGER,
  refunded_at_ms INTEGER,
  updated_at_ms INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO billing_orders_v2 (
  id, user_id, user_email, provider, plan_code, tier, duration_days,
  currency, amount_minor, status, provider_order_id, provider_payment_id,
  checkout_url, invoice_number, metadata_json, created_at_ms, paid_at_ms,
  refunded_at_ms, updated_at_ms
)
SELECT
  id, user_id, user_email, provider, plan_code, tier, duration_days,
  currency, amount_minor, status, provider_order_id, provider_payment_id,
  checkout_url, invoice_number, metadata_json, created_at_ms, paid_at_ms,
  refunded_at_ms, updated_at_ms
FROM billing_orders;

DROP TABLE billing_orders;
ALTER TABLE billing_orders_v2 RENAME TO billing_orders;

CREATE INDEX IF NOT EXISTS idx_billing_orders_user_created
  ON billing_orders(user_id, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_billing_orders_provider_ref
  ON billing_orders(provider, provider_order_id);

CREATE INDEX IF NOT EXISTS idx_billing_orders_provider_payment
  ON billing_orders(provider, provider_payment_id);

CREATE INDEX IF NOT EXISTS idx_billing_orders_status_created
  ON billing_orders(status, created_at_ms DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_orders_invoice
  ON billing_orders(invoice_number);

PRAGMA foreign_keys=ON;
