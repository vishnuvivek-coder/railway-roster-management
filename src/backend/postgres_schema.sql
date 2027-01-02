-- ============================================================================
-- RAILWAY ROSTER MANAGER - POSTGRESQL SCHEMA DEFINITION
-- Compatible with PostgreSQL 14+ (Render PostgreSQL, Neon, Supabase, RDS, Local)
-- Generated as a complete SQLite & MySQL parity schema (29 tables)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. USERS TABLE (Authentication & Admin Approval)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  pin_hash TEXT,
  role TEXT NOT NULL DEFAULT 'Staff',
  status TEXT NOT NULL DEFAULT 'PENDING',
  staff_id INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  approved_at TEXT,
  approved_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_users_staff_id ON users(staff_id);

-- ----------------------------------------------------------------------------
-- 2. STAFF PINS TABLE (Authoritative 4-digit PIN storage per PF Number)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_pins (
  pf_no TEXT PRIMARY KEY,
  staff_id INTEGER,
  pin_hash TEXT,
  failed_attempts INTEGER DEFAULT 0,
  locked_until TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_staff_pins_staff ON staff_pins(staff_id);

-- ----------------------------------------------------------------------------
-- 3. CATEGORIES TABLE (Roster Cadre Definitions: COR, TTI, Ladies, LR)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT UNIQUE NOT NULL,
  cycle_length INTEGER NOT NULL,
  anchor_date TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- 4. LINK SETS TABLE (Published & Draft Rotation Schedules)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS link_sets (
  id SERIAL PRIMARY KEY,
  category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published',
  effective_from TEXT,
  effective_to TEXT DEFAULT '9999-12-31',
  cloned_from_id INTEGER REFERENCES link_sets(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_link_sets_cat ON link_sets(category_id);
CREATE INDEX IF NOT EXISTS idx_link_sets_status ON link_sets(status);

-- ----------------------------------------------------------------------------
-- 5. LINKS TABLE (Cyclic Train Duty Rotations & Beats)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS links (
  id SERIAL PRIMARY KEY,
  category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  link_number INTEGER NOT NULL,
  train_numbers TEXT,
  from_station TEXT,
  to_station TEXT,
  coaches TEXT,
  is_rest INTEGER DEFAULT 0,
  effective_from TEXT NOT NULL,
  effective_to TEXT DEFAULT '9999-12-31',
  set_type TEXT DEFAULT '2-Day Set',
  set_name TEXT,
  link_set_id INTEGER REFERENCES link_sets(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'published'
);

CREATE INDEX IF NOT EXISTS idx_links_cat_link ON links(category_id, link_number);
CREATE INDEX IF NOT EXISTS idx_links_set ON links(link_set_id);

-- ----------------------------------------------------------------------------
-- 6. SLOT CUSTOMIZATIONS TABLE (Daily Summary Slot Display Labels)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS slot_customizations (
  custom_key TEXT PRIMARY KEY,
  first_train TEXT,
  last_train TEXT,
  first_coach TEXT,
  last_coach TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- ----------------------------------------------------------------------------
-- 7. STAFF TABLE (Active Roster Members)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  designation TEXT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  row_position INTEGER NOT NULL,
  active INTEGER DEFAULT 1,
  join_date TEXT,
  leave_date TEXT,
  pf_no TEXT DEFAULT '07323475',
  bill_unit TEXT DEFAULT '0910629',
  pay_amount INTEGER DEFAULT 68000,
  doa TEXT DEFAULT '05/08/2000',
  hq_station TEXT DEFAULT 'GNT',
  rest_day TEXT,
  t_code_no TEXT DEFAULT '7133',
  hrms_id TEXT DEFAULT '',
  seniority_no INTEGER,
  pin_hash TEXT,
  is_relieved INTEGER DEFAULT 0,
  relieved_note TEXT,
  cug_number TEXT,
  contact_number TEXT,
  email TEXT,
  signature_data TEXT,
  signature_updated_at TEXT,
  UNIQUE(category_id, row_position)
);

CREATE INDEX IF NOT EXISTS idx_staff_cat_pos ON staff(category_id, row_position);
CREATE INDEX IF NOT EXISTS idx_staff_active ON staff(active);
CREATE INDEX IF NOT EXISTS idx_staff_pf ON staff(pf_no);

-- ----------------------------------------------------------------------------
-- 8. OVERRIDES TABLE (Daily Duty Adjustments, Substitutes, Leave, CR)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS overrides (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER,
  date TEXT NOT NULL,
  original_link_number INTEGER,
  overridden_link_number INTEGER,
  reason TEXT NOT NULL,
  created_by TEXT DEFAULT 'Admin',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  status TEXT DEFAULT 'DUTY',
  substitute_staff_id INTEGER,
  substitute_name TEXT,
  target_category_id INTEGER,
  leave_type TEXT,
  advance_train_no TEXT,
  is_advance_duty INTEGER DEFAULT 0,
  shifted_place TEXT,
  extra_train_no TEXT,
  is_extra INTEGER DEFAULT 0,
  shifted_from_link INTEGER,
  shifted_from_train TEXT,
  from_station TEXT,
  to_station TEXT,
  train_out TEXT,
  coach_out TEXT,
  train_return TEXT,
  coach_return TEXT,
  duty_label TEXT,
  duty_type TEXT,
  notes TEXT,
  UNIQUE(staff_id, date)
);

CREATE INDEX IF NOT EXISTS idx_overrides_date_staff ON overrides(date, staff_id);
CREATE INDEX IF NOT EXISTS idx_overrides_sub_date ON overrides(substitute_staff_id, date);

-- ----------------------------------------------------------------------------
-- 9. LEAVE REQUESTS TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS leave_requests (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER,
  date TEXT NOT NULL,
  from_date TEXT,
  to_date TEXT,
  type TEXT NOT NULL,
  swap_staff_id INTEGER,
  status TEXT DEFAULT 'PENDING',
  reason TEXT,
  approved_by TEXT,
  approved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_leave_staff ON leave_requests(staff_id);
CREATE INDEX IF NOT EXISTS idx_leave_status ON leave_requests(status);

-- ----------------------------------------------------------------------------
-- 10. AUDIT LOGS TABLE (Immutable System Event History & Undo Snapshots)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  user_role TEXT,
  action_type TEXT,
  description TEXT,
  timestamp TEXT DEFAULT CURRENT_TIMESTAMP,
  undo_data TEXT,
  is_undone INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action_type);

-- ----------------------------------------------------------------------------
-- 11. DUTY REGISTER ENTRY & STAFF JUNCTION TABLES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS duty_register_entry (
  id SERIAL PRIMARY KEY,
  date TEXT NOT NULL,
  page_number INTEGER,
  train_out TEXT,
  coach_out TEXT,
  train_return TEXT,
  coach_return TEXT,
  duty_label TEXT,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_duty_reg_date ON duty_register_entry(date);

CREATE TABLE IF NOT EXISTS duty_register_staff (
  entry_id INTEGER REFERENCES duty_register_entry(id) ON DELETE CASCADE,
  staff_id INTEGER,
  UNIQUE(entry_id, staff_id)
);

CREATE INDEX IF NOT EXISTS idx_duty_reg_staff_sid ON duty_register_staff(staff_id);

-- ----------------------------------------------------------------------------
-- 12. TA ENTRIES TABLE (Monthly Travelling Allowance Journals)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ta_entries (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER,
  month_year TEXT NOT NULL,
  duty_date TEXT,
  date_str TEXT NOT NULL,
  train_no TEXT,
  from_station TEXT,
  to_station TEXT,
  dep_time TEXT,
  arr_time TEXT,
  ta_a1 TEXT,
  ta_a TEXT,
  ta_b1 TEXT,
  ta_ord TEXT,
  days_claiming_ta DOUBLE PRECISION,
  object_of_journey TEXT DEFAULT 'MANNING AC COACHES',
  remarks TEXT,
  row_order INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ta_entries_staff_month ON ta_entries(staff_id, month_year);

-- ----------------------------------------------------------------------------
-- 13. NDA ENTRIES TABLE (Night Duty Allowance Claims)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS nda_entries (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER,
  month_year TEXT NOT NULL,
  date_str TEXT NOT NULL,
  train_no TEXT,
  sched_dep TEXT,
  sched_arr TEXT,
  act_dep TEXT,
  act_arr TEXT,
  from_station TEXT,
  to_station TEXT,
  night_hours DOUBLE PRECISION,
  row_order INTEGER DEFAULT 0,
  is_manual_row INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_nda_entries_staff_month ON nda_entries(staff_id, month_year);

-- ----------------------------------------------------------------------------
-- 14. DIARY ENTRIES TABLE (EFT & Staff Monthly Diaries)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS diary_entries (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER,
  month_year TEXT NOT NULL,
  date_str TEXT NOT NULL,
  train_no TEXT,
  dep_time TEXT,
  arr_time TEXT,
  from_station TEXT,
  to_station TEXT,
  eft_from TEXT,
  eft_to TEXT,
  total_issued INTEGER,
  no_of_cases INTEGER,
  collected_rs DOUBLE PRECISION,
  gst_cases INTEGER,
  gst_amount DOUBLE PRECISION,
  total_amount DOUBLE PRECISION,
  remit_station TEXT,
  remit_mr_no TEXT,
  remit_date TEXT,
  remit_amount DOUBLE PRECISION,
  row_order INTEGER DEFAULT 0,
  is_manual_row INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_diary_entries_staff_month ON diary_entries(staff_id, month_year);

-- ----------------------------------------------------------------------------
-- 15. ACTUAL TRAIN RUNS CACHE (NTES & Live Tracker Historical Timings)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS actual_train_runs (
  id SERIAL PRIMARY KEY,
  train_no TEXT NOT NULL,
  run_date TEXT NOT NULL,
  station_code TEXT NOT NULL,
  sched_arr TEXT,
  sched_dep TEXT,
  act_arr TEXT,
  act_dep TEXT,
  delay_arr_mins INTEGER DEFAULT 0,
  delay_dep_mins INTEGER DEFAULT 0,
  source TEXT DEFAULT 'NTES',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(train_no, run_date, station_code)
);

CREATE INDEX IF NOT EXISTS idx_train_runs_date_no ON actual_train_runs(run_date, train_no);

-- ----------------------------------------------------------------------------
-- 16. MUSTER RECORDS TABLE (Daily Attendance Grid: L, P, R, CR, O, etc.)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS muster_records (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  remarks TEXT,
  updated_by TEXT DEFAULT 'Admin',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(staff_id, date)
);

CREATE INDEX IF NOT EXISTS idx_muster_date_staff ON muster_records(date, staff_id);
CREATE INDEX IF NOT EXISTS idx_muster_staff_date ON muster_records(staff_id, date);

-- ----------------------------------------------------------------------------
-- 17. DAILY EARNINGS ENTRIES TABLE (Checking & Cash Remittance Ledger)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS daily_earnings_entries (
  id SERIAL PRIMARY KEY,
  date TEXT NOT NULL,
  category_id INTEGER,
  staff_id INTEGER,
  staff_name TEXT NOT NULL,
  designation TEXT DEFAULT 'TTI',
  depot_title TEXT DEFAULT 'GNT ATY-1D2',
  twt_nc INTEGER DEFAULT 0,
  twt_fare DOUBLE PRECISION DEFAULT 0,
  twt_penalty DOUBLE PRECISION DEFAULT 0,
  ir_nc INTEGER DEFAULT 0,
  ir_fare DOUBLE PRECISION DEFAULT 0,
  ir_penalty DOUBLE PRECISION DEFAULT 0,
  ubl_nc INTEGER DEFAULT 0,
  ubl_amt DOUBLE PRECISION DEFAULT 0,
  gst DOUBLE PRECISION DEFAULT 0,
  z652_nc INTEGER DEFAULT 0,
  z652_amt DOUBLE PRECISION DEFAULT 0,
  oc_nc INTEGER DEFAULT 0,
  oc_amt DOUBLE PRECISION DEFAULT 0,
  duty TEXT,
  remarks TEXT,
  row_order INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(date, staff_id)
);

CREATE INDEX IF NOT EXISTS idx_daily_earnings_date_staff ON daily_earnings_entries(date, staff_id);

-- ----------------------------------------------------------------------------
-- 18. LR DUTY COMPLETIONS TABLE (Sign-off & Mandatory Rest Calculations)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lr_duty_completions (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL,
  last_train_no TEXT,
  from_station TEXT DEFAULT '---',
  to_station TEXT DEFAULT 'GNT',
  arrival_date TEXT NOT NULL,
  arrival_time TEXT NOT NULL,
  rest_hours_required INTEGER DEFAULT 12,
  notes TEXT,
  updated_by TEXT DEFAULT 'Admin',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(staff_id, arrival_date)
);

CREATE INDEX IF NOT EXISTS idx_lr_duty_arr_date ON lr_duty_completions(arrival_date);

-- ----------------------------------------------------------------------------
-- 19. TRAIN TA & NDA RULES TABLE (Configured Rates & Timings per Beat)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS train_ta_nda_rules (
  id SERIAL PRIMARY KEY,
  category_id INTEGER NOT NULL,
  link_number INTEGER NOT NULL,
  train_number TEXT NOT NULL,
  ta_percentage DOUBLE PRECISION DEFAULT 0.7,
  ta_amount INTEGER DEFAULT 560,
  nda_hours DOUBLE PRECISION DEFAULT 0,
  nda_amount INTEGER DEFAULT 0,
  absence_hours DOUBLE PRECISION DEFAULT 0,
  remarks TEXT,
  actual_arr_time TEXT,
  sched_arr_time TEXT,
  extra_next_day_ta DOUBLE PRECISION DEFAULT 0,
  ntes_status TEXT,
  updated_by TEXT DEFAULT 'Admin',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(category_id, link_number, train_number)
);

-- ----------------------------------------------------------------------------
-- 20. LR SHEET RECORDS TABLE (Daily Relief Duty Sheet)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lr_sheet_records (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  duty_code TEXT NOT NULL,
  remarks TEXT,
  updated_by TEXT DEFAULT 'Admin',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(staff_id, date)
);

CREATE INDEX IF NOT EXISTS idx_lr_sheet_date_staff ON lr_sheet_records(date, staff_id);
CREATE INDEX IF NOT EXISTS idx_lr_sheet_staff_date ON lr_sheet_records(staff_id, date);

-- ----------------------------------------------------------------------------
-- 21. FEEDBACKS & GRIEVANCE TABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS feedbacks (
  id SERIAL PRIMARY KEY,
  user_id INTEGER,
  user_name TEXT,
  role TEXT DEFAULT 'Staff',
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  rating INTEGER DEFAULT 5,
  contact_info TEXT,
  status TEXT DEFAULT 'OPEN',
  admin_response TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- ----------------------------------------------------------------------------
-- 22. TA APPROVALS TABLE (Admin Claim Verification Workflow)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ta_approvals (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL,
  month_year TEXT NOT NULL,
  duty_date TEXT NOT NULL,
  date_str TEXT NOT NULL,
  link_number INTEGER,
  train_no TEXT,
  from_station TEXT,
  to_station TEXT,
  dep_time TEXT,
  arr_time TEXT,
  absence_hours DOUBLE PRECISION,
  ta_percentage DOUBLE PRECISION,
  da_rate DOUBLE PRECISION DEFAULT 800,
  claim_amount DOUBLE PRECISION,
  status TEXT DEFAULT 'PENDING',
  approved_by TEXT,
  approved_at TEXT,
  rejection_reason TEXT,
  object_of_journey TEXT DEFAULT 'MANNING AC COACHES',
  remarks TEXT,
  row_order INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(staff_id, duty_date, train_no, from_station, to_station)
);

CREATE INDEX IF NOT EXISTS idx_ta_approvals_staff_duty_date ON ta_approvals(staff_id, duty_date);
CREATE INDEX IF NOT EXISTS idx_ta_approvals_month_staff ON ta_approvals(month_year, staff_id);
CREATE INDEX IF NOT EXISTS idx_ta_approvals_status ON ta_approvals(status);

-- ----------------------------------------------------------------------------
-- 23. NON-DAILY TRAINS TABLE (Weekly / Bi-weekly Express Beats)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS non_daily_trains (
  id SERIAL PRIMARY KEY,
  day_of_week TEXT NOT NULL,
  train_number TEXT NOT NULL,
  last_day_train_number TEXT,
  departure_station TEXT,
  departure_time TEXT,
  arrival_station TEXT,
  arrival_time TEXT,
  coaches TEXT DEFAULT 'SL / AC',
  last_day_coaches TEXT DEFAULT 'SL / AC',
  from_date TEXT,
  to_date TEXT,
  total_days INTEGER DEFAULT 2,
  remarks TEXT,
  assigned_staff_id INTEGER,
  assigned_staff_name TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_non_daily_day ON non_daily_trains(day_of_week);
CREATE INDEX IF NOT EXISTS idx_non_daily_staff ON non_daily_trains(assigned_staff_id);

-- ----------------------------------------------------------------------------
-- 24. SENIORITY LIST TABLE (Master Directory of Ticket Checking Staff)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS seniority_list (
  id SERIAL PRIMARY KEY,
  sl_no INTEGER UNIQUE NOT NULL,
  name TEXT NOT NULL,
  designation TEXT NOT NULL,
  cug_number TEXT,
  contact_number TEXT,
  pf_number TEXT,
  email TEXT,
  desg_rank INTEGER,
  hierarchy_tier INTEGER,
  working_designation TEXT,
  hrms_id TEXT,
  depot TEXT,
  working_station TEXT,
  joining_date_depot TEXT,
  actually_working_depot TEXT,
  pay_level TEXT,
  pay_grade TEXT,
  basic_pay TEXT,
  gross_amount TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_seniority_desg ON seniority_list(designation);
CREATE INDEX IF NOT EXISTS idx_seniority_tier ON seniority_list(hierarchy_tier);

-- ----------------------------------------------------------------------------
-- 25. ROSTER VERSIONS TABLE (Historical Snapshots of Link Allocations)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS roster_versions (
  id SERIAL PRIMARY KEY,
  version_code TEXT NOT NULL,
  name TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT DEFAULT '9999-12-31',
  status TEXT DEFAULT 'ACTIVE',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_rv_dates ON roster_versions(effective_from, effective_to);

-- ----------------------------------------------------------------------------
-- 26. STAFF ROSTER ASSIGNMENTS TABLE (Date-effective Staff-to-Link Slots)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_roster_assignments (
  id SERIAL PRIMARY KEY,
  roster_version_id INTEGER,
  staff_id INTEGER,
  category_id INTEGER,
  row_position INTEGER NOT NULL,
  staff_name TEXT,
  designation TEXT,
  pf_no TEXT,
  rest_day TEXT,
  is_vacant INTEGER DEFAULT 0,
  effective_from TEXT NOT NULL,
  effective_to TEXT DEFAULT '9999-12-31',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sra_version ON staff_roster_assignments(roster_version_id);
CREATE INDEX IF NOT EXISTS idx_sra_staff_dates ON staff_roster_assignments(staff_id, effective_from, effective_to);

-- ----------------------------------------------------------------------------
-- 27. SMS NOTIFICATIONS TABLE (Daily Duty SMS Dispatch Log)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sms_notifications (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER,
  staff_name TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  duty_date TEXT NOT NULL,
  train_no TEXT NOT NULL,
  route TEXT,
  dep_time TEXT,
  timing_source TEXT DEFAULT 'NTES',
  has_changes INTEGER DEFAULT 0,
  change_details TEXT,
  message_body TEXT NOT NULL,
  status TEXT DEFAULT 'SENT',
  gateway_sid TEXT,
  error_message TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sms_date ON sms_notifications(duty_date);
CREATE INDEX IF NOT EXISTS idx_sms_staff ON sms_notifications(staff_id);
CREATE INDEX IF NOT EXISTS idx_sms_status ON sms_notifications(status);

-- ----------------------------------------------------------------------------
-- 28. GENERAL SUMMARY CUM REMITTANCE TABLE (Monthly EFT & Cash Remittance)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS general_summary_remittance (
  id SERIAL PRIMARY KEY,
  staff_id INTEGER NOT NULL,
  month_year TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(staff_id, month_year)
);

CREATE INDEX IF NOT EXISTS idx_gsr_staff ON general_summary_remittance(staff_id);
CREATE INDEX IF NOT EXISTS idx_gsr_month ON general_summary_remittance(month_year);
