-- Ask ISABI investigations: paid model spending ledger. PROPOSAL, schema v1 (owner: functions/_lib/ask_budget.js).
-- P wires this into the release migration (next free migrations/NNNN_ask_budget.sql) and adds the three tables to
-- build/export_d1_seed.py EDGE_RUNTIME_TABLES (written only by the Edge API, never exported from a local SQLite DB).
--
-- Holds no prompts, model text, record amounts, labels, names, or plaintext seat, company or request identifiers.
-- seat_key, company_key, request_key and params_key are HMAC-SHA256 under ISABI_ASK_LEDGER_KEY (32 hex chars).
-- Money is integer micros of the rate card currency (1 USD = 1,000,000 micros). Rates are micros per 1M tokens.
-- day_key and month_key are the UTC day and month of the reservation; every ceiling and the daily compare use them.
--
-- charge_micros is what an attempt counts against every ceiling right now:
--   reserved = reserved_micros (worst case, in flight)
--   held     = reserved_micros (uncertain: timeout, lost usage, 5xx, stale; resolved once by reconcile)
--   settled  = actual_micros   (provider usage priced with the rates snapshotted on the row)
--   released = 0               (provider refused before generating: 4xx, 429)
-- A reservation is one INSERT ... SELECT ... WHERE every ceiling still has headroom, so two requests racing for the
-- last allowance cannot both insert (D1 and SQLite run each statement atomically under a single writer).

CREATE TABLE IF NOT EXISTS ask_budget_requests (
  request_key TEXT PRIMARY KEY,
  params_key TEXT NOT NULL,
  seat_key TEXT NOT NULL,
  company_key TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('margin', 'expenses', 'aging')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'done')),
  route TEXT NOT NULL DEFAULT 'local' CHECK (route IN ('local', 'gemini')),
  reason TEXT NOT NULL DEFAULT '',
  tip TEXT NOT NULL DEFAULT '' CHECK (tip IN ('', 'sales', 'cost', 'mix', 'aging', 'expenses', 'unknown')),
  created_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_ask_budget_requests_created ON ask_budget_requests (created_at);

CREATE TABLE IF NOT EXISTS ask_budget_ledger (
  attempt_id TEXT PRIMARY KEY,
  request_key TEXT NOT NULL,
  seat_key TEXT NOT NULL,
  company_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  step INTEGER NOT NULL CHECK (step >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('primary', 'retry', 'escalation')),
  day_key TEXT NOT NULL,
  month_key TEXT NOT NULL,
  rate_version TEXT NOT NULL,
  currency TEXT NOT NULL,
  in_rate INTEGER NOT NULL CHECK (in_rate > 0),
  out_rate INTEGER NOT NULL CHECK (out_rate > 0),
  think_rate INTEGER NOT NULL CHECK (think_rate > 0),
  max_in_tokens INTEGER NOT NULL CHECK (max_in_tokens > 0),
  max_out_tokens INTEGER NOT NULL CHECK (max_out_tokens > 0),
  max_think_tokens INTEGER NOT NULL CHECK (max_think_tokens >= 0),
  reserved_micros INTEGER NOT NULL CHECK (reserved_micros > 0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'held', 'settled', 'released')),
  charge_micros INTEGER NOT NULL CHECK (charge_micros >= 0),
  actual_micros INTEGER,
  in_tokens INTEGER,
  out_tokens INTEGER,
  think_tokens INTEGER,
  outcome TEXT NOT NULL DEFAULT '',
  http_status INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  alert INTEGER NOT NULL DEFAULT 0 CHECK (alert IN (0, 1)),
  reserved_at TEXT NOT NULL,
  dispatched_at TEXT NOT NULL DEFAULT '',
  settled_at TEXT NOT NULL DEFAULT '',
  settled_by TEXT NOT NULL DEFAULT '' CHECK (settled_by IN ('', 'usage', 'release', 'reconcile'))
);
CREATE INDEX IF NOT EXISTS idx_ask_budget_ledger_month ON ask_budget_ledger (month_key, day_key);
CREATE INDEX IF NOT EXISTS idx_ask_budget_ledger_request ON ask_budget_ledger (request_key);
CREATE INDEX IF NOT EXISTS idx_ask_budget_ledger_state ON ask_budget_ledger (state, reserved_at);
CREATE INDEX IF NOT EXISTS idx_ask_budget_ledger_day ON ask_budget_ledger (day_key, provider);

CREATE TABLE IF NOT EXISTS ask_budget_daily (
  day_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT '',
  settled_micros INTEGER NOT NULL DEFAULT 0,
  held_micros INTEGER NOT NULL DEFAULT 0,
  provider_micros INTEGER,
  diff_micros INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  held_attempts INTEGER NOT NULL DEFAULT 0,
  over_reserve INTEGER NOT NULL DEFAULT 0,
  shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
  status TEXT NOT NULL,
  compared_at TEXT NOT NULL,
  PRIMARY KEY (day_key, provider)
);
