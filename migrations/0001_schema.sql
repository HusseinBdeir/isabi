-- ============================================================================
-- ISABI Systems — Cloudflare D1 Relational SQLite Schema (0001_schema.sql)
-- Standalone Edge SQL + Multi-Entity RLS + Sync + R2 Attachment Metadata
-- Zero Microsoft Cloud / Dataverse / Power BI dependency.
-- ============================================================================

CREATE TABLE IF NOT EXISTS companies (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  industry TEXT DEFAULT 'Manufacturing',
  currency TEXT DEFAULT 'USD',
  usd_rate REAL DEFAULT 89500,
  min_date TEXT DEFAULT '2024-01-01',
  payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  pin_code TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'Entry',
  companies TEXT NOT NULL DEFAULT 'WTC',
  pbi_access TEXT DEFAULT 'full',
  statements_access TEXT DEFAULT 'full',
  status TEXT DEFAULT 'Active',
  last_login_at TEXT DEFAULT '',
  face_samples TEXT DEFAULT '[]',
  face_thumbs TEXT DEFAULT '[]',
  face_required INTEGER DEFAULT 0,
  face_updated_at TEXT DEFAULT '',
  seat_updated_at TEXT DEFAULT '',
  custom_perms TEXT DEFAULT '{}',
  auth_mode TEXT DEFAULT '',
  payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT DEFAULT '',
  email TEXT DEFAULT '',
  full_name TEXT DEFAULT '',
  role TEXT DEFAULT '',
  companies TEXT DEFAULT '',
  device TEXT DEFAULT '',
  logged_in_at TEXT DEFAULT '',
  method TEXT DEFAULT 'PIN',
  confidence REAL,
  ip_hash TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_logged ON auth_sessions (logged_in_at DESC);

-- ============================================================================
-- 1. Operational & Financial Ledger Tables (Manufacturing + Shared Spine)
-- ============================================================================

CREATE TABLE IF NOT EXISTS sales_tickets (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', ticket_no TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  company TEXT DEFAULT '', sale_type TEXT DEFAULT '', transport_by TEXT DEFAULT '', customer TEXT DEFAULT '', product TEXT DEFAULT '',
  site TEXT DEFAULT '', truck_owner TEXT DEFAULT '', truck TEXT DEFAULT '', driver TEXT DEFAULT '', uom TEXT DEFAULT '',
  qty REAL DEFAULT 0, unit_price REAL DEFAULT 0, price REAL DEFAULT 0,
  trans_unit_price REAL DEFAULT 0, trans_price REAL DEFAULT 0,
  discount REAL DEFAULT 0, total REAL DEFAULT 0, vat REAL DEFAULT 0, total_ttc REAL DEFAULT 0,
  method TEXT DEFAULT '', vat_invoice TEXT DEFAULT '', time TEXT DEFAULT '', overtime INTEGER DEFAULT 0,
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_sales_tickets_co_date ON sales_tickets (company, date DESC);

CREATE TABLE IF NOT EXISTS raw_purchases (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', ticket_no TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  company TEXT DEFAULT '', product TEXT DEFAULT '', site TEXT DEFAULT '', site_owner TEXT DEFAULT '', transport_by TEXT DEFAULT '',
  truck_owner TEXT DEFAULT '', truck TEXT DEFAULT '', driver TEXT DEFAULT '', uom TEXT DEFAULT '',
  qty REAL DEFAULT 0, unit_cost REAL DEFAULT 0, cost REAL DEFAULT 0,
  trans_unit_cost REAL DEFAULT 0, trans_cost REAL DEFAULT 0,
  total REAL DEFAULT 0, method TEXT DEFAULT '', time TEXT DEFAULT '', overtime INTEGER DEFAULT 0,
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_raw_purchases_co_date ON raw_purchases (company, date DESC);

CREATE TABLE IF NOT EXISTS fuel_intakes (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', ticket_no TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  company TEXT DEFAULT '', fuel_type TEXT DEFAULT '', item TEXT DEFAULT '', equipment TEXT DEFAULT '', driver TEXT DEFAULT '',
  litres REAL DEFAULT 0, odometer REAL, hours REAL, location TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_fuel_intakes_co_date ON fuel_intakes (company, date DESC);

CREATE TABLE IF NOT EXISTS fuel_malfunctions (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', ticket_no TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  company TEXT DEFAULT '', item TEXT DEFAULT 'Diesel', discrepancy_type TEXT DEFAULT 'Malfunction',
  litres REAL DEFAULT 0, equipment TEXT DEFAULT '', driver TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_by_email TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_fuel_malfunctions_co_date ON fuel_malfunctions (company, date DESC);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
  category TEXT DEFAULT '', subcategory TEXT DEFAULT '', supplier TEXT DEFAULT '', equipment TEXT DEFAULT '', method TEXT DEFAULT '',
  qty REAL DEFAULT 0, gross_amount REAL DEFAULT 0, discount REAL DEFAULT 0, amount REAL DEFAULT 0, reference TEXT DEFAULT '',
  for_equipment INTEGER DEFAULT 0, item_summary TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_expenses_co_date ON expenses (company, date DESC);

CREATE TABLE IF NOT EXISTS expense_items (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', expense_id TEXT DEFAULT '', expense_ref TEXT DEFAULT '',
  date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '', supplier TEXT DEFAULT '',
  category TEXT DEFAULT '', subcategory TEXT DEFAULT '', item_name TEXT DEFAULT '',
  qty REAL DEFAULT 1, uom TEXT DEFAULT '', unit_cost REAL DEFAULT 0, net_unit_cost REAL DEFAULT 0, gross_line_total REAL DEFAULT 0, line_discount REAL DEFAULT 0, line_total REAL DEFAULT 0,
  allocation_mode TEXT DEFAULT '', target_equipment TEXT DEFAULT '', warehouse_location TEXT DEFAULT '',
  historical_consumed INTEGER DEFAULT 0,
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_expense_items_co_date ON expense_items (company, date DESC);

CREATE TABLE IF NOT EXISTS recurring_expenses (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  company TEXT DEFAULT '', supplier TEXT DEFAULT '', category TEXT DEFAULT '', subcategory TEXT DEFAULT '',
  item TEXT DEFAULT '', frequency TEXT DEFAULT 'Monthly', currency TEXT DEFAULT 'USD',
  amount REAL DEFAULT 0, usd_amount REAL DEFAULT 0, lbp_amount REAL DEFAULT 0,
  method TEXT DEFAULT 'Credit', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '',
  equipment TEXT DEFAULT '', status TEXT DEFAULT 'In Force', wb_index INTEGER,
  source TEXT DEFAULT 'workbook', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS customer_receipts (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
  customer TEXT DEFAULT '', method TEXT DEFAULT '', amount REAL DEFAULT 0, discount REAL DEFAULT 0, reference TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_customer_receipts_co_date ON customer_receipts (company, date DESC);

CREATE TABLE IF NOT EXISTS supplier_payments (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
  supplier TEXT DEFAULT '', method TEXT DEFAULT '', amount REAL DEFAULT 0, discount REAL DEFAULT 0, reference TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_co_date ON supplier_payments (company, date DESC);

CREATE TABLE IF NOT EXISTS salary_payments (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', payroll_month TEXT DEFAULT '',
  company TEXT DEFAULT '', staff TEXT DEFAULT '', method TEXT DEFAULT '', amount REAL DEFAULT 0,
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_salary_payments_co_date ON salary_payments (company, date DESC);

CREATE TABLE IF NOT EXISTS price_rules (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', rule_type TEXT DEFAULT '',
  customer TEXT DEFAULT '', supplier TEXT DEFAULT '', product TEXT DEFAULT '', site TEXT DEFAULT '', unit TEXT DEFAULT '',
  unit_price REAL DEFAULT 0, trans_unit_price REAL DEFAULT 0, indiff_price REAL, trans_indiff_price REAL,
  start_date TEXT DEFAULT '', end_date TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_price_rules_co_start ON price_rules (company, start_date DESC);

CREATE TABLE IF NOT EXISTS equipment_defects (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  equipment TEXT DEFAULT '', equipment_category TEXT DEFAULT '', subsystem TEXT DEFAULT '', part_name TEXT DEFAULT '',
  severity TEXT DEFAULT '', status TEXT DEFAULT '', reported_by TEXT DEFAULT '', meter_reading REAL DEFAULT 0,
  description TEXT DEFAULT '', resolved_date TEXT DEFAULT '', linked_part_log TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS equipment_repairs (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
  equipment TEXT DEFAULT '', meter_reading REAL, subsystem TEXT DEFAULT '', repair_source TEXT DEFAULT '',
  status TEXT DEFAULT '', defect_ref TEXT DEFAULT '', supplier TEXT DEFAULT '', external_labor_usd REAL DEFAULT 0,
  outside_parts_usd REAL DEFAULT 0, warehouse_parts_usd REAL DEFAULT 0, total_cost_usd REAL DEFAULT 0,
  items_summary TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS repair_items (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', repair_id TEXT DEFAULT '', repair_ref TEXT DEFAULT '',
  date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '', equipment TEXT DEFAULT '', item_name TEXT DEFAULT '',
  source TEXT DEFAULT '', qty REAL DEFAULT 1, uom TEXT DEFAULT '', unit_cost REAL DEFAULT 0,
  line_total REAL DEFAULT 0, supplier TEXT DEFAULT '', warehouse_location TEXT DEFAULT '',
  entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS equipment_oil_logs (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
  equipment TEXT DEFAULT '', oil_type TEXT DEFAULT '', service_action TEXT DEFAULT '', qty REAL DEFAULT 1,
  uom TEXT DEFAULT '', source TEXT DEFAULT '', hours_reading REAL, odometer_km REAL,
  interval_hours REAL, interval_km REAL, interval_days REAL, cost_usd REAL DEFAULT 0,
  entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS part_movements (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '',
  equipment TEXT DEFAULT '', action_type TEXT DEFAULT '', part_name TEXT DEFAULT '', part_serial TEXT DEFAULT '',
  subsystem TEXT DEFAULT '', qty REAL DEFAULT 1, condition TEXT DEFAULT '', removed_disposition TEXT DEFAULT '',
  storage_location TEXT DEFAULT '', vendor_or_buyer TEXT DEFAULT '', new_part_cost REAL DEFAULT 0,
  repair_cost REAL DEFAULT 0, sale_proceeds REAL DEFAULT 0, defect_ref TEXT DEFAULT '',
  prior_defect_notified INTEGER DEFAULT 0, approved_by TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS warehouse_movements (
  id TEXT PRIMARY KEY, name TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', company TEXT DEFAULT '',
  item_name TEXT DEFAULT '', category TEXT DEFAULT '', uom TEXT DEFAULT '', direction TEXT DEFAULT '', movement_type TEXT DEFAULT '',
  qty REAL DEFAULT 1, unit_cost REAL DEFAULT 0, total_cost REAL DEFAULT 0, warehouse_location TEXT DEFAULT '',
  min_stock REAL DEFAULT 0, equipment TEXT DEFAULT '', ref_type TEXT DEFAULT '', ref_id TEXT DEFAULT '',
  source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '',
  voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '',
  modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '',
  rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}'
);

-- Generic Operational & Universal Tables (shared canonical column envelope + payload_json)
CREATE TABLE IF NOT EXISTS salaries (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', staff TEXT DEFAULT '', amount REAL DEFAULT 0, total REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS vat_invoices (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', customer TEXT DEFAULT '', amount REAL DEFAULT 0, vat REAL DEFAULT 0, total_ttc REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS credit_terms (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', customer TEXT DEFAULT '', credit_days INTEGER DEFAULT 30, credit_limit REAL DEFAULT 0, start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS company_equipment (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', equipment TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS company_drivers (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', driver TEXT DEFAULT '', equipment TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS employments (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', staff TEXT DEFAULT '', role TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', amount REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS attendance (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', staff TEXT DEFAULT '', status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS work_shifts (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS staff_assignments (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', staff TEXT DEFAULT '', role TEXT DEFAULT '', equipment TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS freelance_entries (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', staff TEXT DEFAULT '', amount REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS logistics_allowances (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', staff TEXT DEFAULT '', site TEXT DEFAULT '', amount REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS overtime_rates (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', amount REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS external_movements (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', type TEXT DEFAULT '', method TEXT DEFAULT '', amount REAL DEFAULT 0, usd_amount REAL DEFAULT 0, lbp_amount REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS loans (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', amount REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS loan_settlements (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', amount REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS conversions (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', usd_amount REAL DEFAULT 0, lbp_amount REAL DEFAULT 0, amount REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS jv_partnerships (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', site TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS jv_distributions (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', site TEXT DEFAULT '', amount REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS daily_totals (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', total REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, name TEXT DEFAULT '', company TEXT DEFAULT '', date TEXT DEFAULT '', rep_date TEXT DEFAULT '', category TEXT DEFAULT '', parent_table TEXT DEFAULT '', parent_id TEXT DEFAULT '', amount REAL DEFAULT 0, status TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');

-- Composite (company, date/start_date DESC) indexes across remaining operational tables for O(limit) B-tree seeks
CREATE INDEX IF NOT EXISTS idx_recurring_expenses_co_date ON recurring_expenses (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_equipment_defects_co_date ON equipment_defects (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_equipment_repairs_co_date ON equipment_repairs (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_repair_items_co_date ON repair_items (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_equipment_oil_logs_co_date ON equipment_oil_logs (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_part_movements_co_date ON part_movements (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_warehouse_movements_co_date ON warehouse_movements (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_salaries_co_date ON salaries (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_vat_invoices_co_date ON vat_invoices (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_credit_terms_co_start ON credit_terms (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_company_equipment_co_start ON company_equipment (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_company_drivers_co_start ON company_drivers (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_employments_co_start ON employments (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_co_date ON attendance (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_work_shifts_co_start ON work_shifts (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_staff_assignments_co_start ON staff_assignments (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_freelance_entries_co_date ON freelance_entries (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_logistics_allowances_co_date ON logistics_allowances (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_overtime_rates_co_start ON overtime_rates (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_external_movements_co_date ON external_movements (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_loans_co_date ON loans (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_loan_settlements_co_date ON loan_settlements (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_conversions_co_date ON conversions (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_jv_partnerships_co_start ON jv_partnerships (company, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_jv_distributions_co_date ON jv_distributions (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_totals_co_date ON daily_totals (company, date DESC);
CREATE INDEX IF NOT EXISTS idx_documents_co_date ON documents (company, date DESC);

-- Universal Registries (All BUs)
CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, name TEXT DEFAULT '', official_name TEXT DEFAULT '', company TEXT DEFAULT '', phone TEXT DEFAULT '', contact TEXT DEFAULT '', email TEXT DEFAULT '', address TEXT DEFAULT '', region TEXT DEFAULT '', mof_no TEXT DEFAULT '', vat_registered INTEGER DEFAULT 0, credit_days INTEGER DEFAULT 30, credit_limit REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, name TEXT DEFAULT '', official_name TEXT DEFAULT '', company TEXT DEFAULT '', category TEXT DEFAULT '', phone TEXT DEFAULT '', contact TEXT DEFAULT '', email TEXT DEFAULT '', address TEXT DEFAULT '', region TEXT DEFAULT '', mof_no TEXT DEFAULT '', vat_registered INTEGER DEFAULT 0, standing_discount_pct REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, official_name TEXT DEFAULT '', type TEXT DEFAULT '', uom TEXT DEFAULT '', ton_factor REAL DEFAULT 1.0, list_price REAL DEFAULT 0, input_product TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT DEFAULT '', category TEXT DEFAULT '', subcategory TEXT DEFAULT '', uom TEXT DEFAULT '', unit_cost REAL DEFAULT 0, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS product_types (id TEXT PRIMARY KEY, name TEXT DEFAULT '', uom TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS uoms (id TEXT PRIMARY KEY, name TEXT DEFAULT '', code TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, name TEXT NOT NULL, is_jv INTEGER DEFAULT 0, region TEXT DEFAULT '', supplier TEXT DEFAULT '', customer TEXT DEFAULT '', address TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS regions (id TEXT PRIMARY KEY, name TEXT DEFAULT '', code TEXT DEFAULT '', governorate TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS equipment (id TEXT PRIMARY KEY, name TEXT NOT NULL, plate_no TEXT DEFAULT '', type TEXT DEFAULT '', ownership TEXT DEFAULT '', capacity REAL DEFAULT 0, supplier TEXT DEFAULT '', customer TEXT DEFAULT '', default_driver TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS drivers (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT DEFAULT '', truck_owner TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS staff_members (id TEXT PRIMARY KEY, name TEXT DEFAULT '', father_name TEXT DEFAULT '', father_name_ar TEXT DEFAULT '', full_name_ar TEXT DEFAULT '', mother_name TEXT DEFAULT '', mother_name_ar TEXT DEFAULT '', dob TEXT DEFAULT '', birth_year TEXT DEFAULT '', nationality TEXT DEFAULT '', nationality_ar TEXT DEFAULT '', id_doc_kind TEXT DEFAULT '', reference TEXT DEFAULT '', civil_registry_no TEXT DEFAULT '', civil_registry_place TEXT DEFAULT '', marital_status TEXT DEFAULT '', company TEXT DEFAULT '', role TEXT DEFAULT '', phone TEXT DEFAULT '', nssf_no TEXT DEFAULT '', id_expiry_date TEXT DEFAULT '', work_permit_no TEXT DEFAULT '', work_permit_expiry TEXT DEFAULT '', residency_no TEXT DEFAULT '', residency_expiry TEXT DEFAULT '', renewal_status TEXT DEFAULT '', renewal_receipt_no TEXT DEFAULT '', renewal_submitted_date TEXT DEFAULT '', status TEXT DEFAULT 'Active', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS staff_roles (id TEXT PRIMARY KEY, name TEXT DEFAULT '', category TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS expense_categories (id TEXT PRIMARY KEY, name TEXT DEFAULT '', gl_code TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS expense_subcategories (id TEXT PRIMARY KEY, name TEXT DEFAULT '', category TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS fx_rates (id TEXT PRIMARY KEY, name TEXT DEFAULT '', currency TEXT DEFAULT 'LBP', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', amount REAL DEFAULT 89500, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS vat_rates (id TEXT PRIMARY KEY, name TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', amount REAL DEFAULT 11, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS currencies (id TEXT PRIMARY KEY, name TEXT DEFAULT '', code TEXT DEFAULT '', symbol TEXT DEFAULT '', source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS gl_accounts (id TEXT PRIMARY KEY, name TEXT DEFAULT '', code TEXT DEFAULT '', class_no INTEGER DEFAULT 1, source TEXT DEFAULT '', entered_by TEXT DEFAULT '', entered_at TEXT DEFAULT '', voided INTEGER DEFAULT 0, voided_by TEXT DEFAULT '', voided_at TEXT DEFAULT '', modified_by TEXT DEFAULT '', modified_at TEXT DEFAULT '', notes TEXT DEFAULT '', rev INTEGER DEFAULT 1, payload_json TEXT DEFAULT '{}');

-- ============================================================================
-- 2. Multi-Industry Domain, Biometric, Kiosk, Sync & R2 Metadata Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS edge_kv_store (
  doc_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT DEFAULT '',
  rev INTEGER DEFAULT 1
);

-- Row sync (functions/_lib/row_sync.js): which entry of mfg_web_store changed at which revision. A derived index of
-- the stored document, valid only while store_row_meta.doc_ts equals the document's anchor (its updated_at, its
-- length and a SHA-256 of its text); rebuilt from the document whenever the two differ. vis / pvis / vrev: the
-- fields that decide which seat may see the entry, the earlier ones, and the revision they last changed at.
-- mode: 0 everything off, 1 lighter entries only, 2 both (default), 3 partial answers only; audit_bad above 0
-- switches partial answers off as well.
CREATE TABLE IF NOT EXISTS store_row_index (
  doc_key TEXT NOT NULL,
  bucket TEXT NOT NULL,
  row_id TEXT NOT NULL,
  hash TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  vis TEXT NOT NULL DEFAULT '',
  pvis TEXT NOT NULL DEFAULT '',
  vrev INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (doc_key, bucket, row_id)
);
CREATE INDEX IF NOT EXISTS idx_store_row_index_rev ON store_row_index (doc_key, rev);

CREATE TABLE IF NOT EXISTS store_row_meta (
  doc_key TEXT PRIMARY KEY,
  epoch TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0,
  doc_ts TEXT NOT NULL DEFAULT '',
  floor_rev INTEGER NOT NULL DEFAULT 0,
  mode INTEGER NOT NULL DEFAULT 2,
  audit_ok INTEGER NOT NULL DEFAULT 0,
  audit_bad INTEGER NOT NULL DEFAULT 0,
  audit_note TEXT,
  updated_at TEXT
);

-- Row store (store-size plan step 2, stage B; functions/_lib/row_store.js): the Manufacturing store one entry per
-- row. store_rows holds the exact JSON text of every entry and top-level part with its order; store_rows_state says
-- how far to trust them. While the head row of edge_kv_store holds the document, the rows are a copy kept in step by
-- every save and compared with it (rows_ok / rows_bad); once it holds a commit record (text starting
-- '#isabi-rows-master '), the rows are the master. mode: 0 rows left alone, 1 kept in step (default).
CREATE TABLE IF NOT EXISTS store_rows (
  doc_key TEXT NOT NULL,
  bucket TEXT NOT NULL,
  row_id TEXT NOT NULL,
  kind INTEGER NOT NULL DEFAULT 0,
  ord INTEGER NOT NULL DEFAULT 0,
  hash TEXT NOT NULL DEFAULT '',
  json TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (doc_key, bucket, row_id)
);

CREATE TABLE IF NOT EXISTS store_rows_state (
  doc_key TEXT PRIMARY KEY,
  mode INTEGER NOT NULL DEFAULT 1,
  master INTEGER NOT NULL DEFAULT 0,
  rows_ts TEXT NOT NULL DEFAULT '',
  rows_ok INTEGER NOT NULL DEFAULT 0,
  rows_bad INTEGER NOT NULL DEFAULT 0,
  rows_note TEXT,
  checked_at TEXT,
  apply_bad INTEGER NOT NULL DEFAULT 0,
  apply_at TEXT,
  fell_back_at TEXT,
  master_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS sentinel_reviews (
  id TEXT PRIMARY KEY,
  rule_id TEXT DEFAULT '',
  company TEXT DEFAULT '',
  baseline_metric REAL DEFAULT 0,
  baseline_secondary REAL DEFAULT 0,
  baseline_badge TEXT DEFAULT '',
  active INTEGER DEFAULT 1,
  checked_by TEXT DEFAULT '',
  checked_by_email TEXT DEFAULT '',
  checked_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  note TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  kind TEXT DEFAULT 'override',
  payload_json TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS staff_biometrics (
  staff_key TEXT PRIMARY KEY,
  company TEXT DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS kiosk_punches (
  id TEXT PRIMARY KEY,
  company TEXT DEFAULT '',
  staff_name TEXT DEFAULT '',
  punch_type TEXT DEFAULT '',
  punched_at TEXT DEFAULT '',
  rev INTEGER DEFAULT 1,
  voided INTEGER DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_kiosk_punches_co_at ON kiosk_punches (company, punched_at DESC);

CREATE TABLE IF NOT EXISTS industry_custom_rows (
  bucket TEXT NOT NULL,
  row_id TEXT NOT NULL,
  company TEXT DEFAULT '',
  rev INTEGER DEFAULT 1,
  voided INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT '',
  payload_json TEXT DEFAULT '{}',
  PRIMARY KEY (bucket, row_id)
);
CREATE INDEX IF NOT EXISTS idx_industry_custom_rows_bucket ON industry_custom_rows (bucket, updated_at DESC);

CREATE TABLE IF NOT EXISTS industry_row_edits (
  edit_key TEXT PRIMARY KEY,
  rev INTEGER DEFAULT 1,
  voided INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT '',
  payload_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS phone_scan_sessions (
  sid TEXT PRIMARY KEY,
  tok TEXT NOT NULL,
  status TEXT DEFAULT 'waiting',
  pages_json TEXT DEFAULT '[]',
  rtc_offer TEXT DEFAULT '',
  rtc_answer TEXT DEFAULT '',
  meta_json TEXT DEFAULT '{}',
  updated_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_phone_scan_updated ON phone_scan_sessions (updated_ms);

CREATE TABLE IF NOT EXISTS document_blobs (
  blob_id TEXT PRIMARY KEY,
  mime_type TEXT DEFAULT 'image/jpeg',
  company TEXT DEFAULT '',
  doc_scope TEXT DEFAULT '',
  size_bytes INTEGER DEFAULT 0,
  r2_key TEXT DEFAULT '',
  data_b64 TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ask_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  surface TEXT DEFAULT 'showcase',
  lang TEXT DEFAULT 'en',
  industry TEXT DEFAULT '',
  query TEXT DEFAULT '',
  reply_title TEXT DEFAULT '',
  ip_hash TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS isabi_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT DEFAULT '',
  company_name TEXT DEFAULT '',
  industry TEXT DEFAULT '',
  scale TEXT DEFAULT '',
  contact TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  lang TEXT DEFAULT 'en',
  created_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS override_audit (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT '',
  caller_user_id TEXT DEFAULT '',
  caller_email TEXT DEFAULT '',
  caller_role TEXT DEFAULT '',
  supervisor_user_id TEXT DEFAULT '',
  supervisor_email TEXT DEFAULT '',
  supervisor_name TEXT DEFAULT '',
  supervisor_role TEXT DEFAULT '',
  company TEXT DEFAULT '',
  form_key TEXT DEFAULT '',
  field_id TEXT DEFAULT '',
  field_label TEXT DEFAULT '',
  unlock_all INTEGER DEFAULT 0,
  record_id TEXT DEFAULT '',
  ip_hash TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_override_audit_co_created ON override_audit (company, created_at DESC);

CREATE TABLE IF NOT EXISTS geo_audit_log (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT 'applied',
  actor_user_id TEXT DEFAULT '',
  actor_email TEXT DEFAULT '',
  actor_name TEXT DEFAULT '',
  actor_role TEXT DEFAULT '',
  source TEXT DEFAULT '',
  industry TEXT DEFAULT 'manufacturing',
  company TEXT DEFAULT '',
  target_type TEXT DEFAULT '',
  target_id TEXT DEFAULT '',
  target_label TEXT DEFAULT '',
  prev_lat REAL,
  prev_lng REAL,
  next_lat REAL,
  next_lng REAL,
  shift_meters REAL,
  detail_json TEXT DEFAULT '{}',
  ip_hash TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_geo_audit_created ON geo_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_geo_audit_co_created ON geo_audit_log (company, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_geo_audit_ind_created ON geo_audit_log (industry, created_at DESC);

CREATE TABLE IF NOT EXISTS geo_gate_suggestions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  resolved_at TEXT DEFAULT '',
  submitter_kind TEXT NOT NULL DEFAULT 'viewer',
  submitter_user_id TEXT DEFAULT '',
  submitter_email TEXT DEFAULT '',
  submitter_name TEXT DEFAULT '',
  submitter_role TEXT DEFAULT '',
  driver_label TEXT DEFAULT '',
  industry TEXT NOT NULL DEFAULT 'manufacturing',
  company TEXT NOT NULL DEFAULT '',
  target_type TEXT NOT NULL DEFAULT 'site',
  site_id TEXT DEFAULT '',
  site_name TEXT NOT NULL DEFAULT '',
  site_category TEXT DEFAULT '',
  existing_lat REAL,
  existing_lng REAL,
  suggested_lat REAL NOT NULL,
  suggested_lng REAL NOT NULL,
  shift_meters REAL,
  accuracy_meters REAL,
  source_url TEXT DEFAULT '',
  access_note TEXT DEFAULT '',
  decider_user_id TEXT DEFAULT '',
  decider_email TEXT DEFAULT '',
  decider_name TEXT DEFAULT '',
  decider_role TEXT DEFAULT '',
  decision_note TEXT DEFAULT '',
  promoted_target_id TEXT DEFAULT '',
  ip_hash TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_geo_gate_status_created ON geo_gate_suggestions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_geo_gate_site ON geo_gate_suggestions (industry, company, site_name, status);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  p256dh TEXT NOT NULL DEFAULT '',
  auth TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'en',
  key_fp TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  last_sent_at TEXT DEFAULT '',
  last_status INTEGER DEFAULT 0,
  fail_count INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id, updated_at);

CREATE TABLE IF NOT EXISTS user_passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_spki TEXT NOT NULL,
  alg INTEGER NOT NULL DEFAULT -7,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  aaguid TEXT NOT NULL DEFAULT '',
  device_label TEXT NOT NULL DEFAULT '',
  backup_eligible INTEGER NOT NULL DEFAULT 0,
  backup_state INTEGER NOT NULL DEFAULT 0,
  uv_verified INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_user_passkeys_user ON user_passkeys (user_id);

CREATE TABLE IF NOT EXISTS passkey_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL DEFAULT 'login',
  user_id TEXT NOT NULL DEFAULT '',
  caller_sid TEXT NOT NULL DEFAULT '',
  challenge_b64u TEXT NOT NULL,
  rp_id TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT '',
  expires_at_ms INTEGER NOT NULL,
  consumed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_passkey_challenges_exp ON passkey_challenges (expires_at_ms);

CREATE TABLE IF NOT EXISTS user_totp (
  user_id TEXT PRIMARY KEY,
  secret_enc TEXT NOT NULL,
  algorithm TEXT NOT NULL DEFAULT 'SHA-1',
  digits INTEGER NOT NULL DEFAULT 6,
  period INTEGER NOT NULL DEFAULT 30,
  last_used_step INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS user_totp_push (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  last_push_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, device_id)
);

CREATE TABLE IF NOT EXISTS user_totp_challenges (
  challenge_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT 'login',
  match_number TEXT NOT NULL DEFAULT '',
  choices_json TEXT NOT NULL DEFAULT '[]',
  claim_hash TEXT NOT NULL DEFAULT '',
  origin_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  is_dummy INTEGER NOT NULL DEFAULT 0,
  approved_by_device TEXT NOT NULL DEFAULT '',
  expires_at_ms INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_user_totp_challenges_user ON user_totp_challenges (user_id, status, expires_at_ms);

CREATE TABLE IF NOT EXISTS user_totp_push_nonces (
  nonce TEXT PRIMARY KEY,
  expires_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS kiosk_totp (
  site_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  subject_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'supervisor',
  secret_enc TEXT NOT NULL DEFAULT '',
  algorithm TEXT NOT NULL DEFAULT 'SHA-256',
  digits INTEGER NOT NULL DEFAULT 6,
  period INTEGER NOT NULL DEFAULT 30,
  last_used_step INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (site_key, scope, subject_id)
);

CREATE TABLE IF NOT EXISTS kiosk_totp_audit (
  id TEXT PRIMARY KEY,
  site_key TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  subject_id TEXT NOT NULL DEFAULT '',
  subject_name TEXT NOT NULL DEFAULT '',
  caller_id TEXT NOT NULL DEFAULT '',
  caller_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  used_step INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'online',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_kiosk_totp_audit_site ON kiosk_totp_audit (site_key, scope, created_at DESC);

-- Who saved the Manufacturing store, and when (owner 2026-11-28; functions/_lib/save_log.js): one line per save
-- through /api/sync with the seat, device, shell, the stamp written and replaced, the row index revision and the
-- entries the save took out. A stamp no line wrote is a write made outside /api/sync. Pruned after 30 days.
CREATE TABLE IF NOT EXISTS store_save_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_key TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  doc_ts TEXT NOT NULL DEFAULT '',
  prev_ts TEXT NOT NULL DEFAULT '',
  row_rev INTEGER,
  seat_id TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  shell TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  removed INTEGER NOT NULL DEFAULT 0,
  removed_ids TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_store_save_log_saved ON store_save_log (doc_key, saved_at);
CREATE INDEX IF NOT EXISTS idx_store_save_log_rev ON store_save_log (doc_key, row_rev);

CREATE TABLE IF NOT EXISTS statutory_filing_seals (
  seal_id TEXT PRIMARY KEY,
  entity_key TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  period_kind TEXT NOT NULL DEFAULT 'month',
  from_date TEXT NOT NULL,
  cutoff_date TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  zip_sha256 TEXT NOT NULL DEFAULT '',
  zip_bytes INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT NOT NULL DEFAULT '',
  enc_b64 TEXT NOT NULL DEFAULT '',
  summary_json TEXT NOT NULL DEFAULT '{}',
  sealed_by_id TEXT NOT NULL DEFAULT '',
  sealed_by_name TEXT NOT NULL DEFAULT '',
  sealed_at TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_statutory_seals_entity ON statutory_filing_seals (entity_key, cutoff_date DESC);

-- ============================================================================
-- External Client Portal Accounts (/app/client/:tenantSlug) - Strict Tenant Isolation
-- ============================================================================

CREATE TABLE IF NOT EXISTS client_tenants (
  tenant_slug TEXT PRIMARY KEY,
  client_name TEXT NOT NULL DEFAULT '',
  vertical TEXT NOT NULL DEFAULT '',
  schema_version INTEGER NOT NULL DEFAULT 1,
  r2_key TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS client_users (
  id TEXT PRIMARY KEY,
  tenant_slug TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  pin_code TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'Executive',
  allowed_entities TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active',
  last_login_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_users_tenant_email ON client_users (tenant_slug, email);
CREATE INDEX IF NOT EXISTS idx_client_users_tenant_status ON client_users (tenant_slug, status);

CREATE TABLE IF NOT EXISTS client_sessions (
  id TEXT PRIMARY KEY,
  tenant_slug TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  allowed_entities TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  logged_in_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_client_sessions_tenant_logged ON client_sessions (tenant_slug, logged_in_at DESC);

CREATE TABLE IF NOT EXISTS client_presets (
  id TEXT NOT NULL,
  tenant_slug TEXT NOT NULL,
  name TEXT NOT NULL,
  scope_entity TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, id)
);
CREATE INDEX IF NOT EXISTS idx_client_presets_tenant_updated ON client_presets (tenant_slug, updated_at DESC);

CREATE TABLE IF NOT EXISTS client_store_pins (
  tenant_slug TEXT NOT NULL,
  site_id TEXT NOT NULL,
  entity_key TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, site_id)
);
CREATE INDEX IF NOT EXISTS idx_client_store_pins_tenant ON client_store_pins (tenant_slug, updated_at DESC);

-- ============================================================================
-- Client Billing & Checkout (EDGE_OWNED)
-- ============================================================================

CREATE TABLE IF NOT EXISTS client_invoices (
  id TEXT PRIMARY KEY,
  seq_year INTEGER NOT NULL,
  seq_num INTEGER NOT NULL,
  invoice_number TEXT NOT NULL UNIQUE,
  receipt_number TEXT DEFAULT NULL UNIQUE,
  tenant_slug TEXT NOT NULL DEFAULT '',
  lead_id INTEGER DEFAULT NULL,
  issuer_name TEXT NOT NULL DEFAULT 'ISABI Systems',
  client_name TEXT NOT NULL DEFAULT '',
  client_company TEXT NOT NULL DEFAULT '',
  client_email TEXT NOT NULL DEFAULT '',
  client_phone TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  display_currency TEXT NOT NULL DEFAULT '',
  display_fx_rate TEXT NOT NULL DEFAULT '',
  display_total_minor INTEGER NOT NULL DEFAULT 0,
  line_items_json TEXT NOT NULL DEFAULT '[]',
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_enabled INTEGER NOT NULL DEFAULT 0,
  tax_label TEXT NOT NULL DEFAULT '',
  tax_reg_no TEXT NOT NULL DEFAULT '',
  tax_rate_bps INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  amount_paid_minor INTEGER NOT NULL DEFAULT 0,
  enabled_rails_json TEXT NOT NULL DEFAULT '["whish_transfer"]',
  status TEXT NOT NULL DEFAULT 'sent',
  lang TEXT NOT NULL DEFAULT 'en',
  issue_date TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_retainer INTEGER NOT NULL DEFAULT 0,
  retainer_id TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  token_cipher TEXT NOT NULL DEFAULT '',
  view_count INTEGER NOT NULL DEFAULT 0,
  first_viewed_at TEXT NOT NULL DEFAULT '',
  last_viewed_at TEXT NOT NULL DEFAULT '',
  paid_at TEXT NOT NULL DEFAULT '',
  voided_at TEXT NOT NULL DEFAULT '',
  void_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_client_invoices_status_due ON client_invoices (status, due_date, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_invoices_tenant ON client_invoices (tenant_slug, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_invoices_year_seq ON client_invoices (seq_year, seq_num);

CREATE TABLE IF NOT EXISTS client_payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  rail TEXT NOT NULL DEFAULT 'whish_transfer',
  amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  gateway_fee_minor INTEGER NOT NULL DEFAULT 0,
  net_settled_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending_verification',
  sender_phone TEXT NOT NULL DEFAULT '',
  reference_code TEXT NOT NULL DEFAULT '',
  payer_note TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '',
  proof_r2_key TEXT NOT NULL DEFAULT '',
  proof_mime TEXT NOT NULL DEFAULT '',
  proof_bytes INTEGER NOT NULL DEFAULT 0,
  proof_sha256 TEXT NOT NULL DEFAULT '',
  checkout_url TEXT NOT NULL DEFAULT '',
  gateway_meta_json TEXT NOT NULL DEFAULT '{}',
  verified_by TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '',
  verification_note TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_payments_idem ON client_payments (invoice_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_client_payments_invoice ON client_payments (invoice_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_payments_status ON client_payments (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_payments_rail_ext ON client_payments (rail, external_id);

CREATE TABLE IF NOT EXISTS client_payment_events (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL,
  payment_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'client',
  rail TEXT NOT NULL DEFAULT '',
  device_class TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'en',
  dedupe_key TEXT DEFAULT NULL UNIQUE,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_client_payment_events_inv ON client_payment_events (invoice_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_payment_events_type ON client_payment_events (event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS client_workbooks (
  tenant_slug TEXT PRIMARY KEY,
  file_name TEXT NOT NULL DEFAULT '',
  r2_snapshot_key TEXT NOT NULL DEFAULT '',
  r2_xlsx_key TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  row_counts_json TEXT NOT NULL DEFAULT '{}',
  as_of TEXT NOT NULL DEFAULT '',
  uploaded_by TEXT NOT NULL DEFAULT '',
  uploaded_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS client_user_totp (
  tenant_slug TEXT NOT NULL,
  user_id TEXT NOT NULL,
  secret_enc TEXT NOT NULL DEFAULT '',
  pending_secret_enc TEXT NOT NULL DEFAULT '',
  pending_expires_at_ms INTEGER NOT NULL DEFAULT 0,
  algorithm TEXT NOT NULL DEFAULT 'SHA-1',
  digits INTEGER NOT NULL DEFAULT 6,
  period INTEGER NOT NULL DEFAULT 30,
  last_used_step INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, user_id)
);

CREATE TABLE IF NOT EXISTS client_user_passkeys (
  id TEXT PRIMARY KEY,
  tenant_slug TEXT NOT NULL,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_spki TEXT NOT NULL,
  alg INTEGER NOT NULL DEFAULT -7,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  aaguid TEXT NOT NULL DEFAULT '',
  device_label TEXT NOT NULL DEFAULT '',
  backup_eligible INTEGER NOT NULL DEFAULT 0,
  backup_state INTEGER NOT NULL DEFAULT 0,
  uv_verified INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_client_user_passkeys_seat ON client_user_passkeys (tenant_slug, user_id);

CREATE TABLE IF NOT EXISTS client_auth_challenges (
  id TEXT PRIMARY KEY,
  tenant_slug TEXT NOT NULL,
  purpose TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  caller_sid TEXT NOT NULL DEFAULT '',
  challenge_b64u TEXT NOT NULL DEFAULT '',
  rp_id TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '',
  expires_at_ms INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_client_auth_challenges_exp ON client_auth_challenges (expires_at_ms);

CREATE TABLE IF NOT EXISTS client_retainer_schedules (
  id TEXT PRIMARY KEY,
  tenant_slug TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL DEFAULT '',
  client_company TEXT NOT NULL DEFAULT '',
  client_email TEXT NOT NULL DEFAULT '',
  client_phone TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT 'ISABI Systems Monthly Subscription',
  seats INTEGER NOT NULL DEFAULT 1,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  display_currency TEXT NOT NULL DEFAULT '',
  display_fx_rate TEXT NOT NULL DEFAULT '',
  enabled_rails_json TEXT NOT NULL DEFAULT '["whish_transfer"]',
  billing_day INTEGER NOT NULL DEFAULT 1,
  next_due_date TEXT NOT NULL DEFAULT '',
  remind_days_before INTEGER NOT NULL DEFAULT 5,
  auto_issue INTEGER NOT NULL DEFAULT 1,
  auto_send_email INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  lang TEXT NOT NULL DEFAULT 'en',
  notes TEXT NOT NULL DEFAULT '',
  last_issued_period TEXT NOT NULL DEFAULT '',
  last_invoice_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_client_retainers_status_due ON client_retainer_schedules (status, next_due_date);
CREATE INDEX IF NOT EXISTS idx_client_retainers_tenant ON client_retainer_schedules (tenant_slug, status);

CREATE TABLE IF NOT EXISTS billing_bridge_tickets (
  ticket_hash TEXT PRIMARY KEY,
  actor TEXT NOT NULL DEFAULT 'platform_owner',
  user_id TEXT NOT NULL DEFAULT '',
  tenant_slug TEXT NOT NULL DEFAULT '',
  http_method TEXT NOT NULL DEFAULT 'GET',
  target_path TEXT NOT NULL DEFAULT '',
  step_up_ok INTEGER NOT NULL DEFAULT 0,
  expires_at_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_billing_bridge_exp ON billing_bridge_tickets (expires_at_ms);

CREATE TABLE IF NOT EXISTS client_aggregator_mappings (
  tenant_slug TEXT NOT NULL,
  entity_key TEXT NOT NULL DEFAULT '*',
  mapping_key TEXT NOT NULL,
  platform_name TEXT NOT NULL DEFAULT '',
  column_map_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, entity_key, mapping_key)
);
CREATE INDEX IF NOT EXISTS idx_client_agg_mappings_tenant ON client_aggregator_mappings (tenant_slug, updated_at DESC);

CREATE TABLE IF NOT EXISTS client_aggregator_statements (
  id TEXT NOT NULL,
  tenant_slug TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  period TEXT NOT NULL,
  platform_key TEXT NOT NULL,
  platform_name TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  rows_json TEXT NOT NULL DEFAULT '[]',
  summary_json TEXT NOT NULL DEFAULT '{}',
  uploaded_by TEXT NOT NULL DEFAULT '',
  uploaded_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, id)
);
CREATE INDEX IF NOT EXISTS idx_client_agg_stmts_scope ON client_aggregator_statements (tenant_slug, entity_key, period DESC);

-- Claim lifecycle of one uploaded statement batch (one row per statement once its status is changed;
-- no row means Open Claim). settled_amount is in the statement currency. Deleting the statement deletes this row.
CREATE TABLE IF NOT EXISTS client_aggregator_claims (
  tenant_slug TEXT NOT NULL,
  statement_id TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open_claim',
  currency TEXT NOT NULL DEFAULT '',
  settled_amount REAL NOT NULL DEFAULT 0,
  credit_note_ref TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  history_json TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, statement_id)
);
CREATE INDEX IF NOT EXISTS idx_client_agg_claims_scope ON client_aggregator_claims (tenant_slug, entity_key, status);

-- Adviser commentary of a client workspace (period letter, note on a finding, note on a store). title/body/lang are
-- the platform owner's working copy; pub_* is the copy client seats read, set only on publish (published_at = '' means
-- nothing is published). entity_key '*' is the whole workspace: only seats with every entity read it.
CREATE TABLE IF NOT EXISTS client_advisory_notes (
  tenant_slug TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'letter',
  entity_key TEXT NOT NULL DEFAULT '*',
  period TEXT NOT NULL DEFAULT '',
  target_key TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT 'en',
  pub_title TEXT NOT NULL DEFAULT '',
  pub_body TEXT NOT NULL DEFAULT '',
  pub_lang TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT '',
  author_role TEXT NOT NULL DEFAULT 'adviser',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  rev TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, id)
);
CREATE INDEX IF NOT EXISTS idx_client_adv_notes_scope ON client_advisory_notes (tenant_slug, entity_key, kind, period DESC);

-- Tracked actions of a client workspace. A roadmap action of the baseline seed gets a row here once it is changed
-- (no row means the seed's own values); origin 'adviser' rows were added by the platform owner. An action never
-- changes company. metric_json holds the linked metric with its baseline and target. edited = 1 once the platform
-- owner saved the action's definition: until then a roadmap action reads title, date and metric from the seed.
CREATE TABLE IF NOT EXISTS client_actions (
  tenant_slug TEXT NOT NULL,
  id TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'adviser',
  title TEXT NOT NULL DEFAULT '',
  track TEXT NOT NULL DEFAULT '',
  owner_role TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'not_started',
  finding_code TEXT NOT NULL DEFAULT '',
  metric_json TEXT NOT NULL DEFAULT '{}',
  archived INTEGER NOT NULL DEFAULT 0,
  edited INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  rev TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, id)
);
CREATE INDEX IF NOT EXISTS idx_client_actions_scope ON client_actions (tenant_slug, entity_key, status);

-- One row per change to a tracked action (created, status, note, edited, archived, restored), written in the same
-- batch as the change. Never updated or deleted.
CREATE TABLE IF NOT EXISTS client_action_events (
  tenant_slug TEXT NOT NULL,
  id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  changes_json TEXT NOT NULL DEFAULT '[]',
  actor TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_slug, id)
);
CREATE INDEX IF NOT EXISTS idx_client_action_events_action ON client_action_events (tenant_slug, action_id, at DESC);

-- Ask ISABI investigation accounting. Preserve across seed exports.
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
