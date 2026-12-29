-- Monthly UTC AI Scan Quota for Email-Bound Free (15/mo), Lite (100/mo) & Pro (200/mo) plans
CREATE TABLE IF NOT EXISTS ai_monthly_quota (
  subject_key TEXT NOT NULL,
  month_utc TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (subject_key, month_utc)
);

CREATE INDEX IF NOT EXISTS idx_ai_monthly_quota_month ON ai_monthly_quota (month_utc);
