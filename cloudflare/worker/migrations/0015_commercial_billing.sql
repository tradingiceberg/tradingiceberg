-- Insiderview Commercial Payment Orders & Webhook Idempotency Schema (Migration 0015)
-- Supports Razorpay (India UPI/Cards INR) and Stripe (Global Cards USD) automated checkout & webhooks

CREATE TABLE IF NOT EXISTS billing_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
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
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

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

CREATE TABLE IF NOT EXISTS billing_webhook_events (
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  order_id TEXT,
  processed_at_ms INTEGER NOT NULL,
  PRIMARY KEY (provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_billing_webhook_events_processed
  ON billing_webhook_events(processed_at_ms);
