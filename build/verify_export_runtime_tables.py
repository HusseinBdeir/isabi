"""Offline gate: Edge runtime tables never travel from a local SQLite DB into live D1.

export_d1_seed.EDGE_RUNTIME_TABLES (override_requests, saved_views, override_audit) are written only by the
Edge API. This check runs export_all on a throwaway DB, with the two Phase 5 tables added to the parsed schema
to simulate a future migration that lists them, and asserts:
  - a FULL export emits no INSERT or DELETE for any runtime table, but still exports ordinary tables;
  - a DELTA export whose previous manifest holds runtime-table row keys emits no DELETE for them, while a
    vanished ordinary row is still deleted (so the guard is selective, not a broken delete path).
Nothing live is read or written: the live store fetch is replaced by an empty document.
Run: python build/verify_export_runtime_tables.py
"""
import json
import pathlib
import re
import shutil
import sqlite3
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import export_d1_seed as eds  # noqa: E402
import release_data_only as rdo  # noqa: E402

RUNTIME = sorted(eds.EDGE_RUNTIME_TABLES)
ASK_TABLES = {
    "ask_budget_requests": ("request_key",),
    "ask_budget_ledger": ("attempt_id",),
    "ask_budget_daily": ("day_key", "provider"),
}
STMT_RE = re.compile(r"^\s*(INSERT OR REPLACE INTO|INSERT INTO|DELETE FROM)\s+\"?([A-Za-z0-9_]+)\"?", re.I)

passed = 0
failed = 0


def ok(name, cond, detail=None):
    global passed, failed
    if cond:
        passed += 1
        print("  ok   " + name)
    else:
        failed += 1
        print("  FAIL " + name + ("" if detail is None else "  -> " + str(detail)[:400]))


def stmts(files):
    out = []
    for bf in files:
        for ln in bf.read_text(encoding="utf-8").split("\n"):
            m = STMT_RE.match(ln)
            if m:
                out.append((m.group(1).upper(), m.group(2), ln))
    return out


orig_parse = eds.parse_schema_columns
orig_fetch = eds.fetch_live_cloud_store


def parse_with_runtime(text):
    cols = orig_parse(text)
    cols.setdefault("override_requests", ["id", "status", "caller_user_id"])
    cols.setdefault("saved_views", ["id", "user_id", "table_key"])
    cols.setdefault("push_subscriptions", ["id", "endpoint", "user_id"])
    return cols


eds.parse_schema_columns = parse_with_runtime
def fake_live_fetch(offline=False):
    # A live pull of an empty store: since the stale-store guard, an export with no live head is refused
    eds._LIVE_EDGE_HEAD_TS = "2026-11-13T00:00:00.000Z"
    return {}


eds.fetch_live_cloud_store = fake_live_fetch

tmp = pathlib.Path(tempfile.mkdtemp(prefix="isabi-runtime-tables-"))
try:
    ok("override_audit is listed in 0001_schema.sql (so it needs the guard today)", "override_audit" in orig_parse(eds.SCHEMA_SQL.read_text(encoding="utf-8")))
    ok("push_subscriptions is an Edge runtime table", "push_subscriptions" in eds.EDGE_RUNTIME_TABLES)
    schema_cols = orig_parse(eds.SCHEMA_SQL.read_text(encoding="utf-8"))
    ok("geo_audit_log is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "geo_audit_log" in schema_cols and "geo_audit_log" in RUNTIME)
    ok("geo_gate_suggestions is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "geo_gate_suggestions" in schema_cols and "geo_gate_suggestions" in RUNTIME)
    ok("user_passkeys is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "user_passkeys" in schema_cols and "user_passkeys" in RUNTIME)
    ok("passkey_challenges is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "passkey_challenges" in schema_cols and "passkey_challenges" in RUNTIME)
    ok("user_totp is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "user_totp" in schema_cols and "user_totp" in RUNTIME)
    ok("user_totp_push is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "user_totp_push" in schema_cols and "user_totp_push" in RUNTIME)
    ok("user_totp_challenges is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "user_totp_challenges" in schema_cols and "user_totp_challenges" in RUNTIME)
    ok("user_totp_push_nonces is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "user_totp_push_nonces" in schema_cols and "user_totp_push_nonces" in RUNTIME)
    ok("kiosk_totp is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "kiosk_totp" in schema_cols and "kiosk_totp" in RUNTIME)
    ok("kiosk_totp_audit is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "kiosk_totp_audit" in schema_cols and "kiosk_totp_audit" in RUNTIME)
    ok("statutory_filing_seals is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", "statutory_filing_seals" in schema_cols and "statutory_filing_seals" in RUNTIME)
    client_tables = ("client_tenants", "client_users", "client_sessions", "client_presets", "client_store_pins", "client_invoices", "client_payments", "client_payment_events", "client_retainer_schedules", "billing_bridge_tickets", "client_workbooks", "client_user_totp", "client_user_passkeys", "client_auth_challenges", "client_aggregator_mappings", "client_aggregator_statements", "client_aggregator_claims", "client_advisory_notes", "client_actions", "client_action_events")
    for ct in client_tables:
        ok(f"{ct} is listed in 0001_schema.sql and EDGE_RUNTIME_TABLES", ct in schema_cols and ct in RUNTIME)
    ok("release_data_only.EDGE_OWNED covers all EDGE_RUNTIME_TABLES incl. geo, passkey, totp, statutory seal & client portal tables", set(rdo.EDGE_OWNED) >= set(eds.EDGE_RUNTIME_TABLES) and {"geo_audit_log", "geo_gate_suggestions", "user_passkeys", "passkey_challenges", "user_totp", "user_totp_push", "user_totp_challenges", "user_totp_push_nonces", "kiosk_totp", "kiosk_totp_audit", "statutory_filing_seals", *client_tables} <= set(rdo.EDGE_OWNED))
    dbp = tmp / "local.db"
    conn = sqlite3.connect(str(dbp))
    for table, columns in ASK_TABLES.items():
        ok(f"{table} is protected in both release paths",
           table in schema_cols and table in RUNTIME and table in rdo.EDGE_OWNED)
        fields = ", ".join(f"{col} TEXT" for col in columns)
        conn.execute(f"CREATE TABLE {table} ({fields}, PRIMARY KEY ({', '.join(columns)}))")
        conn.execute(f"INSERT INTO {table} VALUES ({', '.join('?' for _ in columns)})",
                     tuple(f"local-{col}" for col in columns))
    conn.execute("CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT)")
    conn.execute("CREATE TABLE override_requests (id TEXT PRIMARY KEY, status TEXT, caller_user_id TEXT)")
    conn.execute("CREATE TABLE saved_views (id TEXT PRIMARY KEY, user_id TEXT, table_key TEXT)")
    conn.execute("CREATE TABLE override_audit (id TEXT PRIMARY KEY, created_at TEXT, caller_user_id TEXT)")
    conn.execute("CREATE TABLE geo_audit_log (id TEXT PRIMARY KEY, created_at TEXT, action TEXT)")
    conn.execute("CREATE TABLE geo_gate_suggestions (id TEXT PRIMARY KEY, status TEXT, site_name TEXT)")
    conn.execute("CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, endpoint TEXT, user_id TEXT)")
    conn.execute("CREATE TABLE user_passkeys (id TEXT PRIMARY KEY, user_id TEXT, credential_id TEXT)")
    conn.execute("CREATE TABLE passkey_challenges (id TEXT PRIMARY KEY, purpose TEXT, challenge_b64u TEXT)")
    conn.execute("CREATE TABLE user_totp (user_id TEXT PRIMARY KEY, secret_enc TEXT, last_used_step INTEGER)")
    conn.execute("CREATE TABLE kiosk_totp (site_key TEXT NOT NULL, scope TEXT NOT NULL, subject_id TEXT NOT NULL, secret_enc TEXT NOT NULL DEFAULT '', PRIMARY KEY (site_key, scope, subject_id))")
    conn.execute("CREATE TABLE kiosk_totp_audit (id TEXT PRIMARY KEY, site_key TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '', action TEXT NOT NULL DEFAULT '')")
    conn.execute("CREATE TABLE statutory_filing_seals (seal_id TEXT PRIMARY KEY, entity_key TEXT NOT NULL DEFAULT '', cutoff_date TEXT NOT NULL DEFAULT '')")
    conn.execute("CREATE TABLE client_tenants (tenant_slug TEXT PRIMARY KEY, client_name TEXT NOT NULL DEFAULT '', r2_key TEXT NOT NULL DEFAULT '')")
    conn.execute("CREATE TABLE client_users (id TEXT PRIMARY KEY, tenant_slug TEXT NOT NULL, email TEXT NOT NULL)")
    conn.execute("CREATE TABLE client_sessions (id TEXT PRIMARY KEY, tenant_slug TEXT NOT NULL, user_id TEXT NOT NULL)")
    conn.execute("CREATE TABLE client_presets (id TEXT NOT NULL, tenant_slug TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (tenant_slug, id))")
    conn.execute("CREATE TABLE client_store_pins (tenant_slug TEXT NOT NULL, site_id TEXT NOT NULL, lat REAL NOT NULL DEFAULT 0, lng REAL NOT NULL DEFAULT 0, PRIMARY KEY (tenant_slug, site_id))")
    conn.execute("CREATE TABLE client_invoices (id TEXT PRIMARY KEY, invoice_number TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sent')")
    conn.execute("CREATE TABLE client_payments (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending_verification')")
    conn.execute("CREATE TABLE client_payment_events (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, event_type TEXT NOT NULL)")
    conn.execute("CREATE TABLE client_retainer_schedules (id TEXT PRIMARY KEY, tenant_slug TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active')")
    conn.execute("CREATE TABLE billing_bridge_tickets (ticket_hash TEXT PRIMARY KEY, actor TEXT NOT NULL DEFAULT 'platform_owner', target_path TEXT NOT NULL DEFAULT '')")
    conn.execute("CREATE TABLE client_workbooks (tenant_slug TEXT PRIMARY KEY, file_name TEXT NOT NULL DEFAULT '', sha256 TEXT NOT NULL DEFAULT '')")
    conn.execute("CREATE TABLE client_user_totp (tenant_slug TEXT NOT NULL, user_id TEXT NOT NULL, secret_enc TEXT NOT NULL DEFAULT '', PRIMARY KEY (tenant_slug, user_id))")
    conn.execute("CREATE TABLE client_user_passkeys (id TEXT PRIMARY KEY, tenant_slug TEXT NOT NULL, user_id TEXT NOT NULL, credential_id TEXT NOT NULL)")
    conn.execute("CREATE TABLE client_auth_challenges (id TEXT PRIMARY KEY, tenant_slug TEXT NOT NULL, purpose TEXT NOT NULL)")
    conn.execute("CREATE TABLE client_aggregator_mappings (tenant_slug TEXT NOT NULL, entity_key TEXT NOT NULL DEFAULT '*', mapping_key TEXT NOT NULL, platform_name TEXT NOT NULL DEFAULT '', PRIMARY KEY (tenant_slug, entity_key, mapping_key))")
    conn.execute("CREATE TABLE client_aggregator_statements (id TEXT NOT NULL, tenant_slug TEXT NOT NULL, entity_key TEXT NOT NULL, period TEXT NOT NULL, platform_key TEXT NOT NULL, PRIMARY KEY (tenant_slug, id))")
    conn.execute("CREATE TABLE client_aggregator_claims (tenant_slug TEXT NOT NULL, statement_id TEXT NOT NULL, entity_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open_claim', settled_amount REAL NOT NULL DEFAULT 0, credit_note_ref TEXT NOT NULL DEFAULT '', PRIMARY KEY (tenant_slug, statement_id))")
    conn.execute("CREATE TABLE client_advisory_notes (tenant_slug TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'letter', entity_key TEXT NOT NULL DEFAULT '*', body TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (tenant_slug, id))")
    conn.execute("CREATE TABLE client_actions (tenant_slug TEXT NOT NULL, id TEXT NOT NULL, entity_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'not_started', PRIMARY KEY (tenant_slug, id))")
    conn.execute("CREATE TABLE client_action_events (tenant_slug TEXT NOT NULL, id TEXT NOT NULL, action_id TEXT NOT NULL, entity_key TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', PRIMARY KEY (tenant_slug, id))")
    conn.execute("INSERT INTO customers VALUES ('c-local-1', 'Acme')")
    conn.execute("INSERT INTO push_subscriptions VALUES ('ps-local-1', 'https://fcm.googleapis.com/fcm/send/local-test', 'u-test')")
    conn.execute("INSERT INTO override_requests VALUES ('ovr-1-deadbeef', 'pending', 'u-test')")
    conn.execute("INSERT INTO saved_views VALUES ('sv-1-deadbeef', 'u-test', 'sales_tickets')")
    conn.execute("INSERT INTO override_audit VALUES ('ova-1-deadbeef', '2026-11-12T00:00:00.000Z', 'u-test')")
    conn.execute("INSERT INTO geo_audit_log VALUES ('ga-1-deadbeef', '2026-11-17T00:00:00.000Z', 'site_pin_moved')")
    conn.execute("INSERT INTO geo_gate_suggestions VALUES ('gs-1-deadbeef', 'pending', 'Site A')")
    conn.execute("INSERT INTO user_passkeys VALUES ('pk-1-deadbeef', 'u1', 'cred-test-1')")
    conn.execute("INSERT INTO passkey_challenges VALUES ('pkc-1-deadbeef', 'login', 'chal-test-1')")
    conn.execute("INSERT INTO user_totp VALUES ('u1', 'lv1.test', 12345)")
    conn.execute("INSERT INTO kiosk_totp VALUES ('launa', 'pos', 'sup1', 'kv1.test')")
    conn.execute("INSERT INTO kiosk_totp_audit VALUES ('kta-1-deadbeef', 'launa', 'pos', 'enroll')")
    conn.execute("INSERT INTO statutory_filing_seals VALUES ('wtc:2026-11-01:2026-11-30', 'wtc', '2026-11-30')")
    conn.execute("INSERT INTO client_tenants VALUES ('tenant_alpha', 'Alpha Test', 'clients/tenant_alpha/seed.json')")
    conn.execute("INSERT INTO client_users VALUES ('cu-local-1', 'tenant_alpha', 'local@alpha.test')")
    conn.execute("INSERT INTO client_sessions VALUES ('cs-local-1', 'tenant_alpha', 'cu-local-1')")
    conn.execute("INSERT INTO client_presets VALUES ('cp-local-1', 'tenant_alpha', 'Preset A')")
    conn.execute("INSERT INTO client_store_pins VALUES ('tenant_alpha', 'tenant_alpha_s1', 29.3, 48.0)")
    conn.execute("INSERT INTO client_invoices VALUES ('inv-local-1', 'ISB-2026-0001', 'sent')")
    conn.execute("INSERT INTO client_payments VALUES ('pay-local-1', 'inv-local-1', 'pending_verification')")
    conn.execute("INSERT INTO client_payment_events VALUES ('ev-local-1', 'inv-local-1', 'first_viewed')")
    conn.execute("INSERT INTO client_workbooks VALUES ('tenant_alpha', 'alpha_source.xlsx', 'abc123')")
    conn.execute("INSERT INTO client_user_totp VALUES ('tenant_alpha', 'cu-local-1', 'v1.test')")
    conn.execute("INSERT INTO client_user_passkeys VALUES ('cpk-local-1', 'tenant_alpha', 'cu-local-1', 'cred-client-1')")
    conn.execute("INSERT INTO client_auth_challenges VALUES ('cach-local-1', 'tenant_alpha', 'login')")
    conn.execute("INSERT INTO client_aggregator_mappings VALUES ('tenant_alpha', '*', 'agg_a', 'Aggregator A')")
    conn.execute("INSERT INTO client_aggregator_statements VALUES ('alpha_north::2026-09::agg_a', 'tenant_alpha', 'alpha_north', '2026-09', 'agg_a')")
    conn.execute("INSERT INTO client_aggregator_claims VALUES ('tenant_alpha', 'alpha_north::2026-09::agg_a', 'alpha_north', 'credit_note_received', 12.5, 'CN-LOCAL-1')")
    conn.execute("INSERT INTO client_advisory_notes VALUES ('tenant_alpha', 'L.all.2026-09', 'letter', '*', 'Local draft letter', '')")
    conn.execute("INSERT INTO client_actions VALUES ('tenant_alpha', 'ca_local1', 'alpha_north', 'in_progress')")
    conn.execute("INSERT INTO client_action_events VALUES ('tenant_alpha', 'ev_local1', 'ca_local1', 'alpha_north', 'status')")
    conn.commit()
    conn.close()

    files, meta = eds.export_all(delta=False, offline=False, manifest_path=tmp / "none.json", db_path=dbp,
                                 out_dir=tmp / "full", include_snapshot=False)
    full = stmts(files)
    ok("FULL: ordinary local rows are still exported", any(t == "customers" and "c-local-1" in ln for _, t, ln in full), full[:3])
    leaked = [ln[:80] for _, t, ln in full if t in RUNTIME]
    ok("FULL: no statement touches a runtime table", not leaked, leaked)
    ok("FULL: manifest carries no runtime-table row keys",
       not [k for k in meta["row_hashes"] if eds.decode_row_key(k)[0] in RUNTIME], list(meta["row_hashes"])[:5])

    man = tmp / "manifest.json"
    prev = dict(meta["row_hashes"])
    for table, columns in ASK_TABLES.items():
        prev[eds.encode_row_key(table, tuple(f"live-{col}" for col in columns))] = "0" * 64
    for t, pk in (("override_audit", "ova-live-1"), ("override_requests", "ovr-live-1"), ("saved_views", "sv-live-1"), ("geo_audit_log", "ga-live-1"), ("geo_gate_suggestions", "gs-live-1"), ("push_subscriptions", "ps-live-1"), ("user_passkeys", "pk-live-1"), ("passkey_challenges", "pkc-live-1"), ("user_totp", "u1"), ("kiosk_totp_audit", "kta-live-1"), ("statutory_filing_seals", "wtc:2026-10-01:2026-10-31"), ("client_tenants", "tenant_alpha"), ("client_users", "cu-live-1"), ("client_sessions", "cs-live-1"), ("client_invoices", "inv-live-1"), ("client_payments", "pay-live-1"), ("client_payment_events", "ev-live-1"), ("client_retainer_schedules", "ret-live-1"), ("billing_bridge_tickets", "bbt-hash-1"), ("client_user_passkeys", "cpk-live-1"), ("client_auth_challenges", "cach-live-1"), ("customers", "c-vanished")):
        prev[eds.encode_row_key(t, (pk,))] = "0" * 64
    prev[eds.encode_row_key("kiosk_totp", ("launa", "pos", "sup1"))] = "0" * 64
    prev[eds.encode_row_key("client_presets", ("tenant_alpha", "cp-live-1"))] = "0" * 64
    prev[eds.encode_row_key("client_store_pins", ("tenant_alpha", "tenant_alpha_s1"))] = "0" * 64
    prev[eds.encode_row_key("client_workbooks", ("tenant_alpha",))] = "0" * 64
    prev[eds.encode_row_key("client_user_totp", ("tenant_alpha", "cu-live-1"))] = "0" * 64
    prev[eds.encode_row_key("client_aggregator_mappings", ("tenant_alpha", "*", "agg_a"))] = "0" * 64
    prev[eds.encode_row_key("client_aggregator_statements", ("tenant_alpha", "alpha_north::2026-09::agg_a"))] = "0" * 64
    prev[eds.encode_row_key("client_aggregator_claims", ("tenant_alpha", "alpha_north::2026-09::agg_a"))] = "0" * 64
    prev[eds.encode_row_key("client_advisory_notes", ("tenant_alpha", "L.all.2026-08"))] = "0" * 64
    prev[eds.encode_row_key("client_actions", ("tenant_alpha", "ca_live1"))] = "0" * 64
    prev[eds.encode_row_key("client_action_events", ("tenant_alpha", "ev_live1"))] = "0" * 64
    man.write_text(json.dumps({"row_hashes": prev}), encoding="utf-8")
    files_d, meta_d = eds.export_all(delta=True, offline=False, manifest_path=man, db_path=dbp,
                                     out_dir=tmp / "delta", include_snapshot=False)
    delta = stmts(files_d)
    ok("DELTA: ran in delta mode", meta_d.get("delta_mode") is True, meta_d.get("delta_mode"))
    ok("DELTA: a vanished ordinary row is still deleted", any(k == "DELETE FROM" and t == "customers" and "c-vanished" in ln for k, t, ln in delta), delta)
    bad = [ln[:80] for _, t, ln in delta if t in RUNTIME]
    ok("DELTA: no DELETE or upsert for live runtime-table rows held in the old manifest", not bad, bad)

    # Single-line sql_lit & export_all round-trip tests for multiline/control chars (breaks release_data_only STMT_RE otherwise)
    stress_vals = [
        ("nl_basic", "line1\nline2"),
        ("crlf_pair", "head\r\ntail"),
        ("quotes_nl", "a'b\nc''d"),
        ("only_nl", "\n"),
        ("nul_byte", "before\x00after"),
        ("stress_2000", "\n".join(f"r{i}" for i in range(2001))),
    ]
    rt_db = sqlite3.connect(":memory:")
    rt_db.execute("CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT)")
    lits_ok = True
    lits_err = None
    for k, s_val in stress_vals:
        lit = eds.sql_lit(s_val)
        if "\n" in lit or "\r" in lit or "\x00" in lit:
            lits_ok = False
            lits_err = f"control char leaked in literal for {k}: {lit[:80]!r}"
            break
        rt_db.execute(f"INSERT OR REPLACE INTO customers (id, name) VALUES ({eds.sql_lit(k)}, {lit})")
        got = rt_db.execute("SELECT name FROM customers WHERE id = ?", (k,)).fetchone()[0]
        if got != s_val:
            lits_ok = False
            lits_err = f"round-trip mismatch for {k}: len {len(got)} != {len(s_val)}"
            break
    ok("sql_lit: multiline/control chars encode single-line and SQLite round-trip identically", lits_ok, lits_err)

    dbp_ml = tmp / "multiline.db"
    conn_ml = sqlite3.connect(str(dbp_ml))
    conn_ml.execute("CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT)")
    for k, s_val in stress_vals:
        conn_ml.execute("INSERT INTO customers (id, name) VALUES (?, ?)", (k, s_val))
    conn_ml.commit()
    conn_ml.close()
    ml_files, _ = eds.export_all(delta=False, offline=False, manifest_path=tmp / "none_ml.json", db_path=dbp_ml,
                                 out_dir=tmp / "ml_out", include_snapshot=False)
    ml_bad = []
    cust_cols = orig_parse(eds.SCHEMA_SQL.read_text(encoding="utf-8"))["customers"]
    ml_rt_db = sqlite3.connect(":memory:")
    ml_rt_db.execute(f"CREATE TABLE customers ({', '.join(f'{c} TEXT' for c in cust_cols)})")
    for bf in ml_files:
        for ln in bf.read_text(encoding="utf-8").split("\n"):
            if not ln.strip():
                continue
            if "\r" in ln or "\x00" in ln or not STMT_RE.match(ln):
                ml_bad.append(ln[:80])
            ml_rt_db.execute(ln)
    ml_rows = ml_rt_db.execute("SELECT id, name, payload_json FROM customers").fetchall()
    ml_got = {k: name for k, name, _ in ml_rows}
    ml_payload_ok = all(json.loads(pj)["name"] == dict(stress_vals).get(k) for k, _, pj in ml_rows)
    ok("export_all: every emitted batch line matches STMT_RE with 0 CR/LF/NUL inside statements", not ml_bad, ml_bad[:3])
    ok("export_all: exported multiline SQL round-trips all rows (col + payload_json) byte-for-byte in SQLite",
       ml_payload_ok and all(ml_got.get(k) == v for k, v in stress_vals), f"matched {sum(ml_got.get(k) == v for k, v in stress_vals)}/{len(stress_vals)}")
finally:
    eds.parse_schema_columns = orig_parse
    eds.fetch_live_cloud_store = orig_fetch
    shutil.rmtree(tmp, ignore_errors=True)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
