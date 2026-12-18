-- 0003: Owner approval for employee browsers (functions/_lib/employee_device.js).
-- Off by default. These tables are created by the Edge API itself with the same definitions on the first
-- Owner policy save (ensureEmployeeDeviceSchema), so a deploy needs no manual step. Until then the policy table
-- does not exist and every sign-in behaves exactly as before; any other policy read failure fails closed for
-- employee seats (Owners are never gated).
-- Kept out of 0001_schema.sql on purpose: build/export_d1_seed.py never exports or deletes tables it does not
-- list, so local test rows can never reach live D1. If these are ever listed in 0001, add every table below to
-- export_d1_seed.EDGE_RUNTIME_TABLES and release_data_only.EDGE_OWNED in the same change.
-- Secrets are never stored: browser keys, tickets and device codes are kept only as keyed HMAC verifiers.

-- One row per company. pilot_only = 1 gates only the seats listed (by immutable id) in pilot_user_ids.
CREATE TABLE IF NOT EXISTS employee_device_policy (
  company_key TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  approver_user_id TEXT NOT NULL DEFAULT '',
  pilot_only INTEGER NOT NULL DEFAULT 0,
  pilot_user_ids TEXT NOT NULL DEFAULT '[]',
  updated_at_ms INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT ''
);

-- Single-use proof (5 minutes) that the employee's own factors passed on this browser.
CREATE TABLE IF NOT EXISTS employee_device_tickets (
  ticket_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  company_key TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  scope_fp TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT 0,
  expires_at_ms INTEGER NOT NULL DEFAULT 0
);

-- One approval request (5 minutes). status: pending | approved | denied | cancelled | completed
-- (expired is derived from expires_at_ms). Terminal rows older than 30 days are pruned; the audit stays.
CREATE TABLE IF NOT EXISTS employee_device_requests (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL,
  notify_ref TEXT NOT NULL,
  user_id TEXT NOT NULL,
  company_key TEXT NOT NULL,
  approver_user_id TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  scope_fp TEXT NOT NULL,
  credential_method TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  browser_name TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  match_number TEXT NOT NULL DEFAULT '',
  choices_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  decision_method TEXT NOT NULL DEFAULT '',
  decided_by_device TEXT NOT NULL DEFAULT '',
  decided_at_ms INTEGER NOT NULL DEFAULT 0,
  code_hash TEXT NOT NULL DEFAULT '',
  code_gen INTEGER NOT NULL DEFAULT 0,
  code_expires_at_ms INTEGER NOT NULL DEFAULT 0,
  code_device TEXT NOT NULL DEFAULT '',
  code_attempts INTEGER NOT NULL DEFAULT 0,
  resend_count INTEGER NOT NULL DEFAULT 0,
  grant_id TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  session_expires_at_ms INTEGER NOT NULL DEFAULT 0,
  completed_at_ms INTEGER NOT NULL DEFAULT 0,
  -- Set when any later sign-in or completion succeeds on the same browser: lost-answer recovery ends for good.
  recovery_closed_at_ms INTEGER NOT NULL DEFAULT 0,
  cancel_reason TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT 0,
  expires_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_edr_browser ON employee_device_requests (browser_hash, status);
CREATE INDEX IF NOT EXISTS idx_edr_approver ON employee_device_requests (approver_user_id, status, expires_at_ms);
CREATE INDEX IF NOT EXISTS idx_edr_user ON employee_device_requests (user_id, status);

-- A browser grant: one employee, one company, one browser key. scope_fp pins the employee's role, scope,
-- permissions, status and factors at approval; any change invalidates the grant instead of widening it.
CREATE TABLE IF NOT EXISTS employee_device_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  company_key TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  scope_fp TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  approver_user_id TEXT NOT NULL DEFAULT '',
  approver_device_tag TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT '',
  request_ref TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT 0,
  expires_at_ms INTEGER NOT NULL DEFAULT 0,
  last_seen_at_ms INTEGER NOT NULL DEFAULT 0,
  revoked_at_ms INTEGER NOT NULL DEFAULT 0,
  revoked_by TEXT NOT NULL DEFAULT '',
  revoke_reason TEXT NOT NULL DEFAULT ''
);
-- At most one live grant per employee, company and browser (duplicate grants cannot exist).
CREATE UNIQUE INDEX IF NOT EXISTS idx_edg_active ON employee_device_grants (user_id, company_key, browser_hash) WHERE revoked_at_ms = 0;
CREATE INDEX IF NOT EXISTS idx_edg_browser ON employee_device_grants (browser_hash, revoked_at_ms);

-- Sessions opened through a grant (removal ends them). Historical sessions stay in auth_sessions.
CREATE TABLE IF NOT EXISTS employee_device_sessions (
  session_id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_eds_grant ON employee_device_sessions (grant_id);

-- Audit, retained like override_audit and kiosk_totp_audit (no pruning). No codes, tickets, keys or face data.
CREATE TABLE IF NOT EXISTS employee_device_audit (
  id TEXT PRIMARY KEY,
  at_ms INTEGER NOT NULL DEFAULT 0,
  event TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT '',
  request_ref TEXT NOT NULL DEFAULT '',
  grant_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  company_key TEXT NOT NULL DEFAULT '',
  approver_user_id TEXT NOT NULL DEFAULT '',
  actor_user_id TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_eda_at ON employee_device_audit (at_ms);
