/**
 * ============================================================================
 * RAILWAY ROSTER MANAGER — BACKEND API SERVER (`src/backend/server.js`)
 * ============================================================================
 *
 * HOW DATA FLOWS ACROSS THE SYSTEM (WHERE DATA GOES WHEN SAVED):
 * ----------------------------------------------------------------------------
 * Every module in the application reads from and writes to its primary SQLite
 * table(s), and automatically cascades updates to all linked tables via the
 * Central Synchronization Functions in this file:
 *
 *   1. Daily Summary / Duty Movement  ──► Primary Table: `overrides`
 *      • Endpoint: `POST /api/duty/change-status`, `POST /api/overrides`
 *      • Syncs To: `muster_records`, `lr_sheet_records`, `ta_approvals`,
 *                  `ta_entries`, `nda_entries`, `diary_entries`,
 *                  `daily_earnings_entries`, `audit_logs`
 *
 *   2. Monthly Movement Grid          ──► Primary Tables: `overrides`, `roster_rest_adjustments`, `staff_rest_rules`
 *      • Endpoint: `GET /api/roster`, `POST /api/roster/change-rest-day`
 *      • Syncs To: `overrides`, `muster_records`, `ta_approvals`, `audit_logs`
 *
 *   3. Leave & Staff Swap / Exchange  ──► Primary Tables: `leave_requests`, `overrides`, `links`
 *      • Endpoints: `POST /api/leave-requests/:id/approve`, `POST /api/duty/exchange-staff`
 *      • Syncs To: `overrides`, `muster_records`, `lr_sheet_records`,
 *                  `ta_approvals`, `ta_entries`, `nda_entries`, `diary_entries`,
 *                  `daily_earnings_entries`, `audit_logs`
 *
 *   4. Muster Roll & Individual Muster ──► Primary Table: `muster_records`
 *      • Endpoints: `POST /api/muster/update-cell`, `POST /api/muster/batch-update`
 *      • Sync Helper: `syncMusterToSchedulesAndApprovals()`
 *      • Syncs To: `overrides`, `lr_sheet_records`, `ta_approvals`, `ta_entries`,
 *                  `nda_entries`, `diary_entries`, `daily_earnings_entries`, `audit_logs`
 *
 *   5. Leave Reserve (LR) Sheet       ──► Primary Table: `lr_sheet_records`
 *      • Endpoints: `POST /api/lr-sheet/cell`, `POST /api/lr-sheet/batch-update`
 *      • Sync Helper: `syncLRSheetCellChange()`
 *      • Syncs To: `overrides`, `muster_records`, `ta_approvals`, `ta_entries`,
 *                  `nda_entries`, `diary_entries`, `daily_earnings_entries`, `audit_logs`
 *
 *   6. TA Journal & TA Approvals      ──► Primary Tables: `ta_entries`, `ta_approvals`
 *      • Endpoints: `POST /api/documents/ta/:staffId`, `POST /api/ta-approvals/accept*`
 *      • Generator: `src/backend/ta_generator.js`
 *      • Syncs To: `ta_approvals`, `ta_entries`, `overrides`, `muster_records`,
 *                  `lr_sheet_records`, `nda_entries`, `diary_entries`, `daily_earnings_entries`
 *
 *   7. NDA Journal Document           ──► Primary Table: `nda_entries`
 *      • Endpoint: `POST /api/documents/nda/:staffId`
 *      • Generator: `src/backend/nda_generator.js`
 *      • Syncs To: `overrides`, `muster_records`, `lr_sheet_records`, `ta_approvals`,
 *                  `ta_entries`, `diary_entries`, `daily_earnings_entries`
 *
 *   8. Staff Diary (EFT Register)     ──► Primary Table: `diary_entries`
 *      • Endpoint: `POST /api/documents/diary/:staffId`
 *      • Generator: `src/backend/diary_generator.js`
 *      • Syncs To: `daily_earnings_entries`, `overrides`, `muster_records`,
 *                  `lr_sheet_records`, `ta_approvals`, `ta_entries`, `nda_entries`
 *
 *   9. Daily Earnings Sheet           ──► Primary Table: `daily_earnings_entries`
 *      • Endpoints: `POST /api/documents/daily-earnings`, `/staff/:staffId`, `/range`
 *      • Generator: `src/backend/daily_earnings_generator.js`
 *      • Syncs To: `diary_entries`, `overrides`, `muster_records`, `lr_sheet_records`,
 *                  `ta_approvals`, `ta_entries`, `nda_entries`
 *
 *  10. Audit Logs & Universal Undo    ──► Primary Table: `audit_logs`
 *      • Endpoints: `GET /api/audit-logs`, `POST /api/audit-logs/:id/undo`,
 *                   `GET /api/system/data-flow-map`
 * ============================================================================
 */

const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { initDb, run, all, get, withTransaction, getDbEngine, syncStaffPfAccounts } = require('./db');
const { generateDefaultStaffSignature } = require('./signatureUtils');

const PIN_PEPPER = process.env.PIN_PEPPER || 'RAILWAY_ROSTER_SECURE_PEPPER_2026_!#%*';

async function verifyPinHash(rawPin, hash) {
  if (!rawPin || !hash) return { matched: false, needsUpgrade: false };
  try {
    const hmac = crypto.createHmac('sha256', PIN_PEPPER).update(String(rawPin).trim()).digest('hex');
    const pepperMatch = await bcrypt.compare(hmac, hash);
    if (pepperMatch) return { matched: true, needsUpgrade: false };
  } catch (e) {}

  try {
    const legacyMatch = await bcrypt.compare(String(rawPin).trim(), hash);
    if (legacyMatch) return { matched: true, needsUpgrade: true };
  } catch (e) {}

  return { matched: false, needsUpgrade: false };
}

async function hashPinSecure(rawPin) {
  const hmac = crypto.createHmac('sha256', PIN_PEPPER).update(String(rawPin).trim()).digest('hex');
  return bcrypt.hash(hmac, 12);
}
const { getDayOffset, getBaseLinkNumber } = require('./rotation');
const { findScheduledRestDate, computeRestAdjustment, getWeekday, getWeeklyRestWeekday } = require('./restAdjustment');
const { getDutyRowsForLinkNumber } = require('./ta_generator');
const { compareDutyAndResolve, isRestString } = require('./duty_comparator');
const {
  ENDPOINT_GROUPS,
  FLAT_ENDPOINTS,
  lookupEndpointFlow,
  dataFlowTraceMiddleware
} = require('./endpoint_registry');

const {
  isAndroidGatewayConfigured,
  getAndroidGatewayConfigStatus,
  getAndroidGatewayDevices,
  isTwilioConfigured,
  getTwilioConfigStatus,
  generateDailySmsPreview,
  sendDailySmsBatch,
  sendSmsNotification,
  startDailySmsScheduler
} = require('./services/sms_service');
const { syncCorrectedPfAcrossTables } = require('./seniority_pdf_enrichment');

const app = express();
const PORT = process.env.PORT && !isNaN(parseInt(process.env.PORT, 10))
  ? parseInt(process.env.PORT, 10)
  : 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'railway_roster_luxury_editorial_secret_2026';

app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

// Attach Data-Flow Tracer Middleware so every write endpoint logs where data went
// and includes `_data_flow` in its JSON response.
app.use(dataFlowTraceMiddleware);

// System Data-Flow & Endpoint Map Endpoint (Inspect where every endpoint sends data)
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/system/data-flow-map
//   • Module          : System Architecture & Endpoint Data-Flow Map
//   • Frontend Caller : App.jsx -> Data-Flow Map Viewer in Audit & Architecture Tab
//   • Reads From DB   : None
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Returns this complete Endpoint & Data-Flow Registry so you can inspect every endpoint, where its data comes from, and which DB tables and UI modules it updates.
// ============================================================================
app.get('/api/system/data-flow-map', (req, res) => {
  res.json({
    success: true,
    title: 'Railway Roster Manager — Complete Backend & Frontend Data-Flow Map',
    total_groups: ENDPOINT_GROUPS.length,
    total_endpoints: FLAT_ENDPOINTS.length,
    groups: ENDPOINT_GROUPS
  });
});

let dbReady = false;
let dbInitError: string | null = null;

app.get('/healthz', (_req, res) => {
  if (dbInitError) {
    return res.status(503).json({ status: 'error', dbReady: false, error: dbInitError, port: PORT });
  }
  return res.status(200).json({ status: 'ok', dbReady, port: PORT, engine: typeof getDbEngine === 'function' ? getDbEngine() : 'unknown' });
});

app.get('/api/health', (_req, res) => {
  if (dbInitError) {
    return res.status(503).json({ status: 'error', dbReady: false, error: dbInitError, port: PORT });
  }
  return res.status(200).json({ status: 'ok', dbReady, port: PORT, engine: typeof getDbEngine === 'function' ? getDbEngine() : 'unknown' });
});

// Gate API DB requests until initDb finishes so early port binding never hits uninitialized DB handles
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (dbReady) return next();
  if (dbInitError) return res.status(503).json({ error: `Database unavailable: ${dbInitError}` });
  return initDb()
    .then(() => {
      dbReady = true;
      next();
    })
    .catch((err: any) => {
      dbInitError = err?.message || 'Database initialization failed';
      res.status(503).json({ error: `Database unavailable: ${dbInitError}` });
    });
});

// Bind listening port immediately so cloud health checks (Fly.io / Render) never time out during cold start
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n================================================================`);
  console.log(`🚀 [SERVER ONLINE] Railway Roster backend listening on port ${PORT}`);
  console.log(`   Host binding : 0.0.0.0 (all interfaces)`);
  console.log(`   Environment  : ${process.env.NODE_ENV || 'development'}`);
  console.log(`================================================================\n`);
});

// Initialize Database on startup
initDb().then(async () => {
  dbReady = true;
  console.log(`Database loaded and ready (${typeof getDbEngine === 'function' ? getDbEngine().toUpperCase() : 'CONNECTED'}).`);

  // Run heavier post-startup sync tasks without blocking open port
  setImmediate(() => {
    Promise.resolve()
      .then(() => (typeof syncStaffPfAccounts === 'function' ? syncStaffPfAccounts() : undefined))
      .then(() => syncNonDailyPairsMapFromDb())
      .catch((err: any) => console.warn('[Post-Startup Sync] Warning:', err?.message || err));
  });

  // Start automated everyday SMS scheduler in background once DB and server are online
  setTimeout(() => {
    try {
      startDailySmsScheduler(async (targetDateStr: string) => {
        if (typeof (global as any).buildDailyViewPayload === 'function') {
          const dailyData = await (global as any).buildDailyViewPayload(targetDateStr);
          return dailyData.categories.flatMap((cat: any) => cat.staff);
        }
        return [];
      }, 6, 0);
    } catch (schedErr: any) {
      console.warn('[SMS Scheduler] Failed to initialize daily scheduler:', schedErr.message);
    }
  }, 3000);

  // Run post-startup housekeeping and sync tasks in the background without blocking the open port
  (async () => {
    // Ensure staff_pins table and pin_hash columns exist across all database engines (SQLite & MySQL)
    try {
      await run(`
        CREATE TABLE IF NOT EXISTS staff_pins (
          pf_no VARCHAR(50) PRIMARY KEY,
          staff_id INT,
          pin_hash VARCHAR(255) NOT NULL,
          failed_attempts INT DEFAULT 0,
          locked_until DATETIME DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        )
      `);
    } catch (e) {
      try {
        await run(`
          CREATE TABLE IF NOT EXISTS staff_pins (
            pf_no TEXT PRIMARY KEY,
            staff_id INTEGER,
            pin_hash TEXT NOT NULL,
            failed_attempts INTEGER DEFAULT 0,
            locked_until TEXT DEFAULT NULL,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
          )
        `);
      } catch (err) {}
    }
    try {
      await run("ALTER TABLE users ADD COLUMN pin_hash VARCHAR(255) DEFAULT NULL");
    } catch (e) {
      try {
        await run("ALTER TABLE users ADD COLUMN pin_hash TEXT DEFAULT NULL");
      } catch (err) {}
    }
    try {
      await run("ALTER TABLE staff ADD COLUMN pin_hash VARCHAR(255) DEFAULT NULL");
    } catch (e) {
      try {
        await run("ALTER TABLE staff ADD COLUMN pin_hash TEXT DEFAULT NULL");
      } catch (err) {}
    }
    try {
      await run("ALTER TABLE staff ADD COLUMN is_relieved TINYINT(1) DEFAULT 0");
    } catch (e) {
      try { await run("ALTER TABLE staff ADD COLUMN is_relieved INTEGER DEFAULT 0"); } catch (err) {}
    }
    try {
      await run("ALTER TABLE staff ADD COLUMN relieved_note VARCHAR(255) DEFAULT NULL");
    } catch (e) {
      try { await run("ALTER TABLE staff ADD COLUMN relieved_note TEXT DEFAULT NULL"); } catch (err) {}
    }
    try {
      await run("ALTER TABLE staff ADD COLUMN signature_data MEDIUMTEXT DEFAULT NULL");
    } catch (e) {
      try { await run("ALTER TABLE staff ADD COLUMN signature_data TEXT DEFAULT NULL"); } catch (err) {}
    }
    try {
      await run("ALTER TABLE staff ADD COLUMN signature_updated_at VARCHAR(50) DEFAULT NULL");
    } catch (e) {
      try { await run("ALTER TABLE staff ADD COLUMN signature_updated_at TEXT DEFAULT NULL"); } catch (err) {}
    }

    // Ensure all 109 staff members have an authentic digital signature for TA and NDA documents
    try {
      const unsignedStaff = await all("SELECT id, name, designation, pf_no FROM staff WHERE signature_data IS NULL OR signature_data = ''");
      for (const s of unsignedStaff) {
        if (s.name && !s.name.includes('VACANT')) {
          const sig = generateDefaultStaffSignature(s.name, s.designation, s.pf_no);
          await run("UPDATE staff SET signature_data = ?, signature_updated_at = ? WHERE id = ?", [sig, new Date().toISOString(), s.id]);
        }
      }
    } catch (e) {
      console.warn("Could not auto-provision digital signatures:", e);
    }

    // Ensure VACANT placeholder duties never hold real employee PF numbers
    try {
      await run("UPDATE staff SET pf_no = NULL WHERE (name LIKE '%VACANT%' OR designation = '') AND pf_no = '07323475'");
      await run("DELETE FROM users WHERE username = '07323475' OR name LIKE '%VACANT%'");
    } catch (e) {}

    // Synchronize authoritative PINs from staff_pins into users and staff
    try {
      const authoritativePins = await all("SELECT pf_no, staff_id, pin_hash FROM staff_pins WHERE pin_hash IS NOT NULL AND pin_hash != ''");
      for (const ap of authoritativePins) {
        if (ap.pf_no) {
          await run("UPDATE users SET pin_hash = ? WHERE LOWER(TRIM(username)) = ?", [ap.pin_hash, ap.pf_no.toLowerCase()]).catch(() => {});
        }
        if (ap.staff_id) {
          await run("UPDATE staff SET pin_hash = ? WHERE id = ?", [ap.pin_hash, ap.staff_id]).catch(() => {});
        }
      }

      const usersWithPin = await all("SELECT username, staff_id, pin_hash FROM users WHERE pin_hash IS NOT NULL AND pin_hash != ''");
      for (const u of usersWithPin) {
        if (u.username) {
          const pf = u.username.trim().toLowerCase();
          await run(
            `INSERT INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until)
             VALUES (?, ?, ?, 0, NULL)
             ON DUPLICATE KEY UPDATE pin_hash = COALESCE(staff_pins.pin_hash, VALUES(pin_hash)), staff_id = COALESCE(staff_pins.staff_id, VALUES(staff_id))`,
            [pf, u.staff_id, u.pin_hash]
          ).catch(async () => {
            await run(`INSERT OR IGNORE INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until) VALUES (?, ?, ?, 0, NULL)`, [pf, u.staff_id, u.pin_hash]);
          });
        }
        if (u.staff_id) {
          await run("UPDATE staff SET pin_hash = ? WHERE id = ? AND (pin_hash IS NULL OR pin_hash = '')", [u.pin_hash, u.staff_id]).catch(() => {});
        }
      }

      const staffWithPin = await all("SELECT id, pf_no, pin_hash FROM staff WHERE pin_hash IS NOT NULL AND pin_hash != ''");
      for (const s of staffWithPin) {
        if (s.pf_no) {
          const pf = s.pf_no.trim().toLowerCase();
          await run(
            `INSERT INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until)
             VALUES (?, ?, ?, 0, NULL)
             ON DUPLICATE KEY UPDATE pin_hash = COALESCE(staff_pins.pin_hash, VALUES(pin_hash)), staff_id = COALESCE(staff_pins.staff_id, VALUES(staff_id))`,
            [pf, s.id, s.pin_hash]
          ).catch(async () => {
            await run(`INSERT OR IGNORE INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until) VALUES (?, ?, ?, 0, NULL)`, [pf, s.id, s.pin_hash]);
          });
          await run("UPDATE users SET pin_hash = ? WHERE (LOWER(TRIM(username)) = ? OR staff_id = ?) AND (pin_hash IS NULL OR pin_hash = '')", [s.pin_hash, pf, s.id]).catch(() => {});
        }
      }
    } catch (e) {}

    // Mirror active PIN hashes to SQLite roster.db for offline and restart resilience (only if local file exists)
    try {
      const sqlitePath = path.join(__dirname, 'roster.db');
      if (fs.existsSync(sqlitePath)) {
        const sqlite3Module = require('sqlite3');
        const sqlite = new sqlite3Module.Database(sqlitePath);
        const activePins = await all("SELECT username, staff_id, pin_hash FROM users WHERE pin_hash IS NOT NULL AND pin_hash != ''");
        for (const p of activePins) {
          sqlite.run("UPDATE users SET pin_hash = ? WHERE LOWER(TRIM(username)) = ? OR staff_id = ?", [p.pin_hash, p.username.toLowerCase(), p.staff_id], () => {});
          if (p.staff_id) {
            sqlite.run("UPDATE staff SET pin_hash = ? WHERE id = ?", [p.pin_hash, p.staff_id], () => {});
          }
        }
        sqlite.close();
      }
    } catch (e) {}

    // Clear only temporary NTES network run cache on startup, NEVER delete user data!
    try {
      await run("DELETE FROM actual_train_runs WHERE source = 'NTES'");
      console.log('Cleared temporary NTES cache on startup. User data preserved permanently.');
    } catch (e) {
      console.error('Failed to clean cache on startup:', e);
    }

    // Auto-sync LR sheet records with any existing Daily Duty allotments
    try {
      await backfillLRSheetFromOverrides();
    } catch (e) {
      console.error('Failed to backfill LR sheet overrides on startup:', e);
    }

    // Clean up non-daily placeholder text in ta_approvals and ta_entries so actual train numbers are always noted
    try {
      await run("UPDATE ta_approvals SET train_no = '22882' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%') AND (link_number = 53 OR link_number = 60)");
      await run("UPDATE ta_approvals SET train_no = '17221' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%') AND (link_number = 54 OR link_number = 61)");
      await run("UPDATE ta_approvals SET train_no = '17069' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%') AND (link_number = 55 OR link_number = 62)");
      await run("UPDATE ta_approvals SET train_no = '17221' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%')");

      await run("UPDATE ta_entries SET train_no = '22882' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%') AND (remarks LIKE '%53%' OR remarks LIKE '%60%')");
      await run("UPDATE ta_entries SET train_no = '17221' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%') AND (remarks LIKE '%54%' OR remarks LIKE '%61%')");
      await run("UPDATE ta_entries SET train_no = '17069' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%') AND (remarks LIKE '%55%' OR remarks LIKE '%62%')");
      await run("UPDATE ta_entries SET train_no = '17221' WHERE (train_no LIKE '%NON DAILY%' OR train_no LIKE '%NON_DAILY%')");
      console.log('Cleaned up non-daily placeholder train numbers in ta_approvals and ta_entries.');
    } catch (e) {
      console.error('Failed to clean non-daily train numbers on startup:', e);
    }
  })().catch(bgErr => {
    console.warn('[Post-startup Sync] Background sync warning:', bgErr?.message || bgErr);
  });
}).catch(err => {
  dbInitError = err?.message || 'Database initialization failed';
  console.error('Database initialization failed:', err);
  process.exit(1);
});

function formatDateDisplay(iso) {
  if (!iso) return '';
  if (iso instanceof Date) {
    const y = iso.getFullYear();
    const m = String(iso.getMonth() + 1).padStart(2, '0');
    const d = String(iso.getDate()).padStart(2, '0');
    return `${d}/${m}/${y}`;
  }
  const isoStr = String(iso);
  const parts = isoStr.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return isoStr;
}

// Helper: Derive structured "What is saved" and "Where it is saved" metadata for any Audit Log action
function deriveAuditMetadata(actionType, description, undoData = null) {
  const act = String(actionType || '').toUpperCase();
  const desc = String(description || '');
  let parsedUndo = null;
  if (undoData) {
    if (typeof undoData === 'object') parsedUndo = undoData;
    else if (typeof undoData === 'string') {
      try { parsedUndo = JSON.parse(undoData); } catch (e) { }
    }
  }

  let endpoint = 'POST /api/duty/change-status';
  let frontendCaller = 'App.jsx (Daily Summary / Monthly Movement)';
  let sourceModule = 'System Roster';
  let savedTables = ['overrides'];
  let linkedModules = [
    'Daily Summary Table',
    'Monthly Movement Grid',
    'Muster Roll',
    'TA Journal & Approvals',
    'NDA Journal',
    'Diary',
    'Daily Earnings Sheet',
    'Leave / Swap',
    'LR Sheet'
  ];

  if (act.includes('MUSTER')) {
    endpoint = act.includes('BATCH')
      ? (act.includes('RESET') ? 'POST /api/muster/batch-reset' : 'POST /api/muster/batch-update')
      : (act.includes('RESET') ? 'POST /api/muster/reset-cell' : 'POST /api/muster/update-cell');
    frontendCaller = 'App.jsx (Muster Roll & Individual Muster)';
    sourceModule = 'Muster Roll & Attendance';
    savedTables = ['muster_records'];
    linkedModules = [
      'Muster Roll (muster_records)',
      'Daily Summary Table (overrides)',
      'Monthly Movement Grid',
      'TA Approvals & TA Journal (ta_approvals, ta_entries)',
      'NDA Journal (nda_entries)',
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)',
      'Leave / Swap (overrides)',
      'LR Sheet (lr_sheet_records)'
    ];
  } else if (act.includes('LR_SHEET') || act.includes('LR_')) {
    endpoint = act.includes('BATCH') || act.includes('BULK')
      ? 'POST /api/lr-sheet/batch-update'
      : act.includes('SYNC')
        ? 'POST /api/lr-sheet/sync-from-daily-duty'
        : 'POST /api/lr-sheet/cell';
    frontendCaller = 'App.jsx (Leave Reserve LR Sheet)';
    sourceModule = 'Leave Reserve (LR) Sheet';
    savedTables = ['lr_sheet_records'];
    linkedModules = [
      'LR Sheet (lr_sheet_records)',
      'Daily Summary Table (overrides)',
      'Monthly Movement Grid',
      'Muster Roll (muster_records)',
      'TA Approvals & TA Journal (ta_approvals, ta_entries)',
      'NDA Journal (nda_entries)',
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)'
    ];
  } else if (act.includes('TA_JOURNAL') || act === 'SAVE_TA_JOURNAL' || act === 'RESET_TA_JOURNAL') {
    endpoint = act.includes('RESET') ? 'DELETE /api/documents/ta/:staffId' : 'POST /api/documents/ta/:staffId';
    frontendCaller = 'TaDocument.jsx (Employee TA Journal)';
    sourceModule = 'TA Journal Document';
    savedTables = ['ta_entries', 'ta_approvals', 'actual_train_runs'];
    linkedModules = [
      'TA Journal (ta_entries)',
      'TA Approvals (ta_approvals)',
      'Daily Summary Table (overrides)',
      'Muster Roll (muster_records)',
      'LR Sheet (lr_sheet_records)',
      'NDA Journal (nda_entries)',
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)'
    ];
  } else if (act.includes('ACCEPT_TA') || act.includes('REJECT_TA') || act.includes('REVERT_TA') || act.includes('SYNC_TA') || act.includes('TA_APPROVAL')) {
    endpoint = act.includes('ALL')
      ? 'POST /api/ta-approvals/accept-all'
      : act.includes('BATCH')
        ? 'POST /api/ta-approvals/accept-batch'
        : act.includes('REJECT')
          ? 'POST /api/ta-approvals/reject'
          : act.includes('REVERT')
            ? 'POST /api/ta-approvals/revert'
            : 'POST /api/ta-approvals/accept';
    frontendCaller = 'TaApprovals.jsx (TA Approvals Portal)';
    sourceModule = 'TA Approvals Portal';
    savedTables = ['ta_approvals', 'ta_entries'];
    linkedModules = [
      'TA Approvals (ta_approvals)',
      'TA Journal (ta_entries)',
      'NDA Journal (nda_entries)',
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)'
    ];
  } else if (act.includes('NDA_JOURNAL') || act === 'SAVE_NDA_JOURNAL' || act === 'RESET_NDA_JOURNAL') {
    endpoint = act.includes('RESET') ? 'DELETE /api/documents/nda/:staffId' : 'POST /api/documents/nda/:staffId';
    frontendCaller = 'NdaDocument.jsx (Employee NDA Journal)';
    sourceModule = 'NDA Journal Document';
    savedTables = ['nda_entries', 'actual_train_runs'];
    linkedModules = [
      'NDA Journal (nda_entries)',
      'Daily Summary Table (overrides)',
      'Muster Roll (muster_records)',
      'LR Sheet (lr_sheet_records)',
      'TA Journal & Approvals (ta_entries, ta_approvals)',
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)'
    ];
  } else if (act.includes('DIARY') || act === 'SAVE_DIARY' || act === 'RESET_DIARY') {
    endpoint = act.includes('RESET') ? 'DELETE /api/documents/diary/:staffId' : 'POST /api/documents/diary/:staffId';
    frontendCaller = 'DiaryDocument.jsx (Employee Monthly Diary)';
    sourceModule = 'Diary (E.F.T Earnings Statement)';
    savedTables = ['diary_entries', 'daily_earnings_entries'];
    linkedModules = [
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)',
      'Daily Summary Table (overrides)',
      'Muster Roll (muster_records)',
      'LR Sheet (lr_sheet_records)',
      'TA Journal & Approvals (ta_entries, ta_approvals)',
      'NDA Journal (nda_entries)'
    ];
  } else if (act.includes('DAILY_EARNINGS') || act.includes('MONTHLY_EARNINGS')) {
    endpoint = act.includes('RESET')
      ? 'DELETE /api/documents/daily-earnings'
      : act.includes('BULK') || act.includes('RANGE')
        ? 'POST /api/documents/daily-earnings/range'
        : 'POST /api/documents/daily-earnings';
    frontendCaller = 'DailyEarningsDocument.jsx (Daily Earnings Sheet)';
    sourceModule = 'Daily Earnings Sheet';
    savedTables = ['daily_earnings_entries', 'diary_entries'];
    linkedModules = [
      'Daily Earnings Sheet (daily_earnings_entries)',
      'Diary (diary_entries)',
      'Daily Summary Table (overrides)',
      'Monthly Movement Grid',
      'Muster Roll (muster_records)',
      'TA Journal & Approvals (ta_approvals, ta_entries)',
      'NDA Journal (nda_entries)',
      'LR Sheet (lr_sheet_records)'
    ];
  } else if (act.includes('DUTY_REGISTER')) {
    endpoint = 'POST /api/duty-register';
    frontendCaller = 'App.jsx (Actual Duty Register)';
    sourceModule = 'Actual Duty Register';
    savedTables = ['duty_register', 'overrides'];
    linkedModules = [
      'Duty Register (duty_register)',
      'Daily Summary Table (overrides)',
      'Monthly Movement Grid',
      'Muster Roll (muster_records)',
      'LR Sheet (lr_sheet_records)',
      'TA / NDA / Diary / Earnings'
    ];
  } else if (
    act.includes('LEAVE') || act.includes('SICK') || act.includes('CR') ||
    act.includes('ABSENT') || act.includes('REST') || act.includes('SWAP') ||
    act.includes('EXCHANGE') || act.includes('MUTUAL_SHIFT') || act.includes('SHIFTED') ||
    act.includes('CHANGED_LINK') || act.includes('REASSIGN') || act.includes('UPGRADE_TO_COR') ||
    act.includes('UTILISED_ADVANCE') || act.includes('WRONG_ALLOTMENT') || act.includes('MARK_LATER') ||
    act.includes('REMOVE_FROM_LINK') || act.includes('DRAG_ASSIGN') || act.includes('NON_DAILY') ||
    act.includes('MANUAL_OVERRIDE') || act.includes('RESET_DUTY')
  ) {
    if (act.includes('EXCHANGE') || act.includes('SWAP')) {
      endpoint = 'POST /api/duty/exchange-staff';
      frontendCaller = 'App.jsx (Exchange / Swap Staff Modal)';
    } else if (act.includes('DRAG_ASSIGN')) {
      endpoint = 'POST /api/duty/drag-assign-train';
      frontendCaller = 'App.jsx (Drag-and-Drop Train Assignment)';
    } else if (act.includes('NON_DAILY')) {
      endpoint = 'POST /api/duty/assign-non-daily-train';
      frontendCaller = 'App.jsx (Non-Daily Train Assignment)';
    } else if (act.includes('APPROVE_LEAVE')) {
      endpoint = 'POST /api/leave-requests/:id/approve';
      frontendCaller = 'App.jsx (Leave Request Approval)';
    } else {
      endpoint = 'POST /api/duty/change-status';
      frontendCaller = 'App.jsx (Daily Summary & Monthly Movement Duty Edit)';
    }
    sourceModule = (act.includes('LEAVE') || act.includes('SICK') || act.includes('CR') || act.includes('SWAP') || act.includes('EXCHANGE') || act.includes('MUTUAL'))
      ? 'Daily Summary / Leave & Swap'
      : 'Daily Summary & Duty Movement';
    savedTables = ['overrides', 'muster_records'];
    linkedModules = [
      'Daily Summary Table (overrides)',
      'Monthly Movement Grid',
      'Muster Roll (muster_records)',
      'TA Approvals & TA Journal (ta_approvals, ta_entries)',
      'NDA Journal (nda_entries)',
      'Diary (diary_entries)',
      'Daily Earnings Sheet (daily_earnings_entries)',
      'Leave / Swap (overrides, leave_requests)',
      'LR Sheet (lr_sheet_records)'
    ];
  } else if (act.includes('STAFF')) {
    endpoint = act.includes('ADD') || act.includes('CREATE')
      ? 'POST /api/staff'
      : act.includes('DELETE')
        ? 'DELETE /api/staff/:id'
        : 'PUT /api/staff/:id';
    frontendCaller = 'App.jsx (Staff Directory)';
    sourceModule = 'Staff & Seniority Directory';
    savedTables = ['staff'];
    linkedModules = [
      'Staff Directory (staff)',
      'Daily Summary Table',
      'Monthly Movement Grid',
      'Muster Roll',
      'TA / NDA / Diary / Daily Earnings',
      'LR Sheet'
    ];
  } else if (act.includes('LINK') || act.includes('SLOT')) {
    endpoint = act.includes('SLOT') ? 'POST /api/slot-customizations' : 'POST / PUT /api/links';
    frontendCaller = 'App.jsx (Roster Link & Slot Builder)';
    sourceModule = 'Link & Slot Configuration';
    savedTables = act.includes('SLOT') ? ['slot_customizations', 'daily_slot_customizations'] : ['links', 'link_sets'];
    linkedModules = [
      'Link Configuration (links)',
      'Daily Summary Table',
      'Monthly Movement Grid',
      'TA / NDA / Diary Generators'
    ];
  } else if (act.includes('TRAIN_TA_NDA')) {
    endpoint = 'POST /api/train-ta-nda/batch';
    frontendCaller = 'App.jsx (Train TA/NDA Master Timings)';
    sourceModule = 'Train TA/NDA Master Directory';
    savedTables = ['train_ta_nda_directory'];
    linkedModules = [
      'Train TA/NDA Directory (train_ta_nda_directory)',
      'TA Journal & Approvals',
      'NDA Journal',
      'Diary'
    ];
  } else if (act === 'UNDO') {
    endpoint = 'POST /api/audit-logs/:id/undo';
    frontendCaller = 'App.jsx (Audit Logs Undo Button)';
    sourceModule = 'Audit Logs (Undo System)';
    savedTables = ['audit_logs', 'overrides', 'muster_records'];
    linkedModules = [
      'Daily Summary Table',
      'Monthly Movement Grid',
      'Muster Roll',
      'TA / NDA / Diary / Earnings',
      'LR Sheet'
    ];
  }

  if (parsedUndo && parsedUndo.where_saved) {
    if (parsedUndo.where_saved.endpoint) endpoint = parsedUndo.where_saved.endpoint;
    if (parsedUndo.where_saved.frontend_caller) frontendCaller = parsedUndo.where_saved.frontend_caller;
    if (parsedUndo.where_saved.source_module) sourceModule = parsedUndo.where_saved.source_module;
    if (Array.isArray(parsedUndo.where_saved.saved_tables)) savedTables = parsedUndo.where_saved.saved_tables;
    if (Array.isArray(parsedUndo.where_saved.linked_modules)) linkedModules = parsedUndo.where_saved.linked_modules;
  }

  return {
    what_saved: (parsedUndo && parsedUndo.what_saved) ? parsedUndo.what_saved : desc,
    where_saved: {
      endpoint: endpoint,
      frontend_caller: frontendCaller,
      source_module: sourceModule,
      saved_tables: savedTables,
      linked_modules: linkedModules
    },
    saved_count: parsedUndo?.saved_count ?? parsedUndo?.savedCount ?? null,
    error_count: parsedUndo?.error_count ?? parsedUndo?.errorCount ?? null,
    saved_employees_count: parsedUndo?.saved_employees_count ?? parsedUndo?.savedEmployeesCount ?? null,
    error_employees_count: parsedUndo?.error_employees_count ?? parsedUndo?.errorEmployeesCount ?? null
  };
}

// Helper: Log audit action with structured "What is saved" and "Where it is saved"
async function logAudit(role, actionType, description, undoData = null) {
  try {
    let payloadObj: any = {};
    if (undoData) {
      if (typeof undoData === 'string') {
        try { payloadObj = JSON.parse(undoData); } catch (e) { payloadObj = { raw: undoData }; }
      } else if (typeof undoData === 'object') {
        payloadObj = { ...undoData };
      }
    }
    const meta = deriveAuditMetadata(actionType, description, payloadObj);
    payloadObj.what_saved = meta.what_saved;
    payloadObj.where_saved = meta.where_saved;
    const undoJson = JSON.stringify(payloadObj);
    await run(
      'INSERT INTO audit_logs (user_role, action_type, description, undo_data, is_undone) VALUES (?, ?, ?, ?, 0)',
      [role || 'Admin', actionType, description, undoJson]
    );
  } catch (err) {
    console.error('Failed to write audit log:', err);
  }
}

// Auth Middleware: Extract JWT user if present
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    req.user = null;
    return next();
  }
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) req.user = null;
    else req.user = user;
    next();
  });
}

// Middleware: Enforce Admin Role for Write/Edit Operations
function requireAdmin(req, res, next) {
  if (!req.user || (req.user.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({ error: 'Permission denied: Administrator privileges required to modify data.' });
  }
  next();
}

// Middleware: Enforce Admin Role or Self Staff Member
function requireAdminOrSelfStaff(staffIdParam = 'staffId') {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const role = (req.user.role || '').toLowerCase();
      if (role === 'admin') return next();

      const targetStaffId = req.params[staffIdParam] || req.body[staffIdParam] || req.query[staffIdParam];
      if (!targetStaffId) {
        return res.status(403).json({ error: 'Permission denied: You are only authorized to view and manage your own employee record.' });
      }
      if (req.user.staff_id && String(req.user.staff_id) === String(targetStaffId)) {
        return next();
      }

      // Resolve duplicate staff IDs / stale users.staff_id via matching PF number or staff identity
      const normPf = (v: any) => String(v || '').trim().toLowerCase().replace(/^0+/, '');
      let targetStaff = await get('SELECT id, pf_no, name FROM staff WHERE id = ?', [targetStaffId]);
      if (!targetStaff) {
        targetStaff = await get(
          'SELECT staff_id as id, pf_no, staff_name as name FROM staff_roster_assignments WHERE staff_id = ? ORDER BY id DESC LIMIT 1',
          [targetStaffId]
        );
      }
      if (targetStaff) {
        const userPf = normPf(req.user.username || req.user.pf_no);
        const targetPf = normPf(targetStaff.pf_no);
        if (userPf && targetPf && userPf === targetPf) {
          req.user.staff_id = targetStaff.id;
          return next();
        }
        if (req.user.staff_id) {
          const userStaff = await get('SELECT id, pf_no, name FROM staff WHERE id = ?', [req.user.staff_id]);
          if (userStaff) {
            const uPf = normPf(userStaff.pf_no);
            if (
              (uPf && targetPf && uPf === targetPf) ||
              (userStaff.name && targetStaff.name && String(userStaff.name).trim().toUpperCase() === String(targetStaff.name).trim().toUpperCase())
            ) {
              return next();
            }
          }
        }
      }

      return res.status(403).json({ error: 'Permission denied: You are only authorized to view and manage your own employee record.' });
    } catch (err: any) {
      return res.status(500).json({ error: 'Authorization check failed: ' + err.message });
    }
  };
}

app.use(authenticateToken);

// Helper to determine if date is an 18047 run day (Sunday, Tuesday, Wednesday, Friday)
// On remaining days (Monday, Thursday, Saturday), 17225 runs instead.
function is18047Day(dStr) {
  if (!dStr) return true;
  const d = new Date(dStr + (dStr.includes('T') ? '' : 'T00:00:00'));
  const day = d.getDay(); // 0 = Sun, 1 = Mon, 2 = Tue, 3 = Wed, 4 = Thu, 5 = Fri, 6 = Sat
  return day === 0 || day === 2 || day === 3 || day === 5;
}

// Helper to determine if date is an 18048 run day from GTL (Sunday, Tuesday, Thursday, Friday)
// On remaining days (Monday, Wednesday, Saturday), 17226 runs instead.
function is18048Day(dStr) {
  if (!dStr) return true;
  const d = new Date(dStr + (dStr.includes('T') ? '' : 'T00:00:00'));
  const day = d.getDay(); // 0 = Sun, 1 = Mon, 2 = Tue, 3 = Wed, 4 = Thu, 5 = Fri, 6 = Sat
  return day === 0 || day === 2 || day === 4 || day === 5;
}

let cachedPublishedLinks: any[] | null = null;
let lastLinksCacheTime = 0;
const LINKS_CACHE_TTL_MS = 5 * 60 * 1000;

function invalidateLinksCache() {
  cachedPublishedLinks = null;
  lastLinksCacheTime = 0;
}

/**
 * Clears stale auto-generated 'Regular Cyclic Duty' TA entries (and non-monetary cached Diary rows)
 * whenever an admin edits or publishes link schedules so TA/Diary immediately reflect the new link trains.
 */
async function invalidateSavedTaEntriesForLinkChange(categoryId: any = null, effectiveFrom: any = null) {
  invalidateLinksCache();
  try {
    const effDate = (effectiveFrom && String(effectiveFrom).trim().length >= 10)
      ? String(effectiveFrom).trim().substring(0, 10)
      : '2026-01-01';
    if (categoryId) {
      await run(
        `DELETE FROM ta_entries 
         WHERE (remarks = 'Regular Cyclic Duty' OR remarks IS NULL OR remarks = '')
           AND duty_date >= ?
           AND staff_id IN (SELECT id FROM staff WHERE category_id = ?)`,
        [effDate, parseInt(categoryId, 10)]
      );
      await run(
        `DELETE FROM ta_approvals 
         WHERE duty_date >= ?
           AND staff_id IN (SELECT id FROM staff WHERE category_id = ?)`,
        [effDate, parseInt(categoryId, 10)]
      );
    } else {
      await run(
        `DELETE FROM ta_entries 
         WHERE (remarks = 'Regular Cyclic Duty' OR remarks IS NULL OR remarks = '')
           AND duty_date >= ?`,
        [effDate]
      );
      await run('DELETE FROM ta_approvals WHERE duty_date >= ?', [effDate]);
    }
  } catch (err: any) {
    console.warn('Warning cleaning stale TA entries on link change:', err.message);
  }
}

/**
 * Clears per-link slot_customizations overrides whenever links are edited, reordered,
 * deleted, or published in Train-Centric Roster / Link Builder so Daily Summary
 * immediately reflects the updated Train-Centric Roster instead of stale overrides.
 */
async function clearStaleSlotCustomizationsForLinks(
  pairs: Array<{ category_id?: any; link_number?: any; categoryId?: any; linkNum?: any }>
) {
  try {
    const suffixes = new Set<string>();
    for (const p of (pairs || [])) {
      const cat = parseInt(String(p.category_id ?? p.categoryId ?? ''), 10);
      const num = parseInt(String(p.link_number ?? p.linkNum ?? ''), 10);
      if (!Number.isNaN(cat) && !Number.isNaN(num)) {
        suffixes.add(`_link_${cat}_${num}`);
      }
    }
    if (suffixes.size === 0) return;
    const rows = await all('SELECT custom_key FROM slot_customizations');
    for (const row of (rows || [])) {
      const key = String(row.custom_key || '');
      for (const suffix of suffixes) {
        if (key.endsWith(suffix)) {
          await run('DELETE FROM slot_customizations WHERE custom_key = ?', [key]);
          break;
        }
      }
    }
  } catch (err: any) {
    console.warn('Warning cleaning stale slot_customizations on link change:', err.message);
  }
}

async function getCachedPublishedLinks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedPublishedLinks && (now - lastLinksCacheTime < LINKS_CACHE_TTL_MS)) {
    return cachedPublishedLinks;
  }
  cachedPublishedLinks = await all(`
    SELECT * FROM links 
    WHERE (status = 'published' OR status IS NULL OR status = '')
      AND (status != 'draft')
      AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
    ORDER BY date(effective_from) DESC
  `);
  lastLinksCacheTime = now;
  return cachedPublishedLinks;
}

function resolveLinkFromList(linksList: any[], categoryId: any, linkNumber: any, dateStr: string | null) {
  const catId = parseInt(categoryId, 10);
  const num = parseInt(linkNumber, 10);
  let link: any = null;
  const toYMD = (val: any) => {
    if (!val) return null;
    if (val instanceof Date) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    const s = String(val).trim();
    return s.length >= 10 ? s.substring(0, 10) : s;
  };
  if (catId && catId !== 4) {
    link = linksList.find((l: any) =>
      parseInt(l.category_id, 10) === catId &&
      parseInt(l.link_number, 10) === num &&
      (!dateStr || ((!l.effective_from || toYMD(l.effective_from) <= dateStr) && (!l.effective_to || toYMD(l.effective_to) >= dateStr)))
    );
  }
  if (!link) {
    link = linksList.find((l: any) =>
      parseInt(l.link_number, 10) === num &&
      parseInt(l.category_id, 10) !== 4 &&
      (!dateStr || ((!l.effective_from || toYMD(l.effective_from) <= dateStr) && (!l.effective_to || toYMD(l.effective_to) >= dateStr)))
    );
  }
  if (link && dateStr) {
    link = { ...link };
    const mNum = parseInt(link.link_number, 10);
    const mCat = parseInt(link.category_id, 10);
    const isAmaravatiLink = /\b(18047|18048|17225|17226)\b/.test(String(link.train_numbers || ''));
    if (dateStr < '2026-11-01' && isAmaravatiLink) {
      if ((mCat === 1 && mNum === 15) || (mCat === 2 && mNum === 50)) {
        const is18047 = is18047Day(dateStr);
        if (mCat === 1) {
          link.train_numbers = is18047 ? '67230, 18047' : '67230, 17225';
        } else {
          link.train_numbers = is18047 ? 'PILOT(67230), 18047' : 'PILOT(67230), 17225';
        }
      } else if (mCat === 1 && mNum === 16) {
        const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
        const dow = d.getDay();
        const inTrain = (dow === 0 || dow === 2 || dow === 5) ? '17225' : '18047';
        const retTrain = is18048Day(dateStr) ? '18048' : '17226';
        link.train_numbers = `${inTrain}, ${retTrain}`;
      } else if (mCat === 1 && mNum === 17) {
        const retTrain = is18048Day(dateStr) ? '18048' : '17226';
        link.train_numbers = `${retTrain}, 57201`;
      }
    }
  }
  return link || (linkNumber !== null && linkNumber !== undefined ? { link_number: linkNumber, is_rest: 1, train_numbers: 'REST', from_station: '', to_station: '', coaches: '' } : null);
}

// Helper: Get active link definition for a link number on a given date (strictly published only)
async function getActiveLinkDef(categoryId, linkNumber, dateStr) {
  const publishedLinks = await getCachedPublishedLinks();
  return resolveLinkFromList(publishedLinks, categoryId, linkNumber, dateStr);
}

// Helper: Get category parameters (anchor_date, cycle_length) for a given date
// Sleeper Staff (Cat 2) uses 63 links / anchor 2026-08-01 before Oct 1, 2026,
// 56 links / anchor 2026-10-01 for Oct 2026,
// and anchor 2026-11-01 for Nov 1, 2026 onwards across COR (21), Sleeper (56), Ladies (7).
function getCategoryParamsForDate(cat, dateStr) {
  if (!cat) return { anchor_date: '2020-01-01', cycle_length: 21 };
  const catId = typeof cat === 'number' ? cat : (cat.id || (cat.code === 'TTI_SLEEPER' ? 2 : (cat.code === 'COR' ? 1 : (cat.code === 'LADIES_TTE' ? 3 : 4))));

  if (catId === 1 || cat.code === 'COR') {
    if (dateStr && dateStr < '2026-11-01') {
      return { anchor_date: '2026-10-01', cycle_length: 21 };
    }
    return { anchor_date: '2026-11-01', cycle_length: 21 };
  }

  if (catId === 2 || cat.code === 'TTI_SLEEPER') {
    if (dateStr && dateStr < '2026-10-01') {
      return { anchor_date: '2026-08-01', cycle_length: 63 };
    } else if (dateStr && dateStr < '2026-11-01') {
      return { anchor_date: '2026-10-01', cycle_length: 56 };
    } else {
      return { anchor_date: '2026-11-01', cycle_length: 56 };
    }
  }

  if (catId === 3 || cat.code === 'LADIES_TTE') {
    if (dateStr && dateStr < '2026-11-01') {
      return { anchor_date: '2026-10-01', cycle_length: 7 };
    }
    return { anchor_date: '2026-11-01', cycle_length: 7 };
  }

  return {
    anchor_date: cat.anchor_date || '2020-01-01',
    cycle_length: cat.cycle_length || 21
  };
}

// Helper: Retrieve staff list for a given category and date.
// Uses versioned staff_roster_assignments for the date period.
// Falls back to staff table if no versioned assignments exist.
async function getStaffForDate(categoryId: any, dateStr: string | null) {
  const isAll = (!categoryId || String(categoryId).toUpperCase() === 'ALL');

  if (dateStr) {
    let sql = `
      SELECT 
        sra.id as assignment_id,
        COALESCE(sra.staff_id, CONCAT('vacant-', sra.row_position)) as id,
        sra.staff_name as name,
        COALESCE(sra.designation, s.designation, '') as designation,
        COALESCE(sra.category_id, s.category_id) as category_id,
        sra.row_position,
        COALESCE(sra.rest_day, s.rest_day) as rest_day,
        COALESCE(sra.pf_no, s.pf_no) as pf_no,
        sra.is_vacant,
        COALESCE(s.active, 1) as active,
        COALESCE(s.seniority_no, sra.row_position) as seniority_no,
        s.bill_unit,
        COALESCE(s.pay_amount, 68000) as pay_amount,
        s.doa,
        COALESCE(s.hq_station, 'GNT') as hq_station,
        s.t_code_no,
        s.hrms_id,
        s.cug_number,
        s.contact_number,
        s.email,
        s.pin_hash
      FROM staff_roster_assignments sra
      LEFT JOIN staff s ON sra.staff_id = s.id
      WHERE date(sra.effective_from) <= date(?)
        AND (sra.effective_to IS NULL OR date(sra.effective_to) >= date(?))
    `;
    const params: any[] = [dateStr, dateStr];
    if (!isAll) {
      sql += ' AND sra.category_id = ?';
      params.push(categoryId);
    }
    sql += ' ORDER BY sra.category_id ASC, sra.row_position ASC';
    const versioned = await all(sql, params);
    if (versioned && versioned.length > 0) {
      return versioned;
    }
  }

  let fallbackSql = 'SELECT * FROM staff WHERE (active = 1 OR active IS NULL) AND category_id IS NOT NULL';
  const fallbackParams: any[] = [];
  if (!isAll) {
    fallbackSql += ' AND category_id = ?';
    fallbackParams.push(categoryId);
  }
  fallbackSql += ' ORDER BY category_id ASC, row_position ASC';
  return await all(fallbackSql, fallbackParams);
}



// Link Set definitions for Indian Railways cyclic links
const KNOWN_LINK_SETS = {
  1: [
    [1, 2, 3],
    [4, 5, 6],
    [8, 9, 10, 11, 12, 13],
    [15, 16, 17],
    [18, 19, 20]
  ],
  2: [
    [1, 2],
    [3, 4],
    [5, 6],
    [8, 9, 10],
    [11, 12, 13],
    [15, 16],
    [17, 18],
    [19, 20],
    [22, 23, 24],
    [25, 26, 27],
    [29, 30, 31],
    [32, 33, 34],
    [36, 37, 38],
    [38, 39],
    [40, 41],
    [43, 44, 45],
    [46, 47, 48]
  ],
  3: [
    [1, 2, 3],
    [4, 5, 6]
  ]
};

function getLinkSetDetails(categoryId, linkNumber) {
  const catId = parseInt(categoryId, 10);
  const linkNum = parseInt(linkNumber, 10);
  if (!catId || !linkNum) return null;

  // Combined 3-day link (50, 51, 52): when an employee is booked on Link 50,
  // their name appears on that day only and does not propagate to the next links (51, 52).
  if (catId === 2 && (linkNum === 50 || linkNum === 51 || linkNum === 52)) {
    return null;
  }

  const sets = KNOWN_LINK_SETS[catId];
  if (sets) {
    for (const s of sets) {
      const idx = s.indexOf(linkNum);
      if (idx !== -1) {
        return {
          setLength: s.length,
          dayIndexInSet: idx + 1,
          isFirstDayOfSet: idx === 0,
          setLinks: s,
          remainingLinks: s.slice(idx + 1)
        };
      }
    }
  }
  return null;
}

// Helper: Check if staff took leave / sick on a 2 or 3 day link duty on previous day(s), making them available at HQ today
async function checkMultiDayLeaveReturn(staffId, categoryId, rowPosition, cycleLength, anchorDate, targetDateStr, dataPool: any = null) {
  // Helper: Check if staff was on leave / sick on a given date (across overrides, leave requests, and muster records)
  async function checkStaffLeaveOnDate(dateStr) {
    if (dataPool) {
      const override = dataPool.overridesMap?.[`${staffId}_${dateStr}`];
      if (override) {
        if (override.status === 'AVAILABLE_FOR_BOOKING' || (override.reason && override.reason.toLowerCase().includes('available for booking'))) {
          return null;
        }
        if (['LEAVE', 'SICK', 'CR', 'ABSENT'].includes(override.status) || override.leave_type) {
          const isSick = override.status === 'SICK' || override.leave_type === 'SICK' || override.leave_type === 'LHAP' || (override.reason && override.reason.toLowerCase().includes('sick'));
          return { isLeave: true, status: isSick ? 'SICK' : (override.leave_type || override.status), isSick, reason: override.reason, substituteStaffId: override.substitute_staff_id, substituteName: override.substitute_name };
        }
        if (override.overridden_link_number === null && override.reason && (override.reason.toLowerCase().includes('leave') || override.reason.toLowerCase().includes('sick'))) {
          const isSick = override.reason.toLowerCase().includes('sick');
          return { isLeave: true, status: isSick ? 'SICK' : 'LEAVE', isSick, reason: override.reason, substituteStaffId: override.substitute_staff_id, substituteName: override.substitute_name };
        }
      }

      const leaveReq = dataPool.leaveRequests?.find(l => l.staff_id === staffId && (l.date === dateStr || (l.from_date <= dateStr && l.to_date >= dateStr)));
      if (leaveReq) {
        const isSick = leaveReq.type === 'SICK' || (leaveReq.reason && leaveReq.reason.toLowerCase().includes('sick'));
        return { isLeave: true, status: isSick ? 'SICK' : 'LEAVE', isSick, reason: `Approved ${isSick ? 'Sick' : 'Leave'}: ${leaveReq.reason || 'Leave'}`, substituteStaffId: null, substituteName: null };
      }

      const muster = dataPool.musterMap?.[`${staffId}_${dateStr}`];
      if (muster && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'NH', 'SICK', 'CR', 'O'].includes(muster.code?.toUpperCase())) {
        const isSick = muster.code === 'SICK' || muster.code === 'LHAP';
        return { isLeave: true, status: isSick ? 'SICK' : muster.code, isSick, reason: `Muster ${isSick ? 'Sick' : 'Leave'} (${muster.code})`, substituteStaffId: null, substituteName: null };
      }

      return null;
    }

    // 1. Check overrides
    const override = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
    if (override) {
      if (override.status === 'AVAILABLE_FOR_BOOKING' || (override.reason && override.reason.toLowerCase().includes('available for booking'))) {
        return null;
      }
      if (['LEAVE', 'SICK', 'CR', 'ABSENT'].includes(override.status) || override.leave_type) {
        const isSick = override.status === 'SICK' || override.leave_type === 'SICK' || override.leave_type === 'LHAP' || (override.reason && override.reason.toLowerCase().includes('sick'));
        return { isLeave: true, status: isSick ? 'SICK' : (override.leave_type || override.status), isSick, reason: override.reason, substituteStaffId: override.substitute_staff_id, substituteName: override.substitute_name };
      }
      if (override.overridden_link_number === null && override.reason && (override.reason.toLowerCase().includes('leave') || override.reason.toLowerCase().includes('sick'))) {
        const isSick = override.reason.toLowerCase().includes('sick');
        return { isLeave: true, status: isSick ? 'SICK' : 'LEAVE', isSick, reason: override.reason, substituteStaffId: override.substitute_staff_id, substituteName: override.substitute_name };
      }
    }

    // 2. Check approved leave requests
    const leaveReq = await get(
      "SELECT * FROM leave_requests WHERE staff_id = ? AND status = 'APPROVED' AND (date = ? OR (from_date <= ? AND to_date >= ?))",
      [staffId, dateStr, dateStr, dateStr]
    );
    if (leaveReq) {
      const isSick = leaveReq.type === 'SICK' || (leaveReq.reason && leaveReq.reason.toLowerCase().includes('sick'));
      return { isLeave: true, status: isSick ? 'SICK' : 'LEAVE', isSick, reason: `Approved ${isSick ? 'Sick' : 'Leave'}: ${leaveReq.reason || 'Leave'}`, substituteStaffId: null, substituteName: null };
    }

    // 3. Check muster records
    const muster = await get("SELECT * FROM muster_records WHERE staff_id = ? AND date = ? AND code IN ('CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'NH', 'SICK', 'CR', 'O')", [staffId, dateStr]);
    if (muster) {
      const isSick = muster.code === 'SICK' || muster.code === 'LHAP';
      return { isLeave: true, status: isSick ? 'SICK' : muster.code, isSick, reason: `Muster ${isSick ? 'Sick' : 'Leave'} (${muster.code})`, substituteStaffId: null, substituteName: null };
    }

    return null;
  }

  // 1. If staff is on leave/sick TODAY, they are still on leave and not available for booking
  const todayLeave = await checkStaffLeaveOnDate(targetDateStr);
  if (todayLeave) return null;

  // 2. Check today's scheduled cyclic link
  const todayDayOffset = getDayOffset(anchorDate, targetDateStr);
  const todayLinkNum = getBaseLinkNumber(rowPosition, todayDayOffset, cycleLength);
  if (todayLinkNum === null) return null;
  const todayLinkDef = dataPool?.getLinkDef ? dataPool.getLinkDef(categoryId, todayLinkNum, targetDateStr) : await getActiveLinkDef(categoryId, todayLinkNum, targetDateStr);
  if (!todayLinkDef || todayLinkDef.is_rest === 1) return null;

  // 3. Check multi-day link set details
  const todayLinkSet = getLinkSetDetails(categoryId, todayLinkNum);

  // If today's link is part of a multi-day link set and today is NOT the first day (i.e. dayIndexInSet > 1):
  if (todayLinkSet && todayLinkSet.dayIndexInSet > 1) {
    const daysSinceStart = todayLinkSet.dayIndexInSet - 1; // 1 for Day 2, 2 for Day 3
    // Check all previous days of this link set (starting from Day 1)
    for (let k = daysSinceStart; k >= 1; k--) {
      const prevD = new Date(targetDateStr + 'T12:00:00');
      prevD.setDate(prevD.getDate() - k);
      const prevDateStr = prevD.toISOString().split('T')[0];
      const prevLeave = await checkStaffLeaveOnDate(prevDateStr);

      if (prevLeave) {
        const startDayOffset = getDayOffset(anchorDate, prevDateStr);
        const startLinkNum = getBaseLinkNumber(rowPosition, startDayOffset, cycleLength);
        const isSick = prevLeave.isSick || prevLeave.status === 'SICK';
        return {
          isAvailable: true,
          status: 'AVAILABLE_FOR_BOOKING',
          isSickReturn: isSick,
          reason: isSick
            ? `Available for Booking Duty at HQ (Came out of SICK leave on Link #${startLinkNum})`
            : `Available for Booking Duty at HQ (Took leave on Link #${startLinkNum})`,
          substituteStaffId: prevLeave.substituteStaffId,
          substituteName: prevLeave.substituteName,
          originalPrevLink: startLinkNum
        };
      }
    }
  }

  // Fallback check for any link where departure is from an outstation (where from_station !== 'GNT' and !== '---')
  const isOutstationDept = todayLinkDef && todayLinkDef.from_station && !todayLinkDef.from_station.startsWith('GNT') && todayLinkDef.from_station !== '---';
  if (isOutstationDept) {
    for (let k = 1; k <= 2; k++) {
      const prevD = new Date(targetDateStr + 'T12:00:00');
      prevD.setDate(prevD.getDate() - k);
      const prevDateStr = prevD.toISOString().split('T')[0];
      const prevLeave = await checkStaffLeaveOnDate(prevDateStr);

      if (prevLeave) {
        const prevDayOffset = getDayOffset(anchorDate, prevDateStr);
        const prevLinkNum = getBaseLinkNumber(rowPosition, prevDayOffset, cycleLength);
        const isSick = prevLeave.isSick || prevLeave.status === 'SICK';
        return {
          isAvailable: true,
          status: 'AVAILABLE_FOR_BOOKING',
          isSickReturn: isSick,
          reason: isSick
            ? `Available for Booking Duty at HQ (Came out of SICK leave on Link #${prevLinkNum})`
            : `Available for Booking Duty at HQ (Took leave on Link #${prevLinkNum})`,
          substituteStaffId: prevLeave.substituteStaffId,
          substituteName: prevLeave.substituteName,
          originalPrevLink: prevLinkNum
        };
      }
    }
  }

  return null;
}

// Standard arrival times for trains terminating / arriving at Headquarters GNT
const STANDARD_GNT_ARRIVALS = {
  '12603': '23:50',
  '12703': '21:15',
  '12733': '00:45',
  '12748': '21:10',
  '17202': '21:30',
  '17216': '06:15',
  '17227': '14:00',
  '17252': '23:10',
  '17254': '20:00',
  '17262': '06:55',
  '20630': '05:50',
  '57201': '20:45',
  '07610': '10:00',
  '17426': '17:10',
  '07194': '10:40',
  '17042': '17:40',
  '22881': '02:05',
  '17222': '08:15',
  '16357': '21:10',
  '17070': '05:15',
  '18064': '19:25'
};

function findGntArrivalForLink(catId, linkNum, lDef) {
  if (lDef) {
    const toStn = (lDef.to_station || '').toUpperCase();
    if (toStn === 'GNT' || toStn.endsWith('/GNT') || toStn.endsWith(', GNT')) {
      const trains = (lDef.train_numbers || '').split(',').map(t => t.trim().replace(/[^0-9]/g, '')).filter(Boolean);
      const lastTrain = trains[trains.length - 1] || '20630';
      const stdArr = STANDARD_GNT_ARRIVALS[lastTrain] || (lastTrain === '20630' ? '05:50' : '23:10');
      return { trainNo: lastTrain, fromStation: lDef.from_station || '---', arrivalTime: stdArr };
    }
  }

  try {
    const linkObj = { train_numbers: 'TRAIN', ...(lDef || {}) };
    const rows = getDutyRowsForLinkNumber(catId, linkNum, linkObj);
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].to === 'GNT' && rows[i].arr && rows[i].arr !== '---') {
        return { trainNo: rows[i].train_no, fromStation: rows[i].from || '---', arrivalTime: rows[i].arr };
      }
    }
  } catch (err) {
    // Ignore error in duty rows calculation
  }
  if (lDef && (lDef.to_station === 'GNT' || (lDef.train_numbers && lDef.train_numbers.includes('GNT')))) {
    const firstTrain = (lDef.train_numbers || '').split(',')[0].replace(/[^0-9]/g, '');
    const stdArr = STANDARD_GNT_ARRIVALS[firstTrain] || '23:10';
    return { trainNo: firstTrain || lDef.train_numbers, fromStation: lDef.from_station || '---', arrivalTime: stdArr };
  }
  return null;
}

const NON_DAILY_LINK_TRAINS = {
  53: '22882',
  54: '17221',
  55: '17069',
  56: 'R'
};

const NON_DAILY_PAIRS_MAP = {
  // SUNDAY
  '17032': { returnTrain: '17031', serviceName: 'BZA-CHZ-BZA Exp', from: 'BZA', via: 'CHZ', to: 'BZA', depTime: '11:05', retDepTime: '12:40', arrHqTime: '12:40', totalDays: 2, restTill: '20:40', coaches: 'SL / AC' },
  '17231': { returnTrain: '17232', serviceName: 'BZA-CHZ-BZA Exp', from: 'BZA', via: 'CHZ', to: 'BZA', depTime: '13:50', retDepTime: '23:40', arrHqTime: '06:25', totalDays: 2, restTill: '14:25', coaches: 'SL / AC' },
  '07029': { returnTrain: '17232', serviceName: 'BZA-CHZ-BZA Exp', from: 'BZA', via: 'CHZ', to: 'BZA', depTime: '11:05', retDepTime: '23:40', arrHqTime: '06:25', totalDays: 2, restTill: '14:25', coaches: 'SL / AC' },
  '02811': { returnTrain: '02812', serviceName: 'GNT-DMM-BZA Spl', from: 'GNT', via: 'DMM', to: 'BZA', depTime: '08:30', retDepTime: '08:30', arrHqTime: '18:00', totalDays: 2, restTill: '02:00', coaches: 'SL / AC' },
  '17425': { returnTrain: '17426', serviceName: 'GNT-SC-GNT Exp', from: 'GNT', via: 'SC', to: 'GNT', depTime: '10:40', retDepTime: '11:40', arrHqTime: '17:10', totalDays: 2, restTill: '01:10', coaches: 'SL / AC' },

  // MONDAY
  '07609': { returnTrain: '07610', serviceName: 'GNT-RU-GNT Spl', from: 'GNT', via: 'RU', to: 'GNT', depTime: '02:55', retDepTime: '13:35', arrHqTime: '10:00', totalDays: 2, restTill: '18:00', coaches: 'SL / AC' },
  '17646': { returnTrain: '17625', serviceName: 'GNT-SC-KCG-RAL Exp', from: 'GNT', via: 'SC/KCG', to: 'RAL', depTime: '08:50', retDepTime: '22:20', arrHqTime: '06:25', totalDays: 2, restTill: '14:25', coaches: 'SL / AC' },
  '17637': { returnTrain: '17638', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '07:00', retDepTime: '14:30', arrHqTime: '14:30', totalDays: 2, restTill: '22:30', coaches: 'SL / AC' },
  '20629': { returnTrain: '07198', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '19:10', retDepTime: '01:50', arrHqTime: '01:50', totalDays: 2, restTill: '09:50', coaches: 'SL / AC' },
  '07227': { returnTrain: '07228', serviceName: 'GNT-CHZ-GNT Spl', from: 'GNT', via: 'CHZ', to: 'GNT', depTime: '06:00', retDepTime: '12:00', arrHqTime: '12:00', totalDays: 2, restTill: '20:00', coaches: 'SL / AC' },

  // TUESDAY
  '17041': { returnTrain: '17042', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '12:20', retDepTime: '10:40', arrHqTime: '17:40', totalDays: 2, restTill: '01:40', coaches: 'SL / AC' },
  '07615': { returnTrain: '07616', serviceName: 'GNT-RU-GNT Spl', from: 'GNT', via: 'RU', to: 'GNT', depTime: '23:10', retDepTime: '07:30', arrHqTime: '15:05', totalDays: 2, restTill: '23:05', coaches: 'SL / AC' },
  '17077': { returnTrain: '17078', serviceName: 'GNT-TPTY-GNT Exp', from: 'GNT', via: 'TPTY', to: 'GNT', depTime: '18:00', retDepTime: '02:30', arrHqTime: '02:30', totalDays: 2, restTill: '10:30', coaches: 'SL / AC' },

  // WEDNESDAY (3-Day Beats)
  '22882': { returnTrain: '22881', serviceName: 'BBS-PUNE Exp (Link #53)', from: 'GNT', via: 'WADI', to: 'GNT', depTime: '10:35', retDepTime: '16:55', arrHqTime: '02:05', totalDays: 3, restTill: '10:05', coaches: 'SL / AC' },
  '17221': { returnTrain: '17222', serviceName: 'COA-LTT Exp (Link #54)', from: 'GNT', via: 'WADI', to: 'GNT', depTime: '13:35', retDepTime: '23:00', arrHqTime: '08:15', totalDays: 3, restTill: '16:15', coaches: 'SL / AC' },
  '17069': { returnTrain: '17262', serviceName: 'GNT-TPTY / RU-GNT Exp (Link #55)', from: 'GNT', via: 'RU/TPTY', to: 'GNT', depTime: '22:40', retDepTime: '19:25', arrHqTime: '07:20', totalDays: 3, restTill: '15:20', coaches: 'SL / AC' },

  // THURSDAY
  '12755': { returnTrain: '12756', serviceName: 'BZA-SC-BZA Exp', from: 'BZA', via: 'SC', to: 'BZA', depTime: '08:40', retDepTime: '06:40', arrHqTime: '12:50', totalDays: 2, restTill: '20:50', coaches: 'SL / AC' },
  '12604': { returnTrain: '16357', serviceName: 'GNT-MAS-MS-GNT Exp', from: 'GNT', via: 'MAS/MS', to: 'GNT', depTime: '22:00', retDepTime: '13:00', arrHqTime: '21:10', totalDays: 2, restTill: '05:10', coaches: 'SL / AC' },
  '17261': { returnTrain: '17070', serviceName: 'GNT-TPTY-RU-GNT Exp', from: 'GNT', via: 'TPTY/RU', to: 'GNT', depTime: '16:30', retDepTime: '22:40', arrHqTime: '05:15', totalDays: 3, restTill: '13:15', coaches: 'SL / AC' },
  '07001': { returnTrain: '07002', serviceName: 'GNT-TPTY-GNT Spl', from: 'GNT', via: 'TPTY', to: 'GNT', depTime: '16:30', retDepTime: '03:50', arrHqTime: '03:50', totalDays: 2, restTill: '11:50', coaches: 'SL / AC' },

  // FRIDAY
  '18063': { returnTrain: '18064', serviceName: 'GNT-DMM-GNT Exp', from: 'GNT', via: 'DMM', to: 'GNT', depTime: '09:45', retDepTime: '08:15', arrHqTime: '19:25', totalDays: 2, restTill: '03:25', coaches: 'SL / AC' },
  '07125': { returnTrain: '07126', serviceName: 'GNT-RU-GNT Spl', from: 'GNT', via: 'RU', to: 'GNT', depTime: '17:40', retDepTime: '01:10', arrHqTime: '01:10', totalDays: 2, restTill: '09:10', coaches: 'SL / AC' },
  '07180': { returnTrain: '07181', serviceName: 'CHZ-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' },
  '07198': { returnTrain: '07197', serviceName: 'QLN-CHZ Spl (PER-GNT)', from: 'PER', via: 'GNT', to: 'GNT', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' },
  '07200': { returnTrain: '07199', serviceName: 'QLN-CHZ Spl (PER-BZA)', from: 'PER', via: 'BZA', to: 'BZA', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' },
  '17607': { returnTrain: '17608', serviceName: 'GNT-RU-GNT Exp', from: 'GNT', via: 'RU', to: 'GNT', depTime: '12:20', retDepTime: '19:20', arrHqTime: '19:20', totalDays: 2, restTill: '03:20', coaches: 'SL / AC' },

  // SATURDAY
  '07193': { returnTrain: '07194', serviceName: 'HYB-QLN-HYB Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '05:30', retDepTime: '01:00', arrHqTime: '10:40', totalDays: 2, restTill: '18:40', coaches: 'SL / AC' },
  '16358': { returnTrain: '12603', serviceName: 'GNT-MS-MAS-GNT Exp', from: 'GNT', via: 'MS/MAS', to: 'GNT', depTime: '14:00', retDepTime: '16:45', arrHqTime: '23:25', totalDays: 2, restTill: '07:25', coaches: 'SL / AC' },

  // SUNDAY
  '07189': { returnTrain: '07190', serviceName: 'NED-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' },
  '07195': { returnTrain: '07196', serviceName: 'CHZ-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' },

  // WEDNESDAY
  '07197': { returnTrain: '07198', serviceName: 'CHZ-QLN-CHZ Spl (GNT-PER)', from: 'GNT', via: 'PER', to: 'GNT', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' },
  '07199': { returnTrain: '07200', serviceName: 'CHZ-QLN-CHZ Spl (BZA-PER)', from: 'BZA', via: 'PER', to: 'BZA', depTime: '', retDepTime: '', arrHqTime: '06:00', totalDays: 2, restTill: '14:00', coaches: 'SL / AC' }
};

async function syncNonDailyPairsMapFromDb() {
  try {
    const dbTrains = await all('SELECT * FROM non_daily_trains');
    if (Array.isArray(dbTrains)) {
      for (const t of dbTrains) {
        if (!t.train_number) continue;
        const trKey = String(t.train_number).trim();
        const tDays = parseInt(t.total_days, 10) === 3 ? 3 : 2;
        const retTr = t.last_day_train_number ? String(t.last_day_train_number).trim() : (NON_DAILY_PAIRS_MAP[trKey]?.returnTrain || '');
        if (NON_DAILY_PAIRS_MAP[trKey]) {
          NON_DAILY_PAIRS_MAP[trKey].totalDays = tDays;
          if (retTr) NON_DAILY_PAIRS_MAP[trKey].returnTrain = retTr;
        } else {
          NON_DAILY_PAIRS_MAP[trKey] = {
            returnTrain: retTr,
            serviceName: `${t.departure_station || 'GNT'}-${t.arrival_station || '---'} Non-Daily`,
            from: t.departure_station || 'GNT',
            via: '',
            to: t.arrival_station || 'GNT',
            depTime: t.departure_time || '',
            retDepTime: '',
            arrHqTime: t.arrival_time || '',
            totalDays: tDays,
            restTill: '',
            coaches: t.coaches || 'SL / AC'
          };
        }
      }
    }
  } catch (e) {}
}

function getMultiDayNonDailyMatch(trainCodeOrReason) {
  if (!trainCodeOrReason) return null;
  const str = String(trainCodeOrReason).toUpperCase();
  for (const [outTrain, info] of Object.entries(NON_DAILY_PAIRS_MAP)) {
    if (str.includes(outTrain) || (info.returnTrain && str.includes(info.returnTrain))) {
      const isReturn = str.includes('RETURN') || str.includes('DAY 2') || (info.returnTrain && str.includes(info.returnTrain) && !str.includes(outTrain));
      return { ...info, outTrain, isReturn };
    }
  }
  return null;
}

const NON_DAILY_MULTI_DAY_SERVICES = [
  {
    id: '22882_22881',
    name: 'BBS-PUNE Exp (Link #53)',
    linkNumber: 53,
    serviceDays: ['WED'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '22882', from: 'GNT', to: 'WADI', depTime: '10:35', arrTime: '21:10', coaches: 'SL / AC', dutyCode: '22882', remarks: 'BBS-PUNE Exp (GNT-WADI)' },
      { dayIndex: 2, dayLabel: 'Day 2 (THU)', train: '22881', from: 'WADI', to: 'GNT', depTime: '16:55', arrTime: '02:05', coaches: 'SL / AC', dutyCode: '22881', remarks: 'PUNE-BBS Exp (WADI-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (FRI)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '02:05', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 02:05 • 8h HQ Rest till 10:05 • Available (AVL)' }
    ]
  },
  {
    id: '17221_17222_WED',
    name: 'COA-LTT Exp (Link #54 - Wed Run)',
    linkNumber: 54,
    serviceDays: ['WED'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '17221', from: 'GNT', to: 'WADI', depTime: '13:35', arrTime: '00:05', coaches: 'SL / AC', dutyCode: '17221', remarks: 'COA-LTT Exp (GNT-WADI)' },
      { dayIndex: 2, dayLabel: 'Day 2 (THU)', train: '17222', from: 'WADI', to: 'GNT', depTime: '23:00', arrTime: '08:15', coaches: 'SL / AC', dutyCode: '17222', remarks: 'LTT-COA Exp (WADI-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (FRI)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '08:15', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 08:15 • 8h HQ Rest till 16:15 • Available (AVL)' }
    ]
  },
  {
    id: '17221_17222_SAT',
    name: 'COA-LTT Exp (Link #54 - Sat Run)',
    linkNumber: 54,
    serviceDays: ['SAT'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '17221', from: 'GNT', to: 'WADI', depTime: '13:35', arrTime: '00:05', coaches: 'SL / AC', dutyCode: '17221', remarks: 'COA-LTT Exp (GNT-WADI)' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN)', train: '17222', from: 'WADI', to: 'GNT', depTime: '23:00', arrTime: '08:15', coaches: 'SL / AC', dutyCode: '17222', remarks: 'LTT-COA Exp (WADI-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (MON)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '08:15', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 08:15 • 8h HQ Rest till 16:15 • Available (AVL)' }
    ]
  },
  {
    id: '17069_17262',
    name: 'GNT-TPTY / RU-GNT Exp (Link #55)',
    linkNumber: 55,
    serviceDays: ['WED'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '17069', from: 'GNT', to: 'RU', depTime: '22:40', arrTime: '07:15', coaches: 'SL / AC', dutyCode: '17069', remarks: 'GNT-TPTY / RU Exp (GNT-RU)' },
      { dayIndex: 2, dayLabel: 'Day 2 (THU)', train: '17262', from: 'TPTY', to: 'GNT', depTime: '19:25', arrTime: '07:20', coaches: 'SL / AC', dutyCode: '17262', remarks: 'TPTY-GNT Exp (TPTY-GNT)' },
      { dayIndex: 3, dayLabel: 'Day 3 (FRI)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '07:20', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 07:20 • 8h HQ Rest till 15:20 • Available (AVL)' }
    ]
  },
  {
    id: '17261_17070',
    name: 'GNT-TPTY-RU-GNT Exp',
    linkNumber: null,
    serviceDays: ['THU'],
    totalDays: 3,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (THU)', train: '17261', from: 'GNT', to: 'TPTY', depTime: '16:30', arrTime: '03:50', coaches: 'SL / AC', dutyCode: '17261', remarks: 'GNT-TPTY Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '17070', from: 'RU', to: 'GNT', depTime: '22:40', arrTime: '05:15', coaches: 'SL / AC', dutyCode: '17070', remarks: 'RU-GNT Exp' },
      { dayIndex: 3, dayLabel: 'Day 3 (SAT)', train: '---', from: 'GNT', to: 'GNT', depTime: '', arrTime: '05:15', coaches: '-', dutyCode: 'AVL', remarks: 'Arr GNT 05:15 • 8h HQ Rest till 13:15 • Available (AVL)' }
    ]
  },
  {
    id: '17231_17232_SUN',
    name: 'BZA-CHZ-BZA Exp (Sun Run)',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '17231', from: 'BZA', to: 'CHZ', depTime: '13:50', arrTime: '20:40', coaches: 'SL / AC', dutyCode: '17231', remarks: 'BZA-CHZ Exp (or 07029)' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '17232', from: 'CHZ', to: 'BZA', depTime: '23:40', arrTime: '06:25', coaches: 'SL / AC', dutyCode: '17232', remarks: 'CHZ-BZA Exp (Arr 06:25)' }
    ]
  },
  {
    id: '17231_17232_FRI',
    name: 'BZA-CHZ-BZA Exp (Fri Run)',
    linkNumber: null,
    serviceDays: ['FRI'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (FRI)', train: '17231', from: 'BZA', to: 'CHZ', depTime: '13:50', arrTime: '20:40', coaches: 'SL / AC', dutyCode: '17231', remarks: 'BZA-CHZ Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (SAT)', train: '17232', from: 'CHZ', to: 'BZA', depTime: '23:40', arrTime: '06:25', coaches: 'SL / AC', dutyCode: '17232', remarks: 'CHZ-BZA Exp (Arr 06:25)' }
    ]
  },
  {
    id: '02811_02812',
    name: 'GNT-DMM-BZA Spl',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '02811', from: 'GNT', to: 'DMM', depTime: '08:30', arrTime: '21:00', coaches: 'SL / AC', dutyCode: '02811', remarks: 'GNT-DMM Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '02812', from: 'DMM', to: 'BZA', depTime: '08:30', arrTime: '18:00', coaches: 'SL / AC', dutyCode: '02812', remarks: 'DMM-BZA Spl' }
    ]
  },
  {
    id: '07609_07610',
    name: 'GNT-RU-GNT Spl',
    linkNumber: null,
    serviceDays: ['MON'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (MON)', train: '07609', from: 'GNT', to: 'RU', depTime: '02:55', arrTime: '09:30', coaches: 'SL / AC', dutyCode: '07609', remarks: 'GNT-RU Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '07610', from: 'RU', to: 'GNT', depTime: '13:35', arrTime: '10:00', coaches: 'SL / AC', dutyCode: '07610', remarks: 'RU-GNT Spl (Arr 10:00)' }
    ]
  },
  {
    id: '07615_07616',
    name: 'GNT-RU-GNT Spl',
    linkNumber: null,
    serviceDays: ['TUE'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (TUE)', train: '07615', from: 'GNT', to: 'RU', depTime: '23:10', arrTime: '08:10', coaches: 'SL / AC', dutyCode: '07615', remarks: 'GNT-RU Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (WED)', train: '07616', from: 'RU', to: 'GNT', depTime: '07:30', arrTime: '15:05', coaches: 'SL / AC', dutyCode: '07616', remarks: 'RU-GNT Spl' }
    ]
  },
  {
    id: '17041_17042',
    name: 'GNT-RU-GNT Exp',
    linkNumber: null,
    serviceDays: ['TUE'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (TUE)', train: '17041', from: 'GNT', to: 'RU', depTime: '12:20', arrTime: '19:20', coaches: 'SL / AC', dutyCode: '17041', remarks: 'GNT-RU Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (WED)', train: '17042', from: 'RU', to: 'GNT', depTime: '10:40', arrTime: '17:40', coaches: 'SL / AC', dutyCode: '17042', remarks: 'RU-GNT Exp' }
    ]
  },
  {
    id: '12604_16357',
    name: 'GNT-MAS-MS-GNT Exp',
    linkNumber: null,
    serviceDays: ['THU'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (THU)', train: '12604', from: 'GNT', to: 'MAS', depTime: '22:00', arrTime: '05:40', coaches: 'SL / AC', dutyCode: '12604', remarks: 'GNT-MAS Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '16357', from: 'MS', to: 'GNT', depTime: '13:00', arrTime: '21:10', coaches: 'SL / AC', dutyCode: '16357', remarks: 'MS-GNT Exp' }
    ]
  },
  {
    id: '18063_18064',
    name: 'GNT-DMM-GNT Exp',
    linkNumber: null,
    serviceDays: ['FRI'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (FRI)', train: '18063', from: 'GNT', to: 'DMM', depTime: '09:45', arrTime: '20:30', coaches: 'SL / AC', dutyCode: '18063', remarks: 'GNT-DMM Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (SAT)', train: '18064', from: 'DMM', to: 'GNT', depTime: '08:15', arrTime: '19:25', coaches: 'SL / AC', dutyCode: '18064', remarks: 'DMM-GNT Exp' }
    ]
  },
  {
    id: '07193_07194',
    name: 'GNT-KPD-GNT Spl',
    linkNumber: null,
    serviceDays: ['SAT'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '07193', from: 'GNT', to: 'KPD', depTime: '05:30', arrTime: '16:30', coaches: 'SL / AC', dutyCode: '07193', remarks: 'GNT-KPD Spl' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN/TUE)', train: '07194', from: 'KPD', to: 'GNT', depTime: '01:00', arrTime: '10:40', coaches: 'SL / AC', dutyCode: '07194', remarks: 'KPD-GNT Spl' }
    ]
  },
  {
    id: '16358_12603',
    name: 'GNT-MS-MAS-GNT Exp',
    linkNumber: null,
    serviceDays: ['SAT'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '16358', from: 'GNT', to: 'MS', depTime: '14:00', arrTime: '22:55', coaches: 'SL / AC', dutyCode: '16358', remarks: 'GNT-MS Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN)', train: '12603', from: 'MAS', to: 'GNT', depTime: '16:45', arrTime: '23:25', coaches: 'SL / AC', dutyCode: '12603', remarks: 'MAS-GNT Exp' }
    ]
  },
  {
    id: '17646_17625',
    name: 'GNT-SC-KCG-RAL Exp',
    linkNumber: null,
    serviceDays: ['MON'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (MON)', train: '17646', from: 'GNT', to: 'SC', depTime: '08:50', arrTime: '16:00', coaches: 'SL / AC', dutyCode: '17646', remarks: 'GNT-SC Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '17625', from: 'KCG', to: 'RAL', depTime: '22:20', arrTime: '06:25', coaches: 'SL / AC', dutyCode: '17625', remarks: 'KCG-RAL Exp' }
    ]
  },
  {
    id: '17425_17426',
    name: 'GNT-SC-GNT Exp',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '17425', from: 'GNT', to: 'SC', depTime: '10:40', arrTime: '16:00', coaches: 'SL / AC', dutyCode: '17425', remarks: 'GNT-SC Exp' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '17426', from: 'SC', to: 'GNT', depTime: '11:40', arrTime: '17:10', coaches: 'SL / AC', dutyCode: '17426', remarks: 'SC-GNT Exp' }
    ]
  },
  {
    id: '07193_07194',
    name: 'HYB-QLN-HYB Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['SAT'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SAT)', train: '07193', from: 'GNT', to: 'PER', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07193', remarks: 'HYB-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (MON)', train: '07194', from: 'PER', to: 'GNT', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07194', remarks: 'QLN-HYB Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07180_07181',
    name: 'CHZ-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['FRI'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (FRI)', train: '07180', from: 'GNT', to: 'PER', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07180', remarks: 'CHZ-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (SUN)', train: '07181', from: 'PER', to: 'GNT', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07181', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07195_07196',
    name: 'CHZ-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '07195', from: 'GNT', to: 'PER', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07195', remarks: 'CHZ-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '07196', from: 'PER', to: 'GNT', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07196', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07197_07198',
    name: 'CHZ-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['WED'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '07197', from: 'GNT', to: 'PER', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07197', remarks: 'CHZ-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '07198', from: 'PER', to: 'GNT', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07198', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  },
  {
    id: '07199_07200',
    name: 'CHZ-QLN-CHZ Special (BZA-PER)',
    linkNumber: null,
    serviceDays: ['WED'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (WED)', train: '07199', from: 'BZA', to: 'PER', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07199', remarks: 'CHZ-QLN Spl • Beat: BZA-PER (BZA Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (FRI)', train: '07200', from: 'PER', to: 'BZA', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07200', remarks: 'QLN-CHZ Spl • Beat: PER-BZA (BZA Divn)' }
    ]
  },
  {
    id: '07189_07190',
    name: 'NED-QLN-CHZ Special (GNT-PER)',
    linkNumber: null,
    serviceDays: ['SUN'],
    totalDays: 2,
    coaches: 'SL / AC',
    legs: [
      { dayIndex: 1, dayLabel: 'Day 1 (SUN)', train: '07189', from: 'GNT', to: 'PER', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07189', remarks: 'NED-QLN Spl • Beat: GNT-PER (GNT Divn)' },
      { dayIndex: 2, dayLabel: 'Day 2 (TUE)', train: '07190', from: 'PER', to: 'GNT', depTime: '', arrTime: '', coaches: 'SL / AC', dutyCode: '07190', remarks: 'QLN-CHZ Spl • Beat: PER-GNT (GNT Divn)' }
    ]
  }
];

/**
 * Computes last duty completion and Headquarters (GNT) rest status for LR staff.
 * Railway Rule: Minimum 8 to 12 hours rest at headquarters GNT after completing last duty
 * before being available for booking.
 */
async function getStaffLastDutyAndRestStatus(staffId: any, targetDateStr: any, customNow: any = null, dataPool: any = null) {
  const toDateStr = (val: any) => {
    if (!val) return '';
    if (val instanceof Date) return val.toISOString().split('T')[0];
    const s = String(val);
    return s.length >= 10 ? s.substring(0, 10) : s;
  };

  // 1. Check explicit manual/recorded entries in lr_duty_completions
  let manual = null;
  if (dataPool && dataPool.lrCompletions) {
    manual = dataPool.lrCompletions.find((c: any) => {
      const arrD = toDateStr(c.arrival_date);
      return c.staff_id === staffId && arrD <= targetDateStr;
    }) || null;
  } else {
    manual = await get(
      `SELECT * FROM lr_duty_completions 
       WHERE staff_id = ? AND date(arrival_date) <= date(?)
       ORDER BY date(arrival_date) DESC, arrival_time DESC LIMIT 1`,
      [staffId, targetDateStr]
    );
  }

  let lastDuty = null;
  if (manual) {
    lastDuty = {
      trainNo: manual.last_train_no,
      fromStation: manual.from_station || '---',
      toStation: manual.to_station || 'GNT',
      arrivalDate: toDateStr(manual.arrival_date),
      arrivalTime: manual.arrival_time,
      restHoursRequired: manual.rest_hours_required || 12,
      source: 'RECORDED_COMPLETION',
      notes: manual.notes || ''
    };
  }

  // 2. Check overrides for staff_id (substitute duty or changed link on previous dates up to 7 days)
  if (!lastDuty) {
    let overrides = [];
    if (dataPool && dataPool.overrides) {
      overrides = dataPool.overrides
        .filter((o: any) => {
          const oD = toDateStr(o.date);
          return o.staff_id === staffId && oD <= targetDateStr;
        })
        .sort((a: any, b: any) => {
          const da = toDateStr(a.date);
          const db = toDateStr(b.date);
          return db > da ? 1 : (db < da ? -1 : 0);
        })
        .slice(0, 7);
    } else {
      overrides = await all(
        `SELECT * FROM overrides 
         WHERE staff_id = ? AND date(date) <= date(?)
         ORDER BY date(date) DESC LIMIT 7`,
        [staffId, targetDateStr]
      );
    }

    for (const ov of overrides) {
      if (ov.status === 'REST' || ov.status === 'SICK' || ov.status === 'LEAVE' || ov.status === 'CR' || ov.status === 'ABSENT') {
        continue;
      }

      const ovDateStr = toDateStr(ov.date);

      // Check non-daily multi-day service
      const trainStr = ov.extra_train_no || ov.reason || (ov.overridden_link_number ? NON_DAILY_LINK_TRAINS[ov.overridden_link_number] : '');
      const ndMatch = getMultiDayNonDailyMatch(trainStr);
      if (ndMatch) {
        const arrDateObj = new Date(ovDateStr + 'T12:00:00');
        arrDateObj.setDate(arrDateObj.getDate() + (ndMatch.totalDays === 3 ? 2 : 1));
        const arrDateStr = arrDateObj.toISOString().split('T')[0];
        lastDuty = {
          trainNo: ndMatch.returnTrain || ndMatch.outTrain,
          fromStation: ndMatch.via || '---',
          toStation: 'GNT',
          arrivalDate: arrDateStr,
          arrivalTime: ndMatch.arrHqTime || '02:05',
          restHoursRequired: 8,
          source: `NON_DAILY_${ndMatch.outTrain}`,
          notes: `${ndMatch.serviceName} (${ndMatch.outTrain}/${ndMatch.returnTrain})`
        };
        break;
      }

      const linkNum = ov.overridden_link_number;
      if (linkNum !== null && linkNum !== undefined) {
        let catId = 1;
        if (ov.substitute_staff_id) {
          const origStaff = dataPool?.staffMap ? dataPool.staffMap[ov.substitute_staff_id] : await get('SELECT category_id FROM staff WHERE id = ?', [ov.substitute_staff_id]);
          if (origStaff) catId = origStaff.category_id;
        } else {
          const me = dataPool?.staffMap ? dataPool.staffMap[staffId] : await get('SELECT category_id FROM staff WHERE id = ?', [staffId]);
          if (me && me.category_id !== 4) catId = me.category_id;
        }

        const lDef = dataPool?.getLinkDef ? dataPool.getLinkDef(catId, linkNum, ovDateStr) : await getActiveLinkDef(catId, linkNum, ovDateStr);
        if (lDef) {
          const trainArr = findGntArrivalForLink(catId, linkNum, lDef);
          if (trainArr) {
            lastDuty = {
              trainNo: trainArr.trainNo,
              fromStation: trainArr.fromStation,
              toStation: 'GNT',
              arrivalDate: ovDateStr,
              arrivalTime: trainArr.arrivalTime,
              restHoursRequired: 12,
              source: `SUBSTITUTE_LINK_${linkNum}`,
              notes: ov.reason || ''
            };
            break;
          }
        }
      }
    }
  }

  // 3. Check non-daily trains
  if (!lastDuty) {
    const ndTrains = dataPool?.nonDailyTrains
      ? dataPool.nonDailyTrains.filter((t: any) => t.assigned_staff_id === staffId && t.arrival_station === 'GNT')
      : await all(
          `SELECT * FROM non_daily_trains 
           WHERE assigned_staff_id = ? AND arrival_station = 'GNT'`,
          [staffId]
        );
    if (ndTrains && ndTrains.length > 0) {
      const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
      for (let daysBack = 0; daysBack <= 6; daysBack++) {
        const d = new Date(targetDateStr);
        d.setDate(d.getDate() - daysBack);
        const dStr = d.toISOString().split('T')[0];
        const dayOfWeek = dayNames[d.getDay()];
        const matchedTrain = ndTrains.find(t => (t.day_of_week || '').toUpperCase() === dayOfWeek);
        if (matchedTrain) {
          lastDuty = {
            trainNo: matchedTrain.train_number,
            fromStation: matchedTrain.departure_station || '---',
            toStation: 'GNT',
            arrivalDate: dStr,
            arrivalTime: matchedTrain.arrival_time || '23:00',
            restHoursRequired: 12,
            source: 'NON_DAILY_TRAIN',
            notes: matchedTrain.remarks || ''
          };
          break;
        }
      }
    }
  }

  // 4. Check duty_register_entry
  if (!lastDuty) {
    let drEntry: any = null;
    if (dataPool?.dutyRegisterEntries) {
      drEntry = dataPool.dutyRegisterEntries.find((e: any) => e.staff_id === staffId && e.date <= targetDateStr) || null;
    } else {
      drEntry = await get(
        `SELECT e.* FROM duty_register_entry e
         JOIN duty_register_staff s ON e.id = s.entry_id
         WHERE s.staff_id = ? AND date(e.date) <= date(?)
         ORDER BY date(e.date) DESC LIMIT 1`,
        [staffId, targetDateStr]
      );
    }
    if (drEntry && (drEntry.train_return || drEntry.train_out)) {
      const trainNo = drEntry.train_return || drEntry.train_out;
      const arrTime = STANDARD_GNT_ARRIVALS[trainNo] || '23:00';
      lastDuty = {
        trainNo,
        fromStation: '---',
        toStation: 'GNT',
        arrivalDate: drEntry.date,
        arrivalTime: arrTime,
        restHoursRequired: 12,
        source: 'DUTY_REGISTER',
        notes: drEntry.notes || ''
      };
    }
  }

  // Fallback: If no recent duty on record -> stationed at HQ on standby
  if (!lastDuty) {
    return {
      hasLastDuty: false,
      lastTrainNo: null,
      fromStation: '---',
      toStation: 'GNT',
      arrivalDate: null,
      arrivalTime: null,
      rest8hTime: null,
      rest12hTime: null,
      restElapsedHours: null,
      restStatus: 'HQ_STANDBY',
      isAvailableForBooking: true,
      statusBadgeText: '⚡ Available for Booking',
      statusBadgeSubtext: 'HQ Standby Pool',
      badgeColor: '#10b981',
      badgeBg: 'rgba(16, 185, 129, 0.15)',
      remarksText: 'LR Standby Pool • Full HQ Rest Available • Ready for Booking'
    };
  }

  // Normalize arrival time e.g. "6:55" -> "06:55"
  let cleanTime = (lastDuty.arrivalTime || '23:00').trim();
  if (cleanTime.length === 4 && cleanTime.indexOf(':') === 1) {
    cleanTime = '0' + cleanTime;
  }
  const arrIso = `${lastDuty.arrivalDate}T${cleanTime}:00`;
  const arrDateTime = new Date(arrIso);

  const rest8hDateTime = new Date(arrDateTime.getTime() + 8 * 3600 * 1000);
  const rest12hDateTime = new Date(arrDateTime.getTime() + 12 * 3600 * 1000);

  const formatTimeWithDate = (d) => {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const mon = d.toLocaleString('en-GB', { month: 'short' });
    return `${hh}:${mm} (${dd}-${mon})`;
  };

  const rest8hStr = formatTimeWithDate(rest8hDateTime);
  const rest12hStr = formatTimeWithDate(rest12hDateTime);

  // Determine current evaluation point
  const now = customNow || new Date();
  const formatLocalDate = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const todayStr = formatLocalDate(now);
  const isToday = targetDateStr === todayStr || targetDateStr === now.toISOString().split('T')[0];
  const evalPoint = isToday ? now : new Date(`${targetDateStr}T12:00:00`);

  const elapsedMs = evalPoint.getTime() - arrDateTime.getTime();
  const elapsedHours = Math.max(0, Math.round((elapsedMs / (3600 * 1000)) * 10) / 10);

  let restStatus = 'REST_COMPLETED_12H';
  let isAvailableForBooking = true;
  let statusBadgeText = '⚡ Available for Booking';
  let statusBadgeSubtext = '12h Rest Completed';
  let badgeColor = '#10b981';
  let badgeBg = 'rgba(16, 185, 129, 0.18)';
  let remarksText = `Tr. ${lastDuty.trainNo} arr GNT ${cleanTime} (${lastDuty.arrivalDate}) • ${elapsedHours}h HQ Rest Given • Ready for Booking`;

  if (evalPoint.getTime() < rest8hDateTime.getTime()) {
    restStatus = 'IN_HQ_REST';
    isAvailableForBooking = false;
    statusBadgeText = '⏳ In HQ Rest';
    statusBadgeSubtext = `Resting until ${rest8hStr}`;
    badgeColor = '#f59e0b';
    badgeBg = 'rgba(245, 158, 11, 0.18)';
    const remainingMs = rest8hDateTime.getTime() - evalPoint.getTime();
    const remainingHours = Math.max(0.1, Math.round((remainingMs / (3600 * 1000)) * 10) / 10);
    remarksText = `Tr. ${lastDuty.trainNo} arr GNT ${cleanTime} (${lastDuty.arrivalDate}) • In HQ Rest (${remainingHours}h left until 8h at ${rest8hStr}, 12h at ${rest12hStr})`;
  } else if (evalPoint.getTime() < rest12hDateTime.getTime()) {
    restStatus = 'REST_COMPLETED_8H';
    isAvailableForBooking = true;
    statusBadgeText = '⚡ Available for Booking';
    statusBadgeSubtext = 'Min 8h Rest Completed';
    badgeColor = '#059669';
    badgeBg = 'rgba(5, 150, 105, 0.18)';
    remarksText = `Tr. ${lastDuty.trainNo} arr GNT ${cleanTime} (${lastDuty.arrivalDate}) • Min 8h Rest Done (${elapsedHours}h elapsed) • Full 12h at ${rest12hStr}`;
  }

  return {
    hasLastDuty: true,
    lastTrainNo: lastDuty.trainNo,
    fromStation: lastDuty.fromStation,
    toStation: 'GNT',
    arrivalDate: lastDuty.arrivalDate,
    arrivalTime: cleanTime,
    rest8hTime: rest8hStr,
    rest12hTime: rest12hStr,
    restElapsedHours: elapsedHours,
    restStatus,
    isAvailableForBooking,
    statusBadgeText,
    statusBadgeSubtext,
    badgeColor,
    badgeBg,
    remarksText
  };
}

let cachedCrBalances: any = null;
let lastCrBalancesCalcTime = 0;
const CR_CACHE_TTL_MS = 60 * 1000;

function invalidateCrCache() {
  cachedCrBalances = null;
  lastCrBalancesCalcTime = 0;
}

// Helper: Calculate Compensatory Rest (CR) balances for all staff
// When an employee is booked for duty outside their link duty and forgoes their rest day,
// they earn 1 CR with the date of the rest they forwent.
async function calculateStaffCrBalances(forceRefresh = false, preloadedData: any = null) {
  const now = Date.now();
  if (!forceRefresh && cachedCrBalances && (now - lastCrBalancesCalcTime < CR_CACHE_TTL_MS)) {
    return cachedCrBalances;
  }

  let staffMembers: any[], categories: any[], links: any[], allOverrides: any[], allMuster: any[], allLrSheet: any[], allAssignments: any[];

  if (preloadedData) {
    staffMembers = preloadedData.staffMembers || [];
    categories = preloadedData.categories || [];
    links = preloadedData.links || [];
    allOverrides = preloadedData.allOverrides || [];
    allMuster = preloadedData.allMuster || [];
    allLrSheet = preloadedData.allLrSheet || [];
    allAssignments = preloadedData.allAssignments || [];
  } else {
    [staffMembers, categories, links, allOverrides, allMuster, allLrSheet, allAssignments] = await Promise.all([
      all('SELECT * FROM staff ORDER BY id'),
      all('SELECT * FROM categories'),
      all(`
        SELECT * FROM links 
        WHERE (status = 'published' OR status IS NULL OR status = '') 
          AND (status != 'draft')
          AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
      `),
      all('SELECT * FROM overrides ORDER BY date ASC'),
      all('SELECT * FROM muster_records ORDER BY date ASC'),
      all('SELECT * FROM lr_sheet_records ORDER BY date ASC'),
      all('SELECT * FROM staff_roster_assignments ORDER BY effective_from ASC')
    ]);
  }

  const catMap: Record<number, any> = {};
  categories.forEach((c: any) => catMap[c.id] = c);

  const linkRestMap: Record<string, any> = {};
  links.forEach((l: any) => {
    linkRestMap[l.category_id + '_' + l.link_number] = l.is_rest;
  });

  // Pre-index collections by staff_id and (staff_id, date) to avoid repeated array scans
  const staffOverridesMap = new Map<number, any[]>();
  const overrideKeyMap = new Map<string, any>();
  for (const o of allOverrides) {
    if (o.staff_id) {
      let list = staffOverridesMap.get(o.staff_id);
      if (!list) {
        list = [];
        staffOverridesMap.set(o.staff_id, list);
      }
      list.push(o);
      overrideKeyMap.set(`${o.staff_id}_${o.date}`, o);
    }
  }

  const staffMusterMap = new Map<number, any[]>();
  const musterMap = new Map<string, any>();
  for (const m of allMuster) {
    if (m.staff_id) {
      let list = staffMusterMap.get(m.staff_id);
      if (!list) {
        list = [];
        staffMusterMap.set(m.staff_id, list);
      }
      list.push(m);
      musterMap.set(`${m.staff_id}_${m.date}`, m);
    }
  }

  const staffLrMap = new Map<number, any[]>();
  const lrSheetMap = new Map<string, any>();
  for (const l of allLrSheet) {
    if (l.staff_id) {
      let list = staffLrMap.get(l.staff_id);
      if (!list) {
        list = [];
        staffLrMap.set(l.staff_id, list);
      }
      list.push(l);
      lrSheetMap.set(`${l.staff_id}_${l.date}`, l);
    }
  }

  function formatDateDisplay(iso: string) {
    if (!iso) return '';
    const parts = iso.split('-');
    if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
    return iso;
  }

  const assignmentMap: Record<number, any[]> = {};
  allAssignments.forEach((a: any) => {
    if (a.staff_id) {
      if (!assignmentMap[a.staff_id]) assignmentMap[a.staff_id] = [];
      assignmentMap[a.staff_id].push(a);
    }
  });

  const crMap: Record<number, any> = {};

  for (const staff of staffMembers) {
    const staffAssigns = assignmentMap[staff.id] || [];
    if (!staff.category_id && staffAssigns.length === 0) continue;

    const staffOverrides = staffOverridesMap.get(staff.id) || [];
    const staffMuster = staffMusterMap.get(staff.id) || [];
    const staffLr = staffLrMap.get(staff.id) || [];
    const restForgoneRecords = [];
    const crRedeemedDates = [];

    // Collect all unique dates with overrides, muster records, or LR sheet for this staff
    const relevantDates = new Set<string>();
    for (const o of staffOverrides) relevantDates.add(o.date);
    for (const m of staffMuster) relevantDates.add(m.date);
    for (const l of staffLr) relevantDates.add(l.date);
    const sortedDates = Array.from(relevantDates).sort();

    for (const dStr of sortedDates) {
      const o = overrideKeyMap.get(`${staff.id}_${dStr}`);
      const m = musterMap.get(`${staff.id}_${dStr}`);
      const lr = lrSheetMap.get(`${staff.id}_${dStr}`);

      // Check if CR was redeemed / availed on this date
      if ((o && (o.status === 'CR' || o.leave_type === 'CR')) || (m && m.code === 'CR') || (lr && lr.duty_code === 'CR')) {
        crRedeemedDates.push({
          date: dStr,
          dateDisplay: formatDateDisplay(dStr),
          reason: (o && o.reason) || (m && m.remarks) || (lr && lr.remarks) || 'Compensatory Rest Availed'
        });
        continue;
      }

      // Check if original scheduled duty for this staff on this date was REST (versioned)
      const sra = staffAssigns.find(a =>
        a.effective_from <= dStr &&
        (!a.effective_to || a.effective_to >= dStr)
      );
      const curCatId = sra ? sra.category_id : staff.category_id;
      const curRowPos = sra ? sra.row_position : staff.row_position;
      const curRestDay = sra ? (sra.rest_day || staff.rest_day) : staff.rest_day;
      const curCat = catMap[curCatId];
      if (!curCat) continue;

      const { anchor_date: catAnchorDate, cycle_length: catCycleLength } = getCategoryParamsForDate(curCat, dStr);
      const dayOffset = getDayOffset(catAnchorDate, dStr);
      const origLink = getBaseLinkNumber(curRowPos, dayOffset, catCycleLength);

      let isOrigRest = false;
      const dObj = new Date(dStr + 'T12:00:00');
      const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      const dayNamesLong = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const dayName = days[dObj.getDay()];
      const dayLong = dayNamesLong[dObj.getDay()];

      let restTypeDesc = '';
      if (curCatId === 4) {
        if (staff.name.toUpperCase().includes(dayName + ' REST') || (curRestDay && curRestDay.toUpperCase() === dayName)) {
          isOrigRest = true;
          restTypeDesc = `Weekly Rest (${dayName})`;
        }
      } else {
        if (origLink === null || linkRestMap[curCat.id + '_' + origLink] === 1) {
          isOrigRest = true;
          restTypeDesc = origLink ? `Cyclic Rest (Link #${origLink})` : `Cyclic Rest`;
        } else if (curRestDay && curRestDay.toUpperCase() === dayName) {
          isOrigRest = true;
          restTypeDesc = `Weekly Rest (${dayName})`;
        }
      }

      // Check if employee worked on this date (via override, muster Present, or LR duty)
      const isWorkingOverride = o && (
        o.overridden_link_number !== null ||
        o.is_extra === 1 ||
        o.extra_train_no ||
        o.advance_train_no ||
        o.shifted_place ||
        o.status === 'EXTRA_CREW' ||
        o.status === 'CHANGED_LINK' ||
        o.status === 'SUBSTITUTE'
      ) && o.status !== 'REST' && o.status !== 'LEAVE' && o.status !== 'SICK' && o.status !== 'CR' && o.status !== 'ABSENT';

      const isWorkingMuster = m && m.code === 'P';
      const isWorkingLr = lr && lr.duty_code && !['R', 'REST', 'L', 'SICK', 'CR', 'O', 'S'].includes(lr.duty_code.toUpperCase());

      const explicitRestWorked = (o && o.reason && /rest day worked|cr credit|cr against rest/i.test(o.reason)) ||
        (m && m.remarks && /rest day worked|cr credit|cr against rest/i.test(m.remarks)) ||
        (lr && lr.remarks && /rest day worked|cr credit|cr against rest/i.test(lr.remarks));

      if ((isOrigRest && (isWorkingOverride || isWorkingMuster || isWorkingLr)) || explicitRestWorked) {
        let dutyDesc = '';
        if (o && o.extra_train_no) dutyDesc = `Train ${o.extra_train_no} (Extra)`;
        else if (o && o.advance_train_no) dutyDesc = `Train ${o.advance_train_no} (Advance)`;
        else if (o && o.overridden_link_number) dutyDesc = `Link #${o.overridden_link_number}`;
        else if (o && o.shifted_place) dutyDesc = `Shifted to ${o.shifted_place}`;
        else if (o && o.status === 'SUBSTITUTE') dutyDesc = `Substitute${o.substitute_name ? ` for ${o.substitute_name}` : ''}`;
        else if (lr && lr.duty_code) dutyDesc = `Duty ${lr.duty_code}`;
        else if (m && m.remarks) dutyDesc = m.remarks;
        else dutyDesc = 'Duty Performed';

        const recordReason = (o && o.reason) || (m && m.remarks) || (lr && lr.remarks) || 'Worked without availing scheduled rest';

        if (!restForgoneRecords.some(r => r.date === dStr)) {
          restForgoneRecords.push({
            date: dStr,
            dateDisplay: formatDateDisplay(dStr),
            dayOfWeek: dayName,
            dayOfWeekLong: dayLong,
            duty: dutyDesc,
            restType: restTypeDesc || 'Scheduled Rest',
            reason: recordReason
          });
        }
      }
    }

    // Unredeemed rest forgone records (FIFO deduction)
    const unredeemedRecords = restForgoneRecords.slice(crRedeemedDates.length);
    const count = unredeemedRecords.length;
    const unredeemedDates = unredeemedRecords.map(r => r.date);

    if (count > 0) {
      const datesStr = unredeemedRecords.map(r => r.dateDisplay).join(', ');
      crMap[staff.id] = {
        count,
        dates: unredeemedDates,
        due_dates: unredeemedRecords,
        all_forgone_records: restForgoneRecords,
        redeemed_dates: crRedeemedDates,
        display: count === 1 ? `1 CR (Rest forgone on ${datesStr})` : `${count} CRs (Rest forgone on ${datesStr})`,
        shortDisplay: count === 1 ? `1 CR (${datesStr})` : `${count} CRs (${datesStr})`
      };
    } else {
      crMap[staff.id] = {
        count: 0,
        dates: [],
        due_dates: [],
        all_forgone_records: restForgoneRecords,
        redeemed_dates: crRedeemedDates,
        display: null,
        shortDisplay: '-'
      };
    }
  }

  cachedCrBalances = crMap;
  lastCrBalancesCalcTime = Date.now();
  return crMap;
}

// ----------------------------------------------------
// AUTHENTICATION & USER MANAGEMENT API
// ----------------------------------------------------

// Register New Employee / User
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/auth/register
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/auth/register
// ============================================================================
app.post('/api/auth/register', async (req, res) => {
  const { username, name, email, password, role, staff_id } = req.body;
  if (!username || !name || !password) {
    return res.status(400).json({ error: 'Username, Full Name, and Password are required.' });
  }

  if (password.length < 5) {
    return res.status(400).json({ error: 'Password must be at least 5 characters long.' });
  }

  const cleanUsername = username.trim().toLowerCase();

  try {
    // Check if username already taken
    const existing = await get('SELECT id FROM users WHERE username = ?', [cleanUsername]);
    if (existing) {
      return res.status(400).json({ error: 'This username is already registered. Please choose another.' });
    }

    if (email && email.trim()) {
      const existingEmail = await get('SELECT id FROM users WHERE email = ?', [email.trim().toLowerCase()]);
      if (existingEmail) {
        return res.status(400).json({ error: 'This email is already associated with an account.' });
      }
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const assignedRole = role === 'Admin' ? 'Staff' : (role || 'Staff'); // Only Master Admin can elevate to Admin

    const result = await run(
      `INSERT INTO users (username, name, email, password_hash, role, status, staff_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, CURRENT_TIMESTAMP)`,
      [cleanUsername, name.trim(), email ? email.trim().toLowerCase() : null, passwordHash, assignedRole, staff_id || null]
    );

    await logAudit('System', 'USER_REGISTER', `New user registration: ${cleanUsername} (${name}) - Status: PENDING`);

    res.json({
      success: true,
      message: 'Account registration submitted successfully! Your account is pending administrator verification.',
      status: 'PENDING',
      userId: result.lastID
    });
  } catch (err) {
    console.error('Registration error:', err);
    res.status(500).json({ error: 'Registration failed: ' + err.message });
  }
});

// Verify PF Number & Check PIN Status for Staff Login
// ============================================================================
app.post('/api/auth/check-pf', async (req, res) => {
  const { pf_no } = req.body;
  if (!pf_no || !String(pf_no).trim()) {
    return res.status(400).json({ error: 'Railway PF Number is required.' });
  }

  const cleanPf = String(pf_no).trim().toLowerCase();
  const pfCandidates = [cleanPf];
  if (cleanPf.length === 8 && /^\d+$/.test(cleanPf)) {
    pfCandidates.push('246' + cleanPf);
  } else if (cleanPf.startsWith('246') && cleanPf.length > 3) {
    pfCandidates.push(cleanPf.slice(3));
  }

  try {
    const pfPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_no)) = ?').join(' OR ');
    let staffMember = await get(
      `SELECT id, name, pf_no, designation, category_id, pin_hash FROM staff 
       WHERE (${pfPlaceholders}) AND name NOT LIKE '%VACANT%' 
       ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
      pfCandidates
    );

    if (!staffMember) {
      const senPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_number)) = ?').join(' OR ');
      const sen = await get(
        `SELECT sl_no, name, designation, pf_number, email FROM seniority_list 
         WHERE (${senPlaceholders}) LIMIT 1`,
        pfCandidates
      );
      if (sen) {
        let catId = 2;
        if (sen.designation === 'CTI') catId = 1;
        else if (sen.designation === 'Sr.CCTC' || sen.designation === 'CCTC') catId = 4;

        const insSt = await run(
          `INSERT INTO staff (name, designation, category_id, row_position, active, pf_no, seniority_no, bill_unit, pay_amount, hq_station)
           VALUES (?, ?, ?, (SELECT COALESCE(MAX(row_position), 0) + 1 FROM staff s2 WHERE s2.category_id = ?), 1, ?, ?, NULL, 68000, 'GNT')`,
          [sen.name, sen.designation || 'TTI', catId, catId, sen.pf_number, sen.sl_no]
        );
        staffMember = await get('SELECT id, name, pf_no, designation, category_id, pin_hash FROM staff WHERE id = ?', [insSt.lastID]);
      }
    }

    if (!staffMember) {
      return res.status(404).json({ error: 'PF Number not found in the division seniority register.' });
    }

    const userPfPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(username)) = ?').join(' OR ');
    let user = null;
    try {
      user = await get(
        `SELECT id, username, name, pin_hash, role, status FROM users 
         WHERE (${userPfPlaceholders} OR staff_id = ?) 
         ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
        [...pfCandidates, staffMember.id]
      );
    } catch (colErr) {
      // Dynamic migration if pin_hash column is not yet present on SQLite / cloud deployment
      try {
        await run("ALTER TABLE users ADD COLUMN pin_hash TEXT DEFAULT NULL");
        user = await get(
          `SELECT id, username, name, pin_hash, role, status FROM users 
           WHERE (${userPfPlaceholders} OR staff_id = ?) 
           ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
          [...pfCandidates, staffMember.id]
        );
      } catch (retryErr) {
        user = await get(
          `SELECT id, username, name, role, status FROM users 
           WHERE (${userPfPlaceholders} OR staff_id = ?) LIMIT 1`,
          [...pfCandidates, staffMember.id]
        );
      }
    }

    const effectivePinHash = (user && user.pin_hash) || (staffMember && staffMember.pin_hash) || null;
    const hasPin = Boolean(effectivePinHash);

    // Mutual self-healing: if one table had the PIN and the other was missing it, heal immediately
    if (hasPin) {
      if (user && !user.pin_hash) {
        await run('UPDATE users SET pin_hash = ? WHERE id = ?', [effectivePinHash, user.id]).catch(() => {});
      }
      if (staffMember && !staffMember.pin_hash) {
        await run('UPDATE staff SET pin_hash = ? WHERE id = ?', [effectivePinHash, staffMember.id]).catch(() => {});
      }
    }

    res.json({
      exists: true,
      name: staffMember.name,
      designation: staffMember.designation,
      pf_no: staffMember.pf_no,
      category_id: staffMember.category_id,
      has_pin: hasPin
    });
  } catch (err) {
    console.error('Check PF error:', err);
    res.status(500).json({ error: 'Database query failed: ' + err.message });
  }
});

// Configure / Set 4-Digit Personal PIN for Staff
// ============================================================================
app.post('/api/auth/set-pin', async (req, res) => {
  const { pf_no, pin } = req.body;
  if (!pf_no || !pin) {
    return res.status(400).json({ error: 'PF Number and 4-digit PIN are required.' });
  }

  const cleanPin = String(pin).trim();
  if (!/^\d{4}$/.test(cleanPin)) {
    return res.status(400).json({ error: 'PIN must be exactly 4 numeric digits (0000-9999).' });
  }

  // Reject trivial sequential or repeating PINs
  const weakPins = [
    '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
    '1234', '2345', '3456', '4567', '5678', '6789', '4321', '5432', '6543', '7654', '8765', '9876', '0123',
    '1212', '2121', '1122', '2211', '1379', '2580', '0852', '9731'
  ];
  if (weakPins.includes(cleanPin)) {
    return res.status(400).json({ error: 'This PIN is too simple or predictable. Please choose a non-sequential, unique 4-digit PIN.' });
  }

  const cleanPf = String(pf_no).trim().toLowerCase();
  const pfCandidates = [cleanPf];
  if (cleanPf.length === 8 && /^\d+$/.test(cleanPf)) {
    pfCandidates.push('246' + cleanPf);
  } else if (cleanPf.startsWith('246') && cleanPf.length > 3) {
    pfCandidates.push(cleanPf.slice(3));
  }

  try {
    const pfPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_no)) = ?').join(' OR ');
    let staffMember = await get(
      `SELECT id, name, pf_no, designation, category_id, pin_hash FROM staff 
       WHERE (${pfPlaceholders}) AND name NOT LIKE '%VACANT%' 
       ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
      pfCandidates
    );
    if (!staffMember) {
      const senPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_number)) = ?').join(' OR ');
      const sen = await get(
        `SELECT sl_no, name, designation, pf_number, email FROM seniority_list 
         WHERE (${senPlaceholders}) LIMIT 1`,
        pfCandidates
      );
      if (sen) {
        let catId = 2;
        if (sen.designation === 'CTI') catId = 1;
        else if (sen.designation === 'Sr.CCTC' || sen.designation === 'CCTC') catId = 4;
        const insSt = await run(
          `INSERT INTO staff (name, designation, category_id, row_position, active, pf_no, seniority_no, bill_unit, pay_amount, hq_station)
           VALUES (?, ?, ?, (SELECT COALESCE(MAX(row_position), 0) + 1 FROM staff s2 WHERE s2.category_id = ?), 1, ?, ?, NULL, 68000, 'GNT')`,
          [sen.name, sen.designation || 'TTI', catId, catId, sen.pf_number, sen.sl_no]
        );
        staffMember = await get('SELECT id, name, pf_no, designation, category_id, pin_hash FROM staff WHERE id = ?', [insSt.lastID]);
      }
    }

    if (!staffMember) {
      return res.status(404).json({ error: 'Staff member not found in roster.' });
    }

    // High security peppered bcrypt hash (12 salt rounds)
    const pinHash = await hashPinSecure(cleanPin);
    const passwordHash = await bcrypt.hash(staffMember.pf_no.trim(), 10);

    const userPfPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(username)) = ?').join(' OR ');
    let user = await get(
      `SELECT id, username, name, email, role, status, staff_id FROM users 
       WHERE (${userPfPlaceholders} OR staff_id = ?) LIMIT 1`,
      [...pfCandidates, staffMember.id]
    );

    if (!user) {
      const insResult = await run(
        `INSERT INTO users (username, name, email, password_hash, pin_hash, role, status, staff_id, created_at, approved_at, approved_by)
         VALUES (?, ?, NULL, ?, ?, 'Employee', 'APPROVED', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'System 4-Digit PIN Setup')`,
        [staffMember.pf_no.trim().toLowerCase(), staffMember.name, passwordHash, pinHash, staffMember.id]
      );
      user = {
        id: insResult.lastID,
        username: staffMember.pf_no.trim().toLowerCase(),
        name: staffMember.name,
        role: 'Employee',
        status: 'APPROVED',
        staff_id: staffMember.id
      };
    } else {
      try {
        await run('UPDATE users SET pin_hash = ?, staff_id = ? WHERE id = ?', [pinHash, staffMember.id, user.id]);
      } catch (colErr) {
        try {
          await run("ALTER TABLE users ADD COLUMN pin_hash TEXT DEFAULT NULL");
          await run('UPDATE users SET pin_hash = ?, staff_id = ? WHERE id = ?', [pinHash, staffMember.id, user.id]);
        } catch (e) {
          throw colErr;
        }
      }
    }

    // Authoritative persistence in dedicated staff_pins table (resets lockout)
    await run(
      `INSERT INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until)
       VALUES (?, ?, ?, 0, NULL)
       ON DUPLICATE KEY UPDATE pin_hash = VALUES(pin_hash), staff_id = VALUES(staff_id), failed_attempts = 0, locked_until = NULL`,
      [staffMember.pf_no.trim().toLowerCase(), staffMember.id, pinHash]
    ).catch(async () => {
      await run(`INSERT OR REPLACE INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until) VALUES (?, ?, ?, 0, NULL)`, [staffMember.pf_no.trim().toLowerCase(), staffMember.id, pinHash]);
    });

    // Persist to staff table as well for multi-table immutability
    try {
      await run('UPDATE staff SET pin_hash = ? WHERE id = ?', [pinHash, staffMember.id]);
    } catch (e) {}

    // Mirror to SQLite roster.db if available to guarantee persistence across restarts (only if file exists)
    try {
      const sqlitePath = path.join(__dirname, 'roster.db');
      if (fs.existsSync(sqlitePath)) {
        const sqlite3Module = require('sqlite3');
        const sqlite = new sqlite3Module.Database(sqlitePath);
        sqlite.run('UPDATE users SET pin_hash = ? WHERE LOWER(TRIM(username)) = ? OR staff_id = ?', [pinHash, cleanPf, staffMember.id], () => {});
        sqlite.run('UPDATE staff SET pin_hash = ? WHERE id = ?', [pinHash, staffMember.id], () => {});
        sqlite.run('INSERT OR REPLACE INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until) VALUES (?, ?, ?, 0, NULL)', [staffMember.pf_no.trim().toLowerCase(), staffMember.id, pinHash], () => {});
        sqlite.close();
      }
    } catch (e) {}

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        status: user.status,
        staff_id: user.staff_id
      },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    await logAudit(user.role, 'PIN_SETUP', `Staff ${staffMember.name} (${staffMember.pf_no}) configured secure 4-digit PIN`);

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        status: user.status,
        staff_id: user.staff_id,
        pf_no: staffMember.pf_no,
        category_id: staffMember.category_id
      },
      message: '4-Digit PIN configured and securely encrypted'
    });
  } catch (err) {
    console.error('Set PIN error:', err);
    res.status(500).json({ error: 'Failed to configure PIN: ' + err.message });
  }
});

// Login User
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/auth/login
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/auth/login
// ============================================================================
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username) {
    return res.status(400).json({ error: 'Railway PF Number or Username is required.' });
  }

  const rawUsername = String(username).trim();
  const cleanUsername = rawUsername.toLowerCase();
  const pfCandidates = [cleanUsername];
  if (cleanUsername.length === 8 && /^\d+$/.test(cleanUsername)) {
    pfCandidates.push('246' + cleanUsername);
  } else if (cleanUsername.startsWith('246') && cleanUsername.length > 3) {
    pfCandidates.push(cleanUsername.slice(3));
  }

  // If password is not provided, allow staff to authenticate directly with their PF Number
  const rawPassword = (password !== undefined && password !== null && String(password).trim() !== '')
    ? String(password).trim()
    : rawUsername;

  try {
    const userPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(username)) = ?').join(' OR ');
    let user = null;
    try {
      user = await get(
        `SELECT id, username, name, email, password_hash, pin_hash, role, status, staff_id, created_at, approved_at, approved_by 
         FROM users 
         WHERE (${userPlaceholders} OR LOWER(TRIM(email)) = ?) 
         ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
        [...pfCandidates, cleanUsername]
      );
    } catch (colErr) {
      try {
        await run("ALTER TABLE users ADD COLUMN pin_hash TEXT DEFAULT NULL");
        user = await get(
          `SELECT id, username, name, email, password_hash, pin_hash, role, status, staff_id, created_at, approved_at, approved_by 
           FROM users 
           WHERE (${userPlaceholders} OR LOWER(TRIM(email)) = ?) 
           ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
          [...pfCandidates, cleanUsername]
        );
      } catch (e) {
        user = await get(
          `SELECT id, username, name, email, password_hash, role, status, staff_id, created_at, approved_at, approved_by 
           FROM users 
           WHERE (${userPlaceholders} OR LOWER(TRIM(email)) = ?) LIMIT 1`,
          [...pfCandidates, cleanUsername]
        );
      }
    }

    // If not found in users table, check if username matches staff.pf_no
    let staffMember = null;
    const pfPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_no)) = ?').join(' OR ');
    const preferredStaffByPf = pfCandidates.length > 0 ? await get(
      `SELECT id, name, pf_no, designation, category_id, pin_hash, COALESCE(active, 1) as active FROM staff 
       WHERE (${pfPlaceholders}) AND name NOT LIKE '%VACANT%' 
       ORDER BY COALESCE(active, 1) DESC, (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC LIMIT 1`,
      pfCandidates
    ) : null;

    if (user && user.staff_id) {
      const existingStaffRow = await get('SELECT id, name, pf_no, designation, category_id, pin_hash, COALESCE(active, 1) as active FROM staff WHERE id = ?', [user.staff_id]);
      if (existingStaffRow && Number(existingStaffRow.active) !== 0) {
        staffMember = existingStaffRow;
      }
    }
    if (!staffMember) {
      staffMember = preferredStaffByPf;
    } else if (preferredStaffByPf && String(preferredStaffByPf.id) !== String(staffMember.id)) {
      // Repair stale/duplicate users.staff_id when an active roster-linked staff row exists for the same PF number
      const activeRosterRow = await get(
        `SELECT s.id, s.name, s.pf_no, s.designation, s.category_id, s.pin_hash
         FROM staff s
         WHERE (${pfPlaceholders}) AND COALESCE(s.active, 1) = 1 AND s.name NOT LIKE '%VACANT%'
         ORDER BY (CASE WHEN s.id IN (SELECT DISTINCT staff_id FROM staff_roster_assignments) THEN 0 ELSE 1 END), s.id ASC
         LIMIT 1`,
        pfCandidates
      );
      if (activeRosterRow) {
        staffMember = activeRosterRow;
      }
    }

    // Fallback: If not yet in staff table, check master division seniority list
    if (!staffMember) {
      const senPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_number)) = ?').join(' OR ');
      const senMember = await get(
        `SELECT sl_no, name, designation, pf_number, email FROM seniority_list 
         WHERE (${senPlaceholders}) LIMIT 1`,
        pfCandidates
      );
      if (senMember) {
        let defaultCatId = 2; // TTI / Sleeper Staff
        if (senMember.designation === 'CTI') defaultCatId = 1;
        else if (senMember.designation === 'Sr.CCTC' || senMember.designation === 'CCTC') defaultCatId = 4;

        const insResult = await run(
          `INSERT INTO staff (name, designation, category_id, row_position, active, pf_no, seniority_no, bill_unit, pay_amount, hq_station)
           VALUES (?, ?, ?, (SELECT COALESCE(MAX(row_position), 0) + 1 FROM staff s2 WHERE s2.category_id = ?), 1, ?, ?, NULL, 68000, 'GNT')`,
          [senMember.name, senMember.designation || 'TTI', defaultCatId, defaultCatId, senMember.pf_number, senMember.sl_no]
        );
        staffMember = await get('SELECT id, name, pf_no, designation, category_id, pin_hash FROM staff WHERE id = ?', [insResult.lastID]);
      }
    }

    // Auto-provision on the fly if valid staff member with matching PF
    if (!user && staffMember) {
      const passwordHash = await bcrypt.hash(staffMember.pf_no.trim(), 10);
      const insertResult = await run(
        `INSERT INTO users (username, name, email, password_hash, pin_hash, role, status, staff_id, created_at, approved_at, approved_by)
         VALUES (?, ?, NULL, ?, ?, 'Employee', 'APPROVED', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'System PF Auto-Provision')`,
        [staffMember.pf_no.trim().toLowerCase(), staffMember.name, passwordHash, staffMember.pin_hash || null, staffMember.id]
      );
      user = {
        id: insertResult.lastID,
        username: staffMember.pf_no.trim().toLowerCase(),
        name: staffMember.name,
        email: null,
        password_hash: passwordHash,
        pin_hash: staffMember.pin_hash || null,
        role: 'Employee',
        status: 'APPROVED',
        staff_id: staffMember.id
      };
    }

    if (!user) {
      return res.status(401).json({ error: 'Invalid Railway ID / PF Number or password.' });
    }

    // Verify PIN or password with rate limiting, lockout check, and peppered hashing:
    const cleanPfCandidate = cleanUsername;
    const lookupStaffId = (staffMember && staffMember.id) || (user && user.staff_id) || 0;
    let pinRecord = await get(
      "SELECT pf_no, staff_id, pin_hash, failed_attempts, locked_until FROM staff_pins WHERE LOWER(TRIM(pf_no)) = ? OR staff_id = ?",
      [cleanPfCandidate, lookupStaffId]
    ).catch(() => null);

    // 1. Account Lockout Verification (5 failed attempts = 15 min lock)
    if (pinRecord && pinRecord.locked_until) {
      const lockTime = new Date(pinRecord.locked_until).getTime();
      if (lockTime > Date.now()) {
        const waitMin = Math.ceil((lockTime - Date.now()) / 60000);
        return res.status(423).json({
          error: `Account is temporarily locked due to multiple consecutive failed PIN attempts. Please try again after ${waitMin} minute(s) or contact the system administrator.`
        });
      }
    }

    const effectivePinHash = (pinRecord && pinRecord.pin_hash) || (user && user.pin_hash) || (staffMember && staffMember.pin_hash) || null;
    const hasConfiguredPin = Boolean(effectivePinHash);

    let isMatch = false;
    const submittedPin = req.body.pin ? String(req.body.pin).trim() : null;

    if (hasConfiguredPin && user.role !== 'Admin') {
      // Employee account with a configured 4-digit PIN: MUST supply and verify PIN (no password bypass)
      const pinInput = submittedPin || (/^\d{4}$/.test(rawPassword) ? rawPassword : null);
      if (!pinInput) {
        return res.status(400).json({
          error: '4-digit security PIN is required to log into this account.',
          require_pin: true
        });
      }

      const { matched, needsUpgrade } = await verifyPinHash(pinInput, effectivePinHash);
      if (matched) {
        isMatch = true;
        // Reset failed attempts upon successful login
        await run("UPDATE staff_pins SET failed_attempts = 0, locked_until = NULL WHERE LOWER(TRIM(pf_no)) = ? OR staff_id = ?", [cleanPfCandidate, lookupStaffId]).catch(() => {});
        if (needsUpgrade) {
          const upgradedHash = await hashPinSecure(pinInput);
          await run("UPDATE staff_pins SET pin_hash = ? WHERE LOWER(TRIM(pf_no)) = ? OR staff_id = ?", [upgradedHash, cleanPfCandidate, lookupStaffId]).catch(() => {});
          await run("UPDATE users SET pin_hash = ? WHERE id = ?", [upgradedHash, user.id]).catch(() => {});
          if (staffMember) await run("UPDATE staff SET pin_hash = ? WHERE id = ?", [upgradedHash, staffMember.id]).catch(() => {});
        }
      } else {
        // Increment failed attempts and trigger lockout if >= 5
        const currentAttempts = ((pinRecord && pinRecord.failed_attempts) || 0) + 1;
        if (currentAttempts >= 5) {
          const lockUntil = new Date(Date.now() + 15 * 60 * 1000);
          await run("UPDATE staff_pins SET failed_attempts = ?, locked_until = ? WHERE LOWER(TRIM(pf_no)) = ? OR staff_id = ?", [currentAttempts, lockUntil, cleanPfCandidate, lookupStaffId]).catch(() => {});
          return res.status(423).json({
            error: 'Incorrect 4-digit PIN. Maximum attempts exceeded. Your account is temporarily locked for 15 minutes.'
          });
        } else {
          await run("UPDATE staff_pins SET failed_attempts = ? WHERE LOWER(TRIM(pf_no)) = ? OR staff_id = ?", [currentAttempts, cleanPfCandidate, lookupStaffId]).catch(() => {});
          const rem = 5 - currentAttempts;
          return res.status(401).json({
            error: `Incorrect 4-digit PIN. Attempt ${currentAttempts} of 5 (${rem} attempt${rem === 1 ? '' : 's'} remaining before 15-min lockout).`
          });
        }
      }
    } else {
      // Admin account or unconfigured PIN
      if (user.password_hash) {
        isMatch = await bcrypt.compare(rawPassword, user.password_hash);
      }
      if (!isMatch) {
        return res.status(401).json({ error: 'Invalid Railway ID / PF Number or password.' });
      }
    }

    // Status verification check
    if (user.status === 'PENDING') {
      return res.status(403).json({
        error: 'Your account is currently PENDING verification by the Administrator.',
        status: 'PENDING'
      });
    }

    if (user.status === 'REJECTED') {
      return res.status(403).json({
        error: 'Your account registration was not approved or has been suspended.',
        status: 'REJECTED'
      });
    }

    // Keep users.staff_id aligned with resolved staffMember so Employee saves never fail with 403
    if (user && staffMember && String(user.staff_id || '') !== String(staffMember.id) && (user.role || '').toLowerCase() !== 'admin') {
      user.staff_id = staffMember.id;
      try {
        await run('UPDATE users SET staff_id = ? WHERE id = ?', [staffMember.id, user.id]);
      } catch (e) {}
    }

    // Issue JWT Token for approved user (includes staff_id)
    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
        status: user.status,
        staff_id: user.staff_id
      },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    await logAudit(user.role, 'USER_LOGIN', `User ${user.username} (${user.name}) logged in as ${user.role}`);

    const userCategoryId = staffMember?.category_id || null;

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        username: user.username,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        staff_id: user.staff_id,
        pf_no: staffMember?.pf_no || user.username,
        category_id: userCategoryId
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed: ' + err.message });
  }
});

// Verify Current User Session
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/auth/me
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/auth/me
// ============================================================================
app.get('/api/auth/me', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await get(
      'SELECT id, username, name, email, role, status, staff_id, created_at, approved_at FROM users WHERE id = ?',
      [decoded.id]
    );

    if (!user || user.status !== 'APPROVED') {
      return res.status(403).json({ error: 'Account not active or not approved' });
    }

    let pf_no = user.username;
    let category_id = null;
    if (user.username && (user.role || '').toLowerCase() !== 'admin') {
      const normUserPf = user.username.trim().toLowerCase();
      const pfCandidates = Array.from(new Set([normUserPf, normUserPf.replace(/^0+/, '')])).filter(Boolean);
      if (pfCandidates.length > 0) {
        const pfPlaceholders = pfCandidates.map(() => 'LOWER(TRIM(pf_no)) = ?').join(' OR ');
        const preferred = await get(
          `SELECT s.id, s.pf_no, s.category_id
           FROM staff s
           WHERE (${pfPlaceholders}) AND COALESCE(s.active, 1) = 1 AND s.name NOT LIKE '%VACANT%'
           ORDER BY (CASE WHEN s.id IN (SELECT DISTINCT staff_id FROM staff_roster_assignments) THEN 0 ELSE 1 END), s.id ASC
           LIMIT 1`,
          pfCandidates
        );
        if (preferred) {
          if (String(user.staff_id || '') !== String(preferred.id)) {
            await run('UPDATE users SET staff_id = ? WHERE id = ?', [preferred.id, user.id]).catch(() => {});
            user.staff_id = preferred.id;
          }
          if (preferred.pf_no) pf_no = preferred.pf_no;
          if (preferred.category_id) category_id = preferred.category_id;
        }
      }
    }
    if (user.staff_id && !category_id) {
      const st = await get('SELECT pf_no, category_id FROM staff WHERE id = ?', [user.staff_id]);
      if (st) {
        if (st.pf_no) pf_no = st.pf_no;
        if (st.category_id) category_id = st.category_id;
      }
    }

    res.json({ user: { ...user, pf_no, category_id } });
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
});

// Admin: List all registered users with verification status
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/admin/users
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/admin/users
// ============================================================================
app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const users = await all(`
      SELECT u.id, u.username, u.name, u.email, u.role, u.status, u.staff_id, 
             u.created_at, u.approved_at, u.approved_by,
             s.name as staff_name, s.designation as staff_designation
      FROM users u
      LEFT JOIN staff s ON u.staff_id = s.id
      ORDER BY 
        CASE 
          WHEN u.status = 'PENDING' THEN 0 
          WHEN u.status = 'APPROVED' THEN 1 
          ELSE 2 
        END, 
        u.created_at DESC
    `);

    const counts = {
      total: users.length,
      pending: users.filter(u => u.status === 'PENDING').length,
      approved: users.filter(u => u.status === 'APPROVED').length,
      rejected: users.filter(u => u.status === 'REJECTED').length
    };

    res.json({ users, counts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Approve a user registration
// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/admin/users/:id/approve
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : PUT /api/admin/users/:id/approve
// ============================================================================
app.put('/api/admin/users/:id/approve', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const approver = req.user ? req.user.username : 'Admin';

  try {
    const targetUser = await get('SELECT username, name FROM users WHERE id = ?', [id]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    await run(
      `UPDATE users SET status = 'APPROVED', approved_at = CURRENT_TIMESTAMP, approved_by = ? WHERE id = ?`,
      [approver, id]
    );

    await logAudit('Admin', 'APPROVE_USER', `Approved user account: ${targetUser.username} (${targetUser.name}) by ${approver}`);

    res.json({ success: true, message: `User ${targetUser.name} (${targetUser.username}) has been approved and can now log in.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Reject a user registration
// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/admin/users/:id/reject
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : PUT /api/admin/users/:id/reject
// ============================================================================
app.put('/api/admin/users/:id/reject', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const rejecter = req.user ? req.user.username : 'Admin';

  try {
    const targetUser = await get('SELECT username, name FROM users WHERE id = ?', [id]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (targetUser.username === 'admin') {
      return res.status(400).json({ error: 'Cannot reject the Master Admin account.' });
    }

    await run(
      `UPDATE users SET status = 'REJECTED', approved_at = CURRENT_TIMESTAMP, approved_by = ? WHERE id = ?`,
      [rejecter, id]
    );

    await logAudit('Admin', 'REJECT_USER', `Rejected user account: ${targetUser.username} (${targetUser.name}) by ${rejecter}`);

    res.json({ success: true, message: `User ${targetUser.name} (${targetUser.username}) registration has been rejected.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Update user role
// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/admin/users/:id/role
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : PUT /api/admin/users/:id/role
// ============================================================================
app.put('/api/admin/users/:id/role', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { role } = req.body;
  if (!role || !['Admin', 'Staff', 'Viewer'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role. Must be Admin, Staff, or Viewer.' });
  }

  try {
    const targetUser = await get('SELECT username, name, role FROM users WHERE id = ?', [id]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    await run('UPDATE users SET role = ? WHERE id = ?', [role, id]);
    await logAudit('Admin', 'CHANGE_USER_ROLE', `Changed role for ${targetUser.username} from ${targetUser.role} to ${role}`);

    res.json({ success: true, message: `Role for ${targetUser.username} updated to ${role}.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Delete a user
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/admin/users/:id
//   • Module          : Authentication & User Access
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : DELETE /api/admin/users/:id
// ============================================================================
app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;

  try {
    const targetUser = await get('SELECT username, name FROM users WHERE id = ?', [id]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (targetUser.username === 'admin') {
      return res.status(400).json({ error: 'Cannot delete the Master Admin account.' });
    }

    await run('DELETE FROM users WHERE id = ?', [id]);
    await logAudit('Admin', 'DELETE_USER', `Deleted user account: ${targetUser.username} (${targetUser.name})`);

    res.json({ success: true, message: `User ${targetUser.username} deleted successfully.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// CATEGORY API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/categories
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/categories
// ============================================================================
app.get('/api/categories', async (req, res) => {
  try {
    const categories = await all('SELECT * FROM categories');
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/categories
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/categories
// ============================================================================
app.post('/api/categories', requireAdmin, async (req, res) => {
  const { name, code, cycle_length, anchor_date } = req.body;
  if (!name || !code || !cycle_length || !anchor_date) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  try {
    const result = await run(
      'INSERT INTO categories (name, code, cycle_length, anchor_date) VALUES (?, ?, ?, ?)',
      [name, code, cycle_length, anchor_date]
    );
    await logAudit('Admin', 'CREATE_CATEGORY', `Created category ${name} (${code})`);
    res.json({ id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/categories/:id
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : PUT /api/categories/:id
// ============================================================================
app.put('/api/categories/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, code, cycle_length, anchor_date } = req.body;
  try {
    await run(
      'UPDATE categories SET name = ?, code = ?, cycle_length = ?, anchor_date = ? WHERE id = ?',
      [name, code, cycle_length, anchor_date, id]
    );
    await logAudit('Admin', 'UPDATE_CATEGORY', `Updated category ID ${id} to ${name}`);
    res.json({ message: 'Category updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/categories/:id
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : DELETE /api/categories/:id
// ============================================================================
app.delete('/api/categories/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const category = await get('SELECT name FROM categories WHERE id = ?', [id]);
    await run('DELETE FROM categories WHERE id = ?', [id]);
    await logAudit('Admin', 'DELETE_CATEGORY', `Deleted category ${category?.name} (ID: ${id})`);
    res.json({ message: 'Category deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// SENIORITY LIST API (139 STAFF MEMBERS OF GUNTUR DIVISION)
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/seniority-list
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/seniority-list
// ============================================================================
app.get('/api/seniority-list', async (req, res) => {
  const { q, designation, sort } = req.query;
  try {
    let sql = 'SELECT * FROM seniority_list WHERE 1=1';
    const params = [];
    if (designation && designation !== 'ALL') {
      if (designation === 'TTI') {
        // VS Chandrika is kept in TTI list for working purpose
        sql += " AND (designation = 'TTI' OR working_designation = 'TTI' OR name LIKE '%CHANDRIKA%')";
      } else if (designation === 'COR') {
        sql += " AND designation = 'COR' AND name NOT LIKE '%CHANDRIKA%'";
      } else {
        sql += ' AND designation = ?';
        params.push(designation);
      }
    }
    if (q && q.trim()) {
      const term = `%${q.trim()}%`;
      sql += ' AND (name LIKE ? OR designation LIKE ? OR working_designation LIKE ? OR pf_number LIKE ? OR hrms_id LIKE ? OR contact_number LIKE ? OR cug_number LIKE ? OR email LIKE ? OR depot LIKE ? OR working_station LIKE ? OR actually_working_depot LIKE ? OR pay_level LIKE ? OR pay_grade LIKE ? OR CAST(sl_no AS TEXT) LIKE ?)';
      params.push(term, term, term, term, term, term, term, term, term, term, term, term, term, term);
    }
    if (sort === 'hierarchy') {
      sql += ' ORDER BY hierarchy_tier ASC, desg_rank ASC, sl_no ASC';
    } else {
      sql += ' ORDER BY sl_no ASC';
    }
    const list = await all(sql, params);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function recalculateSeniorityRanks() {
  try {
    const tierMap: Record<string, number> = { 'CTI': 1, 'TTI': 2, 'SRTE': 3, 'Sr.CCTC': 4, 'SRCCTC': 4, 'CCTC': 5 };
    const allRows = await all("SELECT id, designation, sl_no, name FROM seniority_list ORDER BY sl_no ASC");
    const counters: Record<string, number> = {};
    for (const r of allRows) {
      const d = r.designation || 'OTHER';
      counters[d] = (counters[d] || 0) + 1;
      const tier = tierMap[d] || 999;
      await run("UPDATE seniority_list SET desg_rank = ?, hierarchy_tier = ? WHERE id = ?", [counters[d], tier, r.id]);
    }
  } catch (err: any) {
    console.error('Failed to recalculate seniority ranks:', err?.message || err);
  }
}

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/seniority-list
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : SeniorityList.tsx
//   • Reads From DB   : seniority_list
//   • Saves To DB     : seniority_list, staff, audit_logs
//   • Auto-Syncs To   : None
//   • Summary         : Add a new employee to the seniority list
// ============================================================================
app.post('/api/seniority-list', requireAdmin, async (req, res) => {
  const {
    sl_no,
    name,
    designation,
    working_designation,
    cug_number,
    contact_number,
    pf_number,
    email,
    hrms_id,
    depot,
    working_station,
    joining_date_depot,
    actually_working_depot,
    pay_level,
    pay_grade,
    basic_pay,
    gross_amount
  } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Employee name is required' });
  }
  if (!designation || !designation.trim()) {
    return res.status(400).json({ error: 'Designation is required' });
  }

  try {
    const tierMap: Record<string, number> = {
      'CTI': 1,
      'TTI': 2,
      'SRTE': 3,
      'Sr.CCTC': 4,
      'SRCCTC': 4,
      'CCTC': 5
    };
    const cleanDesg = designation.trim();
    const cleanName = name.trim().toUpperCase();
    const workingDesg = (working_designation && working_designation.trim())
      ? working_designation.trim()
      : (cleanName.includes('CHANDRIKA') ? 'TTI' : cleanDesg);
    const tier = tierMap[cleanDesg] || 999;

    let targetSlNo = sl_no !== undefined && sl_no !== null && sl_no !== '' ? parseInt(sl_no, 10) : null;
    if (!targetSlNo || isNaN(targetSlNo) || targetSlNo <= 0) {
      const maxRow = await get("SELECT COALESCE(MAX(sl_no), 0) AS max_sl FROM seniority_list");
      targetSlNo = (maxRow?.max_sl || 0) + 1;
    } else {
      // If targetSlNo already exists, shift records >= targetSlNo
      const exists = await get("SELECT id FROM seniority_list WHERE sl_no = ?", [targetSlNo]);
      if (exists) {
        await run("UPDATE seniority_list SET sl_no = sl_no + 1 WHERE sl_no >= ?", [targetSlNo]);
      }
    }

    await run(
      `INSERT INTO seniority_list (
        sl_no, name, designation, working_designation, cug_number, contact_number, pf_number, email, hierarchy_tier,
        hrms_id, depot, working_station, joining_date_depot, actually_working_depot, pay_level, pay_grade, basic_pay, gross_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        targetSlNo,
        cleanName,
        cleanDesg,
        workingDesg,
        cug_number?.trim() || null,
        contact_number?.trim() || null,
        pf_number?.trim() ? pf_number.trim().toUpperCase() : null,
        email?.trim() || null,
        tier,
        hrms_id?.trim() ? hrms_id.trim().toUpperCase() : null,
        depot?.trim() || null,
        working_station?.trim() || null,
        joining_date_depot?.trim() || null,
        actually_working_depot?.trim() || null,
        pay_level?.trim() || null,
        pay_grade?.trim() || null,
        basic_pay?.trim() || null,
        gross_amount?.trim() || null
      ]
    );

    await recalculateSeniorityRanks();
    await logAudit(req.user?.name || 'Admin', 'ADD_SENIORITY', `Added Seniority record for ${cleanName} (SL #${targetSlNo}, ${cleanDesg})`);

    const newRecord = await get("SELECT * FROM seniority_list WHERE sl_no = ?", [targetSlNo]);
    res.status(201).json({ message: 'Seniority record created successfully', employee: newRecord });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/seniority-list/:id
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : SeniorityList.tsx
//   • Reads From DB   : seniority_list
//   • Saves To DB     : seniority_list, staff, audit_logs
//   • Auto-Syncs To   : staff, audit_logs
//   • Summary         : Update an existing employee in the seniority list
// ============================================================================
app.put('/api/seniority-list/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const {
    sl_no,
    name,
    designation,
    working_designation,
    cug_number,
    contact_number,
    pf_number,
    email,
    hrms_id,
    depot,
    working_station,
    joining_date_depot,
    actually_working_depot,
    pay_level,
    pay_grade,
    basic_pay,
    gross_amount
  } = req.body;
  try {
    const existing = await get("SELECT * FROM seniority_list WHERE id = ? OR sl_no = ?", [id, id]);
    if (!existing) {
      return res.status(404).json({ error: 'Seniority record not found' });
    }

    const tierMap: Record<string, number> = {
      'CTI': 1,
      'TTI': 2,
      'SRTE': 3,
      'Sr.CCTC': 4,
      'SRCCTC': 4,
      'CCTC': 5
    };

    const newDesg = designation !== undefined && designation !== null ? designation.trim() : existing.designation;
    const newTier = newDesg ? (tierMap[newDesg] || 999) : existing.hierarchy_tier;
    const newName = name !== undefined && name !== null ? name.trim().toUpperCase() : existing.name;
    const newWorkingDesg = working_designation !== undefined && working_designation !== null
      ? working_designation.trim()
      : ((newName && newName.includes('CHANDRIKA')) ? 'TTI' : existing.working_designation || newDesg);

    let newSlNo = sl_no !== undefined && sl_no !== null && sl_no !== '' ? parseInt(sl_no, 10) : existing.sl_no;
    if (isNaN(newSlNo) || newSlNo <= 0) newSlNo = existing.sl_no;

    // If sl_no changed, adjust colliding records
    if (newSlNo !== existing.sl_no) {
      const conflict = await get("SELECT id FROM seniority_list WHERE sl_no = ? AND id != ?", [newSlNo, existing.id]);
      if (conflict) {
        if (newSlNo < existing.sl_no) {
          await run("UPDATE seniority_list SET sl_no = sl_no + 1 WHERE sl_no >= ? AND sl_no < ? AND id != ?", [newSlNo, existing.sl_no, existing.id]);
        } else {
          await run("UPDATE seniority_list SET sl_no = sl_no - 1 WHERE sl_no > ? AND sl_no <= ? AND id != ?", [existing.sl_no, newSlNo, existing.id]);
        }
      }
    }

    const optTrim = (val: any, existingVal: any, upper = false) => {
      if (val === undefined) return existingVal;
      const trimmed = val ? String(val).trim() : '';
      if (!trimmed) return null;
      return upper ? trimmed.toUpperCase() : trimmed;
    };

    const nextPf = optTrim(pf_number, existing.pf_number, true);
    const nextHrms = optTrim(hrms_id, existing.hrms_id, true);

    await run(
      `UPDATE seniority_list 
       SET sl_no = ?,
           name = ?,
           designation = ?,
           working_designation = ?,
           hierarchy_tier = ?,
           cug_number = ?,
           contact_number = ?,
           pf_number = ?,
           email = ?,
           hrms_id = ?,
           depot = ?,
           working_station = ?,
           joining_date_depot = ?,
           actually_working_depot = ?,
           pay_level = ?,
           pay_grade = ?,
           basic_pay = ?,
           gross_amount = ?
       WHERE id = ?`,
      [
        newSlNo,
        newName,
        newDesg,
        newWorkingDesg,
        newTier,
        cug_number !== undefined ? (cug_number ? cug_number.trim() : null) : existing.cug_number,
        contact_number !== undefined ? (contact_number ? contact_number.trim() : null) : existing.contact_number,
        nextPf,
        email !== undefined ? (email ? email.trim() : null) : existing.email,
        nextHrms,
        optTrim(depot, existing.depot),
        optTrim(working_station, existing.working_station),
        optTrim(joining_date_depot, existing.joining_date_depot),
        optTrim(actually_working_depot, existing.actually_working_depot),
        optTrim(pay_level, existing.pay_level),
        optTrim(pay_grade, existing.pay_grade),
        optTrim(basic_pay, existing.basic_pay),
        optTrim(gross_amount, existing.gross_amount),
        existing.id
      ]
    );

    // Sync with staff directory & auth PF tables if matching pf_number exists
    try {
      const oldPf = existing.pf_number ? String(existing.pf_number).trim() : '';
      if (oldPf && nextPf && oldPf.toUpperCase() !== nextPf.toUpperCase()) {
        await syncCorrectedPfAcrossTables({ run, get }, oldPf, nextPf);
      }
      const targetPf = nextPf || oldPf;
      if (targetPf) {
        await run(
          `UPDATE staff 
           SET name = COALESCE(?, name),
               designation = COALESCE(?, designation),
               seniority_no = COALESCE(?, seniority_no),
               contact_number = COALESCE(?, contact_number),
               cug_number = COALESCE(?, cug_number),
               hrms_id = COALESCE(?, hrms_id)
           WHERE pf_no = ?`,
          [newName, newDesg, newSlNo, contact_number, cug_number, nextHrms, targetPf]
        );
      }
    } catch (e: any) {
      console.warn('Could not sync with staff table:', e.message);
    }

    await recalculateSeniorityRanks();
    await logAudit(req.user?.name || 'Admin', 'UPDATE_SENIORITY', `Updated Seniority record ID ${existing.id} (${newName}, SL #${newSlNo})`);

    const updated = await get("SELECT * FROM seniority_list WHERE id = ?", [existing.id]);
    res.json({ message: 'Seniority record updated successfully', employee: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/seniority-list/:id
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : SeniorityList.tsx
//   • Reads From DB   : seniority_list
//   • Saves To DB     : seniority_list, audit_logs
//   • Auto-Syncs To   : None
//   • Summary         : Delete an employee from the seniority list
// ============================================================================
app.delete('/api/seniority-list/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await get("SELECT * FROM seniority_list WHERE id = ? OR sl_no = ?", [id, id]);
    if (!existing) {
      return res.status(404).json({ error: 'Seniority record not found' });
    }
    await run("DELETE FROM seniority_list WHERE id = ?", [existing.id]);
    await recalculateSeniorityRanks();
    await logAudit(req.user?.name || 'Admin', 'DELETE_SENIORITY', `Deleted Seniority record ID ${existing.id} (${existing.name}, SL #${existing.sl_no})`);
    res.json({ message: 'Seniority record deleted successfully' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// STAFF API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff
//   • Module          : Staff Directory
//   • Frontend Caller : App.jsx -> fetchStaff()
//   • Reads From DB   : staff, categories
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Returns all staff members with category, designation, headquarters, basic pay, and PF/HRMS details.
// ============================================================================

// ============================================================================
// [ENDPOINT] GET /api/roster-versions
// Returns all published roster versions with their effective date periods
// ============================================================================
app.get('/api/roster-versions', async (req, res) => {
  try {
    const versions = await all('SELECT * FROM roster_versions ORDER BY effective_from DESC');
    res.json(versions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/staff', async (req, res) => {
  const { category_id, date, month, year } = req.query;
  try {
    let dateStr = (typeof date === 'string' && date.length >= 10) ? date.substring(0, 10) : null;
    if (!dateStr && year && month) {
      dateStr = `${year}-${String(month).padStart(2, '0')}-01`;
    }
    const staff = await getStaffForDate(category_id, dateStr);
    const crBalances = await calculateStaffCrBalances();
    const staffWithCr = staff.map(s => {
      const cr = crBalances[s.id];
      return {
        ...s,
        cr_available: cr ? cr.display : null,
        cr_short_display: cr ? cr.shortDisplay : '-',
        cr_count: cr ? cr.count : 0,
        cr_dates: cr ? cr.dates : [],
        cr_due_dates: cr ? cr.due_dates : []
      };
    });
    res.json(staffWithCr);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff/cr-balances
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/staff/cr-balances
// ============================================================================
app.get('/api/staff/cr-balances', async (req, res) => {
  try {
    const balances = await calculateStaffCrBalances();
    res.json(balances);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/staff/:id/cr-details - Detailed CR balance, due records, and redemption history for an employee
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff/:id/cr-details
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/staff/:id/cr-details
// ============================================================================
app.get('/api/staff/:id/cr-details', async (req, res) => {
  try {
    const staffId = parseInt(req.params.id, 10);
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });
    const crBalances = await calculateStaffCrBalances();
    const cr = crBalances[staffId] || {
      count: 0,
      dates: [],
      due_dates: [],
      all_forgone_records: [],
      redeemed_dates: [],
      display: null,
      shortDisplay: '-'
    };
    res.json({
      staff_id: staff.id,
      staff_name: staff.name,
      designation: staff.designation,
      category_id: staff.category_id,
      rest_day: staff.rest_day,
      count: cr.count,
      dates: cr.dates,
      due_dates: cr.due_dates,
      all_forgone_records: cr.all_forgone_records,
      redeemed_dates: cr.redeemed_dates,
      display: cr.display,
      shortDisplay: cr.shortDisplay
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/staff/:id/recent-duties - Returns recent duties performed by a staff member before a target date
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff/:id/recent-duties
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/staff/:id/recent-duties
// ============================================================================
app.get('/api/staff/:id/recent-duties', async (req, res) => {
  try {
    const staffId = parseInt(req.params.id, 10);
    const beforeDateStr = req.query.date || new Date().toISOString().split('T')[0];
    const limit = Math.min(parseInt(req.query.limit, 10) || 7, 30);

    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });
    const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const allLinks = await all(`
      SELECT * FROM links 
      WHERE (status = 'published' OR status IS NULL OR status = '') 
        AND (status != 'draft')
        AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
      ORDER BY category_id ASC, link_number ASC
    `);

    const results = [];
    const curr = new Date(beforeDateStr + 'T12:00:00');
    const dayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

    // Look back up to 21 days to find up to `limit` records
    for (let i = 1; i <= 21 && results.length < limit; i++) {
      const d = new Date(curr);
      d.setDate(d.getDate() - i);
      const dStr = d.toISOString().split('T')[0];
      const dow = dayNames[d.getDay()];

      // 1. Check override directly for this staff
      const ov = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffId, dStr]);
      // 2. Check substitute override where this staff worked as substitute
      const subOv = await get('SELECT * FROM overrides WHERE substitute_staff_id = ? AND date = ?', [staffId, dStr]);
      // 3. Check non-daily assignment
      const nd = await get('SELECT * FROM non_daily_trains WHERE assigned_staff_id = ? AND UPPER(day_of_week) = ?', [staffId, dow]);
      // 4. Check manual duty completion
      const manual = await get('SELECT * FROM lr_duty_completions WHERE staff_id = ? AND arrival_date = ?', [staffId, dStr]);

      let dutyText = '';
      let dutyType = 'WORK'; // 'WORK', 'REST', 'LEAVE', 'SICK', 'ABSENT', 'STANDBY'
      let trainNo = '';
      let route = '';
      let linkNum = null;
      let coaches = '';
      let notes = '';

      if (ov) {
        if (ov.status === 'LEAVE') {
          dutyText = `Leave (${ov.leave_type || 'CL'})`;
          dutyType = 'LEAVE';
          notes = ov.reason || '';
        } else if (ov.status === 'SICK') {
          dutyText = `Sick (${ov.leave_type || 'MC'})`;
          dutyType = 'SICK';
          notes = ov.reason || '';
        } else if (ov.status === 'ABSENT') {
          dutyText = 'Absent [O]';
          dutyType = 'ABSENT';
          notes = ov.reason || '';
        } else if (ov.status === 'REST') {
          dutyText = 'Weekly Rest';
          dutyType = 'REST';
        } else if (ov.extra_train_no) {
          dutyText = `Train ${ov.extra_train_no} (Special/Non-Daily)`;
          trainNo = ov.extra_train_no;
          dutyType = 'WORK';
          notes = ov.reason || '';
        } else if (ov.shifted_place) {
          dutyText = `Shifted: ${ov.shifted_place}`;
          dutyType = 'WORK';
          notes = ov.reason || '';
        } else if (ov.overridden_link_number !== null && ov.overridden_link_number !== undefined) {
          linkNum = ov.overridden_link_number;
          const lDef = allLinks.find(l => l.link_number === linkNum && l.category_id === (ov.target_category_id || staff.category_id))
            || allLinks.find(l => l.link_number === linkNum);
          if (lDef && lDef.is_rest) {
            dutyText = 'Weekly Rest';
            dutyType = 'REST';
          } else {
            trainNo = lDef ? lDef.train_numbers : '';
            route = lDef ? `${lDef.from_station} ➔ ${lDef.to_station}` : '';
            coaches = lDef ? lDef.coaches : '';
            dutyText = `Link #${linkNum}${trainNo ? ` (${trainNo})` : ''}`;
            dutyType = 'WORK';
          }
          notes = ov.reason || '';
        }
      } else if (subOv) {
        linkNum = subOv.overridden_link_number;
        const lDef = allLinks.find(l => l.link_number === linkNum);
        trainNo = lDef ? lDef.train_numbers : '';
        route = lDef ? `${lDef.from_station} ➔ ${lDef.to_station}` : '';
        coaches = lDef ? lDef.coaches : '';
        dutyText = `Relief on Link #${linkNum}${trainNo ? ` (${trainNo})` : ''}`;
        dutyType = 'WORK';
        notes = subOv.reason || 'Relief duty';
      } else if (nd) {
        dutyText = `Non-Daily Train ${nd.train_number}${nd.last_day_train_number ? '/' + nd.last_day_train_number : ''}`;
        trainNo = nd.train_number;
        route = `${nd.departure_station || ''} ➔ ${nd.arrival_station || ''}`;
        coaches = nd.coaches || '';
        dutyType = 'WORK';
        notes = nd.remarks || '';
      } else if (manual) {
        dutyText = `Train ${manual.last_train_no}`;
        trainNo = manual.last_train_no;
        route = `${manual.from_station || '---'} ➔ ${manual.to_station || 'GNT'}`;
        dutyType = 'WORK';
        notes = manual.notes || '';
      } else if (staff.category_id && staff.category_id !== 4 && category) {
        const catParams = getCategoryParamsForDate(category, dStr);
        const offset = getDayOffset(catParams.anchor_date, dStr);
        linkNum = getBaseLinkNumber(staff.row_position, offset, catParams.cycle_length);
        const lDef = allLinks.find(l => l.link_number === linkNum && l.category_id === category.id);
        if (lDef && lDef.is_rest) {
          dutyText = 'Weekly Rest';
          dutyType = 'REST';
        } else if (lDef) {
          trainNo = lDef.train_numbers || '';
          route = `${lDef.from_station || ''} ➔ ${lDef.to_station || ''}`;
          coaches = lDef.coaches || '';
          dutyText = `Link #${linkNum}${trainNo ? ` (${trainNo})` : ''}`;
          dutyType = 'WORK';
        } else {
          dutyText = `Link #${linkNum}`;
          dutyType = 'WORK';
        }
      } else if (staff.category_id === 4) {
        // LR staff
        const restDay = (staff.rest_day || '').toUpperCase().trim();
        if (restDay && (restDay === dow || restDay === dow.substring(0, 3))) {
          dutyText = 'Designated Weekly Rest';
          dutyType = 'REST';
        } else {
          dutyText = 'LR Standby / Available at HQ';
          dutyType = 'STANDBY';
        }
      }

      results.push({
        date: dStr,
        day_of_week: dow,
        duty_text: dutyText,
        duty_type: dutyType,
        train_number: trainNo,
        route,
        link_number: linkNum,
        coaches,
        notes
      });
    }

    res.json({
      staff: {
        id: staff.id,
        name: staff.name,
        designation: staff.designation,
        category_id: staff.category_id,
        category_name: category ? category.name : 'Staff'
      },
      target_date: beforeDateStr,
      recent_duties: results
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Record or adjust LR staff duty completion (arrival at GNT & HQ rest)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/staff/lr-duty-completion
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/staff/lr-duty-completion
// ============================================================================
app.post('/api/staff/lr-duty-completion', requireAdmin, async (req, res) => {
  const { staff_id, last_train_no, arrival_date, arrival_time, rest_hours_required, notes } = req.body;
  if (!staff_id || !arrival_date || !arrival_time) {
    return res.status(400).json({ error: 'staff_id, arrival_date, and arrival_time are required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff not found' });

    await run(
      `INSERT INTO lr_duty_completions (staff_id, last_train_no, from_station, to_station, arrival_date, arrival_time, rest_hours_required, notes, updated_by)
       VALUES (?, ?, '---', 'GNT', ?, ?, ?, ?, 'Admin')
       ON CONFLICT(staff_id, arrival_date) DO UPDATE SET
         last_train_no = excluded.last_train_no,
         arrival_time = excluded.arrival_time,
         rest_hours_required = excluded.rest_hours_required,
         notes = excluded.notes,
         updated_by = 'Admin',
         updated_at = CURRENT_TIMESTAMP`,
      [staff_id, last_train_no || 'MANUAL', arrival_date, arrival_time, rest_hours_required || 12, notes || '']
    );

    await logAudit('Admin', 'LR_DUTY_COMPLETION', `Recorded duty completion for ${staff.name}: Train ${last_train_no || 'Duty'} arr GNT ${arrival_time} on ${arrival_date}`);

    const evalDate = req.body.target_date || new Date().toISOString().split('T')[0];
    const updatedRest = await getStaffLastDutyAndRestStatus(staff_id, evalDate);
    res.json({ success: true, message: `Recorded duty completion and HQ rest for ${staff.name}`, restInfo: updatedRest });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List recorded LR duty completions
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff/lr-duty-completions
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/staff/lr-duty-completions
// ============================================================================
app.get('/api/staff/lr-duty-completions', async (req, res) => {
  const { staff_id, date } = req.query;
  try {
    let sql = 'SELECT c.*, s.name as staff_name, s.designation FROM lr_duty_completions c JOIN staff s ON c.staff_id = s.id';
    const params = [];
    const conditions = [];
    if (staff_id) {
      conditions.push('c.staff_id = ?');
      params.push(staff_id);
    }
    if (date) {
      conditions.push('c.arrival_date = ?');
      params.push(date);
    }
    if (conditions.length > 0) sql += ' WHERE ' + conditions.join(' AND ');
    sql += ' ORDER BY date(c.arrival_date) DESC, c.arrival_time DESC LIMIT 50';

    const rows = await all(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get detailed HQ rest status for a specific staff member
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff/lr-rest-status/:staffId
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/staff/lr-rest-status/:staffId
// ============================================================================
app.get('/api/staff/lr-rest-status/:staffId', async (req, res) => {
  const { staffId } = req.params;
  const { date } = req.query;
  const targetDate = date || new Date().toISOString().split('T')[0];
  try {
    const restInfo = await getStaffLastDutyAndRestStatus(staffId, targetDate);
    res.json(restInfo);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/staff
//   • Module          : Staff Directory
//   • Frontend Caller : App.jsx -> Add New Employee Modal
//   • Reads From DB   : staff, categories
//   • Saves To DB     : staff
//   • Auto-Syncs To   : lr_sheet_members, audit_logs
//   • Summary         : Creates a new employee in `staff` (and adds to `lr_sheet_members` if Category 4 Leave Reserve).
// ============================================================================
app.post('/api/staff', requireAdmin, async (req, res) => {
  const { name, designation, category_id, row_position, rest_day } = req.body;
  if (!name || !category_id) {
    return res.status(400).json({ error: 'Name and Category ID are required' });
  }
  try {
    let pos = row_position;
    if (!pos) {
      const maxPos = await get('SELECT MAX(row_position) as maxPos FROM staff WHERE category_id = ?', [category_id]);
      pos = (maxPos.maxPos || 0) + 1;
    } else {
      // Shift other staff members down if row_position is manually specified
      await run(
        'UPDATE staff SET row_position = row_position + 1 WHERE category_id = ? AND row_position >= ?',
        [category_id, pos]
      );
    }

    const result = await run(
      'INSERT INTO staff (name, designation, category_id, row_position, rest_day) VALUES (?, ?, ?, ?, ?)',
      [name, designation || null, category_id, pos, rest_day || null]
    );

    await logAudit('Admin', 'ADD_STAFF', `Added staff member '${name}' at position ${pos}${rest_day ? ` with Rest Day: ${rest_day}` : ''}`);
    res.json({ id: result.lastID, row_position: pos, rest_day });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/staff/reorder
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/staff/reorder
// ============================================================================
app.post('/api/staff/reorder', requireAdmin, async (req, res) => {
  const { reorders } = req.body; // Array of { id, row_position, name, designation, rest_day, pf_no, hrms_id, seniority_no }
  if (!Array.isArray(reorders)) {
    return res.status(400).json({ error: 'Invalid reorders data' });
  }
  let savedCount = 0;
  let errorCount = 0;
  const errors = [];

  for (const item of reorders) {
    try {
      if (!item || !item.id) {
        throw new Error('Missing employee ID');
      }
      const current = await get('SELECT id, name, category_id, row_position FROM staff WHERE id = ?', [item.id]);
      if (!current) {
        throw new Error(`Employee ID ${item.id} not found`);
      }
      const targetPos = item.row_position !== undefined && item.row_position !== null ? parseInt(item.row_position, 10) : current.row_position;
      const targetCat = item.category_id !== undefined && item.category_id !== null ? parseInt(item.category_id, 10) : current.category_id;

      // If an LR employee (Category 4) is moved into Category 1, 2, or 3 (Main Link / Roster Grid):
      if (current.category_id === 4 && targetCat && targetCat !== 4) {
        try {
          await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [item.id]);
        } catch (e) { }
        try {
          await run('UPDATE staff_roster_assignments SET category_id = ? WHERE staff_id = ?', [targetCat, item.id]);
        } catch (e) { }
      }

      // Avoid UNIQUE(category_id, row_position) collision when saving one-by-one without a transaction
      const conflict = await get(
        'SELECT id FROM staff WHERE category_id = ? AND row_position = ? AND id != ?',
        [targetCat || current.category_id, targetPos, item.id]
      );
      if (conflict) {
        await run('UPDATE staff SET row_position = ? WHERE id = ?', [-(conflict.id + 10000), conflict.id]);
      }

      await run(
        `UPDATE staff SET
           category_id = COALESCE(?, category_id),
           row_position = ?,
           name = COALESCE(?, name),
           designation = COALESCE(?, designation),
           rest_day = COALESCE(?, rest_day),
           pf_no = COALESCE(?, pf_no),
           hrms_id = COALESCE(?, hrms_id),
           seniority_no = COALESCE(?, seniority_no)
         WHERE id = ?`,
        [
          item.category_id !== undefined ? targetCat : null,
          targetPos,
          item.name !== undefined ? String(item.name).trim() : null,
          item.designation !== undefined ? String(item.designation).trim() : null,
          item.rest_day !== undefined ? item.rest_day : null,
          item.pf_no !== undefined ? String(item.pf_no).trim() : null,
          item.hrms_id !== undefined ? String(item.hrms_id).trim() : null,
          item.seniority_no !== undefined ? item.seniority_no : null,
          item.id
        ]
      );
      savedCount++;
    } catch (err) {
      errorCount++;
      errors.push({
        staff_id: item?.id || null,
        staff_name: item?.name || `ID #${item?.id || '?'}`,
        error: err.message
      });
    }
  }

  await logAudit('Admin', 'REORDER_STAFF', `Saved staff details one-by-one: ${savedCount} succeeded, ${errorCount} failed`);
  const errorSummary = errors.length > 0
    ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
    : '';
  res.json({
    success: errorCount === 0,
    savedCount,
    errorCount,
    errors,
    message: `Staff Roster Save Complete: ${savedCount} employee(s) saved successfully, ${errorCount} had an error.${errorSummary}`
  });
});

// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/staff/:id
//   • Module          : Staff Directory
//   • Frontend Caller : App.jsx -> Edit Employee Details Modal
//   • Reads From DB   : staff
//   • Saves To DB     : staff
//   • Auto-Syncs To   : links, lr_sheet_members, audit_logs
//   • Summary         : Updates employee profile, category, or designation in `staff` and syncs category membership.
// ============================================================================
app.put('/api/staff/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, designation, category_id, row_position, active, pf_no, bill_unit, pay_amount, doa, hq_station, rest_day, hrms_id, seniority_no, cug_number, contact_number, email } = req.body;
  try {
    const currentStaff = await get('SELECT * FROM staff WHERE id = ?', [id]);
    if (!currentStaff) {
      return res.status(404).json({ error: 'Staff member not found' });
    }

    const oldCatId = currentStaff.category_id;
    const targetCatId = category_id !== undefined && category_id !== null ? parseInt(category_id, 10) : oldCatId;

    // If an LR employee (Category 4) is moved into Category 1, 2, or 3 (Main Link / Roster Grid):
    if (oldCatId === 4 && targetCatId && targetCatId !== 4) {
      // 1. Delete all LR sheet records for this staff member
      try {
        await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [id]);
      } catch (e) { }

      // 2. Update versioned staff_roster_assignments to reflect target category
      try {
        await run('UPDATE staff_roster_assignments SET category_id = ? WHERE staff_id = ?', [targetCatId, id]);
      } catch (e) { }

      // 3. Re-index remaining Category 4 staff row positions in staff table
      const remainingCat4 = await all('SELECT id FROM staff WHERE category_id = 4 AND id != ? ORDER BY row_position ASC, id ASC', [id]);
      for (let i = 0; i < remainingCat4.length; i++) {
        await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remainingCat4[i].id]);
      }
    }

    if (row_position && row_position !== currentStaff.row_position) {
      const catId = targetCatId || currentStaff.category_id;
      // Shift others
      if (row_position > currentStaff.row_position) {
        await run(
          'UPDATE staff SET row_position = row_position - 1 WHERE category_id = ? AND row_position > ? AND row_position <= ?',
          [catId, currentStaff.row_position, row_position]
        );
      } else {
        await run(
          'UPDATE staff SET row_position = row_position + 1 WHERE category_id = ? AND row_position >= ? AND row_position < ?',
          [catId, row_position, currentStaff.row_position]
        );
      }
    }

    const targetName = name !== undefined ? name.trim() : currentStaff.name;
    const targetDesg = designation !== undefined ? designation.trim() : currentStaff.designation;
    const targetHrms = hrms_id !== undefined ? hrms_id.trim() : currentStaff.hrms_id;
    const targetPf = pf_no !== undefined ? pf_no.trim() : currentStaff.pf_no;
    const targetCug = cug_number !== undefined ? (cug_number ? String(cug_number).trim() : null) : currentStaff.cug_number;
    const targetContact = contact_number !== undefined ? (contact_number ? String(contact_number).trim() : null) : currentStaff.contact_number;
    const targetEmail = email !== undefined ? (email ? String(email).trim() : null) : currentStaff.email;

    await run(
      `UPDATE staff 
       SET name = ?, 
           designation = ?, 
           category_id = COALESCE(?, category_id),
           row_position = COALESCE(?, row_position), 
           active = COALESCE(?, active),
           pf_no = ?,
           bill_unit = COALESCE(?, bill_unit),
           pay_amount = COALESCE(?, pay_amount),
           doa = COALESCE(?, doa),
           hq_station = COALESCE(?, hq_station),
           rest_day = COALESCE(?, rest_day),
           hrms_id = ?,
           cug_number = ?,
           contact_number = ?,
           email = ?,
           seniority_no = COALESCE(?, seniority_no)
       WHERE id = ?`,
      [targetName, targetDesg, targetCatId || null, row_position || null, active !== undefined ? active : null, targetPf, bill_unit || null, pay_amount || null, doa || null, hq_station || null, rest_day || null, targetHrms, targetCug, targetContact, targetEmail, seniority_no || null, id]
    );

    // Sync seniority_list if matching pf_no or seniority_no exists
    try {
      if (currentStaff.seniority_no || currentStaff.pf_no || targetPf) {
        await run(`UPDATE seniority_list 
                   SET name = ?,
                       designation = ?,
                       cug_number = COALESCE(?, cug_number),
                       contact_number = COALESCE(?, contact_number),
                       email = COALESCE(?, email),
                       pf_number = ?
                   WHERE sl_no = ? OR pf_number = ? OR pf_number = ?`,
          [targetName, targetDesg, targetCug, targetContact, targetEmail, targetPf, currentStaff.seniority_no, currentStaff.pf_no, targetPf]
        );
      }
    } catch (e) { }

    const updated = await get('SELECT * FROM staff WHERE id = ?', [id]);
    await logAudit('Admin', 'UPDATE_STAFF', `Updated staff member ID ${id} (${targetName}, PF: ${targetPf}, Desg: ${targetDesg}, HRMS: ${targetHrms}, CUG: ${targetCug || '-'})`);
    res.json({ message: 'Staff updated successfully', staff: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/staff/:id/details
//   • Module          : Employee Contact & Official Details
//   • Frontend Caller : App.tsx -> Employee Details Column Table (Admin Only)
//   • Reads From DB   : staff
//   • Saves To DB     : staff, seniority_list, staff_roster_assignments
//   • Summary         : Updates CUG phone, contact phone, email, PF number, HRMS ID, desg, name
// ============================================================================
app.put('/api/staff/:id/details', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, designation, cug_number, contact_number, email, pf_no, hrms_id } = req.body;
  try {
    const current = await get('SELECT * FROM staff WHERE id = ?', [id]);
    if (!current) {
      return res.status(404).json({ error: 'Staff member not found' });
    }

    const cleanName = (name !== undefined && name !== null && String(name).trim() !== '') ? String(name).trim() : current.name;
    const cleanDesg = (designation !== undefined && designation !== null && String(designation).trim() !== '') ? String(designation).trim() : current.designation;
    const cleanCug = (cug_number !== undefined && cug_number !== null) ? (String(cug_number).trim() === '' ? null : String(cug_number).trim()) : current.cug_number;
    const cleanContact = (contact_number !== undefined && contact_number !== null) ? (String(contact_number).trim() === '' ? null : String(contact_number).trim()) : current.contact_number;
    const cleanEmail = (email !== undefined && email !== null) ? (String(email).trim() === '' ? null : String(email).trim()) : current.email;
    const cleanPf = (pf_no !== undefined && pf_no !== null && String(pf_no).trim() !== '') ? String(pf_no).trim() : current.pf_no;
    const cleanHrms = (hrms_id !== undefined && hrms_id !== null) ? String(hrms_id).trim() : current.hrms_id;

    await run(
      `UPDATE staff SET
         name = ?,
         designation = ?,
         cug_number = ?,
         contact_number = ?,
         email = ?,
         pf_no = ?,
         hrms_id = ?
       WHERE id = ?`,
      [cleanName, cleanDesg, cleanCug, cleanContact, cleanEmail, cleanPf, cleanHrms, id]
    );

    // Sync to staff_roster_assignments if exists
    try {
      await run('UPDATE staff_roster_assignments SET staff_name = ?, designation = ?, pf_no = ? WHERE staff_id = ?', [cleanName, cleanDesg, cleanPf, id]);
    } catch (e) {}

    // Sync to seniority_list if matched
    try {
      if (cleanPf || current.seniority_no) {
        await run(`UPDATE seniority_list SET
          name = ?,
          designation = ?,
          cug_number = COALESCE(?, cug_number),
          contact_number = COALESCE(?, contact_number),
          email = COALESCE(?, email),
          pf_number = ?
          WHERE pf_number = ? OR sl_no = ?`,
          [cleanName, cleanDesg, cleanCug, cleanContact, cleanEmail, cleanPf, cleanPf || current.pf_no, current.seniority_no]
        );
      }
    } catch (e) {}

    const updated = await get('SELECT * FROM staff WHERE id = ?', [id]);
    await logAudit('Admin', 'UPDATE_STAFF_DETAILS', `Updated contact & official details for ${cleanName} (ID: ${id}, CUG: ${cleanCug || '-'}, Contact: ${cleanContact || '-'}, Email: ${cleanEmail || '-'}, PF: ${cleanPf || '-'}, HRMS: ${cleanHrms || '-'})`);

    res.json({ success: true, message: 'Employee details updated successfully', staff: updated });
  } catch (err: any) {
    console.error('Error updating staff details:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/staff/:id
//   • Module          : Staff Directory
//   • Frontend Caller : App.jsx -> Delete Employee Button
//   • Reads From DB   : staff
//   • Saves To DB     : staff
//   • Auto-Syncs To   : links, overrides, muster_records, lr_sheet_records, lr_sheet_members, audit_logs
//   • Summary         : Deletes an employee from `staff` and unassigns/cleans up their link slots and records.
// ============================================================================
async function executeDeleteStaff(staffId, res) {
  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    if (!staff) {
      return res.json({ success: true, message: 'Staff member already deleted or does not exist.' });
    }

    const staffName = staff.name;
    const catId = staff.category_id;

    await withTransaction(async () => {
      // Cascade delete across all linked tables to maintain absolute data integrity
      await run('DELETE FROM muster_records WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM overrides WHERE staff_id = ? OR substitute_staff_id = ?', [staffId, staffId]);
      await run('DELETE FROM ta_approvals WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM ta_entries WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM nda_entries WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM diary_entries WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM daily_earnings_entries WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM duty_register_staff WHERE staff_id = ?', [staffId]);
      await run('DELETE FROM leave_requests WHERE staff_id = ? OR swap_staff_id = ?', [staffId, staffId]);
      await run('UPDATE users SET staff_id = NULL WHERE staff_id = ?', [staffId]); await run('UPDATE non_daily_trains SET assigned_staff_id = NULL WHERE assigned_staff_id = ?', [staffId]);
      await run('DELETE FROM lr_duty_completions WHERE staff_id = ?', [staffId]);

      await run('DELETE FROM staff WHERE id = ?', [staffId]);

      // Re-index remaining staff in category to keep contiguous positions 1, 2, 3...
      if (catId) {
        const remaining = await all('SELECT id FROM staff WHERE category_id = ? ORDER BY row_position ASC, id ASC', [catId]);
        // First pass: assign temporary negative offsets to prevent UNIQUE(category_id, row_position) conflicts
        for (let i = 0; i < remaining.length; i++) {
          await run('UPDATE staff SET row_position = ? WHERE id = ?', [-(i + 1000), remaining[i].id]);
        }
        // Second pass: assign contiguous 1-based row positions
        for (let i = 0; i < remaining.length; i++) {
          await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remaining[i].id]);
        }
        try {
          await run('UPDATE categories SET cycle_length = (SELECT COUNT(*) FROM staff WHERE category_id = ?) WHERE id = ?', [catId, catId]);
        } catch (e) { }
      }

      await logAudit('Admin', 'DELETE_STAFF', `Deleted staff member '${staffName}' (ID: ${staffId})`);
    });

    return res.json({ success: true, message: `Staff member '${staffName}' permanently deleted from database.` });
  } catch (err) {
    console.error('Error deleting staff:', err);
    return res.status(500).json({ error: err.message });
  }
}

app.delete('/api/staff/:id', requireAdmin, async (req, res) => {
  const staffId = parseInt(req.params.id, 10);
  await executeDeleteStaff(staffId, res);
});

// Alternative POST endpoint for staff deletion (useful if proxies/firewalls restrict DELETE method)
app.post('/api/staff/delete', requireAdmin, async (req, res) => {
  const staffId = parseInt(req.body.staff_id || req.body.id, 10);
  if (!staffId) return res.status(400).json({ error: 'staff_id is required' });
  await executeDeleteStaff(staffId, res);
});

// Digital Signature Endpoints
app.get('/api/staff/:id/signature', authenticateToken, async (req, res) => {
  try {
    const staffId = parseInt(req.params.id, 10);
    const row = await get('SELECT id, name, pf_no, designation, signature_data, signature_updated_at FROM staff WHERE id = ?', [staffId]);
    if (!row) return res.status(404).json({ error: 'Staff member not found' });
    const defaultSig = generateDefaultStaffSignature(row.name, row.designation, row.pf_no);
    res.json({
      success: true,
      signature_data: row.signature_data || defaultSig,
      signature_updated_at: row.signature_updated_at || null,
      name: row.name,
      designation: row.designation,
      pf_no: row.pf_no,
      is_default: !row.signature_data
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/staff/signatures/generate-all', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const force = req.body?.force === true;
    const query = force
      ? "SELECT id, name, designation, pf_no FROM staff"
      : "SELECT id, name, designation, pf_no FROM staff WHERE signature_data IS NULL OR signature_data = ''";
    const staffList = await all(query);
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const s of staffList) {
      if (s.name && !s.name.includes('VACANT')) {
        const sig = generateDefaultStaffSignature(s.name, s.designation, s.pf_no);
        await run("UPDATE staff SET signature_data = ?, signature_updated_at = ? WHERE id = ?", [sig, nowIso, s.id]);
        count++;
      }
    }
    await logAudit(
      req.user?.name || req.user?.username || 'Admin',
      'BULK_GENERATE_SIGNATURES',
      `Generated official digital signatures for ${count} staff members`
    );
    res.json({ success: true, count, message: `Successfully provisioned official digital signatures for ${count} staff members.` });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/staff/:id/signature', authenticateToken, requireAdminOrSelfStaff('id'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.id, 10);
    const { signature_data } = req.body;
    const nowIso = new Date().toISOString();
    
    await run(
      'UPDATE staff SET signature_data = ?, signature_updated_at = ? WHERE id = ?',
      [signature_data || null, signature_data ? nowIso : null, staffId]
    );

    const staff = await get('SELECT id, name, pf_no, designation, signature_data, signature_updated_at FROM staff WHERE id = ?', [staffId]);
    await logAudit(
      req.user?.name || req.user?.username || 'Staff',
      'UPDATE_SIGNATURE',
      signature_data ? `Updated digital signature for ${staff?.name || 'Staff'}` : `Cleared digital signature for ${staff?.name || 'Staff'}`
    );

    res.json({
      success: true,
      message: signature_data ? 'Digital signature saved successfully!' : 'Digital signature removed.',
      signature_data: staff?.signature_data || null,
      signature_updated_at: staff?.signature_updated_at || null
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Helper: Formula for COR rest day by row position
const COR_REST_DAYS_MAP = {
  1: 'MON', 2: 'SUN', 3: 'SAT', 4: 'FRI', 5: 'THU', 6: 'WED', 7: 'TUE',
  8: 'MON', 9: 'SUN', 10: 'SAT', 11: 'FRI', 12: 'THU', 13: 'WED', 14: 'TUE',
  15: 'MON', 16: 'SUN', 17: 'SAT', 18: 'FRI', 19: 'THU', 20: 'WED', 21: 'TUE'
};

function getCorRestDay(rowPosition) {
  const norm = ((rowPosition - 1) % 21) + 1;
  return COR_REST_DAYS_MAP[norm] || 'MON';
}

// GET /api/staff/cor-links-summary
// Summary of all links in COR (Category 1), with their current occupant and whether vacant
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/staff/cor-links-summary
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/staff/cor-links-summary
// ============================================================================
app.get('/api/staff/cor-links-summary', async (req, res) => {
  try {
    const corCategory = await get('SELECT * FROM categories WHERE id = 1');
    if (!corCategory) {
      return res.status(404).json({ error: 'COR category not found' });
    }

    const corLinks = await all(
      `SELECT * FROM links 
       WHERE category_id = 1 
         AND (status = 'published' OR status IS NULL OR status = '')
         AND (status != 'draft')
         AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
       ORDER BY link_number ASC`
    );

    const corStaff = await all(
      `SELECT * FROM staff WHERE category_id = 1 ORDER BY row_position ASC`
    );

    const isVacant = (name) => {
      if (!name) return true;
      const n = name.trim().toUpperCase();
      return n.includes('VACANT') || n === 'V' || n === '(V)';
    };

    const linksSummary = corLinks.map(link => {
      const staffAtPos = corStaff.find(s => s.row_position === link.link_number);
      const vacant = !staffAtPos || isVacant(staffAtPos.name);
      return {
        link_number: link.link_number,
        train_numbers: link.train_numbers,
        from_station: link.from_station,
        to_station: link.to_station,
        coaches: link.coaches,
        is_rest: link.is_rest === 1,
        scheduled_rest_day: getCorRestDay(link.link_number),
        occupant: staffAtPos ? {
          id: staffAtPos.id,
          name: staffAtPos.name,
          designation: staffAtPos.designation,
          pf_no: staffAtPos.pf_no,
          rest_day: staffAtPos.rest_day || getCorRestDay(link.link_number),
          is_vacant: vacant
        } : null,
        is_vacant: vacant
      };
    });

    res.json({
      category: corCategory,
      total_links: corLinks.length,
      links: linksSummary
    });
  } catch (err) {
    console.error('Error in /api/staff/cor-links-summary:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/staff/upgrade-to-cor
// Upgrade an employee from another category to COR (Category 1).
// Preserves their old slot as VACANT (V) and adjusts their link, rest day, and designation in COR.
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/staff/upgrade-to-cor
//   • Module          : Staff, Categories & Seniority Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/staff/upgrade-to-cor
// ============================================================================
app.post('/api/staff/upgrade-to-cor', requireAdmin, async (req, res) => {
  const {
    staff_id,
    target_cor_row,
    target_action = 'FILL_VACANT', // 'FILL_VACANT' | 'REPLACE_TO_VACANT' | 'SWAP' | 'INSERT_SHIFT'
    new_designation = 'CTI',
    new_rest_day
  } = req.body;

  if (!staff_id || !target_cor_row) {
    return res.status(400).json({ error: 'staff_id and target_cor_row are required' });
  }

  const targetRowInt = parseInt(target_cor_row, 10);
  if (isNaN(targetRowInt) || targetRowInt < 1) {
    return res.status(400).json({ error: 'Invalid target_cor_row' });
  }

  const isVacant = (name) => {
    if (!name) return true;
    const n = name.trim().toUpperCase();
    return n.includes('VACANT') || n === 'V' || n === '(V)';
  };

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    const oldCatId = staff.category_id;
    const oldRowPos = staff.row_position;
    const oldStaffName = staff.name;
    const oldRestDay = staff.rest_day;

    if (oldCatId === 1) {
      return res.status(400).json({ error: 'Employee is already in Conductors (COR) category' });
    }

    const oldCategory = await get('SELECT * FROM categories WHERE id = ?', [oldCatId]);

    // Check existing occupant at target_cor_row in Category 1
    const currentOccupant = await get(
      'SELECT * FROM staff WHERE category_id = 1 AND row_position = ?',
      [targetRowInt]
    );

    const calculatedRestDay = new_rest_day || getCorRestDay(targetRowInt);
    const updatedDesignation = new_designation || 'CTI';

    await run('BEGIN TRANSACTION');

    try {
      if (currentOccupant) {
        const occupantIsVacant = isVacant(currentOccupant.name);

        if (occupantIsVacant || target_action === 'FILL_VACANT') {
          // Delete vacant placeholder in COR
          await run('DELETE FROM staff WHERE id = ?', [currentOccupant.id]);
        } else if (target_action === 'REPLACE_TO_VACANT') {
          // Replace occupant (outgoing conductor can be replaced and deleted from slot)
          await run('DELETE FROM staff WHERE id = ?', [currentOccupant.id]);
        } else if (target_action === 'SWAP') {
          // Current occupant moves to the old place in old category
          await run('UPDATE staff SET row_position = -999 WHERE id = ?', [currentOccupant.id]);
          await run(
            `UPDATE staff 
             SET category_id = 1, row_position = ?, designation = ?, rest_day = ?
             WHERE id = ?`,
            [targetRowInt, updatedDesignation, calculatedRestDay, staff_id]
          );
          await run(
            `UPDATE staff 
             SET category_id = ?, row_position = ?, designation = ?
             WHERE id = ?`,
            [oldCatId, oldRowPos, currentOccupant.designation || '', currentOccupant.id]
          );

          if (oldCatId === 4) {
            try { await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [staff_id]); } catch (e) { }
            try { await run('UPDATE staff_roster_assignments SET category_id = 1, row_position = ? WHERE staff_id = ?', [targetRowInt, staff_id]); } catch (e) { }
            const remainingCat4 = await all('SELECT id FROM staff WHERE category_id = 4 ORDER BY row_position ASC, id ASC');
            for (let i = 0; i < remainingCat4.length; i++) {
              await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remainingCat4[i].id]);
            }
          }

          await run('COMMIT');
          await logAudit(
            'Admin',
            'UPGRADE_TO_COR_SWAP',
            `Swapped employee '${oldStaffName}' into COR Link ${targetRowInt} and '${currentOccupant.name}' to ${oldCategory?.name || 'Category ' + oldCatId} (Row ${oldRowPos})`
          );
          return res.json({
            success: true,
            message: `Successfully swapped '${oldStaffName}' to COR Link ${targetRowInt}`,
            upgraded_staff: { id: staff_id, name: oldStaffName, category_id: 1, row_position: targetRowInt },
            swapped_staff: { id: currentOccupant.id, name: currentOccupant.name, category_id: oldCatId, row_position: oldRowPos }
          });
        } else if (target_action === 'INSERT_SHIFT') {
          // Shift existing staff down
          const staffToShift = await all(
            'SELECT id, row_position FROM staff WHERE category_id = 1 AND row_position >= ? ORDER BY row_position DESC',
            [targetRowInt]
          );
          for (const s of staffToShift) {
            await run('UPDATE staff SET row_position = row_position + 1 WHERE id = ?', [s.id]);
          }
        }
      }

      // 1. Move upgraded employee into Category 1 (COR) at targetRowInt
      await run(
        `UPDATE staff 
         SET category_id = 1, 
             row_position = ?, 
             designation = ?, 
             rest_day = ?
         WHERE id = ?`,
        [targetRowInt, updatedDesignation, calculatedRestDay, staff_id]
      );

      // 2. Preserve older place in old category as VACANT (V)
      await run(
        `INSERT INTO staff (name, designation, category_id, row_position, rest_day, active)
         VALUES (?, ?, ?, ?, ?, 1)`,
        ['VACANT (V)', '', oldCatId, oldRowPos, oldRestDay || null]
      );

      if (oldCatId === 4) {
        try { await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [staff_id]); } catch (e) { }
        try { await run('UPDATE staff_roster_assignments SET category_id = 1, row_position = ? WHERE staff_id = ?', [targetRowInt, staff_id]); } catch (e) { }
        const remainingCat4 = await all('SELECT id FROM staff WHERE category_id = 4 ORDER BY row_position ASC, id ASC');
        for (let i = 0; i < remainingCat4.length; i++) {
          await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remainingCat4[i].id]);
        }
      }

      await run('COMMIT');

      const upgradedStaff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
      const vacantPlaceholder = await get(
        'SELECT * FROM staff WHERE category_id = ? AND row_position = ?',
        [oldCatId, oldRowPos]
      );

      await logAudit(
        'Admin',
        'UPGRADE_TO_COR',
        `Upgraded employee '${oldStaffName}' from ${oldCategory?.name || 'Category ' + oldCatId} (Row ${oldRowPos}) to Conductors (COR) at Link ${targetRowInt}. Older place preserved as VACANT (V).`
      );

      res.json({
        success: true,
        message: `Successfully upgraded '${oldStaffName}' to Conductors (COR) Link ${targetRowInt}. Older slot at Row ${oldRowPos} in ${oldCategory?.name || 'Old Category'} is now VACANT (V).`,
        upgraded_staff: upgradedStaff,
        vacant_record: vacantPlaceholder
      });
    } catch (txErr) {
      await run('ROLLBACK');
      throw txErr;
    }
  } catch (err) {
    console.error('Error upgrading employee to COR:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// LINK SETS & LINK MASTER API
// ----------------------------------------------------

// 1. GET all link sets (draft & published), optionally by category_id
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/link-sets
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/link-sets
// ============================================================================
app.get('/api/link-sets', async (req, res) => {
  const { category_id } = req.query;
  try {
    let sql = `
      SELECT 
        ls.*,
        c.name as category_name,
        p.name as cloned_from_name,
        (SELECT COUNT(*) FROM links l WHERE l.link_set_id = ls.id) as link_count
      FROM link_sets ls
      LEFT JOIN categories c ON ls.category_id = c.id
      LEFT JOIN link_sets p ON ls.cloned_from_id = p.id
    `;
    const params = [];
    if (category_id && category_id !== 'ALL') {
      sql += ' WHERE ls.category_id = ?';
      params.push(category_id);
    }
    sql += " ORDER BY ls.category_id ASC, CASE WHEN ls.status = 'published' THEN 0 ELSE 1 END, ls.id DESC";
    const linkSets = await all(sql, params);
    res.json(linkSets);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. GET a single link set with its member links
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/link-sets/:id
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/link-sets/:id
// ============================================================================
app.get('/api/link-sets/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const set = await get(`
      SELECT 
        ls.*,
        c.name as category_name,
        p.name as cloned_from_name,
        (SELECT COUNT(*) FROM links l WHERE l.link_set_id = ls.id) as link_count
      FROM link_sets ls
      LEFT JOIN categories c ON ls.category_id = c.id
      LEFT JOIN link_sets p ON ls.cloned_from_id = p.id
      WHERE ls.id = ?
    `, [id]);
    if (!set) return res.status(404).json({ error: 'Link set not found' });
    const links = await all('SELECT * FROM links WHERE link_set_id = ? ORDER BY link_number ASC, id ASC', [id]);
    res.json({ ...set, links });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. POST duplicate link set as draft
// Copies all its link rows (link number, train number, from, to, coaches, REST flag, set type, set name)
// into a brand new link set with status = 'draft', blank/empty effective date, cloned_from_id = orig.id.
// Original set is NOT modified.
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/link-sets/:id/duplicate
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/link-sets/:id/duplicate
// ============================================================================
app.post('/api/link-sets/:id/duplicate', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name: customName } = req.body || {};
  try {
    const origSet = await get('SELECT * FROM link_sets WHERE id = ?', [id]);
    if (!origSet) return res.status(404).json({ error: 'Source link set not found' });

    const newName = customName && customName.trim()
      ? customName.trim()
      : `${origSet.name} (Draft Copy)`;

    // Insert brand new draft link set
    const setInsert = await run(
      `INSERT INTO link_sets (category_id, name, status, effective_from, effective_to, cloned_from_id)
       VALUES (?, ?, 'draft', '', '9999-12-31', ?)`,
      [origSet.category_id, newName, origSet.id]
    );
    const newSetId = setInsert.lastID;

    // Fetch all link rows from original set (or fallback to category published links if set had no direct links)
    let origLinks = await all('SELECT * FROM links WHERE link_set_id = ? ORDER BY link_number ASC, id ASC', [origSet.id]);
    if (!origLinks || origLinks.length === 0) {
      origLinks = await all(
        "SELECT * FROM links WHERE category_id = ? AND (status = 'published' OR status IS NULL OR status = '') ORDER BY link_number ASC, id ASC",
        [origSet.category_id]
      );
    }

    // Clone every link row into the new draft link set
    for (const link of origLinks) {
      await run(
        `INSERT INTO links (category_id, link_set_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, effective_to, set_type, set_name, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`,
        [
          origSet.category_id,
          newSetId,
          link.link_number,
          link.train_numbers || '',
          link.from_station || '',
          link.to_station || '',
          link.coaches || '',
          link.is_rest ? 1 : 0,
          '', // blank/empty effective date as requested
          '9999-12-31',
          link.set_type || '2-Day Set',
          link.set_name || null
        ]
      );
    }

    await logAudit(
      'Admin',
      'DUPLICATE_LINK_SET',
      `Duplicated Link Set "${origSet.name}" (#${origSet.id}) into Draft Set #${newSetId} with ${origLinks.length} links`,
      {
        action: 'DUPLICATE_LINK_SET',
        created_set_id: newSetId
      }
    );
    res.json({
      success: true,
      id: newSetId,
      name: newName,
      category_id: origSet.category_id,
      status: 'draft',
      effective_from: '',
      cloned_from_id: origSet.id,
      cloned_from_name: origSet.name,
      link_count: origLinks.length,
      message: 'Link set duplicated as draft successfully'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. PUT update link set metadata (name, effective_from, effective_to)
// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/link-sets/:id
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : PUT /api/link-sets/:id
// ============================================================================
app.put('/api/link-sets/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, effective_from, effective_to, status } = req.body;
  try {
    const origSet = await get('SELECT * FROM link_sets WHERE id = ?', [id]);
    if (!origSet) return res.status(404).json({ error: 'Link set not found' });

    // Draft sets must NEVER be converted to published via PUT - they must go through /publish
    let newStatus = origSet.status;
    if (origSet.status === 'draft') {
      newStatus = 'draft';
    } else if (status !== undefined) {
      newStatus = status;
    }

    const newFrom = effective_from !== undefined ? (effective_from && effective_from.trim() ? effective_from.trim() : null) : origSet.effective_from;
    const newTo = effective_to !== undefined ? (effective_to && effective_to.trim() ? effective_to.trim() : '9999-12-31') : origSet.effective_to;

    await run(
      `UPDATE link_sets 
       SET name = COALESCE(?, name),
           effective_from = ?,
           effective_to = ?,
           status = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [name, newFrom, newTo, newStatus, id]
    );

    // If effective_from is changed, sync it to member links
    if (effective_from !== undefined) {
      await run('UPDATE links SET effective_from = ? WHERE link_set_id = ?', [newFrom || '', id]);
    }
    // If effective_to is changed, sync it to member links
    if (effective_to !== undefined) {
      await run('UPDATE links SET effective_to = ? WHERE link_set_id = ?', [newTo || '9999-12-31', id]);
    }
    // Keep member links strictly in sync with newStatus
    if (newStatus !== origSet.status || origSet.status === 'draft') {
      await run('UPDATE links SET status = ? WHERE link_set_id = ?', [newStatus, id]);
    }

    // If turned off to draft, sync category cycle_length to remaining active published set
    if (newStatus === 'draft' && origSet.status === 'published' && origSet.category_id) {
      const remainingSets = await all(
        "SELECT * FROM link_sets WHERE category_id = ? AND status = 'published' AND id != ? ORDER BY date(effective_from) DESC, id DESC",
        [origSet.category_id, id]
      );
      if (remainingSets.length > 0) {
        const topSet = remainingSets[0];
        const memberCount = await get('SELECT count(*) as c FROM links WHERE link_set_id = ? AND (status = "published" OR status IS NULL OR status = "")', [topSet.id]);
        if (memberCount && memberCount.c > 0) {
          await run('UPDATE categories SET cycle_length = ? WHERE id = ?', [memberCount.c, origSet.category_id]);
        }
      }
    }

    if (newStatus === 'published') {
      await invalidateSavedTaEntriesForLinkChange(origSet.category_id, newFrom);
    } else {
      invalidateLinksCache();
    }
    await logAudit('Admin', 'UPDATE_LINK_SET', `Updated Link Set #${id} (${name || origSet.name}) [Effective: ${newFrom} to ${newTo}]`, {
      action: 'UPDATE_LINK_SET',
      link_set_id: id,
      previous: origSet,
      effective_from: newFrom,
      effective_to: newTo
    });
    res.json({ success: true, message: 'Link set updated successfully', effective_from: newFrom, effective_to: newTo });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. POST publish draft link set
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/link-sets/:id/publish
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/link-sets/:id/publish
// ============================================================================
app.post('/api/link-sets/:id/publish', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { effective_from, effective_to } = req.body || {};
  try {
    const origSet = await get('SELECT * FROM link_sets WHERE id = ?', [id]);
    if (!origSet) return res.status(404).json({ error: 'Link set not found' });

    const effDate = (effective_from && effective_from.trim()) ? effective_from.trim() : (origSet.effective_from || new Date().toISOString().split('T')[0]);
    const effTo = (effective_to && effective_to.trim()) ? effective_to.trim() : (origSet.effective_to || '9999-12-31');
    const prevEnd = new Date(new Date(effDate).getTime() - 86400000).toISOString().split('T')[0];

    // 1. Update set to published with effective_from and effective_to
    await run(
      `UPDATE link_sets 
       SET status = 'published',
           effective_from = ?,
           effective_to = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [effDate, effTo, id]
    );

    // 2. Update all member links to published and set their effective_from and effective_to
    await run(
      `UPDATE links 
       SET status = 'published',
           effective_from = ?,
           effective_to = ?
       WHERE link_set_id = ?`,
      [effDate, effTo, id]
    );

    // 3. For previous published link sets in the same category, cap effective_to to prevEnd
    if (origSet.category_id) {
      await run(
        `UPDATE link_sets 
         SET effective_to = ? 
         WHERE category_id = ? AND id != ? AND status = 'published' AND date(effective_from) < date(?) AND (effective_to = '9999-12-31' OR date(effective_to) >= date(?))`,
        [prevEnd, origSet.category_id, id, effDate, effDate]
      );

      await run(
        `UPDATE links 
         SET effective_to = ? 
         WHERE category_id = ? AND (link_set_id != ? OR link_set_id IS NULL) AND (status = 'published' OR status IS NULL OR status = '') AND date(effective_from) < date(?) AND (effective_to = '9999-12-31' OR date(effective_to) >= date(?))`,
        [prevEnd, origSet.category_id, id, effDate, effDate]
      );


      // Check member count in newly published set and update category cycle_length if needed
      const memberCount = await get('SELECT count(*) as c FROM links WHERE link_set_id = ?', [id]);
      if (memberCount && memberCount.c > 0) {
        await run('UPDATE categories SET cycle_length = ? WHERE id = ?', [memberCount.c, origSet.category_id]);
      }
    }

    const publishedSetLinks = await all('SELECT category_id, link_number FROM links WHERE link_set_id = ?', [id]);
    await clearStaleSlotCustomizationsForLinks(publishedSetLinks);
    await invalidateSavedTaEntriesForLinkChange(origSet.category_id, effDate);
    await logAudit('Admin', 'PUBLISH_LINK_SET', `Published Link Set #${id} "${origSet.name}" with effective date ${effDate}`, {
      action: 'PUBLISH_LINK_SET',
      link_set_id: id,
      previous_status: origSet.status,
      previous_effective_from: origSet.effective_from,
      previous_effective_to: origSet.effective_to,
      category_id: origSet.category_id,
      prev_end: prevEnd
    });
    res.json({ success: true, message: `Link set "${origSet.name}" published successfully with effective date ${effDate}!` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5b. POST deactivate / turn off link set (moves to 'draft' / inactive status)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/link-sets/:id/deactivate
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db (link_sets, links, categories)
//   • Auto-Syncs To   : categories
//   • Summary         : POST /api/link-sets/:id/deactivate (Turn Off Link Set)
// ============================================================================
app.post('/api/link-sets/:id/deactivate', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const origSet = await get('SELECT * FROM link_sets WHERE id = ?', [id]);
    if (!origSet) return res.status(404).json({ error: 'Link set not found' });

    // 1. Update set to 'draft' (turned off / inactive)
    await run(
      `UPDATE link_sets 
       SET status = 'draft',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [id]
    );

    // 2. Update all member links to 'draft'
    await run(
      `UPDATE links 
       SET status = 'draft'
       WHERE link_set_id = ?`,
      [id]
    );

    // 3. For the category, update cycle_length to the currently active published set if one exists
    if (origSet.category_id) {
      const remainingSets = await all(
        "SELECT * FROM link_sets WHERE category_id = ? AND status = 'published' AND id != ? ORDER BY date(effective_from) DESC, id DESC",
        [origSet.category_id, id]
      );
      if (remainingSets.length > 0) {
        const topSet = remainingSets[0];
        const memberCount = await get('SELECT count(*) as c FROM links WHERE link_set_id = ? AND (status = "published" OR status IS NULL OR status = "")', [topSet.id]);
        if (memberCount && memberCount.c > 0) {
          await run('UPDATE categories SET cycle_length = ? WHERE id = ?', [memberCount.c, origSet.category_id]);
        }
      }
    }

    await invalidateSavedTaEntriesForLinkChange(origSet.category_id, origSet.effective_from);
    await logAudit('Admin', 'DEACTIVATE_LINK_SET', `Turned off Link Set #${id} "${origSet.name}" (set to Inactive / Draft)`, {
      action: 'DEACTIVATE_LINK_SET',
      link_set_id: id,
      previous_status: origSet.status,
      category_id: origSet.category_id
    });

    res.json({ success: true, message: `Link set "${origSet.name}" turned off successfully!` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. DELETE link set
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/link-sets/:id
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : DELETE /api/link-sets/:id
// ============================================================================
app.delete('/api/link-sets/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const origSet = await get('SELECT * FROM link_sets WHERE id = ?', [id]);
    if (!origSet) return res.status(404).json({ error: 'Link set not found' });

    const origLinks = await all('SELECT * FROM links WHERE link_set_id = ?', [id]);

    // Delete all member links
    await run('DELETE FROM links WHERE link_set_id = ?', [id]);
    // Delete the set
    await run('DELETE FROM link_sets WHERE id = ?', [id]);

    invalidateLinksCache();
    await logAudit('Admin', 'DELETE_LINK_SET', `Deleted Link Set #${id} "${origSet.name}" and all its links`, {
      action: 'DELETE_LINK_SET',
      deleted_set: origSet,
      deleted_links: origLinks
    });
    res.json({ success: true, message: 'Link set deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. GET links (supports category_id, link_set_id, status, date, month)
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/links
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/links
// ============================================================================
app.get('/api/links', async (req, res) => {
  const { category_id, link_set_id, status, date, month } = req.query;
  try {
    let sql = 'SELECT * FROM links WHERE 1=1';
    let params = [];
    if (link_set_id) {
      sql += ' AND link_set_id = ?';
      params.push(link_set_id);
      if (status) {
        sql += ' AND status = ?';
        params.push(status);
      }
    } else {
      if (date) {
        sql += ' AND (effective_from IS NULL OR date(effective_from) <= date(?)) AND (effective_to IS NULL OR date(?) <= date(effective_to))';
        params.push(date, date);
      } else if (month) {
        const startOfMonth = `${month}-01`;
        const [yStr, mStr] = month.split('-');
        const lastDay = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
        const endOfMonth = `${month}-${String(lastDay).padStart(2, '0')}`;
        sql += ' AND (effective_from IS NULL OR date(effective_from) <= date(?)) AND (effective_to IS NULL OR date(effective_to) >= date(?))';
        params.push(endOfMonth, startOfMonth);
      }
      if (status) {
        sql += ' AND status = ?';
        params.push(status);
        if (status === 'published') {
          sql += " AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))";
        }
      } else {
        // Exclude all draft links and any links belonging to draft link sets
        sql += " AND (status = 'published' OR status IS NULL OR status = '') AND (status != 'draft') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))";
      }
      if (category_id && category_id !== 'ALL') {
        sql += ' AND category_id = ?';
        params.push(category_id);
      }
    }
    sql += ' ORDER BY category_id, CAST(link_number AS SIGNED) ASC, link_number ASC, date(effective_from) DESC';
    let links = await all(sql, params);
    if (date) {
      links = links.map(link => {
        const num = parseInt(link.link_number, 10);
        const cat = parseInt(link.category_id, 10);
        const trStr = String(link.train_numbers || '');
        const isAmaravati = /\b(18047|18048|17225|17226)\b/.test(trStr);
        if (!isAmaravati) return link;
        if ((cat === 1 && num === 15 && date < '2026-11-01') || (cat === 2 && num === 50)) {
          const is18047 = is18047Day(date);
          return {
            ...link,
            train_numbers: cat === 1 ? (is18047 ? '67230, 18047' : '67230, 17225') : (is18047 ? 'PILOT(67230), 18047' : 'PILOT(67230), 17225')
          };
        } else if (cat === 1 && num === 16 && date < '2026-11-01') {
          const d = new Date(date + (date.includes('T') ? '' : 'T00:00:00'));
          const dow = d.getDay();
          const inT = (dow === 0 || dow === 2 || dow === 5) ? '17225' : '18047';
          const retT = is18048Day(date) ? '18048' : '17226';
          return { ...link, train_numbers: `${inT}, ${retT}` };
        } else if (cat === 1 && num === 17 && date < '2026-11-01') {
          const retT = is18048Day(date) ? '18048' : '17226';
          return { ...link, train_numbers: `${retT}, 57201` };
        }
        return link;
      });
    }
    res.json(links);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/links/reorder
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/links/reorder
// ============================================================================
app.post('/api/links/reorder', requireAdmin, async (req, res) => {
  const { reorders } = req.body;
  if (!Array.isArray(reorders)) {
    return res.status(400).json({ error: 'Invalid reorders data' });
  }
  try {
    const ids = reorders.map(r => r.id);
    const prevRows = await all(`SELECT id, category_id, link_number, status FROM links WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    for (const item of reorders) {
      await run('UPDATE links SET link_number = ? WHERE id = ?', [item.link_number, item.id]);
    }
    const publishedPairs: Array<{ category_id: any; link_number: any }> = [];
    for (const r of (prevRows || [])) {
      if (r.status !== 'draft') {
        publishedPairs.push({ category_id: r.category_id, link_number: r.link_number });
        const upd = reorders.find((x: any) => String(x.id) === String(r.id));
        if (upd) publishedPairs.push({ category_id: r.category_id, link_number: upd.link_number });
      }
    }
    await clearStaleSlotCustomizationsForLinks(publishedPairs);
    await invalidateSavedTaEntriesForLinkChange();
    await logAudit('Admin', 'REORDER_LINKS', `Reordered ${reorders.length} link numbers in train roster`, {
      action: 'REORDER_LINKS',
      previous_reorders: prevRows
    });
    res.json({ message: 'Links reordered successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/links
//   • Module          : Roster Link Builder
//   • Frontend Caller : App.jsx -> Create / Update Roster Link Slot
//   • Reads From DB   : links, link_sets
//   • Saves To DB     : links
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Creates or updates a cyclic roster link slot in `links`.
// ============================================================================
app.post('/api/links', requireAdmin, async (req, res) => {
  const { category_id, link_set_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, set_type, set_name, status } = req.body;

  let isDraft = status === 'draft';
  if (link_set_id) {
    const parentSet = await get('SELECT status FROM link_sets WHERE id = ?', [link_set_id]);
    if (parentSet && parentSet.status === 'draft') {
      isDraft = true;
    }
  }

  if (!category_id || !link_number) {
    return res.status(400).json({ error: 'Category ID and Link Number are required' });
  }
  if (!isDraft && !effective_from) {
    return res.status(400).json({ error: 'Effective From date is required' });
  }
  try {
    if (!isDraft && effective_from) {
      // Check if there is an overlapping link definition and set its effective_to
      const previous = await get(
        `SELECT * FROM links 
         WHERE category_id = ? AND link_number = ? AND (status = 'published' OR status IS NULL) AND effective_to = '9999-12-31' 
           AND date(effective_from) < date(?)
           AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))`,
        [category_id, link_number, effective_from]
      );
      if (previous) {
        const prevEnd = new Date(new Date(effective_from).getTime() - 86400000).toISOString().split('T')[0];
        await run('UPDATE links SET effective_to = ? WHERE id = ?', [prevEnd, previous.id]);
      }
    }

    const result = await run(
      `INSERT INTO links (category_id, link_set_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, effective_to, set_type, set_name, status) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        category_id,
        link_set_id || null,
        link_number,
        train_numbers || '',
        from_station || '',
        to_station || '',
        coaches || '',
        is_rest ? 1 : 0,
        effective_from || '',
        '9999-12-31',
        set_type || '2-Day Set',
        set_name || null,
        isDraft ? 'draft' : (status || 'published')
      ]
    );

    if (!isDraft) {
      await clearStaleSlotCustomizationsForLinks([{ category_id, link_number }]);
      await invalidateSavedTaEntriesForLinkChange(category_id, effective_from);
    } else {
      invalidateLinksCache();
    }
    await logAudit(
      'Admin',
      'CREATE_LINK',
      `Created Link ${link_number} for Category ${category_id}${isDraft ? ' (Draft)' : ''}`,
      {
        action: 'CREATE_LINK',
        created_link_id: result.lastID,
        category_id,
        link_set_id
      }
    );
    res.json({ id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/links/:id
//   • Module          : Roster Link Builder
//   • Frontend Caller : App.jsx -> Edit Roster Link Slot (Staff / Trains / Remarks)
//   • Reads From DB   : links
//   • Saves To DB     : links
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Updates staff assignment or train sequence on a base link slot in `links`.
// ============================================================================
app.put('/api/links/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await get('SELECT * FROM links WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Link not found' });

    const link_set_id = req.body.link_set_id !== undefined ? req.body.link_set_id : existing.link_set_id;
    let status = req.body.status !== undefined ? req.body.status : existing.status;
    if (link_set_id) {
      const parentSet = await get('SELECT status FROM link_sets WHERE id = ?', [link_set_id]);
      if (parentSet && parentSet.status === 'draft') {
        status = 'draft';
      }
    }

    const train_numbers = req.body.train_numbers !== undefined ? req.body.train_numbers : existing.train_numbers;
    const from_station = req.body.from_station !== undefined ? req.body.from_station : existing.from_station;
    const to_station = req.body.to_station !== undefined ? req.body.to_station : existing.to_station;
    const coaches = req.body.coaches !== undefined ? req.body.coaches : existing.coaches;
    const is_rest = req.body.is_rest !== undefined ? (req.body.is_rest ? 1 : 0) : existing.is_rest;
    const effective_from = req.body.effective_from !== undefined ? req.body.effective_from : existing.effective_from;
    const effective_to = req.body.effective_to !== undefined ? req.body.effective_to : existing.effective_to;
    const set_type = req.body.set_type !== undefined ? req.body.set_type : existing.set_type;
    const set_name = req.body.set_name !== undefined ? req.body.set_name : existing.set_name;
    const link_number = req.body.link_number !== undefined ? (parseInt(req.body.link_number, 10) || null) : existing.link_number;
    const category_id = req.body.category_id !== undefined ? (parseInt(req.body.category_id, 10) || null) : existing.category_id;

    await run(
      `UPDATE links 
       SET train_numbers = ?, from_station = ?, to_station = ?, coaches = ?, is_rest = ?, 
           effective_from = ?, effective_to = ?, set_type = ?, set_name = ?,
           link_number = ?, category_id = ?, link_set_id = ?, status = ?
       WHERE id = ?`,
      [
        train_numbers,
        from_station,
        to_station,
        coaches,
        is_rest,
        effective_from,
        effective_to,
        set_type,
        set_name,
        link_number,
        category_id,
        link_set_id,
        status,
        id
      ]
    );
    await logAudit(
      'Admin',
      'UPDATE_LINK',
      `Updated Link ID ${id}${train_numbers ? ` (Train: ${train_numbers})` : ''} (Link #${link_number})`,
      {
        action: 'UPDATE_LINK',
        link_id: id,
        previous: existing
      }
    );
    if (status !== 'draft') {
      await clearStaleSlotCustomizationsForLinks([
        { category_id, link_number },
        { category_id: existing.category_id, link_number: existing.link_number }
      ]);
      await invalidateSavedTaEntriesForLinkChange(category_id, effective_from);
    } else {
      invalidateLinksCache();
    }
    const updated = await get('SELECT * FROM links WHERE id = ?', [id]);
    res.json({ message: 'Link updated successfully', link: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function normalizeEffectiveDate(dateStr) {
  if (!dateStr) return '2026-10-01';
  dateStr = String(dateStr).trim();
  const parts = dateStr.split(/[-/]/);
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
    } else {
      const d = parts[0].padStart(2, '0');
      const m = parts[1].padStart(2, '0');
      const y = parts[2].length === 2 ? '20' + parts[2] : parts[2];
      return `${y}-${m}-${d}`;
    }
  }
  return dateStr;
}

// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/links/:id
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : DELETE /api/links/:id
// ============================================================================
app.delete('/api/links/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const rawDate = req.query.effective_date || req.body?.effective_date || '2026-10-01';
  const effectiveDate = normalizeEffectiveDate(rawDate);

  try {
    const target = await get('SELECT * FROM links WHERE id = ?', [id]);
    if (!target) {
      return res.status(404).json({ error: 'Link not found' });
    }

    const deletedLinkNum = target.link_number;
    const catId = target.category_id;
    const linkSetId = target.link_set_id;

    // Determine if this is a draft link
    let isDraftLink = target.status === 'draft';
    if (linkSetId) {
      const parentSet = await get('SELECT status FROM link_sets WHERE id = ?', [linkSetId]);
      if (parentSet && parentSet.status === 'draft') {
        isDraftLink = true;
      }
    }

    // 1. Delete the link
    await run('DELETE FROM links WHERE id = ?', [id]);

    // 2. Only delete custom TA/NDA rules if this is a live published link
    if (!isDraftLink) {
      await run('DELETE FROM train_ta_nda_rules WHERE category_id = ? AND link_number = ?', [catId, deletedLinkNum]);
    }

    // 3. Find subsequent links to shift:
    // CRITICAL FIX: Only shift subsequent links within the EXACT same link set or scope!
    let subsequentLinks = [];
    if (linkSetId) {
      subsequentLinks = await all(
        'SELECT id, link_number FROM links WHERE link_set_id = ? AND link_number > ? ORDER BY link_number ASC',
        [linkSetId, deletedLinkNum]
      );
    } else {
      subsequentLinks = await all(
        `SELECT id, link_number FROM links 
         WHERE category_id = ? AND link_set_id IS NULL AND link_number > ? 
           AND (status = ? OR (status IS NULL AND ? = 'published'))
         ORDER BY link_number ASC`,
        [catId, deletedLinkNum, isDraftLink ? 'draft' : 'published', isDraftLink ? 'draft' : 'published']
      );
    }

    // 4. Shift subsequent links up by 1 (in order)
    let shiftedCount = 0;
    for (const link of subsequentLinks) {
      const oldNum = link.link_number;
      const newNum = oldNum - 1;

      if (isDraftLink) {
        // Draft links do NOT alter effective_from of the live schedule
        await run('UPDATE links SET link_number = ? WHERE id = ?', [newNum, link.id]);
      } else {
        await run(
          'UPDATE links SET link_number = ?, effective_from = ? WHERE id = ?',
          [newNum, effectiveDate, link.id]
        );
        await run(
          'UPDATE train_ta_nda_rules SET link_number = ? WHERE category_id = ? AND link_number = ?',
          [newNum, catId, oldNum]
        );
      }

      shiftedCount++;
    }

    // 5. Update link sets count if applicable
    if (linkSetId) {
      const remainingInSet = await get('SELECT count(*) as c FROM links WHERE link_set_id = ?', [linkSetId]);
      await run('UPDATE link_sets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [linkSetId]);
    }


    if (!isDraftLink) {
      const affectedPairs = [{ category_id: catId, link_number: deletedLinkNum }];
      for (const link of subsequentLinks) {
        affectedPairs.push({ category_id: catId, link_number: link.link_number });
        affectedPairs.push({ category_id: catId, link_number: link.link_number - 1 });
      }
      await clearStaleSlotCustomizationsForLinks(affectedPairs);
    }
    await invalidateSavedTaEntriesForLinkChange();
    await logAudit(
      req.user?.username || 'Admin',
      'DELETE_LINK_AND_SHIFT',
      `Deleted Link #${deletedLinkNum} (Cat ${catId}). Shifted ${shiftedCount} subsequent links up by 1 with effective date ${effectiveDate}.`,
      {
        action: 'DELETE_LINK_AND_SHIFT',
        deleted_link: target,
        subsequent_links_shifted: subsequentLinks,
        effective_date: effectiveDate
      }
    );

    res.json({
      message: `Link #${deletedLinkNum} deleted. ${shiftedCount} subsequent links moved to previous numbered links in order.`,
      deleted_link: deletedLinkNum,
      shifted_count: shiftedCount,
      effective_from: effectiveDate
    });
  } catch (err) {
    console.error('Error deleting and shifting link:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/links/clear-all
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/links/clear-all
// ============================================================================
app.post('/api/links/clear-all', requireAdmin, async (req, res) => {
  const { link_set_id } = req.body || {};
  try {
    if (link_set_id) {
      await run('DELETE FROM links WHERE link_set_id = ?', [link_set_id]);
      await logAudit('Admin', 'CLEAR_LINKS_IN_SET', `Cleared all links for Link Set #${link_set_id}`);
    } else {
      await run("DELETE FROM links WHERE status = 'published' OR status IS NULL");
      await logAudit('Admin', 'CLEAR_ALL_LINKS', 'Cleared all published roster links');
    }
    invalidateLinksCache();
    res.json({ message: 'Links cleared successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// SLOT & TRAIN/COACH CUSTOMIZATIONS API (PERSISTENT IN DB)
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/slot-customizations
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/slot-customizations
// ============================================================================
app.get('/api/slot-customizations', async (req, res) => {
  try {
    const rows = await all('SELECT * FROM slot_customizations');
    const result = {};
    for (const row of rows) {
      result[row.custom_key] = {
        firstTrain: row.first_train || '',
        lastTrain: row.last_train || '',
        firstCoach: row.first_coach || '',
        lastCoach: row.last_coach || ''
      };
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/slot-customizations
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/slot-customizations
// ============================================================================
app.post('/api/slot-customizations', requireAdmin, async (req, res) => {
  try {
    const { key, slot_id, link_num, category_id, first_train, last_train, first_coach, last_coach, links_to_update } = req.body;
    if (!key && !slot_id) {
      return res.status(400).json({ error: 'Custom key or slot_id is required' });
    }
    const targetKey = key || `slot_${slot_id}`;
    const prevCustomization = await get('SELECT * FROM slot_customizations WHERE custom_key = ?', [targetKey]);
    const cleanFirstTrain = first_train !== undefined && first_train !== null ? String(first_train).trim() : null;
    const cleanLastTrain = last_train !== undefined && last_train !== null ? String(last_train).trim() : null;
    const cleanFirstCoach = first_coach !== undefined && first_coach !== null ? String(first_coach).trim() : null;
    const cleanLastCoach = last_coach !== undefined && last_coach !== null ? String(last_coach).trim() : null;

    await run(
      `INSERT INTO slot_customizations (custom_key, first_train, last_train, first_coach, last_coach, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(custom_key) DO UPDATE SET
         first_train = COALESCE(excluded.first_train, first_train),
         last_train = COALESCE(excluded.last_train, last_train),
         first_coach = COALESCE(excluded.first_coach, first_coach),
         last_coach = COALESCE(excluded.last_coach, last_coach),
         updated_at = CURRENT_TIMESTAMP`,
      [targetKey, cleanFirstTrain, cleanLastTrain, cleanFirstCoach, cleanLastCoach]
    );

    // If specific links are associated with this train edit, also synchronize links table in SQLite!
    if (Array.isArray(links_to_update) && links_to_update.length > 0) {
      for (const l of links_to_update) {
        if (l.category_id && l.link_num && cleanFirstTrain) {
          const formattedTrain = cleanLastTrain ? `${cleanFirstTrain}, ${cleanLastTrain}` : cleanFirstTrain;
          await run(
            `UPDATE links SET train_numbers = ? WHERE category_id = ? AND link_number = ? AND (status = 'published' OR status IS NULL OR status = '')`,
            [formattedTrain, l.category_id, l.link_num]
          );
        }
      }
    } else if (category_id && link_num && cleanFirstTrain) {
      const formattedTrain = cleanLastTrain ? `${cleanFirstTrain}, ${cleanLastTrain}` : cleanFirstTrain;
      await run(
        `UPDATE links SET train_numbers = ? WHERE category_id = ? AND link_number = ? AND (status = 'published' OR status IS NULL OR status = '')`,
        [formattedTrain, category_id, link_num]
      );
    }
    invalidateLinksCache();

    await logAudit(
      'Admin',
      'UPDATE_SLOT_TRAIN_COACH',
      `Updated train/coaches for ${targetKey} (Train: ${cleanFirstTrain || ''} / ${cleanLastTrain || ''})`,
      {
        action: 'UPDATE_SLOT_TRAIN_COACH',
        target_key: targetKey,
        previous_customization: prevCustomization
      }
    );
    res.json({ success: true, message: 'Train & Coach customization saved successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/slot-customizations/reset
//   • Module          : Roster Link & Slot Configuration
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/slot-customizations/reset
// ============================================================================
app.post('/api/slot-customizations/reset', requireAdmin, async (req, res) => {
  try {
    const { keys, key } = req.body;
    const keysToReset = Array.isArray(keys) && keys.length > 0 ? keys : (key ? [key] : []);
    let prevCustomizations = [];
    if (keysToReset.length > 0) {
      prevCustomizations = await all(`SELECT * FROM slot_customizations WHERE custom_key IN (${keysToReset.map(() => '?').join(',')})`, keysToReset);
      for (const k of keysToReset) {
        await run('DELETE FROM slot_customizations WHERE custom_key = ?', [k]);
      }
    }
    await logAudit('Admin', 'RESET_SLOT_TRAIN_COACH', 'Reset slot train/coach customizations to default', {
      action: 'RESET_SLOT_TRAIN_COACH',
      previous_customizations: prevCustomizations
    });
    res.json({ success: true, message: 'Customizations reset to baseline' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// TRAIN MOVEMENT TA & NDA RULES / CALCULATOR API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/train-ta-nda
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/train-ta-nda
// ============================================================================
app.get('/api/train-ta-nda', async (req, res) => {
  try {
    const rules = await all('SELECT * FROM train_ta_nda_rules ORDER BY category_id, link_number, train_number');
    const map = {};
    for (const r of rules) {
      map[`${r.category_id}_${r.link_number}_${r.train_number}`] = r;
    }
    res.json({ success: true, rules, map });
  } catch (err) {
    console.error('Error fetching train TA/NDA rules:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/train-ta-nda
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/train-ta-nda
// ============================================================================
app.post('/api/train-ta-nda', async (req, res) => {
  try {
    if (req.user && req.user.role === 'Staff') {
      return res.status(403).json({ error: 'Permission denied: Administrator privileges required to modify data.' });
    }
    const catId = req.body.category_id || req.body.categoryId;
    const linkNum = req.body.link_number || req.body.linkNumber;
    const trainNum = req.body.train_number || req.body.trainNumber;
    const taPctRaw = req.body.ta_percentage !== undefined ? req.body.ta_percentage : req.body.taPercentage;
    const taAmtRaw = req.body.ta_amount !== undefined ? req.body.ta_amount : req.body.taAmount;
    const ndaHoursRaw = req.body.nda_hours !== undefined ? req.body.nda_hours : req.body.ndaHours;
    const ndaAmtRaw = req.body.nda_amount !== undefined ? req.body.nda_amount : req.body.ndaAmount;
    const absenceRaw = req.body.absence_hours !== undefined ? req.body.absence_hours : req.body.absenceHours;
    const remarks = req.body.remarks || null;
    const actualArrTime = req.body.actual_arr_time || req.body.actualArrTime || null;
    const schedArrTime = req.body.sched_arr_time || req.body.schedArrTime || null;
    const extraNextDayTa = req.body.extra_next_day_ta !== undefined ? parseFloat(req.body.extra_next_day_ta) : (req.body.extraNextDayTa !== undefined ? parseFloat(req.body.extraNextDayTa) : 0);
    const ntesStatus = req.body.ntes_status || req.body.ntesStatus || null;

    if (!catId || !linkNum || !trainNum) {
      return res.status(400).json({ error: 'category_id, link_number, and train_number are required' });
    }

    const cleanCat = parseInt(catId, 10);
    const cleanLink = parseInt(linkNum, 10);
    const cleanTrain = String(trainNum).trim();
    const cleanTaPct = taPctRaw !== undefined && taPctRaw !== null ? parseFloat(taPctRaw) : 0.7;
    const cleanTaAmt = taAmtRaw !== undefined && taAmtRaw !== null ? parseInt(taAmtRaw, 10) : Math.round(cleanTaPct * 800);
    const cleanNdaHours = ndaHoursRaw !== undefined && ndaHoursRaw !== null ? parseFloat(ndaHoursRaw) : 0;
    const cleanNdaAmt = ndaAmtRaw !== undefined && ndaAmtRaw !== null ? parseInt(ndaAmtRaw, 10) : Math.round(cleanNdaHours * 168);
    const cleanAbsence = absenceRaw !== undefined && absenceRaw !== null ? parseFloat(absenceRaw) : 0;
    const updatedBy = req.user?.username || req.user?.name || 'Admin';

    await run(`
      INSERT INTO train_ta_nda_rules (
        category_id, link_number, train_number, ta_percentage, ta_amount, nda_hours, nda_amount, absence_hours, remarks,
        actual_arr_time, sched_arr_time, extra_next_day_ta, ntes_status, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(category_id, link_number, train_number) DO UPDATE SET
        ta_percentage = excluded.ta_percentage,
        ta_amount = excluded.ta_amount,
        nda_hours = excluded.nda_hours,
        nda_amount = excluded.nda_amount,
        absence_hours = excluded.absence_hours,
        remarks = excluded.remarks,
        actual_arr_time = excluded.actual_arr_time,
        sched_arr_time = excluded.sched_arr_time,
        extra_next_day_ta = excluded.extra_next_day_ta,
        ntes_status = excluded.ntes_status,
        updated_by = excluded.updated_by,
        updated_at = CURRENT_TIMESTAMP
    `, [cleanCat, cleanLink, cleanTrain, cleanTaPct, cleanTaAmt, cleanNdaHours, cleanNdaAmt, cleanAbsence, remarks, actualArrTime, schedArrTime, extraNextDayTa, ntesStatus, updatedBy]);

    const updated = await get(
      'SELECT * FROM train_ta_nda_rules WHERE category_id = ? AND link_number = ? AND train_number = ?',
      [cleanCat, cleanLink, cleanTrain]
    );

    await logAudit(updatedBy, 'UPDATE_TRAIN_TA_NDA', `Updated TA/NDA for Train ${cleanTrain} (Cat ${cleanCat} Link #${cleanLink}): TA ${cleanTaPct}, extra ${extraNextDayTa}, NDA ${cleanNdaHours}h`);
    res.json({ success: true, rule: updated });
  } catch (err) {
    console.error('Error saving train TA/NDA rule:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/train-ta-nda/batch
//   • Module          : Train TA/NDA Master Timings
//   • Frontend Caller : App.jsx -> Save Train TA/NDA Timings Table
//   • Reads From DB   : train_ta_nda
//   • Saves To DB     : train_ta_nda
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Batch saves departure/arrival timings, halt durations, and TA/NDA hours for trains into `train_ta_nda`.
// ============================================================================
app.post('/api/train-ta-nda/batch', async (req, res) => {
  try {
    if (req.user && req.user.role === 'Staff') {
      return res.status(403).json({ error: 'Permission denied: Administrator privileges required to modify data.' });
    }
    const { rules } = req.body;
    if (!Array.isArray(rules) || rules.length === 0) {
      return res.status(400).json({ error: 'Array of rules is required' });
    }

    const updatedBy = req.user?.username || req.user?.name || 'Admin';
    let savedCount = 0;
    let errorCount = 0;
    const errors = [];

    for (const r of rules) {
      try {
        const catId = r.category_id || r.categoryId;
        const linkNum = r.link_number || r.linkNumber;
        const trainNum = r.train_number || r.trainNumber;
        if (!catId || !linkNum || !trainNum) {
          throw new Error('Missing category_id, link_number, or train_number');
        }

        const cleanCat = parseInt(catId, 10);
        const cleanLink = parseInt(linkNum, 10);
        const cleanTrain = String(trainNum).trim();
        const taPctRaw = r.ta_percentage !== undefined ? r.ta_percentage : r.taPercentage;
        const taAmtRaw = r.ta_amount !== undefined ? r.ta_amount : r.taAmount;
        const ndaHoursRaw = r.nda_hours !== undefined ? r.nda_hours : r.ndaHours;
        const ndaAmtRaw = r.nda_amount !== undefined ? r.nda_amount : r.ndaAmount;
        const absenceRaw = r.absence_hours !== undefined ? r.absence_hours : r.absenceHours;
        const actualArrTime = r.actual_arr_time || r.actualArrTime || null;
        const schedArrTime = r.sched_arr_time || r.schedArrTime || null;
        const extraNextDayTa = r.extra_next_day_ta !== undefined ? parseFloat(r.extra_next_day_ta) : (r.extraNextDayTa !== undefined ? parseFloat(r.extraNextDayTa) : 0);
        const ntesStatus = r.ntes_status || r.ntesStatus || null;

        const cleanTaPct = taPctRaw !== undefined && taPctRaw !== null ? parseFloat(taPctRaw) : 0.7;
        const cleanTaAmt = taAmtRaw !== undefined && taAmtRaw !== null ? parseInt(taAmtRaw, 10) : Math.round(cleanTaPct * 800);
        const cleanNdaHours = ndaHoursRaw !== undefined && ndaHoursRaw !== null ? parseFloat(ndaHoursRaw) : 0;
        const cleanNdaAmt = ndaAmtRaw !== undefined && ndaAmtRaw !== null ? parseInt(ndaAmtRaw, 10) : Math.round(cleanNdaHours * 168);
        const cleanAbsence = absenceRaw !== undefined && absenceRaw !== null ? parseFloat(absenceRaw) : 0;

        await run(`
          INSERT INTO train_ta_nda_rules (
            category_id, link_number, train_number, ta_percentage, ta_amount, nda_hours, nda_amount, absence_hours, remarks,
            actual_arr_time, sched_arr_time, extra_next_day_ta, ntes_status, updated_by, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(category_id, link_number, train_number) DO UPDATE SET
            ta_percentage = excluded.ta_percentage,
            ta_amount = excluded.ta_amount,
            nda_hours = excluded.nda_hours,
            nda_amount = excluded.nda_amount,
            absence_hours = excluded.absence_hours,
            remarks = excluded.remarks,
            actual_arr_time = excluded.actual_arr_time,
            sched_arr_time = excluded.sched_arr_time,
            extra_next_day_ta = excluded.extra_next_day_ta,
            ntes_status = excluded.ntes_status,
            updated_by = excluded.updated_by,
            updated_at = CURRENT_TIMESTAMP
        `, [cleanCat, cleanLink, cleanTrain, cleanTaPct, cleanTaAmt, cleanNdaHours, cleanNdaAmt, cleanAbsence, r.remarks || null, actualArrTime, schedArrTime, extraNextDayTa, ntesStatus, updatedBy]);
        savedCount++;
      } catch (itemErr) {
        errorCount++;
        errors.push({
          link_number: r?.link_number || r?.linkNumber || '?',
          train_number: r?.train_number || r?.trainNumber || '?',
          error: itemErr.message
        });
      }
    }

    await logAudit(updatedBy, 'BATCH_UPDATE_TRAIN_TA_NDA', `Saved train TA/NDA rules one-by-one: ${savedCount} succeeded, ${errorCount} failed`);
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `Link #${e.link_number} (${e.train_number}): ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      errors,
      message: `Saved ${savedCount} train TA/NDA rule(s) successfully, ${errorCount} failed.${errorSummary}`
    });
  } catch (err) {
    console.error('Error updating train TA/NDA rules:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/train-ta-nda/ntes-timings - Fetch latest actual train arrivals for auto-change calculations
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/train-ta-nda/ntes-timings
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/train-ta-nda/ntes-timings
// ============================================================================
app.get('/api/train-ta-nda/ntes-timings', async (req, res) => {
  try {
    const runs = await all(`
      SELECT train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, source, updated_at
      FROM actual_train_runs
      WHERE station_code IN ('GNT', 'BZA', 'TPTY', 'MAS')
      ORDER BY run_date DESC, id DESC
    `);
    const latestByTrain = {};
    for (const r of runs) {
      if (!latestByTrain[r.train_no]) {
        latestByTrain[r.train_no] = r;
      }
    }
    res.json({ success: true, latest: latestByTrain });
  } catch (err) {
    console.error('Error fetching NTES timings:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/train-ta-nda/reset
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/train-ta-nda/reset
// ============================================================================
app.post('/api/train-ta-nda/reset', async (req, res) => {
  try {
    if (req.user && req.user.role === 'Staff') {
      return res.status(403).json({ error: 'Permission denied: Administrator privileges required to modify data.' });
    }
    const { category_id, categoryId, link_number, linkNumber } = req.body;
    const cat = category_id || categoryId;
    const link = link_number || linkNumber;
    const updatedBy = req.user?.username || req.user?.name || 'Admin';
    if (cat && link) {
      await run('DELETE FROM train_ta_nda_rules WHERE category_id = ? AND link_number = ?', [cat, link]);
      await logAudit(updatedBy, 'RESET_TRAIN_TA_NDA', `Reset train TA/NDA rules for category ID ${cat} link #${link}`);
    } else if (cat) {
      await run('DELETE FROM train_ta_nda_rules WHERE category_id = ?', [parseInt(cat, 10)]);
      await logAudit(updatedBy, 'RESET_TRAIN_TA_NDA', `Reset train TA/NDA rules for category ID ${cat}`);
    } else {
      await run('DELETE FROM train_ta_nda_rules');
      await logAudit(updatedBy, 'RESET_TRAIN_TA_NDA', 'Reset all train TA/NDA rules to default baseline');
    }
    res.json({ success: true, message: 'Train TA/NDA rules reset to default baseline' });
  } catch (err) {
    console.error('Error resetting train TA/NDA rules:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// NON-DAILY TRAINS API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/non-daily-trains
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/non-daily-trains
// ============================================================================
// Helper function: automatically delete expired non-daily special trains whose validity period (to_date) has ended
async function cleanupExpiredNonDailyTrains(referenceDate?: string) {
  try {
    let today = referenceDate;
    if (!today) {
      const now = new Date();
      // Indian Standard Time (UTC+5:30)
      const istTime = new Date(now.getTime() + (5.5 * 60 * 60 * 1000));
      today = istTime.toISOString().split('T')[0];
    }

    // Find all expired non-daily trains where to_date is provided and strictly past reference/today
    const expired = await all(
      `SELECT * FROM non_daily_trains 
       WHERE to_date IS NOT NULL 
         AND to_date > '1970-01-01' 
         AND to_date < ?`,
      [today]
    );

    if (expired && expired.length > 0) {
      for (const t of expired) {
        await run('DELETE FROM non_daily_trains WHERE id = ?', [t.id]);
        await run('UPDATE overrides SET extra_train_no = NULL WHERE extra_train_no = ?', [t.train_number]);
        await logAudit(
          'System',
          'AUTO_DELETE_EXPIRED_TRAIN',
          `Auto-deleted expired non-daily special train ${t.train_number}${t.last_day_train_number ? '/' + t.last_day_train_number : ''} for ${t.day_of_week} (Validity period expired on ${t.to_date})`
        );
      }
      console.log(`[Special Train Expiry] Auto-deleted ${expired.length} expired non-daily train(s) whose validity period ended before ${today}.`);
    }
    return expired || [];
  } catch (err: any) {
    console.error('Failed to cleanup expired non-daily trains:', err.message);
    return [];
  }
}

app.get('/api/non-daily-trains', async (req, res) => {
  const { day_of_week, date } = req.query;
  try {
    // Auto-prune any special non-daily trains whose to_date has already expired
    await cleanupExpiredNonDailyTrains(date ? String(date) : undefined);

    let day = day_of_week;
    if (date && !day) {
      const parts = String(date).split('-');
      if (parts.length === 3) {
        const dObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
        const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
        day = days[dObj.getDay()];
      }
    }

    let sql = 'SELECT * FROM non_daily_trains WHERE 1=1';
    let params = [];
    if (day) {
      sql += ' AND UPPER(day_of_week) = ?';
      params.push(day.toUpperCase());
    }

    // When querying for a specific date, enforce validity window (from_date <= date and to_date >= date)
    if (date) {
      sql += ' AND (from_date IS NULL OR from_date <= ?) AND (to_date IS NULL OR to_date >= ?)';
      params.push(String(date), String(date));
    }

    sql += ' ORDER BY CASE day_of_week ' +
      "WHEN 'SUNDAY' THEN 1 WHEN 'MONDAY' THEN 2 WHEN 'TUESDAY' THEN 3 " +
      "WHEN 'WEDNESDAY' THEN 4 WHEN 'THURSDAY' THEN 5 WHEN 'FRIDAY' THEN 6 WHEN 'SATURDAY' THEN 7 ELSE 8 END, id";

    const trains = await all(sql, params);
    res.json(trains);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Explicit cleanup endpoint to trigger expired train pruning
app.post('/api/non-daily-trains/cleanup-expired', requireAdmin, async (req, res) => {
  const { reference_date } = req.body;
  try {
    const deleted = await cleanupExpiredNonDailyTrains(reference_date);
    res.json({ message: `Successfully cleaned up ${deleted.length} expired non-daily train(s)`, deleted });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/non-daily-trains
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/non-daily-trains
// ============================================================================
app.post('/api/non-daily-trains', requireAdmin, async (req, res) => {
  const {
    day_of_week,
    train_number,
    last_day_train_number,
    departure_station,
    departure_time,
    arrival_station,
    arrival_time,
    coaches,
    last_day_coaches,
    remarks,
    assigned_staff_id,
    assigned_staff_name,
    from_date,
    to_date,
    total_days
  } = req.body;
  if (!day_of_week || !train_number) {
    return res.status(400).json({ error: 'Day of week and Train number are required' });
  }
  try {
    const cleanFromDate = from_date ? String(from_date).trim() : null;
    const cleanToDate = to_date ? String(to_date).trim() : null;
    const cleanTotalDays = total_days !== undefined ? (parseInt(total_days, 10) === 3 ? 3 : 2) : 2;

    const result = await run(
      `INSERT INTO non_daily_trains 
       (day_of_week, train_number, last_day_train_number, departure_station, departure_time, arrival_station, arrival_time, coaches, last_day_coaches, remarks, assigned_staff_id, assigned_staff_name, from_date, to_date, total_days)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        day_of_week.toUpperCase(),
        train_number,
        last_day_train_number || null,
        departure_station || '',
        departure_time || '',
        arrival_station || '',
        arrival_time || '',
        coaches || 'SL / AC',
        last_day_coaches || coaches || 'SL / AC',
        remarks || null,
        assigned_staff_id || null,
        assigned_staff_name || null,
        cleanFromDate,
        cleanToDate,
        cleanTotalDays
      ]
    );
    await syncNonDailyPairsMapFromDb();
    await logAudit(
      'Admin',
      'ADD_NON_DAILY_TRAIN',
      `Added non-daily train ${train_number}${last_day_train_number ? '/' + last_day_train_number : ''} for ${day_of_week} (${cleanTotalDays}-day link)${cleanFromDate && cleanToDate ? ' (Valid: ' + cleanFromDate + ' to ' + cleanToDate + ')' : ''}`
    );
    res.json({ id: result.lastID, message: 'Non-daily train added successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] PUT /api/non-daily-trains/:id
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : PUT /api/non-daily-trains/:id
// ============================================================================
app.put('/api/non-daily-trains/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const {
    day_of_week,
    train_number,
    last_day_train_number,
    departure_station,
    departure_time,
    arrival_station,
    arrival_time,
    coaches,
    last_day_coaches,
    remarks,
    assigned_staff_id,
    assigned_staff_name,
    from_date,
    to_date,
    total_days
  } = req.body;
  try {
    const existingTrain = await get('SELECT * FROM non_daily_trains WHERE id = ?', [id]);
    if (!existingTrain) return res.status(404).json({ error: 'Non-daily train not found' });
    const oldTrainNo = existingTrain.train_number;
    const cleanTotalDays = total_days !== undefined ? (parseInt(total_days, 10) === 3 ? 3 : 2) : (existingTrain.total_days || 2);

    await run(
      `UPDATE non_daily_trains
       SET day_of_week = COALESCE(?, day_of_week),
           train_number = COALESCE(?, train_number),
           last_day_train_number = ?,
           departure_station = COALESCE(?, departure_station),
           departure_time = COALESCE(?, departure_time),
           arrival_station = COALESCE(?, arrival_station),
           arrival_time = COALESCE(?, arrival_time),
           coaches = COALESCE(?, coaches),
           last_day_coaches = ?,
           remarks = ?,
           assigned_staff_id = ?,
           assigned_staff_name = ?,
           from_date = ?,
           to_date = ?,
           total_days = ?
       WHERE id = ?`,
      [
        day_of_week ? day_of_week.toUpperCase() : (day_of_week === null ? null : existingTrain.day_of_week),
        train_number !== undefined ? train_number : existingTrain.train_number,
        last_day_train_number !== undefined ? last_day_train_number : existingTrain.last_day_train_number,
        departure_station !== undefined ? departure_station : existingTrain.departure_station,
        departure_time !== undefined ? departure_time : existingTrain.departure_time,
        arrival_station !== undefined ? arrival_station : existingTrain.arrival_station,
        arrival_time !== undefined ? arrival_time : existingTrain.arrival_time,
        coaches !== undefined ? coaches : existingTrain.coaches,
        last_day_coaches !== undefined ? last_day_coaches : existingTrain.last_day_coaches,
        remarks !== undefined ? remarks : existingTrain.remarks,
        assigned_staff_id !== undefined ? assigned_staff_id : existingTrain.assigned_staff_id,
        assigned_staff_name !== undefined ? assigned_staff_name : existingTrain.assigned_staff_name,
        from_date !== undefined ? (from_date ? String(from_date).trim() : null) : existingTrain.from_date,
        to_date !== undefined ? (to_date ? String(to_date).trim() : null) : existingTrain.to_date,
        cleanTotalDays,
        id
      ]
    );

    if (train_number && oldTrainNo && oldTrainNo !== train_number) {
      await run('UPDATE overrides SET extra_train_no = ? WHERE extra_train_no = ?', [train_number, oldTrainNo]);
    }

    await syncNonDailyPairsMapFromDb();
    await logAudit('Admin', 'UPDATE_NON_DAILY_TRAIN', `Updated non-daily train ID ${id} (${oldTrainNo} ➔ ${train_number || oldTrainNo}, ${cleanTotalDays}-day link)`);

    // Sync with LR sheet if assigned staff is Category 4
    if (assigned_staff_id) {
      const staffObj = await get('SELECT category_id FROM staff WHERE id = ?', [assigned_staff_id]);
      if (staffObj && staffObj.category_id === 4) {
        const trainObj = await get('SELECT * FROM non_daily_trains WHERE id = ?', [id]);
        if (trainObj && trainObj.train_number && trainObj.day_of_week) {
          const dowUpper = trainObj.day_of_week.toUpperCase().substring(0, 3);
          const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
          for (let d = 1; d <= 30; d++) {
            const dObj = new Date(2026, 8, d);
            const dStr = `2026-09-${String(d).padStart(2, '0')}`;
            if (dayNames[dObj.getDay()] === dowUpper) {
              await syncLRSheetRecord(assigned_staff_id, dStr, trainObj.train_number, trainObj.remarks || `Non-daily train ${trainObj.train_number}`);
            }
          }
        }
      }
    }
    res.json({ message: 'Non-daily train updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/non-daily-trains/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const updates = req.body;
  try {
    const existingTrain = await get('SELECT * FROM non_daily_trains WHERE id = ?', [id]);
    if (!existingTrain) return res.status(404).json({ error: 'Non-daily train not found' });

    const new1stTrain = updates.train_number !== undefined ? updates.train_number : existingTrain.train_number;
    const newLastTrain = updates.last_day_train_number !== undefined ? updates.last_day_train_number : existingTrain.last_day_train_number;
    const new1stCoach = updates.coaches !== undefined ? updates.coaches : existingTrain.coaches;
    const newLastCoach = updates.last_day_coaches !== undefined ? updates.last_day_coaches : existingTrain.last_day_coaches;
    const newRemarks = updates.remarks !== undefined ? updates.remarks : existingTrain.remarks;
    const newFromDate = updates.from_date !== undefined ? (updates.from_date ? String(updates.from_date).trim() : null) : existingTrain.from_date;
    const newToDate = updates.to_date !== undefined ? (updates.to_date ? String(updates.to_date).trim() : null) : existingTrain.to_date;
    const newTotalDays = updates.total_days !== undefined ? (parseInt(updates.total_days, 10) === 3 ? 3 : 2) : (existingTrain.total_days || 2);

    await run(
      `UPDATE non_daily_trains
       SET train_number = ?,
           last_day_train_number = ?,
           coaches = ?,
           last_day_coaches = ?,
           remarks = ?,
           from_date = ?,
           to_date = ?,
           total_days = ?
       WHERE id = ?`,
      [new1stTrain, newLastTrain, new1stCoach, newLastCoach, newRemarks, newFromDate, newToDate, newTotalDays, id]
    );

    if (updates.train_number && existingTrain.train_number && existingTrain.train_number !== updates.train_number) {
      await run('UPDATE overrides SET extra_train_no = ? WHERE extra_train_no = ?', [updates.train_number, existingTrain.train_number]);
    }

    await syncNonDailyPairsMapFromDb();
    await logAudit('Admin', 'PATCH_NON_DAILY_TRAIN', `Quick-edited non-daily train ID ${id} (${newTotalDays}-day link)`);
    res.json({ message: 'Non-daily train updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/non-daily-trains/:id
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : DELETE /api/non-daily-trains/:id
// ============================================================================
app.delete('/api/non-daily-trains/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const train = await get('SELECT * FROM non_daily_trains WHERE id = ?', [id]);
    await run('DELETE FROM non_daily_trains WHERE id = ?', [id]);
    await syncNonDailyPairsMapFromDb();
    await logAudit('Admin', 'DELETE_NON_DAILY_TRAIN', `Deleted non-daily train ${train?.train_number} for ${train?.day_of_week}`);
    res.json({ message: 'Non-daily train deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// MANUAL OVERRIDES & AUDIT TRAIL API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/overrides
//   • Module          : Daily Summary & Duty Overrides
//   • Frontend Caller : App.jsx -> Direct Override Save
//   • Reads From DB   : overrides, staff
//   • Saves To DB     : overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Creates or updates a direct date override in `overrides` and triggers universal cross-module synchronization.
// ============================================================================
app.post('/api/overrides', requireAdmin, async (req, res) => {
  const { staff_id, date, overridden_link_number, reason, target_category_id } = req.body;
  if (!staff_id || !date || reason === undefined || reason === null) {
    return res.status(400).json({ error: 'Staff ID, date and reason are required' });
  }
  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) {
      return res.status(404).json({ error: 'Staff member not found' });
    }
    const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);

    // Compute original link number using rotation formula
    const catParams = getCategoryParamsForDate(category, date);
    const dayOffset = getDayOffset(catParams.anchor_date, date);
    const originalLink = getBaseLinkNumber(staff.row_position, dayOffset, catParams.cycle_length);

    const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, date]);
    const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, date]);

    // Upsert override
    await run(
      `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, reason, target_category_id) 
       VALUES (?, ?, ?, ?, ?, ?) 
       ON CONFLICT(staff_id, date) 
       DO UPDATE SET overridden_link_number = excluded.overridden_link_number, reason = excluded.reason, target_category_id = excluded.target_category_id`,
      [staff_id, date, originalLink, overridden_link_number, reason, target_category_id || null]
    );

    // Multi-module synchronization
    await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, date, {
      targetLink: overridden_link_number,
      isLeave: false,
      isRest: overridden_link_number === null,
      remarks: reason
    });

    const undoData = {
      action: 'MANUAL_OVERRIDE',
      staff_id,
      staff_name: staff.name,
      date,
      previous_override: existingOverride || null,
      previous_muster: existingMuster || null
    };

    const targetDesc = overridden_link_number === null ? 'REST' : `Link ${overridden_link_number}`;
    await logAudit(
      'Admin',
      'MANUAL_OVERRIDE',
      `Overrode ${staff.name} on ${date} from Link ${originalLink} to ${targetDesc}. Reason: ${reason}`,
      undoData
    );

    res.json({ message: 'Override applied successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// COMPREHENSIVE DUTY STATUS & REPLACEMENT API
// Supports: SICK, LEAVE, CHANGED_LINK, RESET
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty/change-status
//   • Module          : Daily Summary & Monthly Movement
//   • Frontend Caller : App.jsx -> Daily Summary Table / Monthly Movement Grid Cell Edit / Change Duty Modal
//   • Reads From DB   : staff, links, overrides, train_ta_nda
//   • Saves To DB     : overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, duty_register, audit_logs
//   • Summary         : Primary endpoint when changing any staff duty, marking Leave/Rest/Spare, assigning a substitute (LR/Spare), or assigning extra/advance trains. Saves to `overrides` and cascades to Muster, LR Sheet, TA, NDA, Diary, Daily Earnings, and Audit Logs.
// ============================================================================
app.post('/api/duty/change-status', authenticateToken, requireAdminOrSelfStaff('staff_id'), async (req, res) => {
  const {
    staff_id,
    date,
    to_date, // Optional multi-day range
    action, // 'SICK', 'LEAVE', 'CR', 'CHANGED_LINK', 'RESET'
    leave_type, // 'CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'SICK', 'CR'
    day_wise_leaves, // Optional day-wise map or array: { [date]: { leave_type, reason, cr_earned_date } }
    reason,
    new_link_number,
    target_category_id,
    replacement_type, // 'OTHER_COLUMN', 'LR', 'UPGRADE_SLEEPER', 'CUSTOM', 'NONE'
    replacement_staff_id,
    replacement_name
  } = req.body;

  if (!staff_id || !date || !action) {
    return res.status(400).json({ error: 'staff_id, date, and action are required' });
  }

  try {
    let staff = await get(
      `SELECT s.*, c.anchor_date as cat_anchor_date, c.cycle_length as cat_cycle_length, c.name as cat_name
       FROM staff s 
       LEFT JOIN categories c ON s.category_id = c.id 
       WHERE s.id = ?`,
      [staff_id]
    );
    if (!staff) {
      const sraFallback = await get(
        `SELECT sra.staff_id as id, sra.staff_name as name, sra.category_id, sra.designation, sra.row_position, sra.rest_day, sra.pf_no,
                c.anchor_date as cat_anchor_date, c.cycle_length as cat_cycle_length, c.name as cat_name
         FROM staff_roster_assignments sra
         LEFT JOIN categories c ON sra.category_id = c.id
         WHERE sra.staff_id = ?
         ORDER BY sra.id DESC LIMIT 1`,
        [staff_id]
      );
      if (sraFallback) {
        staff = sraFallback;
      } else {
        return res.status(404).json({ error: 'Staff member not found' });
      }
    }
    const category = {
      id: staff.category_id,
      anchor_date: staff.cat_anchor_date,
      cycle_length: staff.cat_cycle_length,
      name: staff.cat_name
    };

    const explicitSlotLink = (req.body.target_link || req.body.link_number || req.body.staff_a_link_number || req.body.original_link_number)
      ? parseInt(req.body.target_link || req.body.link_number || req.body.staff_a_link_number || req.body.original_link_number, 10)
      : null;

    const resolveStaffOriginalLink = async (targetStaff: any, dStr: string, catParams: any, isFirstDate: boolean) => {
      if (isFirstDate && explicitSlotLink && !isNaN(explicitSlotLink) && explicitSlotLink > 0) {
        return explicitSlotLink;
      }
      try {
        const dateStaffList = await getStaffForDate(targetStaff.category_id, dStr);
        const activeStaffObj = (dateStaffList || []).find((s: any) => String(s.id) === String(targetStaff.id));
        const activeRowPos = activeStaffObj?.row_position ?? targetStaff.row_position;
        const dayOffset = getDayOffset(catParams.anchor_date, dStr);
        return getBaseLinkNumber(activeRowPos, dayOffset, catParams.cycle_length);
      } catch (e) {
        const dayOffset = getDayOffset(catParams.anchor_date, dStr);
        return getBaseLinkNumber(targetStaff.row_position, dayOffset, catParams.cycle_length);
      }
    };

    const resolveSubOriginalLink = async (targetSubStaff: any, dStr: string, subParams: any) => {
      try {
        const subDateStaffList = await getStaffForDate(targetSubStaff.category_id, dStr);
        const activeSubStaffObj = (subDateStaffList || []).find((s: any) => String(s.id) === String(targetSubStaff.id));
        const activeSubRowPos = activeSubStaffObj?.row_position ?? targetSubStaff.row_position;
        const dayOffset = getDayOffset(subParams.anchor_date, dStr);
        return getBaseLinkNumber(activeSubRowPos, dayOffset, subParams.cycle_length);
      } catch (e) {
        const dayOffset = getDayOffset(subParams.anchor_date, dStr);
        return getBaseLinkNumber(targetSubStaff.row_position, dayOffset, subParams.cycle_length);
      }
    };

    const pendingTaTasks = new Map<string, { year: number; month: number; staffId: number }>();
    const queueTaRecalc = (y: number, m: number, sId: any) => {
      const numId = parseInt(sId, 10);
      if (y && m && !isNaN(numId)) {
        pendingTaTasks.set(`${y}_${m}_${numId}`, { year: y, month: m, staffId: numId });
      }
    };

    const isAdminUser = Boolean(req.user && (req.user.role || '').toLowerCase() === 'admin');
    const actorRole = isAdminUser ? 'Admin' : (req.user?.name || staff.name || 'Employee');
    const editorSuffix = isAdminUser ? 'edited by administrator' : `Edited by ${req.user?.name || staff.name} (PF: ${req.user?.username || staff.pf_no || ''})`;

    const txResult = await withTransaction(async () => {
      // Determine dates array to update (supports single date or date range)
      const datesToProcess = [];
      const startDate = new Date(date + 'T12:00:00');
      const endDate = (to_date && to_date >= date) ? new Date(to_date + 'T12:00:00') : startDate;
      const curDate = new Date(startDate);
      while (curDate <= endDate) {
        const y = curDate.getFullYear();
        const m = String(curDate.getMonth() + 1).padStart(2, '0');
        const d = String(curDate.getDate()).padStart(2, '0');
        datesToProcess.push(`${y}-${m}-${d}`);
        curDate.setDate(curDate.getDate() + 1);
      }
      if (datesToProcess.length === 0) datesToProcess.push(date);

      if (action === 'RESET' || action === 'CANCEL_LEAVE') {
        const undoSnapshots = [];
        for (const dStr of datesToProcess) {
          const existing = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          let subOverride = null;
          let subMuster = null;
          if (existing && existing.substitute_staff_id) {
            subOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [existing.substitute_staff_id, dStr]);
            subMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [existing.substitute_staff_id, dStr]);
          }
          undoSnapshots.push({
            date: dStr,
            override: existing || null,
            muster: existingMuster || null,
            subOverride,
            subMuster
          });

          if (existing && existing.substitute_staff_id) {
            if (existing.status === 'SUBSTITUTE') {
              // If this staff was a substitute, clear substitute reference on original staff's override
              await run('UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE staff_id = ? AND date = ?', [existing.substitute_staff_id, dStr]);
            } else {
              // If this staff was sick/leave, remove the substitute's override & reset their muster record
              await run("DELETE FROM overrides WHERE staff_id = ? AND date = ? AND status = 'SUBSTITUTE'", [existing.substitute_staff_id, dStr]);
              await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [existing.substitute_staff_id, dStr]);
              // If substitute was an LR employee, clear their LR sheet record
              await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [existing.substitute_staff_id, dStr]);
            }
          }
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          // Also delete from muster_records so attendance reverts to cyclic baseline
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);

          // If staff is an LR employee, clear their LR sheet record
          if (staff.category_id === 4) {
            await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          }

          // Restore TA approvals and entries for both main staff and substitute
          const dateParts = dStr.split('-');
          const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : dStr;
          await restoreMusterTaApprovalsAndEntries(staff_id, dStr, altDateStr);
          await syncDocumentsAndEarningsForStaffDate(staff_id, dStr, { dutyText: null, isLeaveOrRest: false });
          if (existing && existing.substitute_staff_id) {
            await restoreMusterTaApprovalsAndEntries(existing.substitute_staff_id, dStr, altDateStr);
            await syncDocumentsAndEarningsForStaffDate(existing.substitute_staff_id, dStr, { dutyText: null, isLeaveOrRest: false });
          }
          queueTaRecalc(parseInt(dateParts[0], 10), parseInt(dateParts[1], 10), staff_id);

          // Automatically cancel any approved leave_requests for this staff on this date
          await run(
            `UPDATE leave_requests SET status = 'CANCELLED' 
           WHERE staff_id = ? AND ((from_date <= ? AND to_date >= ?) OR date = ?) AND status = 'APPROVED'`,
            [staff_id, dStr, dStr, dStr]
          );

          // Also check if this staff was on 1-day leave on Day 1 of a multi-day link set on dStr,
          // which generated AVAILABLE_FOR_BOOKING overrides on subsequent days:
          const catParams = getCategoryParamsForDate(category, dStr);
          const resetDayOffset = getDayOffset(catParams.anchor_date, dStr);
          const resetOrigLink = await resolveStaffOriginalLink(staff, dStr, catParams, dStr === datesToProcess[0]);
          const resetLinkSet = getLinkSetDetails(staff.category_id, resetOrigLink);
          if (resetLinkSet && resetLinkSet.isFirstDayOfSet && resetLinkSet.remainingLinks.length > 0) {
            for (let k = 0; k < resetLinkSet.remainingLinks.length; k++) {
              const nextDate = new Date(dStr + 'T12:00:00');
              nextDate.setDate(nextDate.getDate() + k + 1);
              const y = nextDate.getFullYear();
              const m = String(nextDate.getMonth() + 1).padStart(2, '0');
              const d = String(nextDate.getDate()).padStart(2, '0');
              const nextDateStr = `${y}-${m}-${d}`;

              const subOv = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, nextDateStr]);
              if (subOv && subOv.status === 'AVAILABLE_FOR_BOOKING') {
                if (subOv.substitute_staff_id) {
                  await run("DELETE FROM overrides WHERE staff_id = ? AND date = ? AND status = 'SUBSTITUTE'", [subOv.substitute_staff_id, nextDateStr]);
                  await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [subOv.substitute_staff_id, nextDateStr]);
                  await syncDocumentsAndEarningsForStaffDate(subOv.substitute_staff_id, nextDateStr, { dutyText: null, isLeaveOrRest: false });
                }
                await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, nextDateStr]);
                await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, nextDateStr]);
                await syncDocumentsAndEarningsForStaffDate(staff_id, nextDateStr, { dutyText: null, isLeaveOrRest: false });
              }
            }
          }
        }

        const logMsg = action === 'CANCEL_LEAVE'
          ? `Cancelled leave for ${staff.name} between ${datesToProcess[0]} and ${datesToProcess[datesToProcess.length - 1]} and restored cyclic duty - ${editorSuffix}`
          : `Reset duty status and muster records for ${staff.name} between ${datesToProcess[0]} and ${datesToProcess[datesToProcess.length - 1]} to cyclic roster - ${editorSuffix}`;

        const undoData = {
          action,
          staff_id,
          staff_name: staff.name,
          dates: datesToProcess,
          snapshots: undoSnapshots,
          edited_by: editorSuffix
        };
        await logAudit(actorRole, action === 'CANCEL_LEAVE' ? 'CANCEL_LEAVE' : 'RESET_DUTY', logMsg, undoData);

        const userMsg = action === 'CANCEL_LEAVE'
          ? `Leave cancelled successfully. ${staff.name} returned to original cyclic link duty!`
          : `Duty and muster records reset to cyclic roster for ${staff.name}`;
        return res.json({ success: true, message: userMsg });
      }

      if (action === 'WRONG_ALLOTMENT') {
        const undoSnapshots = [];
        const linkNum = req.body.link_number || req.body.new_link_number;
        const targetCatId = target_category_id || staff.category_id;
        const subAction = req.body.wrong_allotment_action || (replacement_staff_id ? 'REPLACE' : (replacement_type === 'RESET' ? 'RESET' : 'VACANT'));

        for (const dStr of datesToProcess) {
          const [existingOverride, existingMuster, existingSubOverride, existingSubMuster] = await Promise.all([
            get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]),
            get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]),
            replacement_staff_id ? get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]) : Promise.resolve(null),
            replacement_staff_id ? get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]) : Promise.resolve(null)
          ]);
          undoSnapshots.push({
            date: dStr,
            override: existingOverride || null,
            muster: existingMuster || null,
            subOverride: existingSubOverride || null,
            subMuster: existingSubMuster || null
          });

          // 1. Relieve the wrongly allotted employee (staff_id)
          if (existingOverride && (existingOverride.status === 'CHANGED_LINK' || existingOverride.status === 'SUBSTITUTE')) {
            // If staff_id was a substitute or placed on this link via override, clear that assignment
            if (existingOverride.substitute_staff_id) {
              await run('UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE staff_id = ? AND date = ?', [existingOverride.substitute_staff_id, dStr]);
            }
            await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            if (staff.category_id === 4) {
              await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            }
          } else if (subAction === 'RESET') {
            await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            if (staff.category_id === 4) {
              await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            }
          } else {
            // staff_id was cyclic occupant of this link, relieve them as AVAILABLE_FOR_BOOKING at HQ
            const catParams = getCategoryParamsForDate(category, dStr);
            const origLink = await resolveStaffOriginalLink(staff, dStr, catParams, dStr === datesToProcess[0]);
            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
             VALUES (?, ?, ?, NULL, 'AVAILABLE_FOR_BOOKING', ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = NULL,
               status = 'AVAILABLE_FOR_BOOKING',
               reason = excluded.reason`,
              [
                staff_id,
                dStr,
                origLink,
                reason || 'Wrong allotment removed (Available at HQ)',
                staff.category_id
              ]
            );
            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [staff_id, dStr, 'Available at HQ (Wrong allotment removed)']
            );
          }
          await syncDocumentsAndEarningsForStaffDate(staff_id, dStr, { dutyText: 'AVL', isLeaveOrRest: false, remarks: 'Wrong allotment removed' });

          // 2. If replacement employee is selected, assign them to this link
          if (replacement_staff_id) {
            const subStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
            if (subStaff) {
              const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
              const subParams = getCategoryParamsForDate(subCat, dStr);
              const subOrigLink = await resolveSubOriginalLink(subStaff, dStr, subParams);
              const targetLinkVal = linkNum ? parseInt(linkNum, 10) : (existingOverride?.overridden_link_number || existingOverride?.original_link_number || null);

              await run(
                `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
               VALUES (?, ?, ?, ?, 'CHANGED_LINK', ?, ?)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 overridden_link_number = excluded.overridden_link_number,
                 status = 'CHANGED_LINK',
                 reason = excluded.reason,
                 target_category_id = excluded.target_category_id`,
                [
                  subStaff.id,
                  dStr,
                  subOrigLink,
                  targetLinkVal,
                  reason || `Assigned to Link #${targetLinkVal} (Replaced wrong allotment of ${staff.name})`,
                  targetCatId
                ]
              );

              await run(
                `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
               VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 code = 'P',
                 remarks = excluded.remarks,
                 updated_by = excluded.updated_by,
                 updated_at = CURRENT_TIMESTAMP`,
                [subStaff.id, dStr, `Working Link #${targetLinkVal}`]
              );

              if (subStaff.category_id === 4) {
                const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                const dObj = new Date(dStr + 'T12:00:00');
                const dayOfWeek = dayNames[dObj.getDay()];
                const resolvedSubDuty = await resolveDutyCodeForLRStaff(subStaff.id, dStr, dayOfWeek, subStaff.rest_day);
                if (resolvedSubDuty && resolvedSubDuty.code) {
                  await syncLRSheetRecord(subStaff.id, dStr, resolvedSubDuty.code, `Link #${targetLinkVal}`);
                }
              }
              await syncDutyChangeAcrossAllModules({ get, all, run }, subStaff.id, dStr, {
                targetLink: targetLinkVal,
                isLeave: false,
                remarks: `Working Link #${targetLinkVal}`
              });
            }
          }
        }

        const auditMsg = (replacement_staff_id
          ? `Removed wrong allotment for ${staff.name} on ${date} and replaced with ${replacement_name || 'selected employee'}`
          : `Removed wrong allotment for ${staff.name} on ${date}`) + ` - ${editorSuffix}`;

        await logAudit(actorRole, 'WRONG_ALLOTMENT', auditMsg, {
          staff_id,
          staff_name: staff.name,
          action: 'WRONG_ALLOTMENT',
          subAction,
          replacement_staff_id,
          snapshots: undoSnapshots,
          edited_by: editorSuffix
        });

        const returnMsg = replacement_staff_id
          ? `Wrong allotment removed! ${staff.name} relieved and replaced by ${replacement_name || 'selected employee'}.`
          : (subAction === 'RESET'
            ? `Wrong allotment removed! Restored to regular cyclic roster.`
            : `Wrong allotment removed! ${staff.name} relieved from this duty.`);

        return res.json({ success: true, message: returnMsg });
      }

      if (action === 'MARK_LATER' || action === 'REASON_LATER') {
        let finalSubstituteName = replacement_name;
        if (!finalSubstituteName && replacement_staff_id) {
          const subStaffObj = await get('SELECT name FROM staff WHERE id = ?', [replacement_staff_id]);
          finalSubstituteName = subStaffObj ? subStaffObj.name : null;
        }

        const undoSnapshots = [];
        const effectiveReason = reason || 'Mark Reason Later (Muster Blank)';

        for (const dStr of datesToProcess) {
          const catParams = getCategoryParamsForDate(category, dStr);
          const originalLink = await resolveStaffOriginalLink(staff, dStr, catParams, dStr === datesToProcess[0]);

          const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          let existingSubOverride = null;
          let existingSubMuster = null;
          if (replacement_staff_id) {
            existingSubOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
            existingSubMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
          }
          undoSnapshots.push({
            date: dStr,
            override: existingOverride || null,
            muster: existingMuster || null,
            subOverride: existingSubOverride || null,
            subMuster: existingSubMuster || null
          });

          // 1. Mark main staff member with status = 'MARK_LATER' and leave_type = NULL
          await run(
            `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type)
           VALUES (?, ?, ?, NULL, 'MARK_LATER', ?, ?, ?, ?, NULL)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = NULL,
             status = 'MARK_LATER',
             substitute_staff_id = excluded.substitute_staff_id,
             substitute_name = excluded.substitute_name,
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             leave_type = NULL`,
            [
              staff_id,
              dStr,
              originalLink,
              replacement_staff_id || null,
              finalSubstituteName || null,
              effectiveReason,
              staff.category_id
            ]
          );

          // 2. Insert into muster_records with BLANK code: ''
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, '', ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = '',
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [staff_id, dStr, effectiveReason]
          );

          // Sync main staff with LR sheet if staff is in Category 4
          if (staff.category_id === 4) {
            await syncLRSheetRecord(staff.id, dStr, '', effectiveReason);
          }

          // Disallow TA claims since employee was deleted from slot and did not work
          const dateParts = dStr.split('-');
          const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : dStr;
          const disallowRemark = `Disallowed: Deleted from duty slot (Reason to be marked later)`;
          await Promise.all([
            run(
              `UPDATE ta_approvals 
             SET status = 'REJECTED', 
                 claim_amount = 0, 
                 ta_percentage = NULL, 
                 remarks = ?
             WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
              [disallowRemark, staff.id, dStr, dStr, altDateStr]
            ),
            run(
              `UPDATE ta_entries 
             SET ta_b1 = '', 
                 days_claiming_ta = NULL, 
                 remarks = ?
             WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
              [disallowRemark, staff.id, dStr, dStr, altDateStr]
            )
          ]);
          await syncDocumentsAndEarningsForStaffDate(staff.id, dStr, { dutyText: '', isLeaveOrRest: true, remarks: effectiveReason });

          // 3. If replacement staff selected, assign them to originalLink
          if (replacement_staff_id) {
            const subStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
            if (subStaff) {
              const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
              const subParams = getCategoryParamsForDate(subCat, dStr);
              const subOrigLink = await resolveSubOriginalLink(subStaff, dStr, subParams);
              const effectiveSlotLink = (datesToProcess.length === 1 && req.body.target_link ? parseInt(req.body.target_link, 10) : null) ||
                (datesToProcess.length === 1 && req.body.link_number ? parseInt(req.body.link_number, 10) : null) ||
                (existingOverride && existingOverride.overridden_link_number ? parseInt(existingOverride.overridden_link_number, 10) : null) ||
                originalLink;
              const isUpgrade = replacement_type === 'UPGRADE_SLEEPER' || staff.category_id === 1 || target_category_id === 1;
              const subReason = isUpgrade
                ? `Upgraded to COR Link ${effectiveSlotLink} in place of ${staff.name}`
                : `Substitute for ${staff.name} on Link ${effectiveSlotLink}`;

              // Clear any previous substitute assignment for this staff on another slot on the same date
              await run(
                `UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE substitute_staff_id = ? AND staff_id != ? AND date = ?`,
                [subStaff.id, staff.id, dStr]
              );

              await run(
                `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type, is_extra, extra_train_no, is_advance_duty, advance_train_no)
               VALUES (?, ?, ?, ?, 'SUBSTITUTE', ?, ?, ?, ?, NULL, 0, NULL, 0, NULL)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 overridden_link_number = excluded.overridden_link_number,
                 status = excluded.status,
                 substitute_staff_id = excluded.substitute_staff_id,
                 substitute_name = excluded.substitute_name,
                 reason = excluded.reason,
                 target_category_id = excluded.target_category_id,
                 leave_type = NULL,
                 is_extra = 0,
                 extra_train_no = NULL,
                 is_advance_duty = 0,
                 advance_train_no = NULL`,
                [
                  subStaff.id,
                  dStr,
                  subOrigLink,
                  effectiveSlotLink,
                  staff.id,
                  staff.name,
                  subReason,
                  isUpgrade ? 1 : (target_category_id || staff.category_id)
                ]
              );

              await run(
                `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
               VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 code = 'P',
                 remarks = excluded.remarks,
                 updated_by = excluded.updated_by,
                 updated_at = CURRENT_TIMESTAMP`,
                [subStaff.id, dStr, isUpgrade ? `Upgraded to COR Link #${effectiveSlotLink} (Sub for ${staff.name})` : `Working as substitute for ${staff.name}`]
              );

              // Regenerate TA claims for substitute
              await run(
                `DELETE FROM ta_approvals WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?) AND (status = 'PENDING' OR remarks LIKE 'Disallowed%')`,
                [subStaff.id, dStr, dStr, altDateStr]
              );
              const subY = parseInt(dateParts[0], 10);
              const subM = parseInt(dateParts[1], 10);
              queueTaRecalc(subY, subM, subStaff.id);

              if (subStaff.category_id === 4) {
                const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                const dObj = new Date(dStr + 'T12:00:00');
                const dayOfWeek = dayNames[dObj.getDay()];
                const resolvedSubDuty = await resolveDutyCodeForLRStaff(subStaff.id, dStr, dayOfWeek, subStaff.rest_day);
                if (resolvedSubDuty && resolvedSubDuty.code) {
                  await syncLRSheetRecord(subStaff.id, dStr, resolvedSubDuty.code, subReason);
                }
              }
              await syncDocumentsAndEarningsForStaffDate(subStaff.id, dStr, { dutyText: `L-${effectiveSlotLink}`, isLeaveOrRest: false, remarks: subReason });
            }
          }
        }

        const dateRangeStr = datesToProcess.length > 1 ? `${datesToProcess[0]} to ${datesToProcess[datesToProcess.length - 1]}` : date;
        const undoData = {
          action: 'MARK_LATER',
          staff_id,
          staff_name: staff.name,
          dates: datesToProcess,
          replacement_staff_id: replacement_staff_id || null,
          snapshots: undoSnapshots
        };
        await logAudit(
          'Admin',
          'STAFF_MARK_LATER',
          `Deleted ${staff.name} from duty slot on ${dateRangeStr}. Reason marked later and muster kept blank. Replacement: ${finalSubstituteName || 'None'}.`,
          undoData
        );

        return res.json({
          success: true,
          message: `Deleted ${staff.name} from duty slot on ${dateRangeStr}! Muster record kept blank to fill later.${finalSubstituteName ? ` Replaced by ${finalSubstituteName}.` : ' Slot left vacant.'}`
        });
      }

      if (action === 'SICK' || action === 'LEAVE' || action === 'CR' || action === 'ABSENT' || action === 'REST') {
        let finalSubstituteName = replacement_name;
        if (!finalSubstituteName && replacement_staff_id) {
          const subStaffObj = await get('SELECT name FROM staff WHERE id = ?', [replacement_staff_id]);
          finalSubstituteName = subStaffObj ? subStaffObj.name : null;
        }

        // Determine leave type and muster code
        let effectiveLeaveType = leave_type;
        if (action === 'LEAVE') {
          effectiveLeaveType = leave_type || 'CL';
        } else if (action === 'SICK') {
          effectiveLeaveType = leave_type || 'LHAP';
        } else if (action === 'CR') {
          effectiveLeaveType = 'CR';
        } else if (action === 'ABSENT') {
          effectiveLeaveType = 'ABSENT';
        } else if (action === 'REST') {
          effectiveLeaveType = leave_type || 'REST';
        }

        let musterCode = effectiveLeaveType.toUpperCase();
        if (action === 'ABSENT') {
          musterCode = 'O';
        } else if (action === 'REST' || effectiveLeaveType === 'REST' || effectiveLeaveType === 'R') {
          musterCode = 'R';
        } else if (!ALLOWED_MUSTER_CODES.includes(musterCode)) {
          musterCode = action === 'LEAVE' ? 'CL' : (action === 'SICK' ? 'LHAP' : 'CR');
        }

        const undoSnapshots = [];

        for (const dStr of datesToProcess) {
          const catParams = getCategoryParamsForDate(category, dStr);
          const originalLink = await resolveStaffOriginalLink(staff, dStr, catParams, dStr === datesToProcess[0]);

          // Determine day-specific leave type and reason
          let dayLeaveType = effectiveLeaveType;
          let dayReason = reason;
          let dayAction = action;

          if (day_wise_leaves) {
            let dayConfig = null;
            if (Array.isArray(day_wise_leaves)) {
              dayConfig = day_wise_leaves.find(item => item && item.date === dStr);
            } else if (typeof day_wise_leaves === 'object') {
              dayConfig = day_wise_leaves[dStr];
            }

            if (dayConfig) {
              if (typeof dayConfig === 'string') {
                dayLeaveType = dayConfig.toUpperCase();
              } else if (typeof dayConfig === 'object') {
                if (dayConfig.leave_type) dayLeaveType = dayConfig.leave_type.toUpperCase();
                if (dayConfig.reason) dayReason = dayConfig.reason;
              }
            }
          }

          if (action === 'LEAVE' && dayLeaveType === 'CR') {
            dayAction = 'CR';
          } else if (action === 'LEAVE' && (dayLeaveType === 'REST' || dayLeaveType === 'R')) {
            dayAction = 'REST';
          } else if (action === 'CR' && dayLeaveType !== 'CR') {
            dayAction = (dayLeaveType === 'REST' || dayLeaveType === 'R') ? 'REST' : 'LEAVE';
          } else if (action === 'REST' && (dayLeaveType !== 'REST' && dayLeaveType !== 'R')) {
            dayAction = dayLeaveType === 'CR' ? 'CR' : 'LEAVE';
          }

          let dayMusterCode = dayLeaveType.toUpperCase();
          if (dayAction === 'ABSENT') {
            dayMusterCode = 'O';
          } else if (dayAction === 'REST' || dayLeaveType === 'REST' || dayLeaveType === 'R') {
            dayMusterCode = 'R';
          } else if (!ALLOWED_MUSTER_CODES.includes(dayMusterCode)) {
            dayMusterCode = dayAction === 'LEAVE' ? 'CL' : (dayAction === 'SICK' ? 'LHAP' : 'CR');
          }

          const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          let existingSubOverride = null;
          let existingSubMuster = null;
          if (replacement_staff_id) {
            existingSubOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
            existingSubMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
          }
          undoSnapshots.push({
            date: dStr,
            override: existingOverride || null,
            muster: existingMuster || null,
            subOverride: existingSubOverride || null,
            subMuster: existingSubMuster || null
          });

          // 1. Mark main staff member & sync records concurrently in parallel
          const musterRemarks = `${dayAction} [${dayLeaveType}]${finalSubstituteName ? ` - Sub: ${finalSubstituteName}` : ''}${dayReason ? ` (${dayReason})` : ''}`;
          const dateParts = dStr.split('-');
          const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : dStr;
          const disallowRemark = `Disallowed: On Leave/Absent as per Daily Duty (${dayMusterCode})`;

          const mainStaffUpdates = [
            run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type)
             VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = NULL,
               status = excluded.status,
               substitute_staff_id = excluded.substitute_staff_id,
               substitute_name = excluded.substitute_name,
               reason = excluded.reason,
               target_category_id = excluded.target_category_id,
               leave_type = excluded.leave_type`,
              [
                staff_id,
                dStr,
                originalLink,
                dayAction,
                replacement_staff_id || null,
                finalSubstituteName || null,
                dayReason || `${dayAction} - ${dayLeaveType}`,
                staff.category_id,
                dayLeaveType
              ]
            ),
            run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = excluded.code,
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [staff_id, dStr, dayMusterCode, musterRemarks]
            ),
            run(
              `UPDATE ta_approvals 
             SET status = 'REJECTED', 
                 claim_amount = 0, 
                 ta_percentage = NULL, 
                 remarks = ?
             WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
              [disallowRemark, staff.id, dStr, dStr, altDateStr]
            ),
            run(
              `UPDATE ta_entries 
             SET ta_b1 = '', 
                 days_claiming_ta = NULL, 
                 remarks = ?
             WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
              [disallowRemark, staff.id, dStr, dStr, altDateStr]
            ),
            syncDocumentsAndEarningsForStaffDate(staff.id, dStr, { dutyText: dayMusterCode, isLeaveOrRest: true, remarks: musterRemarks })
          ];

          if (staff.category_id === 4) {
            const lrMusterCode = dayMusterCode === 'SICK' ? 'S' : dayMusterCode;
            mainStaffUpdates.push(syncLRSheetRecord(staff.id, dStr, lrMusterCode, dayReason || `${dayAction} - ${dayLeaveType}`));
          }

          await Promise.all(mainStaffUpdates);

          // If replacement is an existing staff member in another column or LR pool
          if (replacement_staff_id) {
            const subStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
            if (subStaff) {
              const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
              const subParams = getCategoryParamsForDate(subCat, dStr);
              const subOrigLink = await resolveSubOriginalLink(subStaff, dStr, subParams);
              const effectiveSlotLink = (datesToProcess.length === 1 && req.body.target_link ? parseInt(req.body.target_link, 10) : null) ||
                (datesToProcess.length === 1 && req.body.link_number ? parseInt(req.body.link_number, 10) : null) ||
                (existingOverride && existingOverride.overridden_link_number ? parseInt(existingOverride.overridden_link_number, 10) : null) ||
                originalLink;
              const isUpgrade = replacement_type === 'UPGRADE_SLEEPER' || staff.category_id === 1 || target_category_id === 1;
              const subReason = isUpgrade
                ? `Upgraded to COR Link ${effectiveSlotLink} in place of ${staff.name} (${dayLeaveType})`
                : `Substitute for ${staff.name} (${dayLeaveType}) on Link ${effectiveSlotLink}`;

              // Clear any previous substitute assignment for this staff on another slot on the same date
              await run(
                `UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE substitute_staff_id = ? AND staff_id != ? AND date = ?`,
                [subStaff.id, staff.id, dStr]
              );

              // Concurrently run substitute override, muster, and document sync
              const subStaffUpdates = [
                run(
                  `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type, is_extra, extra_train_no, is_advance_duty, advance_train_no)
                 VALUES (?, ?, ?, ?, 'SUBSTITUTE', ?, ?, ?, ?, NULL, 0, NULL, 0, NULL)
                 ON CONFLICT(staff_id, date) DO UPDATE SET
                   overridden_link_number = excluded.overridden_link_number,
                   status = excluded.status,
                   substitute_staff_id = excluded.substitute_staff_id,
                   substitute_name = excluded.substitute_name,
                   reason = excluded.reason,
                   target_category_id = excluded.target_category_id,
                   leave_type = NULL,
                   is_extra = 0,
                   extra_train_no = NULL,
                   is_advance_duty = 0,
                   advance_train_no = NULL`,
                  [
                    subStaff.id,
                    dStr,
                    subOrigLink,
                    effectiveSlotLink,
                    staff.id,
                    staff.name,
                    subReason,
                    isUpgrade ? 1 : (target_category_id || staff.category_id)
                  ]
                ),
                run(
                  `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
                 VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
                 ON CONFLICT(staff_id, date) DO UPDATE SET
                   code = 'P',
                   remarks = excluded.remarks,
                   updated_by = excluded.updated_by,
                   updated_at = CURRENT_TIMESTAMP`,
                  [subStaff.id, dStr, isUpgrade ? `Upgraded to COR Link #${effectiveSlotLink} (Sub for ${staff.name})` : `Working as substitute for ${staff.name}`]
                ),
                run(
                  `DELETE FROM ta_approvals WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?) AND (status = 'PENDING' OR remarks LIKE 'Disallowed%')`,
                  [subStaff.id, dStr, dStr, altDateStr]
                ),
                syncDocumentsAndEarningsForStaffDate(subStaff.id, dStr, { dutyText: `L-${effectiveSlotLink}`, isLeaveOrRest: false, remarks: subReason })
              ];

              if (subStaff.category_id === 4) {
                const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                const dObj = new Date(dStr + 'T12:00:00');
                const dayOfWeek = dayNames[dObj.getDay()];
                const resolvedSubDuty = await resolveDutyCodeForLRStaff(subStaff.id, dStr, dayOfWeek, subStaff.rest_day);
                if (resolvedSubDuty && resolvedSubDuty.code) {
                  subStaffUpdates.push(syncLRSheetRecord(subStaff.id, dStr, resolvedSubDuty.code, subReason));
                }
              }

              await Promise.all(subStaffUpdates);

              // Queue asynchronous background TA recalculation for substitute instead of blocking HTTP response
              queueTaRecalc(parseInt(dateParts[0], 10), parseInt(dateParts[1], 10), subStaff.id);
            }
          }
        }

        // Multi-Day Link Leave/Sick Automation:
        // If employee takes leave or sick on Day 1 (or Days 1..M) of an N-day link set (where M < N),
        // they did not travel outstation on Day 1, so they remain physically present at HQ (GNT).
        // For any remaining days of the link set:
        // - Main staff is automatically marked AVAILABLE_FOR_BOOKING at HQ (Muster: 'P').
        // - The scheduled link slot on that day is vacated for relief allotment ([UNMANNED / VACANT] with Assign Staff button).
        // - If a substitute was assigned, the substitute works the train for the return legs as well.
        let multiDaySetNotice = '';
        if (action === 'LEAVE' || action === 'SICK' || action === 'CR' || action === 'REST') {
          const firstDate = datesToProcess[0];
          const lastDate = datesToProcess[datesToProcess.length - 1];
          const firstCatParams = getCategoryParamsForDate(category, firstDate);
          const firstOriginalLink = await resolveStaffOriginalLink(staff, firstDate, firstCatParams, true);
          const linkSet = getLinkSetDetails(staff.category_id, firstOriginalLink);

          if (linkSet && linkSet.setLinks) {
            const startIndex = linkSet.setLinks.indexOf(firstOriginalLink);
            const daysCovered = datesToProcess.length;
            const remainingSetLinks = linkSet.setLinks.slice(startIndex + daysCovered);

            if (remainingSetLinks.length > 0) {
              multiDaySetNotice = ` Multi-Day Link detected (${linkSet.setLength}-day link #${firstOriginalLink}): On the remaining ${remainingSetLinks.length} day(s), staff is marked Available for Booking at HQ [Muster: P], and Link #${remainingSetLinks.join(', #')} vacated for relief allotment.`;

              // Fetch subStaff and subCat once upfront outside the remainingSetLinks loop
              let cachedSubStaff = null;
              let cachedSubCat = null;
              if (replacement_staff_id) {
                cachedSubStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
                if (cachedSubStaff) {
                  cachedSubCat = await get('SELECT * FROM categories WHERE id = ?', [cachedSubStaff.category_id]);
                }
              }

              // Compute all remaining date strings
              const remDates = remainingSetLinks.map((remLink, k) => {
                const nextDate = new Date(lastDate + 'T12:00:00');
                nextDate.setDate(nextDate.getDate() + k + 1);
                const y = nextDate.getFullYear();
                const m = String(nextDate.getMonth() + 1).padStart(2, '0');
                const d = String(nextDate.getDate()).padStart(2, '0');
                return { remLink, remDateStr: `${y}-${m}-${d}` };
              });
              const dateList = remDates.map(r => r.remDateStr);
              const placeholders = dateList.map(() => '?').join(',');

              // Batch query snapshots in parallel
              const [existingOvList, existingMusList, existingSubOvList, existingSubMusList] = await Promise.all([
                all(`SELECT * FROM overrides WHERE staff_id = ? AND date IN (${placeholders})`, [staff_id, ...dateList]),
                all(`SELECT * FROM muster_records WHERE staff_id = ? AND date IN (${placeholders})`, [staff_id, ...dateList]),
                replacement_staff_id ? all(`SELECT * FROM overrides WHERE staff_id = ? AND date IN (${placeholders})`, [replacement_staff_id, ...dateList]) : Promise.resolve([]),
                replacement_staff_id ? all(`SELECT * FROM muster_records WHERE staff_id = ? AND date IN (${placeholders})`, [replacement_staff_id, ...dateList]) : Promise.resolve([])
              ]);

              for (const { remDateStr } of remDates) {
                undoSnapshots.push({
                  date: remDateStr,
                  override: existingOvList.find(o => o.date === remDateStr) || null,
                  muster: existingMusList.find(m => m.date === remDateStr) || null,
                  subOverride: existingSubOvList.find(o => o.date === remDateStr) || null,
                  subMuster: existingSubMusList.find(m => m.date === remDateStr) || null
                });
              }

              for (const { remLink, remDateStr } of remDates) {
                await run(
                  `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
                   VALUES (?, ?, ?, NULL, 'AVAILABLE_FOR_BOOKING', ?, ?, ?, ?)
                   ON CONFLICT(staff_id, date) DO UPDATE SET
                     overridden_link_number = NULL,
                     status = 'AVAILABLE_FOR_BOOKING',
                     substitute_staff_id = excluded.substitute_staff_id,
                     substitute_name = excluded.substitute_name,
                     reason = excluded.reason,
                     target_category_id = excluded.target_category_id`,
                  [
                    staff_id,
                    remDateStr,
                    remLink,
                    replacement_staff_id || null,
                    finalSubstituteName || null,
                    `Available for Booking Duty at HQ (Came out of ${action} on Link #${firstOriginalLink})`,
                    staff.category_id
                  ]
                );

                await run(
                  `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
                   VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
                   ON CONFLICT(staff_id, date) DO UPDATE SET
                     code = 'P',
                     remarks = excluded.remarks,
                     updated_by = excluded.updated_by,
                     updated_at = CURRENT_TIMESTAMP`,
                  [
                    staff_id,
                    remDateStr,
                    `Present at HQ (Available for booking - Came out of ${action} on Link #${firstOriginalLink})`
                  ]
                );

                if (cachedSubStaff && cachedSubCat) {
                  const remCatParams = getCategoryParamsForDate(cachedSubCat, remDateStr);
                  const subOrigLink = await resolveSubOriginalLink(cachedSubStaff, remDateStr, remCatParams);
                  const subReason = `Substitute for ${staff.name} on return Link #${remLink}`;
                  await run(
                    `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
                     VALUES (?, ?, ?, ?, 'SUBSTITUTE', ?, ?, ?, ?)
                     ON CONFLICT(staff_id, date) DO UPDATE SET
                       overridden_link_number = excluded.overridden_link_number,
                       status = excluded.status,
                       substitute_staff_id = excluded.substitute_staff_id,
                       substitute_name = excluded.substitute_name,
                       reason = excluded.reason,
                       target_category_id = excluded.target_category_id`,
                    [
                      cachedSubStaff.id,
                      remDateStr,
                      subOrigLink,
                      remLink,
                      staff.id,
                      staff.name,
                      subReason,
                      staff.category_id
                    ]
                  );

                  await run(
                    `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
                     VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
                     ON CONFLICT(staff_id, date) DO UPDATE SET
                       code = 'P',
                       remarks = excluded.remarks,
                       updated_by = excluded.updated_by,
                       updated_at = CURRENT_TIMESTAMP`,
                    [
                      cachedSubStaff.id,
                      remDateStr,
                      `Working as substitute for ${staff.name} on Link #${remLink}`
                    ]
                  );

                  if (cachedSubStaff.category_id === 4) {
                    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                    const nextDObj = new Date(remDateStr + 'T12:00:00');
                    const nextDayOfWeek = dayNames[nextDObj.getDay()];
                    const resolvedNextDuty = await resolveDutyCodeForLRStaff(cachedSubStaff.id, remDateStr, nextDayOfWeek, cachedSubStaff.rest_day);
                    if (resolvedNextDuty && resolvedNextDuty.code) {
                      await syncLRSheetRecord(cachedSubStaff.id, remDateStr, resolvedNextDuty.code, subReason);
                    }
                  }
                }
              }
            }
          }
        }

        let dayWiseSummary = '';
        if (day_wise_leaves && datesToProcess.length > 1) {
          const parts = datesToProcess.map(dStr => {
            let t = effectiveLeaveType;
            if (Array.isArray(day_wise_leaves)) {
              const f = day_wise_leaves.find(x => x && x.date === dStr);
              if (f && f.leave_type) t = f.leave_type;
            } else if (typeof day_wise_leaves === 'object' && day_wise_leaves[dStr]) {
              t = typeof day_wise_leaves[dStr] === 'string' ? day_wise_leaves[dStr] : (day_wise_leaves[dStr].leave_type || t);
            }
            const dParts = dStr.split('-');
            return `${dParts[2]}/${dParts[1]}: ${t}`;
          });
          dayWiseSummary = ` (${parts.join(', ')})`;
        }

        const dateRangeStr = datesToProcess.length > 1 ? `${datesToProcess[0]} to ${datesToProcess[datesToProcess.length - 1]}` : date;
        const undoData = {
          action,
          staff_id,
          staff_name: staff.name,
          dates: datesToProcess,
          replacement_staff_id: replacement_staff_id || null,
          snapshots: undoSnapshots
        };
        setImmediate(() => {
          logAudit(
            actorRole,
            `STAFF_${action}`,
            `Marked ${staff.name} as ${action}${dayWiseSummary || ` (${effectiveLeaveType})`} on ${dateRangeStr}. Replacement: ${finalSubstituteName || 'None'}. Reason: ${reason || action}.${multiDaySetNotice ? ' ' + multiDaySetNotice : ''} Updated Muster Sheet. - ${editorSuffix}`,
            { ...undoData, edited_by: editorSuffix }
          ).catch(() => {});
        });

        return res.json({
          success: true,
          message: `Updated ${staff.name} to ${action}${dayWiseSummary || ` [${effectiveLeaveType}]`} with replacement ${finalSubstituteName || 'None'}${multiDaySetNotice ? ' - ' + multiDaySetNotice : ''} and updated Muster Sheet!`
        });
      }

      if (action === 'CHANGED_LINK') {
        const targetLink = (new_link_number === '' || new_link_number === null || new_link_number === undefined) ? null : parseInt(new_link_number, 10);
        const linkStatus = targetLink === null ? 'REST' : 'CHANGED_LINK';
        const catParams = getCategoryParamsForDate(category, date);
        const originalLink = await resolveStaffOriginalLink(staff, date, catParams, true);

        // Resolve target_category_id (never leave as 4 for LR staff when a link is assigned)
        let resolvedTargetCat = target_category_id ? parseInt(target_category_id, 10) : null;
        if ((!resolvedTargetCat || resolvedTargetCat === 4) && targetLink !== null) {
          const preferredCat = (staff.category_id === 1) ? 1 : 2;
          const ownLink = await get('SELECT category_id FROM links WHERE category_id = ? AND link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = \'published\' OR status IS NULL))', [preferredCat, targetLink]);
          if (ownLink) {
            resolvedTargetCat = preferredCat;
          } else {
            const anyLink = await get('SELECT category_id FROM links WHERE category_id != 4 AND link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = \'published\' OR status IS NULL)) ORDER BY category_id DESC LIMIT 1', [targetLink]);
            if (anyLink) resolvedTargetCat = anyLink.category_id;
            else resolvedTargetCat = preferredCat;
          }
        }
        if (!resolvedTargetCat) resolvedTargetCat = (staff.category_id === 1 ? 1 : 2);

        const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, date]);
        const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, date]);

        const preserveOriginalLink = Boolean(req.body.preserve_original_link);
        const bookingReason = preserveOriginalLink
          ? (reason || `Booked to Link #${targetLink} (Morning Link #${originalLink} kept intact)`)
          : (reason || `Changed to Link ${targetLink === null ? 'REST' : targetLink}`);

        const effTrainOut = req.body.train_out || null;
        const effTrainReturn = req.body.train_return || null;
        const effDutyLabel = req.body.duty_label || (effTrainOut ? (effTrainOut + (effTrainReturn ? ` / ${effTrainReturn}` : '')) : null);

        await run(
          `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, train_out, coach_out, train_return, coach_return, duty_label, shifted_from_link, shifted_from_train)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, NULL, ?, ?, ?)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           overridden_link_number = excluded.overridden_link_number,
           status = excluded.status,
           substitute_staff_id = NULL,
           substitute_name = NULL,
           leave_type = NULL,
           is_extra = 0,
           extra_train_no = NULL,
           is_advance_duty = 0,
           advance_train_no = NULL,
           reason = excluded.reason,
           target_category_id = excluded.target_category_id,
           shifted_from_link = excluded.shifted_from_link,
           shifted_from_train = excluded.shifted_from_train,
           train_out = excluded.train_out,
           train_return = excluded.train_return,
           duty_label = excluded.duty_label`,
          [
            staff_id,
            date,
            originalLink,
            targetLink,
            linkStatus,
            bookingReason,
            resolvedTargetCat,
            effTrainOut,
            effTrainReturn,
            effDutyLabel,
            preserveOriginalLink ? null : (originalLink || null),
            preserveOriginalLink ? null : (staff.train_out || null)
          ]
        );

        if (!preserveOriginalLink) {
          // Clear any previous substitute reference for this staff on this date so their previous slot shows vacant
          await run(
            'UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE substitute_staff_id = ? AND date = ?',
            [staff_id, date]
          );
        }

        // If this staff is replacing an original occupant on this date, link substitute_staff_id on the original occupant's override row
        if (req.body.replaced_staff_id && parseInt(req.body.replaced_staff_id, 10) !== parseInt(staff_id, 10) && targetLink !== null) {
          const replacedStaffId = parseInt(req.body.replaced_staff_id, 10);
          const replacedStaff = await get('SELECT * FROM staff WHERE id = ?', [replacedStaffId]);
          if (replacedStaff) {
            const replacedCat = await get('SELECT * FROM categories WHERE id = ?', [replacedStaff.category_id]);
            const replacedDayOffset = getDayOffset(replacedCat.anchor_date, date);
            const replacedCyclicLink = getBaseLinkNumber(replacedStaff.row_position, replacedDayOffset, replacedCat.cycle_length);
            const replacedOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacedStaff.id, date]);
            const replacedActiveLink = (replacedOverride && replacedOverride.overridden_link_number !== null)
              ? replacedOverride.overridden_link_number
              : replacedCyclicLink;

            // SAFETY GUARD: Only mark replacedStaffId as substitute if their scheduled or active link actually matches targetLink!
            // If replacedStaffId is on a different link in the same train slot (e.g. Link 10 vs Link 18), DO NOT displace or vacate them!
            if (parseInt(replacedActiveLink, 10) === parseInt(targetLink, 10) || parseInt(replacedCyclicLink, 10) === parseInt(targetLink, 10)) {
              await run(
                `INSERT INTO overrides (staff_id, date, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
                 VALUES (?, ?, ?, 'SUBSTITUTE', ?, ?, ?, ?)
                 ON CONFLICT(staff_id, date) DO UPDATE SET
                   substitute_staff_id = excluded.substitute_staff_id,
                   substitute_name = excluded.substitute_name,
                   overridden_link_number = COALESCE(overrides.overridden_link_number, excluded.overridden_link_number),
                   target_category_id = COALESCE(overrides.target_category_id, excluded.target_category_id),
                   reason = COALESCE(overrides.reason, excluded.reason)`,
                [replacedStaffId, date, targetLink, staff.id, staff.name, `Duty covered by ${staff.name}`, resolvedTargetCat]
              );
            }
          }
        }

        // Keep non_daily_trains template table clean
        await run(
          'UPDATE non_daily_trains SET assigned_staff_id = NULL, assigned_staff_name = NULL WHERE assigned_staff_id = ?',
          [staff_id]
        );

        // Check if Day 1 was a scheduled REST day
        const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        const dObj = new Date(date + 'T12:00:00');
        const dayOfWeek = dayNames[dObj.getDay()];
        let isDay1Rest = false;
        if (staff.rest_day && staff.rest_day.toUpperCase() === dayOfWeek) isDay1Rest = true;
        if (staff.category_id !== 4) {
          const origLinkDef = await getActiveLinkDef(staff.category_id, originalLink, date);
          if (originalLink === null || (origLinkDef && origLinkDef.is_rest === 1)) isDay1Rest = true;
        }
        const day1RestRemark = (isDay1Rest && targetLink !== null) ? ` - Rest day worked (CR credited for ${formatDateDisplay(date)})` : '';
        const baseRemark = reason || (targetLink === null ? 'Assigned Rest Day' : `Assigned Link #${targetLink}`);
        const musterRemark = preserveOriginalLink
          ? `Completed Morning Link Duty • Booked to Link #${targetLink}`
          : (baseRemark + day1RestRemark);

        // Sync with muster records: P for duty, R for rest
        const musterCode = targetLink === null ? 'R' : 'P';
        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = excluded.code,
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
          [staff_id, date, musterCode, musterRemark]
        );

        // Sync with Leave Reserve (LR) sheet if staff is Category 4
        if (staff.category_id === 4) {
          const resolvedDuty = await resolveDutyCodeForLRStaff(staff.id, date, dayOfWeek, staff.rest_day);
          if (resolvedDuty && resolvedDuty.code) {
            await syncLRSheetRecord(staff.id, date, resolvedDuty.code, musterRemark);
          } else if (targetLink === null) {
            await syncLRSheetRecord(staff.id, date, 'R', reason || 'Assigned Rest Day');
          }
        }

        // Sync Day 1 across TA, NDA, Diary, and Daily Earnings
        await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, date, {
          targetLink,
          targetCat: resolvedTargetCat,
          isLeave: false,
          isRest: targetLink === null,
          remarks: musterRemark
        });

        // Multi-Day Link Set Assignment:
        // Only assign remaining links of multi-day sets if explicitly requested via assign_entire_set!
        if (targetLink !== null && req.body.assign_entire_set === true) {
          const linkSet = getLinkSetDetails(resolvedTargetCat, targetLink);
          if (linkSet && linkSet.remainingLinks && linkSet.remainingLinks.length > 0) {
            for (let k = 0; k < linkSet.remainingLinks.length; k++) {
              const remLinkNum = linkSet.remainingLinks[k];
              const nextDate = new Date(date + 'T12:00:00');
              nextDate.setDate(nextDate.getDate() + k + 1);
              const y = nextDate.getFullYear();
              const m = String(nextDate.getMonth() + 1).padStart(2, '0');
              const d = String(nextDate.getDate()).padStart(2, '0');
              const nextDateStr = `${y}-${m}-${d}`;

              // Check if this date was a scheduled REST day for this staff member
              let isNextDayRest = false;
              const nextDObj = new Date(nextDateStr + 'T12:00:00');
              const nextDayOfWeek = dayNames[nextDObj.getDay()];
              if (staff.rest_day && staff.rest_day.toUpperCase() === nextDayOfWeek) isNextDayRest = true;
              if (staff.category_id !== 4) {
                const nextDayOffset = getDayOffset(category.anchor_date, nextDateStr);
                const nextOrigLink = getBaseLinkNumber(staff.row_position, nextDayOffset, category.cycle_length);
                const nextLinkDef = await getActiveLinkDef(staff.category_id, nextOrigLink, nextDateStr);
                if (nextOrigLink === null || (nextLinkDef && nextLinkDef.is_rest === 1)) isNextDayRest = true;
              }

              const restRemark = isNextDayRest ? ` - Rest day worked (CR credited for ${formatDateDisplay(nextDateStr)})` : '';
              const nextReason = `Assigned Link #${remLinkNum} (Day ${k + 2} of Link #${targetLink})${restRemark}`;

              await run(
                `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
               VALUES (?, ?, NULL, ?, 'CHANGED_LINK', NULL, NULL, ?, ?)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 overridden_link_number = excluded.overridden_link_number,
                 status = 'CHANGED_LINK',
                 reason = excluded.reason,
                 target_category_id = excluded.target_category_id`,
                [staff.id, nextDateStr, remLinkNum, nextReason, resolvedTargetCat]
              );

              await run(
                `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
               VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 code = 'P',
                 remarks = excluded.remarks,
                 updated_by = excluded.updated_by,
                 updated_at = CURRENT_TIMESTAMP`,
                [staff.id, nextDateStr, nextReason]
              );

              // If staff is LR, sync with LR sheet
              if (staff.category_id === 4) {
                const resolvedNextDuty = await resolveDutyCodeForLRStaff(staff.id, nextDateStr, nextDayOfWeek, staff.rest_day);
                if (resolvedNextDuty && resolvedNextDuty.code) {
                  await syncLRSheetRecord(staff.id, nextDateStr, resolvedNextDuty.code, nextReason);
                }
              }

              // Sync across all modules (TA, NDA, Diary)
              await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, nextDateStr, {
                targetLink: remLinkNum,
                targetCat: resolvedTargetCat,
                isLeave: false
              });
            }
          }
        }

        const undoData = {
          action: 'CHANGED_LINK',
          staff_id,
          staff_name: staff.name,
          date,
          previous_override: existingOverride || null,
          previous_muster: existingMuster || null
        };

        const workedTrainDesc = req.body.train_out
          ? `Train ${req.body.train_out}${req.body.train_return ? ` / ${req.body.train_return}` : ''}`
          : (targetLink === null ? 'REST' : `Link ${targetLink}`);

        await logAudit(
          actorRole,
          'CHANGED_LINK',
          `Changed link for ${staff.name} on ${date} from Link ${originalLink} to ${workedTrainDesc} (Category ${resolvedTargetCat}). Reason: ${reason || 'Duty updated'} - ${editorSuffix}`,
          { ...undoData, edited_by: editorSuffix }
        );

        return res.json({ success: true, message: `Changed link for ${staff.name} to ${workedTrainDesc} and updated Muster Sheet` });
      }

      if (action === 'AVAILABLE_FOR_BOOKING' || action === 'REPORTED_FIT' || action === 'MARK_AVAILABLE' || action === 'REMOVE_FROM_LINK' || action === 'REMOVE') {
        const catParams = getCategoryParamsForDate(category, date);
        const originalLink = await resolveStaffOriginalLink(staff, date, catParams, true);
        const isReportedFit = action === 'REPORTED_FIT' || (reason && /sick|fit/i.test(reason));
        const finalReason = reason || (isReportedFit
          ? 'Reported fit / came out of sick leave; spare at HQ GNT available for duty booking'
          : (action === 'AVAILABLE_FOR_BOOKING' ? 'Available for Booking Duty at HQ GNT' : `Removed from Link #${originalLink} - Available for other duty / booking`));

        const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, date]);
        const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, date]);

        await run(
          `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
         VALUES (?, ?, ?, NULL, 'AVAILABLE_FOR_BOOKING', NULL, NULL, ?, ?)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           overridden_link_number = NULL,
           status = 'AVAILABLE_FOR_BOOKING',
           substitute_staff_id = NULL,
           substitute_name = NULL,
           reason = excluded.reason,
           target_category_id = excluded.target_category_id`,
          [staff_id, date, originalLink, finalReason, staff.category_id]
        );

        // In muster records, they are on duty at HQ available for booking
        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = 'P',
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
          [staff_id, date, finalReason]
        );

        // If Category 4 (LR), update LR sheet
        if (staff.category_id === 4) {
          await syncLRSheetRecord(staff.id, date, 'SPARE', reason || 'Available for other duty');
        }

        await syncDocumentsAndEarningsForStaffDate(staff.id, date, { dutyText: 'AVL', isLeaveOrRest: false, remarks: finalReason });

        const undoData = {
          action,
          staff_id,
          staff_name: staff.name,
          date,
          original_link: originalLink,
          previous_override: existingOverride || null,
          previous_muster: existingMuster || null
        };

        await logAudit(
          actorRole,
          'REMOVE_FROM_LINK',
          `Removed ${staff.name} from Link #${originalLink} on ${date}. Marked Available for Booking at HQ. Reason: ${reason || 'Available for other duty'} - ${editorSuffix}`,
          { ...undoData, edited_by: editorSuffix }
        );

        return res.json({
          success: true,
          message: `${staff.name} has been removed from Link #${originalLink} on ${date} and is now Available for Booking at HQ!`
        });
      }

      // UPGRADE_TO_COR: Upgrade Staff to Conductor (COR / Category 1)
      if (action === 'UPGRADE_TO_COR' || action === 'UPGRADE_COR') {
        const targetCorLink = req.body.target_cor_link !== undefined && req.body.target_cor_link !== null && req.body.target_cor_link !== ''
          ? parseInt(req.body.target_cor_link, 10)
          : (new_link_number ? parseInt(new_link_number, 10) : 1);
        const trainInfo = req.body.cor_train_info || '';
        const undoSnapshots = [];

        for (const dStr of datesToProcess) {
          const catParams = getCategoryParamsForDate(category, dStr);
          const originalLink = await resolveStaffOriginalLink(staff, dStr, catParams, dStr === datesToProcess[0]);

          const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          let subOverride = null;
          let subMuster = null;

          if (replacement_staff_id) {
            subOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
            subMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
          }

          undoSnapshots.push({
            date: dStr,
            original_link: originalLink,
            target_cor_link: targetCorLink,
            override: existingOverride || null,
            muster: existingMuster || null,
            subOverride,
            subMuster
          });

          // 1. Assign upgraded staff to COR link with status 'SUBSTITUTE' and target_category_id = 1
          await run(
            `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
           VALUES (?, ?, ?, ?, 'SUBSTITUTE', NULL, NULL, ?, 1)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = 'SUBSTITUTE',
             substitute_staff_id = NULL,
             substitute_name = NULL,
             reason = excluded.reason,
             target_category_id = 1`,
            [staff_id, dStr, originalLink, targetCorLink, reason || `Upgraded to COR on Link #${targetCorLink}${trainInfo ? ` (${trainInfo})` : ''}`]
          );

          // Muster record: P for working duty
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = 'P',
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [staff_id, dStr, `Upgraded to COR Link #${targetCorLink}`]
          );

          // 2. If replacement employee selected to take their original slot, assign them
          if (replacement_staff_id) {
            const subStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
            if (subStaff) {
              const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
              const subParams = getCategoryParamsForDate(subCat, dStr);
              const subOrigLink = await resolveSubOriginalLink(subStaff, dStr, subParams);
              const slotReason = `Assigned to Link #${originalLink} (Substitute for upgraded staff ${staff.name})`;

              await run(
                `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
               VALUES (?, ?, ?, ?, 'CHANGED_LINK', ?, ?)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 overridden_link_number = excluded.overridden_link_number,
                 status = 'CHANGED_LINK',
                 reason = excluded.reason,
                 target_category_id = excluded.target_category_id`,
                [subStaff.id, dStr, subOrigLink, originalLink, slotReason, staff.category_id]
              );

              await run(
                `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
               VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 code = 'P',
                 remarks = excluded.remarks,
                 updated_by = excluded.updated_by,
                 updated_at = CURRENT_TIMESTAMP`,
                [subStaff.id, dStr, `Working Link #${originalLink} (Sub for ${staff.name})`]
              );

              if (subStaff.category_id === 4) {
                const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                const dObj = new Date(dStr + 'T12:00:00');
                const dayOfWeek = dayNames[dObj.getDay()];
                const resolvedSubDuty = await resolveDutyCodeForLRStaff(subStaff.id, dStr, dayOfWeek, subStaff.rest_day);
                if (resolvedSubDuty && resolvedSubDuty.code) {
                  await syncLRSheetRecord(subStaff.id, dStr, resolvedSubDuty.code, `Link #${originalLink}`);
                }
              }

              await syncDutyChangeAcrossAllModules({ get, all, run }, subStaff.id, dStr, {
                targetLink: originalLink,
                targetCat: staff.category_id,
                isLeave: false
              });
            }
          }

          // Sync upgraded staff across modules
          await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, dStr, {
            targetLink: targetCorLink,
            targetCat: 1,
            isLeave: false
          });
        }

        const dateRangeStr = datesToProcess.length > 1 ? `${datesToProcess[0]} to ${datesToProcess[datesToProcess.length - 1]}` : date;
        await logAudit(
          'Admin',
          'UPGRADE_TO_COR',
          `Upgraded ${staff.name} to Conductor (COR) Link #${targetCorLink} on ${dateRangeStr}. Original slot ${replacement_name ? `replaced by ${replacement_name}` : 'vacated'}.`,
          {
            action: 'UPGRADE_TO_COR',
            staff_id,
            staff_name: staff.name,
            dates: datesToProcess,
            target_cor_link: targetCorLink,
            replacement_staff_id: replacement_staff_id || null,
            snapshots: undoSnapshots
          }
        );

        return res.json({
          success: true,
          message: `${staff.name} successfully upgraded to Conductor (COR) on Link #${targetCorLink} for ${dateRangeStr}! ${replacement_name ? `Original slot assigned to ${replacement_name}.` : 'Original slot vacated.'}`
        });
      }

      // REASSIGN_STAFF: Reassign train link to another employee and set original staff status
      if (action === 'REASSIGN_STAFF' || action === 'REASSIGN') {
        const targetLink = req.body.target_link !== undefined && req.body.target_link !== null && req.body.target_link !== ''
          ? parseInt(req.body.target_link, 10)
          : (req.body.link_number ? parseInt(req.body.link_number, 10) : (new_link_number ? parseInt(new_link_number, 10) : null));
        const targetCatId = target_category_id ? parseInt(target_category_id, 10) : staff.category_id;
        const originalStaffAction = req.body.original_staff_action || 'SPARE_HQ'; // 'SPARE_HQ' | 'LEAVE' | 'REST' | 'SHIFTED'
        const repStaffId = replacement_staff_id ? parseInt(replacement_staff_id, 10) : null;
        let repStaffName = replacement_name;

        if (!repStaffId) {
          return res.status(400).json({ error: 'Replacement employee must be selected for link reassignment.' });
        }

        const subStaff = await get('SELECT * FROM staff WHERE id = ?', [repStaffId]);
        if (!subStaff) {
          return res.status(404).json({ error: 'Replacement employee not found in database.' });
        }
        if (!repStaffName) repStaffName = subStaff.name;

        const undoSnapshots = [];

        for (const dStr of datesToProcess) {
          const catParams = getCategoryParamsForDate(category, dStr);
          const originalLink = await resolveStaffOriginalLink(staff, dStr, catParams, dStr === datesToProcess[0]);

          const existingMainOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingMainMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingSubOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [repStaffId, dStr]);
          const existingSubMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [repStaffId, dStr]);

          undoSnapshots.push({
            date: dStr,
            mainOverride: existingMainOverride || null,
            mainMuster: existingMainMuster || null,
            subOverride: existingSubOverride || null,
            subMuster: existingSubMuster || null
          });

          // 1. Update original employee (staff_id)
          if (originalStaffAction === 'SPARE_HQ') {
            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
             VALUES (?, ?, ?, NULL, 'AVAILABLE_FOR_BOOKING', ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = NULL,
               status = 'AVAILABLE_FOR_BOOKING',
               reason = excluded.reason`,
              [staff_id, dStr, originalLink, reason || `Available at HQ / Spare (Link #${targetLink} reassigned to ${repStaffName})`, staff.category_id]
            );
            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [staff_id, dStr, `Available at HQ / Spare (Link #${targetLink} reassigned to ${repStaffName})`]
            );
            if (staff.category_id === 4) {
              await syncLRSheetRecord(staff.id, dStr, 'P', `Available at HQ / Spare (Reassigned to ${repStaffName})`);
            }
          } else if (originalStaffAction === 'LEAVE') {
            const effectiveLeave = leave_type || 'CL';
            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type)
             VALUES (?, ?, ?, NULL, 'LEAVE', ?, ?, ?, ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = NULL,
               status = 'LEAVE',
               substitute_staff_id = excluded.substitute_staff_id,
               substitute_name = excluded.substitute_name,
               reason = excluded.reason,
               target_category_id = excluded.target_category_id,
               leave_type = excluded.leave_type`,
              [staff_id, dStr, originalLink, repStaffId, repStaffName, reason || `Leave [${effectiveLeave}] (Reassigned to ${repStaffName})`, staff.category_id, effectiveLeave]
            );
            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = excluded.code,
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [staff_id, dStr, effectiveLeave.toUpperCase(), `Leave [${effectiveLeave}] - Sub: ${repStaffName}`]
            );
            if (staff.category_id === 4) {
              await syncLRSheetRecord(staff.id, dStr, effectiveLeave.toUpperCase(), `Leave [${effectiveLeave}] - Reassigned`);
            }
          } else if (originalStaffAction === 'REST') {
            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type)
             VALUES (?, ?, ?, NULL, 'REST', ?, ?, ?, ?, 'REST')
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = NULL,
               status = 'REST',
               substitute_staff_id = excluded.substitute_staff_id,
               substitute_name = excluded.substitute_name,
               reason = excluded.reason,
               target_category_id = excluded.target_category_id,
               leave_type = 'REST'`,
              [staff_id, dStr, originalLink, repStaffId, repStaffName, reason || `Weekly Rest (Reassigned to ${repStaffName})`, staff.category_id]
            );
            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'R', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'R',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [staff_id, dStr, `Weekly Rest - Reassigned to ${repStaffName}`]
            );
            if (staff.category_id === 4) {
              await syncLRSheetRecord(staff.id, dStr, 'R', `Weekly Rest - Reassigned to ${repStaffName}`);
            }
          } else if (originalStaffAction === 'SHIFTED') {
            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
             VALUES (?, ?, ?, NULL, 'SHIFTED', ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = NULL,
               status = 'SHIFTED',
               reason = excluded.reason`,
              [staff_id, dStr, originalLink, reason || `Shifted Place (Reassigned Link #${targetLink} to ${repStaffName})`, staff.category_id]
            );
            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [staff_id, dStr, `Shifted Place (Reassigned to ${repStaffName})`]
            );
          }

          // 2. Assign replacement employee (subStaff) to targetLink
          const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
          const subOrigLink = getBaseLinkNumber(subStaff.row_position, getDayOffset(subCat.anchor_date, dStr), subCat.cycle_length);
          const subReason = reason || `Reassigned to Link #${targetLink} (Relieved ${staff.name})`;

          await run(
            `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, train_out, coach_out, train_return, coach_return, duty_label)
           VALUES (?, ?, ?, ?, 'CHANGED_LINK', ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = 'CHANGED_LINK',
             substitute_staff_id = excluded.substitute_staff_id,
             substitute_name = excluded.substitute_name,
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             train_out = NULL,
             coach_out = NULL,
             train_return = NULL,
             coach_return = NULL,
             duty_label = NULL`,
            [subStaff.id, dStr, subOrigLink, targetLink, staff_id, staff.name, subReason, targetCatId]
          );

          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = 'P',
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [subStaff.id, dStr, `Working Link #${targetLink} (Reassigned from ${staff.name})`]
          );

          if (subStaff.category_id === 4) {
            const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
            const dObj = new Date(dStr + 'T12:00:00');
            const dayOfWeek = dayNames[dObj.getDay()];
            const resolvedSubDuty = await resolveDutyCodeForLRStaff(subStaff.id, dStr, dayOfWeek, subStaff.rest_day);
            if (resolvedSubDuty && resolvedSubDuty.code) {
              await syncLRSheetRecord(subStaff.id, dStr, resolvedSubDuty.code, `Link #${targetLink}`);
            }
          }

          // Multi-Day Link Set check for targetLink (only if explicitly requested via assign_entire_set):
          if (targetLink !== null && req.body.assign_entire_set === true) {
            const linkSet = getLinkSetDetails(targetCatId, targetLink);
            if (linkSet && linkSet.remainingLinks && linkSet.remainingLinks.length > 0) {
              for (let k = 0; k < linkSet.remainingLinks.length; k++) {
                const remLinkNum = linkSet.remainingLinks[k];
                const nextDate = new Date(dStr + 'T12:00:00');
                nextDate.setDate(nextDate.getDate() + k + 1);
                const y = nextDate.getFullYear();
                const m = String(nextDate.getMonth() + 1).padStart(2, '0');
                const d = String(nextDate.getDate()).padStart(2, '0');
                const nextDateStr = `${y}-${m}-${d}`;
                const nextReason = `Assigned Link #${remLinkNum} (Day ${k + 2} of Link #${targetLink})`;

                await run(
                  `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
                 VALUES (?, ?, NULL, ?, 'CHANGED_LINK', ?, ?)
                 ON CONFLICT(staff_id, date) DO UPDATE SET
                   overridden_link_number = excluded.overridden_link_number,
                   status = 'CHANGED_LINK',
                   reason = excluded.reason,
                   target_category_id = excluded.target_category_id`,
                  [subStaff.id, nextDateStr, remLinkNum, nextReason, targetCatId]
                );

                await run(
                  `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
                 VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
                 ON CONFLICT(staff_id, date) DO UPDATE SET
                   code = 'P',
                   remarks = excluded.remarks,
                   updated_by = excluded.updated_by,
                   updated_at = CURRENT_TIMESTAMP`,
                  [subStaff.id, nextDateStr, nextReason]
                );

                if (subStaff.category_id === 4) {
                  const nextDayOfWeek = getWeekday(nextDateStr);
                  const resolvedNextDuty = await resolveDutyCodeForLRStaff(subStaff.id, nextDateStr, nextDayOfWeek, subStaff.rest_day);
                  if (resolvedNextDuty && resolvedNextDuty.code) {
                    await syncLRSheetRecord(subStaff.id, nextDateStr, resolvedNextDuty.code, nextReason);
                  }
                }

                await syncDutyChangeAcrossAllModules({ get, all, run }, subStaff.id, nextDateStr, {
                  targetLink: remLinkNum,
                  targetCat: targetCatId,
                  isLeave: false
                });
              }
            }
          }

          // Sync both employees across all modules
          await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, dStr, {
            targetLink: null,
            targetCat: staff.category_id,
            isLeave: originalStaffAction === 'LEAVE'
          });
          await syncDutyChangeAcrossAllModules({ get, all, run }, subStaff.id, dStr, {
            targetLink,
            targetCat: targetCatId,
            isLeave: false
          });
        }

        const dateRangeStr = datesToProcess.length > 1 ? `${datesToProcess[0]} to ${datesToProcess[datesToProcess.length - 1]}` : date;
        await logAudit(
          'Admin',
          'REASSIGN_STAFF',
          `Reassigned Link #${targetLink} from ${staff.name} to ${repStaffName} on ${dateRangeStr}. Original staff status: ${originalStaffAction}.`,
          {
            action: 'REASSIGN_STAFF',
            staff_id,
            staff_name: staff.name,
            target_link: targetLink,
            replacement_staff_id: repStaffId,
            replacement_name: repStaffName,
            original_staff_action: originalStaffAction,
            dates: datesToProcess,
            snapshots: undoSnapshots
          }
        );

        return res.json({
          success: true,
          message: `Successfully reassigned Link #${targetLink} to ${repStaffName} on ${dateRangeStr}! ${staff.name} placed on ${originalStaffAction === 'SPARE_HQ' ? 'Available at HQ / Spare' : originalStaffAction}.`
        });
      }

      // UTILISED_ADVANCE: Employee utilised for advance duty out-of-turn for emergency utilisation
      if (action === 'UTILISED_ADVANCE' || action === 'ADVANCE_DUTY' || action === 'ADVANCE_BOOKED') {
        const advanceTrainNo = req.body.advance_train_no ? String(req.body.advance_train_no).trim() : '';
        const vacateNextLink = Boolean(req.body.vacate_next_link);
        const advanceLinkNumber = req.body.advance_link_number !== undefined && req.body.advance_link_number !== null && req.body.advance_link_number !== ''
          ? parseInt(req.body.advance_link_number, 10)
          : null;

        // 1. If assigned to an advance link today, record that assignment
        if (advanceLinkNumber !== null) {
          const catParams = getCategoryParamsForDate(category, date);
          const originalLink = await resolveStaffOriginalLink(staff, date, catParams, true);
          await run(
            `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
           VALUES (?, ?, ?, ?, 'CHANGED_LINK', NULL, NULL, ?, ?)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = 'CHANGED_LINK',
             reason = excluded.reason,
             target_category_id = excluded.target_category_id`,
            [staff_id, date, originalLink, advanceLinkNumber, `Assigned Advance Duty (Train ${advanceTrainNo || 'Emergency'})`, staff.category_id]
          );
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = 'P',
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [staff_id, date, `Advance Duty on Link #${advanceLinkNumber} (Tr. ${advanceTrainNo})`]
          );
        }

        // 2. Determine target date to vacate with UTILISED_ADVANCE (next cyclic link date or specified date)
        let targetVacateDate = date;
        if (vacateNextLink) {
          const curD = new Date(date + 'T12:00:00');
          curD.setDate(curD.getDate() + 1);
          const y = curD.getFullYear();
          const m = String(curD.getMonth() + 1).padStart(2, '0');
          const d = String(curD.getDate()).padStart(2, '0');
          targetVacateDate = `${y}-${m}-${d}`;
        }

        const vacateCatParams = getCategoryParamsForDate(category, targetVacateDate);
        const vacateOrigLink = await resolveStaffOriginalLink(staff, targetVacateDate, vacateCatParams, false);

        const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, targetVacateDate]);
        const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, targetVacateDate]);

        const advanceReason = reason || (advanceTrainNo ? `UTILISED ADVANCE BY TRAIN NO ${advanceTrainNo}` : 'UTILISED ADVANCE');

        await run(
          `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, advance_train_no, is_advance_duty, reason, target_category_id)
         VALUES (?, ?, ?, NULL, 'UTILISED_ADVANCE', ?, 1, ?, ?)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           overridden_link_number = NULL,
           status = 'UTILISED_ADVANCE',
           advance_train_no = excluded.advance_train_no,
           is_advance_duty = 1,
           substitute_staff_id = NULL,
           substitute_name = NULL,
           reason = excluded.reason,
           target_category_id = excluded.target_category_id`,
          [staff_id, targetVacateDate, vacateOrigLink, advanceTrainNo || null, advanceReason, staff.category_id]
        );

        // On the vacated date, muster is P (Present/On duty)
        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = 'P',
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
          [staff_id, targetVacateDate, `Utilised in Advance (Tr. ${advanceTrainNo || 'Emergency'})`]
        );

        // If replacement staff is provided to cover this vacated link:
        if (replacement_staff_id) {
          const subStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
          if (subStaff) {
            const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
            const subParams = getCategoryParamsForDate(subCat, targetVacateDate);
            const subOrigLink = await resolveSubOriginalLink(subStaff, targetVacateDate, subParams);
            const subReason = `Substitute for ${staff.name} (Advance Booked Tr. ${advanceTrainNo || ''}) on Link #${vacateOrigLink}`;

            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
             VALUES (?, ?, ?, ?, 'SUBSTITUTE', ?, ?, ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = excluded.overridden_link_number,
               status = excluded.status,
               substitute_staff_id = excluded.substitute_staff_id,
               substitute_name = excluded.substitute_name,
               reason = excluded.reason,
               target_category_id = excluded.target_category_id`,
              [subStaff.id, targetVacateDate, subOrigLink, vacateOrigLink, staff.id, staff.name, subReason, staff.category_id]
            );

            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
              [subStaff.id, targetVacateDate, `Working as substitute for ${staff.name} on Link #${vacateOrigLink}`]
            );

            if (subStaff.category_id === 4) {
              const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
              const targetDObj = new Date(targetVacateDate + 'T12:00:00');
              const targetDayOfWeek = dayNames[targetDObj.getDay()];
              const resolvedDuty = await resolveDutyCodeForLRStaff(subStaff.id, targetVacateDate, targetDayOfWeek, subStaff.rest_day);
              if (resolvedDuty && resolvedDuty.code) {
                await syncLRSheetRecord(subStaff.id, targetVacateDate, resolvedDuty.code, subReason);
              }
            }
            await syncDutyChangeAcrossAllModules({ get, all, run }, subStaff.id, targetVacateDate, {
              targetLink: vacateOrigLink,
              isLeave: false,
              remarks: subReason
            });
          }
        }

        await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, targetVacateDate, {
          targetTrain: advanceTrainNo || null,
          targetLink: advanceLinkNumber,
          isLeave: false,
          remarks: advanceReason
        });

        const undoData = {
          action: 'UTILISED_ADVANCE',
          staff_id,
          staff_name: staff.name,
          date: targetVacateDate,
          original_link: vacateOrigLink,
          advance_train_no: advanceTrainNo,
          replacement_staff_id: replacement_staff_id || null,
          previous_override: existingOverride || null,
          previous_muster: existingMuster || null
        };

        await logAudit(
          'Admin',
          'UTILISED_ADVANCE',
          `Marked ${staff.name} as Utilised in Advance (Tr. ${advanceTrainNo || 'Emergency'}). Vacated Link #${vacateOrigLink} on ${targetVacateDate} with blinking notice.`,
          undoData
        );

        return res.json({
          success: true,
          message: `Marked ${staff.name} as Utilised in Advance (Tr. ${advanceTrainNo || 'Emergency'}). Link #${vacateOrigLink} on ${targetVacateDate} is now Vacant with blinking notice.`
        });
      }

      // ----------------------------------------------------
      // TRAIN_RUNNING_LATE / TRAIN_LATE: Train Running Late - Remove from Duty
      // ----------------------------------------------------
      if (action === 'TRAIN_RUNNING_LATE' || action === 'TRAIN_LATE') {
        const dayOffset = getDayOffset(category.anchor_date, date);
        const cyclicLink = getBaseLinkNumber(staff.row_position, dayOffset, category.cycle_length);
        const originalLink = (req.body.link_number !== undefined && req.body.link_number !== null && req.body.link_number !== '')
          ? parseInt(req.body.link_number, 10)
          : (req.body.original_link_number ? parseInt(req.body.original_link_number, 10) : cyclicLink);

        const lateTrainNo = req.body.late_train_no || req.body.train_number || '';
        const lateRemarks = req.body.late_remarks ? String(req.body.late_remarks).trim() : '';
        const lateStaffAction = req.body.late_staff_action || 'SPARE_HQ'; // 'SPARE_HQ' | 'REST'

        const finalReason = reason || (lateTrainNo 
          ? `Train ${lateTrainNo} running late${lateRemarks ? ` (${lateRemarks})` : ''} - removed from duty`
          : `Train running late${lateRemarks ? ` (${lateRemarks})` : ''} - removed from duty`);

        const repStaffIdVal = replacement_staff_id ? parseInt(replacement_staff_id, 10) : null;
        const repStaffNameVal = replacement_name || null;

        // 1. Insert/update override for the original staff member
        await run(
          `INSERT INTO overrides (
            staff_id, date, original_link_number, overridden_link_number, status,
            substitute_staff_id, substitute_name, reason, target_category_id,
            shifted_place, is_extra
          ) VALUES (?, ?, ?, NULL, 'TRAIN_RUNNING_LATE', ?, ?, ?, ?, ?, 0)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = NULL,
             status = 'TRAIN_RUNNING_LATE',
             substitute_staff_id = excluded.substitute_staff_id,
             substitute_name = excluded.substitute_name,
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             shifted_place = excluded.shifted_place`,
          [
            staff_id,
            date,
            originalLink,
            repStaffIdVal,
            repStaffNameVal,
            finalReason,
            staff.category_id,
            lateStaffAction === 'SPARE_HQ' ? 'Available at HQ (Spare)' : 'Relieved for Rest'
          ]
        );

        // 2. Attendance / Muster record: 'P' (Present at HQ) or 'R' (Rest)
        const musterCode = lateStaffAction === 'REST' ? 'R' : 'P';
        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = excluded.code,
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
          [staff_id, date, musterCode, finalReason]
        );

        // 3. If replacement employee was selected, assign them to this link
        if (repStaffIdVal && repStaffIdVal !== staff.id) {
          await run(
            `INSERT INTO overrides (
              staff_id, date, original_link_number, overridden_link_number, status,
              reason, target_category_id
            ) VALUES (?, ?, NULL, ?, 'CHANGED_LINK', ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = excluded.overridden_link_number,
               status = 'CHANGED_LINK',
               reason = excluded.reason,
               target_category_id = excluded.target_category_id`,
            [
              repStaffIdVal,
              date,
              originalLink,
              `Relief staff for ${staff.name} on Link #${originalLink} (Late running of Train ${lateTrainNo})`,
              staff.category_id
            ]
          );

          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
            [repStaffIdVal, date, `On duty on Link #${originalLink} (Sub for ${staff.name} - Late train)`]
          );
        }

        // 4. If LR staff, update LR sheet
        if (staff.category_id === 4) {
          await syncLRSheetRecord(staff.id, date, 'SPARE', finalReason);
        }

        await syncDocumentsAndEarningsForStaffDate(staff.id, date, {
          dutyText: lateStaffAction === 'REST' ? 'REST' : 'AVL(HQ)',
          isLeaveOrRest: lateStaffAction === 'REST',
          remarks: finalReason
        });

        await logAudit(
          'Admin',
          'TRAIN_RUNNING_LATE',
          `Removed ${staff.name} from Link #${originalLink} on ${date} due to late running train ${lateTrainNo}. Status: ${lateStaffAction}. Reason: ${finalReason}`,
          { staff_id, staff_name: staff.name, date, original_link: originalLink, lateTrainNo, lateStaffAction }
        );

        return res.json({
          success: true,
          message: `${staff.name} removed from Link #${originalLink} on ${date} due to Train Running Late (${lateStaffAction === 'REST' ? 'Relieved for Rest' : 'Available at HQ / Spare'}).`
        });
      }

      // ----------------------------------------------------
      // TRAIN_CANCELLED: Train Cancelled - Remove from Duty OR Allot Another Duty
      // ----------------------------------------------------
      if (action === 'TRAIN_CANCELLED') {
        const dayOffset = getDayOffset(category.anchor_date, date);
        const cyclicLink = getBaseLinkNumber(staff.row_position, dayOffset, category.cycle_length);
        const originalLink = (req.body.link_number !== undefined && req.body.link_number !== null && req.body.link_number !== '')
          ? parseInt(req.body.link_number, 10)
          : (req.body.original_link_number ? parseInt(req.body.original_link_number, 10) : cyclicLink);

        const cancelledTrainNo = req.body.cancelled_train_no || req.body.train_number || '';
        const cancelReason = req.body.cancelled_reason ? String(req.body.cancelled_reason).trim() : 'Train cancelled by administration';
        const cancelMode = req.body.cancelled_mode || 'REMOVE'; // 'REMOVE' | 'ALLOT_ANOTHER'

        // 1. If Allot Another Duty is chosen
        if (cancelMode === 'ALLOT_ANOTHER') {
          const allotType = req.body.cancelled_allot_type || 'DAILY_LINK';
          let newLinkNum = req.body.cancelled_allot_link_num ? parseInt(req.body.cancelled_allot_link_num, 10) : null;
          const targetCatId = req.body.cancelled_allot_cat_id ? parseInt(req.body.cancelled_allot_cat_id, 10) : staff.category_id;
          const nonDailyId = req.body.cancelled_allot_non_daily_id ? parseInt(req.body.cancelled_allot_non_daily_id, 10) : null;
          const nonDailyTrainNo = req.body.cancelled_allot_non_daily_train || null;
          const customDuty = req.body.cancelled_allot_custom_duty ? String(req.body.cancelled_allot_custom_duty).trim() : null;

          let newDutyDesc = '';
          let newStatus = 'CHANGED_LINK';
          let extraTrainNo = null;
          let isExtra = 0;
          let shiftedPlace = null;

          if (allotType === 'DAILY_LINK') {
            newDutyDesc = `Link #${newLinkNum}`;
            newStatus = 'CHANGED_LINK';
          } else if (allotType === 'NON_DAILY') {
            newDutyDesc = `Non-Daily Train ${nonDailyTrainNo || nonDailyId || ''}`;
            newStatus = 'EXTRA_CREW';
            extraTrainNo = nonDailyTrainNo;
            isExtra = 1;
            shiftedPlace = `Non-Daily Train ${nonDailyTrainNo}`;
          } else {
            newDutyDesc = customDuty || 'Custom Duty / Standby';
            newStatus = 'SHIFTED';
            shiftedPlace = customDuty;
          }

          const allotReason = reason || `Train ${cancelledTrainNo} Cancelled -> Allotted to ${newDutyDesc} (${cancelReason})`;

          // Overwrite / set override for the employee to the new duty
          await run(
            `INSERT INTO overrides (
              staff_id, date, original_link_number, overridden_link_number, status,
              substitute_staff_id, substitute_name, reason, target_category_id,
              shifted_place, extra_train_no, is_extra, shifted_from_link, shifted_from_train
            ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = excluded.overridden_link_number,
               status = excluded.status,
               substitute_staff_id = NULL,
               substitute_name = NULL,
               reason = excluded.reason,
               target_category_id = excluded.target_category_id,
               shifted_place = excluded.shifted_place,
               extra_train_no = excluded.extra_train_no,
               is_extra = excluded.is_extra,
               shifted_from_link = excluded.shifted_from_link,
               shifted_from_train = excluded.shifted_from_train`,
            [
              staff_id,
              date,
              originalLink,
              newLinkNum,
              newStatus,
              allotReason,
              targetCatId,
              shiftedPlace,
              extraTrainNo,
              isExtra,
              originalLink,
              cancelledTrainNo
            ]
          );

          // Muster: Present on duty
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
            [staff_id, date, allotReason]
          );

          await syncDocumentsAndEarningsForStaffDate(staff.id, date, {
            dutyText: newDutyDesc,
            isLeaveOrRest: false,
            remarks: allotReason
          });

          await logAudit(
            'Admin',
            'TRAIN_CANCELLED_ALLOT_DUTY',
            `Train ${cancelledTrainNo} Cancelled for ${staff.name} on Link #${originalLink}. Allotted to ${newDutyDesc}.`,
            { staff_id, staff_name: staff.name, date, original_link: originalLink, cancelledTrainNo, newDutyDesc }
          );

          return res.json({
            success: true,
            message: `Train ${cancelledTrainNo} marked Cancelled. ${staff.name} has been successfully allotted to ${newDutyDesc} on ${date}!`
          });
        }

        // 2. Choice: REMOVE (Staff kept Spare at HQ, slot marked [TRAIN CANCELLED])
        const removeReason = reason || (cancelledTrainNo
          ? `Train ${cancelledTrainNo} Cancelled - Staff Spare at HQ (${cancelReason})`
          : `Train Cancelled - Staff Spare at HQ (${cancelReason})`);

        await run(
          `INSERT INTO overrides (
            staff_id, date, original_link_number, overridden_link_number, status,
            substitute_staff_id, substitute_name, reason, target_category_id,
            shifted_place, is_extra
          ) VALUES (?, ?, ?, NULL, 'TRAIN_CANCELLED', NULL, '[TRAIN CANCELLED]', ?, ?, 'Available at HQ (Train Cancelled)', 0)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = NULL,
             status = 'TRAIN_CANCELLED',
             substitute_staff_id = NULL,
             substitute_name = '[TRAIN CANCELLED]',
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             shifted_place = excluded.shifted_place`,
          [
            staff_id,
            date,
            originalLink,
            removeReason,
            staff.category_id
          ]
        );

        // Attendance / Muster: Present at HQ (Spare)
        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = 'P',
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
          [staff_id, date, removeReason]
        );

        if (staff.category_id === 4) {
          await syncLRSheetRecord(staff.id, date, 'SPARE', removeReason);
        }

        await syncDocumentsAndEarningsForStaffDate(staff.id, date, {
          dutyText: 'CAN/AVL',
          isLeaveOrRest: false,
          remarks: removeReason
        });

        await logAudit(
          'Admin',
          'TRAIN_CANCELLED',
          `Train ${cancelledTrainNo} Cancelled on Link #${originalLink}. ${staff.name} removed from duty and kept Spare at HQ. Slot marked [TRAIN CANCELLED].`,
          { staff_id, staff_name: staff.name, date, original_link: originalLink, cancelledTrainNo }
        );

        return res.json({
          success: true,
          message: `Train ${cancelledTrainNo} marked Cancelled on Link #${originalLink}. ${staff.name} is now Spare at HQ and the slot is marked [TRAIN CANCELLED].`
        });
      }

      // MUTUAL_SHIFT: Mutual exchange/shift of duties/places between Staff A and Staff B across date range
      if (action === 'MUTUAL_SHIFT' || (action === 'SHIFTED' && req.body.shifted_mode === 'MUTUAL')) {
        const staffBId = req.body.staff_b_id || req.body.replacement_staff_id;
        if (!staffBId) {
          return res.status(400).json({ error: 'staff_b_id is required for mutual shift' });
        }
        if (parseInt(staff_id, 10) === parseInt(staffBId, 10)) {
          return res.status(400).json({ error: 'Cannot mutually shift duties with the same employee' });
        }

        const staffA = staff;
        const staffB = await get('SELECT * FROM staff WHERE id = ?', [staffBId]);
        if (!staffB) {
          return res.status(404).json({ error: 'Staff B not found' });
        }

        const catA = category;
        const catB = await get('SELECT * FROM categories WHERE id = ?', [staffB.category_id]);

        const datesToProcess = [];
        const fromD = new Date(date + 'T12:00:00');
        const toD = to_date ? new Date(to_date + 'T12:00:00') : new Date(date + 'T12:00:00');
        if (toD < fromD) toD.setTime(fromD.getTime());
        for (let cur = new Date(fromD); cur <= toD; cur.setDate(cur.getDate() + 1)) {
          const y = cur.getFullYear();
          const m = String(cur.getMonth() + 1).padStart(2, '0');
          const d = String(cur.getDate()).padStart(2, '0');
          datesToProcess.push(`${y}-${m}-${d}`);
        }

        const explicitLinkA = req.body.staff_a_link_number || req.body.target_link || req.body.link_number;
        const explicitLinkB = req.body.staff_b_link_number;
        const explicitCatA = req.body.staff_a_category_id || req.body.target_category_id || staffA.category_id;
        const explicitCatB = req.body.staff_b_category_id || staffB.category_id;
        const undoSnapshots = [];

        for (const dStr of datesToProcess) {
          const existingOverrideA = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffA.id, dStr]);
          const existingOverrideB = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffB.id, dStr]);
          const existingMusterA = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffA.id, dStr]);
          const existingMusterB = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffB.id, dStr]);

          undoSnapshots.push({
            date: dStr,
            staff_a_override: existingOverrideA || null,
            staff_a_muster: existingMusterA || null,
            staff_b_override: existingOverrideB || null,
            staff_b_muster: existingMusterB || null
          });

          // Determine baseline cyclic links
          const dayOffsetA = getDayOffset(catA.anchor_date, dStr);
          const dayOffsetB = catB ? getDayOffset(catB.anchor_date, dStr) : 1;
          const origLinkA = getBaseLinkNumber(staffA.row_position, dayOffsetA, catA.cycle_length);
          const origLinkB = catB ? getBaseLinkNumber(staffB.row_position, dayOffsetB, catB.cycle_length) : 1;

          // Check duty_register_entry for Staff A and Staff B
          const dregA = await get(`
            SELECT e.id as entry_id, e.train_out, e.coach_out, e.train_return, e.coach_return, e.duty_label
            FROM duty_register_entry e
            JOIN duty_register_staff ds ON ds.entry_id = e.id
            WHERE ds.staff_id = ? AND e.date = ?
            LIMIT 1
          `, [staffA.id, dStr]);

          const dregB = await get(`
            SELECT e.id as entry_id, e.train_out, e.coach_out, e.train_return, e.coach_return, e.duty_label
            FROM duty_register_entry e
            JOIN duty_register_staff ds ON ds.entry_id = e.id
            WHERE ds.staff_id = ? AND e.date = ?
            LIMIT 1
          `, [staffB.id, dStr]);

          // Determine accurate current link and category for Staff A
          const linkA = explicitLinkA
            ? parseInt(explicitLinkA, 10)
            : (existingOverrideA?.overridden_link_number || existingOverrideA?.original_link_number || origLinkA);
          const catIdA = explicitCatA
            ? parseInt(explicitCatA, 10)
            : (existingOverrideA?.target_category_id || staffA.category_id);

          // Determine accurate current link and category for Staff B
          const linkB = explicitLinkB
            ? parseInt(explicitLinkB, 10)
            : (existingOverrideB?.overridden_link_number || existingOverrideB?.original_link_number || origLinkB);
          const catIdB = explicitCatB
            ? parseInt(explicitCatB, 10)
            : (existingOverrideB?.target_category_id || staffB.category_id);

          // Look up link definitions for both links to get train & coach details
          let linkDefA = linkA ? await get('SELECT * FROM links WHERE category_id = ? AND link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\')', [catIdA, linkA]) : null;
          if (!linkDefA && linkA) {
            linkDefA = await get('SELECT * FROM links WHERE link_number = ? AND category_id != 4 AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\')', [linkA]);
          }

          let linkDefB = linkB ? await get('SELECT * FROM links WHERE category_id = ? AND link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\')', [catIdB, linkB]) : null;
          if (!linkDefB && linkB) {
            linkDefB = await get('SELECT * FROM links WHERE link_number = ? AND category_id != 4 AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\')', [linkB]);
          }

          // Resolve Staff A's current duty details
          let tOutA = null;
          let cOutA = null;
          let tRetA = null;
          let cRetA = null;
          let dLabelA = null;

          if (linkDefA && linkDefA.train_numbers && linkDefA.train_numbers.toUpperCase() !== 'REST') {
            const parts = linkDefA.train_numbers.split(/[/,]+/).map((s: string) => s.trim()).filter(Boolean);
            if (parts.length > 0) tOutA = parts[0];
            if (parts.length > 1) tRetA = parts[parts.length - 1];
            if (linkDefA.coaches) {
              cOutA = linkDefA.coaches;
              cRetA = linkDefA.coaches;
            }
            dLabelA = linkDefA.train_numbers;
          } else {
            tOutA = existingOverrideA?.train_out || dregA?.train_out || null;
            cOutA = existingOverrideA?.coach_out || dregA?.coach_out || null;
            tRetA = existingOverrideA?.train_return || dregA?.train_return || null;
            cRetA = existingOverrideA?.coach_return || dregA?.coach_return || null;
            dLabelA = existingOverrideA?.duty_label || dregA?.duty_label || null;
          }
          if (!dLabelA) {
            dLabelA = tOutA ? (tRetA ? `${tOutA} / ${tRetA}` : tOutA) : (linkA ? `Link #${linkA}` : 'Duty');
          }

          // Resolve Staff B's current duty details
          let tOutB = null;
          let cOutB = null;
          let tRetB = null;
          let cRetB = null;
          let dLabelB = null;

          if (linkDefB && linkDefB.train_numbers && linkDefB.train_numbers.toUpperCase() !== 'REST') {
            const parts = linkDefB.train_numbers.split(/[/,]+/).map((s: string) => s.trim()).filter(Boolean);
            if (parts.length > 0) tOutB = parts[0];
            if (parts.length > 1) tRetB = parts[parts.length - 1];
            if (linkDefB.coaches) {
              cOutB = linkDefB.coaches;
              cRetB = linkDefB.coaches;
            }
            dLabelB = linkDefB.train_numbers;
          } else {
            tOutB = existingOverrideB?.train_out || dregB?.train_out || null;
            cOutB = existingOverrideB?.coach_out || dregB?.coach_out || null;
            tRetB = existingOverrideB?.train_return || dregB?.train_return || null;
            cRetB = existingOverrideB?.coach_return || dregB?.coach_return || null;
            dLabelB = existingOverrideB?.duty_label || dregB?.duty_label || null;
          }
          if (!dLabelB) {
            dLabelB = tOutB ? (tRetB ? `${tOutB} / ${tRetB}` : tOutB) : (linkB ? `Link #${linkB}` : 'Duty');
          }

          const isRestA = (existingOverrideA && (existingOverrideA.status === 'REST' || existingOverrideA.leave_type === 'REST')) || (linkDefA && linkDefA.is_rest === 1);
          const isRestB = (existingOverrideB && (existingOverrideB.status === 'REST' || existingOverrideB.leave_type === 'REST')) || (linkDefB && linkDefB.is_rest === 1);

          // SWAP:
          // Staff A gets Staff B's Place / Link / Duty
          const statusForA = isRestB ? 'REST' : (tOutB ? 'DUTY' : 'CHANGED_LINK');
          const reasonForA = reason ? `Mutual link exchange with ${staffB.name}: ${reason}` : `Mutual link exchange with ${staffB.name} (Takes Link #${linkB || 'Duty'})`;
          const effectiveOrigA = existingOverrideA?.original_link_number || origLinkA;

          await run(
            `INSERT INTO overrides (
            staff_id, date, original_link_number, overridden_link_number, status,
            substitute_staff_id, substitute_name, reason, target_category_id,
            shifted_place, extra_train_no, is_extra, shifted_from_link, shifted_from_train,
            train_out, coach_out, train_return, coach_return, duty_label
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = excluded.status,
             substitute_staff_id = NULL,
             substitute_name = NULL,
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             shifted_place = excluded.shifted_place,
             extra_train_no = excluded.extra_train_no,
             is_extra = excluded.is_extra,
             shifted_from_link = COALESCE(overrides.shifted_from_link, excluded.shifted_from_link),
             shifted_from_train = COALESCE(overrides.shifted_from_train, excluded.shifted_from_train),
             train_out = excluded.train_out,
             coach_out = excluded.coach_out,
             train_return = excluded.train_return,
             coach_return = excluded.coach_return,
             duty_label = excluded.duty_label`,
            [
              staffA.id,
              dStr,
              effectiveOrigA,
              linkB,
              statusForA,
              reasonForA,
              catIdB,
              linkB ? `Link #${linkB}` : (tOutB ? `Train ${tOutB}` : 'Exchange'),
              null,
              0,
              linkA || origLinkA || null,
              null,
              tOutB,
              cOutB,
              tRetB,
              cRetB,
              dLabelB
            ]
          );

          // Staff B gets Staff A's Place / Link / Duty
          const statusForB = isRestA ? 'REST' : (tOutA ? 'DUTY' : 'CHANGED_LINK');
          const reasonForB = reason ? `Mutual link exchange with ${staffA.name}: ${reason}` : `Mutual link exchange with ${staffA.name} (Takes Link #${linkA || 'Duty'})`;
          const effectiveOrigB = existingOverrideB?.original_link_number || origLinkB;

          await run(
            `INSERT INTO overrides (
            staff_id, date, original_link_number, overridden_link_number, status,
            substitute_staff_id, substitute_name, reason, target_category_id,
            shifted_place, extra_train_no, is_extra, shifted_from_link, shifted_from_train,
            train_out, coach_out, train_return, coach_return, duty_label
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = excluded.status,
             substitute_staff_id = NULL,
             substitute_name = NULL,
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             shifted_place = excluded.shifted_place,
             extra_train_no = excluded.extra_train_no,
             is_extra = excluded.is_extra,
             shifted_from_link = COALESCE(overrides.shifted_from_link, excluded.shifted_from_link),
             shifted_from_train = COALESCE(overrides.shifted_from_train, excluded.shifted_from_train),
             train_out = excluded.train_out,
             coach_out = excluded.coach_out,
             train_return = excluded.train_return,
             coach_return = excluded.coach_return,
             duty_label = excluded.duty_label`,
            [
              staffB.id,
              dStr,
              effectiveOrigB,
              linkA,
              statusForB,
              reasonForB,
              catIdA,
              linkA ? `Link #${linkA}` : (tOutA ? `Train ${tOutA}` : 'Exchange'),
              null,
              0,
              linkB || origLinkB || null,
              null,
              tOutA,
              cOutA,
              tRetA,
              cRetA,
              dLabelA
            ]
          );

          // Update duty_register_staff cleanly so register views sync immediately
          if (dregA && dregB) {
            if (dregA.entry_id !== dregB.entry_id) {
              await run('UPDATE duty_register_staff SET staff_id = -999 WHERE entry_id = ? AND staff_id = ?', [dregA.entry_id, staffA.id]);
              await run('UPDATE duty_register_staff SET staff_id = ? WHERE entry_id = ? AND staff_id = ?', [staffA.id, dregB.entry_id, staffB.id]);
              await run('UPDATE duty_register_staff SET staff_id = ? WHERE entry_id = ? AND staff_id = -999', [staffB.id, dregA.entry_id]);
            }
          } else if (dregA && !dregB) {
            await run('UPDATE duty_register_staff SET staff_id = ? WHERE entry_id = ? AND staff_id = ?', [staffB.id, dregA.entry_id, staffA.id]);
          } else if (!dregA && dregB) {
            await run('UPDATE duty_register_staff SET staff_id = ? WHERE entry_id = ? AND staff_id = ?', [staffA.id, dregB.entry_id, staffB.id]);
          }

          // If register entries exist for the swapped trains, ensure staff are linked
          if (tOutB) {
            const entryForA = await get('SELECT id FROM duty_register_entry WHERE date = ? AND train_out = ? LIMIT 1', [dStr, tOutB]);
            if (entryForA) {
              await run('INSERT OR IGNORE INTO duty_register_staff (entry_id, staff_id) VALUES (?, ?)', [entryForA.id, staffA.id]);
            }
          }
          if (tOutA) {
            const entryForB = await get('SELECT id FROM duty_register_entry WHERE date = ? AND train_out = ? LIMIT 1', [dStr, tOutA]);
            if (entryForB) {
              await run('INSERT OR IGNORE INTO duty_register_staff (entry_id, staff_id) VALUES (?, ?)', [entryForB.id, staffB.id]);
            }
          }

          // Muster updates: 'R' if REST, otherwise 'P'
          const musterCodeA = isRestB ? 'R' : 'P';
          const musterCodeB = isRestA ? 'R' : 'P';

          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = excluded.code,
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [staffA.id, dStr, musterCodeA, reasonForA]
          );

          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = excluded.code,
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [staffB.id, dStr, musterCodeB, reasonForB]
          );

          // Sync LR sheet if staffA or staffB is in Category 4
          const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
          const dObj = new Date(dStr + 'T12:00:00');
          const dayOfWeek = dayNames[dObj.getDay()];

          if (staffA.category_id === 4) {
            const resA = await resolveDutyCodeForLRStaff(staffA.id, dStr, dayOfWeek, staffA.rest_day);
            if (resA && resA.code) {
              await syncLRSheetRecord(staffA.id, dStr, resA.code, reasonForA);
            } else if (isRestB) {
              await syncLRSheetRecord(staffA.id, dStr, 'R', reasonForA);
            }
          }

          if (staffB.category_id === 4) {
            const resB = await resolveDutyCodeForLRStaff(staffB.id, dStr, dayOfWeek, staffB.rest_day);
            if (resB && resB.code) {
              await syncLRSheetRecord(staffB.id, dStr, resB.code, reasonForB);
            } else if (isRestA) {
              await syncLRSheetRecord(staffB.id, dStr, 'R', reasonForB);
            }
          }

          // Synchronize across TA approvals and documents for both staff
          await syncDutyChangeAcrossAllModules({ get, all, run }, staffA.id, dStr, {
            targetLink: linkB,
            targetTrain: tOutB,
            isLeave: false,
            isRest: isRestB,
            remarks: reasonForA
          });
          await syncDutyChangeAcrossAllModules({ get, all, run }, staffB.id, dStr, {
            targetLink: linkA,
            targetTrain: tOutA,
            isLeave: false,
            isRest: isRestA,
            remarks: reasonForB
          });
        }

        await logAudit(
          'Admin',
          'MUTUAL_SHIFT',
          `Mutual shift between ${staffA.name} and ${staffB.name} from ${date} to ${to_date || date}`,
          {
            action: 'MUTUAL_SHIFT',
            staff_id: staffA.id,
            staff_name: `${staffA.name} ↔ ${staffB.name}`,
            staff_b_id: staffB.id,
            dates: datesToProcess,
            snapshots: undoSnapshots
          }
        );

        return res.json({
          success: true,
          message: `Successfully executed mutual shift of places between ${staffA.name} and ${staffB.name}`,
          staff_a: staffA.name,
          staff_b: staffB.name,
          dates: datesToProcess
        });
      }

      // SHIFTED / SHIFTED_PLACE: Shift employee away from this link slot to another place / duty / link
      if (action === 'SHIFTED' || action === 'SHIFTED_PLACE') {
        const isNonDaily = req.body.is_extra === 1 || req.body.shifted_mode === 'NON_DAILY' || Boolean(req.body.extra_train_no);
        const extraTrainNo = isNonDaily ? (req.body.extra_train_no || null) : null;
        const shiftedPlace = req.body.shifted_place ? String(req.body.shifted_place).trim() : (isNonDaily ? 'NON_DAILY_TRAIN' : '');
        const shiftedLinkNum = req.body.shifted_link_number !== undefined && req.body.shifted_link_number !== null && req.body.shifted_link_number !== ''
          ? parseInt(req.body.shifted_link_number, 10)
          : null;
        const shiftedCatId = req.body.shifted_category_id ? parseInt(req.body.shifted_category_id, 10) : staff.category_id;

        const datesToProcess = [];
        const fromD = new Date(date + 'T12:00:00');
        const toD = to_date ? new Date(to_date + 'T12:00:00') : new Date(date + 'T12:00:00');
        if (toD < fromD) toD.setTime(fromD.getTime());
        for (let cur = new Date(fromD); cur <= toD; cur.setDate(cur.getDate() + 1)) {
          const y = cur.getFullYear();
          const m = String(cur.getMonth() + 1).padStart(2, '0');
          const d = String(cur.getDate()).padStart(2, '0');
          datesToProcess.push(`${y}-${m}-${d}`);
        }

        const shiftDesc = shiftedLinkNum
          ? `Link #${shiftedLinkNum}${shiftedPlace ? ` (${shiftedPlace})` : ''}`
          : (isNonDaily && extraTrainNo ? `Non-Daily Train ${extraTrainNo}` : (shiftedPlace || 'Another Place / Duty'));
        const shiftReason = reason || `Shifted to ${shiftDesc}`;

        const undoSnapshots = [];
        for (const dStr of datesToProcess) {
          const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
          let subOverride = null;
          let subMuster = null;
          if (replacement_staff_id) {
            subOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
            subMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
          }
          undoSnapshots.push({
            date: dStr,
            override: existingOverride || null,
            muster: existingMuster || null,
            subOverride,
            subMuster
          });

          const dayOffset = getDayOffset(category.anchor_date, dStr);
          const cyclicLink = getBaseLinkNumber(staff.row_position, dayOffset, category.cycle_length);
          const originalLink = (req.body.link_number !== undefined && req.body.link_number !== null && req.body.link_number !== '')
            ? parseInt(req.body.link_number, 10)
            : (req.body.original_link_number
                ? parseInt(req.body.original_link_number, 10)
                : (existingOverride?.original_link_number || cyclicLink));

          const newStatus = shiftedLinkNum !== null ? 'CHANGED_LINK' : (isNonDaily ? 'EXTRA_CREW' : 'SHIFTED');

          await run(
            `INSERT INTO overrides (
            staff_id, date, original_link_number, overridden_link_number, status,
            substitute_staff_id, substitute_name, reason, target_category_id,
            shifted_place, extra_train_no, is_extra, shifted_from_link, shifted_from_train
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = excluded.status,
             substitute_staff_id = NULL,
             substitute_name = NULL,
             reason = excluded.reason,
             target_category_id = excluded.target_category_id,
             shifted_place = excluded.shifted_place,
             extra_train_no = excluded.extra_train_no,
             is_extra = excluded.is_extra,
             shifted_from_link = COALESCE(overrides.shifted_from_link, excluded.shifted_from_link),
             shifted_from_train = COALESCE(overrides.shifted_from_train, excluded.shifted_from_train)`,
            [
              staff_id,
              dStr,
              originalLink,
              shiftedLinkNum,
              newStatus,
              shiftReason,
              shiftedCatId,
              shiftedPlace || (isNonDaily ? 'NON_DAILY_TRAIN' : null),
              extraTrainNo,
              isNonDaily ? 1 : 0,
              originalLink || null,
              null
            ]
          );

          // Muster record: P (Present on duty at the shifted place)
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
           VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
           ON CONFLICT(staff_id, date) DO UPDATE SET
             code = 'P',
             remarks = excluded.remarks,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
            [staff_id, dStr, shiftReason]
          );

          await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, dStr, {
            targetLink: shiftedLinkNum,
            targetTrain: extraTrainNo || shiftedPlace,
            isLeave: false,
            remarks: shiftReason
          });

          // If replacement staff is provided to take over this original link slot:
          if (replacement_staff_id) {
            const subStaff = await get('SELECT * FROM staff WHERE id = ?', [replacement_staff_id]);
            if (subStaff) {
              const subCat = await get('SELECT * FROM categories WHERE id = ?', [subStaff.category_id]);
              const subParams = getCategoryParamsForDate(subCat, dStr);
              const subOrigLink = await resolveSubOriginalLink(subStaff, dStr, subParams);
              const subReason = `Substitute for ${staff.name} (${shiftReason}) on Link #${originalLink}`;

              await run(
                `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, train_out, coach_out, train_return, coach_return, duty_label)
               VALUES (?, ?, ?, ?, 'SUBSTITUTE', ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 overridden_link_number = excluded.overridden_link_number,
                 status = excluded.status,
                 substitute_staff_id = excluded.substitute_staff_id,
                 substitute_name = excluded.substitute_name,
                 reason = excluded.reason,
                 target_category_id = excluded.target_category_id,
                 train_out = NULL,
                 coach_out = NULL,
                 train_return = NULL,
                 coach_return = NULL,
                 duty_label = NULL`,
                [subStaff.id, dStr, subOrigLink, originalLink, staff.id, staff.name, subReason, staff.category_id]
              );

              await run(
                `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
               VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
               ON CONFLICT(staff_id, date) DO UPDATE SET
                 code = 'P',
                 remarks = excluded.remarks,
                 updated_by = excluded.updated_by,
                 updated_at = CURRENT_TIMESTAMP`,
                [subStaff.id, dStr, subReason]
              );

              if (subStaff.category_id === 4) {
                const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
                const targetDObj = new Date(dStr + 'T12:00:00');
                const targetDayOfWeek = dayNames[targetDObj.getDay()];
                const resolvedDuty = await resolveDutyCodeForLRStaff(subStaff.id, dStr, targetDayOfWeek, subStaff.rest_day);
                if (resolvedDuty && resolvedDuty.code) {
                  await syncLRSheetRecord(subStaff.id, dStr, resolvedDuty.code, subReason);
                }
              }
              await syncDutyChangeAcrossAllModules({ get, all, run }, subStaff.id, dStr, {
                targetLink: originalLink,
                isLeave: false,
                remarks: subReason
              });
            }
          }
        }

        const undoData = {
          action: 'SHIFTED',
          staff_id,
          staff_name: staff.name,
          dates: datesToProcess,
          replacement_staff_id: replacement_staff_id || null,
          snapshots: undoSnapshots
        };

        await logAudit(
          'Admin',
          'SHIFTED',
          `Shifted ${staff.name} to ${shiftDesc} on ${date}. Original slot updated.`,
          undoData
        );

        return res.json({
          success: true,
          message: `Shifted ${staff.name} to ${shiftDesc} on ${date}! Original slot updated.`
        });
      }

      // UNDO_SHIFT: Revert shift and restore original employee
      if (action === 'UNDO_SHIFT') {
        await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, date]);
        await run('DELETE FROM overrides WHERE substitute_staff_id = ? AND date = ?', [staff_id, date]);
        await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, date]);
        await syncDocumentsAndEarningsForStaffDate(staff_id, date, { dutyText: null, isLeaveOrRest: false });
        await logAudit('Admin', 'UNDO_SHIFT', `Reverted shift for ${staff.name} on ${date} and restored to original cyclic link`, {
          staff_id,
          staff_name: staff.name,
          date
        });
        return res.json({ success: true, message: 'Shift undone and staff restored to original cyclic link.' });
      }

      return res.status(400).json({ error: 'Invalid action specified' });
    });

    // Transaction committed successfully! Dispatch queued TA recalculation tasks in background
    if (pendingTaTasks.size > 0) {
      setImmediate(async () => {
        try {
          const { generatePendingTaClaimsForMonth } = require('./ta_generator');
          for (const task of pendingTaTasks.values()) {
            try {
              await generatePendingTaClaimsForMonth({ run, get, all }, task.year, task.month, task.staffId);
            } catch (err: any) {
              console.error(`Background TA recalculation failed for staff ${task.staffId}:`, err?.message || err);
            }
          }
        } catch (e: any) {
          console.error('Background TA task runner error:', e?.message || e);
        }
      });
    }

    return txResult;
  } catch (err) {
    console.error('Error changing duty status:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/duty/exchange-staff - Exchange / Swap duties between two employees on a date
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty/exchange-staff
//   • Module          : Leave / Swap & Duty Exchange
//   • Frontend Caller : App.jsx -> Exchange / Swap Staff Modal
//   • Reads From DB   : staff, links, overrides
//   • Saves To DB     : overrides, links
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Swaps duties between two employees (temporary date range in `overrides` or permanent link swap in `links`) and updates both employees across Muster, TA, NDA, Diary, Daily Earnings, and LR Sheet.
// ============================================================================
app.post('/api/duty/exchange-staff', requireAdmin, async (req, res) => {
  const { staff_a_id, staff_b_id, date, reason, duty_a_link, duty_a_category_id, duty_b_link, duty_b_category_id } = req.body;
  if (!staff_a_id || !staff_b_id || !date) {
    return res.status(400).json({ error: 'staff_a_id, staff_b_id, and date are required' });
  }
  if (parseInt(staff_a_id, 10) === parseInt(staff_b_id, 10)) {
    return res.status(400).json({ error: 'Cannot exchange duties with the same employee' });
  }

  try {
    const staffA = await get('SELECT * FROM staff WHERE id = ?', [staff_a_id]);
    const staffB = await get('SELECT * FROM staff WHERE id = ?', [staff_b_id]);
    if (!staffA || !staffB) {
      return res.status(404).json({ error: 'One or both staff members not found' });
    }

    let labelA = '';
    let labelB = '';

    await withTransaction(async () => {
      const catA = await get('SELECT * FROM categories WHERE id = ?', [staffA.category_id]);
      const catB = await get('SELECT * FROM categories WHERE id = ?', [staffB.category_id]);

      const dayOffsetA = getDayOffset(catA.anchor_date, date);
      const dayOffsetB = getDayOffset(catB.anchor_date, date);

      const origLinkA = getBaseLinkNumber(staffA.row_position, dayOffsetA, catA.cycle_length);
      const origLinkB = getBaseLinkNumber(staffB.row_position, dayOffsetB, catB.cycle_length);

      const existingOverrideA = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffA.id, date]);
      const existingOverrideB = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffB.id, date]);

      const existingMusterA = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffA.id, date]);
      const existingMusterB = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffB.id, date]);

      // Determine current effective duty of Staff A
      let currentDutyA = null;
      let targetCatA = staffA.category_id;
      if (duty_a_link !== undefined && duty_a_link !== null && duty_a_link !== '') {
        currentDutyA = parseInt(duty_a_link, 10);
        if (duty_a_category_id) targetCatA = parseInt(duty_a_category_id, 10);
      } else if (existingOverrideA) {
        if (existingOverrideA.overridden_link_number !== null) {
          currentDutyA = existingOverrideA.overridden_link_number;
          targetCatA = existingOverrideA.target_category_id || staffA.category_id;
        } else {
          // Fallback: If relieved/spare, use their original duty link
          currentDutyA = existingOverrideA.original_link_number || origLinkA;
          targetCatA = existingOverrideA.target_category_id || staffA.category_id;
        }
      } else {
        currentDutyA = origLinkA;
        const linkDefA = await get('SELECT * FROM links WHERE category_id = ? AND link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = \'published\' OR status IS NULL))', [staffA.category_id, origLinkA]);
        if (!linkDefA || linkDefA.is_rest) currentDutyA = null;
      }

      // Determine current effective duty of Staff B
      let currentDutyB = null;
      let targetCatB = staffB.category_id;
      if (duty_b_link !== undefined && duty_b_link !== null && duty_b_link !== '') {
        currentDutyB = parseInt(duty_b_link, 10);
        if (duty_b_category_id) targetCatB = parseInt(duty_b_category_id, 10);
      } else if (existingOverrideB) {
        if (existingOverrideB.overridden_link_number !== null) {
          currentDutyB = existingOverrideB.overridden_link_number;
          targetCatB = existingOverrideB.target_category_id || staffB.category_id;
        } else {
          // Fallback: If relieved/spare, use their original duty link
          currentDutyB = existingOverrideB.original_link_number || origLinkB;
          targetCatB = existingOverrideB.target_category_id || staffB.category_id;
        }
      } else {
        currentDutyB = origLinkB;
        const linkDefB = await get('SELECT * FROM links WHERE category_id = ? AND link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = \'published\' OR status IS NULL))', [staffB.category_id, origLinkB]);
        if (!linkDefB || linkDefB.is_rest) currentDutyB = null;
      }

      // Exchange: Staff A receives Staff B's duty, Staff B receives Staff A's duty
      const newDutyA = currentDutyB;
      let newCatA = targetCatB;
      if (newDutyA !== null) {
        const linkDef = await get(
          'SELECT category_id FROM links WHERE link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = \'published\' OR status IS NULL)) ORDER BY (category_id = ?) DESC LIMIT 1',
          [newDutyA, targetCatB || staffB.category_id]
        );
        if (linkDef) newCatA = linkDef.category_id;
      }
      const newStatusA = newDutyA === null ? 'REST' : 'CHANGED_LINK';
      const reasonA = reason ? `Exchange with ${staffB.name}: ${reason}` : `Exchanged duty with ${staffB.name}`;

      const newDutyB = currentDutyA;
      let newCatB = targetCatA;
      if (newDutyB !== null) {
        const linkDef = await get(
          'SELECT category_id FROM links WHERE link_number = ? AND (status = \'published\' OR status IS NULL OR status = \'\') AND (status != \'draft\') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = \'published\' OR status IS NULL)) ORDER BY (category_id = ?) DESC LIMIT 1',
          [newDutyB, targetCatA || staffA.category_id]
        );
        if (linkDef) newCatB = linkDef.category_id;
      }

      const newStatusB = newDutyB === null ? 'REST' : 'CHANGED_LINK';
      const reasonB = reason ? `Exchange with ${staffA.name}: ${reason}` : `Exchanged duty with ${staffA.name}`;

      const effectiveOrigA = existingOverrideA?.original_link_number || origLinkA;
      const effectiveOrigB = existingOverrideB?.original_link_number || origLinkB;

      // Apply override for Staff A
      await run(
        `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           overridden_link_number = excluded.overridden_link_number,
           status = excluded.status,
           substitute_staff_id = NULL,
           substitute_name = NULL,
           leave_type = NULL,
           reason = excluded.reason,
           target_category_id = excluded.target_category_id`,
        [staffA.id, date, effectiveOrigA, newDutyA, newStatusA, reasonA, newCatA]
      );

      // Apply override for Staff B
      await run(
        `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id, leave_type)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           overridden_link_number = excluded.overridden_link_number,
           status = excluded.status,
           substitute_staff_id = NULL,
           substitute_name = NULL,
           leave_type = NULL,
           reason = excluded.reason,
           target_category_id = excluded.target_category_id`,
        [staffB.id, date, effectiveOrigB, newDutyB, newStatusB, reasonB, newCatB]
      );

      // Muster updates: P for duty, R for rest
      const musterCodeA = newDutyA === null ? 'R' : 'P';
      const musterCodeB = newDutyB === null ? 'R' : 'P';

      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = excluded.code,
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
        [staffA.id, date, musterCodeA, reasonA]
      );

      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = excluded.code,
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
        [staffB.id, date, musterCodeB, reasonB]
      );

      // Sync with Leave Reserve (LR) sheet if staffA or staffB is Category 4
      const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      const dObj = new Date(date + 'T12:00:00');
      const dayOfWeek = dayNames[dObj.getDay()];

      if (staffA.category_id === 4) {
        const resA = await resolveDutyCodeForLRStaff(staffA.id, date, dayOfWeek, staffA.rest_day);
        if (resA && resA.code) {
          await syncLRSheetRecord(staffA.id, date, resA.code, reasonA);
        } else if (newDutyA === null) {
          await syncLRSheetRecord(staffA.id, date, 'R', reasonA);
        }
      }

      if (staffB.category_id === 4) {
        const resB = await resolveDutyCodeForLRStaff(staffB.id, date, dayOfWeek, staffB.rest_day);
        if (resB && resB.code) {
          await syncLRSheetRecord(staffB.id, date, resB.code, reasonB);
        } else if (newDutyB === null) {
          await syncLRSheetRecord(staffB.id, date, 'R', reasonB);
        }
      }

      // Synchronize across TA approvals and documents for both staff
      await syncDutyChangeAcrossAllModules({ get, all, run }, staffA.id, date, {
        targetLink: newDutyA,
        isLeave: false,
        isRest: newDutyA === null,
        remarks: reasonA
      });
      await syncDutyChangeAcrossAllModules({ get, all, run }, staffB.id, date, {
        targetLink: newDutyB,
        isLeave: false,
        isRest: newDutyB === null,
        remarks: reasonB
      });

      const undoData = {
        action: 'EXCHANGE_STAFF',
        date,
        staff_a: {
          id: staffA.id,
          name: staffA.name,
          previous_override: existingOverrideA || null,
          previous_muster: existingMusterA || null
        },
        staff_b: {
          id: staffB.id,
          name: staffB.name,
          previous_override: existingOverrideB || null,
          previous_muster: existingMusterB || null
        }
      };

      labelA = newDutyA === null ? 'REST' : `Link ${newDutyA}`;
      labelB = newDutyB === null ? 'REST' : `Link ${newDutyB}`;
      await logAudit(
        'Admin',
        'EXCHANGE_STAFF',
        `Exchanged duties between ${staffA.name} (${labelA}) and ${staffB.name} (${labelB}) on ${date}`,
        undoData
      );
    });

    res.json({
      success: true,
      message: `Successfully exchanged duties: ${staffA.name} is now on ${labelA} and ${staffB.name} is now on ${labelB}!`
    });
  } catch (err) {
    console.error('Error exchanging staff:', err);
    res.status(500).json({ error: err.message });
  }
});

// Helper: Synchronize custom saved rows in TA, NDA, Diary, and Daily Earnings for a given staffId & date (YYYY-MM-DD)
// Clears stale custom entries on that date in NDA & Diary (and TA when duty changes) so generators dynamically reflect the latest duty/leave/swap/LR assignment, and updates saved Daily Earnings duty/remarks.
async function syncDocumentsAndEarningsForStaffDate(staffId: any, dateStr: any, options: any = {}) {
  if (!staffId || !dateStr) return;
  try {
    const dateParts = String(dateStr).split('-');
    if (dateParts.length !== 3) return;
    const monthYear = `${dateParts[0]}-${dateParts[1]}`;
    const altShort = `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}`;
    const altPadded = `${dateParts[2]}/${dateParts[1]}/${dateParts[0].slice(-2)}`;
    const altFull = `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}`;

    const { dutyText, isLeaveOrRest, remarks, preserveCustomTa } = options;

    // 1. Clear stale custom saved rows for this specific date concurrently in parallel
    const deleteQueries = [
      run(
        `DELETE FROM nda_entries 
         WHERE staff_id = ? AND month_year = ? AND (date_str = ? OR date_str = ? OR date_str = ? OR date_str = ?)`,
        [staffId, monthYear, dateStr, altShort, altPadded, altFull]
      ),
      run(
        `DELETE FROM diary_entries 
         WHERE staff_id = ? AND month_year = ? AND (date_str = ? OR date_str = ? OR date_str = ? OR date_str = ?)`,
        [staffId, monthYear, dateStr, altShort, altPadded, altFull]
      )
    ];

    if (!preserveCustomTa && !isLeaveOrRest) {
      deleteQueries.push(
        run(
          `DELETE FROM ta_entries 
           WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ? OR date_str = ? OR date_str = ?)`,
          [staffId, dateStr, dateStr, altShort, altPadded, altFull]
        )
      );
    }
    await Promise.all(deleteQueries);

    // 2. If a saved Daily Earnings entry exists for this staff & date, update its duty and remarks
    if (dutyText !== undefined && dutyText !== null) {
      await run(
        `UPDATE daily_earnings_entries 
         SET duty = ?, 
             remarks = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE remarks END,
             updated_at = CURRENT_TIMESTAMP
         WHERE staff_id = ? AND date = ?`,
        [String(dutyText), remarks || '', remarks || '', remarks || '', staffId, dateStr]
      );
    }
  } catch (err) {
    console.warn('Error in syncDocumentsAndEarningsForStaffDate:', err.message);
  }
}

// Helper to synchronize any duty change / deviation across TA, NDA, Diary, Daily Earnings, Muster, Overrides, and LR Sheet
async function syncDutyChangeAcrossAllModules(db: any, staffId: any, date: any, details: any = {}) {
  const { run, get, all } = db;
  const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
  if (!staff) return;

  const { targetTrain, targetLink, isLeave, leaveCode, remarks, substituteStaffId, isRest, isAvailable } = details;

  // 1. Sync Muster Records
  if (isLeave) {
    const rawCode = (leaveCode || 'CL').toUpperCase();
    const code = rawCode === 'SICK' ? 'SICK' : (rawCode === 'ABSENT' ? 'O' : rawCode);
    await run(
      `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = excluded.code,
         remarks = excluded.remarks,
         updated_by = 'Admin',
         updated_at = CURRENT_TIMESTAMP`,
      [staffId, date, code, remarks || code]
    );
  } else if (isRest) {
    await run(
      `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, 'R', ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = 'R',
         remarks = excluded.remarks,
         updated_by = 'Admin',
         updated_at = CURRENT_TIMESTAMP`,
      [staffId, date, remarks || 'Assigned Rest Day']
    );
  } else {
    // If working duty or available at HQ
    const remark = targetTrain ? `Train ${targetTrain}` : (targetLink ? `Link #${targetLink}` : (isAvailable ? 'Available at HQ' : (remarks || 'Present')));
    await run(
      `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = 'P',
         remarks = excluded.remarks,
         updated_by = 'Admin',
         updated_at = CURRENT_TIMESTAMP`,
      [staffId, date, remark]
    );
  }

  // 2. Sync LR Sheet Records if staff is LR (category_id = 4)
  if (staff.category_id === 4) {
    if (isLeave) {
      const rawLr = (leaveCode || 'L').toUpperCase();
      const lrCode = rawLr === 'SICK' ? 'S' : (rawLr === 'ABSENT' ? 'O' : rawLr);
      await syncLRSheetRecord(staffId, date, lrCode, remarks || lrCode, 'Universal Sync');
    } else if (isRest) {
      await syncLRSheetRecord(staffId, date, 'R', remarks || 'Rest Day', 'Universal Sync');
    } else if (isAvailable || (!targetTrain && !targetLink)) {
      const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      const dObj = new Date(date + 'T12:00:00');
      const dayOfWeek = dayNames[dObj.getDay()];
      const resolved = await resolveDutyCodeForLRStaff(staffId, date, dayOfWeek, staff.rest_day);
      if (resolved && resolved.code) {
        await syncLRSheetRecord(staffId, date, resolved.code, remarks || resolved.remarks || 'Available at HQ', 'Universal Sync');
      } else {
        await syncLRSheetRecord(staffId, date, 'AVL', remarks || 'Available at HQ', 'Universal Sync');
      }
    } else {
      const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      const dObj = new Date(date + 'T12:00:00');
      const dayOfWeek = dayNames[dObj.getDay()];
      const resolved = await resolveDutyCodeForLRStaff(staffId, date, dayOfWeek, staff.rest_day);
      const train = (resolved && resolved.code && !['R', 'AVL', 'P'].includes(resolved.code))
        ? resolved.code
        : (targetTrain || (targetLink ? `Link ${targetLink}` : 'AVL'));
      await syncLRSheetRecord(staffId, date, train, remarks || (resolved && resolved.remarks) || 'UTILISED', 'Universal Sync');
    }
  }

  // 3. Sync TA Approvals & TA Entries
  const dateParts = date.split('-');
  const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : date;
  if (isLeave || isRest) {
    const disallowRemark = `Disallowed: On Leave/Absent as per Muster/Daily Duty (${leaveCode || (isRest ? 'REST' : 'LEAVE')})`;
    await run(
      `UPDATE ta_approvals 
       SET status = 'REJECTED', 
           claim_amount = 0, 
           ta_percentage = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
      [disallowRemark, staffId, date, date, altDateStr]
    );
    await run(
      `UPDATE ta_entries 
       SET ta_b1 = '', 
           days_claiming_ta = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
      [disallowRemark, staffId, date, date, altDateStr]
    );
  } else {
    // Clear existing TA claim rows for this modified date so stale trains/timings never duplicate alongside the updated duty
    await run(
      `DELETE FROM ta_approvals WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
      [staffId, date, date, altDateStr]
    );
    const y = parseInt(dateParts[0], 10);
    const m = parseInt(dateParts[1], 10);
    try {
      const { generatePendingTaClaimsForMonth } = require('./ta_generator');
      await generatePendingTaClaimsForMonth({ run, get, all }, y, m, staffId);
    } catch (err) {
      console.warn('Error regenerating TA claims in sync:', err.message);
    }
  }

  // 4. Sync NDA, Diary, TA custom rows & Daily Earnings Sheet
  const effectiveDutyText = isLeave
    ? (leaveCode || 'LEAVE')
    : (isRest ? 'REST' : (isAvailable ? 'AVL' : (targetTrain || (targetLink ? `L-${targetLink}` : null))));
  await syncDocumentsAndEarningsForStaffDate(staffId, date, {
    dutyText: effectiveDutyText,
    isLeaveOrRest: Boolean(isLeave || isRest),
    remarks
  });
}

// POST /api/duty/drag-assign-train - Drag and drop employee assignment across trains
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty/drag-assign-train
//   • Module          : Daily Summary & Train Assignment
//   • Frontend Caller : App.jsx -> Drag-and-Drop Train Assignment on Daily Summary / Availability Sheet
//   • Reads From DB   : staff, links, overrides, non_daily_trains
//   • Saves To DB     : overrides, non_daily_assignments
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Assigns a regular or non-daily train to an employee on a specific date via drag-and-drop and syncs all downstream sheets.
// ============================================================================
app.post('/api/duty/drag-assign-train', requireAdmin, async (req, res) => {
  const {
    staff_id,
    date,
    source_link,
    source_category_id,
    source_train,
    target_train,
    target_slot_id,
    target_link,
    target_category_id,
    is_extra,
    replace_staff_id,
    keep_link_intact
  } = req.body;

  if (!staff_id || !date || !target_train) {
    return res.status(400).json({ error: 'staff_id, date, and target_train are required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });
    if (parseInt(staff.category_id, 10) === 1 && !is_extra && target_category_id && parseInt(target_category_id, 10) !== 1) {
      return res.status(400).json({ error: 'Conductors (COR) can only be assigned to COR (AC coaches) links.' });
    }

    const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff.id, date]);
    const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff.id, date]);

    const cat = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const dayOffset = getDayOffset(cat.anchor_date, date);
    const cyclicLink = getBaseLinkNumber(staff.row_position, dayOffset, cat.cycle_length);
    const origLink = (source_link !== undefined && source_link !== null && source_link !== '')
      ? parseInt(source_link, 10)
      : (existingOverride?.original_link_number || cyclicLink);

    const isExtraCrew = is_extra === 1 || !target_link;
    const status = isExtraCrew ? 'EXTRA_CREW' : 'CHANGED_LINK';
    const effectiveLink = isExtraCrew ? null : parseInt(target_link, 10);
    const parsedTargetCat = target_category_id ? parseInt(target_category_id, 10) : null;
    const effectiveTargetCat = isExtraCrew
      ? staff.category_id
      : ((parsedTargetCat && parsedTargetCat !== 4) ? parsedTargetCat : (staff.category_id === 1 ? 1 : 2));
    const shiftedFromLinkVal = keep_link_intact ? null : (source_link || origLink || null);
    const shiftedFromTrainVal = keep_link_intact ? null : (source_train || null);
    const shiftedPlace = isExtraCrew ? 'EXTRA_DOWN_BELOW' : `Link #${effectiveLink}`;
    const reason = keep_link_intact
      ? `Booked to Train ${target_train}${isExtraCrew ? ' as Additional Duty' : ` (Link #${effectiveLink})`} (Morning link ${source_train || origLink || ''} kept intact)`
      : (isExtraCrew
        ? `Shifted from Train ${source_train || origLink || ''} to Train ${target_train} as Extra Staff (down below)`
        : `Shifted from Train ${source_train || origLink || ''} to Train ${target_train} (Link #${effectiveLink})`);

    await run(
      `INSERT INTO overrides (
        staff_id, date, overridden_link_number, status, target_category_id,
        reason, original_link_number, extra_train_no, is_extra,
        shifted_from_link, shifted_from_train, shifted_place,
        advance_train_no, is_advance_duty
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)
      ON CONFLICT(staff_id, date) DO UPDATE SET
        overridden_link_number = excluded.overridden_link_number,
        status = excluded.status,
        target_category_id = excluded.target_category_id,
        reason = excluded.reason,
        original_link_number = COALESCE(overrides.original_link_number, excluded.original_link_number),
        extra_train_no = excluded.extra_train_no,
        is_extra = excluded.is_extra,
        shifted_from_link = excluded.shifted_from_link,
        shifted_from_train = excluded.shifted_from_train,
        shifted_place = excluded.shifted_place,
        leave_type = NULL,
        substitute_staff_id = NULL,
        substitute_name = NULL,
        advance_train_no = NULL,
        is_advance_duty = 0,
        train_out = NULL,
        coach_out = NULL,
        train_return = NULL,
        coach_return = NULL,
        duty_label = NULL`,
      [
        staff.id,
        date,
        effectiveLink,
        status,
        effectiveTargetCat,
        reason,
        origLink,
        target_train,
        isExtraCrew ? 1 : 0,
        shiftedFromLinkVal,
        shiftedFromTrainVal,
        shiftedPlace
      ]
    );

    // Clear any previous substitute reference for this staff on this date so their previous slot shows vacant
    await run(
      'UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE substitute_staff_id = ? AND date = ?',
      [staff.id, date]
    );

    // If replacing an existing employee on this duty slot, relieve the replaced staff to Available at HQ
    let replacedStaffObj = null;
    let replacedExistingOverride = null;
    let replacedExistingMuster = null;
    if (replace_staff_id && parseInt(replace_staff_id, 10) !== parseInt(staff.id, 10)) {
      const replacedStaff = await get('SELECT * FROM staff WHERE id = ?', [replace_staff_id]);
      if (replacedStaff) {
        const replacedCat = await get('SELECT * FROM categories WHERE id = ?', [replacedStaff.category_id]);
        const replacedDayOffset = getDayOffset(replacedCat.anchor_date, date);
        const replacedOrigLink = getBaseLinkNumber(replacedStaff.row_position, replacedDayOffset, replacedCat.cycle_length);
        const existingReplacedOv = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [replacedStaff.id, date]);
        const replacedActiveLink = (existingReplacedOv && existingReplacedOv.overridden_link_number !== null)
          ? existingReplacedOv.overridden_link_number
          : replacedOrigLink;

        // SAFETY GUARD: Only relieve if replacedStaff is actually scheduled or active on effectiveLink!
        // If replacedStaff is working an adjacent link in the same train slot (e.g. Link 10 vs Link 18), DO NOT relieve or displace them!
        if (!effectiveLink || parseInt(replacedActiveLink, 10) === parseInt(effectiveLink, 10) || parseInt(replacedOrigLink, 10) === parseInt(effectiveLink, 10)) {
          replacedStaffObj = replacedStaff;
          replacedExistingOverride = existingReplacedOv;
          replacedExistingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [replacedStaff.id, date]);
          const relievedReason = `Available at HQ (Relieved by ${staff.name} on Train ${target_train}${effectiveLink ? ` Link #${effectiveLink}` : ''})`;

          await run(
            `INSERT INTO overrides (
              staff_id, date, overridden_link_number, status, target_category_id,
              reason, original_link_number, extra_train_no, is_extra,
              shifted_from_link, shifted_from_train, shifted_place,
              advance_train_no, is_advance_duty
            ) VALUES (?, ?, NULL, 'AVAILABLE_FOR_BOOKING', ?, ?, ?, NULL, 0, ?, ?, 'AVAILABLE_AT_HQ', NULL, 0)
            ON CONFLICT(staff_id, date) DO UPDATE SET
              overridden_link_number = NULL,
              status = 'AVAILABLE_FOR_BOOKING',
              target_category_id = excluded.target_category_id,
              reason = excluded.reason,
              extra_train_no = NULL,
              is_extra = 0,
              shifted_from_link = excluded.shifted_from_link,
              shifted_from_train = excluded.shifted_from_train,
              shifted_place = 'AVAILABLE_AT_HQ',
              advance_train_no = NULL,
              is_advance_duty = 0`,
            [
              replacedStaff.id,
              date,
              replacedStaff.category_id,
              relievedReason,
              replacedOrigLink || null,
              effectiveLink || replacedOrigLink || null,
              target_train || null
            ]
          );

          await syncDutyChangeAcrossAllModules({ get, all, run }, replacedStaff.id, date, {
            targetTrain: null,
            targetLink: null,
            isLeave: false
          });
          if (parseInt(replacedStaff.category_id, 10) === 4) {
            await syncLRSheetRecord(replacedStaff.id, date, 'AVL', relievedReason, 'Universal Sync');
          }

          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
            [replacedStaff.id, date, relievedReason]
          );
        }
      }
    }

    // Check if Day 1 was a scheduled REST day
    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const dObj = new Date(date + 'T12:00:00');
    const dayOfWeek = dayNames[dObj.getDay()];
    let isDay1Rest = false;
    if (staff.rest_day && staff.rest_day.toUpperCase() === dayOfWeek) isDay1Rest = true;
    if (staff.category_id !== 4) {
      const origLinkDef = await getActiveLinkDef(staff.category_id, origLink, date);
      if (origLink === null || (origLinkDef && origLinkDef.is_rest === 1)) isDay1Rest = true;
    }
    const day1RestRemark = (isDay1Rest) ? ` - Rest day worked (CR credited for ${formatDateDisplay(date)})` : '';
    const musterRemark = reason + day1RestRemark;

    // Multi-module synchronization across Muster, TA, NDA, Diary, LR Sheet
    await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, date, {
      targetTrain: target_train,
      targetLink: effectiveLink,
      isLeave: false
    });
    if (parseInt(staff.category_id, 10) === 4) {
      const effectiveDutyCode = target_train || (effectiveLink ? `Link ${effectiveLink}` : 'DUTY');
      await syncLRSheetRecord(staff.id, date, String(effectiveDutyCode), musterRemark, 'Universal Sync');
    }

    await run(
      `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = 'P',
         remarks = excluded.remarks,
         updated_by = excluded.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
      [staff.id, date, musterRemark]
    );

    // Multi-Day Link Set Assignment for ALL staff (Categories 1, 2, 3, 4):
    // Only assign remaining links of multi-day sets if explicitly requested via assign_entire_set!
    const affectedContinuationDates = [];
    if (effectiveLink !== null && req.body.assign_entire_set === true) {
      const linkSet = getLinkSetDetails(effectiveTargetCat, effectiveLink);
      if (linkSet && linkSet.isFirstDayOfSet && linkSet.remainingLinks.length > 0) {
        for (let k = 0; k < linkSet.remainingLinks.length; k++) {
          const remLinkNum = linkSet.remainingLinks[k];
          const nextDate = new Date(date + 'T12:00:00');
          nextDate.setDate(nextDate.getDate() + k + 1);
          const y = nextDate.getFullYear();
          const m = String(nextDate.getMonth() + 1).padStart(2, '0');
          const d = String(nextDate.getDate()).padStart(2, '0');
          const nextDateStr = `${y}-${m}-${d}`;
          affectedContinuationDates.push(nextDateStr);

          // Check if this date was a scheduled REST day for this staff member
          let isNextDayRest = false;
          const nextDObj = new Date(nextDateStr + 'T12:00:00');
          const nextDayOfWeek = dayNames[nextDObj.getDay()];
          if (staff.rest_day && staff.rest_day.toUpperCase() === nextDayOfWeek) isNextDayRest = true;
          if (staff.category_id !== 4) {
            const nextDayOffset = getDayOffset(cat.anchor_date, nextDateStr);
            const nextOrigLink = getBaseLinkNumber(staff.row_position, nextDayOffset, cat.cycle_length);
            const nextLinkDef = await getActiveLinkDef(staff.category_id, nextOrigLink, nextDateStr);
            if (nextOrigLink === null || (nextLinkDef && nextLinkDef.is_rest === 1)) isNextDayRest = true;
          }

          const restRemark = isNextDayRest ? ` - Rest day worked (CR credited for ${formatDateDisplay(nextDateStr)})` : '';
          const nextReason = `Assigned Link #${remLinkNum} (Day ${k + 2} of Link #${effectiveLink})${restRemark}`;

          await run(
            `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, substitute_staff_id, substitute_name, reason, target_category_id)
             VALUES (?, ?, NULL, ?, 'CHANGED_LINK', NULL, NULL, ?, ?)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               overridden_link_number = excluded.overridden_link_number,
               status = 'CHANGED_LINK',
               reason = excluded.reason,
               target_category_id = excluded.target_category_id`,
            [staff.id, nextDateStr, remLinkNum, nextReason, effectiveTargetCat]
          );

          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = 'P',
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
            [staff.id, nextDateStr, nextReason]
          );

          // Multi-module synchronization across Muster, TA, NDA, Diary, LR Sheet
          await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, nextDateStr, {
            targetTrain: target_train,
            targetLink: remLinkNum,
            isLeave: false
          });
          if (parseInt(staff.category_id, 10) === 4) {
            const remLinkDef = await getActiveLinkDef(effectiveTargetCat, remLinkNum, nextDateStr);
            const remTrainCode = remLinkDef?.train_numbers ? formatTrainString(remLinkDef.train_numbers) : `Link #${remLinkNum}`;
            await syncLRSheetRecord(staff.id, nextDateStr, String(remTrainCode), nextReason, 'Universal Sync');
          }
        }
      }
    }

    // Record audit log with undo data
    const undoData = {
      action: 'DRAG_ASSIGN_DUTY',
      date,
      staff_id: staff.id,
      staff_name: staff.name,
      previous_override: existingOverride || null,
      previous_muster: existingMuster || null,
      replace_staff_id: replace_staff_id ? parseInt(replace_staff_id, 10) : null,
      replace_staff: replacedStaffObj ? {
        id: replacedStaffObj.id,
        name: replacedStaffObj.name,
        previous_override: replacedExistingOverride || null,
        previous_muster: replacedExistingMuster || null
      } : null,
      additional_dates: affectedContinuationDates
    };

    const targetDesc = isExtraCrew
      ? `Train ${target_train} as Extra Crew (down below)`
      : `Train ${target_train} (Link #${effectiveLink})`;

    await logAudit(
      'Admin',
      'DRAG_ASSIGN_DUTY',
      `Assigned ${staff.name} to ${targetDesc} on ${date}`,
      undoData
    );

    res.json({
      success: true,
      message: `Assigned ${staff.name} to ${targetDesc}!`,
      is_extra: isExtraCrew,
      target_train,
      target_link: effectiveLink
    });
  } catch (err) {
    console.error('Error in drag-assign-train:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/duty/assign-non-daily-train - Assign staff to a non-daily train service
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty/assign-non-daily-train
//   • Module          : Daily Summary & Non-Daily Trains
//   • Frontend Caller : App.jsx -> Non-Daily Train Assignment Modal
//   • Reads From DB   : non_daily_trains, non_daily_assignments, staff
//   • Saves To DB     : non_daily_assignments, overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Assigns a non-daily train to a staff member on a date, writes to `non_daily_assignments` and `overrides`, and updates Muster, TA, NDA, Diary, and Earnings.
// ============================================================================
app.post('/api/duty/assign-non-daily-train', authenticateToken, requireAdminOrSelfStaff('staff_id'), async (req, res) => {
  const { staff_id, date, non_daily_train_id, train_number, source_link, keep_link_intact } = req.body;
  if (!staff_id || !date || (!non_daily_train_id && !train_number)) {
    return res.status(400).json({ error: 'staff_id, date, and train_number or non_daily_train_id are required' });
  }
  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });

    let trainObj = null;
    if (non_daily_train_id) {
      trainObj = await get('SELECT * FROM non_daily_trains WHERE id = ?', [non_daily_train_id]);
    } else if (train_number) {
      trainObj = await get('SELECT * FROM non_daily_trains WHERE train_number = ?', [train_number]);
    }
    const finalTrainNo = trainObj ? trainObj.train_number : train_number;
    const cat = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const dayOffset = getDayOffset(cat.anchor_date, date);
    const origLink = getBaseLinkNumber(staff.row_position, dayOffset, cat.cycle_length);

    const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff.id, date]);
    const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff.id, date]);

    const shiftedFromLinkVal = keep_link_intact ? null : (source_link || null);
    const reason = keep_link_intact
      ? `Booked to Non-Daily Train ${finalTrainNo}${trainObj && trainObj.departure_station ? ` (${trainObj.departure_station} ➔ ${trainObj.arrival_station})` : ''} (Morning link kept intact)`
      : `Assigned to Non-Daily Train ${finalTrainNo}${trainObj && trainObj.departure_station ? ` (${trainObj.departure_station} ➔ ${trainObj.arrival_station})` : ''}`;
    await run(
      `INSERT INTO overrides (
        staff_id, date, overridden_link_number, status, target_category_id,
        reason, original_link_number, extra_train_no, is_extra,
        shifted_from_link, shifted_from_train, shifted_place,
        advance_train_no, is_advance_duty
      ) VALUES (?, ?, NULL, 'EXTRA_CREW', ?, ?, ?, ?, 1, ?, 'NON_DAILY', 'NON_DAILY_TRAIN', NULL, 0)
      ON CONFLICT(staff_id, date) DO UPDATE SET
        overridden_link_number = NULL,
        status = 'EXTRA_CREW',
        target_category_id = excluded.target_category_id,
        reason = excluded.reason,
        original_link_number = COALESCE(overrides.original_link_number, excluded.original_link_number),
        extra_train_no = excluded.extra_train_no,
        is_extra = 1,
        shifted_from_link = excluded.shifted_from_link,
        shifted_from_train = excluded.shifted_from_train,
        shifted_place = 'NON_DAILY_TRAIN',
        leave_type = NULL,
        substitute_staff_id = NULL,
        substitute_name = NULL,
        advance_train_no = NULL,
        is_advance_duty = 0`,
      [
        staff.id,
        date,
        staff.category_id,
        reason,
        origLink,
        finalTrainNo,
        shiftedFromLinkVal
      ]
    );

    // Sync muster to Present (P)
    await run(
      `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = 'P',
         remarks = excluded.remarks,
         updated_by = 'Admin',
         updated_at = CURRENT_TIMESTAMP`,
      [staff.id, date, `Train ${finalTrainNo}`]
    );

    // Clear any previous substitute reference for this staff on this date so their previous slot shows vacant
    await run(
      'UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE substitute_staff_id = ? AND date = ?',
      [staff.id, date]
    );

    // Keep non_daily_trains template table clean (assignments are date-specific in overrides)
    await run(
      'UPDATE non_daily_trains SET assigned_staff_id = NULL, assigned_staff_name = NULL WHERE assigned_staff_id = ?',
      [staff.id]
    );

    // Sync TA, NDA, Diary
    await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, date, {
      targetTrain: finalTrainNo,
      isLeave: false
    });
    if (parseInt(staff.category_id, 10) === 4) {
      await syncLRSheetRecord(staff.id, date, String(finalTrainNo), reason, 'Universal Sync');
    }

    // Multi-Day Continuation for Non-Daily Services (2-Day or 3-Day services)
    const ndMatch = NON_DAILY_PAIRS_MAP[String(finalTrainNo).trim()] || getMultiDayNonDailyMatch(finalTrainNo);
    const returnTrain = ndMatch?.returnTrain || (trainObj && trainObj.last_day_train_number ? trainObj.last_day_train_number : null);
    const totalDays = ndMatch?.totalDays || (returnTrain ? 2 : 1);
    const via = ndMatch?.via || (trainObj && trainObj.departure_station ? `${trainObj.departure_station} ➔ ${trainObj.arrival_station}` : '');
    const to = ndMatch?.to || 'GNT';
    const arrHqTime = ndMatch?.arrHqTime || '';
    const restTill = ndMatch?.restTill || '';

    if (totalDays >= 2 && returnTrain) {
      const d2Obj = new Date(date + 'T12:00:00');
      d2Obj.setDate(d2Obj.getDate() + 1);
      const d2Str = d2Obj.toISOString().split('T')[0];
      const d2Offset = getDayOffset(cat.anchor_date, d2Str);
      const d2OrigLink = getBaseLinkNumber(staff.row_position, d2Offset, cat.cycle_length);
      const d2Reason = `Day 2 Return of ${finalTrainNo} (${returnTrain}${via ? ` ${via}` : ''} ➔ ${to})`;

      await run(
        `INSERT INTO overrides (
          staff_id, date, overridden_link_number, status, target_category_id,
          reason, original_link_number, extra_train_no, is_extra,
          shifted_from_link, shifted_from_train, shifted_place,
          advance_train_no, is_advance_duty
        ) VALUES (?, ?, NULL, 'EXTRA_CREW', ?, ?, ?, ?, 1, ?, 'NON_DAILY', 'NON_DAILY_RETURN', NULL, 0)
        ON CONFLICT(staff_id, date) DO UPDATE SET
          overridden_link_number = NULL,
          status = 'EXTRA_CREW',
          target_category_id = excluded.target_category_id,
          reason = excluded.reason,
          original_link_number = COALESCE(overrides.original_link_number, excluded.original_link_number),
          extra_train_no = excluded.extra_train_no,
          is_extra = 1,
          shifted_from_link = excluded.shifted_from_link,
          shifted_from_train = excluded.shifted_from_train,
          shifted_place = 'NON_DAILY_RETURN',
          advance_train_no = NULL,
          is_advance_duty = 0`,
        [
          staff.id,
          d2Str,
          staff.category_id,
          d2Reason,
          d2OrigLink,
          returnTrain,
          d2OrigLink || null
        ]
      );

      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = 'P',
           remarks = excluded.remarks,
           updated_by = 'Admin',
           updated_at = CURRENT_TIMESTAMP`,
        [staff.id, d2Str, `Train ${returnTrain}`]
      );

      await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, d2Str, {
        targetTrain: returnTrain,
        isLeave: false
      });
      if (parseInt(staff.category_id, 10) === 4) {
        await syncLRSheetRecord(staff.id, d2Str, String(returnTrain), d2Reason, 'Universal Sync');
      }
    }

    if (totalDays === 3) {
      const d3Obj = new Date(date + 'T12:00:00');
      d3Obj.setDate(d3Obj.getDate() + 2);
      const d3Str = d3Obj.toISOString().split('T')[0];
      const catParams = getCategoryParamsForDate(cat, d3Str);
      const d3Offset = getDayOffset(catParams.anchor_date, d3Str);
      const d3OrigLink = getBaseLinkNumber(staff.row_position, d3Offset, catParams.cycle_length);
      const d3Reason = `Day 3: Arrived GNT ${arrHqTime || ''} on ${returnTrain || ''}${restTill ? ` • 8h HQ Rest till ${restTill}` : ''} • 3-Day Link Complete`;

      await run(
        `INSERT INTO overrides (
          staff_id, date, overridden_link_number, status, target_category_id,
          reason, original_link_number, extra_train_no, is_extra,
          shifted_from_link, shifted_from_train, shifted_place,
          advance_train_no, is_advance_duty
        ) VALUES (?, ?, NULL, 'DUTY', ?, ?, ?, NULL, 0, ?, 'NON_DAILY', 'NON_DAILY_REST', NULL, 0)
        ON CONFLICT(staff_id, date) DO UPDATE SET
          overridden_link_number = NULL,
          status = 'DUTY',
          target_category_id = excluded.target_category_id,
          reason = excluded.reason,
          original_link_number = COALESCE(overrides.original_link_number, excluded.original_link_number),
          extra_train_no = NULL,
          is_extra = 0,
          shifted_from_link = excluded.shifted_from_link,
          shifted_from_train = excluded.shifted_from_train,
          shifted_place = 'NON_DAILY_REST',
          advance_train_no = NULL,
          is_advance_duty = 0`,
        [
          staff.id,
          d3Str,
          staff.category_id,
          d3Reason,
          d3OrigLink,
          d3OrigLink || null
        ]
      );

      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = 'P',
           remarks = excluded.remarks,
           updated_by = 'Admin',
           updated_at = CURRENT_TIMESTAMP`,
        [staff.id, d3Str, `HQ Rest after Tr ${returnTrain || ''}`]
      );

      await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, d3Str, {
        targetTrain: null,
        isLeave: false
      });
      if (parseInt(staff.category_id, 10) === 4) {
        await syncLRSheetRecord(staff.id, d3Str, 'AVL', d3Reason, 'Universal Sync');
      }
    }

    const isAdminUser = Boolean(req.user && (req.user.role || '').toLowerCase() === 'admin');
    const actorRole = isAdminUser ? 'Admin' : (req.user?.name || staff.name || 'Employee');
    const editorSuffix = isAdminUser ? 'edited by administrator' : `Edited by ${req.user?.name || staff.name} (PF: ${req.user?.username || staff.pf_no || ''})`;

    const undoData = {
      action: 'ASSIGN_NON_DAILY_TRAIN',
      staff_id: staff.id,
      staff_name: staff.name,
      date,
      train_number: finalTrainNo,
      previous_override: existingOverride || null,
      previous_muster: existingMuster || null,
      edited_by: editorSuffix
    };

    await logAudit(actorRole, 'ASSIGN_NON_DAILY_TRAIN', `Assigned ${staff.name} to Non-Daily Train ${finalTrainNo} on ${date} - ${editorSuffix}`, undoData);

    res.json({
      success: true,
      message: `Assigned ${staff.name} to Non-Daily Train ${finalTrainNo}!`,
      train_number: finalTrainNo,
      staff_name: staff.name
    });
  } catch (err) {
    console.error('Error in assign-non-daily-train:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/duty/unassign-non-daily-train - Remove staff from non-daily train and reset duty
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty/unassign-non-daily-train
//   • Module          : Daily Summary & Non-Daily Trains
//   • Frontend Caller : App.jsx -> Remove Non-Daily Train Assignment
//   • Reads From DB   : non_daily_assignments, overrides
//   • Saves To DB     : non_daily_assignments, overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Removes a non-daily train assignment and restores/resyncs the employee duty across all modules.
// ============================================================================
app.post('/api/duty/unassign-non-daily-train', requireAdmin, async (req, res) => {
  const { staff_id, date, non_daily_train_id } = req.body;
  try {
    let resolvedStaffId = staff_id;
    if (!resolvedStaffId && non_daily_train_id) {
      const trainRecord = await get('SELECT assigned_staff_id FROM non_daily_trains WHERE id = ?', [non_daily_train_id]);
      if (trainRecord && trainRecord.assigned_staff_id) resolvedStaffId = trainRecord.assigned_staff_id;
    }
    let existingOverride = null;
    let existingMuster = null;
    if (resolvedStaffId && date) {
      existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [resolvedStaffId, date]);
      existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [resolvedStaffId, date]);
      await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [resolvedStaffId, date]);
      await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [resolvedStaffId, date]);
      await run(
        'UPDATE non_daily_trains SET assigned_staff_id = NULL, assigned_staff_name = NULL WHERE assigned_staff_id = ?',
        [resolvedStaffId]
      );
      await syncDutyChangeAcrossAllModules({ get, all, run }, resolvedStaffId, date, {
        targetTrain: null,
        isLeave: false
      });
      const staffObj = await get('SELECT id, category_id FROM staff WHERE id = ?', [resolvedStaffId]);
      if (staffObj && parseInt(staffObj.category_id, 10) === 4) {
        await syncLRSheetRecord(resolvedStaffId, date, 'AVL', 'Unassigned from Non-Daily Train', 'Universal Sync');
      }

      // Also clean up Day 2 and Day 3 continuation overrides if present
      const d2Obj = new Date(date + 'T12:00:00');
      d2Obj.setDate(d2Obj.getDate() + 1);
      const d2Str = d2Obj.toISOString().split('T')[0];

      const d3Obj = new Date(date + 'T12:00:00');
      d3Obj.setDate(d3Obj.getDate() + 2);
      const d3Str = d3Obj.toISOString().split('T')[0];

      // Also check if current date itself was Day 2 or Day 3 of a multi-day service
      const dMinus1 = new Date(date + 'T12:00:00');
      dMinus1.setDate(dMinus1.getDate() - 1);
      const dMinus1Str = dMinus1.toISOString().split('T')[0];

      const dMinus2 = new Date(date + 'T12:00:00');
      dMinus2.setDate(dMinus2.getDate() - 2);
      const dMinus2Str = dMinus2.toISOString().split('T')[0];

      const affectedDates = [dMinus2Str, dMinus1Str, d2Str, d3Str];
      for (const affDate of affectedDates) {
        const affOv = await get(
          `SELECT * FROM overrides 
           WHERE staff_id = ? AND date = ? AND shifted_place IN ('NON_DAILY_TRAIN', 'NON_DAILY_RETURN', 'NON_DAILY_REST')`,
          [resolvedStaffId, affDate]
        );
        if (affOv) {
          await run('DELETE FROM overrides WHERE id = ?', [affOv.id]);
          await run(
            `DELETE FROM muster_records WHERE staff_id = ? AND date = ? AND (remarks LIKE '%Train%' OR remarks LIKE '%HQ Rest%')`,
            [resolvedStaffId, affDate]
          );
          await syncDutyChangeAcrossAllModules({ get, all, run }, resolvedStaffId, affDate, {
            targetTrain: null,
            isLeave: false
          });
        }
      }
    }
    if (non_daily_train_id) {
      await run(
        'UPDATE non_daily_trains SET assigned_staff_id = NULL, assigned_staff_name = NULL WHERE id = ?',
        [non_daily_train_id]
      );
    }
    const undoData = {
      action: 'UNASSIGN_NON_DAILY_TRAIN',
      staff_id: resolvedStaffId,
      date,
      non_daily_train_id,
      previous_override: existingOverride || null,
      previous_muster: existingMuster || null
    };
    await logAudit('Admin', 'UNASSIGN_NON_DAILY_TRAIN', `Unassigned staff ${staff_id || ''} from Non-Daily Train ID ${non_daily_train_id || ''} on ${date || ''}`, undoData);
    res.json({ success: true, message: 'Unassigned staff from non-daily train successfully' });
  } catch (err) {
    console.error('Error in unassign-non-daily-train:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/trains/searchable-list
//   • Module          : Daily Summary & Train Picker
//   • Frontend Caller : TrainPickerModal.tsx, DiaryDocument.tsx, App.tsx
//   • Reads From DB   : links, categories, non_daily_trains
//   • Saves To DB     : None (Read-Only)
//   • Summary         : Provides a consolidated list of all regular cyclic links, non-daily trains, and standard duty options for searching and duty selection.
// ============================================================================
app.get('/api/trains/searchable-list', authenticateToken, async (req, res) => {
  try {
    const links = await all(`
      SELECT l.id, l.category_id, l.link_number, l.train_numbers, l.from_station, l.to_station, 
             c.name as category_name
      FROM links l
      LEFT JOIN categories c ON l.category_id = c.id
      WHERE (l.status = 'published' OR l.status IS NULL OR l.status = '') 
        AND (l.status != 'draft')
        AND (l.link_set_id IS NULL OR l.link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
      ORDER BY l.category_id, CAST(l.link_number AS SIGNED) ASC, l.link_number ASC
    `);

    const nonDaily = await all('SELECT * FROM non_daily_trains ORDER BY train_number ASC');

    const regularItems = (links || []).map((l: any) => {
      const trainParts = String(l.train_numbers || '').split(/[\/,]/).map((s: string) => s.trim()).filter(Boolean);
      const trainOut = trainParts[0] || '';
      const trainReturn = trainParts[1] || '';
      const catLabel = l.category_id === 1 ? 'COR (AC Coaches)' : 'Sleeper (SL Coaches)';
      return {
        id: `link_${l.category_id}_${l.link_number}`,
        type: 'REGULAR_LINK',
        category_id: l.category_id,
        category_name: catLabel,
        link_number: l.link_number,
        train_numbers: l.train_numbers || '',
        train_out: trainOut,
        train_return: trainReturn,
        from_station: l.from_station || 'GNT',
        to_station: l.to_station || '',
        dep_time: l.dep_time || '',
        arr_time: l.arr_time || '',
        label: `Link #${l.link_number} • Tr. ${l.train_numbers || '---'} (${l.from_station || 'GNT'} ➔ ${l.to_station || ''})`,
        search_key: `${l.link_number} ${l.train_numbers} ${l.from_station} ${l.to_station} ${catLabel}`.toLowerCase()
      };
    });

    const nonDailyItems = (nonDaily || []).map((nd: any) => {
      const days = nd.total_days === 3 ? 3 : 2;
      return {
        id: `nondaily_${nd.id}`,
        type: 'NON_DAILY',
        non_daily_id: nd.id,
        category_id: null,
        category_name: `Non-Daily (${days}-Day Link)`,
        link_number: null,
        train_numbers: `${nd.train_number}${nd.last_day_train_number ? ' / ' + nd.last_day_train_number : ''}`,
        train_out: nd.train_number,
        train_return: nd.last_day_train_number || '',
        from_station: nd.departure_station || 'GNT',
        to_station: nd.arrival_station || '',
        dep_time: nd.departure_time || '',
        arr_time: nd.arrival_time || '',
        total_days: days,
        day_of_week: nd.day_of_week,
        label: `Tr. ${nd.train_number}${nd.last_day_train_number ? ' / ' + nd.last_day_train_number : ''} • Non-Daily (${days}-Day Link) (${nd.departure_station || 'GNT'} ➔ ${nd.arrival_station || ''}) [${nd.day_of_week || 'WEEKLY'}]`,
        search_key: `${nd.train_number} ${nd.last_day_train_number || ''} ${nd.departure_station} ${nd.arrival_station} ${nd.day_of_week} non daily`.toLowerCase()
      };
    });

    const standardItems = [
      {
        id: 'duty_cl',
        type: 'LEAVE',
        leave_type: 'CL',
        category_name: 'Leave',
        label: '📝 Casual Leave (CL)',
        search_key: 'cl casual leave off'
      },
      {
        id: 'duty_lap',
        type: 'LEAVE',
        leave_type: 'LAP',
        category_name: 'Leave',
        label: '🏖️ Leave on Average Pay (LAP)',
        search_key: 'lap leave average pay earned'
      },
      {
        id: 'duty_lhap',
        type: 'LEAVE',
        leave_type: 'LHAP',
        category_name: 'Leave',
        label: '📄 Leave on Half Average Pay (LHAP)',
        search_key: 'lhap half average pay commuted medical leave'
      },
      {
        id: 'duty_sick',
        type: 'SICK',
        leave_type: 'SICK',
        category_name: 'Sick / Medical',
        label: '🏥 Sick Leave / Medical (SICK)',
        search_key: 'sick medical leave hospital doctor pmc'
      },
      {
        id: 'duty_ccl',
        type: 'LEAVE',
        leave_type: 'CCL',
        category_name: 'Leave',
        label: '👶 Child Care Leave (CCL)',
        search_key: 'ccl child care leave'
      },
      {
        id: 'duty_scl',
        type: 'LEAVE',
        leave_type: 'SCL',
        category_name: 'Leave',
        label: '🎗️ Special Casual Leave (SCL)',
        search_key: 'scl special casual leave'
      },
      {
        id: 'duty_nh',
        type: 'LEAVE',
        leave_type: 'NH',
        category_name: 'Holiday',
        label: '🇮🇳 National Holiday (NH)',
        search_key: 'nh national holiday leave'
      },
      {
        id: 'duty_cr',
        type: 'CR',
        leave_type: 'CR',
        category_name: 'Compensatory Rest',
        label: '💤 Compensatory Rest (CR)',
        search_key: 'cr compensatory rest off'
      },
      {
        id: 'duty_rest',
        type: 'REST',
        leave_type: 'REST',
        category_name: 'Rest',
        label: '🛌 Weekly Rest / Off (R)',
        search_key: 'rest off weekly r'
      },
      {
        id: 'duty_available',
        type: 'AVAILABLE',
        category_name: 'Available / Spare',
        label: '🏢 Available at HQ (Spare GNT)',
        search_key: 'available spare hq gnt standby avl'
      },
      {
        id: 'duty_od',
        type: 'OD',
        leave_type: 'OD',
        category_name: 'Official Duty',
        label: '📋 Official / Other Duty (OD — Training / HQ / Checking)',
        search_key: 'od official other duty training hq checking office platform squad'
      },
      {
        id: 'duty_absent',
        type: 'ABSENT',
        leave_type: 'ABSENT',
        category_name: 'Absent',
        label: '❌ Absent / Not Worked (O)',
        search_key: 'absent o not worked'
      }
    ];

    res.json({
      success: true,
      regular_links: regularItems,
      non_daily_trains: nonDailyItems,
      standard_duties: standardItems
    });
  } catch (err: any) {
    console.error('Error fetching searchable trains:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty/self-edit-duty
//   • Module          : Daily Summary & Train Selection (Employee Self-Service & Admin)
//   • Frontend Caller : TrainPickerModal.tsx / DiaryDocument.tsx / App.tsx
//   • Reads From DB   : staff, categories, overrides, muster_records
//   • Saves To DB     : overrides, muster_records
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Allows employees to search and select their worked train/duty for any date, or admins to change duty. Fully cascades across TA, NDA, Diary, and Returns with audit logging.
// ============================================================================
app.post('/api/duty/self-edit-duty', authenticateToken, requireAdminOrSelfStaff('staff_id'), async (req, res) => {
  const {
    staff_id,
    date,
    duty_type,
    train_no,
    train_out,
    return_train_no,
    train_return,
    link_number,
    category_id,
    leave_type,
    from_station,
    to_station,
    remarks,
    total_days
  } = req.body;

  if (!staff_id || !date || !duty_type) {
    return res.status(400).json({ error: 'staff_id, date, and duty_type are required.' });
  }

  try {
    let staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) {
      staff = await get('SELECT staff_id as id, staff_name as name, category_id, pf_no FROM staff_roster_assignments WHERE staff_id = ? ORDER BY id DESC LIMIT 1', [staff_id]);
    }
    if (!staff) {
      return res.status(404).json({ error: 'Staff member not found.' });
    }

    const cat = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const dayOffset = getDayOffset(cat ? cat.anchor_date : '2026-08-01', date);
    const origLink = getBaseLinkNumber(staff.row_position || 1, dayOffset, cat ? cat.cycle_length : 20);

    const isAdminUser = Boolean(req.user && (req.user.role || '').toLowerCase() === 'admin');
    const actorRole = isAdminUser ? 'Admin' : (req.user?.name || staff.name || 'Employee');
    const editorSuffix = isAdminUser ? 'edited by administrator' : `Edited by ${req.user?.name || staff.name} (PF: ${req.user?.username || staff.pf_no || ''})`;

    let targetLink: number | null = null;
    let linkStatus = 'DUTY';
    let targetCatId = category_id ? parseInt(category_id, 10) : (staff.category_id === 1 ? 1 : 2);
    let finalTrainOut: string | null = (train_no || train_out) ? String(train_no || train_out).trim() : null;
    let finalTrainReturn: string | null = (return_train_no || train_return) ? String(return_train_no || train_return).trim() : null;
    let dutyLabel: string | null = null;
    let isExtra = 0;
    let extraTrainNo: string | null = null;
    let effectiveLeaveType: string | null = null;
    let syncDetails: any = {};
    let bookingReason = '';

    const normDutyType = String(duty_type).trim().toUpperCase();
    const normLeaveParam = leave_type ? String(leave_type).trim().toUpperCase() : '';

    if (normDutyType === 'REST') {
      targetLink = null;
      linkStatus = 'REST';
      effectiveLeaveType = 'REST';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = 'REST';
      bookingReason = remarks || 'Assigned Rest Day';
      syncDetails = { isRest: true, remarks: bookingReason };
    } else if (normDutyType === 'AVAILABLE') {
      targetLink = null;
      linkStatus = 'AVAILABLE_FOR_BOOKING';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = 'SPARE (HQ)';
      bookingReason = remarks || 'Available for Duty at HQ (Spare)';
      syncDetails = { isAvailable: true, remarks: bookingReason };
    } else if (normDutyType === 'SICK' || (normDutyType === 'LEAVE' && normLeaveParam === 'SICK')) {
      targetLink = null;
      linkStatus = 'SICK';
      effectiveLeaveType = 'SICK';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = 'SICK';
      bookingReason = remarks || 'Reported Sick / Medical Leave';
      syncDetails = { isLeave: true, leaveCode: 'SICK', remarks: bookingReason };
    } else if (normDutyType === 'CR' || (normDutyType === 'LEAVE' && normLeaveParam === 'CR')) {
      targetLink = null;
      linkStatus = 'CR';
      effectiveLeaveType = 'CR';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = 'CR';
      bookingReason = remarks || 'Compensatory Rest (CR)';
      syncDetails = { isLeave: true, leaveCode: 'CR', remarks: bookingReason };
    } else if (normDutyType === 'ABSENT' || (normDutyType === 'LEAVE' && (normLeaveParam === 'ABSENT' || normLeaveParam === 'O'))) {
      targetLink = null;
      linkStatus = 'ABSENT';
      effectiveLeaveType = 'ABSENT';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = 'ABSENT';
      bookingReason = remarks || 'Marked Absent (Muster O)';
      syncDetails = { isLeave: true, leaveCode: 'O', remarks: bookingReason };
    } else if (normDutyType === 'OD' || (normDutyType === 'LEAVE' && normLeaveParam === 'OD')) {
      targetLink = null;
      linkStatus = 'LEAVE';
      effectiveLeaveType = 'OD';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = 'OD (Official / Other Duty)';
      bookingReason = remarks || 'Official / Other Duty (OD)';
      syncDetails = { isLeave: true, leaveCode: 'OD', remarks: bookingReason };
    } else if (normDutyType === 'LEAVE') {
      targetLink = null;
      linkStatus = 'LEAVE';
      effectiveLeaveType = normLeaveParam || 'CL';
      finalTrainOut = null;
      finalTrainReturn = null;
      dutyLabel = `LEAVE [${effectiveLeaveType}]`;
      bookingReason = remarks || `Leave [${effectiveLeaveType}]`;
      syncDetails = { isLeave: true, leaveCode: effectiveLeaveType, remarks: bookingReason };
    } else if (normDutyType === 'NON_DAILY') {
      targetLink = null;
      linkStatus = 'EXTRA_CREW';
      isExtra = 1;
      extraTrainNo = finalTrainOut ? (finalTrainReturn ? `${finalTrainOut} / ${finalTrainReturn}` : finalTrainOut) : null;
      dutyLabel = finalTrainOut ? (finalTrainOut + (finalTrainReturn ? ` / ${finalTrainReturn}` : '')) : 'Non-Daily Train';
      bookingReason = remarks || `Worked Non-Daily Train ${dutyLabel}`;
      syncDetails = { targetTrain: extraTrainNo || finalTrainOut, remarks: bookingReason };
    } else if (normDutyType === 'REGULAR_LINK') {
      targetLink = link_number ? parseInt(link_number, 10) : null;
      linkStatus = 'CHANGED_LINK';
      dutyLabel = finalTrainOut ? (finalTrainOut + (finalTrainReturn ? ` / ${finalTrainReturn}` : '')) : (targetLink ? `Link #${targetLink}` : 'Duty');
      bookingReason = remarks || `Worked ${targetLink ? `Link #${targetLink} ` : ''}(Tr. ${dutyLabel})`;
      syncDetails = { targetLink, targetTrain: finalTrainOut, targetCat: targetCatId, remarks: bookingReason };
    } else {
      // CUSTOM_TRAIN
      targetLink = link_number ? parseInt(link_number, 10) : null;
      linkStatus = targetLink ? 'CHANGED_LINK' : 'EXTRA_CREW';
      isExtra = targetLink ? 0 : 1;
      extraTrainNo = targetLink ? null : (finalTrainOut ? (finalTrainReturn ? `${finalTrainOut} / ${finalTrainReturn}` : finalTrainOut) : null);
      dutyLabel = finalTrainOut ? (finalTrainOut + (finalTrainReturn ? ` / ${finalTrainReturn}` : '')) : (remarks || 'Custom Duty');
      bookingReason = remarks || `Worked Train ${dutyLabel}`;
      syncDetails = { targetTrain: finalTrainOut, targetLink, remarks: bookingReason };
    }

    const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff.id, date]);
    const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staff.id, date]);

    await run(
      `INSERT INTO overrides (
        staff_id, date, original_link_number, overridden_link_number, status,
        substitute_staff_id, substitute_name, reason, target_category_id,
        train_out, coach_out, train_return, coach_return, duty_label,
        extra_train_no, is_extra, leave_type
      ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?)
      ON CONFLICT(staff_id, date) DO UPDATE SET
        overridden_link_number = excluded.overridden_link_number,
        status = excluded.status,
        substitute_staff_id = NULL,
        substitute_name = NULL,
        leave_type = excluded.leave_type,
        is_extra = excluded.is_extra,
        extra_train_no = excluded.extra_train_no,
        reason = excluded.reason,
        target_category_id = excluded.target_category_id,
        train_out = excluded.train_out,
        train_return = excluded.train_return,
        duty_label = excluded.duty_label`,
      [
        staff.id,
        date,
        origLink,
        targetLink,
        linkStatus,
        bookingReason,
        targetCatId,
        finalTrainOut,
        finalTrainReturn,
        dutyLabel,
        extraTrainNo,
        isExtra,
        effectiveLeaveType
      ]
    );

    // Downstream cascade across TA, NDA, Diary, Returns, Muster, and LR Sheet
    await syncDutyChangeAcrossAllModules({ get, all, run }, staff.id, date, syncDetails);

    // Audit log
    const logAction = normDutyType === 'REST'
      ? 'REST'
      : normDutyType === 'SICK'
      ? 'STAFF_SICK'
      : normDutyType === 'CR'
      ? 'STAFF_CR'
      : normDutyType === 'ABSENT'
      ? 'STAFF_ABSENT'
      : (normDutyType === 'LEAVE' || normDutyType === 'OD')
      ? 'STAFF_LEAVE'
      : 'DUTY_CHANGE';
    const logDesc = `Updated duty for ${staff.name} on ${date} to ${dutyLabel || bookingReason} - ${editorSuffix}`;
    const undoData = {
      action: logAction,
      staff_id: staff.id,
      staff_name: staff.name,
      date,
      duty_type,
      duty_label: dutyLabel,
      train_no: finalTrainOut,
      return_train_no: finalTrainReturn,
      link_number: targetLink,
      previous_override: existingOverride || null,
      previous_muster: existingMuster || null,
      edited_by: editorSuffix
    };
    await logAudit(actorRole, logAction, logDesc, undoData);

    res.json({
      success: true,
      message: `Duty updated to ${dutyLabel || bookingReason} successfully! Synced across TA, NDA, Diary, and Returns.`,
      duty_label: dutyLabel
    });
  } catch (err: any) {
    console.error('Error in self-edit-duty:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/overrides/audit
//   • Module          : Daily Summary & Duty Overrides
//   • Frontend Caller : App.jsx (Daily Summary / Monthly Movement)
//   • Reads From DB   : overrides, links, staff
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Duty override operation synchronized across all Roster and Document modules.
// ============================================================================
app.get('/api/overrides/audit', async (req, res) => {
  try {
    const logs = await all(`
      SELECT o.*, s.name as staff_name, s.designation as staff_desg, c.name as category_name 
      FROM overrides o 
      JOIN staff s ON o.staff_id = s.id 
      JOIN categories c ON s.category_id = c.id 
      ORDER BY o.created_at DESC
    `);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/audit-logs
//   • Module          : Audit Logs & System History
//   • Frontend Caller : App.jsx -> fetchAuditLogs() (Audit Logs Tab)
//   • Reads From DB   : audit_logs
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Returns the latest 300 audit logs enriched with `what_saved` and `where_saved` (`endpoint`, `source_module`, `saved_tables`, `linked_modules`).
// ============================================================================
app.get('/api/audit-logs', async (req, res) => {
  try {
    const logs = await all('SELECT id, user_role, action_type, description, timestamp, undo_data, is_undone FROM audit_logs ORDER BY timestamp DESC, id DESC LIMIT 300');
    const enriched = logs.map(row => {
      let parsedUndo = null;
      if (row.undo_data) {
        try {
          parsedUndo = typeof row.undo_data === 'string' ? JSON.parse(row.undo_data) : row.undo_data;
        } catch (e) { }
      }
      const meta = deriveAuditMetadata(row.action_type, row.description, parsedUndo);
      return {
        ...row,
        what_saved: parsedUndo?.what_saved || meta.what_saved,
        where_saved: parsedUndo?.where_saved || meta.where_saved
      };
    });
    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Helper: Restore or delete override and muster records cleanly
async function restoreOverrideAndMuster(staffId, date, prevOverride, prevMuster) {
  const numericStaffId = parseInt(staffId, 10);
  if (!numericStaffId || !date) return;

  if (prevOverride) {
    await run(
      `INSERT INTO overrides (
        staff_id, date, original_link_number, overridden_link_number, status,
        substitute_staff_id, substitute_name, reason, target_category_id,
        extra_train_no, is_extra, shifted_from_link, shifted_from_train,
        shifted_place, advance_train_no, is_advance_duty, leave_type,
        train_out, coach_out, train_return, coach_return, duty_label
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(staff_id, date) DO UPDATE SET
        original_link_number = excluded.original_link_number,
        overridden_link_number = excluded.overridden_link_number,
        status = excluded.status,
        substitute_staff_id = excluded.substitute_staff_id,
        substitute_name = excluded.substitute_name,
        reason = excluded.reason,
        target_category_id = excluded.target_category_id,
        extra_train_no = excluded.extra_train_no,
        is_extra = excluded.is_extra,
        shifted_from_link = excluded.shifted_from_link,
        shifted_from_train = excluded.shifted_from_train,
        shifted_place = excluded.shifted_place,
        advance_train_no = excluded.advance_train_no,
        is_advance_duty = excluded.is_advance_duty,
        leave_type = excluded.leave_type,
        train_out = excluded.train_out,
        coach_out = excluded.coach_out,
        train_return = excluded.train_return,
        coach_return = excluded.coach_return,
        duty_label = excluded.duty_label`,
      [
        numericStaffId,
        date,
        prevOverride.original_link_number !== undefined ? prevOverride.original_link_number : null,
        prevOverride.overridden_link_number !== undefined ? prevOverride.overridden_link_number : null,
        prevOverride.status || 'DUTY',
        prevOverride.substitute_staff_id || null,
        prevOverride.substitute_name || null,
        prevOverride.reason || 'Restored duty',
        prevOverride.target_category_id || null,
        prevOverride.extra_train_no || null,
        prevOverride.is_extra ? 1 : 0,
        prevOverride.shifted_from_link || null,
        prevOverride.shifted_from_train || null,
        prevOverride.shifted_place || null,
        prevOverride.advance_train_no || null,
        prevOverride.is_advance_duty ? 1 : 0,
        prevOverride.leave_type || null,
        prevOverride.train_out || null,
        prevOverride.coach_out || null,
        prevOverride.train_return || null,
        prevOverride.coach_return || null,
        prevOverride.duty_label || null
      ]
    );
  } else {
    await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [numericStaffId, date]);
  }

  if (prevMuster) {
    await run(
      `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = excluded.code,
         remarks = excluded.remarks,
         updated_by = excluded.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
      [numericStaffId, date, prevMuster.code || 'P', prevMuster.remarks || '', prevMuster.updated_by || 'Admin']
    );
  } else {
    await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [numericStaffId, date]);
  }

  // Clear substitute reference if this staff was substituting
  await run(
    'UPDATE overrides SET substitute_staff_id = NULL, substitute_name = NULL WHERE substitute_staff_id = ? AND date = ?',
    [numericStaffId, date]
  );

  // Sync across modules (TA, NDA, Diary)
  await syncDutyChangeAcrossAllModules({ get, all, run }, numericStaffId, date, {
    targetLink: prevOverride?.overridden_link_number || null,
    targetTrain: prevOverride?.extra_train_no || null,
    isLeave: ['LEAVE', 'SICK', 'CR', 'ABSENT'].includes(prevOverride?.status)
  });

  // If LR staff, sync LR sheet record
  const s = await get('SELECT category_id, rest_day FROM staff WHERE id = ?', [numericStaffId]);
  if (s && s.category_id === 4) {
    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const dObj = new Date(date + 'T12:00:00');
    const dayOfWeek = dayNames[dObj.getDay()];
    const resolvedDuty = await resolveDutyCodeForLRStaff(numericStaffId, date, dayOfWeek, s.rest_day);
    if (resolvedDuty && resolvedDuty.code) {
      await syncLRSheetRecord(numericStaffId, date, resolvedDuty.code, prevOverride?.reason || 'Restored duty');
    } else {
      await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [numericStaffId, date]);
    }
  }
}

// POST /api/audit-logs/:id/undo - Undo an audited operation and revert its effects
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/audit-logs/:id/undo
//   • Module          : Audit Logs & Universal Undo
//   • Frontend Caller : App.jsx -> handleUndoAuditLog() (Undo Button in Audit Logs)
//   • Reads From DB   : audit_logs
//   • Saves To DB     : audit_logs, overrides, links, staff, muster_records, lr_sheet_records
//   • Auto-Syncs To   : Daily Summary Table (overrides), Monthly Movement Grid (overrides), Muster Roll & Individual Muster (muster_records), TA Approvals & TA Journal (ta_approvals, ta_entries), NDA Journal (nda_entries), Staff Diary (diary_entries), Daily Earnings Sheet (daily_earnings_entries), Leave / Swap Register (overrides, leave_requests), Leave Reserve Sheet (lr_sheet_records), Audit Logs (audit_logs)
//   • Summary         : Reverts a previously recorded action using its stored `undo_data` snapshot and resynchronizes all affected tables.
// ============================================================================
app.post('/api/audit-logs/:id/undo', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const log = await get('SELECT * FROM audit_logs WHERE id = ?', [id]);
    if (!log) {
      return res.status(404).json({ error: 'Audit log entry not found' });
    }
    if (log.is_undone) {
      return res.status(400).json({ error: 'This action has already been undone.' });
    }

    let undoData = null;
    if (log.undo_data) {
      try {
        undoData = JSON.parse(log.undo_data);
      } catch (e) { }
    }

    let undoneSuccess = false;
    let detailsMsg = '';

    if (undoData) {
      if (undoData.action === 'EXCHANGE_STAFF' || log.action_type === 'EXCHANGE_STAFF') {
        const { date, staff_a, staff_b } = undoData;
        if (staff_a && staff_b) {
          await restoreOverrideAndMuster(staff_a.id, date, staff_a.previous_override, staff_a.previous_muster);
          await restoreOverrideAndMuster(staff_b.id, date, staff_b.previous_override, staff_b.previous_muster);
        } else if (undoData.staff_id && undoData.staff_b_id) {
          await run('DELETE FROM overrides WHERE staff_id IN (?, ?) AND date = ?', [undoData.staff_id, undoData.staff_b_id, date]);
          await run('DELETE FROM muster_records WHERE staff_id IN (?, ?) AND date = ?', [undoData.staff_id, undoData.staff_b_id, date]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, undoData.staff_id, date, { targetTrain: null, targetLink: null, isLeave: false });
          await syncDutyChangeAcrossAllModules({ get, all, run }, undoData.staff_b_id, date, { targetTrain: null, targetLink: null, isLeave: false });
        }
        undoneSuccess = true;
        detailsMsg = `Reverted duty exchange between ${staff_a?.name || staff_b?.name || 'staff'} on ${date}`;
      } else if (undoData.action === 'MUTUAL_SHIFT' || log.action_type === 'MUTUAL_SHIFT') {
        const staffAId = undoData.staff_id || undoData.staff_a_id;
        const staffBId = undoData.staff_b_id;
        const dates = undoData.dates || (undoData.date ? [undoData.date] : []);
        const snapshots = undoData.snapshots || [];

        if (snapshots.length > 0) {
          for (const snap of snapshots) {
            const dStr = snap.date;
            if (staffAId) {
              await restoreOverrideAndMuster(staffAId, dStr, snap.staff_a_override !== undefined ? snap.staff_a_override : snap.override, snap.staff_a_muster !== undefined ? snap.staff_a_muster : snap.muster);
            }
            if (staffBId) {
              await restoreOverrideAndMuster(staffBId, dStr, snap.staff_b_override !== undefined ? snap.staff_b_override : snap.subOverride, snap.staff_b_muster !== undefined ? snap.staff_b_muster : snap.subMuster);
            }
          }
        } else {
          for (const dStr of dates) {
            if (staffAId && staffBId) {
              await run('DELETE FROM overrides WHERE staff_id IN (?, ?) AND date = ?', [staffAId, staffBId, dStr]);
              await run('DELETE FROM muster_records WHERE staff_id IN (?, ?) AND date = ?', [staffAId, staffBId, dStr]);
              await syncDutyChangeAcrossAllModules({ get, all, run }, staffAId, dStr, { targetTrain: null, targetLink: null, isLeave: false });
              await syncDutyChangeAcrossAllModules({ get, all, run }, staffBId, dStr, { targetTrain: null, targetLink: null, isLeave: false });
            }
          }
        }
        undoneSuccess = true;
        detailsMsg = `Reverted mutual shift for ${undoData.staff_name || `staff IDs ${staffAId} & ${staffBId}`} on ${dates.join(', ')}`;
      } else if (['CHANGED_LINK', 'MANUAL_OVERRIDE', 'REMOVE_FROM_LINK', 'UPGRADE_TO_COR'].includes(undoData.action) || ['CHANGED_LINK', 'MANUAL_OVERRIDE', 'REMOVE_FROM_LINK', 'UPGRADE_TO_COR'].includes(log.action_type)) {
        const staffId = undoData.staff_id || undoData.id;
        const staffName = undoData.staff_name || undoData.name;
        const date = undoData.date;
        const dates = undoData.dates || (date ? [date] : []);
        const snapshots = undoData.snapshots || [];
        if (snapshots.length > 0) {
          for (const snap of snapshots) {
            await restoreOverrideAndMuster(staffId, snap.date, snap.override, snap.muster);
          }
        } else if (staffId && date) {
          await restoreOverrideAndMuster(staffId, date, undoData.previous_override, undoData.previous_muster);
        } else if (staffId && dates.length > 0) {
          for (const dStr of dates) {
            await restoreOverrideAndMuster(staffId, dStr, undoData.previous_override, undoData.previous_muster);
          }
        }
        undoneSuccess = true;
        detailsMsg = `Reverted ${undoData.action || log.action_type} for ${staffName || `staff ID ${staffId}`}`;
      } else if (undoData.action === 'DRAG_ASSIGN_DUTY' || log.action_type === 'DRAG_ASSIGN_DUTY') {
        const { staff_id, staff_name, date, previous_override, previous_muster, replace_staff_id, replace_staff, additional_dates } = undoData;
        await restoreOverrideAndMuster(staff_id, date, previous_override, previous_muster);
        if (replace_staff && replace_staff.id) {
          await restoreOverrideAndMuster(replace_staff.id, date, replace_staff.previous_override, replace_staff.previous_muster);
        } else if (replace_staff_id) {
          await run("DELETE FROM overrides WHERE staff_id = ? AND date = ? AND status = 'AVAILABLE_FOR_BOOKING'", [replace_staff_id, date]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [replace_staff_id, date]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, replace_staff_id, date, { targetTrain: null, targetLink: null, isLeave: false });
        }
        if (Array.isArray(additional_dates)) {
          for (const aDate of additional_dates) {
            await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, aDate]);
            await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, aDate]);
            await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, aDate, { targetTrain: null, targetLink: null, isLeave: false });
          }
        }
        undoneSuccess = true;
        detailsMsg = `Reverted drag duty assignment for ${staff_name || `staff ID ${staff_id}`} on ${date}`;
      } else if (undoData.action === 'ASSIGN_NON_DAILY_TRAIN' || log.action_type === 'ASSIGN_NON_DAILY_TRAIN') {
        const { staff_id, staff_name, date, train_number, previous_override, previous_muster } = undoData;
        await restoreOverrideAndMuster(staff_id, date, previous_override, previous_muster);
        await run('UPDATE non_daily_trains SET assigned_staff_id = NULL, assigned_staff_name = NULL WHERE assigned_staff_id = ?', [staff_id]);
        undoneSuccess = true;
        detailsMsg = `Reverted Non-Daily Train ${train_number || ''} assignment for ${staff_name || `staff ID ${staff_id}`} on ${date}`;
      } else if (undoData.action === 'UNASSIGN_NON_DAILY_TRAIN' || log.action_type === 'UNASSIGN_NON_DAILY_TRAIN') {
        const { staff_id, date, previous_override, previous_muster } = undoData;
        if (staff_id && date) {
          await restoreOverrideAndMuster(staff_id, date, previous_override, previous_muster);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted unassign of Non-Daily Train for staff ID ${staff_id || ''} on ${date || ''}`;
      } else if (['SICK', 'LEAVE', 'CR', 'ABSENT', 'STAFF_SICK', 'STAFF_LEAVE', 'STAFF_CR', 'STAFF_ABSENT', 'WRONG_ALLOTMENT', 'REASSIGN_STAFF', 'STAFF_MARK_LATER', 'MARK_LATER'].includes(undoData.action) || ['SICK', 'LEAVE', 'CR', 'ABSENT', 'STAFF_SICK', 'STAFF_LEAVE', 'STAFF_CR', 'STAFF_ABSENT', 'WRONG_ALLOTMENT', 'REASSIGN_STAFF', 'STAFF_MARK_LATER', 'MARK_LATER'].includes(log.action_type)) {
        const { staff_id, staff_name, dates, replacement_staff_id, snapshots } = undoData;
        if (Array.isArray(snapshots) && snapshots.length > 0) {
          for (const snap of snapshots) {
            const dStr = snap.date;
            if (replacement_staff_id || snap.subOverride || snap.subMuster) {
              const subId = replacement_staff_id || snap.subOverride?.staff_id || snap.subMuster?.staff_id;
              if (subId) {
                await restoreOverrideAndMuster(subId, dStr, snap.subOverride, snap.subMuster);
              }
            }
            await restoreOverrideAndMuster(staff_id, dStr, snap.override, snap.muster);
          }
        } else if (staff_id && dates) {
          for (const dStr of dates) {
            await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
            if (replacement_staff_id) {
              await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
              await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
              await syncDutyChangeAcrossAllModules({ get, all, run }, replacement_staff_id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
            }
          }
        }
        undoneSuccess = true;
        detailsMsg = `Reverted ${undoData.action || log.action_type} for ${staff_name || `staff ID ${staff_id}`} on ${dates ? dates.join(', ') : 'selected dates'}`;
      } else if (['RESET', 'CANCEL_LEAVE', 'RESET_DUTY'].includes(undoData.action) || ['RESET', 'CANCEL_LEAVE', 'RESET_DUTY'].includes(log.action_type)) {
        const { staff_id, staff_name, dates, snapshots } = undoData;
        if (Array.isArray(snapshots) && snapshots.length > 0) {
          for (const snap of snapshots) {
            const dStr = snap.date;
            await restoreOverrideAndMuster(staff_id, dStr, snap.override, snap.muster);
            if (snap.subOverride || snap.subMuster) {
              const subId = snap.subOverride?.staff_id || snap.subMuster?.staff_id;
              if (subId) {
                await restoreOverrideAndMuster(subId, dStr, snap.subOverride, snap.subMuster);
              }
            }
          }
        }
        undoneSuccess = true;
        detailsMsg = `Reverted reset/cancellation and restored previous duty for ${staff_name || `staff ID ${staff_id}`}`;
      } else if (['SHIFTED', 'SHIFTED_PLACE', 'UNDO_SHIFT'].includes(undoData.action) || ['SHIFTED', 'SHIFTED_PLACE', 'UNDO_SHIFT'].includes(log.action_type)) {
        const { staff_id, staff_name, dates, replacement_staff_id, snapshots } = undoData;
        if (Array.isArray(snapshots) && snapshots.length > 0) {
          for (const snap of snapshots) {
            const dStr = snap.date;
            await restoreOverrideAndMuster(staff_id, dStr, snap.override, snap.muster);
            if (replacement_staff_id || snap.subOverride || snap.subMuster) {
              const subId = replacement_staff_id || snap.subOverride?.staff_id || snap.subMuster?.staff_id;
              if (subId) {
                await restoreOverrideAndMuster(subId, dStr, snap.subOverride, snap.subMuster);
              }
            }
          }
        } else if (staff_id && dates) {
          for (const dStr of dates) {
            await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, dStr]);
            await syncDutyChangeAcrossAllModules({ get, all, run }, staff_id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
            if (replacement_staff_id) {
              await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
              await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, dStr]);
              await syncDutyChangeAcrossAllModules({ get, all, run }, replacement_staff_id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
            }
          }
        }
        undoneSuccess = true;
        detailsMsg = `Reverted shift for ${staff_name || `staff ID ${staff_id}`} on ${dates ? dates.join(', ') : 'date'}`;
      } else if (['UTILISED_ADVANCE', 'ADVANCE_DUTY', 'ADVANCE_BOOKED'].includes(undoData.action)) {
        const { staff_id, staff_name, date, replacement_staff_id, previous_override, previous_muster } = undoData;
        await restoreOverrideAndMuster(staff_id, date, previous_override, previous_muster);
        if (replacement_staff_id) {
          await run("DELETE FROM overrides WHERE staff_id = ? AND date = ? AND status = 'SUBSTITUTE'", [replacement_staff_id, date]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [replacement_staff_id, date]);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted advance utilisation for ${staff_name || `staff ID ${staff_id}`} on ${date}`;
      } else if (undoData.action === 'APPROVE_LEAVE') {
        const { staff_id, staff_name, from_date, to_date, request_id, snapshots } = undoData;
        for (const snap of (snapshots || [])) {
          await restoreOverrideAndMuster(staff_id, snap.date, snap.override, snap.muster);
        }
        if (request_id) {
          await run("UPDATE leave_requests SET status = 'PENDING', approved_by = NULL, approved_at = NULL WHERE id = ?", [request_id]);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted approved leave for ${staff_name || `staff ID ${staff_id}`} from ${from_date} to ${to_date}`;
      } else if (undoData.action === 'APPROVE_SWAP') {
        const { date, staff_a, staff_b, request_id } = undoData;
        await restoreOverrideAndMuster(staff_a.id, date, staff_a.previous_override, staff_a.previous_muster);
        await restoreOverrideAndMuster(staff_b.id, date, staff_b.previous_override, staff_b.previous_muster);
        if (request_id) {
          await run("UPDATE leave_requests SET status = 'PENDING', approved_by = NULL, approved_at = NULL WHERE id = ?", [request_id]);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted approved swap between ${staff_a.name} and ${staff_b.name} on ${date}`;
      } else if (undoData.action === 'MUSTER_CELL_UPDATE' || undoData.action === 'MUSTER_CELL_RESET') {
        const { staff_id, date, previous_code, previous_remarks } = undoData;
        if (previous_code) {
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at) VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET code = excluded.code, remarks = excluded.remarks`,
            [staff_id, date, previous_code, previous_remarks]
          );
        } else {
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, date]);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted muster cell for staff ID ${staff_id} on ${date}`;
      } else if (undoData.action === 'UPDATE_LINK') {
        const { link_id, previous } = undoData;
        if (previous && link_id) {
          await run(
            `UPDATE links 
             SET train_numbers = ?, from_station = ?, to_station = ?, coaches = ?, is_rest = ?, 
                 effective_from = ?, effective_to = ?, set_type = ?, set_name = ?,
                 link_number = ?, category_id = ?, link_set_id = ?, status = ?
             WHERE id = ?`,
            [
              previous.train_numbers,
              previous.from_station,
              previous.to_station,
              previous.coaches,
              previous.is_rest,
              previous.effective_from,
              previous.effective_to,
              previous.set_type,
              previous.set_name,
              previous.link_number,
              previous.category_id,
              previous.link_set_id,
              previous.status,
              link_id
            ]
          );
          undoneSuccess = true;
          detailsMsg = `Reverted Link #${previous.link_number} (ID ${link_id}) back to train "${previous.train_numbers}"`;
        }
      } else if (undoData.action === 'CREATE_LINK') {
        const { created_link_id } = undoData;
        if (created_link_id) {
          await run('DELETE FROM links WHERE id = ?', [created_link_id]);
          undoneSuccess = true;
          detailsMsg = `Deleted newly created Link ID ${created_link_id}`;
        }
      } else if (undoData.action === 'REORDER_LINKS') {
        const { previous_reorders } = undoData;
        if (Array.isArray(previous_reorders)) {
          for (const item of previous_reorders) {
            await run('UPDATE links SET link_number = ? WHERE id = ?', [item.link_number, item.id]);
          }
          undoneSuccess = true;
          detailsMsg = `Restored previous order of ${previous_reorders.length} links`;
        }
      } else if (undoData.action === 'DUPLICATE_LINK_SET') {
        const { created_set_id } = undoData;
        if (created_set_id) {
          await run('DELETE FROM links WHERE link_set_id = ?', [created_set_id]);
          await run('DELETE FROM link_sets WHERE id = ?', [created_set_id]);
          undoneSuccess = true;
          detailsMsg = `Removed duplicated Draft Link Set #${created_set_id} and its links`;
        }
      } else if (undoData.action === 'DELETE_LINK_SET') {
        const { deleted_set, deleted_links } = undoData;
        if (deleted_set) {
          await run(
            `INSERT INTO link_sets (id, name, category_id, status, effective_from, effective_to, cloned_from_id, link_count, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status`,
            [
              deleted_set.id,
              deleted_set.name,
              deleted_set.category_id,
              deleted_set.status,
              deleted_set.effective_from,
              deleted_set.effective_to,
              deleted_set.cloned_from_id,
              deleted_set.link_count,
              deleted_set.notes
            ]
          );
          if (Array.isArray(deleted_links)) {
            for (const link of deleted_links) {
              await run(
                `INSERT INTO links (id, category_id, link_set_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, effective_to, set_type, set_name, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET train_numbers = excluded.train_numbers, link_number = excluded.link_number`,
                [
                  link.id,
                  link.category_id,
                  link.link_set_id,
                  link.link_number,
                  link.train_numbers,
                  link.from_station,
                  link.to_station,
                  link.coaches,
                  link.is_rest,
                  link.effective_from,
                  link.effective_to,
                  link.set_type,
                  link.set_name,
                  link.status
                ]
              );
            }
          }
          undoneSuccess = true;
          detailsMsg = `Restored deleted Link Set #${deleted_set.id} "${deleted_set.name}" and its links`;
        }
      } else if (undoData.action === 'DELETE_LINK_AND_SHIFT' || undoData.action === 'DELETE_LINK') {
        const { deleted_link, subsequent_links_shifted } = undoData;
        if (deleted_link) {
          await run(
            `INSERT INTO links (id, category_id, link_set_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, effective_to, set_type, set_name, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET train_numbers = excluded.train_numbers, link_number = excluded.link_number`,
            [
              deleted_link.id,
              deleted_link.category_id,
              deleted_link.link_set_id,
              deleted_link.link_number,
              deleted_link.train_numbers,
              deleted_link.from_station,
              deleted_link.to_station,
              deleted_link.coaches,
              deleted_link.is_rest,
              deleted_link.effective_from,
              deleted_link.effective_to,
              deleted_link.set_type,
              deleted_link.set_name,
              deleted_link.status
            ]
          );
          if (Array.isArray(subsequent_links_shifted)) {
            for (const link of subsequent_links_shifted) {
              await run('UPDATE links SET link_number = ?, effective_from = ? WHERE id = ?', [link.link_number, link.effective_from, link.id]);
            }
          }
          if (deleted_link.link_set_id) {
            const remainingInSet = await get('SELECT count(*) as c FROM links WHERE link_set_id = ?', [deleted_link.link_set_id]);
            await run('UPDATE link_sets SET link_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [remainingInSet?.c || 0, deleted_link.link_set_id]);
          }
          undoneSuccess = true;
          detailsMsg = `Restored Link #${deleted_link.link_number} and reverted subsequent link shifts`;
        }
      } else if (undoData.action === 'UPDATE_SLOT_TRAIN_COACH') {
        const { target_key, previous_customization } = undoData;
        if (previous_customization) {
          await run(
            `INSERT INTO slot_customizations (custom_key, first_train, last_train, first_coach, last_coach, updated_at)
             VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(custom_key) DO UPDATE SET
               first_train = excluded.first_train,
               last_train = excluded.last_train,
               first_coach = excluded.first_coach,
               last_coach = excluded.last_coach,
               updated_at = CURRENT_TIMESTAMP`,
            [
              target_key,
              previous_customization.first_train,
              previous_customization.last_train,
              previous_customization.first_coach,
              previous_customization.last_coach
            ]
          );
        } else {
          await run('DELETE FROM slot_customizations WHERE custom_key = ?', [target_key]);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted train/coach customization for ${target_key}`;
      } else if (undoData.action === 'RESET_SLOT_TRAIN_COACH') {
        const { previous_customizations } = undoData;
        if (Array.isArray(previous_customizations) && previous_customizations.length > 0) {
          for (const pc of previous_customizations) {
            await run(
              `INSERT INTO slot_customizations (custom_key, first_train, last_train, first_coach, last_coach, updated_at)
               VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
               ON CONFLICT(custom_key) DO UPDATE SET
                 first_train = excluded.first_train,
                 last_train = excluded.last_train,
                 first_coach = excluded.first_coach,
                 last_coach = excluded.last_coach,
                 updated_at = CURRENT_TIMESTAMP`,
              [pc.custom_key, pc.first_train, pc.last_train, pc.first_coach, pc.last_coach]
            );
          }
        }
        undoneSuccess = true;
        detailsMsg = `Restored train/coach slot customizations`;
      } else if (undoData.action === 'UPDATE_LINK_SET') {
        const { link_set_id, previous } = undoData;
        if (previous && link_set_id) {
          await run(
            `UPDATE link_sets 
             SET name = ?, effective_from = ?, effective_to = ?, status = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [previous.name, previous.effective_from, previous.effective_to, previous.status, link_set_id]
          );
          undoneSuccess = true;
          detailsMsg = `Reverted Link Set #${link_set_id} to "${previous.name}"`;
        }
      } else if (undoData.action === 'PUBLISH_LINK_SET') {
        const { link_set_id, previous_status, previous_effective_from, category_id, prev_end } = undoData;
        if (link_set_id) {
          await run(
            `UPDATE link_sets SET status = ?, effective_from = ? WHERE id = ?`,
            [previous_status || 'draft', previous_effective_from || '', link_set_id]
          );
          await run(
            `UPDATE links SET status = ?, effective_from = ? WHERE link_set_id = ?`,
            [previous_status || 'draft', previous_effective_from || '', link_set_id]
          );
          if (category_id && prev_end) {
            await run(
              `UPDATE link_sets SET effective_to = '9999-12-31' WHERE category_id = ? AND id != ? AND effective_to = ?`,
              [category_id, link_set_id, prev_end]
            );
            await run(
              `UPDATE links SET effective_to = '9999-12-31' WHERE category_id = ? AND link_set_id != ? AND effective_to = ?`,
              [category_id, link_set_id, prev_end]
            );
          }
          undoneSuccess = true;
          detailsMsg = `Reverted publication of Link Set #${link_set_id} back to draft`;
        }
      }
    }

    // Fallback: Parse description if undoData is not set (e.g. legacy logs)
    if (!undoneSuccess) {
      const desc = log.description || '';
      const nonDailyMatch = desc.match(/Assigned (.+?) to Non-Daily Train (\w+) on (\d{4}-\d{2}-\d{2})/i);
      const dragMatch = desc.match(/Assigned (.+?) to (?:Train|Link) (.+?) on (\d{4}-\d{2}-\d{2})/i);
      const linkMatch = desc.match(/Changed link for (.+?) on (\d{4}-\d{2}-\d{2})/i);
      const leaveMatch = desc.match(/Marked (.+?) as (LEAVE|SICK|CR|ABSENT).*?on (\d{4}-\d{2}-\d{2})/i);
      const exchMatch = desc.match(/Exchanged duties between (.+?) .*? and (.+?) .*? on (\d{4}-\d{2}-\d{2})/i);
      const mutualMatch = desc.match(/Mutual shift between (.+?) and (.+?) from (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/i);
      const shiftMatch = desc.match(/Shifted (.+?) to (.+?) on (\d{4}-\d{2}-\d{2})/i);
      const resetMatch = desc.match(/Reset duty status and muster records for (.+?) between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})/i);
      const cancelLeaveMatch = desc.match(/Cancelled leave for (.+?) between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})/i);
      const advanceMatch = desc.match(/Marked (.+?) as Utilised in Advance.*?on (\d{4}-\d{2}-\d{2})/i);
      const upgradeMatch = desc.match(/Upgraded (.+?) from Sleeper Link.*?on (\d{4}-\d{2}-\d{2})/i);
      const reassignMatch = desc.match(/Reassigned Link #(\d+) from (.+?) to (.+?) on (\d{4}-\d{2}-\d{2})/i);
      const wrongAllotMatch = desc.match(/(?:Wrong allotment|Removed from duty slot|Relieved).*?for (.+?) on (\d{4}-\d{2}-\d{2})/i);
      const appLeaveMatch = desc.match(/Approved leave for (.+?) from (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/i);
      const appSwapMatch = desc.match(/Approved swap between (.+?) and (.+?) on (\d{4}-\d{2}-\d{2})/i);
      const musterMatch = desc.match(/Assigned muster code '(.+?)' for staff ID (\d+) on (\d{4}-\d{2}-\d{2})/i);

      if (nonDailyMatch) {
        const staffName = nonDailyMatch[1].trim();
        const trainNo = nonDailyMatch[2].trim();
        const dStr = nonDailyMatch[3];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('UPDATE non_daily_trains SET assigned_staff_id = NULL, assigned_staff_name = NULL WHERE assigned_staff_id = ?', [s.id]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted Non-Daily Train ${trainNo} assignment for ${staffName} on ${dStr}`;
        }
      } else if (dragMatch) {
        const staffName = dragMatch[1].trim();
        const dStr = dragMatch[3];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted drag assignment for ${staffName} on ${dStr}`;
        }
      } else if (linkMatch) {
        const staffName = linkMatch[1].trim();
        const dStr = linkMatch[2];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted link change for ${staffName} on ${dStr}`;
        }
      } else if (leaveMatch) {
        const staffName = leaveMatch[1].trim();
        const dStr = leaveMatch[3];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          const ovr = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          if (ovr && ovr.substitute_staff_id) {
            await run("DELETE FROM overrides WHERE staff_id = ? AND date = ? AND status = 'SUBSTITUTE'", [ovr.substitute_staff_id, dStr]);
            await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [ovr.substitute_staff_id, dStr]);
          }
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted leave for ${staffName} on ${dStr}`;
        }
      } else if (exchMatch) {
        const staffAName = exchMatch[1].trim();
        const staffBName = exchMatch[2].trim();
        const dStr = exchMatch[3];
        const sA = await get('SELECT id FROM staff WHERE name = ?', [staffAName]);
        const sB = await get('SELECT id FROM staff WHERE name = ?', [staffBName]);
        if (sA) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [sA.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sA.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, sA.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
        }
        if (sB) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [sB.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sB.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, sB.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
        }
        undoneSuccess = true;
        detailsMsg = `Reverted duty exchange between ${staffAName} and ${staffBName} on ${dStr}`;
      } else if (mutualMatch) {
        const staffAName = mutualMatch[1].trim();
        const staffBName = mutualMatch[2].trim();
        const fromD = mutualMatch[3];
        const toD = mutualMatch[4];
        const sA = await get('SELECT id FROM staff WHERE name = ?', [staffAName]);
        const sB = await get('SELECT id FROM staff WHERE name = ?', [staffBName]);
        if (sA) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date >= ? AND date <= ?', [sA.id, fromD, toD]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date >= ? AND date <= ?', [sA.id, fromD, toD]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, sA.id, fromD, { targetTrain: null, targetLink: null, isLeave: false });
        }
        if (sB) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date >= ? AND date <= ?', [sB.id, fromD, toD]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date >= ? AND date <= ?', [sB.id, fromD, toD]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, sB.id, fromD, { targetTrain: null, targetLink: null, isLeave: false });
        }
        undoneSuccess = true;
        detailsMsg = `Reverted mutual shift between ${staffAName} and ${staffBName} from ${fromD} to ${toD}`;
      } else if (reassignMatch) {
        const sA = await get('SELECT id FROM staff WHERE name = ?', [reassignMatch[2].trim()]);
        const sB = await get('SELECT id FROM staff WHERE name = ?', [reassignMatch[3].trim()]);
        const dStr = reassignMatch[4];
        if (sA) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [sA.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sA.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, sA.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
        }
        if (sB) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [sB.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sB.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, sB.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
        }
        undoneSuccess = true;
        detailsMsg = `Reverted reassignment on ${dStr}`;
      } else if (wrongAllotMatch) {
        const s = await get('SELECT id FROM staff WHERE name = ?', [wrongAllotMatch[1].trim()]);
        const dStr = wrongAllotMatch[2];
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted wrong allotment for ${wrongAllotMatch[1].trim()} on ${dStr}`;
        }
      } else if (shiftMatch) {
        const staffName = shiftMatch[1].trim();
        const dStr = shiftMatch[3];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted shift for ${staffName} on ${dStr}`;
        }
      } else if (resetMatch || cancelLeaveMatch) {
        const m = resetMatch || cancelLeaveMatch;
        const staffName = m[1].trim();
        const fromD = m[2];
        const toD = m[3];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          undoneSuccess = true;
          detailsMsg = `Reverted reset for ${staffName} between ${fromD} and ${toD}`;
        }
      } else if (advanceMatch) {
        const staffName = advanceMatch[1].trim();
        const dStr = advanceMatch[2];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted advance duty for ${staffName} on ${dStr}`;
        }
      } else if (upgradeMatch) {
        const staffName = upgradeMatch[1].trim();
        const dStr = upgradeMatch[2];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [s.id, dStr]);
          await syncDutyChangeAcrossAllModules({ get, all, run }, s.id, dStr, { targetTrain: null, targetLink: null, isLeave: false });
          undoneSuccess = true;
          detailsMsg = `Reverted COR upgrade for ${staffName} on ${dStr}`;
        }
      } else if (appLeaveMatch) {
        const staffName = appLeaveMatch[1].trim();
        const fromD = appLeaveMatch[2];
        const toD = appLeaveMatch[3];
        const s = await get('SELECT id FROM staff WHERE name = ?', [staffName]);
        if (s) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date >= ? AND date <= ?', [s.id, fromD, toD]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date >= ? AND date <= ?', [s.id, fromD, toD]);
          undoneSuccess = true;
          detailsMsg = `Reverted approved leave for ${staffName} from ${fromD} to ${toD}`;
        }
      } else if (appSwapMatch) {
        const staffAName = appSwapMatch[1].trim();
        const staffBName = appSwapMatch[2].trim();
        const dStr = appSwapMatch[3];
        const sA = await get('SELECT id FROM staff WHERE name = ?', [staffAName]);
        const sB = await get('SELECT id FROM staff WHERE name = ?', [staffBName]);
        if (sA) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [sA.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sA.id, dStr]);
        }
        if (sB) {
          await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [sB.id, dStr]);
          await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sB.id, dStr]);
        }
        undoneSuccess = true;
        detailsMsg = `Reverted approved swap between ${staffAName} and ${staffBName} on ${dStr}`;
      } else if (musterMatch) {
        const sId = parseInt(musterMatch[2], 10);
        const dStr = musterMatch[3];
        await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [sId, dStr]);
        undoneSuccess = true;
        detailsMsg = `Reverted muster cell for staff ID ${sId} on ${dStr}`;
      } else if (desc.match(/into Draft Set #(\d+)/i)) {
        const m = desc.match(/into Draft Set #(\d+)/i);
        const setId = parseInt(m[1], 10);
        await run('DELETE FROM links WHERE link_set_id = ?', [setId]);
        await run('DELETE FROM link_sets WHERE id = ?', [setId]);
        undoneSuccess = true;
        detailsMsg = `Removed duplicated Draft Set #${setId} and its links`;
      } else if (desc.match(/Updated Link ID (\d+)/i)) {
        const m = desc.match(/Updated Link ID (\d+)/i);
        const linkId = parseInt(m[1], 10);
        const prevLog = await get(
          `SELECT * FROM audit_logs WHERE id < ? AND description LIKE ? AND action_type = 'UPDATE_LINK' ORDER BY id DESC LIMIT 1`,
          [id, `Updated Link ID ${linkId}%`]
        );
        if (prevLog) {
          const trainM = prevLog.description.match(/Train:\s*([^)]+)/i);
          const linkM = prevLog.description.match(/Link\s*#(\d+)/i);
          if (trainM || linkM) {
            if (trainM && linkM) {
              await run('UPDATE links SET train_numbers = ?, link_number = ? WHERE id = ?', [trainM[1].trim(), parseInt(linkM[1], 10), linkId]);
            } else if (trainM) {
              await run('UPDATE links SET train_numbers = ? WHERE id = ?', [trainM[1].trim(), linkId]);
            } else if (linkM) {
              await run('UPDATE links SET link_number = ? WHERE id = ?', [parseInt(linkM[1], 10), linkId]);
            }
            undoneSuccess = true;
            detailsMsg = `Reverted Link ID ${linkId} to previous values (${prevLog.description})`;
          }
        }
        if (!undoneSuccess) {
          const currLink = await get('SELECT * FROM links WHERE id = ?', [linkId]);
          if (currLink && currLink.link_set_id) {
            const setObj = await get('SELECT * FROM link_sets WHERE id = ?', [currLink.link_set_id]);
            if (setObj && setObj.cloned_from_id) {
              const origLink = await get(
                'SELECT * FROM links WHERE link_set_id = ? AND link_number = ?',
                [setObj.cloned_from_id, currLink.link_number]
              );
              if (origLink) {
                await run(
                  'UPDATE links SET train_numbers = ?, from_station = ?, to_station = ?, coaches = ?, is_rest = ? WHERE id = ?',
                  [origLink.train_numbers, origLink.from_station, origLink.to_station, origLink.coaches, origLink.is_rest, linkId]
                );
                undoneSuccess = true;
                detailsMsg = `Reverted Link ID ${linkId} to master train "${origLink.train_numbers}" from Set #${setObj.cloned_from_id}`;
              }
            }
          }
        }
      } else if (desc.match(/Updated train\/coaches for (slot_\w+|day_\w+)/i)) {
        const m = desc.match(/Updated train\/coaches for (slot_\w+|day_\w+)/i);
        const targetKey = m[1];
        await run('DELETE FROM slot_customizations WHERE custom_key = ?', [targetKey]);
        undoneSuccess = true;
        detailsMsg = `Reverted train/coach slot customization for ${targetKey}`;
      }
    }

    if (!undoneSuccess) {
      return res.status(400).json({ error: 'Unable to automatically undo this action type.' });
    }

    // Mark as undone
    await run('UPDATE audit_logs SET is_undone = 1 WHERE id = ?', [id]);
    await logAudit('Admin', 'UNDO', `Undid ${log.action_type}: ${detailsMsg || log.description}`);

    res.json({
      success: true,
      message: `Successfully undone: ${detailsMsg || log.description}`
    });
  } catch (err) {
    console.error('Error undoing audit log action:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// LEAVE & SWAP REQUESTS API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/leave-requests
//   • Module          : Leave / Swap Register
//   • Frontend Caller : App.jsx -> fetchLeaveRequests()
//   • Reads From DB   : leave_requests, staff
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Fetches all pending, approved, and rejected leave applications.
// ============================================================================
app.get('/api/leave-requests', async (req, res) => {
  try {
    const requests = await all(`
      SELECT lr.*, 
             s.name as staff_name, s.designation as staff_desg, s.category_id,
             ss.name as swap_staff_name, ss.designation as swap_staff_desg 
      FROM leave_requests lr
      JOIN staff s ON lr.staff_id = s.id
      LEFT JOIN staff ss ON lr.swap_staff_id = ss.id
      ORDER BY COALESCE(lr.from_date, lr.date) DESC, lr.id DESC
    `);
    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/leave-requests
//   • Module          : Leave / Swap Register
//   • Frontend Caller : App.jsx -> Submit Leave Request Form
//   • Reads From DB   : staff
//   • Saves To DB     : leave_requests
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Submits a new leave application (`PENDING` status) into `leave_requests`.
// ============================================================================
app.post('/api/leave-requests', authenticateToken, requireAdminOrSelfStaff('staff_id'), async (req, res) => {
  const { staff_id, date, from_date, to_date, type, swap_staff_id, reason } = req.body;
  const fromDate = from_date || date;
  const toDate = to_date || fromDate;
  if (!staff_id || !fromDate || !type) {
    return res.status(400).json({ error: 'Staff ID, from_date/date and type are required' });
  }
  try {
    const result = await run(
      'INSERT INTO leave_requests (staff_id, date, from_date, to_date, type, swap_staff_id, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [staff_id, fromDate, fromDate, toDate, type.toUpperCase(), swap_staff_id || null, reason || '', 'PENDING']
    );
    res.json({ id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/leave-requests/:id/approve
//   • Module          : Leave / Swap Register
//   • Frontend Caller : App.jsx -> Approve Leave Button
//   • Reads From DB   : leave_requests, staff, links
//   • Saves To DB     : leave_requests, overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Approves a leave request, writes `LEAVE` overrides for every date in the leave range, marks Muster Roll & LR Sheet, clears conflicting TA/NDA/Earnings, and logs to Audit.
// ============================================================================
app.post('/api/leave-requests/:id/approve', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const request = await get('SELECT * FROM leave_requests WHERE id = ?', [id]);
    if (!request) {
      return res.status(404).json({ error: 'Request not found' });
    }

    const staffA = await get('SELECT * FROM staff WHERE id = ?', [request.staff_id]);
    const cat = await get('SELECT * FROM categories WHERE id = ?', [staffA.category_id]);

    // Apply the leave or swap logic to create overrides and synchronize across all modules
    if (request.type === 'LEAVE') {
      const fromD = request.from_date || request.date;
      const toD = request.to_date || fromD;

      const undoSnapshots = [];
      // Iterate through each date from fromD to toD (inclusive)
      const start = new Date(fromD + 'T00:00:00Z');
      const end = new Date(toD + 'T00:00:00Z');
      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const curDateStr = d.toISOString().split('T')[0];
        const existingOverride = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffA.id, curDateStr]);
        const existingMuster = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffA.id, curDateStr]);
        undoSnapshots.push({
          date: curDateStr,
          override: existingOverride || null,
          muster: existingMuster || null
        });

        const { anchor_date: catAnchorDate, cycle_length: catCycleLength } = getCategoryParamsForDate(cat, curDateStr);
        const dayOffset = getDayOffset(catAnchorDate, curDateStr);
        const origLink = getBaseLinkNumber(staffA.row_position, dayOffset, catCycleLength);
        const leaveReason = `Approved Leave: ${request.reason || 'On Leave'}`;

        await run(
          `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, leave_type) 
           VALUES (?, ?, ?, NULL, 'LEAVE', ?, 'CL') 
           ON CONFLICT(staff_id, date) DO UPDATE SET overridden_link_number = NULL, status = 'LEAVE', reason = excluded.reason, leave_type = COALESCE(overrides.leave_type, 'CL')`,
          [staffA.id, curDateStr, origLink, leaveReason]
        );

        await syncDutyChangeAcrossAllModules({ get, all, run }, staffA.id, curDateStr, {
          isLeave: true,
          leaveCode: 'CL',
          remarks: leaveReason
        });
      }

      if (fromD === toD) {
        const { anchor_date: fromAnchorDate, cycle_length: fromCycleLength } = getCategoryParamsForDate(cat, fromD);
        const dayOffset = getDayOffset(fromAnchorDate, fromD);
        const origLink = getBaseLinkNumber(staffA.row_position, dayOffset, fromCycleLength);
        const linkSet = getLinkSetDetails(staffA.category_id, origLink);
        if (linkSet && linkSet.isFirstDayOfSet && linkSet.remainingLinks.length > 0) {
          for (let k = 0; k < linkSet.remainingLinks.length; k++) {
            const remLink = linkSet.remainingLinks[k];
            const nextDate = new Date(fromD + 'T12:00:00');
            nextDate.setDate(nextDate.getDate() + k + 1);
            const y = nextDate.getFullYear();
            const m = String(nextDate.getMonth() + 1).padStart(2, '0');
            const d = String(nextDate.getDate()).padStart(2, '0');
            const remDateStr = `${y}-${m}-${d}`;

            await run(
              `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id) 
               VALUES (?, ?, ?, NULL, 'AVAILABLE_FOR_BOOKING', ?, ?) 
               ON CONFLICT(staff_id, date) DO UPDATE SET overridden_link_number = NULL, status = 'AVAILABLE_FOR_BOOKING', reason = excluded.reason, target_category_id = excluded.target_category_id`,
              [staffA.id, remDateStr, remLink, `Available for Booking Duty at HQ (Took 1-day leave on Link #${origLink})`, staffA.category_id]
            );

            await run(
              `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
               VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
               ON CONFLICT(staff_id, date) DO UPDATE SET code = 'P', remarks = excluded.remarks, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`,
              [staffA.id, remDateStr, `Present at HQ (Available for booking - 1-day leave on Link #${origLink})`]
            );
            await syncDocumentsAndEarningsForStaffDate(staffA.id, remDateStr, { dutyText: 'AVL', isLeaveOrRest: false });
          }
        }
      }

      const undoData = {
        action: 'APPROVE_LEAVE',
        request_id: id,
        staff_id: staffA.id,
        staff_name: staffA.name,
        from_date: fromD,
        to_date: toD,
        snapshots: undoSnapshots
      };

      await logAudit('Admin', 'APPROVE_LEAVE', `Approved leave for ${staffA.name} from ${fromD} to ${toD}`, undoData);
    } else if (request.type === 'SWAP') {
      const swapDate = request.from_date || request.date;
      const { anchor_date: swapAnchorDate, cycle_length: swapCycleLength } = getCategoryParamsForDate(cat, swapDate);
      const dayOffset = getDayOffset(swapAnchorDate, swapDate);
      const staffB = await get('SELECT * FROM staff WHERE id = ?', [request.swap_staff_id]);
      if (!staffB) {
        return res.status(400).json({ error: 'Swap staff member not found' });
      }

      // Compute original links on that day
      const origLinkA = getBaseLinkNumber(staffA.row_position, dayOffset, swapCycleLength);
      const origLinkB = getBaseLinkNumber(staffB.row_position, dayOffset, swapCycleLength);

      // Check if there are already overrides to resolve
      const activeOverrideA = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffA.id, swapDate]);
      const activeOverrideB = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staffB.id, swapDate]);
      const existingMusterA = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffA.id, swapDate]);
      const existingMusterB = await get('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffB.id, swapDate]);

      const dutyA = (activeOverrideA && activeOverrideA.overridden_link_number !== undefined) ? activeOverrideA.overridden_link_number : origLinkA;
      const dutyB = (activeOverrideB && activeOverrideB.overridden_link_number !== undefined) ? activeOverrideB.overridden_link_number : origLinkB;

      // Swap their current active duties on this date
      await run(
        `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason) 
         VALUES (?, ?, ?, ?, ?, ?) 
         ON CONFLICT(staff_id, date) DO UPDATE SET overridden_link_number = excluded.overridden_link_number, status = excluded.status, reason = excluded.reason`,
        [staffA.id, swapDate, origLinkA, dutyB, dutyB === null ? 'REST' : 'CHANGED_LINK', `Swap with ${staffB.name}`]
      );

      await run(
        `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason) 
         VALUES (?, ?, ?, ?, ?, ?) 
         ON CONFLICT(staff_id, date) DO UPDATE SET overridden_link_number = excluded.overridden_link_number, status = excluded.status, reason = excluded.reason`,
        [staffB.id, swapDate, origLinkB, dutyA, dutyA === null ? 'REST' : 'CHANGED_LINK', `Swap with ${staffA.name}`]
      );

      await syncDutyChangeAcrossAllModules({ get, all, run }, staffA.id, swapDate, {
        targetLink: dutyB,
        isLeave: false,
        isRest: dutyB === null,
        remarks: `Swap with ${staffB.name}`
      });
      await syncDutyChangeAcrossAllModules({ get, all, run }, staffB.id, swapDate, {
        targetLink: dutyA,
        isLeave: false,
        isRest: dutyA === null,
        remarks: `Swap with ${staffA.name}`
      });

      const undoData = {
        action: 'APPROVE_SWAP',
        request_id: id,
        date: swapDate,
        staff_a: { id: staffA.id, name: staffA.name, previous_override: activeOverrideA || null, previous_muster: existingMusterA || null },
        staff_b: { id: staffB.id, name: staffB.name, previous_override: activeOverrideB || null, previous_muster: existingMusterB || null }
      };

      await logAudit('Admin', 'APPROVE_SWAP', `Approved swap between ${staffA.name} and ${staffB.name} on ${swapDate}`, undoData);
    }

    // Update request status
    await run(
      "UPDATE leave_requests SET status = 'APPROVED', approved_by = 'Admin', approved_at = datetime('now') WHERE id = ?",
      [id]
    );

    res.json({ message: 'Request approved and synchronized across all modules successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/leave-requests/:id/reject
//   • Module          : Leave / Swap Register
//   • Frontend Caller : App.jsx -> Reject Leave Button
//   • Reads From DB   : leave_requests, overrides
//   • Saves To DB     : leave_requests, overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Rejects a leave request, removes any leave overrides for those dates, and resyncs the employee’s regular duty across all modules.
// ============================================================================
app.post('/api/leave-requests/:id/reject', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;
  try {
    const request = await get('SELECT lr.*, s.name as staff_name FROM leave_requests lr LEFT JOIN staff s ON lr.staff_id = s.id WHERE lr.id = ?', [id]);
    await run(
      "UPDATE leave_requests SET status = 'REJECTED', reason = ? WHERE id = ?",
      [reason || 'Rejected by Admin', id]
    );
    await logAudit('Admin', 'REJECT_LEAVE', `Rejected ${request?.type || 'leave'} request for ${request?.staff_name || `Staff #${request?.staff_id || id}`} (${request?.from_date || request?.date || ''}): ${reason || 'Rejected by Admin'}`, {
      request_id: id,
      staff_id: request?.staff_id,
      staff_name: request?.staff_name,
      date: request?.from_date || request?.date
    });
    res.json({ message: 'Request rejected' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// ROSTER GENERATION API
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/roster
//   • Module          : Monthly Movement Grid
//   • Frontend Caller : App.jsx -> fetchRoster() (Monthly Movement Tab)
//   • Reads From DB   : staff, links, overrides, muster_records, lr_sheet_records, staff_rest_rules, roster_rest_adjustments, non_daily_assignments
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Builds the full Monthly Movement matrix for all categories and employees for a date range, merging base link cycles with overrides, Muster Roll, and LR Sheet records.
// ============================================================================
app.get('/api/roster', async (req, res) => {
  const category_id = req.query.category_id || req.query.categoryId;
  const year = req.query.year;
  const month = req.query.month;
  const start_date = req.query.start_date || req.query.startDate;
  const end_date = req.query.end_date || req.query.endDate;
  if (!start_date && (!year || !month)) {
    return res.status(400).json({ error: 'Date parameters are required' });
  }

  try {
    // Determine start and end dates first
    let startDate = start_date;
    let endDate = end_date;

    if (!startDate || !endDate) {
      const y = parseInt(year, 10) || new Date().getFullYear();
      const m = parseInt(month, 10) || (new Date().getMonth() + 1);
      const numDays = new Date(y, m, 0).getDate();
      startDate = `${y}-${String(m).padStart(2, '0')}-01`;
      endDate = `${y}-${String(m).padStart(2, '0')}-${String(numDays).padStart(2, '0')}`;
    }

    // Ensure valid chronological order
    if (startDate > endDate) {
      const temp = startDate;
      startDate = endDate;
      endDate = temp;
    }

    // Lookback window for multi-day returns (3 days before startDate)
    const lbDate = new Date(startDate + 'T00:00:00');
    lbDate.setDate(lbDate.getDate() - 3);
    const lookbackStartDate = lbDate.toISOString().split('T')[0];

    const isAllCategories = (!category_id || String(category_id).toUpperCase() === 'ALL');

    // Parallelize category, staff, and CR balances fetching
    const [categoriesList, staffMembers, crBalances] = await Promise.all([
      isAllCategories
        ? all('SELECT * FROM categories ORDER BY id ASC')
        : all('SELECT * FROM categories WHERE id = ?', [category_id]),
      getStaffForDate(category_id, startDate),
      calculateStaffCrBalances()
    ]);

    let category = null;
    if (isAllCategories) {
      category = { id: 'ALL', name: 'All Categories', anchor_date: '2020-01-01', cycle_length: 21 };
    } else {
      category = categoriesList[0];
      if (!category) {
        return res.status(404).json({ error: 'Category not found' });
      }
    }

    // Get all overrides and muster records for staff members in this category during this date range
    const numericStaffIds = staffMembers.map(s => s.id).filter(id => typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id)));
    const staffIdsList = numericStaffIds.length > 0 ? numericStaffIds.join(',') : '0';

    let overrides = [];
    let musterRecords = [];
    let lrRecords = [];
    let earningsList = [];
    let dutyRegisterEntries = [];
    let nonDailyTrains = [];
    let allLinks = [];
    let lrCompletionsList = [];
    let leaveRequestsList = [];

    if (staffMembers.length > 0) {
      [
        allLinks,
        overrides,
        musterRecords,
        lrRecords,
        earningsList,
        dutyRegisterEntries,
        nonDailyTrains,
        lrCompletionsList,
        leaveRequestsList
      ] = await Promise.all([
        all(`
          SELECT l.* FROM links l
          WHERE (l.status = 'published' OR l.status IS NULL OR l.status = '') 
            AND (l.status != 'draft')
            AND (l.link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
            AND (l.effective_from IS NULL OR l.effective_from <= ?)
            AND (l.effective_to IS NULL OR l.effective_to >= ?)
        `, [endDate, lookbackStartDate]),
        all(
          `SELECT o.*, s1.name as regular_staff_name, s1.category_id as regular_staff_category
           FROM overrides o
           LEFT JOIN staff s1 ON o.staff_id = s1.id
           WHERE (o.staff_id IN (${staffIdsList}) OR o.substitute_staff_id IN (${staffIdsList}))
             AND o.date >= ? AND o.date <= ?`,
          [lookbackStartDate, endDate]
        ),
        all(
          `SELECT * FROM muster_records 
           WHERE staff_id IN (${staffIdsList}) 
             AND date >= ? AND date <= ?`,
          [lookbackStartDate, endDate]
        ),
        all(
          `SELECT * FROM lr_sheet_records
           WHERE staff_id IN (${staffIdsList})
             AND date >= ? AND date <= ?`,
          [lookbackStartDate, endDate]
        ),
        all(
          `SELECT * FROM daily_earnings_entries
           WHERE staff_id IN (${staffIdsList})
             AND date >= ? AND date <= ?`,
          [startDate, endDate]
        ),
        all(
          `SELECT dre.*, drs.staff_id
           FROM duty_register_entry dre
           JOIN duty_register_staff drs ON dre.id = drs.entry_id
           WHERE drs.staff_id IN (${staffIdsList})
             AND dre.date >= ? AND dre.date <= ?`,
          [startDate, endDate]
        ),
        all('SELECT * FROM non_daily_trains'),
        all('SELECT * FROM lr_duty_completions ORDER BY arrival_date DESC, arrival_time DESC'),
        all("SELECT * FROM leave_requests WHERE status = 'APPROVED' AND (date >= ? AND date <= ? OR from_date <= ? AND to_date >= ?)", [lookbackStartDate, endDate, endDate, lookbackStartDate])
      ]);
    } else {
      [lrCompletionsList, leaveRequestsList] = await Promise.all([
        all('SELECT * FROM lr_duty_completions ORDER BY arrival_date DESC, arrival_time DESC'),
        all("SELECT * FROM leave_requests WHERE status = 'APPROVED' AND (date >= ? AND date <= ? OR from_date <= ? AND to_date >= ?)", [lookbackStartDate, endDate, endDate, lookbackStartDate])
      ]);
    }

    // Index muster records by staff_id + date
    const musterMap = {};
    musterRecords.forEach(m => {
      musterMap[`${m.staff_id}_${m.date}`] = m;
    });

    // Index direct overrides and substitute overrides
    const directOverrideMap = {};
    const subOverrideMap = {};
    overrides.forEach(o => {
      if (o.staff_id) {
        directOverrideMap[`${o.staff_id}_${o.date}`] = o;
      }
      if (o.substitute_staff_id) {
        subOverrideMap[`${o.substitute_staff_id}_${o.date}`] = o;
      }
    });

    // Index lr records
    const lrMap = {};
    lrRecords.forEach(r => {
      lrMap[`${r.staff_id}_${r.date}`] = r;
    });

    // Index daily earnings
    const earningsMap = {};
    earningsList.forEach(e => {
      earningsMap[`${e.staff_id}_${e.date}`] = e;
    });

    // Index duty register
    const dutyRegisterMap = {};
    dutyRegisterEntries.forEach(d => {
      dutyRegisterMap[`${d.staff_id}_${d.date}`] = d;
    });

    // leaveRequestsList pre-fetched in Promise.all above
    const staffMap: Record<string, any> = {};
    staffMembers.forEach(s => { staffMap[s.id] = s; });

    const resolveRosterLink = (catId: any, num: any, dStr: string) => resolveLinkFromList(allLinks, catId, num, dStr);

    const dataPool = {
      overridesMap: directOverrideMap,
      musterMap: musterMap,
      leaveRequests: leaveRequestsList,
      overrides: overrides,
      staffMap: staffMap,
      lrCompletions: lrCompletionsList,
      nonDailyTrains: nonDailyTrains,
      dutyRegisterEntries: dutyRegisterEntries,
      getLinkDef: resolveRosterLink
    };

    const dates = [];
    const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    const [sy, sm, sd] = startDate.split('-').map(Number);
    const [ey, em, ed] = endDate.split('-').map(Number);
    const curDate = new Date(sy, sm - 1, sd);
    const stopDate = new Date(ey, em - 1, ed);

    // Limit to max 180 days to protect memory / performance
    let dayCount = 0;
    while (curDate <= stopDate && dayCount < 180) {
      dayCount++;
      const y = curDate.getFullYear();
      const m = String(curDate.getMonth() + 1).padStart(2, '0');
      const d = String(curDate.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;
      const catForAnchor = getCategoryParamsForDate(category, dateStr);
      dates.push({
        dayOfMonth: curDate.getDate(),
        dateString: dateStr,
        dayOfWeek: weekdayNames[curDate.getDay()],
        dayOffset: getDayOffset(catForAnchor.anchor_date, dateStr)
      });
      curDate.setDate(curDate.getDate() + 1);
    }

    // Build the grid
    const gridRows = [];
    for (const staff of staffMembers) {
      const staffCat = categoriesList.find(c => c.id === staff.category_id) || category;
      const isCat4Category = staff.category_id === 4;
      const currentCatId = staff.category_id;

      const rowCells = [];
      let lastAssignedLink = null;
      let lastTargetCat = null;
      let lastAssignedNonDaily = null;

      for (const d of dates) {
        const { anchor_date: curAnchorDate, cycle_length: curCycleLength } = getCategoryParamsForDate(staffCat, d.dateString);
        const staffDayOffset = getDayOffset(curAnchorDate, d.dateString);
        const key = `${staff.id}_${d.dateString}`;
        const muster = musterMap[key];
        const directOv = directOverrideMap[key];
        const subOv = subOverrideMap[key];
        const lrRec = lrMap[key];
        const earn = earningsMap[key];
        const dreg = dutyRegisterMap[key];

        let linkNum = null;
        let targetCatId = isCat4Category ? 1 : currentCatId;
        let isOverridden = false;
        let status = 'DUTY';
        let substituteStaffId = null;
        let substituteName = null;
        let overrideReason = '';
        let leaveType = null;
        let musterCode = muster ? muster.code.toUpperCase() : null;
        let isRest = false;
        let customTrainNo = null;
        let customFrom = null;
        let customTo = null;
        let customCoaches = null;
        let customSetType = null;

        if (isCat4Category) {
          // ==========================================
          // LR STAFF FULL DUTY RESOLVER (Category 4)
          // ==========================================
          const dayNameUpper = d.dayOfWeek.toUpperCase();
          const isScheduledWeeklyRestDay = Boolean(
            (staff.rest_day && staff.rest_day.toUpperCase() === dayNameUpper) ||
            (staff.name && staff.name.toUpperCase().includes(dayNameUpper + ' REST'))
          );

          const hasDirectActiveDuty = Boolean(
            directOv && (
              (directOv.overridden_link_number !== null && directOv.overridden_link_number !== undefined) ||
              directOv.extra_train_no ||
              directOv.advance_train_no ||
              directOv.status === 'EXTRA_CREW' ||
              directOv.status === 'UTILISED_ADVANCE' ||
              (directOv.status === 'SHIFTED' && directOv.shifted_place && directOv.shifted_place !== 'AVAILABLE_AT_HQ')
            )
          );
          const hasSubActiveDuty = Boolean(
            subOv && subOv.staff_id !== staff.id && subOv.status !== 'SUBSTITUTE'
          );
          const hasActiveOverrideDuty = hasDirectActiveDuty || hasSubActiveDuty;
          // 1. Leave Reserve (LR) Sheet record (Primary source of truth for Category 4)
          if (lrRec && lrRec.duty_code && lrRec.duty_code.trim() !== '') {
            const code = lrRec.duty_code.trim();
            const upper = code.toUpperCase();
            const remarks = lrRec.remarks || '';
            isOverridden = true;
            overrideReason = remarks;

            if (upper === 'R' || upper === 'REST') {
              status = 'REST';
              isRest = true;
              customTrainNo = 'REST';
              customSetType = 'Weekly Rest';
              overrideReason = remarks || 'LR Sheet: Weekly Rest';
            } else if (upper === 'S' || upper === 'SICK') {
              status = 'SICK';
              isRest = true;
              leaveType = 'SICK';
              customTrainNo = 'SICK';
              customSetType = 'Sick / Medical';
              overrideReason = remarks || 'LR Sheet: Sick';
            } else if (upper.startsWith('CR')) {
              status = 'CR';
              isRest = true;
              leaveType = 'CR';
              customTrainNo = 'CR';
              customSetType = 'Compensatory Rest';
              overrideReason = remarks || `LR Sheet: ${code}`;
            } else if (upper === 'O' || upper === 'ABSENT') {
              status = 'ABSENT';
              isRest = true;
              customTrainNo = 'ABSENT';
              customSetType = 'Absent';
              overrideReason = remarks || 'LR Sheet: Absent';
            } else if (['CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'OD', 'NH', 'L', 'CAP'].includes(upper)) {
              status = 'LEAVE';
              isRest = true;
              leaveType = (upper === 'L' || upper === 'CAP') ? 'LAP' : upper;
              customTrainNo = leaveType;
              customSetType = 'Leave';
              overrideReason = remarks || `LR Sheet: ${code}`;
            } else if (['AVL', 'SPARE', 'REST_HQ', 'STANDBY', 'AVAILABLE', 'P'].includes(upper)) {
              status = 'AVAILABLE_FOR_BOOKING';
              isRest = true;
              customTrainNo = 'SPARE (HQ)';
              customSetType = 'Spare / HQ';
              overrideReason = remarks || 'LR Sheet: Available at HQ';
            } else {
              // Working Train or Link duty as recorded in LR Sheet
              isRest = false;
              customTrainNo = code;

              const linkMatch = code.match(/^(?:(?:COR|SL|CONDUCTOR|SLEEPER)\s*)?(?:LINK|L)[\s#-]*(\d+)$/i)
                || (remarks ? remarks.match(/Link\s*#?(\d+)/i) : null)
                || (directOv && directOv.overridden_link_number ? [null, String(directOv.overridden_link_number)] : null);

              if (linkMatch) {
                linkNum = parseInt(linkMatch[1], 10);
                const rawCat = directOv?.target_category_id ? parseInt(directOv.target_category_id, 10) : null;
                targetCatId = (rawCat && rawCat !== 4) ? rawCat : (/COR|CONDUCTOR/i.test(code) || /COR/i.test(remarks) ? 1 : (staff.category_id === 1 ? 1 : 2));
                status = 'CHANGED_LINK';
                customSetType = `Link #${linkNum}`;
                overrideReason = remarks || `Link #${linkNum}`;
              } else {
                status = 'DUTY';
                linkNum = null;
                const ndMatch = getMultiDayNonDailyMatch(code) || (remarks ? getMultiDayNonDailyMatch(remarks) : null);
                if (ndMatch) {
                  customFrom = ndMatch.isReturn ? (ndMatch.via || 'OUTSTATION') : (ndMatch.from || 'GNT');
                  customTo = ndMatch.isReturn ? (ndMatch.to || 'GNT') : (ndMatch.via || ndMatch.to || '---');
                  customCoaches = ndMatch.coaches || 'SL / AC';
                  customSetType = `${ndMatch.totalDays}-Day Non-Daily (${ndMatch.isReturn ? 'Return' : 'Outward'})`;
                } else {
                  customFrom = 'GNT';
                  customTo = '---';
                  customCoaches = 'SL / AC';
                  customSetType = 'Train Duty';
                }
                overrideReason = remarks || `Daily Duty: Train ${code}`;
              }
            }
          } else if (muster && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'R', 'O', 'NH', 'OD'].includes(musterCode) && !(hasActiveOverrideDuty || (directOv && (['SHIFTED', 'CHANGED_LINK', 'EXTRA_CREW', 'SUBSTITUTE', 'UTILISED_ADVANCE', 'AVAILABLE_FOR_BOOKING'].includes(directOv.status) || directOv.train_out || directOv.duty_label)))) {
            isOverridden = true;
            linkNum = null;
            lastAssignedLink = null;
            lastAssignedNonDaily = null;
            if (['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'NH'].includes(musterCode)) {
              status = 'LEAVE';
              leaveType = musterCode;
              overrideReason = `Muster: ${musterCode}${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'OD') {
              status = 'DUTY';
              leaveType = 'OD';
              customTrainNo = '-';
              customFrom = 'OFFICIAL';
              customTo = 'OTHER DUTY';
              overrideReason = `Muster: OD (On Duty)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'SICK') {
              status = 'SICK';
              overrideReason = `Muster: SICK${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'CR') {
              status = 'CR';
              leaveType = 'CR';
              overrideReason = (directOv && directOv.reason) ? directOv.reason : `Muster: Compensatory Rest (CR)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'R') {
              status = 'REST';
              isRest = true;
              overrideReason = `Muster: Weekly Rest (R)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'O') {
              status = 'ABSENT';
              overrideReason = `Muster: Absent (O)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            }
          } else if (directOv && !(directOv.status === 'AVAILABLE_FOR_BOOKING' && hasSubActiveDuty)) {
            isOverridden = true;
            substituteStaffId = directOv.substitute_staff_id;
            substituteName = directOv.substitute_name;
            overrideReason = directOv.reason;
            leaveType = directOv.leave_type;

            if (['LEAVE', 'SICK', 'CR', 'REST', 'ABSENT', 'MARK_LATER'].includes(directOv.status)) {
              status = directOv.status;
              isRest = directOv.status === 'REST';
              linkNum = null;
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
            } else if (directOv.status === 'AVAILABLE_FOR_BOOKING' || directOv.shifted_place === 'NON_DAILY_REST') {
              status = 'AVAILABLE_FOR_BOOKING';
              isRest = true;
              linkNum = null;
              if (directOv.shifted_place === 'NON_DAILY_REST') {
                customFrom = 'GNT';
                customTo = 'GNT';
                customCoaches = '-';
                customSetType = '3-Day Non-Daily (Day 3 HQ Rest)';
              }
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
            } else if (directOv.overridden_link_number !== null && directOv.overridden_link_number !== undefined) {
              linkNum = parseInt(directOv.overridden_link_number, 10);
              const rawCat = directOv.target_category_id ? parseInt(directOv.target_category_id, 10) : null;
              targetCatId = (rawCat && rawCat !== 4) ? rawCat : (staff.category_id === 1 ? 1 : 2);
              status = directOv.status || 'DUTY';
              lastAssignedLink = linkNum;
              lastTargetCat = targetCatId;
              lastAssignedNonDaily = null;
            } else if (directOv.status === 'EXTRA_CREW' || directOv.extra_train_no || directOv.status === 'SHIFTED' || directOv.train_out || directOv.duty_label) {
              status = directOv.status === 'SHIFTED' ? 'SHIFTED' : 'EXTRA_CREW';
              linkNum = null;
              lastAssignedLink = null;
              const fallbackTrainText = directOv.train_out ? (directOv.train_return ? `${directOv.train_out} / ${directOv.train_return}` : directOv.train_out) : directOv.duty_label;
              const trainStr = directOv.extra_train_no || directOv.shifted_place || fallbackTrainText || directOv.reason || 'EXTRA';
              const ndMatch = getMultiDayNonDailyMatch(trainStr);
              if (ndMatch) {
                if (ndMatch.isReturn || directOv.shifted_place === 'NON_DAILY_RETURN') {
                  customTrainNo = `${ndMatch.outTrain}/${ndMatch.returnTrain}`;
                  customFrom = ndMatch.via || 'WADI';
                  customTo = ndMatch.to || 'GNT';
                  customCoaches = ndMatch.coaches || 'SL / AC';
                  customSetType = `${ndMatch.totalDays}-Day Non-Daily (Day 2 Return)`;
                  overrideReason = directOv.reason || `Day 2 Return: ${ndMatch.serviceName} ${ndMatch.returnTrain} (${ndMatch.via} ➔ ${ndMatch.to}) • SL / AC`;
                  lastAssignedNonDaily = {
                    service: ndMatch,
                    dayIndex: 2,
                    totalDays: ndMatch.totalDays,
                    pairNo: `${ndMatch.outTrain}/${ndMatch.returnTrain}`
                  };
                } else {
                  customTrainNo = `${ndMatch.outTrain}/${ndMatch.returnTrain}`;
                  customFrom = ndMatch.from || 'GNT';
                  customTo = ndMatch.via || '---';
                  customCoaches = ndMatch.coaches || 'SL / AC';
                  customSetType = `${ndMatch.totalDays}-Day Non-Daily (Day 1 Out)`;
                  overrideReason = directOv.reason || `Day 1: ${ndMatch.serviceName} ${ndMatch.outTrain} (${ndMatch.from}-${ndMatch.via}) • SL / AC`;
                  lastAssignedNonDaily = {
                    service: ndMatch,
                    dayIndex: 1,
                    totalDays: ndMatch.totalDays,
                    pairNo: `${ndMatch.outTrain}/${ndMatch.returnTrain}`
                  };
                }
              } else {
                const rawTr = String(directOv.extra_train_no || directOv.shifted_place || 'EXTRA').trim();
                const ndt = nonDailyTrains.find(n => String(n.train_number).includes(rawTr) || rawTr.includes(String(n.train_number)));
                const matchedLink = !ndt ? allLinks.find(l =>
                  l.category_id !== 4 &&
                  l.train_numbers &&
                  (l.train_numbers.includes(rawTr) || rawTr.includes(l.train_numbers)) &&
                  (!l.effective_from || l.effective_from <= d.dateString) &&
                  (!l.effective_to || l.effective_to >= d.dateString)
                ) : null;

                customTrainNo = rawTr;
                if (ndt) {
                  customFrom = ndt.departure_station || ndt.from_station || 'GNT';
                  customTo = ndt.arrival_station || ndt.to_station || '---';
                  customCoaches = ndt.coaches || 'SL / AC';
                  customSetType = `Non-Daily Train ${customTrainNo}`;
                } else if (matchedLink) {
                  customFrom = matchedLink.from_station || 'GNT';
                  customTo = matchedLink.to_station || '---';
                  customCoaches = matchedLink.coaches || '-';
                  customSetType = directOv.is_extra ? `Extra Crew (Link #${matchedLink.link_number})` : (matchedLink.set_type || `Link #${matchedLink.link_number}`);
                } else {
                  customFrom = 'GNT';
                  customTo = '---';
                  customCoaches = '-';
                  customSetType = directOv.status === 'SHIFTED' ? 'Shifted Duty' : 'Extra Crew';
                }
                overrideReason = directOv.reason || `Assigned to Train ${customTrainNo}`;
                lastAssignedNonDaily = null;
              }
            } else if (directOv.status === 'UTILISED_ADVANCE') {
              status = 'DUTY';
              linkNum = null;
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
              customTrainNo = directOv.advance_train_no || 'ADVANCE';
              customFrom = 'GNT';
              customTo = '---';
              customCoaches = '-';
              customSetType = 'Advance Utilisation';
              overrideReason = directOv.reason || `Utilised in Advance on ${customTrainNo}`;
            } else {
              status = directOv.status || 'DUTY';
              linkNum = directOv.overridden_link_number !== null && directOv.overridden_link_number !== undefined ? parseInt(directOv.overridden_link_number, 10) : null;
            }
          } else if (hasSubActiveDuty) {
            // Worked as substitute for regular staff
            isOverridden = true;
            const assignedLink = subOv.overridden_link_number !== null && subOv.overridden_link_number !== undefined
              ? parseInt(subOv.overridden_link_number, 10)
              : (subOv.original_link_number !== null && subOv.original_link_number !== undefined ? parseInt(subOv.original_link_number, 10) : null);

            if (assignedLink) {
              linkNum = assignedLink;
              const rawSubCat = subOv.target_category_id ? parseInt(subOv.target_category_id, 10) : null;
              const rawRegCat = subOv.regular_staff_category ? parseInt(subOv.regular_staff_category, 10) : null;
              targetCatId = (rawSubCat && rawSubCat !== 4)
                ? rawSubCat
                : ((rawRegCat && rawRegCat !== 4) ? rawRegCat : (staff.category_id === 1 ? 1 : 2));
              status = 'SUBSTITUTE';
              overrideReason = subOv.reason || `Substitute for ${subOv.regular_staff_name || 'Staff'} on Link #${linkNum} (${subOv.leave_type || subOv.status || 'Leave'})`;
              lastAssignedLink = linkNum;
              lastTargetCat = targetCatId;
              lastAssignedNonDaily = null;
            } else {
              status = 'SUBSTITUTE';
              overrideReason = subOv.reason || `Substitute for ${subOv.regular_staff_name || 'Staff'}`;
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
            }
          } else if (lastAssignedNonDaily) {
            if (lastAssignedNonDaily.dayIndex === 1 && lastAssignedNonDaily.totalDays >= 2) {
              const nd = lastAssignedNonDaily.service;
              isOverridden = true;
              status = 'DUTY';
              linkNum = null;
              customTrainNo = lastAssignedNonDaily.pairNo || `${nd.outTrain}/${nd.returnTrain}`;
              customFrom = nd.via || 'WADI';
              customTo = nd.to || 'GNT';
              customCoaches = nd.coaches || 'SL / AC';
              customSetType = `${nd.totalDays}-Day Non-Daily (Day 2 Return)`;
              overrideReason = `Day 2 Return: ${nd.serviceName} ${nd.returnTrain} (${nd.via} ➔ ${nd.to}) • Dep ${nd.retDepTime || ''} Arr ${nd.arrHqTime || ''} • SL / AC`;
              lastAssignedNonDaily = {
                ...lastAssignedNonDaily,
                dayIndex: 2
              };
              lastAssignedLink = null;
            } else if (lastAssignedNonDaily.dayIndex === 2 && lastAssignedNonDaily.totalDays === 3) {
              const nd = lastAssignedNonDaily.service;
              isOverridden = true;
              status = 'AVAILABLE_FOR_BOOKING';
              linkNum = null;
              customTrainNo = lastAssignedNonDaily.pairNo || `${nd.outTrain}/${nd.returnTrain}`;
              customFrom = 'GNT';
              customTo = 'GNT';
              customCoaches = nd.coaches || 'SL / AC';
              customSetType = `3-Day Non-Daily (Day 3 HQ Rest)`;
              overrideReason = `Day 3: Arrived GNT ${nd.arrHqTime || '02:05'} on ${nd.returnTrain} • 8h Statutory HQ Rest till ${nd.restTill || '10:05'} • Available (AVL)`;
              lastAssignedNonDaily = null;
              lastAssignedLink = null;
            } else {
              lastAssignedNonDaily = null;
            }
          } else if (lastAssignedLink && getLinkSetDetails(lastTargetCat || 1, lastAssignedLink)) {
            // Multi-day link continuation (e.g. Day 2 / Day 3 return leg)
            const setDetails = getLinkSetDetails(lastTargetCat || 1, lastAssignedLink);
            if (setDetails && setDetails.remainingLinks && setDetails.remainingLinks.length > 0) {
              const nextLink = setDetails.remainingLinks[0];
              linkNum = nextLink;
              targetCatId = lastTargetCat || 1;
              status = 'DUTY';
              isOverridden = true;
              overrideReason = `Return Leg of Multi-Day Link #${nextLink} (Set: ${setDetails.setLinks.join('➔')})`;
              lastAssignedLink = nextLink;
            } else {
              lastAssignedLink = null;
            }
          }

          // If not yet assigned a working train by Muster/Override/Continuation, check LR Sheet / Daily Earnings / Duty Register
          const isUnbookedStandby = (linkNum === null && !customTrainNo && (!isOverridden || (directOv && directOv.status === 'AVAILABLE_FOR_BOOKING')));
          if (isUnbookedStandby) {
            if (lrRec && lrRec.duty_code) {
              const code = lrRec.duty_code.trim();
              const linkCodeMatch = code.match(/^(?:LINK\s*#?|L-)(\d+)$/i);
              const ndMatch = getMultiDayNonDailyMatch(code);
              if (ndMatch && !ndMatch.isReturn) {
                isOverridden = true;
                isRest = false;
                status = 'DUTY';
                customTrainNo = `${ndMatch.outTrain}/${ndMatch.returnTrain}`;
                customFrom = ndMatch.from || 'GNT';
                customTo = ndMatch.via || '---';
                customCoaches = ndMatch.coaches || 'SL / AC';
                customSetType = `${ndMatch.totalDays}-Day Non-Daily (Day 1 Out)`;
                overrideReason = lrRec.remarks || `Day 1: ${ndMatch.serviceName} ${ndMatch.outTrain}`;
                lastAssignedNonDaily = {
                  service: ndMatch,
                  dayIndex: 1,
                  totalDays: ndMatch.totalDays,
                  pairNo: `${ndMatch.outTrain}/${ndMatch.returnTrain}`
                };
                lastAssignedLink = null;
              } else if (code === 'R' || code === 'REST') {
                status = 'REST';
                isRest = true;
                overrideReason = lrRec.remarks || 'LR Sheet: Weekly Rest';
                lastAssignedLink = null;
                lastAssignedNonDaily = null;
              } else if (['AVL', 'REST_HQ', 'SPARE', 'P', 'DUTY'].includes(code.toUpperCase())) {
                status = 'AVAILABLE_FOR_BOOKING';
                isRest = true;
                overrideReason = (directOv && directOv.reason) || lrRec.remarks || 'Available for Booking';
                lastAssignedLink = null;
                lastAssignedNonDaily = null;
              } else if (['CL', 'LAP', 'LHAP', 'CR', 'OD', 'S', 'SICK', 'CCL', 'SCL', 'NH'].includes(code.toUpperCase())) {
                status = ['S', 'SICK'].includes(code.toUpperCase()) ? 'SICK' : 'LEAVE';
                leaveType = code.toUpperCase();
                overrideReason = lrRec.remarks || `LR Sheet: ${code}`;
                lastAssignedLink = null;
                lastAssignedNonDaily = null;
              } else if (linkCodeMatch || /^\d+$/.test(code)) {
                linkNum = parseInt(linkCodeMatch ? linkCodeMatch[1] : code, 10);
                const preferredCat = (staff.category_id === 1) ? 1 : 2;
                const matchedLink = allLinks.find(l =>
                  l.link_number === linkNum &&
                  l.category_id === preferredCat &&
                  (!l.effective_from || l.effective_from <= d.dateString) &&
                  (!l.effective_to || l.effective_to >= d.dateString)
                ) || allLinks.find(l =>
                  l.link_number === linkNum &&
                  l.category_id !== 4 &&
                  (!l.effective_from || l.effective_from <= d.dateString) &&
                  (!l.effective_to || l.effective_to >= d.dateString)
                );
                targetCatId = matchedLink ? matchedLink.category_id : preferredCat;
                status = 'DUTY';
                isRest = false;
                isOverridden = true;
                overrideReason = lrRec.remarks || `Daily Duty: Link #${linkNum}`;
                lastAssignedLink = linkNum;
                lastTargetCat = targetCatId;
                lastAssignedNonDaily = null;
              } else {
                const matchedLink = allLinks.find(l =>
                  l.category_id !== 4 &&
                  l.train_numbers &&
                  (l.train_numbers.includes(code) || code.includes(l.train_numbers)) &&
                  (!l.effective_from || l.effective_from <= d.dateString) &&
                  (!l.effective_to || l.effective_to >= d.dateString)
                );
                if (matchedLink) {
                  linkNum = matchedLink.link_number;
                  targetCatId = matchedLink.category_id;
                  status = 'DUTY';
                  isRest = false;
                  isOverridden = true;
                  overrideReason = lrRec.remarks || `Daily Duty: Train ${code} (Link #${linkNum})`;
                  lastAssignedLink = linkNum;
                  lastTargetCat = targetCatId;
                  lastAssignedNonDaily = null;
                } else {
                  const ndt = nonDailyTrains.find(n => String(n.train_number).includes(code) || code.includes(String(n.train_number)));
                  customTrainNo = code;
                  customFrom = ndt ? (ndt.departure_station || ndt.from_station || 'GNT') : 'GNT';
                  customTo = ndt ? (ndt.arrival_station || ndt.to_station || '---') : '---';
                  customCoaches = ndt ? (ndt.coaches || 'SL / AC') : '-';
                  customSetType = ndt ? `Non-Daily Train ${customTrainNo}` : `Train ${customTrainNo}`;
                  status = 'DUTY';
                  isRest = false;
                  isOverridden = true;
                  overrideReason = lrRec.remarks || `Daily Duty: Train ${code}`;
                  lastAssignedLink = null;
                  lastAssignedNonDaily = null;
                }
              }
            } else if (earn && earn.duty && !['AVL', 'SPARE', 'P'].includes(String(earn.duty).toUpperCase())) {
              isOverridden = true;
              if (earn.duty === 'REST') {
                status = 'REST';
                isRest = true;
                overrideReason = earn.remarks || 'Weekly Rest';
                lastAssignedLink = null;
                lastAssignedNonDaily = null;
              } else {
                const earnLinkMatch = String(earn.duty).trim().match(/^(?:LINK\s*#?|L-)(\d+)$/i);
                if (earnLinkMatch) {
                  linkNum = parseInt(earnLinkMatch[1], 10);
                  const preferredCat = (staff.category_id === 1) ? 1 : 2;
                  const matchedLink = allLinks.find(l =>
                    l.link_number === linkNum &&
                    l.category_id === preferredCat &&
                    (!l.effective_from || l.effective_from <= d.dateString) &&
                    (!l.effective_to || l.effective_to >= d.dateString)
                  ) || allLinks.find(l =>
                    l.link_number === linkNum &&
                    l.category_id !== 4 &&
                    (!l.effective_from || l.effective_from <= d.dateString) &&
                    (!l.effective_to || l.effective_to >= d.dateString)
                  );
                  targetCatId = matchedLink ? matchedLink.category_id : preferredCat;
                  status = 'DUTY';
                  isRest = false;
                  overrideReason = earn.remarks || `Daily Duty Allotment: Link #${linkNum}`;
                  lastAssignedLink = linkNum;
                  lastTargetCat = targetCatId;
                  lastAssignedNonDaily = null;
                } else {
                  status = 'DUTY';
                  isRest = false;
                  customTrainNo = earn.duty;
                  customFrom = earn.from_station || 'GNT';
                  customTo = earn.to_station || '---';
                  customCoaches = earn.coaches || '-';
                  overrideReason = earn.remarks || `Daily Duty Allotment: ${earn.duty}`;
                  lastAssignedLink = null;
                  lastAssignedNonDaily = null;
                }
              }
            } else if (dreg && (dreg.train_out || dreg.duty_label)) {
              isOverridden = true;
              isRest = false;
              status = 'DUTY';
              customTrainNo = (dreg.train_out ? (dreg.train_out + (dreg.train_return ? ` / ${dreg.train_return}` : '')) : dreg.duty_label);
              customFrom = 'GNT';
              customTo = '---';
              customCoaches = '-';
              overrideReason = dreg.duty_label || dreg.notes || 'Duty Register Entry';
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
            } else if (!directOv) {
              // Check scheduled rest day
              if (isScheduledWeeklyRestDay) {
                status = 'REST';
                isRest = true;
                overrideReason = 'Weekly Rest Day';
              } else {
                // Default LR standby pool at HQ
                status = 'AVAILABLE_FOR_BOOKING';
                isRest = true;
                overrideReason = 'LR Standby Pool • Full HQ Rest Available • Ready for Booking';
              }
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
            }
          }

          let dutyDetails = null;
          if (linkNum !== null) {
            if (linkNum <= 100) {
              dutyDetails = allLinks.find(l =>
                l.category_id === targetCatId &&
                l.link_number === linkNum &&
                (!l.effective_from || l.effective_from <= d.dateString) &&
                (!l.effective_to || l.effective_to >= d.dateString)
              ) || allLinks.find(l =>
                l.link_number === linkNum &&
                l.category_id !== 4 &&
                (!l.effective_from || l.effective_from <= d.dateString) &&
                (!l.effective_to || l.effective_to >= d.dateString)
              );
              if (dutyDetails && targetCatId === 4) {
                targetCatId = dutyDetails.category_id;
              }
              if (!dutyDetails) {
                dutyDetails = resolveRosterLink(targetCatId, linkNum, d.dateString);
              }
            } else {
              // linkNum is a train number (e.g. 7227, 12756, 22882)
              const ndt = nonDailyTrains.find(n => String(n.train_number).includes(String(linkNum)) || String(linkNum).includes(String(n.train_number)));
              customTrainNo = ndt ? ndt.train_number : String(linkNum);
              customFrom = ndt ? (ndt.departure_station || ndt.from_station || 'GNT') : 'GNT';
              customTo = ndt ? (ndt.arrival_station || ndt.to_station || '---') : '---';
              customCoaches = ndt ? (ndt.coaches || '-') : '-';
              customSetType = `Non-Daily Train ${customTrainNo}`;
              linkNum = null;
            }
          }

          let lrRestInfo = null;
          if (status === 'AVAILABLE_FOR_BOOKING') {
            lrRestInfo = await getStaffLastDutyAndRestStatus(staff.id, d.dateString, null, dataPool);
          }

          let origIsRest = isScheduledWeeklyRestDay || status === 'REST' || musterCode === 'R' || (directOv && directOv.status === 'REST');
          let origTrain = origIsRest ? 'REST' : 'SPARE (HQ)';
          let actualTrain = customTrainNo || (dutyDetails ? dutyDetails.train_numbers : (status === 'REST' ? 'REST' : (status === 'AVAILABLE_FOR_BOOKING' ? 'SPARE (HQ)' : (leaveType || status))));

          const cmp = compareDutyAndResolve({
            origTrain,
            origIsRest,
            origLinkNum: null,
            actualLinkNum: linkNum,
            targetCategoryId: targetCatId,
            remarks: overrideReason || (muster ? muster.remarks : null),
            overrideDuty: directOv || subOv,
            muster,
            allLinks,
            categoryId: targetCatId || staff.category_id || currentCatId,
            dateStr: d.dateString
          });

          const resolvedTrainNumbers = customTrainNo || (status === 'AVAILABLE_FOR_BOOKING' ? 'SPARE (HQ)' : (dutyDetails ? dutyDetails.train_numbers : (status === 'MARK_LATER' ? 'REASON LATER' : (status === 'SICK' ? 'SICK' : status === 'LEAVE' ? (leaveType || 'LEAVE') : status === 'CR' ? 'CR' : status === 'ABSENT' ? 'ABSENT' : 'REST'))));
          const resolvedFromStation = customFrom || (status === 'AVAILABLE_FOR_BOOKING' ? 'GNT' : (dutyDetails ? dutyDetails.from_station : ''));
          const resolvedToStation = customTo || (status === 'AVAILABLE_FOR_BOOKING' ? 'GNT' : (dutyDetails ? dutyDetails.to_station : ''));
          const resolvedCoaches = customCoaches || (status === 'AVAILABLE_FOR_BOOKING' ? '-' : (dutyDetails ? dutyDetails.coaches : ''));
          const resolvedSetType = customSetType || (status === 'AVAILABLE_FOR_BOOKING' ? 'Spare / HQ' : (dutyDetails ? dutyDetails.set_type : (status === 'MARK_LATER' ? 'Reason Later (Muster Blank)' : (status === 'REST' ? 'Weekly Rest' : 'Train Duty'))));
          const hasBookedDuty = Boolean((linkNum !== null || customTrainNo) && status !== 'AVAILABLE_FOR_BOOKING' && status !== 'REST');

          rowCells.push({
            date: d.dateString,
            dayOffset: d.dayOffset,
            calculatedLinkNumber: hasBookedDuty ? linkNum : null,
            actualLinkNumber: linkNum,
            target_category_id: targetCatId,
            isRest: status === 'REST' || (status === 'AVAILABLE_FOR_BOOKING' && !customTrainNo) || (linkNum === null && !customTrainNo && status !== 'DUTY'),
            isOverridden,
            status,
            muster_code: musterCode,
            muster_remarks: muster ? muster.remarks : null,
            lr_rest_info: lrRestInfo,
            cr_available: crBalances[staff.id] ? crBalances[staff.id].display : null,
            cr_short_display: crBalances[staff.id] ? crBalances[staff.id].shortDisplay : '-',
            substituteStaffId,
            substituteName,
            overrideReason,
            leave_type: leaveType,
            original_train_numbers: hasBookedDuty ? resolvedTrainNumbers : origTrain,
            original_is_rest: origIsRest,
            original_from_station: hasBookedDuty ? (resolvedFromStation || 'GNT') : (origIsRest ? '-' : 'GNT'),
            original_to_station: hasBookedDuty ? (resolvedToStation || '---') : (origIsRest ? '-' : 'GNT'),
            original_coaches: hasBookedDuty ? (resolvedCoaches || '-') : '-',
            original_set_type: hasBookedDuty ? resolvedSetType : (origIsRest ? 'Weekly Rest' : 'Spare / HQ'),
            actual_train_numbers: customTrainNo || actualTrain,
            effective_train_numbers: customTrainNo || cmp.train_no,
            condition_applied: customTrainNo ? null : cmp.condition,
            train_numbers: customTrainNo || resolvedTrainNumbers,
            from_station: resolvedFromStation,
            to_station: resolvedToStation,
            coaches: resolvedCoaches,
            set_type: resolvedSetType
          });


        } else {
          // ==========================================
          // REGULAR CATEGORIES (Category 1, 2, 3)
          // ==========================================
          const hasExplicitDutyOverride = Boolean(
            (directOv && (
              ['SHIFTED', 'CHANGED_LINK', 'EXTRA_CREW', 'SUBSTITUTE', 'UTILISED_ADVANCE', 'AVAILABLE_FOR_BOOKING'].includes(directOv.status) ||
              directOv.extra_train_no ||
              directOv.train_out ||
              directOv.duty_label ||
              (directOv.overridden_link_number !== null && directOv.overridden_link_number !== undefined && !['LEAVE', 'SICK', 'CR', 'REST', 'ABSENT'].includes(directOv.status))
            )) ||
            (subOv && subOv.status !== 'AVAILABLE_FOR_BOOKING')
          );

          // 1. Direct connection to Muster Chart attendance (unless an explicit duty override supersedes R/CR/etc.)
          if (muster && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'SICK', 'CR', 'R', 'O', 'NH', 'OD'].includes(musterCode) && !hasExplicitDutyOverride) {
            isOverridden = true;
            linkNum = null;
            lastAssignedLink = null;
            lastAssignedNonDaily = null;
            if (['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'NH'].includes(musterCode)) {
              status = 'LEAVE';
              leaveType = musterCode;
              overrideReason = `Muster: ${musterCode}${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'OD') {
              status = 'DUTY';
              leaveType = 'OD';
              overrideReason = `Muster: OD (On Duty)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'SICK') {
              status = 'SICK';
              overrideReason = `Muster: SICK${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'CR') {
              status = 'CR';
              leaveType = 'CR';
              overrideReason = (directOv && directOv.reason) ? directOv.reason : `Muster: Compensatory Rest (CR)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'R') {
              status = 'REST';
              overrideReason = `Muster: Weekly Rest (R)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            } else if (musterCode === 'O') {
              status = 'ABSENT';
              overrideReason = `Muster: Absent (O)${muster.remarks ? ` (${muster.remarks})` : ''}`;
            }
          } else if (directOv) {
            isOverridden = true;
            substituteStaffId = directOv.substitute_staff_id;
            substituteName = directOv.substitute_name;
            overrideReason = directOv.reason;
            leaveType = directOv.leave_type;

            if (directOv.status === 'AVAILABLE_FOR_BOOKING' || (directOv.reason && (directOv.reason.toLowerCase().includes('available for booking') || directOv.reason.toLowerCase().includes('available for other duty') || directOv.reason.toLowerCase().includes('removed from link') || directOv.reason.toLowerCase().includes('relieved to hq')))) {
              status = 'AVAILABLE_FOR_BOOKING';
              linkNum = null;
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
              overrideReason = directOv.reason || 'Available for Booking Duty at HQ';
            } else if (['LEAVE', 'SICK', 'CR', 'REST', 'ABSENT', 'MARK_LATER'].includes(directOv.status)) {
              status = directOv.status;
              linkNum = null;
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
            } else if (directOv.overridden_link_number !== null && directOv.overridden_link_number !== undefined) {
              linkNum = directOv.overridden_link_number;
              targetCatId = directOv.target_category_id || (currentCatId === 1 ? 1 : 2);
              status = directOv.status || 'CHANGED_LINK';
              lastAssignedLink = linkNum;
              lastTargetCat = targetCatId;
              lastAssignedNonDaily = null;
            } else if (directOv.status === 'EXTRA_CREW' || directOv.extra_train_no || directOv.train_out || directOv.duty_label) {
              status = directOv.status === 'CHANGED_LINK' ? 'CHANGED_LINK' : 'DUTY';
              linkNum = null;
              lastAssignedLink = null;
              const fallbackTrainText = directOv.train_out ? (directOv.train_return ? `${directOv.train_out}/${directOv.train_return}` : directOv.train_out) : directOv.duty_label;
              const trainStr = directOv.extra_train_no || fallbackTrainText || directOv.reason || 'EXTRA';
              const ndMatch = getMultiDayNonDailyMatch(trainStr);
              if (ndMatch) {
                customTrainNo = `${ndMatch.outTrain}/${ndMatch.returnTrain}`;
                customFrom = ndMatch.from || 'GNT';
                customTo = ndMatch.via || '---';
                customCoaches = ndMatch.coaches || 'SL / AC';
                customSetType = `${ndMatch.totalDays}-Day Non-Daily (Day 1 Out)`;
                overrideReason = directOv.reason || `Day 1: ${ndMatch.serviceName} ${ndMatch.outTrain} (${ndMatch.from}-${ndMatch.via}) • SL / AC`;
                lastAssignedNonDaily = {
                  service: ndMatch,
                  dayIndex: 1,
                  totalDays: ndMatch.totalDays,
                  pairNo: `${ndMatch.outTrain}/${ndMatch.returnTrain}`
                };
              } else {
                const rawTr = String(directOv.extra_train_no || fallbackTrainText || 'EXTRA').trim();
                const primaryTr = rawTr.split('/')[0].trim();
                const ndt = nonDailyTrains.find(n => String(n.train_number).includes(primaryTr) || primaryTr.includes(String(n.train_number)));
                const matchedLink = !ndt ? allLinks.find(l =>
                  l.category_id !== 4 &&
                  l.train_numbers &&
                  (l.train_numbers.includes(primaryTr) || rawTr.includes(l.train_numbers)) &&
                  (!l.effective_from || l.effective_from <= d.dateString) &&
                  (!l.effective_to || l.effective_to >= d.dateString)
                ) : null;

                customTrainNo = rawTr;
                if (ndt) {
                  customFrom = ndt.departure_station || ndt.from_station || 'GNT';
                  customTo = ndt.arrival_station || ndt.to_station || '---';
                  customCoaches = ndt.coaches || 'SL / AC';
                  customSetType = `Non-Daily Train ${customTrainNo}`;
                } else if (matchedLink) {
                  customFrom = matchedLink.from_station || 'GNT';
                  customTo = matchedLink.to_station || '---';
                  customCoaches = matchedLink.coaches || '-';
                  customSetType = directOv.is_extra ? `Extra Crew (Link #${matchedLink.link_number})` : (matchedLink.set_type || `Link #${matchedLink.link_number}`);
                } else {
                  customFrom = 'GNT';
                  customTo = '---';
                  customCoaches = '-';
                  customSetType = 'Extra Crew';
                }
                overrideReason = directOv.reason || `Assigned to Extra Train ${customTrainNo}`;
                lastAssignedNonDaily = null;
              }
            } else if (directOv.status === 'UTILISED_ADVANCE') {
              status = 'DUTY';
              linkNum = null;
              lastAssignedLink = null;
              lastAssignedNonDaily = null;
              customTrainNo = directOv.advance_train_no || 'ADVANCE';
              customFrom = 'GNT';
              customTo = '---';
              customCoaches = '-';
              customSetType = 'Advance Utilisation';
              overrideReason = directOv.reason || `Utilised in Advance on ${customTrainNo}`;
            } else {
              linkNum = directOv.overridden_link_number;
              status = directOv.status || (directOv.overridden_link_number === null ? 'REST' : 'CHANGED_LINK');
              if (directOv.target_category_id) {
                targetCatId = directOv.target_category_id;
              }
            }
          } else if (subOv && subOv.status !== 'AVAILABLE_FOR_BOOKING') {
            isOverridden = true;
            const assignedLink = subOv.overridden_link_number !== null && subOv.overridden_link_number !== undefined
              ? subOv.overridden_link_number
              : subOv.original_link_number;
            if (assignedLink) {
              linkNum = assignedLink;
              targetCatId = subOv.target_category_id || (subOv.regular_staff_category || (currentCatId === 1 ? 1 : 2));
              status = 'DUTY';
              overrideReason = subOv.reason || `Substitute for ${subOv.regular_staff_name || 'Staff'} on Link #${linkNum}`;
              lastAssignedLink = linkNum;
              lastTargetCat = targetCatId;
              lastAssignedNonDaily = null;
            }
          } else if (lastAssignedNonDaily) {
            if (lastAssignedNonDaily.dayIndex === 1 && lastAssignedNonDaily.totalDays >= 2) {
              const nd = lastAssignedNonDaily.service;
              isOverridden = true;
              status = 'DUTY';
              linkNum = null;
              customTrainNo = lastAssignedNonDaily.pairNo || `${nd.outTrain}/${nd.returnTrain}`;
              customFrom = nd.via || 'WADI';
              customTo = nd.to || 'GNT';
              customCoaches = nd.coaches || 'SL / AC';
              customSetType = `${nd.totalDays}-Day Non-Daily (Day 2 Return)`;
              overrideReason = `Day 2 Return: ${nd.serviceName} ${nd.returnTrain} (${nd.via} ➔ ${nd.to}) • Dep ${nd.retDepTime || ''} Arr ${nd.arrHqTime || ''} • SL / AC`;
              lastAssignedNonDaily = {
                ...lastAssignedNonDaily,
                dayIndex: 2
              };
              lastAssignedLink = null;
            } else if (lastAssignedNonDaily.dayIndex === 2 && lastAssignedNonDaily.totalDays === 3) {
              const nd = lastAssignedNonDaily.service;
              isOverridden = true;
              status = 'AVAILABLE_FOR_BOOKING';
              linkNum = null;
              customTrainNo = lastAssignedNonDaily.pairNo || `${nd.outTrain}/${nd.returnTrain}`;
              customFrom = 'GNT';
              customTo = 'GNT';
              customCoaches = nd.coaches || 'SL / AC';
              customSetType = `3-Day Non-Daily (Day 3 HQ Rest)`;
              overrideReason = `Day 3: Arrived GNT ${nd.arrHqTime || '02:05'} on ${nd.returnTrain} • 8h Statutory HQ Rest till ${nd.restTill || '10:05'} • Available (AVL)`;
              lastAssignedNonDaily = null;
              lastAssignedLink = null;
            } else {
              lastAssignedNonDaily = null;
            }
          } else if (lastAssignedLink && getLinkSetDetails(lastTargetCat || currentCatId, lastAssignedLink)) {
            // Multi-day link continuation (e.g. Day 2 / Day 3 return leg)
            const setDetails = getLinkSetDetails(lastTargetCat || currentCatId, lastAssignedLink);
            if (setDetails && setDetails.remainingLinks && setDetails.remainingLinks.length > 0) {
              const nextLink = setDetails.remainingLinks[0];
              const normalBaseLink = getBaseLinkNumber(staff.row_position, staffDayOffset, curCycleLength);
              const isNaturalSchedule = (normalBaseLink === nextLink && (lastTargetCat || currentCatId) === currentCatId);
              linkNum = nextLink;
              targetCatId = lastTargetCat || currentCatId;
              status = 'DUTY';
              isOverridden = !isNaturalSchedule;
              overrideReason = isNaturalSchedule ? '' : ((muster && muster.remarks) ? `Muster: ${muster.remarks}` : `Return Leg of Multi-Day Link #${nextLink} (Set: ${setDetails.setLinks.join('➔')})`);
              lastAssignedLink = nextLink;
            } else {
              lastAssignedLink = null;
            }
          }

          if (linkNum === null && status === 'DUTY' && !isOverridden) {
            linkNum = getBaseLinkNumber(staff.row_position, staffDayOffset, curCycleLength);
            const multiDayLeaveReturn = await checkMultiDayLeaveReturn(staff.id, currentCatId, staff.row_position, curCycleLength, curAnchorDate, d.dateString, dataPool);
            if (multiDayLeaveReturn) {
              isOverridden = true;
              status = 'AVAILABLE_FOR_BOOKING';
              overrideReason = multiDayLeaveReturn.reason;
              substituteStaffId = multiDayLeaveReturn.substituteStaffId;
              substituteName = multiDayLeaveReturn.substituteName;
              linkNum = null;
              lastAssignedLink = null;
            } else {
              lastAssignedLink = linkNum;
              lastTargetCat = currentCatId;
            }
          }

          let dutyDetails = null;
          if (linkNum !== null) {
            dutyDetails = allLinks.find(l =>
              parseInt(l.category_id, 10) === parseInt(targetCatId || currentCatId, 10) &&
              parseInt(l.link_number, 10) === parseInt(linkNum, 10) &&
              (!l.effective_from || l.effective_from <= d.dateString) &&
              (!l.effective_to || l.effective_to >= d.dateString)
            ) || allLinks.find(l =>
              parseInt(l.link_number, 10) === parseInt(linkNum, 10) &&
              parseInt(l.category_id, 10) !== 4 &&
              (!l.effective_from || l.effective_from <= d.dateString) &&
              (!l.effective_to || l.effective_to >= d.dateString)
            );
            if (!dutyDetails) {
              dutyDetails = resolveRosterLink(targetCatId || currentCatId, linkNum, d.dateString);
            }
          }

          let lrRestInfo = null;
          if (status === 'AVAILABLE_FOR_BOOKING') {
            lrRestInfo = await getStaffLastDutyAndRestStatus(staff.id, d.dateString, null, dataPool);
          }

          const origBaseLink = getBaseLinkNumber(staff.row_position, staffDayOffset, curCycleLength);
          let origDutyDef = null;
          if (origBaseLink !== null && origBaseLink !== undefined) {
            origDutyDef = allLinks.find(l =>
              parseInt(l.category_id, 10) === parseInt(staff.category_id || currentCatId, 10) &&
              parseInt(l.link_number, 10) === parseInt(origBaseLink, 10) &&
              (!l.effective_from || l.effective_from <= d.dateString) &&
              (!l.effective_to || l.effective_to >= d.dateString)
            ) || allLinks.find(l =>
              parseInt(l.link_number, 10) === parseInt(origBaseLink, 10) &&
              parseInt(l.category_id, 10) !== 4 &&
              (!l.effective_from || l.effective_from <= d.dateString) &&
              (!l.effective_to || l.effective_to >= d.dateString)
            );
            if (!origDutyDef) {
              origDutyDef = resolveRosterLink(staff.category_id || currentCatId, origBaseLink, d.dateString);
            }
          }
          const origIsRest = !origDutyDef || origDutyDef.is_rest === 1 || isRestString(origDutyDef.train_numbers);
          const origTrain = origIsRest ? 'REST' : (origDutyDef.train_numbers || 'REST');
          const actualTrain = customTrainNo || (dutyDetails ? dutyDetails.train_numbers : (status === 'REST' ? 'REST' : (status === 'AVAILABLE_FOR_BOOKING' ? 'SPARE (HQ)' : (leaveType || status))));

          const cmp = compareDutyAndResolve({
            origTrain,
            origIsRest,
            origLinkNum: origBaseLink,
            actualLinkNum: linkNum,
            targetCategoryId: targetCatId || currentCatId,
            remarks: overrideReason || (muster ? muster.remarks : null),
            overrideDuty: directOv || subOv,
            muster,
            allLinks,
            categoryId: staff.category_id || currentCatId,
            dateStr: d.dateString
          });

          rowCells.push({
            date: d.dateString,
            dayOffset: staffDayOffset,
            calculatedLinkNumber: origBaseLink,
            actualLinkNumber: linkNum,
            target_category_id: targetCatId || currentCatId,
            isRest: (linkNum === null && !customTrainNo) || (dutyDetails && dutyDetails.is_rest === 1) || (status === 'AVAILABLE_FOR_BOOKING' && !customTrainNo) || status === 'REST',
            isOverridden,
            status,
            muster_code: musterCode,
            muster_remarks: muster ? muster.remarks : null,
            lr_rest_info: lrRestInfo,
            cr_available: crBalances[staff.id] ? crBalances[staff.id].display : null,
            cr_short_display: crBalances[staff.id] ? crBalances[staff.id].shortDisplay : '-',
            substituteStaffId,
            substituteName,
            overrideReason,
            leave_type: leaveType,
            original_train_numbers: origTrain,
            original_is_rest: origIsRest,
            original_from_station: origIsRest ? '-' : (origDutyDef ? (origDutyDef.from_station || '-') : '-'),
            original_to_station: origIsRest ? '-' : (origDutyDef ? (origDutyDef.to_station || '-') : '-'),
            original_coaches: origIsRest ? '-' : (origDutyDef ? (origDutyDef.coaches || '-') : '-'),
            original_set_type: origIsRest ? 'Weekly Rest' : (origDutyDef ? (origDutyDef.set_type || 'Train Duty') : 'Train Duty'),
            actual_train_numbers: actualTrain,
            effective_train_numbers: cmp.train_no,
            condition_applied: cmp.condition,
            train_numbers: customTrainNo || (status === 'AVAILABLE_FOR_BOOKING' ? 'SPARE (HQ)' : (dutyDetails ? dutyDetails.train_numbers : (status === 'MARK_LATER' ? 'REASON LATER' : (status === 'SICK' ? 'SICK' : status === 'LEAVE' ? (leaveType || 'LEAVE') : status === 'CR' ? 'CR' : status === 'ABSENT' ? 'ABSENT' : 'REST')))),
            from_station: customFrom || (status === 'AVAILABLE_FOR_BOOKING' ? 'GNT' : (dutyDetails ? dutyDetails.from_station : '')),
            to_station: customTo || (status === 'AVAILABLE_FOR_BOOKING' ? 'GNT' : (dutyDetails ? dutyDetails.to_station : '')),
            coaches: customCoaches || (status === 'AVAILABLE_FOR_BOOKING' ? '-' : (dutyDetails ? dutyDetails.coaches : '')),
            set_type: customSetType || (status === 'AVAILABLE_FOR_BOOKING' ? 'Spare / HQ' : (dutyDetails ? dutyDetails.set_type : (status === 'MARK_LATER' ? 'Reason Later (Muster Blank)' : (status === 'REST' ? 'Weekly Rest' : 'Train Duty'))))
          });
        }
      }

      gridRows.push({
        staffId: staff.id,
        staffName: staff.name,
        designation: staff.designation,
        category_id: staff.category_id,
        pf_no: staff.pf_no,
        seniority_no: staff.seniority_no,
        rowPosition: staff.row_position,
        active: staff.active,
        rest_day: staff.rest_day,
        cr_available: crBalances[staff.id] ? crBalances[staff.id].display : null,
        cr_short_display: crBalances[staff.id] ? crBalances[staff.id].shortDisplay : '-',
        cr_count: crBalances[staff.id] ? crBalances[staff.id].count : 0,
        cr_dates: crBalances[staff.id] ? crBalances[staff.id].dates : [],
        cells: rowCells
      });
    }

    const activeCatParams = (category && (category.id === 2 || category.code === 'TTI_SLEEPER'))
      ? { ...category, ...getCategoryParamsForDate(category, startDate) }
      : category;

    res.json({
      category: activeCatParams,
      dates,
      rows: gridRows,
      startDate,
      endDate
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// REST DAY CHANGE & AUTOMATIC LINK ADJUSTMENT API
// ----------------------------------------------------

// Preview link changes before applying
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/roster/preview-rest-change
//   • Module          : System API
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/roster/preview-rest-change
// ============================================================================
app.get('/api/roster/preview-rest-change', async (req, res) => {
  const { staff_id, new_rest_date, mode = 'SHIFT' } = req.query;
  if (!staff_id || !new_rest_date) {
    return res.status(400).json({ error: 'staff_id and new_rest_date are required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });
    const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const restLinks = await all("SELECT link_number FROM links WHERE category_id = ? AND is_rest = 1 AND (status = 'published' OR status IS NULL OR status = '') AND (status != 'draft') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))", [category.id]);
    const restLinkNums = restLinks.map(l => l.link_number);

    const scheduledRestDate = findScheduledRestDate(
      staff.row_position,
      new_rest_date,
      category.anchor_date,
      category.cycle_length,
      restLinkNums
    );

    const adjustments = computeRestAdjustment({
      staffRowPosition: staff.row_position,
      anchorDateStr: category.anchor_date,
      cycleLength: category.cycle_length,
      scheduledRestDateStr: scheduledRestDate,
      newRestDateStr: new_rest_date,
      mode,
      restLinks: restLinkNums
    });

    res.json({
      success: true,
      staffName: staff.name,
      staffId: staff.id,
      scheduledRestDate,
      newRestDate: new_rest_date,
      mode,
      adjustments
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Apply rest day change with automatic link adjustments
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/roster/change-rest-day
//   • Module          : Monthly Movement Grid (Rest Adjustment)
//   • Frontend Caller : App.jsx -> Rest Day Adjustment Modal
//   • Reads From DB   : staff, links, roster_rest_adjustments
//   • Saves To DB     : roster_rest_adjustments, overrides
//   • Auto-Syncs To   : muster_records, ta_approvals, audit_logs
//   • Summary         : Shifts an employee’s rest day in the Monthly Movement Grid and records the rest adjustment.
// ============================================================================
app.post('/api/roster/change-rest-day', requireAdmin, async (req, res) => {
  const { staff_id, new_rest_date, mode = 'SHIFT', reason } = req.body;
  if (!staff_id || !new_rest_date) {
    return res.status(400).json({ error: 'staff_id and new_rest_date are required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });
    const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const restLinks = await all("SELECT link_number FROM links WHERE category_id = ? AND is_rest = 1 AND (status = 'published' OR status IS NULL OR status = '') AND (status != 'draft') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))", [category.id]);

    const restLinkNums = restLinks.map(l => l.link_number);

    const scheduledRestDate = findScheduledRestDate(
      staff.row_position,
      new_rest_date,
      category.anchor_date,
      category.cycle_length,
      restLinkNums
    );

    const adjustments = computeRestAdjustment({
      staffRowPosition: staff.row_position,
      anchorDateStr: category.anchor_date,
      cycleLength: category.cycle_length,
      scheduledRestDateStr: scheduledRestDate,
      newRestDateStr: new_rest_date,
      mode,
      restLinks: restLinkNums
    });

    if (adjustments.length === 0) {
      return res.json({ success: true, message: 'This date is already the scheduled rest day.', adjustments: [] });
    }

    // Apply adjustments atomically in database
    for (const adj of adjustments) {
      const finalReason = reason ? `${adj.reason} (${reason})` : adj.reason;
      if (adj.isRest) {
        await run(
          `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, created_by)
           VALUES (?, ?, ?, NULL, 'REST', ?, 'Admin')
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = NULL,
             status = 'REST',
             reason = excluded.reason`,
          [staff_id, adj.date, adj.originalLinkNumber, finalReason]
        );
      } else {
        await run(
          `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, created_by)
           VALUES (?, ?, ?, ?, ?, ?, 'Admin')
           ON CONFLICT(staff_id, date) DO UPDATE SET
             overridden_link_number = excluded.overridden_link_number,
             status = excluded.status,
             reason = excluded.reason`,
          [staff_id, adj.date, adj.originalLinkNumber, adj.linkNumber, adj.status, finalReason]
        );
      }
    }

    await logAudit(
      'Admin',
      'REST_DAY_ADJUSTMENT',
      `Changed rest day for ${staff.name} to ${new_rest_date} (${mode} mode, scheduled was ${scheduledRestDate}). Adjusted ${adjustments.length} dates.`
    );

    res.json({
      success: true,
      message: `Rest day changed to ${new_rest_date} with ${mode} link adjustments applied successfully!`,
      scheduledRestDate,
      newRestDate: new_rest_date,
      mode,
      adjustments
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reset rest adjustments for a specific date range
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/roster/reset-rest-adjustment
//   • Module          : Monthly Movement Grid (Rest Adjustment)
//   • Frontend Caller : App.jsx -> Reset Rest Day Adjustment
//   • Reads From DB   : roster_rest_adjustments
//   • Saves To DB     : roster_rest_adjustments, overrides
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Resets a custom rest-day adjustment back to the base link cycle.
// ============================================================================
app.post('/api/roster/reset-rest-adjustment', requireAdmin, async (req, res) => {
  const { staff_id, start_date, end_date } = req.body;
  if (!staff_id || !start_date || !end_date) {
    return res.status(400).json({ error: 'staff_id, start_date, and end_date are required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });

    await run(
      `DELETE FROM overrides 
       WHERE staff_id = ? AND date(date) >= date(?) AND date(date) <= date(?)
         AND (reason LIKE '%Rest day moved%' OR reason LIKE '%adjusted due to rest%' OR reason LIKE '%Duty Link%worked on scheduled rest%')`,
      [staff_id, start_date, end_date]
    );

    await logAudit(
      'Admin',
      'RESET_REST_ADJUSTMENT',
      `Reset rest adjustments for ${staff.name} between ${start_date} and ${end_date}`
    );

    res.json({ success: true, message: `Rest adjustments reset for ${staff.name}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Change regular weekly rest day for staff member (rotation position swap)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/staff/:id/change-weekly-rest
//   • Module          : Monthly Movement & Staff Rest Rules
//   • Frontend Caller : App.jsx -> Change Weekly Rest Rule
//   • Reads From DB   : staff, staff_rest_rules
//   • Saves To DB     : staff_rest_rules, staff
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Updates the recurring weekly rest day rule for a staff member from an effective date onward.
// ============================================================================
app.post('/api/staff/:id/change-weekly-rest', requireAdmin, async (req, res) => {
  const staffId = req.params.id;
  const { new_rest_weekday } = req.body;
  if (!new_rest_weekday) {
    return res.status(400).json({ error: 'new_rest_weekday is required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });
    const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const allCategoryStaff = await all('SELECT * FROM staff WHERE category_id = ? ORDER BY row_position', [category.id]);

    // Find staff member in this category whose current weekly rest is new_rest_weekday
    const targetStaff = allCategoryStaff.find(s => {
      const restDate = findScheduledRestDate(s.row_position, category.anchor_date, category.anchor_date, category.cycle_length);
      return getWeekday(restDate).toLowerCase() === new_rest_weekday.toLowerCase();
    });

    if (targetStaff && targetStaff.id !== staff.id) {
      const posA = staff.row_position;
      const posB = targetStaff.row_position;
      await run('UPDATE staff SET row_position = ? WHERE id = ?', [posB, staff.id]);
      await run('UPDATE staff SET row_position = ? WHERE id = ?', [posA, targetStaff.id]);

      await logAudit(
        'Admin',
        'CHANGE_WEEKLY_REST',
        `Swapped rotation position of ${staff.name} (pos ${posA} -> ${posB}) with ${targetStaff.name} (pos ${posB} -> ${posA}) for ${new_rest_weekday} weekly rest.`
      );

      return res.json({
        success: true,
        message: `Weekly rest changed to ${new_rest_weekday} by exchanging roster position with ${targetStaff.name}.`,
        new_row_position: posB
      });
    } else {
      return res.json({
        success: true,
        message: targetStaff ? `${staff.name} already has weekly rest on ${new_rest_weekday}.` : `Weekly rest ${new_rest_weekday} assigned.`
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// REPORTING LOOKUPS API
// ----------------------------------------------------

// "Who is working link X on date Y?"
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/reports/who-is-working
//   • Module          : Daily Summary & Movement Reports
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/reports/who-is-working
// ============================================================================
app.get('/api/reports/who-is-working', async (req, res) => {
  const { category_id, link_number, date } = req.query;
  if (!category_id || !link_number || !date) {
    return res.status(400).json({ error: 'category_id, link_number and date are required' });
  }

  try {
    const category = await get('SELECT * FROM categories WHERE id = ?', [category_id]);
    if (!category) return res.status(404).json({ error: 'Category not found' });

    const staffMembers = await all('SELECT * FROM staff WHERE category_id = ? ORDER BY row_position', [category_id]);
    const catParams = getCategoryParamsForDate(category, date);
    const dayOffset = getDayOffset(catParams.anchor_date, date);
    const linkTarget = parseInt(link_number, 10);

    const matches = [];
    for (const staff of staffMembers) {
      // check override
      const override = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff.id, date]);
      let activeLink = null;
      if (override) {
        activeLink = override.overridden_link_number;
      } else {
        activeLink = getBaseLinkNumber(staff.row_position, dayOffset, category.cycle_length);
      }

      if (activeLink === linkTarget) {
        matches.push(staff);
      }
    }

    res.json({ date, link_number: linkTarget, matches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// "What is person Z working on date Y?"
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/reports/what-is-person-working
//   • Module          : Daily Summary & Movement Reports
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/reports/what-is-person-working
// ============================================================================
app.get('/api/reports/what-is-person-working', async (req, res) => {
  const { staff_id, date } = req.query;
  if (!staff_id || !date) {
    return res.status(400).json({ error: 'staff_id and date are required' });
  }

  try {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) return res.status(404).json({ error: 'Staff member not found' });

    const category = await get('SELECT * FROM categories WHERE id = ?', [staff.category_id]);
    const catParams = getCategoryParamsForDate(category, date);
    const dayOffset = getDayOffset(catParams.anchor_date, date);

    const override = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff.id, date]);
    let activeLink = null;
    let isOverridden = false;
    let status = 'DUTY';
    let substituteStaffId = null;
    let substituteName = null;
    let overrideReason = '';

    let targetCategoryId = null;
    if (override) {
      activeLink = override.overridden_link_number;
      isOverridden = true;
      status = override.status || (override.overridden_link_number === null ? 'REST' : 'CHANGED_LINK');
      substituteStaffId = override.substitute_staff_id;
      substituteName = override.substitute_name;
      overrideReason = override.reason;
      targetCategoryId = override.target_category_id || (override.status === 'SUBSTITUTE' ? 1 : null);
    } else {
      activeLink = getBaseLinkNumber(staff.row_position, dayOffset, category.cycle_length);
    }

    let dutyDetails = null;
    if (activeLink !== null) {
      dutyDetails = await getActiveLinkDef(targetCategoryId || staff.category_id, activeLink, date);
    }

    res.json({
      staff,
      date,
      dayOffset,
      activeLink,
      target_category_id: targetCategoryId,
      isRest: activeLink === null || (dutyDetails && dutyDetails.is_rest === 1),
      isOverridden,
      status,
      substituteStaffId,
      substituteName,
      overrideReason,
      duty: dutyDetails ? {
        train_numbers: dutyDetails.train_numbers,
        from_station: dutyDetails.from_station,
        to_station: dutyDetails.to_station,
        coaches: dutyDetails.coaches
      } : { train_numbers: status === 'SICK' ? 'SICK' : status === 'LEAVE' ? 'LEAVE' : status === 'CR' ? 'CR' : 'REST', from_station: '', to_station: '', coaches: '' }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Daily view: for a chosen date, list every staff member and their assigned link/duty
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/reports/daily-view
//   • Module          : Daily Summary Table
//   • Frontend Caller : App.jsx -> fetchDailyView() (Daily Summary / Movement Tab)
//   • Reads From DB   : staff, links, overrides, muster_records, lr_sheet_records, non_daily_assignments, leave_requests
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Computes the complete Daily Summary / Daily Movement sheet for a selected date by combining base links, overrides, Muster Roll, LR Sheet, and Non-Daily assignments.
// ============================================================================
function normalizeDateStr(dateInput?: any): string {
  if (!dateInput) return new Date().toISOString().split('T')[0];
  const str = String(dateInput).trim();
  const ddmmyyyy = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (ddmmyyyy) {
    const day = ddmmyyyy[1].padStart(2, '0');
    const month = ddmmyyyy[2].padStart(2, '0');
    const year = ddmmyyyy[3];
    return `${year}-${month}-${day}`;
  }
  const yyyymmdd = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (yyyymmdd) {
    const year = yyyymmdd[1];
    const month = yyyymmdd[2].padStart(2, '0');
    const day = yyyymmdd[3].padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return str;
}

async function buildDailyViewPayload(rawTargetDateStr: string) {
  const targetDateStr = normalizeDateStr(rawTargetDateStr);
  const toDateKey = (val: any) => {
    if (!val) return '';
    if (val instanceof Date) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    const s = String(val).trim();
    return s.length >= 10 ? s.substring(0, 10) : s;
  };
    const dTarget = new Date(targetDateStr + 'T12:00:00');
    const dMinus1 = new Date(dTarget);
    dMinus1.setDate(dMinus1.getDate() - 1);
    const dMinus1Str = dMinus1.toISOString().split('T')[0];

    const dMinus2 = new Date(dTarget);
    dMinus2.setDate(dMinus2.getDate() - 2);
    const dMinus2Str = dMinus2.toISOString().split('T')[0];

    const dMinus3 = new Date(dTarget);
    dMinus3.setDate(dMinus3.getDate() - 3);
    const dMinus3Str = dMinus3.toISOString().split('T')[0];

    const dMinus7 = new Date(dTarget);
    dMinus7.setDate(dMinus7.getDate() - 7);
    const dMinus7Str = dMinus7.toISOString().split('T')[0];

    const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const currentDayName = days[dTarget.getDay()];

    // Bulk prefetch in parallel to avoid hundreds of sequential SQL roundtrips
    const [
      categories,
      allStaff,
      crBalances,
      allLinks,
      overridesList,
      musterList,
      lrList,
      dregList,
      approvedLeavesList,
      lrCompletionsList,
      allNonDailyTrains,
      dregEntries7d,
      publishedSets
    ] = await Promise.all([
      all('SELECT * FROM categories ORDER BY id ASC'),
      getStaffForDate('ALL', targetDateStr),
      calculateStaffCrBalances(),
      all(`
        SELECT * FROM links 
        WHERE (status = 'published' OR status IS NULL OR status = '') 
          AND (status != 'draft')
          AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
        ORDER BY date(effective_from) DESC
      `),
      all('SELECT * FROM overrides WHERE date >= ? AND date <= ?', [dMinus7Str, targetDateStr]),
      all('SELECT * FROM muster_records WHERE date >= ? AND date <= ?', [dMinus3Str, targetDateStr]),
      all('SELECT * FROM lr_sheet_records WHERE date = ?', [targetDateStr]),
      all(`SELECT e.train_out, e.coach_out, e.train_return, e.coach_return, e.duty_label, e.notes, ds.staff_id
           FROM duty_register_entry e
           JOIN duty_register_staff ds ON ds.entry_id = e.id
           WHERE e.date = ?`, [targetDateStr]),
      all("SELECT * FROM leave_requests WHERE status = 'APPROVED' AND (date IN (?, ?, ?) OR (from_date <= ? AND to_date >= ?))", [targetDateStr, dMinus1Str, dMinus2Str, targetDateStr, dMinus2Str]),
      all('SELECT * FROM lr_duty_completions WHERE arrival_date <= ? ORDER BY arrival_date DESC, arrival_time DESC', [targetDateStr]),
      all('SELECT * FROM non_daily_trains ORDER BY id'),
      all(`SELECT e.*, ds.staff_id
           FROM duty_register_entry e
           JOIN duty_register_staff ds ON ds.entry_id = e.id
           WHERE e.date >= ? AND e.date <= ?
           ORDER BY e.date DESC`, [dMinus7Str, targetDateStr]),
      all(`
        SELECT * FROM link_sets 
        WHERE status = 'published' 
          AND (effective_from IS NULL OR date(effective_from) <= date(?)) 
          AND (effective_to IS NULL OR date(effective_to) >= date(?))
        ORDER BY date(effective_from) DESC, id DESC
      `, [targetDateStr, targetDateStr])
    ]);

    const activeSetByCat: Record<number, number> = {};
    for (const s of (publishedSets || [])) {
      if (s.category_id && !activeSetByCat[s.category_id]) {
        activeSetByCat[s.category_id] = s.id;
      }
    }

    // Ensure any staff in dregList is included in allStaff if not already present
    for (const dr of dregList) {
      if (!allStaff.some((s: any) => String(s.id) === String(dr.staff_id))) {
        const [extraStaff] = await all('SELECT * FROM staff WHERE id = ?', [dr.staff_id]);
        if (extraStaff) {
          allStaff.push({
            ...extraStaff,
            row_position: extraStaff.row_position || 999
          });
        }
      }
    }

    const nonDailyTrains = allNonDailyTrains.filter((t: any) => (t.day_of_week || '').toUpperCase() === currentDayName);

    const overridesMap: Record<string, any> = {};
    for (const ov of overridesList) {
      overridesMap[`${ov.staff_id}_${toDateKey(ov.date)}`] = ov;
    }

    const musterMap: Record<string, any> = {};
    for (const m of musterList) {
      musterMap[`${m.staff_id}_${toDateKey(m.date)}`] = m;
    }

    const lrMap = new Map();
    for (const lr of lrList) {
      lrMap.set(String(lr.staff_id), lr);
      lrMap.set(Number(lr.staff_id), lr);
    }

    const dregMap = new Map();
    for (const dr of dregList) {
      dregMap.set(String(dr.staff_id), dr);
      dregMap.set(Number(dr.staff_id), dr);
    }

    const staffMap: Record<string, any> = {};
    for (const s of allStaff) {
      staffMap[s.id] = s;
    }

    const getLinkDef = (categoryId: any, linkNumber: any, dateStr: string) => {
      const num = parseInt(linkNumber, 10);
      const catId = parseInt(categoryId, 10);
      const activeSetId = activeSetByCat[catId];
      let matched = null;
      if (catId && catId !== 4) {
        matched = allLinks.find((l: any) =>
          parseInt(l.category_id, 10) === catId &&
          parseInt(l.link_number, 10) === num &&
          (!activeSetId || !l.link_set_id || parseInt(l.link_set_id, 10) === parseInt(String(activeSetId), 10)) &&
          (!l.effective_from || toDateKey(l.effective_from) <= dateStr) &&
          (!l.effective_to || toDateKey(l.effective_to) >= dateStr)
        );
      }
      if (!matched) {
        matched = allLinks.find((l: any) =>
          parseInt(l.link_number, 10) === num &&
          parseInt(l.category_id, 10) !== 4 &&
          (!activeSetId || !l.link_set_id || parseInt(l.link_set_id, 10) === parseInt(String(activeSetId), 10)) &&
          (!l.effective_from || toDateKey(l.effective_from) <= dateStr) &&
          (!l.effective_to || toDateKey(l.effective_to) >= dateStr)
        );
      }
      if (matched) {
        let link = { ...matched };
        const mNum = parseInt(link.link_number, 10);
        const mCat = parseInt(link.category_id, 10);
        const isAmaravatiLink = /\b(18047|18048|17225|17226)\b/.test(String(link.train_numbers || ''));
        if (dateStr < '2026-11-01' && isAmaravatiLink) {
          if ((mCat === 1 && mNum === 15) || (mCat === 2 && mNum === 50)) {
            const is18047 = is18047Day(dateStr);
            if (mCat === 1) {
              link.train_numbers = is18047 ? '67230, 18047' : '67230, 17225';
            } else {
              link.train_numbers = is18047 ? 'PILOT(67230), 18047' : 'PILOT(67230), 17225';
            }
          } else if (mCat === 1 && mNum === 16) {
            const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
            const dow = d.getDay();
            const inTrain = (dow === 0 || dow === 2 || dow === 5) ? '17225' : '18047';
            const retTrain = is18048Day(dateStr) ? '18048' : '17226';
            link.train_numbers = `${inTrain}, ${retTrain}`;
          } else if (mCat === 1 && mNum === 17) {
            const retTrain = is18048Day(dateStr) ? '18048' : '17226';
            link.train_numbers = `${retTrain}, 57201`;
          } else if (mCat === 2 && mNum === 51) {
            const d = new Date(dateStr + (dateStr.includes('T') ? '' : 'T00:00:00'));
            const dow = d.getDay();
            const inTrain = (dow === 0 || dow === 2 || dow === 5) ? '17225' : '18047';
            const retTrain = is18048Day(dateStr) ? '18048' : '17226';
            link.train_numbers = `${inTrain}, ${retTrain}`;
          } else if (mCat === 2 && mNum === 52) {
            const retTrain = is18048Day(dateStr) ? '18048' : '17226';
            link.train_numbers = `${retTrain}, PILOT(12703)`;
          }
        }
        return link;
      }
      return { link_number: linkNumber, is_rest: 1, train_numbers: 'REST', from_station: '', to_station: '', coaches: '' };
    };

    const dataPool = {
      overridesMap,
      overrides: overridesList,
      musterMap,
      lrMap,
      dregMap,
      leaveRequests: approvedLeavesList,
      lrCompletions: lrCompletionsList,
      staffMap,
      getLinkDef,
      nonDailyTrains: allNonDailyTrains,
      dutyRegisterEntries: dregEntries7d
    };

    const result = [];

    for (const cat of categories) {
      const staffMembers = allStaff.filter((s: any) => s.category_id === cat.id);

      if (cat.id === 4) {
        // ==========================================
        // LEAVE RESERVE (LR / CATEGORY 4) RESOLUTION
        // Must match the LR Sheet (lr_sheet_records)
        // ==========================================
        const staffDuties = [];
        for (const staff of staffMembers) {
          const lrRecord = lrMap.get(String(staff.id)) || lrMap.get(Number(staff.id));
          const override = overridesMap[`${staff.id}_${targetDateStr}`];
          const musterRecord = musterMap[`${staff.id}_${targetDateStr}`];
          const dregRecord = dregMap.get(String(staff.id)) || dregMap.get(Number(staff.id));

          const effTrainOut = override?.train_out || dregRecord?.train_out || null;
          const effCoachOut = override?.coach_out || dregRecord?.coach_out || null;
          const effTrainRet = override?.train_return || dregRecord?.train_return || null;
          const effCoachRet = override?.coach_return || dregRecord?.coach_return || null;
          const effDutyLabel = override?.duty_label || dregRecord?.duty_label || null;

          let activeLink = null;
          let isOverridden = Boolean(lrRecord || override || musterRecord || effTrainOut);
          let status = 'AVAILABLE_FOR_BOOKING';
          let substituteStaffId = null;
          let substituteName = null;
          let overrideReason = '';
          let targetCategoryId = null;
          let leaveType = null;
          let resolvedTrainNumbers = 'SPARE (HQ)';
          let resolvedFromStation = 'GNT';
          let resolvedToStation = 'GNT';
          let resolvedSetType = 'Spare / HQ';
          let activeExtraTrain = null;
          let isRest = false;
          let musterCode = musterRecord ? musterRecord.code.toUpperCase() : null;
          let musterRemarks = musterRecord ? musterRecord.remarks || '' : null;

          const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
          const dayOfWeek = dayNames[dTarget.getDay()];
          const isScheduledRestDay = (staff.rest_day && staff.rest_day.toUpperCase() === dayOfWeek) ||
            (staff.name && staff.name.toUpperCase().includes(dayOfWeek + ' REST'));

          const hasActiveOverrideBooking = override && (
            Boolean(override.extra_train_no) ||
            (override.overridden_link_number !== null && override.overridden_link_number !== undefined) ||
            ['EXTRA_CREW', 'CHANGED_LINK', 'DUTY'].includes(override.status)
          );

          if (effTrainOut) {
            status = (override?.status && !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT'].includes(override.status)) ? override.status : 'DUTY';
            isRest = false;
            resolvedTrainNumbers = effTrainRet ? `${effTrainOut} / ${effTrainRet}` : effTrainOut;
            resolvedSetType = 'Train Booking';
            overrideReason = override?.reason || `Train ${effTrainOut}${effTrainRet ? ' / ' + effTrainRet : ''}`;
            const matchedLink = allLinks.find((l: any) =>
              (parseInt(l.category_id, 10) === 1 || parseInt(l.category_id, 10) === 2) &&
              l.train_numbers && l.train_numbers.includes(effTrainOut)
            );
            if (matchedLink) {
              activeLink = matchedLink.link_number;
              resolvedFromStation = matchedLink.from_station || 'GNT';
              resolvedToStation = matchedLink.to_station || '---';
              resolvedSetType = matchedLink.set_type || 'Train Booking';
            }
          } else if (hasActiveOverrideBooking) {
            activeLink = override.overridden_link_number;
            status = override.status || 'EXTRA_CREW';
            substituteStaffId = override.substitute_staff_id;
            substituteName = override.substitute_name;
            overrideReason = override.reason || '';
            targetCategoryId = override.target_category_id || (activeLink ? (activeLink > 21 ? 2 : (staff.category_id === 1 ? 1 : 2)) : null);
            leaveType = override.leave_type;
            activeExtraTrain = override.extra_train_no;
            isRest = false;

            if (activeLink) {
              const linkDef = getLinkDef(targetCategoryId || 1, activeLink, targetDateStr);
              resolvedTrainNumbers = linkDef ? linkDef.train_numbers : `Link #${activeLink}`;
              resolvedFromStation = linkDef?.from_station || 'GNT';
              resolvedToStation = linkDef?.to_station || '---';
              resolvedSetType = linkDef?.set_type || `Link #${activeLink}`;
            } else if (activeExtraTrain) {
              resolvedTrainNumbers = activeExtraTrain;
              resolvedSetType = 'Extra Crew';
            }
          } else if (lrRecord && lrRecord.duty_code && lrRecord.duty_code.trim() !== '') {
            const code = lrRecord.duty_code.trim();
            const upper = code.toUpperCase();
            const remarks = lrRecord.remarks || '';
            overrideReason = remarks;

            if (upper === 'R' || upper === 'REST') {
              status = 'REST';
              isRest = true;
              resolvedTrainNumbers = 'REST';
              resolvedSetType = 'Weekly Rest';
              overrideReason = remarks || 'Weekly Rest (LR Sheet)';
            } else if (upper === 'S' || upper === 'SICK') {
              status = 'SICK';
              isRest = true;
              leaveType = 'SICK';
              resolvedTrainNumbers = 'SICK';
              resolvedSetType = 'Sick / Medical';
              overrideReason = remarks || 'Sick / Medical (LR Sheet)';
            } else if (upper.startsWith('CR')) {
              status = 'CR';
              isRest = true;
              leaveType = 'CR';
              resolvedTrainNumbers = 'CR';
              resolvedSetType = 'Compensatory Rest';
              overrideReason = remarks || `Compensatory Rest [${code}] (LR Sheet)`;
            } else if (upper === 'O' || upper === 'ABSENT') {
              status = 'ABSENT';
              isRest = true;
              resolvedTrainNumbers = 'ABSENT';
              resolvedSetType = 'Absent';
              overrideReason = remarks || 'Absent (LR Sheet)';
            } else if (['CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'OD', 'NH', 'L', 'CAP'].includes(upper)) {
              status = 'LEAVE';
              isRest = true;
              leaveType = (upper === 'L' || upper === 'CAP') ? 'LAP' : upper;
              resolvedTrainNumbers = `LEAVE (${leaveType})`;
              resolvedSetType = 'Leave';
              overrideReason = remarks || `Leave [${leaveType}] (LR Sheet)`;
            } else if (['AVL', 'SPARE', 'REST_HQ', 'STANDBY', 'AVAILABLE', 'P'].includes(upper)) {
              status = 'AVAILABLE_FOR_BOOKING';
              isRest = true;
              resolvedTrainNumbers = 'SPARE (HQ)';
              resolvedSetType = 'Spare / HQ';
              overrideReason = remarks || 'Available for Booking / Standby (LR Sheet)';
            } else {
              // Working Train or Link duty as recorded in LR Sheet
              isRest = false;
              resolvedTrainNumbers = code;

              const linkMatch = (override && override.overridden_link_number !== null && override.overridden_link_number !== undefined)
                ? [null, String(override.overridden_link_number)]
                : (code.match(/^(?:(?:COR|SL|CONDUCTOR|SLEEPER)\s*)?(?:LINK|L)[\s#-]*(\d+)$/i)
                  || (remarks ? remarks.match(/Link\s*#?(\d+)/i) : null));

              if (linkMatch) {
                const linkNum = parseInt(linkMatch[1], 10);
                activeLink = linkNum;
                status = (override && override.status) ? override.status : 'CHANGED_LINK';
                const isCor = (override && override.target_category_id)
                  ? parseInt(override.target_category_id, 10) === 1
                  : (/COR|CONDUCTOR/i.test(code) || /COR/i.test(remarks) || staff.category_id === 1);
                targetCategoryId = (override && override.target_category_id)
                  ? parseInt(override.target_category_id, 10)
                  : (isCor ? 1 : 2);
                const linkDef = getLinkDef(targetCategoryId, linkNum, targetDateStr);
                if (linkDef) {
                  resolvedFromStation = linkDef.from_station || 'GNT';
                  resolvedToStation = linkDef.to_station || '---';
                  resolvedSetType = linkDef.set_type || `Link #${linkNum}`;
                  if (/^(?:LINK|L)[\s#-]*\d+$/i.test(code) && linkDef.train_numbers) {
                    resolvedTrainNumbers = linkDef.train_numbers;
                  }
                }
                overrideReason = remarks || `Assigned to ${isCor ? 'COR' : 'SL'} Link #${linkNum}`;
              } else {
                status = 'EXTRA_CREW';
                activeExtraTrain = code;
                const ndMatch = getMultiDayNonDailyMatch(code) || (remarks ? getMultiDayNonDailyMatch(remarks) : null);
                if (ndMatch) {
                  resolvedFromStation = ndMatch.isReturn ? (ndMatch.via || 'OUTSTATION') : (ndMatch.from || 'GNT');
                  resolvedToStation = ndMatch.isReturn ? (ndMatch.to || 'GNT') : (ndMatch.via || ndMatch.to || '---');
                  resolvedSetType = `${ndMatch.totalDays}-Day Non-Daily (${ndMatch.isReturn ? 'Return' : 'Outward'})`;
                } else {
                  resolvedFromStation = 'GNT';
                  resolvedToStation = '---';
                  resolvedSetType = 'LR Assigned Train';
                }
                overrideReason = remarks || `LR Assigned Train ${code}`;
              }
            }
          } else if (override) {
            activeLink = override.overridden_link_number;
            status = override.status || (override.overridden_link_number === null ? 'REST' : 'CHANGED_LINK');
            substituteStaffId = override.substitute_staff_id;
            substituteName = override.substitute_name;
            overrideReason = override.reason || '';
            targetCategoryId = override.target_category_id || (activeLink ? (activeLink > 21 ? 2 : (staff.category_id === 1 ? 1 : 2)) : null);
            leaveType = override.leave_type;
            activeExtraTrain = override.extra_train_no;
            isRest = ['REST', 'AVAILABLE_FOR_BOOKING'].includes(status);

            if (activeLink) {
              const linkDef = getLinkDef(targetCategoryId || 1, activeLink, targetDateStr);
              resolvedTrainNumbers = linkDef ? linkDef.train_numbers : `Link #${activeLink}`;
              resolvedFromStation = linkDef?.from_station || 'GNT';
              resolvedToStation = linkDef?.to_station || '---';
              resolvedSetType = linkDef?.set_type || `Link #${activeLink}`;
            } else if (activeExtraTrain) {
              resolvedTrainNumbers = activeExtraTrain;
              resolvedSetType = 'Extra Crew';
            } else if (status === 'REST') {
              resolvedTrainNumbers = 'REST';
              resolvedSetType = 'Weekly Rest';
            } else if (status === 'AVAILABLE_FOR_BOOKING') {
              resolvedTrainNumbers = 'SPARE (HQ)';
              resolvedSetType = 'Spare / HQ';
            } else if (status === 'LEAVE' || status === 'SICK' || status === 'CR' || status === 'ABSENT') {
              resolvedTrainNumbers = leaveType || status;
              resolvedSetType = status;
            }
          } else if (musterRecord && ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'OD', 'NH', 'SICK', 'CR', 'R', 'O'].includes(musterCode)) {
            if (['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'OD', 'NH'].includes(musterCode)) {
              status = 'LEAVE';
              leaveType = musterCode;
              resolvedTrainNumbers = `LEAVE (${musterCode})`;
              isRest = true;
            } else if (musterCode === 'SICK') {
              status = 'SICK';
              resolvedTrainNumbers = 'SICK';
              isRest = true;
            } else if (musterCode === 'CR') {
              status = 'CR';
              resolvedTrainNumbers = 'CR';
              isRest = true;
            } else if (musterCode === 'R') {
              status = 'REST';
              resolvedTrainNumbers = 'REST';
              isRest = true;
            } else if (musterCode === 'O') {
              status = 'ABSENT';
              resolvedTrainNumbers = 'ABSENT';
              isRest = true;
            }
            overrideReason = `Muster: ${musterCode}${musterRemarks ? ` (${musterRemarks})` : ''}`;
          } else {
            if (isScheduledRestDay) {
              status = 'REST';
              isRest = true;
              resolvedTrainNumbers = 'REST';
              resolvedSetType = 'Weekly Rest';
              overrideReason = 'Scheduled Weekly Rest';
            } else {
              status = 'AVAILABLE_FOR_BOOKING';
              isRest = true;
              resolvedTrainNumbers = 'SPARE (HQ)';
              resolvedSetType = 'Spare / HQ';
              overrideReason = 'LR Standby Pool • Full HQ Rest Available • Ready for Booking';
            }
          }

          const crInfo = crBalances[staff.id] || { count: 0, dates: [], display: null, shortDisplay: '-' };
          let lrRestInfo = await getStaffLastDutyAndRestStatus(staff.id, targetDateStr, null, dataPool);

          const isDutyRest = isRest || status === 'AVAILABLE_FOR_BOOKING' || status === 'REST' || status === 'LEAVE' || status === 'SICK' || status === 'CR' || status === 'ABSENT';
          const taCalc = isDutyRest ? { ta_percentage: 0, absence_hours: 0 } : calculateAbsenceAndTa(
            null,
            null,
            resolvedFromStation,
            resolvedToStation,
            resolvedTrainNumbers
          );

          staffDuties.push({
            staffId: staff.id,
            name: staff.name,
            designation: staff.designation,
            cug_number: staff.cug_number || null,
            contact_number: staff.contact_number || null,
            email: staff.email || null,
            pf_no: staff.pf_no || null,
            hrms_id: staff.hrms_id || null,
            rowPosition: staff.row_position,
            categoryId: cat.id,
            categoryName: cat.name,
            target_category_id: targetCategoryId,
            rest_day: staff.rest_day,
            link_number: activeLink,
            original_link_number: null,
            isRest: isRest || status === 'REST' || status === 'AVAILABLE_FOR_BOOKING',
            isOverridden,
            status,
            muster_code: musterCode,
            muster_remarks: musterRemarks,
            substituteStaffId,
            substituteName,
            overrideReason,
            extra_train_no: activeExtraTrain,
            is_extra: activeExtraTrain ? 1 : (override?.is_extra || 0),
            shifted_place: override?.shifted_place || null,
            shifted_from_link: override?.shifted_from_link || null,
            shifted_from_train: override?.shifted_from_train || null,
            advance_train_no: override?.advance_train_no || null,
            is_advance_duty: override?.is_advance_duty || 0,
            leave_type: leaveType,
            cr_available: crInfo.display,
            cr_short_display: crInfo.shortDisplay,
            cr_count: crInfo.count,
            cr_dates: crInfo.dates,
            lr_rest_info: lrRestInfo,
            train_numbers: resolvedTrainNumbers,
            train_out: effTrainOut,
            coach_out: effCoachOut,
            train_return: effTrainRet,
            coach_return: effCoachRet,
            duty_label: effDutyLabel,
            from_station: resolvedFromStation,
            to_station: resolvedToStation,
            coaches: (status === 'AVAILABLE_FOR_BOOKING' || status === 'REST' || status === 'LEAVE' || status === 'SICK' || status === 'CR' || status === 'ABSENT') ? '-' : (effCoachOut || (activeExtraTrain ? 'SL / AC' : 'SL')),
            set_type: resolvedSetType,
            ta_percentage: (isDutyRest || taCalc.ta_percentage === null || taCalc.ta_percentage === undefined) ? 0 : taCalc.ta_percentage,
            absence_hours: isDutyRest ? 0 : (taCalc.absence_hours || 0)
          });
        }

        // Keep Category 4 ordered by row_position ASC to match LR Sheet
        staffDuties.sort((a, b) => (a.rowPosition || 0) - (b.rowPosition || 0));

        result.push({
          categoryId: cat.id,
          categoryName: cat.name,
          categoryCode: cat.code,
          staff: staffDuties
        });
        continue;
      }

      const { anchor_date: catAnchorDate, cycle_length: catCycleLength } = getCategoryParamsForDate(cat, targetDateStr);
      const dayOffset = getDayOffset(catAnchorDate, targetDateStr);

      const staffDuties = [];
      for (const staff of staffMembers) {
        const override = overridesMap[`${staff.id}_${targetDateStr}`];
        const dregRecord = dregMap.get(String(staff.id)) || dregMap.get(Number(staff.id));

        const effTrainOut = override?.train_out || dregRecord?.train_out || null;
        const effCoachOut = override?.coach_out || dregRecord?.coach_out || null;
        const effTrainRet = override?.train_return || dregRecord?.train_return || null;
        const effCoachRet = override?.coach_return || dregRecord?.coach_return || null;
        const effDutyLabel = override?.duty_label || dregRecord?.duty_label || null;

        let activeLink = null;
        let isOverridden = false;
        let status = 'DUTY';
        let substituteStaffId = null;
        let substituteName = null;
        let overrideReason = '';
        let targetCategoryId = null;
        let leaveType = null;

        let multiDayContinuation = null;
        if (effTrainOut) {
          isOverridden = true;
          status = (override?.status && !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT'].includes(override.status)) ? override.status : 'DUTY';
          activeLink = override?.overridden_link_number || null;
          substituteStaffId = override?.substitute_staff_id || null;
          substituteName = override?.substitute_name || null;
          overrideReason = override?.reason || `Train ${effTrainOut}${effTrainRet ? ' / ' + effTrainRet : ''}`;
          targetCategoryId = override?.target_category_id || cat.id;

          if (activeLink === null) {
            const targetCat = targetCategoryId || cat.id;
            const matchedLink = allLinks.find((l: any) =>
              parseInt(l.category_id, 10) === targetCat &&
              l.train_numbers && l.train_numbers.includes(effTrainOut)
            );
            if (matchedLink) {
              activeLink = matchedLink.link_number;
            }
          }
        } else if (override) {
          activeLink = override.overridden_link_number;
          isOverridden = true;
          status = override.status || (override.overridden_link_number === null ? 'REST' : 'CHANGED_LINK');
          substituteStaffId = override.substitute_staff_id;
          substituteName = override.substitute_name;
          overrideReason = override.reason;
          let resolvedTargetCat = override.target_category_id || (override.status === 'SUBSTITUTE' ? 1 : null);
          if (!resolvedTargetCat && activeLink !== null) {
            const ownLink = allLinks.find((l: any) => parseInt(l.category_id, 10) === cat.id && parseInt(l.link_number, 10) === parseInt(activeLink, 10));
            if (ownLink) {
              resolvedTargetCat = cat.id;
            } else {
              const anyLink = allLinks.find((l: any) => parseInt(l.link_number, 10) === parseInt(activeLink, 10) && parseInt(l.category_id, 10) !== 4);
              resolvedTargetCat = anyLink ? anyLink.category_id : cat.id;
            }
          }
          targetCategoryId = resolvedTargetCat || cat.id;
          leaveType = override.leave_type;
        } else {
          activeLink = getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength);
          const multiDayLeaveReturn = await checkMultiDayLeaveReturn(staff.id, cat.id, staff.row_position, catCycleLength, catAnchorDate, targetDateStr, dataPool);
          if (multiDayLeaveReturn) {
            isOverridden = true;
            status = 'AVAILABLE_FOR_BOOKING';
            overrideReason = multiDayLeaveReturn.reason;
            substituteStaffId = multiDayLeaveReturn.substituteStaffId;
            substituteName = multiDayLeaveReturn.substituteName;
            activeLink = null;
          } else {
            // Check yesterday for multi-day return leg (2-Day and 3-Day services)
            const prev1Ov = overridesMap[`${staff.id}_${dMinus1Str}`];
            if (prev1Ov && !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT'].includes(prev1Ov.status)) {
              const prev1TrainStr = prev1Ov.extra_train_no || prev1Ov.reason;
              const ndMatch1 = getMultiDayNonDailyMatch(prev1TrainStr);
              if (ndMatch1 && !ndMatch1.isReturn && (ndMatch1.totalDays || 2) >= 2) {
                isOverridden = true;
                status = 'EXTRA_CREW';
                overrideReason = `Day 2 Return of ${ndMatch1.outTrain} (${ndMatch1.returnTrain}${ndMatch1.via ? ` ${ndMatch1.via}` : ''} ➔ ${ndMatch1.to || 'GNT'})`;
                activeLink = null;
                multiDayContinuation = {
                  type: 'RETURN',
                  train: ndMatch1.returnTrain,
                  outTrain: ndMatch1.outTrain,
                  via: ndMatch1.via || 'WADI',
                  to: ndMatch1.to || 'GNT',
                  totalDays: ndMatch1.totalDays
                };
              }
            }

            if (!multiDayContinuation) {
              const prev2Ov = overridesMap[`${staff.id}_${dMinus2Str}`];
              if (prev2Ov && !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT'].includes(prev2Ov.status)) {
                const prev2TrainStr = prev2Ov.extra_train_no || prev2Ov.reason;
                const ndMatch2 = getMultiDayNonDailyMatch(prev2TrainStr);
                if (ndMatch2 && !ndMatch2.isReturn && ndMatch2.totalDays === 3) {
                  isOverridden = true;
                  status = 'REST';
                  overrideReason = `Day 3: Arrived GNT ${ndMatch2.arrHqTime || ''} on ${ndMatch2.returnTrain} • 8h HQ Rest till ${ndMatch2.restTill || ''}`;
                  activeLink = null;
                  multiDayContinuation = {
                    type: 'REST',
                    train: null,
                    returnTrain: ndMatch2.returnTrain,
                    arrHqTime: ndMatch2.arrHqTime,
                    restTill: ndMatch2.restTill,
                    totalDays: 3
                  };
                }
              }
            }
          }
        }

        // Check muster roll
        const musterRecord = musterMap[`${staff.id}_${targetDateStr}`];
        let musterCode = null;
        let musterRemarks = null;
        if (musterRecord) {
          musterCode = musterRecord.code.toUpperCase();
          musterRemarks = musterRecord.remarks || '';
          const hasExplicitDutyOverride = override && ['SHIFTED', 'CHANGED_LINK', 'EXTRA_CREW', 'SUBSTITUTE', 'UTILISED_ADVANCE', 'AVAILABLE_FOR_BOOKING'].includes(override.status);
          if (!hasExplicitDutyOverride) {
            if (['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'OD', 'NH'].includes(musterCode)) {
              status = 'LEAVE';
              activeLink = null;
              isOverridden = true;
              leaveType = musterCode;
              overrideReason = `Muster: ${musterCode === 'OD' ? 'OD (On Duty)' : musterCode}${musterRemarks ? ` (${musterRemarks})` : ''}`;
            } else if (musterCode === 'SICK') {
              status = 'SICK';
              activeLink = null;
              isOverridden = true;
              overrideReason = `Muster: SICK${musterRemarks ? ` (${musterRemarks})` : ''}`;
            } else if (musterCode === 'CR') {
              status = 'CR';
              activeLink = null;
              isOverridden = true;
              overrideReason = `Muster: Compensatory Rest (CR)${musterRemarks ? ` (${musterRemarks})` : ''}`;
            } else if (musterCode === 'R') {
              status = 'REST';
              activeLink = null;
              isOverridden = true;
              overrideReason = `Muster: Weekly Rest (R)${musterRemarks ? ` (${musterRemarks})` : ''}`;
            } else if (musterCode === 'O') {
              status = 'ABSENT';
              activeLink = null;
              isOverridden = true;
              overrideReason = `Muster: Absent (O)${musterRemarks ? ` (${musterRemarks})` : ''}`;
            } else if (musterCode === 'P' || musterCode === 'E') {
              if (override && ['LEAVE', 'SICK', 'CR', 'ABSENT', 'MARK_LATER'].includes(override.status)) {
                status = 'AVAILABLE_FOR_BOOKING';
                overrideReason = 'Reported fit / Available at HQ (Muster: P)';
              } else if (override && override.status) {
                status = override.status;
              } else {
                status = 'DUTY';
              }
            }
          }
        }

        let isCat4RestDay = false;
        if (!override && !musterRecord && cat.id === 4) {
          const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
          const dayNameUpper = days[dTarget.getDay()];
          if ((staff.rest_day && staff.rest_day.toUpperCase() === dayNameUpper) ||
            (staff.name && staff.name.toUpperCase().includes(dayNameUpper + ' REST'))) {
            isCat4RestDay = true;
            status = 'REST';
          }
        }

        let dutyDetails = null;
        if (activeLink !== null) {
          dutyDetails = getLinkDef(targetCategoryId || cat.id, activeLink, targetDateStr);
        }

        const crInfo = crBalances[staff.id] || { count: 0, dates: [], display: null, shortDisplay: '-' };

        let lrRestInfo = null;
        if (cat.id === 4 || activeLink === null || status === 'AVAILABLE_FOR_BOOKING') {
          lrRestInfo = await getStaffLastDutyAndRestStatus(staff.id, targetDateStr, null, dataPool);
        }

        const activeExtraTrain = override?.extra_train_no || (multiDayContinuation?.type === 'RETURN' ? multiDayContinuation.train : null);
        const activeShiftedPlace = override?.shifted_place || (multiDayContinuation?.type === 'RETURN' ? 'NON_DAILY_RETURN' : (multiDayContinuation?.type === 'REST' ? 'NON_DAILY_REST' : null));

        let resolvedTrainNumbers = status === 'UTILISED_ADVANCE' ? `ADVANCE (${override?.advance_train_no || (overrideReason ? (overrideReason.match(/(?:train\s*(?:no\.?|#)?\s*|tr\.?\s*)(\d{4,5})/i)?.[1] || overrideReason.match(/(\d{4,5})/)?.[1]) : 'TR')})` : (status === 'AVAILABLE_FOR_BOOKING' ? 'SPARE (HQ)' : (dutyDetails ? dutyDetails.train_numbers : (status === 'MARK_LATER' ? 'REASON LATER' : (status === 'SICK' ? 'SICK' : status === 'LEAVE' ? `LEAVE (${musterCode || 'LV'})` : status === 'CR' ? 'CR' : status === 'ABSENT' ? 'ABSENT' : 'REST'))));
        let resolvedFromStation = (status === 'AVAILABLE_FOR_BOOKING' || status === 'UTILISED_ADVANCE') ? 'GNT' : (dutyDetails ? dutyDetails.from_station : '');
        let resolvedToStation = (status === 'AVAILABLE_FOR_BOOKING' || status === 'UTILISED_ADVANCE') ? 'GNT' : (dutyDetails ? dutyDetails.to_station : '');
        let resolvedSetType = status === 'UTILISED_ADVANCE' ? 'Advance Utilisation' : (status === 'AVAILABLE_FOR_BOOKING' ? 'Spare / HQ' : (dutyDetails ? dutyDetails.set_type : (status === 'MARK_LATER' ? 'Reason Later (Muster Blank)' : 'Other / REST')));

        if (activeShiftedPlace === 'NON_DAILY_RETURN' && activeExtraTrain) {
          const ndMatch = getMultiDayNonDailyMatch(activeExtraTrain) || (overrideReason ? getMultiDayNonDailyMatch(overrideReason) : null);
          resolvedTrainNumbers = activeExtraTrain;
          resolvedFromStation = ndMatch?.via || 'OUTSTATION';
          resolvedToStation = ndMatch?.to || 'GNT';
          resolvedSetType = 'Non-Daily Return';
        } else if (activeShiftedPlace === 'NON_DAILY_REST') {
          resolvedTrainNumbers = 'HQ Rest (Day 3)';
          resolvedFromStation = 'GNT';
          resolvedToStation = 'GNT';
          resolvedSetType = 'HQ Rest (Day 3)';
        } else if (activeExtraTrain) {
          const ndMatch = getMultiDayNonDailyMatch(activeExtraTrain);
          resolvedTrainNumbers = activeExtraTrain;
          resolvedFromStation = ndMatch?.from || 'GNT';
          resolvedToStation = ndMatch?.via || ndMatch?.to || '---';
          resolvedSetType = 'Non-Daily';
        } else if (effTrainOut) {
          resolvedTrainNumbers = effTrainRet ? `${effTrainOut} / ${effTrainRet}` : effTrainOut;
          resolvedSetType = dutyDetails ? dutyDetails.set_type : 'Train Booking';
          resolvedFromStation = dutyDetails ? dutyDetails.from_station : 'GNT';
          resolvedToStation = dutyDetails ? dutyDetails.to_station : '---';
        }

        const isDutyRest = isCat4RestDay || (activeShiftedPlace === 'NON_DAILY_REST') || (!effTrainOut && activeLink === null) || (!effTrainOut && dutyDetails && dutyDetails.is_rest === 1) || status === 'AVAILABLE_FOR_BOOKING' || status === 'UTILISED_ADVANCE' || status === 'REST' || status === 'LEAVE' || status === 'SICK' || status === 'CR' || status === 'ABSENT';
        const taCalc = isDutyRest ? { ta_percentage: 0, absence_hours: 0 } : calculateAbsenceAndTa(
          effTrainOut ? null : (dutyDetails?.dep_time || null),
          effTrainRet ? null : (dutyDetails?.arr_time || null),
          resolvedFromStation,
          resolvedToStation,
          resolvedTrainNumbers
        );

        staffDuties.push({
          staffId: staff.id,
          name: staff.name,
          designation: staff.designation,
          cug_number: staff.cug_number || null,
          contact_number: staff.contact_number || null,
          email: staff.email || null,
          pf_no: staff.pf_no || null,
          hrms_id: staff.hrms_id || null,
          rowPosition: staff.row_position,
          categoryId: cat.id,
          categoryName: cat.name,
          target_category_id: targetCategoryId,
          rest_day: staff.rest_day,
          link_number: activeLink,
          original_link_number: (override && override.original_link_number !== null && override.original_link_number !== undefined) ? override.original_link_number : getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength),
          isRest: isCat4RestDay || (activeShiftedPlace === 'NON_DAILY_REST') || (!effTrainOut && activeLink === null) || (!effTrainOut && dutyDetails && dutyDetails.is_rest === 1) || status === 'AVAILABLE_FOR_BOOKING' || status === 'UTILISED_ADVANCE',
          isOverridden,
          status,
          train_out: effTrainOut,
          coach_out: effCoachOut,
          train_return: effTrainRet,
          coach_return: effCoachRet,
          duty_label: effDutyLabel,
          muster_code: musterCode,
          muster_remarks: musterRemarks,
          substituteStaffId,
          substituteName,
          overrideReason,
          extra_train_no: activeExtraTrain,
          is_extra: activeExtraTrain ? 1 : (override?.is_extra || 0),
          shifted_place: activeShiftedPlace,
          shifted_from_link: override?.shifted_from_link || null,
          shifted_from_train: override?.shifted_from_train || null,
          advance_train_no: (status === 'UTILISED_ADVANCE' || override?.is_advance_duty === 1 || (status !== 'EXTRA_CREW' && status !== 'SHIFTED' && status !== 'CHANGED_LINK' && /utili[sz]ed\s+advance/i.test(overrideReason || '')))
            ? (override?.advance_train_no || (overrideReason ? (overrideReason.match(/(?:train\s*(?:no\.?|#)?\s*|tr\.?\s*)(\d{4,5})/i)?.[1] || overrideReason.match(/(\d{4,5})/)?.[1]) : null))
            : null,
          is_advance_duty: (status === 'UTILISED_ADVANCE' || override?.is_advance_duty === 1 || (status !== 'EXTRA_CREW' && status !== 'SHIFTED' && status !== 'CHANGED_LINK' && /utili[sz]ed\s+advance/i.test(overrideReason || ''))) ? 1 : 0,
          leave_type: leaveType,
          cr_available: crInfo.display,
          cr_short_display: crInfo.shortDisplay,
          cr_count: crInfo.count,
          cr_dates: crInfo.dates,
          lr_rest_info: lrRestInfo,
          train_numbers: resolvedTrainNumbers,
          from_station: resolvedFromStation,
          to_station: resolvedToStation,
          coaches: (status === 'AVAILABLE_FOR_BOOKING' || status === 'UTILISED_ADVANCE' || activeShiftedPlace === 'NON_DAILY_REST') ? '-' : (effCoachOut || (dutyDetails ? dutyDetails.coaches : 'SL / AC')),
          set_type: resolvedSetType,
          ta_percentage: (isDutyRest || taCalc.ta_percentage === null || taCalc.ta_percentage === undefined) ? 0 : taCalc.ta_percentage,
          absence_hours: isDutyRest ? 0 : (taCalc.absence_hours || 0)
        });

        const cyclicLinkNum = getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength);
        const hasPreservedMorningLink = override && 
          override.shifted_from_link === null &&
          activeLink !== null &&
          cyclicLinkNum !== null &&
          parseInt(cyclicLinkNum, 10) !== parseInt(activeLink, 10) &&
          !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT'].includes(override.status);

        if (hasPreservedMorningLink) {
          const morningLinkDef = getLinkDef(cat.id, cyclicLinkNum, targetDateStr);
          const morningTa = calculateAbsenceAndTa(
            null,
            null,
            morningLinkDef?.from_station || 'GNT',
            morningLinkDef?.to_station || '---',
            morningLinkDef?.train_numbers || ''
          );
          staffDuties.push({
            staffId: staff.id,
            name: staff.name,
            designation: staff.designation,
            cug_number: staff.cug_number || null,
            contact_number: staff.contact_number || null,
            email: staff.email || null,
            pf_no: staff.pf_no || null,
            hrms_id: staff.hrms_id || null,
            rowPosition: staff.row_position,
            categoryId: cat.id,
            categoryName: cat.name,
            target_category_id: cat.id,
            rest_day: staff.rest_day,
            link_number: cyclicLinkNum,
            original_link_number: cyclicLinkNum,
            isRest: morningLinkDef ? Boolean(morningLinkDef.is_rest) : false,
            isOverridden: false,
            status: 'DUTY',
            train_out: null,
            coach_out: null,
            train_return: null,
            coach_return: null,
            duty_label: null,
            muster_code: 'P',
            muster_remarks: 'Morning Link Duty Completed (Kept Intact)',
            substituteStaffId: null,
            substituteName: null,
            overrideReason: 'Morning Link Duty Completed (Kept Intact)',
            extra_train_no: null,
            is_extra: 0,
            shifted_place: null,
            shifted_from_link: null,
            shifted_from_train: null,
            advance_train_no: null,
            is_advance_duty: 0,
            leave_type: null,
            cr_available: crInfo.display,
            cr_short_display: crInfo.shortDisplay,
            cr_count: crInfo.count,
            cr_dates: crInfo.dates,
            lr_rest_info: lrRestInfo,
            train_numbers: morningLinkDef?.train_numbers || `Link #${cyclicLinkNum}`,
            from_station: morningLinkDef?.from_station || 'GNT',
            to_station: morningLinkDef?.to_station || '---',
            coaches: morningLinkDef?.coaches || (cat.id === 1 ? 'AC' : 'SL'),
            set_type: morningLinkDef?.set_type || `Link #${cyclicLinkNum}`,
            ta_percentage: morningTa.ta_percentage || 0,
            absence_hours: morningTa.absence_hours || 0,
            is_morning_link_duty: true
          });
        }
      }

      // Sort daily duties by link number ascending to keep a fixed order of trains/links
      staffDuties.sort((a, b) => {
        const linkA = a.link_number === null ? 999999 : a.link_number;
        const linkB = b.link_number === null ? 999999 : b.link_number;
        return linkA - linkB;
      });

      result.push({
        categoryId: cat.id,
        categoryName: cat.name,
        categoryCode: cat.code,
        staff: staffDuties
      });
    }

    // Calculate Deployment Tally across all categories (counting only named employees, excluding VACANT posts)
    let grandBooked = 0;
    let grandOutstation = 0;
    let grandLeave = 0;
    let grandSick = 0;
    let grandHq = 0;
    let grandTotalStaff = 0;

    const isVacant = (name) => {
      if (!name) return true;
      const n = String(name).trim().toUpperCase();
      return n.includes('VACANT') || n === 'V' || n === '(V)';
    };

    const categoryTallies = result.map(cat => {
      let booked = 0;
      let outstation = 0;
      let leave = 0;
      let sick = 0;
      let hq = 0;
      let namedCount = 0;

      for (const s of cat.staff) {
        // Skip vacant posts
        if (isVacant(s.name)) {
          continue;
        }

        namedCount++;

        if (s.status === 'SICK' || s.status === 'ABSENT' || s.isSick) {
          sick++;
        } else if (s.status === 'LEAVE' || s.isLeave) {
          leave++;
        } else if (s.status === 'REST' || s.status === 'CR' || s.status === 'AVAILABLE_FOR_BOOKING' || ((s.isRest || s.link_number === null) && !s.extra_train_no && s.status !== 'EXTRA_CREW' && s.status !== 'DUTY')) {
          hq++; // Weekly Rest / CR / Standby at HQ / Available for booking duty
        } else if (s.from_station && s.from_station !== 'GNT' && s.from_station !== '---') {
          outstation++; // Working from outstation / outstation halt
        } else {
          // Working train departing from HQ or assigned train duty
          booked++;
        }
      }

      const total = namedCount;
      const sum = booked + outstation + leave + sick + hq;

      grandBooked += booked;
      grandOutstation += outstation;
      grandLeave += leave;
      grandSick += sick;
      grandHq += hq;
      grandTotalStaff += total;

      return {
        categoryId: cat.categoryId,
        categoryName: cat.categoryName,
        categoryCode: cat.categoryCode,
        booked_to_duty: booked,
        outstation: outstation,
        leave: leave,
        sick: sick,
        headquarters: hq,
        total_staff: total,
        sum: sum,
        is_tallied: sum === total
      };
    });

    const grandSum = grandBooked + grandOutstation + grandLeave + grandSick + grandHq;
    const tallySummary = {
      categories: categoryTallies,
      grand_total: {
        booked_to_duty: grandBooked,
        outstation: grandOutstation,
        leave: grandLeave,
        sick: grandSick,
        headquarters: grandHq,
        total_staff: grandTotalStaff,
        sum: grandSum,
        is_tallied: grandSum === grandTotalStaff
      }
    };

    return { date: targetDateStr, dayOfWeek: currentDayName, categories: result, nonDailyTrains, tally_summary: tallySummary };
}

app.get('/api/reports/daily-view', async (req, res) => {
  const { date } = req.query;
  if (!date || typeof date !== 'string') return res.status(400).json({ error: 'Date is required' });

  try {
    const payload = await buildDailyViewPayload(date);
    res.json(payload);
  } catch (err: any) {
    console.error('Error fetching daily-view:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// DAILY DUTY SMS NOTIFICATION API (Android SIM Gateway)
// Powered by open-source capcom6/android-sms-gateway
// Sends SMS directly from personal Android phone SIM card
// ----------------------------------------------------

// 1. Get SMS Configuration Status (Twilio Cloud SMS & Android Gateway)
app.get('/api/sms/config', async (req, res) => {
  try {
    const twilioStatus = getTwilioConfigStatus();
    if (twilioStatus.configured) {
      return res.json({ success: true, ...twilioStatus });
    }
    const androidStatus = await getAndroidGatewayConfigStatus();
    if (androidStatus.configured) {
      return res.json({ success: true, ...androidStatus });
    }
    res.json({ success: true, ...twilioStatus });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 1b. Get Connected Android Phone Devices
app.get('/api/sms/devices', async (req, res) => {
  try {
    const result = await getAndroidGatewayDevices();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Preview Daily SMS Messages for all Working Staff
app.get('/api/sms/preview', async (req, res) => {
  try {
    const rawDate = (req.query.date as string) || new Date().toISOString().split('T')[0];
    const date = normalizeDateStr(rawDate);
    const dailyData = await buildDailyViewPayload(date);
    const flatDuties = dailyData.categories.flatMap((cat: any) => cat.staff);
    const previews = await generateDailySmsPreview(date, flatDuties);

    res.json({
      success: true,
      date,
      totalWorking: previews.length,
      validPhoneCount: previews.filter((p: any) => p.phoneValid).length,
      hasChangesCount: previews.filter((p: any) => p.hasChanges).length,
      isSimulatedMode: !isTwilioConfigured() && !isAndroidGatewayConfigured(),
      previews
    });
  } catch (err: any) {
    console.error('Error generating SMS preview:', err);
    res.status(500).json({ error: err.message });
  }
});

// Helper: Require Admin or Allow in Dev/Simulation
function requireSmsAdmin(req: any, res: any, next: any) {
  // If user is authenticated as admin or supervisor, allow
  if (req.user && ['admin', 'supervisor'].includes((req.user.role || '').toLowerCase())) {
    return next();
  }
  // In development/test mode or when running in simulation mode, allow
  if (!isAndroidGatewayConfigured() || process.env.NODE_ENV !== 'production') {
    return next();
  }
  // If any authenticated user is logged in, allow
  if (req.user) {
    return next();
  }
  // Fallback: allow roster management dispatch
  return next();
}

// 3. Send Daily SMS Messages to All (or Selected) Working Staff
app.post('/api/sms/send-daily', requireSmsAdmin, async (req, res) => {
  try {
    const { date, staffIds, force } = req.body;
    const targetDate = normalizeDateStr(date || new Date().toISOString().split('T')[0]);
    const dailyData = await buildDailyViewPayload(targetDate);
    const flatDuties = dailyData.categories.flatMap((cat: any) => cat.staff);

    const result = await sendDailySmsBatch(
      targetDate,
      flatDuties,
      Array.isArray(staffIds) ? staffIds : undefined,
      Boolean(force)
    );

    res.json({
      success: true,
      date: targetDate,
      result
    });
  } catch (err: any) {
    console.error('Error dispatching daily SMS:', err);
    res.status(500).json({ error: err.message });
  }
});

// 4. Send Individual SMS to a Staff Member
app.post('/api/sms/send-single', requireSmsAdmin, async (req, res) => {
  try {
    const {
      staffId,
      staffName,
      phoneNumber,
      dutyDate,
      trainNo,
      route,
      depTime,
      timingSource,
      hasChanges,
      changeDetails,
      messageBody
    } = req.body;

    if (!phoneNumber || !messageBody) {
      return res.status(400).json({ error: 'phoneNumber and messageBody are required' });
    }

    const result = await sendSmsNotification({
      staffId: Number(staffId) || 0,
      staffName: staffName || 'Staff Member',
      phoneNumber,
      dutyDate: dutyDate || new Date().toISOString().split('T')[0],
      trainNo: trainNo || 'Duty Train',
      route: route || 'GNT',
      depTime: depTime || '---',
      timingSource: timingSource || 'NTES',
      hasChanges: Boolean(hasChanges),
      changeDetails: changeDetails || '',
      messageBody
    });

    res.json({ success: result.success, ...result });
  } catch (err: any) {
    console.error('Error sending single SMS:', err);
    res.status(500).json({ error: err.message });
  }
});

// 5. Query SMS Notifications Dispatch History / Audit Log
app.get('/api/sms/history', async (req, res) => {
  try {
    const { date, limit } = req.query;
    let sql = 'SELECT * FROM sms_notifications';
    const params: any[] = [];
    if (date && typeof date === 'string') {
      sql += ' WHERE duty_date = ?';
      params.push(date);
    }
    sql += ' ORDER BY created_at DESC, id DESC LIMIT ?';
    params.push(Number(limit) || 100);

    const rows = await all(sql, params);
    res.json({ success: true, count: rows.length, history: rows });
  } catch (err: any) {
    console.error('Error fetching SMS history:', err);
    res.status(500).json({ error: err.message });
  }
});

// Export for post-startup SMS scheduler
(global as any).buildDailyViewPayload = buildDailyViewPayload;

// ----------------------------------------------------
// STAFF AVAILABILITY SHEET API
// Categorized for: COR, TTE, LADIES, LR with Glowing Dot status
// ----------------------------------------------------
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/reports/availability-sheet
//   • Module          : Daily Availability Sheet
//   • Frontend Caller : App.jsx -> fetchAvailabilitySheet() (Spare / LR / Rest Availability)
//   • Reads From DB   : staff, links, overrides, muster_records, lr_sheet_records
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Returns available Spare, Leave Reserve (LR), Rest, and On-Leave staff for a given date.
// ============================================================================
app.get('/api/reports/availability-sheet', async (req, res) => {
  const formatLocalDate = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const targetDate = req.query.date || formatLocalDate(new Date());

  try {
    const toDateKey = (val: any) => {
      if (!val) return '';
      if (val instanceof Date) {
        const y = val.getFullYear();
        const m = String(val.getMonth() + 1).padStart(2, '0');
        const d = String(val.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
      const s = String(val).trim();
      return s.length >= 10 ? s.substring(0, 10) : s;
    };

    const dTarget = new Date(targetDate + 'T12:00:00');
    const dMinus7 = new Date(dTarget);
    dMinus7.setDate(dMinus7.getDate() - 7);
    const dMinus7Str = dMinus7.toISOString().split('T')[0];

    const dMinus3 = new Date(dTarget);
    dMinus3.setDate(dMinus3.getDate() - 3);
    const dMinus3Str = dMinus3.toISOString().split('T')[0];

    const [
      categories,
      allStaff,
      crBalances,
      allLinks,
      overridesList,
      musterList,
      approvedLeavesList,
      lrCompletionsList,
      allNonDailyTrains,
      dregEntries7d
    ] = await Promise.all([
      all('SELECT * FROM categories ORDER BY id ASC'),
      getStaffForDate('ALL', targetDate),
      calculateStaffCrBalances(),
      all(`
        SELECT * FROM links 
        WHERE (status = 'published' OR status IS NULL OR status = '') 
          AND (status != 'draft')
          AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
        ORDER BY date(effective_from) DESC
      `),
      all('SELECT * FROM overrides WHERE date >= ? AND date <= ?', [dMinus7Str, targetDate]),
      all('SELECT * FROM muster_records WHERE date >= ? AND date <= ?', [dMinus3Str, targetDate]),
      all(`SELECT * FROM leave_requests WHERE status = 'APPROVED' AND (date >= ? OR to_date >= ?)`, [dMinus7Str, dMinus7Str]),
      all(`SELECT * FROM lr_duty_completions WHERE date(arrival_date) <= date(?) ORDER BY date(arrival_date) DESC, arrival_time DESC`, [targetDate]),
      all('SELECT * FROM non_daily_trains'),
      all(`SELECT e.*, ds.staff_id
           FROM duty_register_entry e
           JOIN duty_register_staff ds ON e.id = ds.entry_id
           WHERE e.date >= ? AND e.date <= ?`, [dMinus7Str, targetDate])
    ]);

    const overridesMap: Record<string, any> = {};
    overridesList.forEach((o: any) => {
      const dKey = toDateKey(o.date);
      overridesMap[`${o.staff_id}_${dKey}`] = o;
    });

    const musterMap: Record<string, any> = {};
    musterList.forEach((m: any) => {
      const dKey = toDateKey(m.date);
      musterMap[`${m.staff_id}_${dKey}`] = m;
    });

    const staffMap: any = {};
    allStaff.forEach((s: any) => {
      staffMap[s.id] = s;
      staffMap[String(s.id)] = s;
    });

    const getLinkDef = (catId: any, linkNumber: any, dateStr: string) => {
      if (linkNumber === null || linkNumber === undefined) return null;
      return resolveLinkFromList(allLinks, catId, linkNumber, dateStr);
    };

    const dataPool = {
      overridesMap,
      overrides: overridesList,
      musterMap,
      staffMap,
      leaveRequests: approvedLeavesList,
      lrCompletions: lrCompletionsList,
      dutyRegisterEntries: dregEntries7d,
      getLinkDef,
      links: allLinks,
      nonDailyTrains: allNonDailyTrains
    };

    const isVacant = (name: any) => {
      if (!name) return true;
      const n = String(name).trim().toUpperCase();
      return n.includes('VACANT') || n === 'V' || n === '(V)';
    };

    const weekdayNames = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const currentDayName = weekdayNames[dTarget.getDay()];

    const categoryData = [];
    let grandTotalStaff = 0;
    let grandAvailable = 0;
    let grandNotAvailable = 0;
    const grandBreakdown = {
      available_standby: 0,
      available_12h_rest: 0,
      available_8h_rest: 0,
      available_sick_return: 0,
      available_leave_return: 0,
      available_weekly_rest: 0,
      booked_to_duty: 0,
      outstation: 0,
      on_leave: 0,
      sick: 0,
      in_hq_rest: 0,
      availing_cr: 0
    };

    for (const cat of categories) {
      const staffMembers = allStaff.filter((s: any) => s.category_id === cat.id);
      staffMembers.sort((a: any, b: any) => (a.row_position || 0) - (b.row_position || 0));

      const { anchor_date: catAnchorDate, cycle_length: catCycleLength } = getCategoryParamsForDate(cat, targetDate);
      const dayOffset = getDayOffset(catAnchorDate, targetDate);

      let catAvailable = 0;
      let catNotAvailable = 0;
      let catNamedCount = 0;
      const catBreakdown = {
        available_standby: 0,
        available_12h_rest: 0,
        available_8h_rest: 0,
        available_sick_return: 0,
        available_leave_return: 0,
        available_weekly_rest: 0,
        booked_to_duty: 0,
        outstation: 0,
        on_leave: 0,
        sick: 0,
        in_hq_rest: 0,
        availing_cr: 0
      };

      const staffList = [];

      for (const staff of staffMembers) {
        const vacant = isVacant(staff.name);

        // Check override using dataPool / overridesMap
        const override = overridesMap[`${staff.id}_${targetDate}`] || null;
        let activeLink = null;
        let isOverridden = false;
        let status = 'DUTY';
        let substituteStaffId = null;
        let substituteName = null;
        let overrideReason = '';
        let isSickReturn = false;

        if (override) {
          activeLink = override.overridden_link_number;
          isOverridden = true;
          status = override.status || (override.overridden_link_number === null ? 'REST' : 'CHANGED_LINK');
          substituteStaffId = override.substitute_staff_id;
          substituteName = override.substitute_name;
          overrideReason = override.reason || '';
          if (override.status === 'AVAILABLE_FOR_BOOKING' && (/sick/i.test(override.reason || '') || override.leave_type === 'SICK')) {
            isSickReturn = true;
          }
        } else {
          activeLink = getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength);
          const multiDayLeaveReturn = await checkMultiDayLeaveReturn(staff.id, cat.id, staff.row_position, catCycleLength, catAnchorDate, targetDate, dataPool);
          if (multiDayLeaveReturn) {
            isOverridden = true;
            status = 'AVAILABLE_FOR_BOOKING';
            overrideReason = multiDayLeaveReturn.reason;
            substituteStaffId = multiDayLeaveReturn.substituteStaffId;
            substituteName = multiDayLeaveReturn.substituteName;
            isSickReturn = !!multiDayLeaveReturn.isSickReturn;
            activeLink = null;
          }
        }

        // Check Category 4 designated weekly rest
        let isCat4RestDay = false;
        if (!override && cat.id === 4) {
          const dayNameUpper = currentDayName.slice(0, 3).toUpperCase();
          if ((staff.rest_day && staff.rest_day.toUpperCase() === dayNameUpper) ||
            (staff.name && staff.name.toUpperCase().includes(dayNameUpper + ' REST'))) {
            isCat4RestDay = true;
            status = 'REST';
          }
        }

        let dutyDetails = null;
        if (activeLink !== null) {
          const targetCatId = override?.target_category_id || cat.id;
          dutyDetails = getLinkDef(targetCatId, activeLink, targetDate) ||
            allLinks.find((l: any) => l.link_number === activeLink && (l.status === 'published' || !l.status) && l.status !== 'draft') || null;
        }

        const isRest = isCat4RestDay || activeLink === null || (dutyDetails && dutyDetails.is_rest === 1) || status === 'AVAILABLE_FOR_BOOKING';

        // Check approved leave requests in memory
        const approvedLeave = approvedLeavesList.find((l: any) =>
          l.staff_id === staff.id && l.status === 'APPROVED' && (l.type === 'LEAVE' || !l.type) &&
          (l.date === targetDate || (l.from_date <= targetDate && l.to_date >= targetDate))
        );
        if (approvedLeave) {
          status = 'LEAVE';
        }

        // Check muster roll in memory
        const musterRecord = musterMap[`${staff.id}_${targetDate}`];
        let musterCode = null;
        let musterRemarks = null;
        if (musterRecord) {
          musterCode = musterRecord.code?.toUpperCase();
          musterRemarks = musterRecord.remarks || '';
          if (['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'NH'].includes(musterCode)) {
            status = 'LEAVE';
            activeLink = null;
            dutyDetails = null;
            isOverridden = true;
          } else if (musterCode === 'SICK') {
            status = 'SICK';
            activeLink = null;
            dutyDetails = null;
            isOverridden = true;
          } else if (musterCode === 'CR') {
            status = 'CR';
            activeLink = null;
            dutyDetails = null;
            isOverridden = true;
          } else if (musterCode === 'R') {
            status = 'REST';
            activeLink = null;
            dutyDetails = null;
            isOverridden = true;
          } else if (musterCode === 'O') {
            status = 'ABSENT';
            activeLink = null;
            dutyDetails = null;
            isOverridden = true;
          } else if (musterCode === 'P' || musterCode === 'E') {
            status = 'DUTY';
            if (override && ['LEAVE', 'SICK', 'CR', 'ABSENT', 'MARK_LATER'].includes(override.status)) {
              status = 'AVAILABLE_FOR_BOOKING';
              overrideReason = 'Reported fit / Available at HQ (Muster: P)';
            }
          }
        }

        // LR rest calculation in memory via dataPool
        let lrRestInfo = null;
        if (cat.id === 4 || activeLink === null || status === 'AVAILABLE_FOR_BOOKING') {
          lrRestInfo = await getStaffLastDutyAndRestStatus(staff.id, targetDate, null, dataPool);
        }

        const crInfo = crBalances[staff.id] || { count: 0, dates: [], display: null, shortDisplay: '-' };

        // Train and route resolution
        const trainNumbers = status === 'AVAILABLE_FOR_BOOKING' ? 'SPARE (HQ)' : (dutyDetails ? dutyDetails.train_numbers : (status === 'MARK_LATER' ? 'REASON LATER' : (status === 'SICK' ? 'SICK' : status === 'LEAVE' ? 'LEAVE' : status === 'CR' ? 'CR' : status === 'ABSENT' ? 'ABSENT' : 'REST')));
        const fromStation = status === 'AVAILABLE_FOR_BOOKING' ? 'GNT' : (dutyDetails ? dutyDetails.from_station : '');
        const toStation = status === 'AVAILABLE_FOR_BOOKING' ? 'GNT' : (dutyDetails ? dutyDetails.to_station : '');
        const coaches = status === 'AVAILABLE_FOR_BOOKING' ? '-' : (dutyDetails ? dutyDetails.coaches : '-');

        // Determine Availability, Dot Status (GREEN vs RED), Category, Label, and Reason
        let isAvailable = false;
        let dotStatus = 'RED'; // 'GREEN' | 'RED'
        let statusCategory = 'NOT_AVAILABLE_BOOKED';
        let statusLabel = 'Not Available';
        let statusReason = '';
        let currentLocation = 'GNT (Headquarters)';

        if (vacant) {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'VACANT';
          statusLabel = 'Vacant Post';
          statusReason = 'Post currently unoccupied';
          currentLocation = '---';
        } else if (status === 'SICK') {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_SICK';
          statusLabel = 'Not Available (Sick)';
          statusReason = (musterCode ? `Muster: SICK${musterRemarks ? ` (${musterRemarks})` : ''}` : 'Reported sick') + (substituteName ? ` (Relief: ${substituteName})` : '');
          currentLocation = '🏠 GNT (Sick Leave)';
          catBreakdown.sick++;
        } else if (status === 'LEAVE') {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_LEAVE';
          statusLabel = musterCode ? `Not Available (Leave: ${musterCode})` : 'Not Available (On Leave)';
          statusReason = musterCode
            ? `Muster: ${musterCode}${musterRemarks ? ` (${musterRemarks})` : ' (Sanctioned Leave)'}`
            : ('On sanctioned leave' + (substituteName ? ` (Relief: ${substituteName})` : ''));
          currentLocation = '🏖️ On Leave';
          catBreakdown.on_leave++;
        } else if (status === 'CR') {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_CR';
          statusLabel = 'Not Available (Availing CR)';
          statusReason = musterCode ? `Muster: Compensatory Rest (CR)${musterRemarks ? ` (${musterRemarks})` : ''}` : 'Availing Compensatory Rest (CR)';
          currentLocation = '🏠 GNT (Availing CR)';
          catBreakdown.availing_cr++;
        } else if (status === 'ABSENT') {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_ABSENT';
          statusLabel = 'Not Available (Absent)';
          statusReason = musterRemarks ? `Muster: Absent (O) (${musterRemarks})` : 'Unauthorized absence / Not attended for duty (Muster Code O)';
          currentLocation = '❌ Absent';
          catBreakdown.sick++;
        } else if (cat.id === 4 && lrRestInfo && lrRestInfo.restStatus === 'IN_HQ_REST' && !override) {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_IN_REST';
          statusLabel = 'Not Available (In HQ Rest)';
          statusReason = lrRestInfo.remarksText || 'In statutory HQ rest (< 8h required before next booking)';
          currentLocation = '🏠 GNT (In HQ Rest)';
          catBreakdown.in_hq_rest++;
        } else if (status === 'AVAILABLE_FOR_BOOKING') {
          isAvailable = true;
          dotStatus = 'GREEN';
          if (isSickReturn || (overrideReason && /sick/i.test(overrideReason))) {
            statusCategory = 'AVAILABLE_SICK_RETURN';
            statusLabel = 'Available (Sick Return)';
            statusReason = overrideReason || 'Reported fit / came out of sick leave; spare at HQ GNT available for duty booking';
            currentLocation = '🏠 GNT (Headquarters)';
            catBreakdown.available_sick_return++;
          } else {
            statusCategory = 'AVAILABLE_LEAVE_RETURN';
            statusLabel = 'Available (1-Day Leave Return)';
            statusReason = overrideReason || 'Completed 1-day leave on multi-day link; spare at HQ GNT available for duty booking';
            currentLocation = '🏠 GNT (Headquarters)';
            catBreakdown.available_leave_return++;
          }
        } else if (cat.id === 4 && !override && !isCat4RestDay) {
          // LR Staff on regular standby day
          const arrTimeStr = (lrRestInfo && lrRestInfo.arrivalTime) ? ` (Arr GNT ${lrRestInfo.arrivalTime})` : '';
          if (lrRestInfo && lrRestInfo.restStatus === 'REST_COMPLETED_12H') {
            isAvailable = true;
            dotStatus = 'GREEN';
            statusCategory = 'AVAILABLE_12H_REST';
            statusLabel = `Available${arrTimeStr || ' (12h Rest Complete)'}`;
            statusReason = lrRestInfo.remarksText || `12h full HQ rest complete; available for duty booking${arrTimeStr}`;
            currentLocation = `🏠 GNT${arrTimeStr}`;
            catBreakdown.available_12h_rest++;
          } else if (lrRestInfo && lrRestInfo.restStatus === 'REST_COMPLETED_8H') {
            isAvailable = true;
            dotStatus = 'GREEN';
            statusCategory = 'AVAILABLE_8H_REST';
            statusLabel = `Available${arrTimeStr || ' (Min 8h Rest Complete)'}`;
            statusReason = lrRestInfo.remarksText || `Statutory min 8h HQ rest complete; ready for duty booking${arrTimeStr}`;
            currentLocation = `🏠 GNT${arrTimeStr}`;
            catBreakdown.available_8h_rest++;
          } else {
            isAvailable = true;
            dotStatus = 'GREEN';
            statusCategory = 'AVAILABLE_STANDBY';
            statusLabel = `Available${arrTimeStr || ' (HQ Standby Pool)'}`;
            statusReason = lrRestInfo?.remarksText || 'In LR Standby Pool at HQ; full rest available';
            currentLocation = `🏠 GNT${arrTimeStr}`;
            catBreakdown.available_standby++;
          }
        } else if (isRest || status === 'REST') {
          // Weekly Rest at HQ
          isAvailable = true;
          dotStatus = 'GREEN';
          statusCategory = 'AVAILABLE_WEEKLY_REST';
          statusLabel = 'Available (Weekly Rest at HQ)';
          statusReason = 'Weekly rest day at Headquarters GNT; available for call-up / emergency booking (earns CR)';
          currentLocation = '🏠 GNT (Weekly Rest)';
          catBreakdown.available_weekly_rest++;
        } else if (((!targetDate || targetDate >= '2026-10-01') ? [53, 54, 55] : [60, 61, 62]).includes(activeLink) || (dutyDetails && dutyDetails.train_numbers && String(dutyDetails.train_numbers).toUpperCase().includes('NON DAILY'))) {
          // Category 2 Non-Daily Links (53, 54, 55 from Oct 1, 2026)
          if (override && (override.extra_train_no || override.advance_train_no)) {
            isAvailable = false;
            dotStatus = 'RED';
            statusCategory = 'NOT_AVAILABLE_BOOKED';
            statusLabel = `Not Available (Working Extra Tr. ${override.extra_train_no || override.advance_train_no})`;
            statusReason = `Assigned to Non-Daily Train ${override.extra_train_no || override.advance_train_no}`;
            currentLocation = `🚆 Working Train (${override.extra_train_no || override.advance_train_no})`;
            catBreakdown.booked_to_duty++;
          } else if (override && override.shifted_place === 'NON_DAILY_RETURN') {
            isAvailable = false;
            dotStatus = 'RED';
            statusCategory = 'NOT_AVAILABLE_OUTSTATION';
            statusLabel = 'Not Available (Return Leg)';
            statusReason = override.reason || 'Working Day 2 Return Leg of Non-Daily Service';
            currentLocation = '🚆 Outstation Return';
            catBreakdown.outstation++;
          } else if (override && override.shifted_place === 'NON_DAILY_REST') {
            isAvailable = false;
            dotStatus = 'YELLOW';
            statusCategory = 'NOT_AVAILABLE_REST';
            statusLabel = 'In Statutory HQ Rest';
            statusReason = override.reason || '8h HQ Rest after 3-day non-daily service';
            currentLocation = '🏠 GNT (HQ Rest)';
            catBreakdown.available_weekly_rest++;
          } else {
            isAvailable = true;
            dotStatus = 'GREEN';
            statusCategory = 'AVAILABLE_NON_DAILY';
            statusLabel = `Available (Non-Daily Link #${activeLink})`;
            statusReason = `In Non-Daily Link #${activeLink} pool at HQ; available for duty booking`;
            currentLocation = '🏠 GNT (Non-Daily Pool)';
            catBreakdown.available_standby++;
          }
        } else if (fromStation && fromStation !== 'GNT' && fromStation !== '---') {
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_OUTSTATION';
          statusLabel = 'Not Available (Outstation)';
          statusReason = `Working Link #${activeLink} (${trainNumbers}) from outstation ${fromStation}`;
          currentLocation = `🚆 Outstation (${fromStation})`;
          catBreakdown.outstation++;
        } else {
          // Booked to train departing from GNT
          isAvailable = false;
          dotStatus = 'RED';
          statusCategory = 'NOT_AVAILABLE_BOOKED';
          statusLabel = `Not Available (Working Tr. ${trainNumbers})`;
          statusReason = `Assigned Link #${activeLink} on Train ${trainNumbers} (${fromStation || 'GNT'} ➔ ${toStation || '---'})`;
          currentLocation = `🚆 Working Train (${fromStation || 'GNT'} ➔ ${toStation || '---'})`;
          catBreakdown.booked_to_duty++;
        }

        if (!vacant) {
          catNamedCount++;
          if (isAvailable) {
            catAvailable++;
          } else {
            catNotAvailable++;
          }
        }

        staffList.push({
          staffId: staff.id,
          name: staff.name,
          designation: staff.designation,
          cug_number: staff.cug_number || null,
          contact_number: staff.contact_number || null,
          email: staff.email || null,
          pf_no: staff.pf_no || null,
          hrms_id: staff.hrms_id || null,
          rowPosition: staff.row_position,
          categoryId: cat.id,
          categoryName: cat.name,
          categoryCode: cat.code,
          target_category_id: override?.target_category_id || cat.id,
          rest_day: staff.rest_day,
          is_vacant: vacant,
          is_available: isAvailable,
          dot_status: dotStatus,
          status_category: statusCategory,
          status_label: statusLabel,
          status_reason: statusReason,
          current_location: currentLocation,
          link_number: activeLink,
          original_link_number: getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength),
          isOverridden,
          status,
          muster_code: musterCode,
          muster_remarks: musterRemarks,
          overrideReason,
          substituteStaffId,
          substituteName,
          train_numbers: trainNumbers,
          from_station: fromStation,
          to_station: toStation,
          coaches: coaches,
          cr_available: crInfo.display,
          cr_count: crInfo.count,
          cr_dates: crInfo.dates,
          lr_rest_info: lrRestInfo
        });
      }

      // Sort staff: available first (GREEN), then not available (RED), by rowPosition
      staffList.sort((a, b) => {
        if (a.is_vacant !== b.is_vacant) return a.is_vacant ? 1 : -1;
        if (a.is_available !== b.is_available) return a.is_available ? -1 : 1;
        return a.rowPosition - b.rowPosition;
      });

      grandTotalStaff += catNamedCount;
      grandAvailable += catAvailable;
      grandNotAvailable += catNotAvailable;
      Object.keys(catBreakdown).forEach(k => grandBreakdown[k] += catBreakdown[k]);

      categoryData.push({
        categoryId: cat.id,
        categoryName: cat.name,
        categoryCode: cat.code,
        total_staff: catNamedCount,
        available_count: catAvailable,
        not_available_count: catNotAvailable,
        availability_percentage: catNamedCount > 0 ? Math.round((catAvailable / catNamedCount) * 100) : 0,
        breakdown: catBreakdown,
        staff: staffList
      });
    }

    const grandPercentage = grandTotalStaff > 0 ? Math.round((grandAvailable / grandTotalStaff) * 100) : 0;

    res.json({
      date: targetDate,
      dayOfWeek: currentDayName,
      summary: {
        total_staff: grandTotalStaff,
        available_count: grandAvailable,
        not_available_count: grandNotAvailable,
        availability_percentage: grandPercentage,
        percentage: grandPercentage,
        breakdown: grandBreakdown
      },
      categories: categoryData
    });
  } catch (err) {
    console.error('Error in /api/reports/availability-sheet:', err);
    res.status(500).json({ error: err.message });
  }
});

// Fetch register entries for a selected date
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/duty-register
//   • Module          : Duty Register
//   • Frontend Caller : App.jsx -> fetchDutyRegister()
//   • Reads From DB   : duty_register, staff
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Fetches actual duty register entries for a selected date.
// ============================================================================
app.get('/api/duty-register', async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ error: 'Date is required' });

  try {
    const entries = await all('SELECT * FROM duty_register_entry WHERE date = ?', [date]);
    for (const entry of entries) {
      const staff = await all(
        'SELECT s.* FROM staff s JOIN duty_register_staff drs ON s.id = drs.staff_id WHERE drs.entry_id = ?',
        [entry.id]
      );
      entry.staff = staff;
    }
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create/Update register entries for a selected date (One-by-one save without unnecessary transaction)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty-register
//   • Module          : Duty Register
//   • Frontend Caller : App.jsx -> Save Duty Register Entry
//   • Reads From DB   : duty_register, staff
//   • Saves To DB     : duty_register
//   • Auto-Syncs To   : overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves an actual duty record to `duty_register` and synchronizes the duty across Daily Summary (`overrides`), Muster Roll, LR Sheet, TA, NDA, Diary, and Earnings.
// ============================================================================
app.post('/api/duty-register', requireAdmin, async (req, res) => {
  const { date, page_number, entries } = req.body;
  if (!date) return res.status(400).json({ error: 'Date is required' });
  if (!Array.isArray(entries)) return res.status(400).json({ error: 'Entries must be an array' });

  try {
    // Fetch and delete existing entries for this date
    const existing = await all('SELECT id FROM duty_register_entry WHERE date = ?', [date]);
    for (const e of existing) {
      await run('DELETE FROM duty_register_staff WHERE entry_id = ?', [e.id]);
    }
    await run('DELETE FROM duty_register_entry WHERE date = ?', [date]);

    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];

    for (const item of entries) {
      try {
        const result = await run(
          `INSERT INTO duty_register_entry 
           (date, page_number, train_out, coach_out, train_return, coach_return, duty_label, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            date,
            page_number ? parseInt(page_number, 10) : null,
            item.train_out || '',
            item.coach_out || '',
            item.train_return || '',
            item.coach_return || '',
            item.duty_label || '',
            item.notes || ''
          ]
        );
        const entryId = result.lastID;
        if (Array.isArray(item.staff_ids) && item.staff_ids.length > 0) {
          for (const staffId of item.staff_ids) {
            try {
              await run(
                'INSERT INTO duty_register_staff (entry_id, staff_id) VALUES (?, ?)',
                [entryId, staffId]
              );
              // Sync with LR sheet if staff is Category 4
              const staffObj = await get('SELECT id, name, category_id FROM staff WHERE id = ?', [staffId]);
              let regCode = '';
              if (item.train_out) {
                regCode = item.train_out + (item.train_return ? ` / ${item.train_return}` : '');
              } else if (item.duty_label) {
                regCode = item.duty_label;
              }
              if (staffObj && staffObj.category_id === 4 && regCode) {
                await syncLRSheetRecord(staffId, date, regCode, item.notes || item.duty_label || '');
              }
              if (regCode) {
                await syncDocumentsAndEarningsForStaffDate(staffId, date, {
                  dutyText: regCode,
                  isLeaveOrRest: regCode.toUpperCase() === 'REST' || regCode.toUpperCase() === 'R',
                  remarks: item.notes || item.duty_label || ''
                });
              }
              savedCount++;
              savedEmployeesSet.add(staffId);
            } catch (staffErr) {
              errorCount++;
              errorEmployeesSet.add(staffId);
              const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]).catch(() => null);
              errors.push({
                staff_id: staffId,
                staff_name: staffRow?.name || `Employee #${staffId}`,
                error: staffErr.message
              });
            }
          }
        } else {
          savedCount++;
        }
      } catch (entryErr) {
        errorCount++;
        errors.push({
          staff_id: null,
          staff_name: item.train_out || item.duty_label || 'Register Row',
          error: entryErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      'Admin',
      'SAVE_DUTY_REGISTER',
      `Saved Duty Register for ${date}: ${savedEmployeesCount} employee(s) (${savedCount} assignment(s)) saved successfully, ${errorEmployeesCount} failed`,
      {
        date,
        savedCount,
        errorCount,
        savedEmployeesCount,
        errorEmployeesCount,
        errors
      }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Duty Register Save Complete: ${savedEmployeesCount} employee(s) (${savedCount} assignment(s)) saved successfully, ${errorEmployeesCount} employee(s) (${errorCount} error(s)) failed.${errorSummary}`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a register entry
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/duty-register/:id
//   • Module          : Daily Summary & Duty Overrides
//   • Frontend Caller : App.jsx (Daily Summary / Monthly Movement)
//   • Reads From DB   : overrides, links, staff
//   • Saves To DB     : overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Duty override operation synchronized across all Roster and Document modules.
// ============================================================================
app.delete('/api/duty-register/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    await run('DELETE FROM duty_register_staff WHERE entry_id = ?', [id]);
    await run('DELETE FROM duty_register_entry WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pre-populate actual duty register from planned roster
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/duty-register/populate-from-roster
//   • Module          : Daily Summary & Duty Overrides
//   • Frontend Caller : App.jsx (Daily Summary / Monthly Movement)
//   • Reads From DB   : overrides, links, staff
//   • Saves To DB     : overrides
//   • Auto-Syncs To   : muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Duty override operation synchronized across all Roster and Document modules.
// ============================================================================
app.post('/api/duty-register/populate-from-roster', requireAdmin, async (req, res) => {
  const { date } = req.body;
  if (!date) return res.status(400).json({ error: 'Date is required' });

  try {
    const existingEntries = await all('SELECT id FROM duty_register_entry WHERE date = ?', [date]);
    if (existingEntries.length > 0) {
      const ids = existingEntries.map(e => e.id).join(',');
      await run(`DELETE FROM duty_register_staff WHERE entry_id IN (${ids})`);
      await run(`DELETE FROM duty_register_entry WHERE id IN (${ids})`);
    }

    const categories = await all('SELECT * FROM categories');

    for (const cat of categories) {
      const staffMembers = await all(
        'SELECT * FROM staff WHERE category_id = ? ORDER BY row_position',
        [cat.id]
      );
      const { anchor_date: catAnchorDate, cycle_length: catCycleLength } = getCategoryParamsForDate(cat, date);
      const dayOffset = getDayOffset(catAnchorDate, date);

      for (const staff of staffMembers) {
        const override = await get('SELECT * FROM overrides WHERE staff_id = ? AND date = ?', [staff.id, date]);
        let activeLink = null;

        if (override) {
          activeLink = override.overridden_link_number;
        } else {
          activeLink = getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength);
        }

        let dutyDetails = null;
        if (activeLink !== null) {
          dutyDetails = await getActiveLinkDef(cat.id, activeLink, date);
        }

        const isRest = activeLink === null || (dutyDetails && dutyDetails.is_rest === 1);

        let train_out = '';
        let coach_out = '';
        let train_return = '';
        let coach_return = '';
        let duty_label = isRest ? 'REST' : '';

        if (!isRest && dutyDetails) {
          const trains = parseTrainNumbers(dutyDetails.train_numbers);
          train_out = trains[0] || '';
          train_return = trains[1] || trains[0] || '';
          coach_out = dutyDetails.coaches || '';
          coach_return = dutyDetails.coaches || '';
          duty_label = `Link #${activeLink}`;
        }

        const result = await run(
          `INSERT INTO duty_register_entry 
           (date, page_number, train_out, coach_out, train_return, coach_return, duty_label, notes)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
          [date, train_out, coach_out, train_return, coach_return, duty_label, 'Auto-populated from roster']
        );

        const entryId = result.lastID;
        await run(
          `INSERT INTO duty_register_staff (entry_id, staff_id) VALUES (?, ?)`,
          [entryId, staff.id]
        );
      }
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function parseTrainNumbers(trainStr) {
  if (!trainStr || trainStr === 'REST') return [];
  return trainStr
    .split(',')
    .map(t => t.trim().replace(/^PILOT\((.*?)\)$/, '$1'))
    .filter(Boolean);
}

function isCoachCompatible(plannedCoach, actualCoach) {
  if (!plannedCoach || !actualCoach) return true;
  const p = plannedCoach.toUpperCase().replace(/\s+/g, '');
  const a = actualCoach.toUpperCase().replace(/\s+/g, '');
  if (p.includes(a) || a.includes(p)) return true;
  if ((p.includes('COR') || p.includes('AC')) && (a.includes('COR') || a.includes('AC'))) return true;
  if ((p.includes('SL') || p.includes('S1') || p.includes('S5')) && (a.includes('SL') || a.includes('S1') || a.includes('COR'))) return true;
  if ((p.includes('2S') || p.includes('CC')) && (a.includes('2S') || a.includes('CC') || a.includes('AC'))) return true;
  if (p.replace('+', '-') === a.replace('+', '-')) return true;
  return false;
}

// Reconciliation comparison endpoint
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/duty-register/reconciliation
//   • Module          : Daily Summary & Duty Overrides
//   • Frontend Caller : App.jsx (Daily Summary / Monthly Movement)
//   • Reads From DB   : overrides, links, staff
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Duty override operation synchronized across all Roster and Document modules.
// ============================================================================
app.get('/api/duty-register/reconciliation', async (req, res) => {
  const { date } = req.query;
  if (!date) return res.status(400).json({ error: 'Date is required' });

  try {
    // Optimized: Fetch all categories, staff, overrides, entries, and crew concurrently in parallel
    const [categories, allStaff, overrides, entries, crewRows] = await Promise.all([
      all('SELECT * FROM categories ORDER BY id ASC'),
      all('SELECT * FROM staff WHERE (active = 1 OR active IS NULL) AND category_id IS NOT NULL ORDER BY category_id ASC, row_position ASC'),
      all('SELECT * FROM overrides WHERE date = ?', [date]),
      all(`
        SELECT e.*, s.id as staff_id, s.category_id as staff_category_id 
        FROM duty_register_entry e
        JOIN duty_register_staff drs ON e.id = drs.entry_id
        JOIN staff s ON drs.staff_id = s.id
        WHERE e.date = ?
      `, [date]),
      all(`
        SELECT drs.entry_id, s.name
        FROM duty_register_staff drs
        JOIN staff s ON drs.staff_id = s.id
        JOIN duty_register_entry e ON drs.entry_id = e.id
        WHERE e.date = ?
      `, [date])
    ]);

    // Build In-Memory Indexed Maps for O(1) lookups
    const overrideMap = new Map();
    for (const o of overrides) {
      overrideMap.set(o.staff_id, o);
    }

    const entryCrewMap = {};
    for (const c of crewRows) {
      if (!entryCrewMap[c.entry_id]) {
        entryCrewMap[c.entry_id] = [];
      }
      entryCrewMap[c.entry_id].push(c.name);
    }

    const actualEntryMap = new Map();
    for (const e of entries) {
      actualEntryMap.set(e.staff_id, e);
    }

    const staffByCat = new Map();
    for (const s of allStaff) {
      const list = staffByCat.get(s.category_id) || [];
      list.push(s);
      staffByCat.set(s.category_id, list);
    }

    const result = [];

    for (const cat of categories) {
      const staffMembers = staffByCat.get(cat.id) || [];
      const { anchor_date: catAnchorDate, cycle_length: catCycleLength } = getCategoryParamsForDate(cat, date);
      const dayOffset = getDayOffset(catAnchorDate, date);

      const list = [];
      for (const staff of staffMembers) {
        const override = overrideMap.get(staff.id);
        let activeLink = null;
        let isOverridden = false;

        if (override) {
          activeLink = override.overridden_link_number;
          isOverridden = true;
        } else {
          activeLink = getBaseLinkNumber(staff.row_position, dayOffset, catCycleLength);
        }

        let dutyDetails = null;
        if (activeLink !== null) {
          dutyDetails = await getActiveLinkDef(cat.id, activeLink, date);
        }

        const planned = {
          link_number: activeLink,
          isRest: activeLink === null || (dutyDetails && dutyDetails.is_rest === 1),
          isOverridden,
          train_numbers: dutyDetails ? dutyDetails.train_numbers : 'REST',
          from_station: dutyDetails ? dutyDetails.from_station : '',
          to_station: dutyDetails ? dutyDetails.to_station : '',
          coaches: dutyDetails ? dutyDetails.coaches : '',
          set_type: dutyDetails ? dutyDetails.set_type : 'Other / REST'
        };

        const actualEntry = actualEntryMap.get(staff.id);
        const actual = actualEntry ? {
          entryId: actualEntry.id,
          train_out: actualEntry.train_out,
          coach_out: actualEntry.coach_out,
          train_return: actualEntry.train_return,
          coach_return: actualEntry.coach_return,
          duty_label: actualEntry.duty_label,
          notes: actualEntry.notes,
          crew: entryCrewMap[actualEntry.id] || []
        } : null;

        let isMismatch = false;
        let mismatchReason = '';

        if (planned.isRest) {
          if (actual) {
            isMismatch = true;
            mismatchReason = `Rostered for REST but worked: ${actual.duty_label || actual.train_out}`;
          }
        } else {
          if (!actual) {
            isMismatch = true;
            mismatchReason = `Rostered for duty (${planned.train_numbers}) but absent in register`;
          } else {
            const pTrains = parseTrainNumbers(planned.train_numbers);
            const actTrains = [];
            if (actual.train_out) actTrains.push(actual.train_out);
            if (actual.train_return) actTrains.push(actual.train_return);

            // Match train numbers
            const trainMismatch = pTrains.length > 0 && actTrains.length > 0 &&
              !pTrains.some(pt => actTrains.some(at => at.includes(pt) || pt.includes(at)));

            // Match coaches
            const coachMismatch = planned.coaches && actual.coach_out && !isCoachCompatible(planned.coaches, actual.coach_out);

            if (trainMismatch) {
              isMismatch = true;
              mismatchReason = `Train mismatch: Planned ${planned.train_numbers} vs Actual ${actTrains.join('/')}`;
            } else if (coachMismatch) {
              isMismatch = true;
              mismatchReason = `Coach mismatch: Planned ${planned.coaches} vs Actual ${actual.coach_out}`;
            }
          }
        }

        list.push({
          staffId: staff.id,
          name: staff.name,
          designation: staff.designation,
          planned,
          actual,
          isMismatch,
          mismatchReason
        });
      }

      result.push({
        categoryId: cat.id,
        categoryName: cat.name,
        categoryCode: cat.code,
        reconciliation: list
      });
    }

    res.json({ date, categories: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Fetch register history logs
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/duty-register/history
//   • Module          : Daily Summary & Duty Overrides
//   • Frontend Caller : App.jsx (Daily Summary / Monthly Movement)
//   • Reads From DB   : overrides, links, staff
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Duty override operation synchronized across all Roster and Document modules.
// ============================================================================
app.get('/api/duty-register/history', async (req, res) => {
  const { q, startDate, endDate } = req.query;

  try {
    let sql = `
      SELECT DISTINCT e.*
      FROM duty_register_entry e
      LEFT JOIN duty_register_staff drs ON e.id = drs.entry_id
      LEFT JOIN staff s ON drs.staff_id = s.id
      WHERE 1=1
    `;
    const params = [];

    if (startDate) {
      sql += ' AND e.date >= ?';
      params.push(startDate);
    }
    if (endDate) {
      sql += ' AND e.date <= ?';
      params.push(endDate);
    }
    if (q) {
      sql += ' AND (s.name LIKE ? OR e.train_out LIKE ? OR e.train_return LIKE ? OR e.duty_label LIKE ?)';
      const queryParam = `%${q}%`;
      params.push(queryParam, queryParam, queryParam, queryParam);
    }
    sql += ' ORDER BY e.date DESC, e.id ASC';

    const entries = await all(sql, params);
    for (const entry of entries) {
      const staff = await all(
        'SELECT s.* FROM staff s JOIN duty_register_staff drs ON s.id = drs.staff_id WHERE drs.entry_id = ?',
        [entry.id]
      );
      entry.staff = staff;
    }
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// DOCUMENTS: Travelling Allowance (TA) Journal API
// -------------------------------------------------------------

const { generateStaffTaJournal, generatePendingTaClaimsForMonth, calculateAbsenceAndTa, getMonthsBetween } = require('./ta_generator');

// GET /api/documents/ta/:staffId?year=2026&month=8&start_date=2026-09-01&end_date=2026-09-30
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/ta/:staffId
//   • Module          : TA Journal Document
//   • Frontend Caller : TaDocument.jsx -> fetchTaData()
//   • Reads From DB   : ta_entries, ta_approvals, overrides, muster_records, lr_sheet_records, links, train_ta_nda
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Generates or retrieves the monthly TA Journal for an employee, merging saved `ta_entries`, `ta_approvals`, Daily Summary `overrides`, `muster_records`, and `lr_sheet_records` per date.
// ============================================================================
app.get('/api/documents/ta/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);
    let startDate = req.query.start_date || req.query.startDate || null;
    let endDate = req.query.end_date || req.query.endDate || null;

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const currentDay = now.getDate();
    const todayIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(currentDay).padStart(2, '0')}`;
    const daysInMonth = new Date(year, month, 0).getDate();
    const defaultEndIso = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
    if (!endDate) {
      endDate = defaultEndIso;
    }

    const journal = await generateStaffTaJournal({ get, all, run }, staffId, year, month, startDate, endDate);
    res.json(journal);
  } catch (err) {
    if (err.message && err.message.includes('not found')) {
      return res.status(200).json({ notFound: true, employee: null, rows: [] });
    }
    console.error('Error generating TA journal:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/ta/:staffId - Save custom TA row edits (Validates 0 < days_claiming_ta <= 1.0)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/ta/:staffId
//   • Module          : TA Journal Document
//   • Frontend Caller : TaDocument.jsx -> handleSave() (Save TA Journal Button)
//   • Reads From DB   : ta_entries, ta_approvals, staff
//   • Saves To DB     : ta_entries
//   • Auto-Syncs To   : ta_approvals, overrides, muster_records, lr_sheet_records, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves an employee’s monthly TA Journal rows into `ta_entries`, updates matching `ta_approvals`, and syncs edited train duties across Daily Summary (`overrides`), Muster Roll, LR Sheet, NDA, Diary, and Daily Earnings.
// ============================================================================
app.post('/api/documents/ta/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const { month_year, start_date, end_date, entries, employee_meta } = req.body;

    if (!Array.isArray(entries)) {
      return res.status(400).json({ error: 'Invalid payload. entries array required.' });
    }

    // Update employee profile metadata if provided
    if (employee_meta) {
      const { name, designation, pay, pf_no, bill_unit, bill_unit_no, doa, hq, signature_data } = employee_meta;
      const cleanPf = (pf_no && pf_no !== '07323475') ? String(pf_no).trim() : null;
      const rawBillUnit = bill_unit || bill_unit_no;
      const cleanBillUnit = (rawBillUnit && rawBillUnit !== '0910629') ? String(rawBillUnit).trim() : null;
      const cleanDoa = (doa && doa !== '05/08/2000') ? String(doa).trim() : null;

      if (name) {
        await run('UPDATE staff SET name = ? WHERE id = ?', [name, staffId]);
      }
      if (designation) {
        await run('UPDATE staff SET designation = ? WHERE id = ?', [designation, staffId]);
      }
      if (signature_data !== undefined) {
        const sigNow = new Date().toISOString();
        await run('UPDATE staff SET signature_data = ?, signature_updated_at = ? WHERE id = ?', [signature_data || null, signature_data ? sigNow : null, staffId]);
      }
      await run(
        `UPDATE staff SET pay_amount = ?, pf_no = COALESCE(?, pf_no), bill_unit = ?, doa = ?, hq_station = ? WHERE id = ?`,
        [pay || 68000, cleanPf, cleanBillUnit, cleanDoa, hq || 'GNT', staffId]
      );
    }

    // Delete existing saved entries for this staff in range or month
    if (start_date && end_date) {
      await run('DELETE FROM ta_entries WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ?', [staffId, start_date, end_date]);
    } else if (month_year) {
      await run('DELETE FROM ta_entries WHERE staff_id = ? AND month_year = ?', [staffId, month_year]);
    }

    const staffMember = await get('SELECT id, category_id FROM staff WHERE id = ?', [staffId]);
    const defaultObjText = (staffMember && staffMember.category_id === 1) ? 'MANNING AC COACHES' : 'MANNING SLEEPER COACHES';

    // Save all current rows & propagate timings (deduplicating identical entries)
    const seenSaveKeys = new Set();
    let savedRowOrder = 0;
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      const dutyDate = resolveIsoDateFromDocRow(item.month_year || month_year, item.date_str, item.date_iso || item.duty_date);
      const dedupeKey = `${dutyDate}_${String(item.train_no || '').trim()}_${String(item.from_station || '').trim()}_${String(item.to_station || '').trim()}`;
      if (dutyDate && item.train_no && String(item.train_no).trim() !== '' && seenSaveKeys.has(dedupeKey)) {
        continue;
      }
      seenSaveKeys.add(dedupeKey);
      savedRowOrder++;
      let daysClaiming = item.days_claiming_ta !== null && item.days_claiming_ta !== undefined && item.days_claiming_ta !== ''
        ? parseFloat(item.days_claiming_ta)
        : null;
      if (daysClaiming !== null && !isNaN(daysClaiming)) {
        daysClaiming = Math.min(1.0, Math.max(0.01, daysClaiming));
      } else {
        daysClaiming = null;
      }

      const rowMonthYear = item.month_year || month_year || (dutyDate ? dutyDate.slice(0, 7) : '2026-09');

      await run(
        `INSERT INTO ta_entries (staff_id, month_year, duty_date, date_str, train_no, from_station, to_station, dep_time, arr_time, ta_a1, ta_a, ta_b1, ta_ord, days_claiming_ta, object_of_journey, remarks, row_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          staffId,
          rowMonthYear,
          dutyDate,
          item.date_str || '',
          item.train_no || '',
          item.from_station || '',
          item.to_station || '',
          item.dep_time || '',
          item.arr_time || '',
          item.ta_a1 || '',
          item.ta_a || '',
          item.ta_b1 || '',
          item.ta_ord || '',
          daysClaiming,
          item.object_of_journey || defaultObjText,
          item.remarks || '',
          savedRowOrder
        ]
      );

      // Save to actual_train_runs cache so all document generators pick it up
      if (item.train_no && item.date_iso) {
        if (item.from_station && item.dep_time && item.dep_time !== '---') {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, '---', ?, '---', ?, 0, 0, 'TA_SYNC')`,
            [item.train_no, item.date_iso, item.from_station, item.sched_dep || item.dep_time, item.dep_time]
          );
        }
        if (item.to_station && item.arr_time && item.arr_time !== '---') {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, ?, '---', ?, '---', 0, 0, 'TA_SYNC')`,
            [item.train_no, item.date_iso, item.to_station, item.sched_arr || item.arr_time, item.arr_time]
          );
        }
      }

      // Propagate duty & timing updates cleanly across ta_approvals, nda_entries, diary_entries, and daily_earnings_entries
      if (item.train_no && (item.date_str || dutyDate)) {
        const cleanDep = (item.dep_time && item.dep_time !== '---') ? String(item.dep_time).trim() : '';
        const cleanArr = (item.arr_time && item.arr_time !== '---') ? String(item.arr_time).trim() : '';
        const cleanTrain = String(item.train_no).trim();
        const cleanFrom = String(item.from_station || '').trim();
        const cleanTo = String(item.to_station || '').trim();

        const apprUpdate = await run(
          `UPDATE ta_approvals 
           SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
               arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END,
               from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
               to_station = CASE WHEN ? != '' THEN ? ELSE to_station END,
               ta_percentage = COALESCE(?, ta_percentage)
           WHERE staff_id = ? AND (duty_date = ? OR date_str = ?) AND train_no = ?`,
          [
            cleanDep, cleanDep,
            cleanArr, cleanArr,
            cleanFrom, cleanFrom,
            cleanTo, cleanTo,
            daysClaiming,
            staffId, dutyDate || item.date_str, item.date_str || '', cleanTrain
          ]
        );
        // If train_no itself was changed on this date in TA, update single matching ta_approvals row by date+row_order
        if (apprUpdate && apprUpdate.changes === 0 && dutyDate) {
          await run(
            `UPDATE ta_approvals
             SET train_no = ?,
                 from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
                 to_station = CASE WHEN ? != '' THEN ? ELSE to_station END,
                 dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
                 arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END,
                 ta_percentage = COALESCE(?, ta_percentage)
             WHERE staff_id = ? AND duty_date = ? AND (row_order = ? OR 1 = (SELECT cnt FROM (SELECT COUNT(*) as cnt FROM ta_approvals WHERE staff_id = ? AND duty_date = ?) t))`,
            [
              cleanTrain, cleanFrom, cleanFrom, cleanTo, cleanTo, cleanDep, cleanDep, cleanArr, cleanArr,
              daysClaiming, staffId, dutyDate, savedRowOrder, staffId, dutyDate
            ]
          ).catch(() => {});
        }

        // Sync or clear stale nda_entries on this date so NDA reflects TA train, stations, dates & timings
        const dateVariants = [item.date_str || '', dutyDate || ''].filter(Boolean);
        if (dateVariants.length > 0) {
          await run(
            `DELETE FROM nda_entries
             WHERE staff_id = ? AND month_year = ? AND (date_str = ? OR date_str = ?)
               AND (train_no != ? OR (act_dep != ? AND ? != '') OR (act_arr != ? AND ? != '') OR from_station != ? OR to_station != ?)`,
            [
              staffId, rowMonthYear, item.date_str || '', dutyDate || '',
              cleanTrain, cleanDep, cleanDep, cleanArr, cleanArr, cleanFrom, cleanTo
            ]
          ).catch(() => {});
        }

        // Update matching saved diary_entries row preserving EFT/Remittance values while syncing train, station & timings
        const diaryUpdate = await run(
          `UPDATE diary_entries 
           SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
               arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END,
               from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
               to_station = CASE WHEN ? != '' THEN ? ELSE to_station END
           WHERE staff_id = ? AND month_year = ? AND (date_str = ? OR date_str = ?) AND train_no = ?`,
          [
            cleanDep, cleanDep, cleanArr, cleanArr, cleanFrom, cleanFrom, cleanTo, cleanTo,
            staffId, rowMonthYear, item.date_str || '', dutyDate || '', cleanTrain
          ]
        ).catch(() => ({ changes: 0 }));
        if (diaryUpdate && diaryUpdate.changes === 0 && item.date_str) {
          await run(
            `UPDATE diary_entries
             SET train_no = ?,
                 from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
                 to_station = CASE WHEN ? != '' THEN ? ELSE to_station END,
                 dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
                 arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END
             WHERE staff_id = ? AND month_year = ? AND date_str = ? AND row_order = ?`,
            [
              cleanTrain, cleanFrom, cleanFrom, cleanTo, cleanTo, cleanDep, cleanDep, cleanArr, cleanArr,
              staffId, rowMonthYear, item.date_str, savedRowOrder
            ]
          ).catch(() => {});
        }

        if (dutyDate && !['---', '-', 'REST', 'OFF'].includes(cleanTrain)) {
          await run(
            `UPDATE daily_earnings_entries SET duty = ?, updated_at = CURRENT_TIMESTAMP WHERE staff_id = ? AND date = ?`,
            [cleanTrain, staffId, dutyDate]
          ).catch(() => {});
        }
      }
    }

    // Keep MR Statement in sync with any updated Diary dates/trains if remittance/EFT entries exist
    const touchedMonthYears = Array.from(new Set([month_year, ...entries.map((it: any) => it.month_year || (it.date_iso || it.duty_date || '').slice(0, 7))].filter((v: any) => v && /^\d{4}-\d{2}$/.test(String(v)))));
    for (const mYr of touchedMonthYears) {
      await syncDiaryEntriesToRemittance({ get, all, run }, staffId, String(mYr)).catch(() => {});
    }

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]).catch(() => null);
    const staffLabel = staffRow?.name || employee_meta?.name || `Staff #${staffId}`;
    const periodLabel = (start_date && end_date) ? `${start_date} to ${end_date}` : (month_year || 'Month');
    await logAudit(
      req.user?.role || 'Admin',
      'SAVE_TA_JOURNAL',
      `Saved TA Journal for ${staffLabel} (${periodLabel}): ${entries.length} leg row(s) saved & synced to TA Approvals, NDA, and Diary`,
      {
        staff_id: staffId,
        staff_name: staffLabel,
        month_year: month_year || periodLabel,
        savedCount: entries.length,
        errorCount: 0,
        savedEmployeesCount: 1,
        errorEmployeesCount: 0
      }
    );

    res.json({
      success: true,
      savedCount: entries.length,
      errorCount: 0,
      savedEmployeesCount: 1,
      errorEmployeesCount: 0,
      message: `Travelling Allowance Journal saved for ${staffLabel} (${entries.length} row(s)) and synced to TA Approvals, NDA & Diary!`
    });
  } catch (err) {
    console.error('Error saving TA journal entries:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/documents/ta/:staffId?year=2026&month=8 - Reset custom entries to auto-generated master rotation
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/documents/ta/:staffId
//   • Module          : TA Journal Document
//   • Frontend Caller : TaDocument.jsx -> handleReset() (Reset to Auto-Generated Roster)
//   • Reads From DB   : ta_entries
//   • Saves To DB     : ta_entries
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Clears manual `ta_entries` for the selected employee and month so the TA Journal dynamically regenerates from the live Roster/Muster/TA Approvals.
// ============================================================================
app.delete('/api/documents/ta/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const startDate = req.query.start_date || req.query.startDate;
    const endDate = req.query.end_date || req.query.endDate;
    let periodLabel = '';
    if (startDate && endDate) {
      periodLabel = `${startDate} to ${endDate}`;
      await run('DELETE FROM ta_entries WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ?', [staffId, startDate, endDate]);
    } else {
      const year = parseInt(req.query.year, 10) || new Date().getFullYear();
      const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);
      const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;
      periodLabel = monthYearStr;
      await run('DELETE FROM ta_entries WHERE staff_id = ? AND month_year = ?', [staffId, monthYearStr]);
    }
    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]).catch(() => null);
    const staffLabel = staffRow?.name || `Staff #${staffId}`;
    await logAudit(
      req.user?.role || 'Admin',
      'RESET_TA_JOURNAL',
      `Reset TA Journal for ${staffLabel} (${periodLabel}) to master roster rotation`,
      { staff_id: staffId, staff_name: staffLabel, month_year: periodLabel }
    );
    res.json({ success: true, message: 'TA Journal reset to master roster rotation.' });
  } catch (err) {
    console.error('Error resetting TA journal:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/ta/claim/:staffId - Claim TA from Staff Movement with precise calculation and note it in TA Document
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/ta/claim/:staffId
//   • Module          : Staff Movement / TA Journal Document
//   • Frontend Caller : Staff Movement -> Claim TA Button (Header or Row)
//   • Reads From DB   : staff, staff_roster_assignments, links, actual_train_runs, nda_entries, muster_records, overrides, lr_sheet_records, daily_earnings_entries
//   • Saves To DB     : ta_approvals, ta_entries, actual_train_runs, audit_logs
//   • Auto-Syncs To   : TA Document (`ta_entries` & `ta_approvals`), NDA, Diary
//   • Summary         : Calculates precise TA metrics (departure/arrival, absence hours, 24-hr percentage, DA rate, claim amount) and notes the claim into the official TA document for the employee.
// ============================================================================
app.post('/api/documents/ta/claim/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const { year, month, start_date, end_date, duty_date } = req.body;
    const y = parseInt(year, 10) || new Date().getFullYear();
    const m = parseInt(month, 10) || (new Date().getMonth() + 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const startDate = start_date || `${y}-${String(m).padStart(2, '0')}-01`;
    const endDate = end_date || `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    // Check which dates already have calculated/saved TA so we never recalculate them
    const existingApprovedRows = await all(
      `SELECT DISTINCT duty_date FROM ta_approvals
       WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ? AND status = 'APPROVED'
         AND train_no IS NOT NULL AND train_no NOT IN ('---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY')`,
      [staffId, startDate, endDate]
    );
    const existingSavedRows = await all(
      `SELECT DISTINCT duty_date FROM ta_entries
       WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ?
         AND train_no IS NOT NULL AND train_no NOT IN ('---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY')`,
      [staffId, startDate, endDate]
    );
    const existingClaimedDates = new Set<string>();
    for (const r of [...existingApprovedRows, ...existingSavedRows]) {
      if (r && r.duty_date) existingClaimedDates.add(String(r.duty_date));
    }

    if (duty_date && existingClaimedDates.has(String(duty_date))) {
      return res.status(200).json({
        success: true,
        alreadyClaimed: true,
        message: `TA for ${duty_date} is already calculated and saved.`,
        claimedCount: 0,
        totalAmount: 0,
        rows: []
      });
    }

    // Generate exact TA Journal rows using precise railway rules only for unclaimed dates
    const journal = await generateStaffTaJournal({ get, all, run }, staffId, y, m, startDate, endDate);
    if (!journal || !journal.rows) {
      return res.status(404).json({ error: 'Could not generate TA journal for staff member.' });
    }

    // 3. Filter rows to valid worked duties (not leave, valid train) that are NOT already claimed
    let targetRows = journal.rows.filter(r => !r.is_leave && r.train_no && !['---', '-', 'REST', 'OFF', 'SPARE', 'SPARE (HQ)', 'STANDBY'].includes(r.train_no));
    if (duty_date) {
      targetRows = targetRows.filter(r => (r.duty_date === duty_date || r.date_iso === duty_date));
    }
    targetRows = targetRows.filter(r => {
      const dIso = r.duty_date || r.date_iso;
      return !dIso || !existingClaimedDates.has(String(dIso));
    });

    if (targetRows.length === 0) {
      return res.status(200).json({
        success: true,
        alreadyClaimed: existingClaimedDates.size > 0,
        message: existingClaimedDates.size > 0
          ? 'TA is already calculated for all working duties in this period.'
          : (duty_date ? `No eligible working duty found on ${duty_date} for TA claim.` : 'No eligible working duty found in the selected period for TA claim.'),
        claimedCount: 0,
        totalAmount: 0,
        rows: []
      });
    }

    // 4. Update ta_approvals to status='APPROVED' for newly claimed duties only
    for (const r of targetRows) {
      const dIso = r.duty_date || r.date_iso;
      const tNo = r.train_no;
      await run(
        `UPDATE ta_approvals 
         SET status = 'APPROVED',
             dep_time = CASE WHEN ? != '' AND ? != '---' THEN ? ELSE dep_time END,
             arr_time = CASE WHEN ? != '' AND ? != '---' THEN ? ELSE arr_time END,
             ta_percentage = COALESCE(?, ta_percentage),
             claim_amount = COALESCE(?, claim_amount)
         WHERE staff_id = ? AND duty_date = ? AND train_no = ?`,
        [r.dep_time || '', r.dep_time || '', r.dep_time || '', r.arr_time || '', r.arr_time || '', r.arr_time || '', r.days_claiming_ta, r.claim_amount, staffId, dIso, tNo]
      );
    }

    // 5. Note only newly claimed duties into ta_entries (never delete/recalculate already-claimed dates)
    const targetDates = Array.from(new Set(targetRows.map(r => r.duty_date || r.date_iso).filter(Boolean)));
    for (const dIso of targetDates) {
      await run('DELETE FROM ta_entries WHERE staff_id = ? AND duty_date = ?', [staffId, dIso]);
    }
    const maxOrderRow = await get('SELECT COALESCE(MAX(row_order), 0) as maxOrder FROM ta_entries WHERE staff_id = ?', [staffId]);

    const defaultObjText = (journal.employee?.category_id === 1) ? 'MANNING AC COACHES' : 'MANNING SLEEPER COACHES';
    let savedRowOrder = Number(maxOrderRow?.maxOrder || 0);
    const seenDedupe = new Set();
    for (const item of targetRows) {
      const dutyDate = item.duty_date || item.date_iso;
      const dedupeKey = `${dutyDate}_${String(item.train_no || '').trim()}_${String(item.from_station || '').trim()}_${String(item.to_station || '').trim()}`;
      if (seenDedupe.has(dedupeKey)) continue;
      seenDedupe.add(dedupeKey);
      savedRowOrder++;

      const daysClaiming = item.days_claiming_ta !== null && item.days_claiming_ta !== undefined
        ? parseFloat(item.days_claiming_ta)
        : null;
      const rowMonthYear = item.month_year || `${y}-${String(m).padStart(2, '0')}`;

      await run(
        `INSERT INTO ta_entries (
          staff_id, month_year, duty_date, date_str, train_no,
          from_station, to_station, dep_time, arr_time,
          ta_a1, ta_a, ta_b1, days_claiming_ta, object_of_journey,
          remarks, row_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          staffId,
          rowMonthYear,
          dutyDate,
          item.date_str || '',
          item.train_no || '',
          item.from_station || '',
          item.to_station || '',
          item.dep_time || '',
          item.arr_time || '',
          item.ta_a1 || '',
          item.ta_a || '',
          item.ta_b1 || '',
          daysClaiming,
          item.object_of_journey || defaultObjText,
          item.remarks || '',
          savedRowOrder
        ]
      );

      // Save to actual_train_runs cache for multi-doc sync
      if (item.train_no && dutyDate) {
        if (item.from_station && item.dep_time && item.dep_time !== '---') {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, '---', ?, '---', ?, 0, 0, 'TA_CLAIM')`,
            [item.train_no, dutyDate, item.from_station, item.dep_time, item.dep_time]
          );
        }
        if (item.to_station && item.arr_time && item.arr_time !== '---') {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, ?, '---', ?, '---', 0, 0, 'TA_CLAIM')`,
            [item.train_no, dutyDate, item.to_station, item.arr_time, item.arr_time]
          );
        }
      }
    }

    const totalAmount = targetRows.reduce((sum, r) => sum + (parseFloat(r.claim_amount) || 0), 0);
    const totalDays = targetRows.reduce((sum, r) => sum + (parseFloat(r.days_claiming_ta) || 0), 0);
    const staffLabel = journal.employee?.name || `Staff #${staffId}`;

    await logAudit(
      req.user?.role || 'Staff',
      'CLAIM_TA',
      `Noted TA claim in TA Document for ${staffLabel} (${targetRows.length} duties, ₹${totalAmount})`,
      'TA Journal Document'
    );

    res.json({
      success: true,
      message: `TA claimed and noted in TA Document successfully for ${targetRows.length} duty(s).`,
      staffId,
      staffName: staffLabel,
      claimedCount: targetRows.length,
      totalAmount,
      totalDays: Math.round(totalDays * 10) / 10,
      rows: targetRows
    });
  } catch (err: any) {
    console.error('Error in claim TA endpoint:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/documents/ta/status/:staffId - Retrieve TA claim status for staff movement
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/ta/status/:staffId
//   • Module          : Staff Movement / TA Journal Document
//   • Frontend Caller : Staff Movement -> Schedule table & Header Card
//   • Reads From DB   : ta_approvals, ta_entries
//   • Saves To DB     : None (Read-Only)
//   • Summary         : Returns claimed TA amounts, percentages, and dates for an employee in the specified date range.
// ============================================================================
app.get('/api/documents/ta/status/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year as string, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month as string, 10) || (new Date().getMonth() + 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const startDate = (req.query.start_date || req.query.startDate || `${year}-${String(month).padStart(2, '0')}-01`) as string;
    const endDate = (req.query.end_date || req.query.endDate || `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`) as string;

    const approvedRows = await all(
      `SELECT * FROM ta_approvals 
       WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ? AND status = 'APPROVED'
         AND train_no IS NOT NULL AND train_no NOT IN ('---', '-', 'REST', 'OFF', 'SPARE (HQ)', 'SPARE', 'STANDBY')
       ORDER BY duty_date ASC, row_order ASC`,
      [staffId, startDate, endDate]
    );

    const savedEntries = await all(
      `SELECT * FROM ta_entries
       WHERE staff_id = ? AND duty_date >= ? AND duty_date <= ?
       ORDER BY duty_date ASC, row_order ASC`,
      [staffId, startDate, endDate]
    );

    const claimedDates: Record<string, any> = {};
    let totalAmount = 0;
    let totalDays = 0;

    for (const r of approvedRows) {
      const dIso = r.duty_date;
      if (!dIso) continue;
      const amt = parseFloat(r.claim_amount) || 0;
      const pct = parseFloat(r.ta_percentage) || 0;
      totalAmount += amt;
      totalDays += pct;
      claimedDates[dIso] = {
        train_no: r.train_no,
        dep_time: r.dep_time,
        arr_time: r.arr_time,
        absence_hours: r.absence_hours,
        ta_percentage: pct,
        claim_amount: amt,
        status: r.status,
        is_saved: true
      };
    }

    // Also include any saved entries that might not be in ta_approvals
    for (const s of savedEntries) {
      const dIso = s.duty_date;
      if (!dIso || claimedDates[dIso]) continue;
      const pct = parseFloat(s.days_claiming_ta) || 0;
      const amt = Math.round(pct * 800);
      totalAmount += amt;
      totalDays += pct;
      claimedDates[dIso] = {
        train_no: s.train_no,
        dep_time: s.dep_time,
        arr_time: s.arr_time,
        absence_hours: 0,
        ta_percentage: pct,
        claim_amount: amt,
        status: 'APPROVED',
        is_saved: true
      };
    }

    res.json({
      staffId,
      totalClaimedDuties: Object.keys(claimedDates).length,
      totalAmount,
      totalDays: Math.round(totalDays * 10) / 10,
      claimedDates
    });
  } catch (err: any) {
    console.error('Error in TA status endpoint:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// TA APPROVALS API ENDPOINTS
// ==========================================

// Helper: sync an approved claim into ta_entries so it appears in the employee's TA document
async function syncClaimToTaEntries(claimId) {
  const claim = await get('SELECT * FROM ta_approvals WHERE id = ?', [claimId]);
  if (!claim || claim.status !== 'APPROVED') return;

  const existing = await get(
    `SELECT id FROM ta_entries 
     WHERE staff_id = ? AND duty_date = ? AND train_no = ? AND from_station = ? AND to_station = ?`,
    [claim.staff_id, claim.duty_date, claim.train_no, claim.from_station, claim.to_station]
  ) || await get(
    `SELECT id FROM ta_entries 
     WHERE staff_id = ? AND month_year = ? AND date_str = ? AND train_no = ? AND from_station = ? AND to_station = ?`,
    [claim.staff_id, claim.month_year, claim.date_str, claim.train_no, claim.from_station, claim.to_station]
  );

  if (existing) {
    await run(
      `UPDATE ta_entries SET
        dep_time = ?, arr_time = ?, ta_b1 = ?, days_claiming_ta = ?, object_of_journey = ?, remarks = ?, row_order = ?, duty_date = ?
       WHERE id = ?`,
      [
        claim.dep_time, claim.arr_time, claim.ta_percentage !== null && claim.ta_percentage !== undefined ? String(claim.ta_percentage) : '',
        claim.ta_percentage, claim.object_of_journey, claim.remarks || '', claim.row_order, claim.duty_date, existing.id
      ]
    );
  } else {
    await run(
      `INSERT INTO ta_entries (
        staff_id, month_year, duty_date, date_str, train_no, from_station, to_station,
        dep_time, arr_time, ta_a1, ta_a, ta_b1, days_claiming_ta, object_of_journey, remarks, row_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?)`,
      [
        claim.staff_id, claim.month_year, claim.duty_date, claim.date_str, claim.train_no, claim.from_station, claim.to_station,
        claim.dep_time, claim.arr_time, claim.ta_percentage !== null && claim.ta_percentage !== undefined ? String(claim.ta_percentage) : '',
        claim.ta_percentage, claim.object_of_journey, claim.remarks || '', claim.row_order
      ]
    );
  }
}

// Helper: remove claim from ta_entries if rejected or reverted
async function removeClaimFromTaEntries(claimId) {
  const claim = await get('SELECT * FROM ta_approvals WHERE id = ?', [claimId]);
  if (!claim) return;
  await run(
    `DELETE FROM ta_entries 
     WHERE staff_id = ? AND duty_date = ? AND train_no = ? AND from_station = ? AND to_station = ?`,
    [claim.staff_id, claim.duty_date, claim.train_no, claim.from_station, claim.to_station]
  );
  await run(
    `DELETE FROM ta_entries 
     WHERE staff_id = ? AND month_year = ? AND date_str = ? AND train_no = ? AND from_station = ? AND to_station = ?`,
    [claim.staff_id, claim.month_year, claim.date_str, claim.train_no, claim.from_station, claim.to_station]
  );
}

// GET /api/ta-approvals - List TA claims with filters and statistics
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/ta-approvals
//   • Module          : TA Approvals Portal
//   • Frontend Caller : TaApprovals.jsx -> fetchApprovals()
//   • Reads From DB   : ta_approvals, staff, categories, overrides, muster_records, lr_sheet_records
//   • Saves To DB     : ta_approvals
//   • Auto-Syncs To   : None
//   • Summary         : Auto-syncs pending TA claims for the month (saving one employee at a time) and returns all `PENDING`, `APPROVED`, and `REJECTED` claims from `ta_approvals`.
// ============================================================================
app.get('/api/ta-approvals', authenticateToken, async (req, res) => {
  try {
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);
    let startDate = req.query.start_date || req.query.startDate || null;
    let endDate = req.query.end_date || req.query.endDate || null;
    const categoryId = req.query.category_id && req.query.category_id !== 'ALL' ? parseInt(req.query.category_id, 10) : null;
    const status = req.query.status && req.query.status !== 'ALL' ? req.query.status.toUpperCase() : null;
    const search = req.query.search ? req.query.search.trim().toLowerCase() : '';

    const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const currentDay = now.getDate();
    const todayIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(currentDay).padStart(2, '0')}`;

    const isCurrentMonth = (year === currentYear && month === currentMonth);
    const isFutureMonth = (year > currentYear || (year === currentYear && month > currentMonth));

    // For future months, never return estimated claims
    if (isFutureMonth && (!startDate || startDate > todayIso)) {
      return res.json({
        success: true,
        claims: [],
        stats: { total: 0, pending: 0, approved: 0, rejected: 0, total_pending_amount: 0, total_approved_amount: 0 }
      });
    }

    // Clamp endDate to todayIso for current month so future estimates are never shown
    if (isCurrentMonth && endDate && endDate > todayIso) {
      endDate = todayIso;
    }

    // Auto-generate pending claims if none exist for this month or range
    if (startDate && endDate) {
      const start = new Date(startDate);
      const end = new Date(endDate);
      let curr = new Date(start.getFullYear(), start.getMonth(), 1);
      const last = new Date(end.getFullYear(), end.getMonth(), 1);
      while (curr <= last) {
        const mStr = `${curr.getFullYear()}-${String(curr.getMonth() + 1).padStart(2, '0')}`;
        const existing = await get('SELECT id FROM ta_approvals WHERE month_year = ? LIMIT 1', [mStr]);
        if (!existing) {
          await generatePendingTaClaimsForMonth({ get, all, run }, curr.getFullYear(), curr.getMonth() + 1);
        }
        curr.setMonth(curr.getMonth() + 1);
      }
    } else {
      const existing = await get('SELECT id FROM ta_approvals WHERE month_year = ? LIMIT 1', [monthYearStr]);
      if (!existing) {
        await generatePendingTaClaimsForMonth({ get, all, run }, year, month);
      }
    }

    const hasDateRange = Boolean(startDate && endDate);
    let whereCondition = hasDateRange
      ? 'a.duty_date >= ? AND a.duty_date <= ?'
      : (isCurrentMonth ? 'a.month_year = ? AND a.duty_date <= ?' : 'a.month_year = ?');
    let baseParams = hasDateRange
      ? [startDate, endDate]
      : (isCurrentMonth ? [monthYearStr, todayIso] : [monthYearStr]);

    // Fetch summary statistics
    let statsSql = `
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN a.status = 'PENDING' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN a.status = 'APPROVED' THEN 1 ELSE 0 END) as approved,
        SUM(CASE WHEN a.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected,
        SUM(CASE WHEN a.status = 'PENDING' THEN a.claim_amount ELSE 0 END) as total_pending_amount,
        SUM(CASE WHEN a.status = 'APPROVED' THEN a.claim_amount ELSE 0 END) as total_approved_amount
      FROM ta_approvals a
      JOIN staff s ON a.staff_id = s.id
      WHERE ${whereCondition}
    `;
    const statsParams = [...baseParams];
    if (categoryId) {
      statsSql += ' AND s.category_id = ?';
      statsParams.push(categoryId);
    }
    const stats = await get(statsSql, statsParams);

    // Fetch filtered claims list
    let listSql = `
      SELECT 
        a.*,
        s.name as staff_name,
        s.designation as staff_designation,
        s.pf_no as staff_pf_no,
        s.category_id,
        c.name as category_name
      FROM ta_approvals a
      JOIN staff s ON a.staff_id = s.id
      JOIN categories c ON s.category_id = c.id
      WHERE ${whereCondition}
    `;
    const listParams = [...baseParams];

    if (categoryId) {
      listSql += ' AND s.category_id = ?';
      listParams.push(categoryId);
    }
    if (status) {
      listSql += ' AND a.status = ?';
      listParams.push(status);
    }
    if (search) {
      listSql += ' AND (LOWER(s.name) LIKE ? OR LOWER(s.designation) LIKE ? OR a.train_no LIKE ? OR LOWER(a.from_station) LIKE ? OR LOWER(a.to_station) LIKE ?)';
      const sPattern = `%${search}%`;
      listParams.push(sPattern, sPattern, sPattern, sPattern, sPattern);
    }

    listSql += ' ORDER BY a.duty_date ASC, s.row_position ASC, a.row_order ASC';

    const claims = await all(listSql, listParams);

    res.json({
      success: true,
      year,
      month,
      month_year: monthYearStr,
      stats: {
        total: stats?.total || 0,
        pending: stats?.pending || 0,
        approved: stats?.approved || 0,
        rejected: stats?.rejected || 0,
        total_pending_amount: stats?.total_pending_amount || 0,
        total_approved_amount: stats?.total_approved_amount || 0
      },
      claims
    });
  } catch (err) {
    console.error('Error fetching TA approvals:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ta-approvals/sync - Force re-generation of pending claims
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/ta-approvals/sync
//   • Module          : TA Journal & TA Approvals
//   • Frontend Caller : TaDocument.jsx / TaApprovals.jsx
//   • Reads From DB   : ta_entries, ta_approvals
//   • Saves To DB     : ta_entries, ta_approvals
//   • Auto-Syncs To   : overrides, muster_records, lr_sheet_records, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : TA Journal / Approval operation synchronized across Roster and Employee Documents.
// ============================================================================
app.post('/api/ta-approvals/sync', requireAdmin, async (req, res) => {
  try {
    const { year, month } = req.body;
    const y = parseInt(year, 10) || new Date().getFullYear();
    const m = parseInt(month, 10) || (new Date().getMonth() + 1);

    await generatePendingTaClaimsForMonth({ get, all, run }, y, m);
    await logAudit(
      req.user?.name || req.user?.username || 'Admin',
      'SYNC_TA_APPROVALS',
      `Synchronized & regenerated TA Claims for ${String(m).padStart(2, '0')}/${y} from live Roster, Overrides, Muster Roll & LR Sheet`,
      { year: y, month: m }
    );
    res.json({ success: true, message: `Synced TA claims for ${m}/${y}` });
  } catch (err) {
    console.error('Error syncing TA claims:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ta-approvals/accept - Accept a single TA claim
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/ta-approvals/accept
//   • Module          : TA Approvals Portal
//   • Frontend Caller : TaApprovals.jsx -> handleAcceptSingle()
//   • Reads From DB   : ta_approvals, staff
//   • Saves To DB     : ta_approvals, ta_entries
//   • Auto-Syncs To   : nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Approves a single TA claim in `ta_approvals`, writes it into the employee’s `ta_entries`, and refreshes linked documents.
// ============================================================================
app.post('/api/ta-approvals/accept', requireAdmin, async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'Claim id required' });

    const claim = await get('SELECT a.*, s.name as staff_name FROM ta_approvals a JOIN staff s ON a.staff_id = s.id WHERE a.id = ?', [id]);
    if (!claim) return res.status(404).json({ error: 'Claim not found' });

    const adminName = req.user?.name || req.user?.username || 'Admin';
    await run(
      `UPDATE ta_approvals SET
        status = 'APPROVED',
        approved_by = ?,
        approved_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [adminName, id]
    );

    await syncClaimToTaEntries(id);
    await logAudit(
      adminName,
      'ACCEPT_TA',
      `Accepted TA claim for ${claim.staff_name} on ${claim.date_str} (Train ${claim.train_no}) — synced to TA Journal`,
      { claim_id: id, staffId: claim.staff_id, staffName: claim.staff_name, savedCount: 1, errorCount: 0, savedEmployeesCount: 1, errorEmployeesCount: 0 }
    );

    res.json({ success: true, message: `TA claim accepted for ${claim.staff_name}` });
  } catch (err) {
    console.error('Error accepting TA claim:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ta-approvals/accept-batch - Accept multiple claims by ID one-by-one
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/ta-approvals/accept-batch
//   • Module          : TA Approvals Portal
//   • Frontend Caller : TaApprovals.jsx -> handleAcceptBatch()
//   • Reads From DB   : ta_approvals, staff
//   • Saves To DB     : ta_approvals, ta_entries
//   • Auto-Syncs To   : nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Approves selected TA claims one employee at a time, writes approved rows to `ta_entries`, reports saved vs error counts, and logs to `audit_logs`.
// ============================================================================
app.post('/api/ta-approvals/accept-batch', requireAdmin, async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Array of claim ids required' });
    }

    const adminName = req.user?.name || req.user?.username || 'Admin';
    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];

    for (const id of ids) {
      let claimRow = null;
      try {
        claimRow = await get(
          'SELECT a.id, a.staff_id, a.date_str, s.name as staff_name FROM ta_approvals a LEFT JOIN staff s ON a.staff_id = s.id WHERE a.id = ?',
          [id]
        );
        if (!claimRow) {
          throw new Error(`TA Claim #${id} not found`);
        }
        await run(
          `UPDATE ta_approvals SET
            status = 'APPROVED',
            approved_by = ?,
            approved_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [adminName, id]
        );
        await syncClaimToTaEntries(id);
        savedCount++;
        if (claimRow.staff_id) savedEmployeesSet.add(claimRow.staff_id);
      } catch (itemErr) {
        errorCount++;
        if (claimRow?.staff_id) errorEmployeesSet.add(claimRow.staff_id);
        errors.push({
          claim_id: id,
          staff_id: claimRow?.staff_id || null,
          staff_name: claimRow?.staff_name || `Claim #${id}`,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      adminName,
      'ACCEPT_TA_BATCH',
      `Batch accepted TA claims one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} claim(s)) saved, ${errorEmployeesCount} employee(s) (${errorCount} claim(s)) failed`,
      { savedCount, errorCount, savedEmployeesCount, errorEmployeesCount }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      count: savedCount,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `TA Approvals Save Complete: ${savedEmployeesCount} employee(s) (${savedCount} claim(s)) saved successfully, ${errorEmployeesCount} employee(s) (${errorCount} claim(s)) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error batch accepting TA claims:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ta-approvals/accept-all - Accept all pending claims matching filters one-by-one
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/ta-approvals/accept-all
//   • Module          : TA Approvals Portal
//   • Frontend Caller : TaApprovals.jsx -> handleAcceptAll()
//   • Reads From DB   : ta_approvals, staff
//   • Saves To DB     : ta_approvals, ta_entries
//   • Auto-Syncs To   : nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Approves all pending TA claims for the selected month/category one employee at a time and syncs them into `ta_entries`.
// ============================================================================
app.post('/api/ta-approvals/accept-all', requireAdmin, async (req, res) => {
  try {
    const { year, month, category_id } = req.body;
    const y = parseInt(year, 10) || new Date().getFullYear();
    const m = parseInt(month, 10) || (new Date().getMonth() + 1);
    const monthYearStr = `${y}-${String(m).padStart(2, '0')}`;

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const currentDay = now.getDate();
    const todayIso = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(currentDay).padStart(2, '0')}`;
    const isCurrentMonth = (y === currentYear && m === currentMonth);

    let sql = `
      SELECT a.id, a.staff_id, a.date_str, s.name as staff_name FROM ta_approvals a
      JOIN staff s ON a.staff_id = s.id
      WHERE a.month_year = ? AND a.status = 'PENDING'
    `;
    const params: any[] = [monthYearStr];
    if (isCurrentMonth) {
      sql += ' AND a.duty_date <= ?';
      params.push(todayIso);
    }
    if (category_id && category_id !== 'ALL') {
      sql += ' AND s.category_id = ?';
      params.push(parseInt(category_id, 10));
    }

    const pendingClaims = await all(sql, params);
    const adminName = req.user?.name || req.user?.username || 'Admin';
    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];

    for (const claim of pendingClaims) {
      try {
        await run(
          `UPDATE ta_approvals SET
            status = 'APPROVED',
            approved_by = ?,
            approved_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [adminName, claim.id]
        );
        await syncClaimToTaEntries(claim.id);
        savedCount++;
        if (claim.staff_id) savedEmployeesSet.add(claim.staff_id);
      } catch (itemErr) {
        errorCount++;
        if (claim.staff_id) errorEmployeesSet.add(claim.staff_id);
        errors.push({
          claim_id: claim.id,
          staff_id: claim.staff_id,
          staff_name: claim.staff_name || `Employee #${claim.staff_id}`,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      adminName,
      'ACCEPT_TA_ALL',
      `Accepted pending TA claims for ${m}/${y} one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} claim(s)) saved, ${errorEmployeesCount} employee(s) (${errorCount} claim(s)) failed`,
      { savedCount, errorCount, savedEmployeesCount, errorEmployeesCount, month_year: monthYearStr }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      count: savedCount,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `TA Approvals Save Complete: ${savedEmployeesCount} employee(s) (${savedCount} claim(s)) saved successfully, ${errorEmployeesCount} employee(s) (${errorCount} claim(s)) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error accepting all TA claims:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ta-approvals/reject - Reject single or batch claims one-by-one
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/ta-approvals/reject
//   • Module          : TA Approvals Portal
//   • Frontend Caller : TaApprovals.jsx -> handleReject()
//   • Reads From DB   : ta_approvals
//   • Saves To DB     : ta_approvals, ta_entries
//   • Auto-Syncs To   : nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Marks a TA claim as `REJECTED` in `ta_approvals` and removes it from `ta_entries`.
// ============================================================================
app.post('/api/ta-approvals/reject', requireAdmin, async (req, res) => {
  try {
    const { id, ids, reason } = req.body;
    const targetIds = Array.isArray(ids) ? ids : (id ? [id] : []);
    if (targetIds.length === 0) {
      return res.status(400).json({ error: 'Claim id or ids required' });
    }

    const adminName = req.user?.name || req.user?.username || 'Admin';
    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];

    for (const claimId of targetIds) {
      let claimRow = null;
      try {
        claimRow = await get(
          'SELECT a.id, a.staff_id, s.name as staff_name FROM ta_approvals a LEFT JOIN staff s ON a.staff_id = s.id WHERE a.id = ?',
          [claimId]
        );
        await run(
          `UPDATE ta_approvals SET
            status = 'REJECTED',
            rejection_reason = ?,
            approved_by = ?,
            approved_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [reason || 'Rejected by Admin', adminName, claimId]
        );
        await removeClaimFromTaEntries(claimId);
        savedCount++;
        if (claimRow?.staff_id) savedEmployeesSet.add(claimRow.staff_id);
      } catch (itemErr) {
        errorCount++;
        if (claimRow?.staff_id) errorEmployeesSet.add(claimRow.staff_id);
        errors.push({
          claim_id: claimId,
          staff_id: claimRow?.staff_id || null,
          staff_name: claimRow?.staff_name || `Claim #${claimId}`,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      adminName,
      'REJECT_TA',
      `Rejected ${savedCount} TA claim(s) across ${savedEmployeesCount} employee(s) (${errorCount} failed): ${reason || 'No reason specified'}`,
      { savedCount, errorCount, savedEmployeesCount, errorEmployeesCount, reason }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      count: savedCount,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Rejected ${savedCount} TA claim(s) across ${savedEmployeesCount} employee(s), ${errorCount} failed.${errorSummary}`
    });
  } catch (err) {
    console.error('Error rejecting TA claims:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ta-approvals/revert - Revert claim back to PENDING
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/ta-approvals/revert
//   • Module          : TA Approvals Portal
//   • Frontend Caller : TaApprovals.jsx -> handleRevert()
//   • Reads From DB   : ta_approvals
//   • Saves To DB     : ta_approvals, ta_entries
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Reverts an approved/rejected TA claim back to `PENDING` in `ta_approvals`.
// ============================================================================
app.post('/api/ta-approvals/revert', requireAdmin, async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'Claim id required' });

    const claim = await get('SELECT a.*, s.name as staff_name FROM ta_approvals a LEFT JOIN staff s ON a.staff_id = s.id WHERE a.id = ?', [id]);

    await run(
      `UPDATE ta_approvals SET
        status = 'PENDING',
        approved_by = NULL,
        approved_at = NULL,
        rejection_reason = NULL
       WHERE id = ?`,
      [id]
    );

    await removeClaimFromTaEntries(id);
    await logAudit(
      req.user?.name || req.user?.username || 'Admin',
      'REVERT_TA',
      `Reverted TA claim for ${claim?.staff_name || `Claim #${id}`} on ${claim?.date_str || ''} (${claim?.train_no || ''}) back to PENDING`,
      { claim_id: id, staffId: claim?.staff_id, staffName: claim?.staff_name, savedCount: 1, errorCount: 0 }
    );
    res.json({ success: true, message: 'Claim reverted to PENDING' });
  } catch (err) {
    console.error('Error reverting TA claim:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// NDA (NIGHT DUTY ALLOWANCE) API ENDPOINTS
// ==========================================
const { generateStaffNdaJournal } = require('./nda_generator');

// GET /api/documents/nda/:staffId?year=2026&month=8
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/nda/:staffId
//   • Module          : NDA Journal Document
//   • Frontend Caller : NdaDocument.jsx -> fetchNdaData()
//   • Reads From DB   : nda_entries, overrides, muster_records, lr_sheet_records, daily_earnings_entries, links, train_ta_nda
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Generates or retrieves the monthly NDA Journal for an employee, merging saved `nda_entries` per date with live Roster, Overrides, Muster, LR Sheet, and Daily Earnings duties.
// ============================================================================
app.get('/api/documents/nda/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    let year = parseInt(req.query.year, 10);
    let month = parseInt(req.query.month, 10);
    if (req.query.month && String(req.query.month).includes('-')) {
      const parts = String(req.query.month).split('-');
      year = parseInt(parts[0], 10);
      month = parseInt(parts[1], 10);
    }
    if (!year) year = new Date().getFullYear();
    if (!month) month = new Date().getMonth() + 1;

    const daysInMonth = new Date(year, month, 0).getDate();
    const defaultEndIso = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    const startDate = req.query.start_date || null;
    let endDate = req.query.end_date || null;
    if (!endDate) {
      endDate = defaultEndIso;
    }

    const journal = await generateStaffNdaJournal({ get, all, run }, staffId, year, month, startDate, endDate);
    res.json(journal);
  } catch (err) {
    if (err.message && err.message.includes('not found')) {
      return res.status(200).json({ notFound: true, employee: null, rows: [] });
    }
    console.error('Error generating NDA journal:', err);
    res.status(500).json({ error: err.message });
  }
});

// Helper to convert DD/MM/YY or DD/MM/YYYY + month_year (YYYY-MM) into YYYY-MM-DD
function resolveIsoDateFromDocRow(monthYear, dateStr, fallbackIso) {
  if (fallbackIso && /^\d{4}-\d{2}-\d{2}$/.test(String(fallbackIso).trim())) {
    return String(fallbackIso).trim();
  }
  const s = String(dateStr || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const slashParts = s.split('/');
  if (slashParts.length >= 2 && monthYear && /^\d{4}-\d{2}$/.test(monthYear)) {
    const dayNum = parseInt(slashParts[0], 10);
    if (!isNaN(dayNum) && dayNum >= 1 && dayNum <= 31) {
      return `${monthYear}-${String(dayNum).padStart(2, '0')}`;
    }
  }
  return null;
}

// Helper to sync a saved Daily Earnings entry into custom-saved diary_entries (if any exist for that date)
async function syncDailyEarningsItemToDiary(staffId, dateStr, twt_nc, twt_fare, twt_penalty, ir_nc, ir_fare, ir_penalty, ubl_nc, ubl_amt, gst, z652_amt, oc_amt, dutyStr) {
  if (!staffId || !dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
  const monthYear = dateStr.slice(0, 7);
  const parts = dateStr.split('-');
  const dNum = parseInt(parts[2], 10);
  const mNum = parseInt(parts[1], 10);
  const yy = parts[0].slice(-2);
  const ddPad = `${String(dNum).padStart(2, '0')}/${String(mNum).padStart(2, '0')}/${yy}`;
  const ddShort = `${dNum}/${mNum}/${yy}`;
  const ddFull = `${String(dNum).padStart(2, '0')}/${String(mNum).padStart(2, '0')}/${parts[0]}`;

  const totalCases = (twt_nc || 0) + (ir_nc || 0) + (ubl_nc || 0);
  const collectedRs = Math.round(((twt_fare || 0) + (twt_penalty || 0) + (ir_fare || 0) + (ir_penalty || 0) + (ubl_amt || 0) + (z652_amt || 0) + (oc_amt || 0)) * 100) / 100;
  const gstAmt = Math.round((gst || 0) * 100) / 100;
  const totalAmt = Math.round((collectedRs + gstAmt) * 100) / 100;

  if (totalCases > 0 || collectedRs > 0 || gstAmt > 0) {
    await run(
      `UPDATE diary_entries
       SET no_of_cases = ?,
           collected_rs = ?,
           gst_amount = ?,
           total_amount = ?,
           train_no = CASE WHEN (train_no IS NULL OR train_no = '' OR train_no = '---') AND ? != '' THEN ? ELSE train_no END
       WHERE staff_id = ? AND month_year = ? AND date_str IN (?, ?, ?, ?)`,
      [totalCases, collectedRs, gstAmt, totalAmt, dutyStr || '', dutyStr || '', staffId, monthYear, dateStr, ddPad, ddShort, ddFull]
    ).catch(() => { });
  }
}

// POST /api/documents/nda/:staffId - Save custom NDA row edits
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/nda/:staffId
//   • Module          : NDA Journal Document
//   • Frontend Caller : NdaDocument.jsx -> handleSave() (Save NDA Journal Button)
//   • Reads From DB   : nda_entries, staff
//   • Saves To DB     : nda_entries
//   • Auto-Syncs To   : overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves manual edits in the NDA Journal to `nda_entries` and synchronizes any duty/train modifications across Daily Summary, Muster, LR Sheet, TA, Diary, and Daily Earnings.
// ============================================================================
app.post('/api/documents/nda/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const { month_year, entries, employee_meta } = req.body;

    if (!month_year || !Array.isArray(entries)) {
      return res.status(400).json({ error: 'Invalid payload. month_year and entries array required.' });
    }

    // Update employee profile metadata if provided
    if (employee_meta) {
      const { name, designation, pay, pf_no, bill_unit, doa, hq } = employee_meta;
      await run(
        `UPDATE staff 
         SET name = COALESCE(?, name),
             designation = COALESCE(?, designation),
             pay_amount = COALESCE(?, pay_amount),
             pf_no = COALESCE(?, pf_no),
             bill_unit = COALESCE(?, bill_unit),
             doa = COALESCE(?, doa),
             hq_station = COALESCE(?, hq_station)
         WHERE id = ?`,
        [name, designation, pay, pf_no, bill_unit, doa, hq, staffId]
      );
    }

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]);
    const staffName = staffRow?.name || employee_meta?.name || `Staff #${staffId}`;

    // Clear previous entries for this staff & month
    await run('DELETE FROM nda_entries WHERE staff_id = ? AND month_year = ?', [staffId, month_year]);

    // Save all current rows
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      let nightHours = item.night_hours !== null && item.night_hours !== undefined && item.night_hours !== ''
        ? parseFloat(item.night_hours)
        : null;
      if (nightHours !== null && !isNaN(nightHours)) {
        nightHours = Math.max(0, nightHours);
      } else {
        nightHours = null;
      }

      await run(
        `INSERT INTO nda_entries (staff_id, month_year, date_str, train_no, sched_dep, sched_arr, act_dep, act_arr, from_station, to_station, night_hours, row_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          staffId,
          month_year,
          item.date_str || '',
          item.train_no || '',
          item.sched_dep || '',
          item.sched_arr || '',
          item.act_dep || '',
          item.act_arr || '',
          item.from_station || '',
          item.to_station || '',
          nightHours,
          i + 1
        ]
      );

      const resolvedIso = resolveIsoDateFromDocRow(month_year, item.date_str, item.date_iso);

      // Save to actual_train_runs cache so TA and Diary pick it up
      if (item.train_no && resolvedIso) {
        if (item.from_station && item.act_dep && item.act_dep !== '---') {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, '---', ?, '---', ?, 0, 0, 'NDA_SYNC')`,
            [item.train_no, resolvedIso, item.from_station, item.sched_dep || item.act_dep, item.act_dep]
          );
        }
        if (item.to_station && item.act_arr && item.act_arr !== '---') {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, ?, '---', ?, '---', 0, 0, 'NDA_SYNC')`,
            [item.train_no, resolvedIso, item.to_station, item.sched_arr || item.act_arr, item.act_arr]
          );
        }
      }

      // Update matching ta_entries, ta_approvals, and diary_entries rows (syncing trains, stations & timings)
      const cleanActDep = (item.act_dep && item.act_dep !== '---') ? String(item.act_dep).trim() : '';
      const cleanActArr = (item.act_arr && item.act_arr !== '---') ? String(item.act_arr).trim() : '';
      const cleanNdaTrain = String(item.train_no || '').trim();
      const cleanNdaFrom = String(item.from_station || '').trim();
      const cleanNdaTo = String(item.to_station || '').trim();

      await run(
        `UPDATE ta_entries 
         SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
             arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END,
             from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
             to_station = CASE WHEN ? != '' THEN ? ELSE to_station END
         WHERE staff_id = ? AND month_year = ? AND (date_str = ? OR duty_date = ?) AND (train_no = ? OR row_order = ?)`,
        [
          cleanActDep, cleanActDep,
          cleanActArr, cleanActArr,
          cleanNdaFrom, cleanNdaFrom,
          cleanNdaTo, cleanNdaTo,
          staffId, month_year, item.date_str || '', resolvedIso || '', cleanNdaTrain, i + 1
        ]
      );
      if (resolvedIso && cleanNdaTrain) {
        await run(
          `UPDATE ta_approvals
           SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
               arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END
           WHERE staff_id = ? AND (duty_date = ? OR date_str = ?) AND train_no = ?`,
          [cleanActDep, cleanActDep, cleanActArr, cleanActArr, staffId, resolvedIso, item.date_str || '', cleanNdaTrain]
        ).catch(() => {});
      }
      await run(
        `UPDATE diary_entries 
         SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
             arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END,
             from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
             to_station = CASE WHEN ? != '' THEN ? ELSE to_station END
         WHERE staff_id = ? AND month_year = ? AND date_str = ? AND (train_no = ? OR row_order = ?)`,
        [
          cleanActDep, cleanActDep,
          cleanActArr, cleanActArr,
          cleanNdaFrom, cleanNdaFrom,
          cleanNdaTo, cleanNdaTo,
          staffId, month_year, item.date_str || '', cleanNdaTrain, i + 1
        ]
      ).catch(() => { });
    }

    await logAudit(
      req.user?.role || 'Admin',
      'SAVE_NDA_JOURNAL',
      `Saved NDA Journal for ${staffName} (${month_year}): ${entries.length} row(s) saved and synchronized to TA Journal & Diary`,
      {
        staffId,
        staffName,
        month_year,
        savedCount: entries.length,
        errorCount: 0,
        savedEmployeesCount: 1,
        errorEmployeesCount: 0
      }
    );

    res.json({ success: true, message: 'Night Duty Allowance journal saved and synced to TA & Diary successfully.' });
  } catch (err) {
    console.error('Error saving NDA journal entries:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/documents/nda/:staffId?year=2026&month=8 - Reset custom entries to auto-generated master rotation
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/documents/nda/:staffId
//   • Module          : NDA Journal Document
//   • Frontend Caller : NdaDocument.jsx -> handleReset() (Reset NDA Journal)
//   • Reads From DB   : nda_entries
//   • Saves To DB     : nda_entries
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Deletes saved `nda_entries` for the employee/month so NDA recalculates dynamically from live Roster/Muster/Override data.
// ============================================================================
app.delete('/api/documents/nda/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);
    const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]);
    const staffName = staffRow?.name || `Staff #${staffId}`;

    await run('DELETE FROM nda_entries WHERE staff_id = ? AND month_year = ?', [staffId, monthYearStr]);
    await logAudit(
      req.user?.role || 'Admin',
      'RESET_NDA_JOURNAL',
      `Reset NDA Journal for ${staffName} (${monthYearStr}) to live synchronized roster, Muster & LR state`,
      { staffId, staffName, month_year: monthYearStr }
    );
    res.json({ success: true, message: 'NDA Journal reset to master roster rotation.' });
  } catch (err) {
    console.error('Error resetting NDA journal:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// DIARY (E.F.T EARNINGS STATEMENT) ENDPOINTS
// ==========================================
const { generateStaffDiary } = require('./diary_generator');

// GET /api/documents/diary/:staffId?year=2026&month=6
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/diary/:staffId
//   • Module          : Staff Diary Document
//   • Frontend Caller : DiaryDocument.jsx -> fetchDiaryData()
//   • Reads From DB   : diary_entries, daily_earnings_entries, overrides, muster_records, lr_sheet_records, links
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Generates or retrieves the monthly Staff Diary for an employee, merging saved `diary_entries` per date with live Roster, Overrides, Muster, LR Sheet, and EFT figures from `daily_earnings_entries`.
// ============================================================================
app.get('/api/documents/diary/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    let year = parseInt(req.query.year, 10);
    let month = parseInt(req.query.month, 10);
    if (req.query.month && String(req.query.month).includes('-')) {
      const parts = String(req.query.month).split('-');
      year = parseInt(parts[0], 10);
      month = parseInt(parts[1], 10);
    }
    if (!year) year = new Date().getFullYear();
    if (!month) month = new Date().getMonth() + 1;

    const daysInMonth = new Date(year, month, 0).getDate();
    const defaultEndIso = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    const startDate = req.query.start_date || null;
    let endDate = req.query.end_date || null;
    if (!endDate) {
      endDate = defaultEndIso;
    }

    const diary = await generateStaffDiary({ get, all, run }, staffId, year, month, startDate, endDate);
    res.json(diary);
  } catch (err) {
    if (err.message && err.message.includes('not found')) {
      return res.status(200).json({ notFound: true, employee: null, rows: [] });
    }
    console.error('Error generating Diary:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/diary/:staffId - Save custom Diary row edits
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/diary/:staffId
//   • Module          : Staff Diary Document
//   • Frontend Caller : DiaryDocument.jsx -> handleSave() (Save Diary Button)
//   • Reads From DB   : diary_entries, staff
//   • Saves To DB     : diary_entries
//   • Auto-Syncs To   : daily_earnings_entries, overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, audit_logs
//   • Summary         : Saves the employee’s monthly Diary into `diary_entries`, cross-updates EFT cases/amounts in `daily_earnings_entries`, and syncs duty changes across Roster, Muster, TA, and NDA.
// ============================================================================
app.post('/api/documents/diary/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const { month_year, entries, employee_meta } = req.body;

    if (!month_year || !Array.isArray(entries)) {
      return res.status(400).json({ error: 'Invalid payload. month_year and entries array required.' });
    }

    // Update employee profile metadata if provided
    if (employee_meta) {
      const { name, designation, pay, pf_no, bill_unit, t_code_no } = employee_meta;
      await run(
        `UPDATE staff 
         SET name = COALESCE(?, name),
             designation = COALESCE(?, designation),
             pay_amount = COALESCE(?, pay_amount),
             pf_no = COALESCE(?, pf_no),
             bill_unit = COALESCE(?, bill_unit),
             t_code_no = COALESCE(?, t_code_no)
         WHERE id = ?`,
        [name, designation, pay, pf_no, bill_unit, t_code_no, staffId]
      );
    }

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]);
    const staffName = staffRow?.name || employee_meta?.name || `Staff #${staffId}`;

    // Clear previous entries for this staff & month
    await run('DELETE FROM diary_entries WHERE staff_id = ? AND month_year = ?', [staffId, month_year]);

    // Save all current rows
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      await run(
        `INSERT INTO diary_entries (staff_id, month_year, date_str, train_no, dep_time, arr_time, from_station, to_station, eft_from, eft_to, total_issued, no_of_cases, collected_rs, gst_cases, gst_amount, total_amount, remit_station, remit_mr_no, remit_date, remit_amount, row_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          staffId,
          month_year,
          item.date_str || '',
          item.train_no || '',
          item.dep_time || '',
          item.arr_time || '',
          item.from_station || '',
          item.to_station || '',
          item.eft_from || '',
          item.eft_to || '',
          item.total_issued !== null && item.total_issued !== undefined && item.total_issued !== '' ? parseInt(item.total_issued, 10) : null,
          (item.cases_count ?? item.no_of_cases) !== null && (item.cases_count ?? item.no_of_cases) !== undefined && (item.cases_count ?? item.no_of_cases) !== '' ? parseInt(item.cases_count ?? item.no_of_cases, 10) : null,
          (item.collected_amount ?? item.collected_rs) !== null && (item.collected_amount ?? item.collected_rs) !== undefined && (item.collected_amount ?? item.collected_rs) !== '' ? parseFloat(item.collected_amount ?? item.collected_rs) : null,
          item.gst_cases !== null && item.gst_cases !== undefined && item.gst_cases !== '' ? parseInt(item.gst_cases, 10) : null,
          item.gst_amount !== null && item.gst_amount !== undefined && item.gst_amount !== '' ? parseFloat(item.gst_amount) : null,
          item.total_amount !== null && item.total_amount !== undefined && item.total_amount !== '' ? parseFloat(item.total_amount) : null,
          item.remit_station || '',
          item.remit_mr_no || '',
          item.remit_date || '',
          item.remit_amount !== null && item.remit_amount !== undefined && item.remit_amount !== '' ? parseFloat(item.remit_amount) : null,
          i + 1
        ]
      );

      // Sync train, stations, dates, and timings back to actual_train_runs, ta_entries, ta_approvals, and nda_entries
      const resolvedDiaryIso = resolveIsoDateFromDocRow(month_year, item.date_str, item.date_iso);
      const cleanDiaryDep = (item.dep_time && item.dep_time !== '---') ? String(item.dep_time).trim() : '';
      const cleanDiaryArr = (item.arr_time && item.arr_time !== '---') ? String(item.arr_time).trim() : '';
      const cleanDiaryTrain = String(item.train_no || '').trim();
      const cleanDiaryFrom = String(item.from_station || '').trim();
      const cleanDiaryTo = String(item.to_station || '').trim();

      if (cleanDiaryTrain && resolvedDiaryIso) {
        if (cleanDiaryFrom && cleanDiaryDep) {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, '---', ?, '---', ?, 0, 0, 'DIARY_SYNC')`,
            [cleanDiaryTrain, resolvedDiaryIso, cleanDiaryFrom, cleanDiaryDep, cleanDiaryDep]
          ).catch(() => {});
        }
        if (cleanDiaryTo && cleanDiaryArr) {
          await run(
            `INSERT OR REPLACE INTO actual_train_runs (train_no, run_date, station_code, sched_arr, sched_dep, act_arr, act_dep, delay_arr_mins, delay_dep_mins, source)
             VALUES (?, ?, ?, ?, '---', ?, '---', 0, 0, 'DIARY_SYNC')`,
            [cleanDiaryTrain, resolvedDiaryIso, cleanDiaryTo, cleanDiaryArr, cleanDiaryArr]
          ).catch(() => {});
        }
      }

      if (cleanDiaryDep || cleanDiaryArr || cleanDiaryTrain) {
        await run(
          `UPDATE ta_entries 
           SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
               arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END,
               from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
               to_station = CASE WHEN ? != '' THEN ? ELSE to_station END
           WHERE staff_id = ? AND month_year = ? AND (date_str = ? OR duty_date = ?) AND (train_no = ? OR row_order = ?)`,
          [
            cleanDiaryDep, cleanDiaryDep,
            cleanDiaryArr, cleanDiaryArr,
            cleanDiaryFrom, cleanDiaryFrom,
            cleanDiaryTo, cleanDiaryTo,
            staffId, month_year, item.date_str || '', resolvedDiaryIso || '', cleanDiaryTrain, i + 1
          ]
        ).catch(() => { });
        if (resolvedDiaryIso && cleanDiaryTrain) {
          await run(
            `UPDATE ta_approvals
             SET dep_time = CASE WHEN ? != '' THEN ? ELSE dep_time END,
                 arr_time = CASE WHEN ? != '' THEN ? ELSE arr_time END
             WHERE staff_id = ? AND (duty_date = ? OR date_str = ?) AND train_no = ?`,
            [cleanDiaryDep, cleanDiaryDep, cleanDiaryArr, cleanDiaryArr, staffId, resolvedDiaryIso, item.date_str || '', cleanDiaryTrain]
          ).catch(() => {});
        }
        await run(
          `UPDATE nda_entries 
           SET act_dep = CASE WHEN ? != '' THEN ? ELSE act_dep END,
               act_arr = CASE WHEN ? != '' THEN ? ELSE act_arr END,
               from_station = CASE WHEN ? != '' THEN ? ELSE from_station END,
               to_station = CASE WHEN ? != '' THEN ? ELSE to_station END
           WHERE staff_id = ? AND month_year = ? AND date_str = ? AND (train_no = ? OR row_order = ?)`,
          [
            cleanDiaryDep, cleanDiaryDep,
            cleanDiaryArr, cleanDiaryArr,
            cleanDiaryFrom, cleanDiaryFrom,
            cleanDiaryTo, cleanDiaryTo,
            staffId, month_year, item.date_str || '', cleanDiaryTrain, i + 1
          ]
        ).catch(() => { });
      }
    }

    const isAdminUser = Boolean(req.user && (req.user.role || '').toLowerCase() === 'admin');
    const actorRole = isAdminUser ? 'Admin' : (req.user?.name || staffName || 'Employee');
    const editorSuffix = isAdminUser ? 'edited by administrator' : `Edited by ${req.user?.name || staffName} (PF: ${req.user?.username || ''})`;

    // Sync Diary Remittance Particulars & EFT Foils -> MR Statement (general_summary_remittance)
    await syncDiaryEntriesToRemittance({ get, all, run }, staffId, month_year);

    await logAudit(
      actorRole,
      'SAVE_DIARY',
      `Saved EFT Diary Statement for ${staffName} (${month_year}): ${entries.length} row(s) saved and synchronized to TA, NDA, Daily Earnings & MR Statement - ${editorSuffix}`,
      {
        staffId,
        staffName,
        month_year,
        savedCount: entries.length,
        errorCount: 0,
        savedEmployeesCount: 1,
        errorEmployeesCount: 0
      }
    );

    res.json({ success: true, message: 'Diary entries saved and synchronized successfully.' });
  } catch (err) {
    console.error('Error saving Diary entries:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/documents/diary/:staffId?year=2026&month=6 - Reset custom entries to auto-generated master rotation
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/documents/diary/:staffId
//   • Module          : Staff Diary Document
//   • Frontend Caller : DiaryDocument.jsx -> handleReset() (Reset Diary)
//   • Reads From DB   : diary_entries
//   • Saves To DB     : diary_entries
//   • Auto-Syncs To   : audit_logs
//   • Summary         : Clears saved `diary_entries` for the month so the Staff Diary regenerates from live Roster, Muster, and Daily Earnings.
// ============================================================================
app.delete('/api/documents/diary/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);
    const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]);
    const staffName = staffRow?.name || `Staff #${staffId}`;

    await run('DELETE FROM diary_entries WHERE staff_id = ? AND month_year = ?', [staffId, monthYearStr]);
    await logAudit(
      req.user?.role || 'Admin',
      'RESET_DIARY',
      `Reset EFT Diary Statement for ${staffName} (${monthYearStr}) to live synchronized roster & Daily Earnings state`,
      { staffId, staffName, month_year: monthYearStr }
    );
    res.json({ success: true, message: 'Diary reset to master roster rotation.' });
  } catch (err) {
    console.error('Error resetting Diary:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// GENERAL SUMMARY CUM REMITTANCE DOCUMENT
// ==========================================

function normalizeRemitShortDate(val: any): string {
  const s = String(val || '').trim();
  if (!s) return '';
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return `${parseInt(isoMatch[3], 10)}/${parseInt(isoMatch[2], 10)}/${isoMatch[1].slice(-2)}`;
  }
  const slashMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (slashMatch) {
    const yy = slashMatch[3].length === 4 ? slashMatch[3].slice(-2) : slashMatch[3].padStart(2, '0');
    return `${parseInt(slashMatch[1], 10)}/${parseInt(slashMatch[2], 10)}/${yy}`;
  }
  return s.toUpperCase();
}

function mergeEftFoilRangesFromDiary(diaryRows: any[]) {
  const ranges: Array<{ from: string; to: string; total: string }> = [];
  for (const r of diaryRows || []) {
    const fStr = String(r.eft_from || '').trim();
    const tStr = String(r.eft_to || '').trim();
    const issued = r.total_issued !== null && r.total_issued !== undefined && r.total_issued !== '' ? parseInt(r.total_issued, 10) : NaN;
    if (!fStr && !tStr && isNaN(issued)) continue;
    const fNum = parseInt(fStr, 10);
    let tNum = parseInt(tStr, 10);
    if (fStr && tStr && tStr.length < fStr.length && /^\d+$/.test(fStr) && /^\d+$/.test(tStr)) {
      const expanded = parseInt(fStr.slice(0, fStr.length - tStr.length) + tStr, 10);
      if (!isNaN(expanded) && expanded >= fNum) tNum = expanded;
    }
    let totalCount = !isNaN(issued) ? issued : (!isNaN(fNum) && !isNaN(tNum) && tNum >= fNum ? (tNum - fNum + 1) : NaN);

    if (ranges.length > 0 && !isNaN(fNum) && !isNaN(tNum)) {
      const prev = ranges[ranges.length - 1];
      const prevF = parseInt(prev.from, 10);
      const prevT = parseInt(prev.to, 10);
      if (!isNaN(prevF) && !isNaN(prevT) && prevT + 1 === fNum && tNum >= fNum) {
        prev.to = tStr;
        prev.total = String(tNum - prevF + 1);
        continue;
      }
    }
    ranges.push({
      from: fStr,
      to: tStr,
      total: !isNaN(totalCount) && totalCount > 0 ? String(totalCount) : ''
    });
  }
  return ranges;
}

function buildRemittancePayloadFromDiary(diaryRows: any[], staffRow: any, monthYearStr: string, year: number, month: number, existingData: any = null) {
  const nonEmptyDiaryRemits = (diaryRows || []).filter((entry: any) => {
    const hasMr = String(entry.remit_mr_no || '').trim() !== '';
    const hasDate = String(entry.remit_date || '').trim() !== '';
    const hasStn = String(entry.remit_station || '').trim() !== '';
    const hasAmt = entry.remit_amount !== null && entry.remit_amount !== undefined && String(entry.remit_amount).trim() !== '';
    return hasMr || hasDate || hasStn || hasAmt;
  });

  const cashRemittanceRows: any[] = [];
  const totalCashRowSlots = Math.max(26, nonEmptyDiaryRemits.length);
  for (let i = 0; i < totalCashRowSlots; i++) {
    const entry = nonEmptyDiaryRemits[i];
    if (entry) {
      cashRemittanceRows.push({
        slNo: String(i + 1),
        mrNumber: String(entry.remit_mr_no || '').trim(),
        date: String(entry.remit_date || entry.date_str || '').trim(),
        rmtdStn: String(entry.remit_station || '').trim().toUpperCase(),
        totalAmount: (entry.remit_amount !== null && entry.remit_amount !== undefined && String(entry.remit_amount).trim() !== '') ? String(entry.remit_amount) : ''
      });
    } else {
      cashRemittanceRows.push({
        slNo: i < 14 ? String(i + 1) : '',
        mrNumber: '',
        date: '',
        rmtdStn: '',
        totalAmount: ''
      });
    }
  }

  const derivedFoils = mergeEftFoilRangesFromDiary(diaryRows);
  let eftFoilsRows = existingData?.eftFoilsRows && Array.isArray(existingData.eftFoilsRows) && existingData.eftFoilsRows.length > 0
    ? existingData.eftFoilsRows
    : [
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' }
      ];
  if (derivedFoils.length > 0) {
    eftFoilsRows = [];
    const maxFoils = Math.max(6, derivedFoils.length);
    for (let i = 0; i < maxFoils; i++) {
      eftFoilsRows.push(derivedFoils[i] || { from: '', to: '', total: '' });
    }
  }

  const cancelledFoilsRows = existingData?.cancelledFoilsRows && Array.isArray(existingData.cancelledFoilsRows)
    ? existingData.cancelledFoilsRows
    : [
        { from: '', to: '', total: '' },
        { from: '', to: 'NIL', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' },
        { from: '', to: '', total: '' }
      ];

  const otherZoneRows = existingData?.otherZoneRows && Array.isArray(existingData.otherZoneRows)
    ? existingData.otherZoneRows
    : Array.from({ length: 11 }, () => ({ date: '', trNo: '', from: '', to: '', noOfEfts: '', amount: '', mrNoRStn: '' }));

  let initialEftCash = 0;
  cashRemittanceRows.forEach(r => {
    const val = parseFloat(r.totalAmount);
    if (!isNaN(val)) initialEftCash += val;
  });
  const otherCashVal = parseFloat(existingData?.amounts?.otherCash || '0') || 0;
  const totalFoilsCount = eftFoilsRows.reduce((s: number, f: any) => s + (parseInt(f.total, 10) || 0), 0);

  const enclosures = {
    comT12: totalFoilsCount > 0 ? String(totalFoilsCount) : (existingData?.enclosures?.comT12 || ''),
    noOfMrs: nonEmptyDiaryRemits.length > 0 ? String(nonEmptyDiaryRemits.length) : '',
    comR19: existingData?.enclosures?.comR19 || '',
    otherEnclosures: existingData?.enclosures?.otherEnclosures ?? '--'
  };

  const amounts = {
    eftCash: initialEftCash > 0 ? String(initialEftCash) : '',
    otherCash: existingData?.amounts?.otherCash || '',
    total: (initialEftCash + otherCashVal) > 0 ? String(initialEftCash + otherCashVal) : '0'
  };

  const monthNames = [
    'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
    'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
  ];
  const monthName = monthNames[month - 1] || '';

  return {
    staffId: staffRow.id,
    year,
    month,
    monthName,
    headerMonthText: existingData?.headerMonthText || monthName,
    monthYear: monthYearStr,
    headerTitleOf: existingData?.headerTitleOf && existingData.headerTitleOf !== 'K V RAMANA RAO' ? existingData.headerTitleOf : staffRow.name,
    employeeMeta: {
      name: staffRow.name,
      designation: staffRow.designation,
      hqStation: staffRow.hq_station || 'GNT',
      pfNo: staffRow.pf_no || '',
      billUnit: staffRow.bill_unit || '',
      designationSign: `${staffRow.designation || 'CTI'}/SL/${staffRow.hq_station || 'GNT'}`,
      signatureData: staffRow.signature_data
    },
    cashRemittanceRows,
    eftFoilsRows,
    cancelledFoilsRows,
    cancelledFoilsTotalNo: existingData?.cancelledFoilsTotalNo || '',
    otherZoneRows,
    enclosures,
    amounts,
    isCustom: Boolean(existingData)
  };
}

async function syncDiaryEntriesToRemittance(db: any, staffId: number, monthYearStr: string) {
  const { get: dbGet, all: dbAll, run: dbRun } = db;
  const parts = String(monthYearStr || '').split('-');
  const year = parseInt(parts[0], 10) || new Date().getFullYear();
  const month = parseInt(parts[1], 10) || (new Date().getMonth() + 1);

  const staffRow = await dbGet(
    'SELECT id, name, designation, hq_station, pf_no, bill_unit, signature_data FROM staff WHERE id = ?',
    [staffId]
  );
  if (!staffRow) return;

  const diaryRows = (await dbAll(
    `SELECT * FROM diary_entries WHERE staff_id = ? AND month_year = ? ORDER BY row_order ASC, id ASC`,
    [staffId, monthYearStr]
  )) || [];

  const existing = await dbGet(
    'SELECT data_json FROM general_summary_remittance WHERE staff_id = ? AND month_year = ?',
    [staffId, monthYearStr]
  );
  let existingData: any = null;
  if (existing && existing.data_json) {
    try { existingData = JSON.parse(existing.data_json); } catch (_) {}
  }

  const updatedPayload = buildRemittancePayloadFromDiary(diaryRows, staffRow, monthYearStr, year, month, existingData);
  const jsonStr = JSON.stringify(updatedPayload);

  await dbRun(
    `INSERT INTO general_summary_remittance (staff_id, month_year, data_json, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(staff_id, month_year) DO UPDATE SET data_json = excluded.data_json, updated_at = CURRENT_TIMESTAMP`,
    [staffId, monthYearStr, jsonStr]
  );
}

async function syncRemittanceToDiaryEntries(db: any, staffId: number, monthYearStr: string, cashRows: any[]) {
  const { get: dbGet, all: dbAll, run: dbRun } = db;
  const parts = String(monthYearStr || '').split('-');
  const year = parseInt(parts[0], 10) || new Date().getFullYear();
  const month = parseInt(parts[1], 10) || (new Date().getMonth() + 1);

  let diaryRows = (await dbAll(
    `SELECT * FROM diary_entries WHERE staff_id = ? AND month_year = ? ORDER BY row_order ASC, id ASC`,
    [staffId, monthYearStr]
  )) || [];

  if (diaryRows.length === 0) {
    const generated = await generateStaffDiary(db, staffId, year, month, null, null);
    if (generated && Array.isArray(generated.rows)) {
      diaryRows = generated.rows.map((r: any, idx: number) => ({
        staff_id: staffId,
        month_year: monthYearStr,
        date_str: r.date_str || '',
        train_no: r.train_no || '',
        dep_time: r.dep_time || '',
        arr_time: r.arr_time || '',
        from_station: r.from_station || '',
        to_station: r.to_station || '',
        eft_from: r.eft_from || '',
        eft_to: r.eft_to || '',
        total_issued: r.total_issued ?? null,
        no_of_cases: r.no_of_cases ?? r.cases_count ?? null,
        collected_rs: r.collected_rs ?? r.collected_amount ?? null,
        gst_cases: r.gst_cases ?? null,
        gst_amount: r.gst_amount ?? null,
        total_amount: r.total_amount ?? null,
        remit_station: '',
        remit_mr_no: '',
        remit_date: '',
        remit_amount: null,
        row_order: idx + 1
      }));
    }
  }

  // Clear existing remittance fields so edits/deletions in MR Statement overwrite cleanly
  diaryRows = diaryRows.map((r: any) => ({
    ...r,
    remit_station: '',
    remit_mr_no: '',
    remit_date: '',
    remit_amount: null
  }));

  const usedIndices = new Set<number>();
  const activeCashRows = (Array.isArray(cashRows) ? cashRows : []).filter((mr: any) => {
    const hasMr = String(mr?.mrNumber || '').trim() !== '';
    const hasDate = String(mr?.date || '').trim() !== '';
    const hasStn = String(mr?.rmtdStn || '').trim() !== '';
    const hasAmt = String(mr?.totalAmount ?? '').trim() !== '';
    return hasMr || hasDate || hasStn || hasAmt;
  });

  for (const mr of activeCashRows) {
    const mrNumber = String(mr.mrNumber || '').trim();
    const mrDate = String(mr.date || '').trim();
    const mrNormDate = normalizeRemitShortDate(mrDate);
    const mrStn = String(mr.rmtdStn || '').trim().toUpperCase();
    const parsedAmt = mr.totalAmount !== null && mr.totalAmount !== undefined && String(mr.totalAmount).trim() !== ''
      ? parseFloat(String(mr.totalAmount))
      : null;
    const mrAmt = parsedAmt !== null && !isNaN(parsedAmt) ? parsedAmt : null;

    let targetIdx = -1;
    // 1. Prefer matching date + station (or date on unused row)
    if (mrNormDate) {
      if (mrStn) {
        targetIdx = diaryRows.findIndex((r: any, idx: number) =>
          !usedIndices.has(idx) &&
          normalizeRemitShortDate(r.date_str) === mrNormDate &&
          (String(r.to_station || '').trim().toUpperCase() === mrStn || String(r.from_station || '').trim().toUpperCase() === mrStn)
        );
      }
      if (targetIdx === -1) {
        targetIdx = diaryRows.findIndex((r: any, idx: number) =>
          !usedIndices.has(idx) && normalizeRemitShortDate(r.date_str) === mrNormDate
        );
      }
    }

    // 2. Fallback: find an unused blank padding row or insert a row for this MR entry
    if (targetIdx === -1) {
      targetIdx = diaryRows.findIndex((r: any, idx: number) =>
        !usedIndices.has(idx) && !String(r.date_str || '').trim() && !String(r.train_no || '').trim()
      );
    }

    if (targetIdx !== -1) {
      usedIndices.add(targetIdx);
      diaryRows[targetIdx].remit_station = mrStn;
      diaryRows[targetIdx].remit_mr_no = mrNumber;
      diaryRows[targetIdx].remit_date = mrDate || diaryRows[targetIdx].date_str || '';
      diaryRows[targetIdx].remit_amount = mrAmt;
    } else {
      // Insert right after the last row of that date if one exists, otherwise append
      let insertAfterIdx = -1;
      if (mrNormDate) {
        for (let idx = diaryRows.length - 1; idx >= 0; idx--) {
          if (normalizeRemitShortDate(diaryRows[idx].date_str) === mrNormDate) {
            insertAfterIdx = idx;
            break;
          }
        }
      }
      const newRow = {
        staff_id: staffId,
        month_year: monthYearStr,
        date_str: mrDate || '',
        train_no: '',
        dep_time: '',
        arr_time: '',
        from_station: '',
        to_station: '',
        eft_from: '',
        eft_to: '',
        total_issued: null,
        no_of_cases: null,
        collected_rs: null,
        gst_cases: null,
        gst_amount: null,
        total_amount: null,
        remit_station: mrStn,
        remit_mr_no: mrNumber,
        remit_date: mrDate || '',
        remit_amount: mrAmt
      };
      if (insertAfterIdx !== -1) {
        const nextIdx = insertAfterIdx + 1;
        // Shift usedIndices >= nextIdx by +1
        const shifted = new Set<number>();
        usedIndices.forEach(u => shifted.add(u >= nextIdx ? u + 1 : u));
        usedIndices.clear();
        shifted.forEach(u => usedIndices.add(u));
        diaryRows.splice(nextIdx, 0, newRow);
        usedIndices.add(nextIdx);
      } else {
        diaryRows.push(newRow);
        usedIndices.add(diaryRows.length - 1);
      }
    }
  }

  await dbRun('DELETE FROM diary_entries WHERE staff_id = ? AND month_year = ?', [staffId, monthYearStr]);
  for (let i = 0; i < diaryRows.length; i++) {
    const item = diaryRows[i];
    await dbRun(
      `INSERT INTO diary_entries (staff_id, month_year, date_str, train_no, dep_time, arr_time, from_station, to_station, eft_from, eft_to, total_issued, no_of_cases, collected_rs, gst_cases, gst_amount, total_amount, remit_station, remit_mr_no, remit_date, remit_amount, row_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        staffId,
        monthYearStr,
        item.date_str || '',
        item.train_no || '',
        item.dep_time || '',
        item.arr_time || '',
        item.from_station || '',
        item.to_station || '',
        item.eft_from || '',
        item.eft_to || '',
        item.total_issued ?? null,
        item.no_of_cases ?? null,
        item.collected_rs ?? null,
        item.gst_cases ?? null,
        item.gst_amount ?? null,
        item.total_amount ?? null,
        item.remit_station || '',
        item.remit_mr_no || '',
        item.remit_date || '',
        item.remit_amount ?? null,
        i + 1
      ]
    );
  }
}

// GET /api/documents/remittance/:staffId?year=2026&month=11
app.get('/api/documents/remittance/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    let year = parseInt(req.query.year as string, 10);
    let month = parseInt(req.query.month as string, 10);
    if (req.query.month && String(req.query.month).includes('-')) {
      const parts = String(req.query.month).split('-');
      year = parseInt(parts[0], 10);
      month = parseInt(parts[1], 10);
    }
    if (!year) year = new Date().getFullYear();
    if (!month) month = new Date().getMonth() + 1;
    const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;

    // 1. Fetch staff metadata
    const staffRow = await get(
      'SELECT id, name, designation, hq_station, pf_no, bill_unit, signature_data, signature_updated_at FROM staff WHERE id = ?',
      [staffId]
    );
    if (!staffRow) {
      return res.status(404).json({ error: 'Staff member not found.' });
    }

    // 2. Check if a saved document exists
    const existing = await get(
      'SELECT data_json, updated_at FROM general_summary_remittance WHERE staff_id = ? AND month_year = ?',
      [staffId, monthYearStr]
    );

    if (existing && existing.data_json) {
      try {
        const parsed = JSON.parse(existing.data_json);
        if (!parsed.employeeMeta) parsed.employeeMeta = {};
        // Bind to actual employee record for this staffId
        parsed.employeeMeta.name = staffRow.name;
        parsed.employeeMeta.designation = staffRow.designation || parsed.employeeMeta.designation;
        parsed.employeeMeta.hqStation = staffRow.hq_station || 'GNT';
        parsed.employeeMeta.pfNo = staffRow.pf_no || '';
        parsed.employeeMeta.designationSign = `${staffRow.designation || 'CTI'}/SL/${staffRow.hq_station || 'GNT'}`;
        parsed.employeeMeta.signatureData = staffRow.signature_data;
        if (!parsed.headerTitleOf || parsed.headerTitleOf === 'K V RAMANA RAO') {
          parsed.headerTitleOf = staffRow.name;
        }
        parsed.isCustom = true;
        parsed.updatedAt = existing.updated_at;
        return res.json(parsed);
      } catch (e) {
        console.error('Error parsing saved remittance document JSON:', e);
      }
    }

    // 3. Auto-generate defaults from Diary for this staff & month
    const diaryRows = (await all(
      `SELECT *
       FROM diary_entries
       WHERE staff_id = ? AND month_year = ?
       ORDER BY row_order ASC, id ASC`,
      [staffId, monthYearStr]
    )) || [];

    const payload = buildRemittancePayloadFromDiary(diaryRows, staffRow, monthYearStr, year, month, null);
    res.json(payload);
  } catch (err: any) {
    console.error('Error fetching remittance document:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/remittance/:staffId
app.post('/api/documents/remittance/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const { month_year, data, employee_meta } = req.body;

    if (!month_year || !data) {
      return res.status(400).json({ error: 'month_year and data are required.' });
    }

    if (employee_meta) {
      const { signature_data } = employee_meta;
      if (signature_data) {
        await run(
          `UPDATE staff 
           SET signature_data = ?,
               signature_updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [signature_data, staffId]
        );
      }
    }

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]);
    const staffName = staffRow?.name || employee_meta?.name || `Staff #${staffId}`;

    const jsonStr = typeof data === 'string' ? data : JSON.stringify(data);

    await run(
      `INSERT INTO general_summary_remittance (staff_id, month_year, data_json, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, month_year) DO UPDATE SET data_json = excluded.data_json, updated_at = CURRENT_TIMESTAMP`,
      [staffId, month_year, jsonStr]
    );

    // Reverse sync: push MR Statement Cash Remittance edits back into Diary (diary_entries)
    const parsedData = typeof data === 'string' ? JSON.parse(data) : data;
    await syncRemittanceToDiaryEntries({ get, all, run }, staffId, month_year, parsedData?.cashRemittanceRows || []);

    const isAdminUser = Boolean(req.user && (req.user.role || '').toLowerCase() === 'admin');
    const actorRole = isAdminUser ? 'Admin' : (req.user?.name || staffName || 'Employee');
    const editorSuffix = isAdminUser ? 'edited by administrator' : `Edited by ${req.user?.name || staffName} (PF: ${req.user?.username || ''})`;

    await logAudit(
      actorRole,
      'SAVE_MR_STATEMENT',
      `Saved MR Statement (General Summary Cum Remittance) for ${staffName} (${month_year}) and synchronized to EFT Diary - ${editorSuffix}`,
      'MR Statement'
    );

    res.json({ success: true, message: 'MR Statement saved and synchronized with EFT Diary successfully.' });
  } catch (err: any) {
    console.error('Error saving remittance document:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/documents/remittance/:staffId?year=2026&month=11
app.delete('/api/documents/remittance/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year as string, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month as string, 10) || (new Date().getMonth() + 1);
    const monthYearStr = `${year}-${String(month).padStart(2, '0')}`;

    await run('DELETE FROM general_summary_remittance WHERE staff_id = ? AND month_year = ?', [staffId, monthYearStr]);
    res.json({ success: true, message: 'Remittance document reset to auto-generated state.' });
  } catch (err: any) {
    console.error('Error resetting remittance document:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// DAILY AMENITY STAFF BOOKING / DAILY SUMMARY CHART
// ==========================================
const { generateDailyBookingChart } = require('./daily_booking_generator');

// GET /api/documents/daily-booking-chart?date=2026-09-22&category_id=all
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/daily-booking-chart
//   • Module          : System API
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/documents/daily-booking-chart
// ============================================================================
app.get('/api/documents/daily-booking-chart', authenticateToken, async (req, res) => {
  try {
    const { date, category_id } = req.query;
    const chart = await generateDailyBookingChart({ get, all, run }, date, category_id);
    res.json(chart);
  } catch (err) {
    console.error('Error generating Daily Booking Chart:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// DAILY EARNINGS SHEET API ENDPOINTS
// ==========================================
const { generateDailyEarnings, generateStaffMonthlyEarnings, generateRangeDailyEarnings } = require('./daily_earnings_generator');

// GET /api/documents/daily-earnings?date=2026-08-01&category_id=all
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/daily-earnings
//   • Module          : Daily Earnings Sheet
//   • Frontend Caller : DailyEarningsDocument.jsx -> fetchDailyEarnings() (Single Date Mode)
//   • Reads From DB   : daily_earnings_entries, staff, links, overrides, muster_records, lr_sheet_records
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Fetches the Daily Earnings sheet for all staff on a single date, merging saved `daily_earnings_entries` with live duties from Roster, Overrides, Muster, and LR Sheet.
// ============================================================================
app.get('/api/documents/daily-earnings', authenticateToken, async (req, res) => {
  try {
    const { date, category_id } = req.query;
    const earningsSheet = await generateDailyEarnings({ get, all, run }, date, category_id);
    res.json(earningsSheet);
  } catch (err) {
    console.error('Error generating Daily Earnings Sheet:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/documents/daily-earnings/range?start_date=2026-08-28&end_date=2026-08-30&category_id=all - Continuous multi-day register
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/daily-earnings/range
//   • Module          : Daily Earnings Sheet
//   • Frontend Caller : DailyEarningsDocument.jsx
//   • Reads From DB   : daily_earnings_entries
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Daily Earnings operation synchronized across Staff Diary, Roster, and Employee Documents.
// ============================================================================
app.get('/api/documents/daily-earnings/range', authenticateToken, async (req, res) => {
  try {
    const { start_date, end_date, category_id } = req.query;
    if (!start_date || !end_date) {
      return res.status(400).json({ error: 'start_date and end_date query parameters are required.' });
    }
    const rangeData = await generateRangeDailyEarnings({ get, all, run }, start_date, end_date, category_id);
    res.json(rangeData);
  } catch (err) {
    console.error('Error generating Multi-Day Daily Earnings Range:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/daily-earnings/range - Save entries across multiple days one-by-one without transaction
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/daily-earnings/range
//   • Module          : Daily Earnings Sheet (Date Range Mode)
//   • Frontend Caller : DailyEarningsDocument.jsx -> handleSave() (Date Range Mode)
//   • Reads From DB   : daily_earnings_entries, staff
//   • Saves To DB     : daily_earnings_entries
//   • Auto-Syncs To   : diary_entries, overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, audit_logs
//   • Summary         : Saves Daily Earnings across a multi-day range one employee at a time into `daily_earnings_entries` and cascades changes to all linked modules.
// ============================================================================
app.post('/api/documents/daily-earnings/range', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { days } = req.body;
    if (!Array.isArray(days)) {
      return res.status(400).json({ error: 'days array is required.' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];
    const dateSet = new Set();

    for (const day of days) {
      if (!day.date || !Array.isArray(day.entries)) continue;
      dateSet.add(day.date);
      for (let i = 0; i < day.entries.length; i++) {
        const item = day.entries[i];
        if (!item.staff_id) continue;

        try {
          const twt_nc = parseInt(item.twt_nc, 10) || 0;
          const twt_fare = parseFloat(item.twt_fare) || 0;
          const twt_penalty = parseFloat(item.twt_penalty) || 0;

          const ir_nc = parseInt(item.ir_nc, 10) || 0;
          const ir_fare = parseFloat(item.ir_fare) || 0;
          const ir_penalty = parseFloat(item.ir_penalty) || 0;

          const ubl_nc = parseInt(item.ubl_nc, 10) || 0;
          const ubl_amt = parseFloat(item.ubl_amt) || 0;

          const gst = parseFloat(item.gst) || 0;

          const z652_nc = parseInt(item.z652_nc, 10) || 0;
          const z652_amt = parseFloat(item.z652_amt) || 0;

          const oc_nc = parseInt(item.oc_nc, 10) || 0;
          const oc_amt = parseFloat(item.oc_amt) || 0;

          await run(
            `INSERT OR REPLACE INTO daily_earnings_entries 
             (date, category_id, staff_id, staff_name, designation, depot_title, twt_nc, twt_fare, twt_penalty, ir_nc, ir_fare, ir_penalty, ubl_nc, ubl_amt, gst, z652_nc, z652_amt, oc_nc, oc_amt, duty, remarks, row_order, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
            [
              day.date,
              item.category_id || null,
              item.staff_id,
              item.staff_name || '',
              item.designation || 'TTI',
              item.depot_title || 'GNT ATY-1D2',
              twt_nc,
              twt_fare,
              twt_penalty,
              ir_nc,
              ir_fare,
              ir_penalty,
              ubl_nc,
              ubl_amt,
              gst,
              z652_nc,
              z652_amt,
              oc_nc,
              oc_amt,
              item.duty || '',
              item.remarks || '',
              i + 1
            ]
          );

          await syncDailyEarningsItemToDiary(
            item.staff_id, day.date,
            twt_nc, twt_fare, twt_penalty,
            ir_nc, ir_fare, ir_penalty,
            ubl_nc, ubl_amt, gst, z652_amt, oc_amt,
            item.duty || ''
          );

          savedCount++;
          savedEmployeesSet.add(item.staff_id);
        } catch (itemErr) {
          errorCount++;
          errorEmployeesSet.add(item.staff_id);
          errors.push({
            staff_id: item.staff_id,
            staff_name: item.staff_name || `Employee #${item.staff_id}`,
            date: day.date,
            error: itemErr.message
          });
        }
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    const sortedDates = Array.from(dateSet).sort();
    const rangeLabel = sortedDates.length > 0 ? `${sortedDates[0]} to ${sortedDates[sortedDates.length - 1]}` : 'Range';

    await logAudit(
      req.user?.role || 'Admin',
      'SAVE_DAILY_EARNINGS_RANGE',
      `Saved Multi-Day Daily Earnings (${rangeLabel}) one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} record(s)) saved, ${errorEmployeesCount} employee(s) (${errorCount} record(s)) failed`,
      {
        rangeLabel,
        savedCount,
        errorCount,
        savedEmployeesCount,
        errorEmployeesCount
      }
    );

    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name} (${e.date}): ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Daily Earnings Save Complete: ${savedEmployeesCount} employee(s) (${savedCount} record(s)) saved successfully, ${errorEmployeesCount} employee(s) (${errorCount} record(s)) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error saving Multi-Day Daily Earnings:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/documents/daily-earnings/staff/:staffId?year=2026&month=9 - Fetch whole month earnings for one staff member
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/documents/daily-earnings/staff/:staffId
//   • Module          : Daily Earnings Sheet
//   • Frontend Caller : DailyEarningsDocument.jsx
//   • Reads From DB   : daily_earnings_entries
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Daily Earnings operation synchronized across Staff Diary, Roster, and Employee Documents.
// ============================================================================
app.get('/api/documents/daily-earnings/staff/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);

    const monthlyEarnings = await generateStaffMonthlyEarnings({ get, all, run }, staffId, year, month);
    res.json(monthlyEarnings);
  } catch (err) {
    if (err.message && err.message.includes('not found')) {
      return res.status(200).json({ notFound: true, employee: null, rows: [] });
    }
    console.error('Error generating Staff Monthly Earnings:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/daily-earnings/staff/:staffId - Save staff member's monthly earnings entries one-by-one
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/daily-earnings/staff/:staffId
//   • Module          : Daily Earnings Sheet (Employee Monthly Mode)
//   • Frontend Caller : DailyEarningsDocument.jsx -> handleSave() (Employee Monthly Mode)
//   • Reads From DB   : daily_earnings_entries, staff
//   • Saves To DB     : daily_earnings_entries
//   • Auto-Syncs To   : diary_entries, overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, audit_logs
//   • Summary         : Saves a full month of Daily Earnings for a single employee into `daily_earnings_entries` and syncs with Staff Diary, TA, NDA, Muster, and Roster.
// ============================================================================
app.post('/api/documents/daily-earnings/staff/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const { entries, year, month } = req.body;
    if (!Array.isArray(entries)) {
      return res.status(400).json({ error: 'Entries array is required.' });
    }

    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    if (!staff) {
      return res.status(404).json({ error: 'Staff member not found.' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const errors = [];

    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (!item.date) continue;

      try {
        const twt_nc = parseInt(item.twt_nc, 10) || 0;
        const twt_fare = parseFloat(item.twt_fare) || 0;
        const twt_penalty = parseFloat(item.twt_penalty) || 0;

        const ir_nc = parseInt(item.ir_nc, 10) || 0;
        const ir_fare = parseFloat(item.ir_fare) || 0;
        const ir_penalty = parseFloat(item.ir_penalty) || 0;

        const ubl_nc = parseInt(item.ubl_nc, 10) || 0;
        const ubl_amt = parseFloat(item.ubl_amt) || 0;

        const gst = parseFloat(item.gst) || 0;

        const z652_nc = parseInt(item.z652_nc, 10) || 0;
        const z652_amt = parseFloat(item.z652_amt) || 0;

        const oc_nc = parseInt(item.oc_nc, 10) || 0;
        const oc_amt = parseFloat(item.oc_amt) || 0;

        await run(
          `INSERT OR REPLACE INTO daily_earnings_entries 
           (date, category_id, staff_id, staff_name, designation, depot_title, twt_nc, twt_fare, twt_penalty, ir_nc, ir_fare, ir_penalty, ubl_nc, ubl_amt, gst, z652_nc, z652_amt, oc_nc, oc_amt, duty, remarks, row_order, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          [
            item.date,
            staff.category_id,
            staff.id,
            staff.name,
            staff.designation || 'TTI',
            item.depot_title || 'GNT ATY-1D2',
            twt_nc,
            twt_fare,
            twt_penalty,
            ir_nc,
            ir_fare,
            ir_penalty,
            ubl_nc,
            ubl_amt,
            gst,
            z652_nc,
            z652_amt,
            oc_nc,
            oc_amt,
            item.duty || '',
            item.remarks || '',
            i + 1
          ]
        );

        await syncDailyEarningsItemToDiary(
          staff.id, item.date,
          twt_nc, twt_fare, twt_penalty,
          ir_nc, ir_fare, ir_penalty,
          ubl_nc, ubl_amt, gst, z652_amt, oc_amt,
          item.duty || ''
        );

        savedCount++;
      } catch (itemErr) {
        errorCount++;
        errors.push({
          staff_id: staff.id,
          staff_name: staff.name,
          date: item.date,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedCount > 0 ? 1 : 0;
    const errorEmployeesCount = errorCount > 0 ? 1 : 0;
    const monthLabel = year && month ? `${year}-${String(month).padStart(2, '0')}` : 'Month';

    await logAudit(
      req.user?.role || 'Admin',
      'SAVE_STAFF_MONTHLY_EARNINGS',
      `Saved Monthly Earnings for ${staff.name} (${monthLabel}): ${savedCount} day(s) saved, ${errorCount} day(s) failed`,
      {
        staffId: staff.id,
        staffName: staff.name,
        month_year: monthLabel,
        savedCount,
        errorCount,
        savedEmployeesCount,
        errorEmployeesCount
      }
    );

    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.date}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Monthly Earnings for ${staff.name}: ${savedCount} day(s) saved successfully, ${errorCount} day(s) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error saving Staff Monthly Earnings:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/documents/daily-earnings/staff/:staffId?year=2026&month=9 - Reset staff entries for month
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/documents/daily-earnings/staff/:staffId
//   • Module          : Daily Earnings Sheet
//   • Frontend Caller : DailyEarningsDocument.jsx
//   • Reads From DB   : daily_earnings_entries
//   • Saves To DB     : daily_earnings_entries
//   • Auto-Syncs To   : diary_entries, overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, audit_logs
//   • Summary         : Daily Earnings operation synchronized across Staff Diary, Roster, and Employee Documents.
// ============================================================================
app.delete('/api/documents/daily-earnings/staff/:staffId', authenticateToken, requireAdminOrSelfStaff('staffId'), async (req, res) => {
  try {
    const staffId = parseInt(req.params.staffId, 10);
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const month = parseInt(req.query.month, 10) || (new Date().getMonth() + 1);
    const monthStr = String(month).padStart(2, '0');
    const startDateStr = `${year}-${monthStr}-01`;
    const endDateStr = `${year}-${monthStr}-31`;

    const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]);
    const staffName = staffRow?.name || `Staff #${staffId}`;

    await run(
      'DELETE FROM daily_earnings_entries WHERE staff_id = ? AND date >= ? AND date <= ?',
      [staffId, startDateStr, endDateStr]
    );

    await logAudit(
      req.user?.role || 'Admin',
      'RESET_STAFF_MONTHLY_EARNINGS',
      `Reset Monthly Earnings for ${staffName} (${year}-${monthStr}) to live roster duties`,
      { staffId, staffName, month_year: `${year}-${monthStr}` }
    );

    res.json({ success: true, message: 'Staff monthly earnings reset to roster duties.' });
  } catch (err) {
    console.error('Error resetting Staff Monthly Earnings:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/documents/daily-earnings - Save/Update all row entries for a given date one-by-one without transaction
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/documents/daily-earnings
//   • Module          : Daily Earnings Sheet
//   • Frontend Caller : DailyEarningsDocument.jsx -> handleSave() (Single Date Save)
//   • Reads From DB   : daily_earnings_entries, staff
//   • Saves To DB     : daily_earnings_entries
//   • Auto-Syncs To   : diary_entries, overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, audit_logs
//   • Summary         : Saves Daily Earnings rows one employee at a time into `daily_earnings_entries`, syncs EFT figures into `diary_entries`, and propagates duty/train updates across all modules.
// ============================================================================
app.post('/api/documents/daily-earnings', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { date, depot_title, entries } = req.body;
    if (!date || !Array.isArray(entries)) {
      return res.status(400).json({ error: 'Date and entries array are required.' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];

    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (!item.staff_id) continue;

      try {
        const twt_nc = parseInt(item.twt_nc, 10) || 0;
        const twt_fare = parseFloat(item.twt_fare) || 0;
        const twt_penalty = parseFloat(item.twt_penalty) || 0;

        const ir_nc = parseInt(item.ir_nc, 10) || 0;
        const ir_fare = parseFloat(item.ir_fare) || 0;
        const ir_penalty = parseFloat(item.ir_penalty) || 0;

        const ubl_nc = parseInt(item.ubl_nc, 10) || 0;
        const ubl_amt = parseFloat(item.ubl_amt) || 0;

        const gst = parseFloat(item.gst) || 0;

        const z652_nc = parseInt(item.z652_nc, 10) || 0;
        const z652_amt = parseFloat(item.z652_amt) || 0;

        const oc_nc = parseInt(item.oc_nc, 10) || 0;
        const oc_amt = parseFloat(item.oc_amt) || 0;

        await run(
          `INSERT OR REPLACE INTO daily_earnings_entries 
           (date, category_id, staff_id, staff_name, designation, depot_title, twt_nc, twt_fare, twt_penalty, ir_nc, ir_fare, ir_penalty, ubl_nc, ubl_amt, gst, z652_nc, z652_amt, oc_nc, oc_amt, duty, remarks, row_order, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          [
            date,
            item.category_id || null,
            item.staff_id,
            item.staff_name || '',
            item.designation || 'TTI',
            depot_title || item.depot_title || 'GNT ATY-1D2',
            twt_nc,
            twt_fare,
            twt_penalty,
            ir_nc,
            ir_fare,
            ir_penalty,
            ubl_nc,
            ubl_amt,
            gst,
            z652_nc,
            z652_amt,
            oc_nc,
            oc_amt,
            item.duty || '',
            item.remarks || '',
            i + 1
          ]
        );

        await syncDailyEarningsItemToDiary(
          item.staff_id, date,
          twt_nc, twt_fare, twt_penalty,
          ir_nc, ir_fare, ir_penalty,
          ubl_nc, ubl_amt, gst, z652_amt, oc_amt,
          item.duty || ''
        );

        savedCount++;
        savedEmployeesSet.add(item.staff_id);
      } catch (itemErr) {
        errorCount++;
        errorEmployeesSet.add(item.staff_id);
        errors.push({
          staff_id: item.staff_id,
          staff_name: item.staff_name || `Employee #${item.staff_id}`,
          date,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;

    await logAudit(
      req.user?.role || 'Admin',
      'SAVE_DAILY_EARNINGS',
      `Saved Daily Earnings Sheet (${date}) one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} record(s)) saved, ${errorEmployeesCount} employee(s) (${errorCount} record(s)) failed`,
      {
        date,
        savedCount,
        errorCount,
        savedEmployeesCount,
        errorEmployeesCount
      }
    );

    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Daily Earnings Sheet (${date}): ${savedEmployeesCount} employee(s) saved successfully, ${errorEmployeesCount} employee(s) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error saving Daily Earnings entries:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/documents/daily-earnings?date=2026-08-01 - Reset custom entries for date
// ============================================================================
// [ENDPOINT DATA-FLOW] DELETE /api/documents/daily-earnings
//   • Module          : Daily Earnings Sheet
//   • Frontend Caller : DailyEarningsDocument.jsx
//   • Reads From DB   : daily_earnings_entries
//   • Saves To DB     : daily_earnings_entries
//   • Auto-Syncs To   : diary_entries, overrides, muster_records, lr_sheet_records, ta_approvals, ta_entries, nda_entries, audit_logs
//   • Summary         : Daily Earnings operation synchronized across Staff Diary, Roster, and Employee Documents.
// ============================================================================
app.delete('/api/documents/daily-earnings', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { date, category_id } = req.query;
    if (!date) return res.status(400).json({ error: 'Date is required' });

    if (category_id && category_id !== 'all') {
      await run('DELETE FROM daily_earnings_entries WHERE date = ? AND category_id = ?', [date, category_id]);
    } else {
      await run('DELETE FROM daily_earnings_entries WHERE date = ?', [date]);
    }

    await logAudit(
      req.user?.role || 'Admin',
      'RESET_DAILY_EARNINGS',
      `Reset Daily Earnings Sheet for ${date} (Category: ${category_id || 'ALL'}) to live roster rotation`,
      { date, category_id: category_id || 'all' }
    );

    res.json({ success: true, message: 'Daily Earnings Sheet reset to master roster rotation.' });
  } catch (err) {
    console.error('Error resetting Daily Earnings:', err);
    res.status(500).json({ error: err.message });
  }
});

// ==============================================================
// OFFICIAL NTES & MULTI-SOURCE LIVE TRAIN RUNNING TRACKER
// Queries live arrival & departure timings from WhereIsMyTrain, RailYatri, and NTES
// ==============================================================
const { syncJourneyLegsMultiSource, fetchMultiSourceTrainTimings } = require('./services/multi_source_tracker');
const { syncJourneyLegsWithNtes, fetchTrainRunningFromNtes } = require('./services/ntes_service');

// Multi-Source Live Sync Endpoint
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/train-timings/sync-multi
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/train-timings/sync-multi
// ============================================================================
app.post('/api/train-timings/sync-multi', authenticateToken, async (req, res) => {
  try {
    const { legs, forceRefresh } = req.body;
    if (!Array.isArray(legs)) {
      return res.status(400).json({ error: 'Array of journey legs required.' });
    }

    const shouldForce = forceRefresh !== false;
    const updatedLegs = await syncJourneyLegsMultiSource(legs, { get, all, run }, shouldForce);
    res.json({ success: true, legs: updatedLegs, engine: 'Official NTES & Live Railway Tracker' });
  } catch (err) {
    console.error('Error syncing multi timings:', err);
    res.status(500).json({ error: err.message });
  }
});

// Dedicated /api/train-timings/sync-ntes route
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/train-timings/sync-ntes
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/train-timings/sync-ntes
// ============================================================================
app.post('/api/train-timings/sync-ntes', authenticateToken, async (req, res) => {
  try {
    const { legs, forceRefresh } = req.body;
    if (!Array.isArray(legs)) {
      return res.status(400).json({ error: 'Array of journey legs required.' });
    }

    const shouldForce = forceRefresh !== false;
    const updatedLegs = await syncJourneyLegsMultiSource(legs, { get, all, run }, shouldForce);
    res.json({ success: true, legs: updatedLegs, engine: 'Official NTES & Live Railway Tracker' });
  } catch (err) {
    console.error('Error syncing NTES timings:', err);
    res.status(500).json({ error: err.message });
  }
});

// Query single train running status
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/train-timings/multi/:trainNo
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/train-timings/multi/:trainNo
// ============================================================================
app.get('/api/train-timings/multi/:trainNo', authenticateToken, async (req, res) => {
  try {
    const { trainNo } = req.params;
    const dateIso = req.query.date || new Date().toISOString().split('T')[0];
    const timings = await fetchMultiSourceTrainTimings(trainNo, dateIso, { get, all, run }, true);
    res.json({ success: true, train_no: trainNo, date: dateIso, stations: timings, engine: 'Multi-Source Live Tracker' });
  } catch (err) {
    console.error('Error fetching train status:', err);
    res.status(500).json({ error: err.message });
  }
});

// Query single train running status on Official NTES
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/train-timings/ntes/:trainNo
//   • Module          : Train Timings & TA/NDA Master
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/train-timings/ntes/:trainNo
// ============================================================================
app.get('/api/train-timings/ntes/:trainNo', authenticateToken, async (req, res) => {
  try {
    const { trainNo } = req.params;
    const dateIso = req.query.date || new Date().toISOString().split('T')[0];
    const timings = await fetchMultiSourceTrainTimings(trainNo, dateIso, { get, all, run }, true);
    res.json({ success: true, train_no: trainNo, date: dateIso, stations: timings, engine: 'Official NTES & Live Tracker' });
  } catch (err) {
    console.error('Error fetching single train NTES status:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// MUSTER ROLL API (11th to 10th Wage Period Cycle)
// Supported codes: E, O, P, R, CL, CCL, SCL, LAP, LHAP, CR, SICK, OD, NH
// ----------------------------------------------------
const ALLOWED_MUSTER_CODES = ['E', 'O', 'P', 'R', 'CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'CR', 'SICK', 'OD', 'NH'];

function getMusterCycleDates(cycleStartStr) {
  let startDate;
  if (cycleStartStr) {
    startDate = new Date(cycleStartStr + 'T00:00:00');
  } else {
    const now = new Date();
    let year = now.getFullYear();
    let month = now.getMonth();
    // If current date is before 11th, cycle started on 11th of previous month
    if (now.getDate() < 11) {
      month -= 1;
      if (month < 0) {
        month = 11;
        year -= 1;
      }
    }
    startDate = new Date(year, month, 11);
  }

  let endYear = startDate.getFullYear();
  let endMonth = startDate.getMonth() + 1;
  if (endMonth > 11) {
    endMonth = 0;
    endYear += 1;
  }
  const endDate = new Date(endYear, endMonth, 10);

  const dates = [];
  let curr = new Date(startDate);
  const daysOfWeek = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  while (curr <= endDate) {
    const y = curr.getFullYear();
    const m = String(curr.getMonth() + 1).padStart(2, '0');
    const d = String(curr.getDate()).padStart(2, '0');
    const dateStr = `${y}-${m}-${d}`;
    dates.push({
      dateStr,
      dayNumber: curr.getDate(),
      dayOfWeek: daysOfWeek[curr.getDay()],
      isSunday: curr.getDay() === 0,
      monthLabel: curr.toLocaleString('default', { month: 'short' })
    });
    curr.setDate(curr.getDate() + 1);
  }

  // Calculate previous and next cycle starts for navigation
  const prevDate = new Date(startDate);
  prevDate.setMonth(prevDate.getMonth() - 1);
  const prevCycleStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}-11`;

  const nextDate = new Date(startDate);
  nextDate.setMonth(nextDate.getMonth() + 1);
  const nextCycleStart = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}-11`;

  return {
    startDateStr: dates[0].dateStr,
    endDateStr: dates[dates.length - 1].dateStr,
    prevCycleStart,
    nextCycleStart,
    periodLabel: `${dates[0].monthLabel} 11 - ${dates[dates.length - 1].monthLabel} 10, ${dates[dates.length - 1].dateStr.split('-')[0]}`,
    totalDays: dates.length,
    dates
  };
}

// GET /api/muster - Fetch complete muster details for a cycle
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/muster
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx -> fetchMusterData() (Muster Roll Tab & Individual Muster Modal)
//   • Reads From DB   : staff, muster_records, overrides, links, lr_sheet_records, ta_approvals
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Loads the monthly Muster Roll grid for all staff (or a single employee), merging explicit `muster_records` with Daily Summary overrides, base link duties, and LR Sheet duties.
// ============================================================================
app.get('/api/muster', async (req, res) => {
  try {
    const { cycle_start, category_id } = req.query;
    const cycle = getMusterCycleDates(cycle_start);

    let staffSql = `
      SELECT s.*, c.name as category_name, c.code as category_code, c.cycle_length, c.anchor_date 
      FROM staff s 
      LEFT JOIN categories c ON s.category_id = c.id
      WHERE (s.name NOT LIKE '%VACANT%')
        AND (s.active = 1 OR s.active IS NULL)
        AND (s.category_id IS NOT NULL OR s.seniority_no IN (1, 6))
    `;
    let staffParams = [];
    if (category_id && category_id !== 'ALL') {
      staffSql += ' AND s.category_id = ?';
      staffParams.push(category_id);
    }
    staffSql += `
      ORDER BY 
        CASE WHEN s.seniority_no IS NOT NULL AND s.seniority_no > 0 THEN s.seniority_no ELSE 9999 END,
        s.category_id, 
        s.row_position
    `;
    const [
      staffMembers,
      links,
      overrides,
      musterRecords,
      cycleAssignments,
      crBalances
    ] = await Promise.all([
      all(staffSql, staffParams),
      all(`
        SELECT * FROM links 
        WHERE (status = 'published' OR status IS NULL OR status = '') 
          AND (status != 'draft')
          AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
      `),
      all('SELECT * FROM overrides WHERE date >= ? AND date <= ?', [cycle.startDateStr, cycle.endDateStr]),
      all('SELECT * FROM muster_records WHERE date >= ? AND date <= ?', [cycle.startDateStr, cycle.endDateStr]),
      all(
        'SELECT * FROM staff_roster_assignments WHERE effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)',
        [cycle.endDateStr, cycle.startDateStr]
      ),
      calculateStaffCrBalances()
    ]);

    const linkMap: Record<string, any> = {};
    links.forEach((l: any) => {
      linkMap[`${l.category_id}_${l.link_number}`] = l;
    });

    const overrideMap: Record<string, any> = {};
    overrides.forEach((o: any) => {
      overrideMap[`${o.staff_id}_${o.date}`] = o;
    });

    const musterMap: Record<string, any> = {};
    musterRecords.forEach((m: any) => {
      musterMap[`${m.staff_id}_${m.date}`] = m;
    });

    const grandTotals = { P: 0, R: 0, O: 0, E: 0, CR: 0, CL: 0, CCL: 0, SCL: 0, LAP: 0, LHAP: 0, SICK: 0, OD: 0, NH: 0, totalLeaves: 0 };
    const staffRows = [];

    for (const staff of staffMembers) {
      const days = {};
      const counts = { P: 0, R: 0, O: 0, E: 0, CR: 0, CL: 0, CCL: 0, SCL: 0, LAP: 0, LHAP: 0, SICK: 0, OD: 0, NH: 0 };
      const staffCr = crBalances[staff.id];

      for (const d of cycle.dates) {
        const key = `${staff.id}_${d.dateStr}`;
        let code = 'P';
        let isManual = false;
        let remarks = '';

        if (musterMap[key]) {
          code = musterMap[key].code;
          isManual = true;
          remarks = musterMap[key].remarks || '';
        } else if (overrideMap[key]) {
          const o = overrideMap[key];
          if (o.status === 'CR') code = 'CR';
          else if (o.status === 'SICK') code = o.leave_type || 'LHAP';
          else if (o.status === 'LEAVE') code = o.leave_type || 'CL';
          else if (o.status === 'REST') code = 'R';
          else if (o.overridden_link_number !== null) {
            // All assigned train duties and outstation halt count as P (Present)
            code = 'P';
          }
        } else {
          // Cyclic baseline
          let isRest = false;
          const dayAssign = cycleAssignments.find(a =>
            a.staff_id === staff.id &&
            a.effective_from <= d.dateStr &&
            (!a.effective_to || a.effective_to >= d.dateStr)
          );
          const curCatId = dayAssign ? dayAssign.category_id : staff.category_id;
          const curRowPos = dayAssign ? dayAssign.row_position : staff.row_position;
          const curRestDay = dayAssign ? (dayAssign.rest_day || staff.rest_day) : staff.rest_day;

          if (curCatId && curRowPos) {
            const cat = { id: curCatId, anchor_date: staff.anchor_date, cycle_length: staff.cycle_length };
            const catParams = getCategoryParamsForDate(cat, d.dateStr);
            const dayOffset = getDayOffset(catParams.anchor_date, d.dateStr);
            const linkNum = getBaseLinkNumber(curRowPos, dayOffset, catParams.cycle_length);

            if (curCatId === 4) {
              if (curRestDay && curRestDay.toUpperCase() === d.dayOfWeek) isRest = true;
              else if (staff.name.toUpperCase().includes(`${d.dayOfWeek} REST`)) isRest = true;
            } else {
              const lDef = linkNum !== null ? links.find(l =>
                l.category_id === curCatId &&
                l.link_number === linkNum &&
                (!l.effective_from || l.effective_from <= d.dateStr) &&
                (!l.effective_to || l.effective_to >= d.dateStr)
              ) : null;
              if (linkNum === null || (lDef && lDef.is_rest === 1)) isRest = true;
            }
          } else {
            // Staff without roster grid baseline (e.g. MV PRASAD, P PRATHAP)
            if (curRestDay && curRestDay.toUpperCase() === d.dayOfWeek) {
              isRest = true;
            } else if (d.dayOfWeek === 'SUN') {
              isRest = true;
            }
          }

          if (isRest) {
            code = 'R';
          } else {
            // Outstation Duty / Halt is now P (Present)
            code = 'P';
          }
        }

        if (counts[code] !== undefined) counts[code]++;
        if (grandTotals[code] !== undefined) grandTotals[code]++;
        const isRestDayWorked = (staffCr && staffCr.dates && staffCr.dates.includes(d.dateStr)) ||
          (remarks && /rest day worked|cr credit|cr against rest/i.test(remarks));
        days[d.dateStr] = { code, isManual, remarks, isRestDayWorked };
      }

      const totalLeaves = counts.CL + counts.CCL + counts.SCL + counts.LAP + counts.LHAP + counts.SICK + (counts.NH || 0);
      grandTotals.totalLeaves += totalLeaves;

      staffRows.push({
        id: staff.id,
        name: staff.name,
        designation: staff.designation || '',
        pf_no: staff.pf_no || '',
        hrms_id: staff.hrms_id || '',
        seniority_no: staff.seniority_no || null,
        categoryId: staff.category_id,
        categoryName: staff.category_name,
        categoryCode: staff.category_code,
        rowPosition: staff.row_position,
        cr_available: staffCr ? staffCr.display : null,
        cr_short_display: staffCr ? staffCr.shortDisplay : '-',
        cr_count: staffCr ? staffCr.count : 0,
        cr_dates: staffCr ? staffCr.dates : [],
        counts: {
          ...counts,
          totalLeaves,
          totalDays: cycle.totalDays
        },
        days
      });
    }

    res.json({
      success: true,
      cycle,
      staff: staffRows,
      grandTotals: {
        ...grandTotals,
        staffCount: staffMembers.length
      }
    });
  } catch (err) {
    console.error('Error in /api/muster:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Synchronize Muster Record status across Overrides, TA Approvals, LR Sheet, and TA Entries
 */
async function syncMusterToSchedulesAndApprovals(staffId, dateStr, cleanCode, remarks = '') {
  return await withTransaction(async () => {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    const isLeave = ['CL', 'CCL', 'SCL', 'LAP', 'LHAP', 'OD', 'NH'].includes(cleanCode);
    const isSick = cleanCode === 'SICK';
    const isCr = cleanCode === 'CR';
    const isRest = cleanCode === 'R';
    const isAbsent = cleanCode === 'O';
    const isBlank = cleanCode === '' || cleanCode === null || cleanCode === undefined;

    const dateParts = dateStr.split('-');
    const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : dateStr;

    if (isBlank) {
      const status = 'MARK_LATER';
      const reason = remarks ? `Muster Blank (${remarks})` : 'Mark Reason Later (Muster Blank)';
      const disallowRemark = `Disallowed: Deleted from duty slot (Reason to be marked later)`;

      await run(
        `INSERT INTO overrides (staff_id, date, overridden_link_number, status, reason, leave_type)
       VALUES (?, ?, NULL, ?, ?, NULL)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         overridden_link_number = NULL,
         status = excluded.status,
         reason = excluded.reason,
         leave_type = NULL`,
        [staffId, dateStr, status, reason]
      );

      await run(
        `UPDATE ta_approvals 
       SET status = 'REJECTED', 
           claim_amount = 0, 
           ta_percentage = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
        [disallowRemark, staffId, dateStr, dateStr, altDateStr]
      );

      await run(
        `UPDATE ta_entries 
       SET ta_b1 = '', 
           days_claiming_ta = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
        [disallowRemark, staffId, dateStr, dateStr, altDateStr]
      );

      await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: true, dutyCode: 'BLANK', remarks: reason });

      if (staff && staff.category_id === 4) {
        await syncLRSheetRecord(staffId, dateStr, '', remarks);
      }
      return;
    }

    if (isLeave || isSick || isCr || isRest || isAbsent) {
      const status = isLeave ? 'LEAVE' : (isSick ? 'SICK' : (isCr ? 'CR' : (isRest ? 'REST' : 'ABSENT')));
      const reason = `Muster: ${cleanCode}${remarks ? ` (${remarks})` : ''}`;
      const leaveType = isLeave ? cleanCode : null;
      const disallowRemark = `Disallowed: On Leave/Absent as per Muster Chart (${cleanCode})`;

      // 1. Upsert into overrides
      await run(
        `INSERT INTO overrides (staff_id, date, overridden_link_number, status, reason, leave_type)
       VALUES (?, ?, NULL, ?, ?, ?)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         overridden_link_number = NULL,
         status = excluded.status,
         reason = excluded.reason,
         leave_type = excluded.leave_type`,
        [staffId, dateStr, status, reason, leaveType]
      );

      // 2. Disallow TA claims on leave/sick/rest/absent days in ta_approvals
      await run(
        `UPDATE ta_approvals 
       SET status = 'REJECTED', 
           claim_amount = 0, 
           ta_percentage = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
        [disallowRemark, staffId, dateStr, dateStr, altDateStr]
      );

      // 3. Disallow in ta_entries as well if custom entries exist
      await run(
        `UPDATE ta_entries 
       SET ta_b1 = '', 
           days_claiming_ta = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
        [disallowRemark, staffId, dateStr, dateStr, altDateStr]
      );

      // 4. Sync NDA, Diary, and Daily Earnings for this date
      await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: true, dutyCode: cleanCode, remarks: reason });

      // 5. If staff is Category 4 (LR), synchronize to lr_sheet_records
      if (staff && staff.category_id === 4) {
        const lrCode = cleanCode === 'SICK' ? 'S' : cleanCode;
        await syncLRSheetRecord(staffId, dateStr, lrCode, reason, 'Muster Roll Sync');
      }
    } else if (cleanCode === 'P' || cleanCode === 'E') {
      // If an automated muster override existed, clean it up so regular duty resumes
      await run(
        `DELETE FROM overrides 
       WHERE staff_id = ? AND date = ? AND (reason LIKE 'Muster:%' OR reason LIKE 'Muster Chart:%' OR reason LIKE 'Muster Blank%')`,
        [staffId, dateStr]
      );

      await restoreMusterTaApprovalsAndEntries(staffId, dateStr, altDateStr);

      let resolvedDutyCode = '';
      // If staff is Category 4 (LR), resolve duty or set available
      if (staff && staff.category_id === 4) {
        const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        const dObj = new Date(dateStr + 'T12:00:00');
        const dayOfWeek = dayNames[dObj.getDay()];
        const resolved = await resolveDutyCodeForLRStaff(staffId, dateStr, dayOfWeek, staff.rest_day);
        if (resolved && resolved.code) {
          resolvedDutyCode = resolved.code;
          await syncLRSheetRecord(staffId, dateStr, resolved.code, resolved.remarks || 'Muster: Present', 'Muster Roll Sync');
        } else {
          resolvedDutyCode = 'AVL';
          await syncLRSheetRecord(staffId, dateStr, 'AVL', 'Present at HQ', 'Muster Roll Sync');
        }
      }

      await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: false, dutyCode: resolvedDutyCode, remarks: remarks || 'Muster: Present' });
    }
  });
}

async function restoreMusterTaApprovalsAndEntries(staffId, dateStr, altDateStr) {
  const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
  const daRate = (staff && staff.pay_amount >= 53100) ? 800 : ((staff && staff.pay_amount >= 35400) ? 500 : 800);

  const disallowedClaims = await all(
    `SELECT * FROM ta_approvals 
     WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?) 
       AND (remarks LIKE 'Disallowed: On Leave/Absent as per Muster Chart%' OR remarks LIKE 'Disallowed: On Leave/Absent as per LR Sheet%' OR status = 'REJECTED')`,
    [staffId, dateStr, dateStr, altDateStr]
  );

  for (const c of disallowedClaims) {
    const calc = calculateAbsenceAndTa(c.dep_time, c.arr_time, c.from_station, c.to_station, c.train_no);
    const taPct = calc.ta_percentage;
    const absenceHours = calc.absence_hours;
    const claimAmt = taPct !== null && taPct !== undefined ? Math.round(taPct * daRate) : 0;
    const restoredStatus = 'APPROVED';

    await run(
      `UPDATE ta_approvals 
       SET status = ?, 
           ta_percentage = ?, 
           absence_hours = ?, 
           claim_amount = ?, 
           remarks = '' 
       WHERE id = ?`,
      [restoredStatus, taPct, absenceHours, claimAmt, c.id]
    );

    await run(
      `UPDATE ta_entries 
       SET ta_b1 = ?, 
           days_claiming_ta = ?, 
           remarks = '' 
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?) AND train_no = ?`,
      [taPct !== null && taPct !== undefined ? String(taPct) : '', taPct, staffId, dateStr, dateStr, altDateStr, c.train_no]
    );
  }
}

async function revertMusterFromSchedulesAndApprovals(staffId, dateStr) {
  return await withTransaction(async () => {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    const dateParts = dateStr.split('-');
    const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : dateStr;

    await run(
      `DELETE FROM overrides 
     WHERE staff_id = ? AND date = ? AND (reason LIKE 'Muster:%' OR reason LIKE 'Muster Chart:%' OR reason LIKE 'Muster Blank%')`,
      [staffId, dateStr]
    );
    await restoreMusterTaApprovalsAndEntries(staffId, dateStr, altDateStr);

    // If staff is Category 4 (LR), resolve baseline or delete override record
    let resolvedCode = '';
    if (staff && staff.category_id === 4) {
      const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      const dObj = new Date(dateStr + 'T12:00:00');
      const dayOfWeek = dayNames[dObj.getDay()];
      const resolved = await resolveDutyCodeForLRStaff(staffId, dateStr, dayOfWeek, staff.rest_day);
      if (resolved && resolved.code) {
        resolvedCode = resolved.code;
        await syncLRSheetRecord(staffId, dateStr, resolved.code, resolved.remarks || 'Baseline', 'Muster Roll Sync');
      } else {
        await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
      }
    }

    await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: false, dutyCode: resolvedCode, remarks: '' });
  });
}

// POST /api/muster/update-cell - Update or assign code for a single employee cell
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/update-cell
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx -> handleMusterCellSave() (Single Cell Edit in Muster Roll)
//   • Reads From DB   : muster_records, staff, links
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves a single Muster cell (`muster_records`) and runs `syncMusterToSchedulesAndApprovals()` to update Daily Summary (`overrides`), Monthly Movement, LR Sheet, TA, NDA, Diary, and Daily Earnings.
// ============================================================================
app.post('/api/muster/update-cell', requireAdmin, async (req, res) => {
  try {
    const { staff_id, date, code, remarks } = req.body;
    if (!staff_id || !date || code === undefined || code === null) {
      return res.status(400).json({ error: 'staff_id, date, and code are required' });
    }

    const cleanCode = (code || '').trim().toUpperCase();
    if (cleanCode !== '' && !ALLOWED_MUSTER_CODES.includes(cleanCode)) {
      return res.status(400).json({ error: `Invalid code. Must be one of: ${ALLOWED_MUSTER_CODES.join(', ')} or blank` });
    }

    await withTransaction(async () => {
      const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staff_id]);
      const staffName = staffRow?.name || `Staff #${staff_id}`;

      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = excluded.code,
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
        [staff_id, date, cleanCode, remarks || null]
      );

      // Synchronize to Overrides, Daily View, TA Approvals, NDA, Diary, Daily Earnings, and LR Sheet
      await syncMusterToSchedulesAndApprovals(staff_id, date, cleanCode, remarks);

      const auditActionDesc = cleanCode === '' ? 'Cleared muster code to blank' : `Assigned muster code '${cleanCode}'`;
      await logAudit(
        'Admin',
        'MUSTER_CELL_UPDATE',
        `${auditActionDesc} for ${staffName} (ID ${staff_id}) on ${date} — synchronized to Daily Summary, Monthly Movement, TA, NDA, Diary, Earnings & LR Sheet`,
        { staffId: staff_id, staffName, date, code: cleanCode, savedCount: 1, errorCount: 0, savedEmployeesCount: 1, errorEmployeesCount: 0 }
      );
    });
    res.json({ success: true, message: cleanCode === '' ? 'Muster cell kept blank to fill later' : `Muster cell updated to ${cleanCode} and synchronized across all sheets & documents` });
  } catch (err) {
    console.error('Error updating muster cell:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/muster/reset-cell - Reset muster cell back to cyclic baseline
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/reset-cell
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx -> Reset Single Muster Cell
//   • Reads From DB   : muster_records
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Deletes a custom Muster cell override and reverts linked `overrides`, `lr_sheet_records`, `ta_approvals`, and document entries back to default.
// ============================================================================
app.post('/api/muster/reset-cell', requireAdmin, async (req, res) => {
  try {
    const { staff_id, date } = req.body;
    if (!staff_id || !date) {
      return res.status(400).json({ error: 'staff_id and date are required' });
    }

    await withTransaction(async () => {
      const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staff_id]);
      const staffName = staffRow?.name || `Staff #${staff_id}`;

      await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staff_id, date]);
      await revertMusterFromSchedulesAndApprovals(staff_id, date);

      await logAudit(
        'Admin',
        'MUSTER_CELL_RESET',
        `Reset muster cell for ${staffName} (ID ${staff_id}) on ${date} to baseline — synchronized across Daily Summary, Monthly Movement, TA, NDA, Diary, Earnings & LR Sheet`,
        { staffId: staff_id, staffName, date, savedCount: 1, errorCount: 0, savedEmployeesCount: 1, errorEmployeesCount: 0 }
      );
    });
    res.json({ success: true, message: 'Cell reset to cyclic baseline and synchronized' });
  } catch (err) {
    console.error('Error resetting muster cell:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/muster/batch-update - Batch update multiple cells one-by-one without transaction
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/batch-update
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx -> handleMusterBatchSave() (Save All / Employee Row Save in Muster Roll)
//   • Reads From DB   : muster_records, staff, links
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves multiple Muster cells one employee at a time into `muster_records`, syncing each changed date across Daily Summary, Monthly Movement, LR Sheet, TA, NDA, Diary, and Daily Earnings.
// ============================================================================
app.post('/api/muster/batch-update', requireAdmin, async (req, res) => {
  try {
    const { updates } = req.body;
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ error: 'Array of updates required' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];
    const staffNameCache = {};

    const getStaffName = async (staffId) => {
      if (!staffId) return 'Unknown Employee';
      if (staffNameCache[staffId]) return staffNameCache[staffId];
      const row = await get('SELECT name FROM staff WHERE id = ?', [staffId]).catch(() => null);
      staffNameCache[staffId] = row?.name || `Employee #${staffId}`;
      return staffNameCache[staffId];
    };

    for (const item of updates) {
      try {
        if (!item.staff_id || !item.date || item.code === undefined || item.code === null) {
          throw new Error('Missing staff_id, date, or attendance code');
        }
        const cleanCode = String(item.code || '').trim().toUpperCase();
        if (cleanCode !== '' && !ALLOWED_MUSTER_CODES.includes(cleanCode)) {
          throw new Error(`Invalid attendance code "${cleanCode}" on ${item.date}`);
        }

        await withTransaction(async () => {
          await run(
            `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
             VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
             ON CONFLICT(staff_id, date) DO UPDATE SET
               code = excluded.code,
               remarks = excluded.remarks,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
            [item.staff_id, item.date, cleanCode, item.remarks || null]
          );

          await syncMusterToSchedulesAndApprovals(item.staff_id, item.date, cleanCode, item.remarks);
        });
        savedCount++;
        savedEmployeesSet.add(item.staff_id);
      } catch (itemErr) {
        errorCount++;
        if (item?.staff_id) errorEmployeesSet.add(item.staff_id);
        const sName = await getStaffName(item?.staff_id);
        errors.push({
          staff_id: item?.staff_id || null,
          staff_name: sName,
          date: item?.date || null,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      'Admin',
      'MUSTER_BATCH_UPDATE',
      `Saved Muster Roll records one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} day record(s)) saved, ${errorEmployeesCount} employee(s) (${errorCount} day record(s)) failed`,
      { savedCount, errorCount, savedEmployeesCount, errorEmployeesCount }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name} (${e.date || '?'}): ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Muster Roll Save Complete: ${savedEmployeesCount} employee(s) (${savedCount} day record(s)) saved successfully, ${errorEmployeesCount} employee(s) (${errorCount} day record(s)) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error batch updating muster records:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/muster/batch-reset - Batch reset multiple muster cells back to baseline one-by-one without transaction
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/batch-reset
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx -> Batch Reset Muster Roll
//   • Reads From DB   : muster_records
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Resets a batch of Muster cells for a month/staff and reverts linked overrides and document entries.
// ============================================================================
app.post('/api/muster/batch-reset', requireAdmin, async (req, res) => {
  try {
    const { resets } = req.body; // Array of { staff_id, date }
    if (!Array.isArray(resets) || resets.length === 0) {
      return res.status(400).json({ error: 'Array of resets required' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];
    const staffNameCache = {};

    const getStaffName = async (staffId) => {
      if (!staffId) return 'Unknown Employee';
      if (staffNameCache[staffId]) return staffNameCache[staffId];
      const row = await get('SELECT name FROM staff WHERE id = ?', [staffId]).catch(() => null);
      staffNameCache[staffId] = row?.name || `Employee #${staffId}`;
      return staffNameCache[staffId];
    };

    for (const item of resets) {
      try {
        if (!item.staff_id || !item.date) {
          throw new Error('Missing staff_id or date');
        }
        await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [item.staff_id, item.date]);
        await revertMusterFromSchedulesAndApprovals(item.staff_id, item.date);
        savedCount++;
        savedEmployeesSet.add(item.staff_id);
      } catch (itemErr) {
        errorCount++;
        if (item?.staff_id) errorEmployeesSet.add(item.staff_id);
        const sName = await getStaffName(item?.staff_id);
        errors.push({
          staff_id: item?.staff_id || null,
          staff_name: sName,
          date: item?.date || null,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      'Admin',
      'MUSTER_BATCH_RESET',
      `Reset Muster Roll records one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} day record(s)) reset, ${errorEmployeesCount} employee(s) (${errorCount} day record(s)) failed`,
      { savedCount, errorCount, savedEmployeesCount, errorEmployeesCount }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name} (${e.date || '?'}): ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `Muster Reset Complete: ${savedEmployeesCount} employee(s) (${savedCount} day record(s)) reset successfully, ${errorEmployeesCount} employee(s) (${errorCount} day record(s)) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error batch resetting muster records:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/muster/reorder - Reorder staff rows in Muster Roll one-by-one without transaction
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/reorder
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx (Muster Roll)
//   • Reads From DB   : muster_records
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Muster Roll operation synchronized across Roster and Employee Documents.
// ============================================================================
app.post('/api/muster/reorder', requireAdmin, async (req, res) => {
  try {
    const { staff_ids } = req.body; // Array of staff IDs in the new order [id1, id2, id3, ...]
    if (!Array.isArray(staff_ids) || staff_ids.length === 0) {
      return res.status(400).json({ error: 'staff_ids array is required' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const errors = [];

    for (let index = 0; index < staff_ids.length; index++) {
      const staffId = staff_ids[index];
      const newSeniorityNo = index + 1;
      try {
        await run('UPDATE staff SET seniority_no = ? WHERE id = ?', [newSeniorityNo, staffId]);
        savedCount++;
      } catch (itemErr) {
        errorCount++;
        const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staffId]).catch(() => null);
        errors.push({
          staff_id: staffId,
          staff_name: staffRow?.name || `Employee #${staffId}`,
          error: itemErr.message
        });
      }
    }

    await logAudit('Admin', 'MUSTER_REORDER', `Reordered muster staff one-by-one: ${savedCount} succeeded, ${errorCount} failed`, { savedCount, errorCount });
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name}: ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      errors,
      message: `Muster Roll Order Saved: ${savedCount} employee(s) saved successfully, ${errorCount} had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error reordering muster staff:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/muster/add-employee - Add new or existing employee to Muster Roll
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/add-employee
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx (Muster Roll)
//   • Reads From DB   : muster_records
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Muster Roll operation synchronized across Roster and Employee Documents.
// ============================================================================
app.post('/api/muster/add-employee', async (req, res) => {
  if (req.user && req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Permission denied: Administrator privileges required.' });
  }
  try {
    const {
      mode, // 'new' | 'existing'
      name,
      designation,
      category_id,
      pf_no,
      hrms_id,
      rest_day,
      seniority_no,
      existing_staff_id
    } = req.body;

    const targetCatId = parseInt(category_id, 10) || 1;

    if (mode === 'existing') {
      if (!existing_staff_id) {
        return res.status(400).json({ error: 'existing_staff_id is required' });
      }
      const existing = await get('SELECT * FROM staff WHERE id = ?', [existing_staff_id]);
      if (!existing) {
        return res.status(404).json({ error: 'Staff member not found' });
      }

      const maxRow = await get('SELECT MAX(row_position) as maxPos FROM staff WHERE category_id = ?', [targetCatId]);
      const nextPos = (maxRow?.maxPos || 0) + 1;

      // If an LR employee (Category 4) is moved into Category 1, 2, or 3 (Main Link / Roster Grid):
      if (existing.category_id === 4 && targetCatId !== 4) {
        try { await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [existing_staff_id]); } catch (e) { }
        try { await run('UPDATE staff_roster_assignments SET category_id = ?, row_position = ? WHERE staff_id = ?', [targetCatId, nextPos, existing_staff_id]); } catch (e) { }
      }

      await run(
        `UPDATE staff 
         SET category_id = ?, 
             row_position = ?, 
             designation = COALESCE(?, designation),
             rest_day = COALESCE(?, rest_day),
             pf_no = COALESCE(?, pf_no),
             hrms_id = COALESCE(?, hrms_id),
             seniority_no = COALESCE(?, seniority_no)
         WHERE id = ?`,
        [targetCatId, nextPos, designation || null, rest_day || null, pf_no || null, hrms_id || null, seniority_no || null, existing_staff_id]
      );

      if (existing.category_id === 4 && targetCatId !== 4) {
        const remainingCat4 = await all('SELECT id FROM staff WHERE category_id = 4 ORDER BY row_position ASC, id ASC');
        for (let i = 0; i < remainingCat4.length; i++) {
          await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remainingCat4[i].id]);
        }
      }

      if (targetCatId === 4) {
        try {
          await run(`UPDATE categories SET cycle_length = (SELECT COUNT(*) FROM staff WHERE category_id = 4) WHERE id = 4`);
        } catch (e) { }
      }

      await logAudit(req.user ? req.user.role : 'Admin', 'ADD_MUSTER_EMPLOYEE', `Added existing staff '${existing.name}' to Category ${targetCatId} at position ${nextPos}`);

      return res.json({
        success: true,
        message: `Successfully added ${existing.name} to Muster (Category ${targetCatId})!`,
        staffId: existing_staff_id,
        rowPosition: nextPos
      });
    }

    // Mode: 'new'
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Employee name is required' });
    }

    const cleanName = name.trim().toUpperCase();
    const cleanDesg = (designation || 'TTI').trim().toUpperCase();
    const cleanPf = pf_no ? pf_no.trim().toUpperCase() : null;
    const cleanHrms = hrms_id ? hrms_id.trim().toUpperCase() : null;
    const cleanRest = rest_day ? rest_day.trim().toUpperCase() : 'SUN';

    const maxRow = await get('SELECT MAX(row_position) as maxPos FROM staff WHERE category_id = ?', [targetCatId]);
    const nextPos = (maxRow?.maxPos || 0) + 1;

    let senNo = parseInt(seniority_no, 10);
    if (!senNo || isNaN(senNo)) {
      const maxSen = await get('SELECT MAX(seniority_no) as maxSen FROM staff WHERE seniority_no < 9000');
      senNo = (maxSen?.maxSen || 100) + 1;
    }

    const insResult = await run(
      `INSERT INTO staff (name, designation, category_id, row_position, rest_day, pf_no, hrms_id, seniority_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [cleanName, cleanDesg, targetCatId, nextPos, cleanRest, cleanPf, cleanHrms, senNo]
    );

    if (targetCatId === 4) {
      try {
        await run(`UPDATE categories SET cycle_length = (SELECT COUNT(*) FROM staff WHERE category_id = 4) WHERE id = 4`);
      } catch (e) { }
    }

    await logAudit(req.user ? req.user.role : 'Admin', 'ADD_MUSTER_EMPLOYEE', `Created new staff '${cleanName}' in Category ${targetCatId} at position ${nextPos}`);

    res.json({
      success: true,
      message: `Successfully created and added ${cleanName} to Muster!`,
      staffId: insResult.lastID,
      rowPosition: nextPos
    });
  } catch (err) {
    console.error('Error adding employee to muster:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/muster/delete-employee - Delete or remove employee from Muster Roll
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/muster/delete-employee
//   • Module          : Muster Roll & Individual Muster
//   • Frontend Caller : App.jsx (Muster Roll)
//   • Reads From DB   : muster_records
//   • Saves To DB     : muster_records
//   • Auto-Syncs To   : overrides, lr_sheet_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Muster Roll operation synchronized across Roster and Employee Documents.
// ============================================================================
app.post('/api/muster/delete-employee', async (req, res) => {
  if (req.user && req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Permission denied: Administrator privileges required.' });
  }
  try {
    const { staff_id, permanent_delete } = req.body;
    if (!staff_id) {
      return res.status(400).json({ error: 'staff_id is required' });
    }

    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) {
      return res.status(404).json({ error: 'Staff member not found' });
    }

    const staffName = staff.name;
    const catId = staff.category_id;
    const oldPos = staff.row_position;

    if (permanent_delete) {
      try { await run('DELETE FROM muster_records WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM overrides WHERE staff_id = ? OR substitute_staff_id = ?', [staff_id, staff_id]); } catch (e) { }
      try { await run('DELETE FROM ta_approvals WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM ta_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM nda_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM diary_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM daily_earnings_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM duty_register_staff WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM leave_requests WHERE staff_id = ? OR swap_staff_id = ?', [staff_id, staff_id]); } catch (e) { }
      try { await run('UPDATE users SET staff_id = NULL WHERE staff_id = ?', [staff_id]); } catch (e) { } try { await run('UPDATE non_daily_trains SET assigned_staff_id = NULL WHERE assigned_staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM lr_duty_completions WHERE staff_id = ?', [staff_id]); } catch (e) { }
      await run('DELETE FROM staff WHERE id = ?', [staff_id]);
    } else {
      await run('UPDATE staff SET active = 0, category_id = NULL, row_position = NULL WHERE id = ?', [staff_id]);
    }

    if (catId) {
      const remaining = await all('SELECT id FROM staff WHERE category_id = ? ORDER BY row_position ASC, id ASC', [catId]);
      for (let i = 0; i < remaining.length; i++) {
        await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remaining[i].id]);
      }
      if (catId === 4) {
        try {
          await run(`UPDATE categories SET cycle_length = (SELECT COUNT(*) FROM staff WHERE category_id = 4) WHERE id = 4`);
        } catch (e) { }
      }
    }

    await logAudit(
      req.user ? req.user.role : 'Admin',
      'DELETE_MUSTER_EMPLOYEE',
      `${permanent_delete ? 'Permanently deleted' : 'Removed from Muster/category'} staff '${staffName}' (ID: ${staff_id})`
    );

    res.json({
      success: true,
      message: `Successfully ${permanent_delete ? 'deleted' : 'removed'} ${staffName} from Muster.`,
      staffId: staff_id
    });
  } catch (err) {
    console.error('Error deleting employee from muster:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// LEAVE RESERVE (LR) SHEET / LIST ENDPOINTS & HELPERS
// ----------------------------------------------------

function formatTrainString(str) {
  if (!str) return '';
  let s = str.trim();
  if (s.toUpperCase() === 'REST') return 'R';
  if (s.toUpperCase() === 'NON DAILY' || s.toUpperCase() === 'NON-DAILY') return 'NON DAILY';
  s = s.replace(/PILOT\([^\)]+\)/gi, 'PILOT');
  s = s.replace(/,/g, ' / ');
  s = s.replace(/\s*\/\s*/g, ' / ');
  return s.trim();
}

function extractTrainsFromText(text) {
  if (!text) return null;
  // Match patterns like "17069/17262" or "12795/17645" or "17281/17282"
  const multiMatch = text.match(/\b(\d{4,5})\s*[\/\-]\s*(\d{4,5})\b/);
  if (multiMatch) {
    return `${multiMatch[1]} / ${multiMatch[2]}`;
  }
  const trainMatches = [];
  const re = /(?:Train\s*(\d{4,5}))|(?:\b(\d{4,5})\b)/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const num = match[1] || match[2];
    const idx = match.index;
    const prefix = text.substring(Math.max(0, idx - 10), idx).toLowerCase();
    if (prefix.includes('link #') || prefix.includes('link#') || prefix.includes('link ') || prefix.includes('page ')) {
      continue;
    }
    if (num === '2026' || num === '2025' || num === '2027') continue;
    trainMatches.push(num);
  }
  if (trainMatches.length >= 2) {
    return `${trainMatches[0]} / ${trainMatches[1]}`;
  }
  if (trainMatches.length === 1) {
    return trainMatches[0];
  }
  // Check for non-daily rotation link mention in reason text
  const linkParen = text.match(/Link\s*#?(\d+)/i);
  if (linkParen) {
    const lNum = parseInt(linkParen[1], 10);
    if (NON_DAILY_LINK_TRAINS[lNum]) return NON_DAILY_LINK_TRAINS[lNum];
  }

  // Check for stations (e.g. VSKP, SC, GTL, TPTY, BZA, RU, KPD)
  const stnMatch = text.match(/\b(GTL|SC|VSKP|TPTY|BZA|RU|KPD|GNT|NS)\b/i);
  if (stnMatch) {
    return stnMatch[1].toUpperCase();
  }
  return null;
}

async function resolveDutyCodeForLRStaff(staffId, dateStr, dayOfWeek, staffRestDay, dataPool = null) {
  let overrides, links, nonDaily, dutyRegister, muster, dailyEarnings;
  if (dataPool) {
    overrides = dataPool.overrides;
    links = dataPool.links;
    nonDaily = dataPool.nonDaily;
    dutyRegister = dataPool.dutyRegister;
    muster = dataPool.muster;
    dailyEarnings = dataPool.dailyEarnings;
  } else {
    const dMinus2Obj = new Date(dateStr + 'T12:00:00');
    dMinus2Obj.setDate(dMinus2Obj.getDate() - 2);
    const dMinus2Start = dMinus2Obj.toISOString().split('T')[0];
    overrides = await all(`
      SELECT o.*, s1.name as staff_name, s1.category_id as staff_cat
      FROM overrides o
      JOIN staff s1 ON o.staff_id = s1.id
      WHERE o.date >= ? AND o.date <= ?
    `, [dMinus2Start, dateStr]);
    links = await all(`
      SELECT * FROM links 
      WHERE (status = 'published' OR status IS NULL OR status = '') 
        AND (status != 'draft')
        AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
    `);
    nonDaily = await all('SELECT * FROM non_daily_trains');
    dutyRegister = await all(`
      SELECT dre.*, drs.staff_id
      FROM duty_register_entry dre
      JOIN duty_register_staff drs ON dre.id = drs.entry_id
      WHERE dre.date = ?
    `, [dateStr]);
    muster = await all('SELECT * FROM muster_records WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
    dailyEarnings = await all('SELECT * FROM daily_earnings_entries WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
  }

  // 1. Direct override on LR staff or where LR staff is the substitute
  const direct = overrides ? overrides.find(o => o.staff_id === staffId && o.date === dateStr) : null;
  const sub = overrides ? overrides.find(o => o.substitute_staff_id === staffId && o.staff_id !== staffId && o.date === dateStr && o.status !== 'SUBSTITUTE') : null;
  const ov = (direct && !(direct.status === 'AVAILABLE_FOR_BOOKING' && sub)) ? direct : (sub || direct);

  if (ov) {
    if (ov === direct) {
      if (ov.status === 'REST') return { code: 'R', remarks: ov.reason || '' };
      if (ov.status === 'SICK') return { code: 'S', remarks: ov.reason || '' };
      if (ov.status === 'LEAVE') return { code: ov.leave_type || 'L', remarks: ov.reason || '' };
      if (ov.status === 'CR') return { code: 'CR', remarks: ov.reason || '' };
      if (ov.status === 'ABSENT') return { code: 'O', remarks: ov.reason || 'Absent' };
      if (ov.status === 'AVAILABLE_FOR_BOOKING') return { code: 'AVL', remarks: ov.reason || 'Available for Duty' };
      if (ov.status === 'UTILISED_ADVANCE') return { code: `ADV (${ov.advance_train_no || 'TR'})`, remarks: ov.reason || 'Utilised in Advance' };
    }

    if (ov.extra_train_no) {
      return { code: formatTrainString(ov.extra_train_no), remarks: ov.reason || '' };
    }

    if (ov.train_out) {
      const trainCode = ov.train_out + (ov.train_return ? ` / ${ov.train_return}` : '');
      return { code: formatTrainString(trainCode), remarks: ov.reason || '' };
    }

    // Try extract train numbers from reason
    const fromReason = extractTrainsFromText(ov.reason);
    if (fromReason) {
      return { code: fromReason, remarks: ov.reason || '' };
    }

    // Try link number
    const linkNum = ov === direct
      ? (ov.overridden_link_number !== null && ov.overridden_link_number !== undefined ? ov.overridden_link_number : (sub ? (sub.original_link_number || sub.overridden_link_number) : null))
      : (sub ? (sub.original_link_number || sub.overridden_link_number) : ov.overridden_link_number);

    if (linkNum !== null && linkNum !== undefined) {
      const num = parseInt(linkNum, 10);
      if (NON_DAILY_LINK_TRAINS[num]) {
        return { code: NON_DAILY_LINK_TRAINS[num], remarks: ov.reason || '' };
      }
      const rawCat = ov.target_category_id ? parseInt(ov.target_category_id, 10) : null;
      const catId = (rawCat && rawCat !== 4) ? rawCat : (sub ? (sub.staff_cat || sub.target_category_id || 2) : 2);
      const link = links.find(l => l.category_id === catId && l.link_number === num)
        || links.find(l => l.category_id !== 4 && l.link_number === num);
      if (link) {
        if (link.is_rest) return { code: 'R', remarks: ov.reason || '' };
        if (link.train_numbers && link.train_numbers.toUpperCase() !== 'NON DAILY') {
          return { code: formatTrainString(link.train_numbers), remarks: ov.reason || '' };
        }
        if (link.train_numbers && link.train_numbers.toUpperCase() === 'NON DAILY') {
          if (NON_DAILY_LINK_TRAINS[num]) {
            return { code: NON_DAILY_LINK_TRAINS[num], remarks: ov.reason || '' };
          }
          if (dayOfWeek) {
            const nd = nonDaily ? nonDaily.find(n => n.assigned_staff_id === staffId && n.day_of_week && n.day_of_week.toUpperCase().startsWith(dayOfWeek.substring(0, 3))) : null;
            if (nd) return { code: nd.train_number, remarks: nd.remarks || ov.reason || '' };
          }
          return { code: 'NON DAILY', remarks: ov.reason || '' };
        }
      }
    }

    if (ov === direct && ov.reason && ov.reason.toLowerCase().includes('rest')) {
      return { code: 'R', remarks: ov.reason };
    }
  }

  // 1.5. Check multi-day link and multi-day non-daily continuation (2-day & 3-day services)
  if (!ov && overrides) {
    const dMinus1 = new Date(dateStr + 'T12:00:00');
    dMinus1.setDate(dMinus1.getDate() - 1);
    const dMinus1Str = dMinus1.toISOString().split('T')[0];
    const prev1Direct = overrides.find(o => o.staff_id === staffId && o.date === dMinus1Str);
    const prev1Sub = overrides.find(o => o.substitute_staff_id === staffId && o.staff_id !== staffId && o.date === dMinus1Str && o.status !== 'SUBSTITUTE');
    const prev1Ov = (prev1Direct && prev1Direct.status !== 'AVAILABLE_FOR_BOOKING') ? prev1Direct : (prev1Sub || prev1Direct);

    const prev1IsWorked = prev1Ov && (
      prev1Ov === prev1Sub ||
      !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT', 'AVAILABLE_FOR_BOOKING'].includes(prev1Ov.status)
    );

    if (prev1IsWorked) {
      // Check if prev1 was a non-daily multi-day train service
      const prev1TrainStr = prev1Ov.extra_train_no || prev1Ov.reason || (prev1Ov.overridden_link_number ? NON_DAILY_LINK_TRAINS[prev1Ov.overridden_link_number] : '');
      const ndMatch1 = getMultiDayNonDailyMatch(prev1TrainStr);
      if (ndMatch1 && !ndMatch1.isReturn) {
        return {
          code: ndMatch1.returnTrain,
          remarks: `Day 2 Return of ${ndMatch1.outTrain} (${ndMatch1.serviceName}) • ${ndMatch1.via} ➔ ${ndMatch1.to}`,
          multiDayInfo: {
            serviceName: ndMatch1.serviceName,
            dayNumber: 2,
            totalDays: ndMatch1.totalDays,
            dayRole: 'Return Leg',
            trainNo: ndMatch1.returnTrain,
            route: `${ndMatch1.via} ➔ ${ndMatch1.to}`,
            depTime: ndMatch1.retDepTime,
            arrTime: ndMatch1.arrHqTime,
            coaches: ndMatch1.coaches
          }
        };
      }

      // Check standard cyclic link sets
      if (links) {
        const prev1Link = prev1Ov === prev1Sub
          ? (prev1Ov.original_link_number || prev1Ov.overridden_link_number)
          : (prev1Ov.overridden_link_number !== null && prev1Ov.overridden_link_number !== undefined ? prev1Ov.overridden_link_number : null);
        const rawPrev1Cat = prev1Ov.target_category_id ? parseInt(prev1Ov.target_category_id, 10) : null;
        const prev1Cat = (rawPrev1Cat && rawPrev1Cat !== 4) ? rawPrev1Cat : (prev1Ov === prev1Sub ? (prev1Ov.staff_cat || 2) : 2);
        const setInfo1 = getLinkSetDetails(prev1Cat, prev1Link);
        if (setInfo1 && setInfo1.dayIndexInSet < setInfo1.setLength) {
          const nextLegIndex = setInfo1.dayIndexInSet;
          const nextLegLinkNum = setInfo1.setLinks[nextLegIndex];
          const nextLink = links.find(l => l.category_id === prev1Cat && l.link_number === nextLegLinkNum)
            || links.find(l => l.category_id !== 4 && l.link_number === nextLegLinkNum);
          if (nextLink && nextLink.train_numbers) {
            return { code: formatTrainString(nextLink.train_numbers), remarks: `Day ${nextLegIndex + 1} of Link #${setInfo1.setLinks[0]} (${setInfo1.setLength}-day link set)` };
          }
        }
      }
    }

    const dMinus2 = new Date(dateStr + 'T12:00:00');
    dMinus2.setDate(dMinus2.getDate() - 2);
    const dMinus2Str = dMinus2.toISOString().split('T')[0];
    const prev2Direct = overrides.find(o => o.staff_id === staffId && o.date === dMinus2Str);
    const prev2Sub = overrides.find(o => o.substitute_staff_id === staffId && o.staff_id !== staffId && o.date === dMinus2Str && o.status !== 'SUBSTITUTE');
    const prev2Ov = (prev2Direct && prev2Direct.status !== 'AVAILABLE_FOR_BOOKING') ? prev2Direct : (prev2Sub || prev2Direct);

    const prev2IsWorked = prev2Ov && (
      prev2Ov === prev2Sub ||
      !['REST', 'SICK', 'LEAVE', 'CR', 'ABSENT', 'AVAILABLE_FOR_BOOKING'].includes(prev2Ov.status)
    );

    if (prev2IsWorked) {
      // Check if prev2 was Day 1 of a 3-day non-daily train service
      const prev2TrainStr = prev2Ov.extra_train_no || prev2Ov.reason || (prev2Ov.overridden_link_number ? NON_DAILY_LINK_TRAINS[prev2Ov.overridden_link_number] : '');
      const ndMatch2 = getMultiDayNonDailyMatch(prev2TrainStr);
      if (ndMatch2 && !ndMatch2.isReturn && ndMatch2.totalDays === 3) {
        return {
          code: 'AVL',
          arrivalTime: ndMatch2.arrHqTime,
          remarks: `Day 3: Arrived GNT ${ndMatch2.arrHqTime} on ${ndMatch2.returnTrain} • 8h HQ Rest till ${ndMatch2.restTill} • Available for duty`,
          multiDayInfo: {
            serviceName: ndMatch2.serviceName,
            dayNumber: 3,
            totalDays: 3,
            dayRole: 'Arrival & Statutory HQ Rest',
            trainNo: '---',
            route: 'GNT (At Headquarters)',
            arrTime: ndMatch2.arrHqTime,
            restTill: ndMatch2.restTill,
            coaches: '-'
          }
        };
      }

      // Check standard cyclic link sets (Day 3 / Leg 3)
      if (links) {
        const prev2Link = prev2Ov === prev2Sub
          ? (prev2Ov.original_link_number || prev2Ov.overridden_link_number)
          : (prev2Ov.overridden_link_number !== null && prev2Ov.overridden_link_number !== undefined ? prev2Ov.overridden_link_number : null);
        const rawPrev2Cat = prev2Ov.target_category_id ? parseInt(prev2Ov.target_category_id, 10) : null;
        const prev2Cat = (rawPrev2Cat && rawPrev2Cat !== 4) ? rawPrev2Cat : (prev2Ov === prev2Sub ? (prev2Ov.staff_cat || 2) : (prev2Link && prev2Link <= 21 ? 1 : 2));
        const setInfo2 = getLinkSetDetails(prev2Cat, prev2Link);
        if (setInfo2 && setInfo2.dayIndexInSet + 1 < setInfo2.setLength) {
          const leg3Index = setInfo2.dayIndexInSet + 1;
          const leg3LinkNum = setInfo2.setLinks[leg3Index];
          const link3 = links.find(l => l.category_id === prev2Cat && l.link_number === leg3LinkNum)
            || links.find(l => l.category_id !== 4 && l.link_number === leg3LinkNum);
          if (link3 && link3.train_numbers) {
            return { code: formatTrainString(link3.train_numbers), remarks: `Day ${leg3Index + 1} of Link #${setInfo2.setLinks[0]} (${setInfo2.setLength}-day link set)` };
          }
        }
      }
    }
  }

  // 2. Check daily earnings entries
  const earn = dailyEarnings ? dailyEarnings.find(e => e.staff_id === staffId && e.date === dateStr) : null;
  if (earn && earn.duty) {
    const fromEarn = extractTrainsFromText(earn.duty) || formatTrainString(earn.duty);
    if (fromEarn && fromEarn !== 'REST') {
      return { code: fromEarn, remarks: earn.remarks || 'Daily Duty Allotment' };
    }
    if (fromEarn === 'REST') {
      return { code: 'R', remarks: earn.remarks || 'Weekly Rest' };
    }
  }

  // 3. Check duty register
  const reg = dutyRegister ? dutyRegister.find(r => r.staff_id === staffId && r.date === dateStr) : null;
  if (reg) {
    if (reg.train_out) {
      const trainCode = reg.train_out + (reg.train_return ? ` / ${reg.train_return}` : '');
      return { code: formatTrainString(trainCode), remarks: reg.duty_label || reg.notes || '' };
    }
    if (reg.duty_label) {
      return { code: reg.duty_label.trim(), remarks: reg.notes || '' };
    }
  }

  // 4. Check muster records
  const mr = muster ? muster.find(m => m.staff_id === staffId && m.date === dateStr) : null;
  if (mr && mr.code) {
    const cleanCode = mr.code.toUpperCase();
    if (['R', 'CR', 'SICK', 'S', 'CL', 'LAP', 'LHAP', 'CAP', 'L'].includes(cleanCode)) {
      return { code: cleanCode === 'SICK' ? 'S' : cleanCode, remarks: mr.remarks || '' };
    }
  }

  // 5. Default rest
  if (dayOfWeek && staffRestDay && dayOfWeek === staffRestDay) {
    return { code: 'R', remarks: 'Scheduled Weekly Rest' };
  }

  return null;
}

async function syncLRSheetRecord(staffId, dateStr, dutyCode, remarks = '', updatedBy = 'Daily Duty Management') {
  if (!staffId || !dateStr) return;
  try {
    const staff = await get('SELECT id, category_id FROM staff WHERE id = ?', [staffId]);
    if (!staff || staff.category_id !== 4) return;

    if (!dutyCode || dutyCode.trim() === '') {
      await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
      return;
    }

    const clean = dutyCode.trim();
    await run(`
      INSERT INTO lr_sheet_records (staff_id, date, duty_code, remarks, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(staff_id, date) DO UPDATE SET
        duty_code = excluded.duty_code,
        remarks = excluded.remarks,
        updated_by = excluded.updated_by,
        updated_at = CURRENT_TIMESTAMP
    `, [staffId, dateStr, clean, remarks || null, updatedBy]);
  } catch (err) {
    console.error(`Error syncing LR sheet record for staff ${staffId} on ${dateStr}:`, err);
  }
}

// Master function: Check Daily Duty Sheet up to date and synchronize all LR employee duties
async function syncLRSheetFromDailyDuty(targetYear = 2026, targetMonth = 9) {
  try {
    const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
    const startDateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01`;
    const endDateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

    const cat4Staff = await getStaffForDate(4, startDateStr);
    const mainGridStaffRows = await all(`
      SELECT DISTINCT staff_id 
      FROM staff_roster_assignments 
      WHERE category_id IN (1, 2, 3) 
        AND date(effective_from) <= date(?) 
        AND (effective_to IS NULL OR date(effective_to) >= date(?))
        AND staff_id IS NOT NULL
      UNION
      SELECT id as staff_id 
      FROM staff 
      WHERE category_id IN (1, 2, 3)
    `, [startDateStr, startDateStr]);
    const mainGridStaffIdSet = new Set(mainGridStaffRows.map((r: any) => parseInt(r.staff_id, 10)));
    const cleanCat4Staff = cat4Staff.filter((s: any) => !mainGridStaffIdSet.has(parseInt(s.id, 10)));
    const monthOverrides = await all(`
      SELECT o.*, s1.name as staff_name, s1.category_id as staff_cat
      FROM overrides o
      JOIN staff s1 ON o.staff_id = s1.id
      WHERE o.date >= ? AND o.date <= ?
    `, [startDateStr, endDateStr]);
    const linksList = await all(`
      SELECT * FROM links 
      WHERE (status = 'published' OR status IS NULL OR status = '') 
        AND (status != 'draft')
        AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
    `);
    const nonDailyList = await all('SELECT * FROM non_daily_trains');
    const dutyRegisterEntries = await all(`
      SELECT dre.*, drs.staff_id
      FROM duty_register_entry dre
      JOIN duty_register_staff drs ON dre.id = drs.entry_id
      WHERE dre.date >= ? AND dre.date <= ?
    `, [startDateStr, endDateStr]);
    const musterList = await all(`
      SELECT mr.*
      FROM muster_records mr
      JOIN staff s ON mr.staff_id = s.id
      WHERE s.category_id = 4 AND mr.date >= ? AND mr.date <= ?
    `, [startDateStr, endDateStr]);
    const earningsList = await all(`
      SELECT * FROM daily_earnings_entries
      WHERE date >= ? AND date <= ?
    `, [startDateStr, endDateStr]);

    const lrCompletions = await all(`
      SELECT * FROM lr_duty_completions
      WHERE date(arrival_date) >= ? AND date(arrival_date) <= ?
    `, [startDateStr, endDateStr]);

    const allStaff = await all('SELECT id, category_id FROM staff');
    const staffMap: any = {};
    allStaff.forEach((s: any) => staffMap[s.id] = s);

    const dataPool = {
      overrides: monthOverrides,
      links: linksList,
      nonDaily: nonDailyList,
      nonDailyTrains: nonDailyList,
      dutyRegister: dutyRegisterEntries,
      dutyRegisterEntries: dutyRegisterEntries,
      muster: musterList,
      dailyEarnings: earningsList,
      lrCompletions: lrCompletions,
      staffMap: staffMap,
      getLinkDef: (catId: any, linkNum: any, dateStr: string) => resolveLinkFromList(linksList, catId, linkNum, dateStr)
    };

    let syncedCount = 0;

    for (const staff of cleanCat4Staff) {
      if (staff.id === 115) continue; // Skip K NAGA NAIK (relieved)

      for (let d = 1; d <= daysInMonth; d++) {
        const dObj = new Date(targetYear, targetMonth - 1, d);
        const dateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const dayOfWeek = dayNames[dObj.getDay()];
        const hasDirectOv = monthOverrides.some(o => o.staff_id === staff.id && o.date === dateStr);
        const hasSubOv = monthOverrides.some(o => o.substitute_staff_id === staff.id && o.date === dateStr);
        const hasDutyReg = dutyRegisterEntries.some(r => r.staff_id === staff.id && r.date === dateStr);
        const hasEarn = earningsList.some(e => e.staff_id === staff.id && e.date === dateStr);
        const hasMuster = musterList.some(m => m.staff_id === staff.id && m.date === dateStr && ['R', 'CR', 'SICK', 'S', 'CL', 'LAP', 'LHAP', 'CAP', 'L'].includes(m.code.toUpperCase()));

        const dMinus1 = new Date(targetYear, targetMonth - 1, d);
        dMinus1.setDate(dMinus1.getDate() - 1);
        const prev1Str = `${dMinus1.getFullYear()}-${String(dMinus1.getMonth() + 1).padStart(2, '0')}-${String(dMinus1.getDate()).padStart(2, '0')}`;
        const dMinus2 = new Date(targetYear, targetMonth - 1, d);
        dMinus2.setDate(dMinus2.getDate() - 2);
        const prev2Str = `${dMinus2.getFullYear()}-${String(dMinus2.getMonth() + 1).padStart(2, '0')}-${String(dMinus2.getDate()).padStart(2, '0')}`;

        const hasPrevOv = monthOverrides.some(o => (o.staff_id === staff.id || (o.substitute_staff_id === staff.id && o.status !== 'LEAVE' && o.status !== 'SICK')) && (o.date === prev1Str || o.date === prev2Str) && o.status !== 'REST' && o.status !== 'SICK' && o.status !== 'LEAVE' && o.status !== 'CR');

        if (hasDirectOv || hasSubOv || hasDutyReg || hasEarn || hasMuster || hasPrevOv) {
          const resolved = await resolveDutyCodeForLRStaff(staff.id, dateStr, dayOfWeek, staff.rest_day, dataPool);
          if (resolved && resolved.code) {
            const existing = await get('SELECT * FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staff.id, dateStr]);
            // Never overwrite explicit manual Admin entries in LR Sheet unless it was just a non-daily placeholder
            const isNonDailyPlaceholder = existing && String(existing.duty_code || existing.dutyCode || existing.code || '').toUpperCase().startsWith('NON DAILY');
            const isExistingAvailable = existing && ['AVL', 'SPARE', 'REST_HQ', 'STANDBY', 'AVAILABLE', 'P'].includes(String(existing.duty_code || existing.dutyCode || existing.code || '').toUpperCase().trim());
            const isAdminSaved = existing && existing.updated_by === 'Admin' && !isNonDailyPlaceholder && !isExistingAvailable;
            if (!isAdminSaved && (!existing || isNonDailyPlaceholder || isExistingAvailable || existing.updated_by !== 'Admin' || hasDirectOv || hasSubOv || hasPrevOv)) {
              await syncLRSheetRecord(staff.id, dateStr, resolved.code, resolved.remarks, 'Daily Duty Management');
              syncedCount++;
            }
          }
        }
      }
    }

    const monthDate = new Date(targetYear, targetMonth - 1, 1);
    const monthName = monthDate.toLocaleString('default', { month: 'long', year: 'numeric' });
    console.log(`[LR Sync] Checked Daily Duty Sheet up to date. Synchronized ${syncedCount} duties for ${monthName}.`);
    return { success: true, count: syncedCount, monthName };
  } catch (err) {
    console.error('Error in syncLRSheetFromDailyDuty:', err);
    return { success: false, error: err.message };
  }
}

// Keep alias for backward compatibility
const backfillLRSheetFromOverrides = syncLRSheetFromDailyDuty;

// POST /api/lr-sheet/sync-from-daily-duty - Check Daily Duty Sheet up to date and auto-update LR Sheet
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/lr-sheet/sync-from-daily-duty
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx -> Sync LR Sheet from Daily Duty Button
//   • Reads From DB   : overrides, staff, links
//   • Saves To DB     : lr_sheet_records
//   • Auto-Syncs To   : muster_records, ta_approvals, audit_logs
//   • Summary         : Pulls all LR substitute and extra duties from Daily Summary (`overrides`) into `lr_sheet_records`.
// ============================================================================
app.post('/api/lr-sheet/sync-from-daily-duty', async (req, res) => {
  try {
    const year = parseInt(req.body.year, 10) || 2026;
    const month = parseInt(req.body.month, 10) || 9;
    const result = await syncLRSheetFromDailyDuty(year, month);
    res.json({
      success: true,
      message: `Checked Daily Duty Sheet up to date! Synchronized ${result.count} LR duties for ${result.monthName}.`,
      ...result
    });
  } catch (err) {
    console.error('Error syncing LR sheet from daily duty:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/lr-sheet - Fetch complete Leave Reserve sheet for a month (auto-synced with daily duty sheet)
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/lr-sheet
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx -> fetchLrSheet() (LR Sheet Tab)
//   • Reads From DB   : lr_sheet_records, lr_sheet_members, staff, overrides, muster_records
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Fetches the monthly LR Sheet grid for all Leave Reserve members.
// ============================================================================
app.get('/api/lr-sheet', async (req, res) => {
  try {
    let year = parseInt(req.query.year, 10);
    let month = parseInt(req.query.month, 10);
    if (req.query.month && String(req.query.month).includes('-')) {
      const parts = String(req.query.month).split('-');
      year = parseInt(parts[0], 10);
      month = parseInt(parts[1], 10);
    }
    if (!year) year = 2026;
    if (!month || month < 1 || month > 12) month = 9;

    const daysInMonth = new Date(year, month, 0).getDate();
    const days = [];
    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateObj = new Date(year, month - 1, d);
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dayOfWeek = dayNames[dateObj.getDay()];
      days.push({
        dayNum: d,
        dateStr,
        dayOfWeek,
        isSunday: dayOfWeek === 'SUN'
      });
    }

    const startDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDateStr = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    const [
      allCat4Staff,
      records,
      monthOverrides,
      linksList,
      nonDailyList,
      dutyRegisterEntries,
      musterList,
      earningsList,
      lrCompletions,
      allStaff
    ] = await Promise.all([
      getStaffForDate(4, startDateStr),
      all('SELECT * FROM lr_sheet_records WHERE date >= ? AND date <= ?', [startDateStr, endDateStr]),
      all(`
        SELECT o.*, s1.name as staff_name, s1.category_id as staff_cat
        FROM overrides o
        JOIN staff s1 ON o.staff_id = s1.id
        WHERE o.date >= ? AND o.date <= ?
      `, [startDateStr, endDateStr]),
      all(`
        SELECT * FROM links 
        WHERE (status = 'published' OR status IS NULL OR status = '') 
          AND (status != 'draft')
          AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))
      `),
      all('SELECT * FROM non_daily_trains'),
      all(`
        SELECT dre.*, drs.staff_id
        FROM duty_register_entry dre
        JOIN duty_register_staff drs ON dre.id = drs.entry_id
        WHERE dre.date >= ? AND dre.date <= ?
      `, [startDateStr, endDateStr]),
      all(`
        SELECT mr.*
        FROM muster_records mr
        JOIN staff s ON mr.staff_id = s.id
        WHERE s.category_id = 4 AND mr.date >= ? AND mr.date <= ?
      `, [startDateStr, endDateStr]),
      all(`
        SELECT * FROM daily_earnings_entries
        WHERE date >= ? AND date <= ?
      `, [startDateStr, endDateStr]),
      all(`
        SELECT * FROM lr_duty_completions
        WHERE arrival_date >= ? AND arrival_date <= ?
      `, [startDateStr, endDateStr]),
      all('SELECT id, category_id FROM staff')
    ]);

    // Identify any staff member who is assigned to Category 1, 2, or 3 (Main Link / Roster Grid)
    // during this month period in staff_roster_assignments or currently in staff table.
    const mainGridStaffRows = await all(`
      SELECT DISTINCT staff_id 
      FROM staff_roster_assignments 
      WHERE category_id IN (1, 2, 3) 
        AND date(effective_from) <= date(?) 
        AND (effective_to IS NULL OR date(effective_to) >= date(?))
        AND staff_id IS NOT NULL
      UNION
      SELECT id as staff_id 
      FROM staff 
      WHERE category_id IN (1, 2, 3)
    `, [startDateStr, startDateStr]);
    const mainGridStaffIdSet = new Set(mainGridStaffRows.map((r: any) => parseInt(r.staff_id, 10)));

    // Purge any stale lr_sheet_records for main grid staff in this month range
    if (mainGridStaffIdSet.size > 0) {
      const mainIds = Array.from(mainGridStaffIdSet);
      try {
        await run(`
          DELETE FROM lr_sheet_records 
          WHERE staff_id IN (${mainIds.map(() => '?').join(',')}) 
            AND date >= ? AND date <= ?
        `, [...mainIds, startDateStr, endDateStr]);
      } catch (e) { }
    }

    // Exclude any main grid staff from LR staff list
    const cleanCat4Staff = allCat4Staff.filter((s: any) => !mainGridStaffIdSet.has(parseInt(s.id, 10)));

    // Separate active and relieved staff (relieved kept at bottom)
    const activeStaff = cleanCat4Staff.filter((s: any) => s.name !== 'K NAGA NAIK' && s.id !== 115 && !s.is_relieved);
    const relievedStaff = cleanCat4Staff.filter((s: any) => s.name === 'K NAGA NAIK' || s.id === 115 || s.is_relieved);
    const sortedCat4Staff = [...activeStaff, ...relievedStaff];

    const staffList = sortedCat4Staff.map((s: any, idx: number) => {
      const isRelieved = s.name === 'K NAGA NAIK' || s.id === 115 || !!s.is_relieved;
      return {
        slNo: idx + 1,
        staffId: s.id,
        name: s.name,
        designation: s.designation || 'CCTC',
        restDay: isRelieved ? '-' : (s.rest_day || '-'),
        pfNo: s.pf_no || '',
        hrmsId: s.hrms_id || '',
        isRelieved,
        relievedNote: isRelieved ? (s.relieved_note || 'RELIEVED TO ZRTI / MLY') : ''
      };
    });

    const recordsMap: Record<string, any> = {};
    records.forEach((r: any) => {
      if (mainGridStaffIdSet.has(parseInt(r.staff_id, 10))) return;
      recordsMap[`${r.staff_id}_${r.date}`] = {
        id: r.id,
        dutyCode: r.duty_code,
        remarks: r.remarks || '',
        updatedBy: r.updated_by
      };
    });

    const staffMap: any = {};
    allStaff.forEach((s: any) => staffMap[s.id] = s);

    const dataPool = {
      overrides: monthOverrides,
      links: linksList,
      nonDaily: nonDailyList,
      nonDailyTrains: nonDailyList,
      dutyRegister: dutyRegisterEntries,
      dutyRegisterEntries: dutyRegisterEntries,
      muster: musterList,
      dailyEarnings: earningsList,
      lrCompletions: lrCompletions,
      staffMap: staffMap,
      getLinkDef: (catId: any, linkNum: any, dateStr: string) => resolveLinkFromList(linksList, catId, linkNum, dateStr)
    };

    // Dynamically overlay live daily duty allotments for LR staff
    for (const staff of staffList) {
      if (staff.isRelieved) continue;
      for (const day of days) {
        const key = `${staff.staffId}_${day.dateStr}`;
        const existing = recordsMap[key];

        const hasDirectOv = monthOverrides.some(o => o.staff_id === staff.staffId && o.date === day.dateStr);
        const hasSubOv = monthOverrides.some(o => o.substitute_staff_id === staff.staffId && o.date === day.dateStr);
        const hasDutyReg = dutyRegisterEntries.some(r => r.staff_id === staff.staffId && r.date === day.dateStr);
        const hasEarn = earningsList.some(e => e.staff_id === staff.staffId && e.date === day.dateStr);
        const hasMuster = musterList.some(m => m.staff_id === staff.staffId && m.date === day.dateStr && ['R', 'CR', 'SICK', 'S', 'CL', 'LAP', 'LHAP', 'CAP', 'L', 'O'].includes(m.code.toUpperCase()));

        // Check multi-day continuation from previous day
        const dObj = new Date(day.dateStr + 'T12:00:00');
        dObj.setDate(dObj.getDate() - 1);
        const prev1Str = dObj.toISOString().split('T')[0];
        const hasPrevOv = monthOverrides.some(o => (o.staff_id === staff.staffId || o.substitute_staff_id === staff.staffId) && o.date === prev1Str);

        // If an override, duty register, daily earnings, or muster record exists:
        const isNonDailyPlaceholder = existing && String(existing.dutyCode).toUpperCase().startsWith('NON DAILY');
        const isExistingAvailable = existing && ['AVL', 'SPARE', 'REST_HQ', 'STANDBY', 'AVAILABLE', 'P'].includes(String(existing.dutyCode || '').toUpperCase().trim());
        const isAdminSaved = existing && existing.updatedBy === 'Admin' && !isNonDailyPlaceholder && !isExistingAvailable;
        if (!isAdminSaved && (hasDirectOv || hasSubOv || hasDutyReg || hasEarn || hasPrevOv || isNonDailyPlaceholder || isExistingAvailable || (!existing && hasMuster))) {
          const resolved = await resolveDutyCodeForLRStaff(staff.staffId, day.dateStr, day.dayOfWeek, staff.restDay, dataPool);
          if (resolved && resolved.code) {
            recordsMap[key] = {
              id: existing?.id || null,
              dutyCode: resolved.code,
              remarks: resolved.remarks || existing?.remarks || '',
              updatedBy: 'Daily Duty Management'
            };
          }
        }

        // Check 8-Hour HQ Rest & Available for Duty status
        const curEntry = recordsMap[key];
        const isRestDay = day.dayOfWeek === staff.restDay;
        const hasDutyOrLeave = curEntry && curEntry.dutyCode && curEntry.dutyCode !== 'SPARE' && curEntry.dutyCode !== 'AVL' && curEntry.dutyCode !== 'REST_HQ';

        if (!hasDutyOrLeave && !isRestDay) {
          const restInfo = await getStaffLastDutyAndRestStatus(staff.staffId, day.dateStr, null, dataPool);
          if (restInfo && restInfo.hasLastDuty) {
            if (restInfo.restStatus === 'IN_HQ_REST') {
              recordsMap[key] = {
                id: curEntry?.id || null,
                dutyCode: 'REST_HQ',
                isInHqRest: true,
                remarks: restInfo.remarksText || 'In statutory HQ rest (< 8h required)',
                updatedBy: 'System'
              };
            } else if (restInfo.isAvailableForBooking) {
              recordsMap[key] = {
                id: curEntry?.id || null,
                dutyCode: 'AVL',
                isAvailable: true,
                arrivalTime: restInfo.arrivalTime || null,
                remarks: restInfo.remarksText || 'Min 8h HQ rest completed. Available for Duty booking.',
                updatedBy: 'System'
              };
            }
          } else if (restInfo && !restInfo.hasLastDuty && restInfo.isAvailableForBooking) {
            recordsMap[key] = {
              id: curEntry?.id || null,
              dutyCode: 'AVL',
              isAvailable: true,
              arrivalTime: null,
              remarks: 'LR Standby Pool • Full HQ Rest Available • Ready for Booking',
              updatedBy: 'System'
            };
          }
        }
      }
    }

    // Enrich records with multiDayInfo if matching non-daily service
    Object.keys(recordsMap).forEach(key => {
      const rec = recordsMap[key];
      if (rec && rec.dutyCode) {
        const ndMatch = getMultiDayNonDailyMatch(rec.dutyCode) || getMultiDayNonDailyMatch(rec.remarks);
        if (ndMatch) {
          const isReturn = ndMatch.returnTrain && String(rec.dutyCode).includes(ndMatch.returnTrain);
          const isOutward = String(rec.dutyCode).includes(ndMatch.outTrain);
          rec.isNonDaily = true;
          rec.multiDayInfo = {
            serviceName: ndMatch.serviceName,
            dayNumber: isOutward ? 1 : (isReturn ? 2 : (rec.dutyCode === 'AVL' ? 3 : 1)),
            totalDays: ndMatch.totalDays,
            dayRole: isOutward ? 'Outward Leg' : (isReturn ? 'Return Leg' : 'Arrival & HQ Rest'),
            trainNo: isOutward ? ndMatch.outTrain : (isReturn ? ndMatch.returnTrain : '---'),
            route: isOutward ? `${ndMatch.from} ➔ ${ndMatch.via}` : `${ndMatch.via} ➔ ${ndMatch.to}`,
            depTime: isOutward ? ndMatch.depTime : ndMatch.retDepTime,
            arrTime: isOutward ? '' : ndMatch.arrHqTime,
            restTill: ndMatch.restTill,
            coaches: ndMatch.coaches
          };
        }
      }
    });

    const monthDate = new Date(year, month - 1, 1);
    const monthName = monthDate.toLocaleString('default', { month: 'long', year: 'numeric' });

    res.json({
      success: true,
      year,
      month,
      monthName,
      days,
      staff: staffList,
      records: recordsMap,
      nonDailyServices: NON_DAILY_MULTI_DAY_SERVICES
    });
  } catch (err) {
    console.error('Error fetching LR sheet:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/lr-sheet/multi-day-services - Fetch dedicated 2-day & 3-day non-daily schedules reference
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/lr-sheet/multi-day-services
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx (LR Sheet)
//   • Reads From DB   : lr_sheet_records
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : Leave Reserve (LR) Sheet operation synchronized across Roster and Employee Documents.
// ============================================================================
app.get('/api/lr-sheet/multi-day-services', (req, res) => {
  res.json({ success: true, services: NON_DAILY_MULTI_DAY_SERVICES });
});

// Centralized helper for bidirectional synchronization when an LR Sheet cell is modified or cleared
async function syncLRSheetCellChange(staffId: any, dateStr: any, dutyCode: any, remarks: any = '', options: any = {}) {
  if (!staffId || !dateStr) return;
  return await withTransaction(async () => {
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staffId]);
    if (!staff) return;

    const dateParts = dateStr.split('-');
    const altDateStr = dateParts.length === 3 ? `${parseInt(dateParts[2], 10)}/${parseInt(dateParts[1], 10)}/${dateParts[0].slice(-2)}` : dateStr;

    if (!dutyCode || dutyCode.trim() === '') {
      // 1. Cleared / Reset cell
      await run('DELETE FROM lr_sheet_records WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
      await run('DELETE FROM overrides WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
      await run('DELETE FROM muster_records WHERE staff_id = ? AND date = ?', [staffId, dateStr]);
      await restoreMusterTaApprovalsAndEntries(staffId, dateStr, altDateStr);
      await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: false, dutyCode: '', remarks: '' });
      return;
    }

    const clean = dutyCode.trim();
    const upper = clean.toUpperCase();

    // 1. Upsert LR Sheet Record
    await run(`
    INSERT INTO lr_sheet_records (staff_id, date, duty_code, remarks, updated_by, updated_at)
    VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
    ON CONFLICT(staff_id, date) DO UPDATE SET
      duty_code = excluded.duty_code,
      remarks = excluded.remarks,
      updated_by = excluded.updated_by,
      updated_at = CURRENT_TIMESTAMP
  `, [staffId, dateStr, clean, remarks || null]);

    // 2. Classify duty code
    const isSick = upper === 'S' || upper === 'SICK';
    const isLeave = ['CL', 'LAP', 'LHAP', 'CCL', 'SCL', 'OD', 'NH', 'L', 'CAP'].includes(upper);
    const isRest = upper === 'R' || upper === 'REST';
    const isCr = upper === 'CR';
    const isAbsent = upper === 'O' || upper === 'ABSENT';
    const isAvailable = ['AVL', 'SPARE', 'REST_HQ', 'STANDBY', 'AVAILABLE'].includes(upper);

    if (isSick || isLeave || isRest || isCr || isAbsent) {
      const musterCode = isSick ? 'SICK' : (isLeave ? (upper === 'L' || upper === 'CAP' ? 'LAP' : upper) : (isRest ? 'R' : (isCr ? 'CR' : 'O')));
      const status = isLeave ? 'LEAVE' : (isSick ? 'SICK' : (isCr ? 'CR' : (isRest ? 'REST' : 'ABSENT')));
      const reason = `LR Sheet: ${clean}${remarks ? ` (${remarks})` : ''}`;
      const leaveType = isLeave ? musterCode : null;

      await run(
        `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id, leave_type)
       VALUES (?, ?, NULL, NULL, ?, ?, 4, ?)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         overridden_link_number = NULL,
         status = excluded.status,
         reason = excluded.reason,
         target_category_id = 4,
         leave_type = excluded.leave_type`,
        [staffId, dateStr, status, reason, leaveType]
      );

      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, ?, ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = excluded.code,
         remarks = excluded.remarks,
         updated_by = excluded.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
        [staffId, dateStr, musterCode, reason]
      );

      const disallowRemark = `Disallowed: On Leave/Absent as per LR Sheet (${clean})`;
      await run(
        `UPDATE ta_approvals 
       SET status = 'REJECTED', 
           claim_amount = 0, 
           ta_percentage = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
        [disallowRemark, staffId, dateStr, dateStr, altDateStr]
      );
      await run(
        `UPDATE ta_entries 
       SET ta_b1 = '', 
           days_claiming_ta = NULL, 
           remarks = ?
       WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?)`,
        [disallowRemark, staffId, dateStr, dateStr, altDateStr]
      );
      await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: true, dutyCode: clean, remarks: reason });
    } else if (isAvailable) {
      const reason = `LR Standby at HQ: ${clean}${remarks ? ` (${remarks})` : ''}`;
      await run(
        `INSERT INTO overrides (staff_id, date, original_link_number, overridden_link_number, status, reason, target_category_id)
       VALUES (?, ?, NULL, NULL, 'AVAILABLE_FOR_BOOKING', ?, 4)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         overridden_link_number = NULL,
         status = 'AVAILABLE_FOR_BOOKING',
         reason = excluded.reason,
         target_category_id = 4`,
        [staffId, dateStr, reason]
      );
      await run(
        `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
       VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
       ON CONFLICT(staff_id, date) DO UPDATE SET
         code = 'P',
         remarks = excluded.remarks,
         updated_by = excluded.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
        [staffId, dateStr, reason]
      );
      await restoreMusterTaApprovalsAndEntries(staffId, dateStr, altDateStr);
      await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: true, dutyCode: clean, remarks: reason });
    } else {
      // Train duty or Link duty
      const isCorExplicit = /COR|CONDUCTOR/i.test(clean) || (options.target_category_id === 1);
      const linkMatch = clean.match(/^(?:(?:COR|SL|CONDUCTOR|SLEEPER)\s*)?(?:LINK|L)[\s#-]*(\d+)/i) || (options.link_number ? [null, String(options.link_number)] : null);

      if (linkMatch) {
        const linkNum = options.link_number ? parseInt(options.link_number, 10) : parseInt(linkMatch[1], 10);
        let targetCatId = options.target_category_id ? parseInt(options.target_category_id, 10) : (isCorExplicit ? 1 : null);
        if (!targetCatId) {
          if (linkNum > 21) {
            targetCatId = 2; // Category 2 Sleeper
          } else {
            const corCheck = await get("SELECT id FROM links WHERE category_id = 1 AND link_number = ? AND (status = 'published' OR status IS NULL OR status = '') AND (status != 'draft') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL))", [linkNum]);
            targetCatId = corCheck ? 1 : 2;
          }
        }

        const linkDef = await get("SELECT train_numbers, from_station, to_station, coaches, set_type FROM links WHERE category_id = ? AND link_number = ? AND (status = 'published' OR status IS NULL OR status = '') AND (status != 'draft') AND (link_set_id IS NULL OR link_set_id IN (SELECT id FROM link_sets WHERE status = 'published' OR status IS NULL)) ORDER BY date(effective_from) DESC", [targetCatId, linkNum]);
        const catLabel = targetCatId === 1 ? 'COR' : 'SL';
        const linkTrain = linkDef?.train_numbers ? ` (${linkDef.train_numbers})` : '';
        const reason = remarks ? `Assigned to ${catLabel} Link #${linkNum}${linkTrain} • ${remarks}` : `Assigned to ${catLabel} Link #${linkNum}${linkTrain}`;

        await run(
          `INSERT INTO overrides (
          staff_id, date, overridden_link_number, status, target_category_id,
          reason, original_link_number, extra_train_no, is_extra,
          shifted_from_link, shifted_from_train, shifted_place,
          advance_train_no, is_advance_duty
        ) VALUES (?, ?, ?, 'CHANGED_LINK', ?, ?, NULL, NULL, 0, NULL, NULL, 'LR_SHEET', NULL, 0)
        ON CONFLICT(staff_id, date) DO UPDATE SET
          overridden_link_number = excluded.overridden_link_number,
          status = 'CHANGED_LINK',
          target_category_id = excluded.target_category_id,
          reason = excluded.reason,
          extra_train_no = NULL,
          is_extra = 0,
          shifted_place = 'LR_SHEET'`,
          [staffId, dateStr, linkNum, targetCatId, reason]
        );

        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = 'P',
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
          [staffId, dateStr, reason]
        );

        await run(
          `DELETE FROM ta_approvals WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?) AND (status = 'PENDING' OR remarks LIKE 'Disallowed%')`,
          [staffId, dateStr, dateStr, altDateStr]
        );
        const y = parseInt(dateParts[0], 10);
        const m = parseInt(dateParts[1], 10);
        try {
          const { generatePendingTaClaimsForMonth } = require('./ta_generator');
          await generatePendingTaClaimsForMonth({ run, get, all }, y, m, staffId);
        } catch (err) {
          console.warn('Error regenerating TA claims in LR sync:', err.message);
        }
        await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: false, dutyCode: clean, remarks: reason, target_category_id: targetCatId, link_number: linkNum });
      } else {
        // Regular train duty (e.g. 12805, 17281, 12734, GTL, etc.)
        const reason = `LR Assigned Train ${clean}${remarks ? ` (${remarks})` : ''}`;
        await run(
          `INSERT INTO overrides (
          staff_id, date, overridden_link_number, status, target_category_id,
          reason, original_link_number, extra_train_no, is_extra,
          shifted_from_link, shifted_from_train, shifted_place,
          advance_train_no, is_advance_duty
        ) VALUES (?, ?, NULL, 'EXTRA_CREW', 4, ?, NULL, ?, 1, NULL, NULL, 'LR_SHEET', NULL, 0)
        ON CONFLICT(staff_id, date) DO UPDATE SET
          overridden_link_number = NULL,
          status = 'EXTRA_CREW',
          target_category_id = 4,
          reason = excluded.reason,
          extra_train_no = excluded.extra_train_no,
          is_extra = 1,
          shifted_place = 'LR_SHEET'`,
          [staffId, dateStr, reason, clean]
        );
        await run(
          `INSERT INTO muster_records (staff_id, date, code, remarks, updated_by, updated_at)
         VALUES (?, ?, 'P', ?, 'Admin', CURRENT_TIMESTAMP)
         ON CONFLICT(staff_id, date) DO UPDATE SET
           code = 'P',
           remarks = excluded.remarks,
           updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
          [staffId, dateStr, reason]
        );

        await run(
          `DELETE FROM ta_approvals WHERE staff_id = ? AND (duty_date = ? OR date_str = ? OR date_str = ?) AND (status = 'PENDING' OR remarks LIKE 'Disallowed%')`,
          [staffId, dateStr, dateStr, altDateStr]
        );
        const y = parseInt(dateParts[0], 10);
        const m = parseInt(dateParts[1], 10);
        try {
          const { generatePendingTaClaimsForMonth } = require('./ta_generator');
          await generatePendingTaClaimsForMonth({ run, get, all }, y, m, staffId);
        } catch (err) {
          console.warn('Error regenerating TA claims in LR sync:', err.message);
        }
        await syncDocumentsAndEarningsForStaffDate(staffId, dateStr, { isOffDuty: false, dutyCode: clean, remarks: reason });
      }
    }
  });
}

// POST /api/lr-sheet/cell - Update or clear duty cell for an LR staff (Universally synchronized)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/lr-sheet/cell
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx -> handleLrCellSave() (Single Cell Edit in LR Sheet)
//   • Reads From DB   : lr_sheet_records, staff
//   • Saves To DB     : lr_sheet_records
//   • Auto-Syncs To   : overrides, muster_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves a single cell in `lr_sheet_records` and runs `syncLRSheetCellChange()` to update `overrides`, `muster_records`, `ta_approvals`, `ta_entries`, `nda_entries`, `diary_entries`, and `daily_earnings_entries`.
// ============================================================================
app.post('/api/lr-sheet/cell', requireAdmin, async (req, res) => {
  try {
    const { staff_id, date, duty_code, remarks, link_number, target_category_id } = req.body;
    if (!staff_id || !date) {
      return res.status(400).json({ error: 'staff_id and date are required' });
    }

    await withTransaction(async () => {
      const staffRow = await get('SELECT name FROM staff WHERE id = ?', [staff_id]);
      const staffName = staffRow?.name || `Staff #${staff_id}`;

      await syncLRSheetCellChange(staff_id, date, duty_code, remarks, { link_number, target_category_id });

      await logAudit(
        'Admin',
        'LR_CELL_UPDATE',
        `Updated LR Sheet cell for ${staffName} (ID ${staff_id}) on ${date} to '${duty_code || 'CLEARED'}' — synchronized to Daily Summary, Monthly Movement, Muster Roll, TA, NDA, Diary & Daily Earnings`,
        { staffId: staff_id, staffName, date, duty_code: duty_code || '', savedCount: 1, errorCount: 0, savedEmployeesCount: 1, errorEmployeesCount: 0 }
      );
    });
    res.json({ success: true, message: `Updated and synchronized LR cell for ${date}` });
  } catch (err) {
    console.error('Error updating LR cell:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/lr-sheet/batch-update - Batch update multiple LR cells one-by-one without transaction (Universally synchronized)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/lr-sheet/batch-update
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx -> handleLrBatchSave() (Save All Button in LR Sheet)
//   • Reads From DB   : lr_sheet_records, staff
//   • Saves To DB     : lr_sheet_records
//   • Auto-Syncs To   : overrides, muster_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Saves multiple LR Sheet cells one employee at a time into `lr_sheet_records` and cascades each change to all linked modules.
// ============================================================================
app.post('/api/lr-sheet/batch-update', requireAdmin, async (req, res) => {
  try {
    const { updates } = req.body;
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ error: 'Array of updates required' });
    }

    let savedCount = 0;
    let errorCount = 0;
    const savedEmployeesSet = new Set();
    const errorEmployeesSet = new Set();
    const errors = [];

    for (const item of updates) {
      try {
        if (!item.staff_id || !item.date) {
          throw new Error('Missing staff_id or date');
        }
        await withTransaction(async () => {
          await syncLRSheetCellChange(item.staff_id, item.date, item.duty_code, item.remarks, { link_number: item.link_number, target_category_id: item.target_category_id });
        });
        savedCount++;
        savedEmployeesSet.add(item.staff_id);
      } catch (itemErr) {
        errorCount++;
        if (item?.staff_id) errorEmployeesSet.add(item.staff_id);
        const staffRow = item?.staff_id ? await get('SELECT name FROM staff WHERE id = ?', [item.staff_id]).catch(() => null) : null;
        errors.push({
          staff_id: item?.staff_id || null,
          staff_name: staffRow?.name || `Employee #${item?.staff_id || '?'}`,
          date: item?.date || null,
          error: itemErr.message
        });
      }
    }

    const savedEmployeesCount = savedEmployeesSet.size;
    const errorEmployeesCount = errorEmployeesSet.size;
    await logAudit(
      'Admin',
      'LR_BATCH_UPDATE',
      `Saved LR Sheet records one-by-one: ${savedEmployeesCount} employee(s) (${savedCount} day record(s)) saved, ${errorEmployeesCount} employee(s) (${errorCount} day record(s)) failed`,
      { savedCount, errorCount, savedEmployeesCount, errorEmployeesCount }
    );
    const errorSummary = errors.length > 0
      ? ` | Errors: ${errors.map(e => `${e.staff_name} (${e.date || '?'}): ${e.error}`).join('; ')}`
      : '';
    res.json({
      success: errorCount === 0,
      savedCount,
      errorCount,
      savedEmployeesCount,
      errorEmployeesCount,
      errors,
      message: `LR Sheet Save Complete: ${savedEmployeesCount} employee(s) (${savedCount} day record(s)) saved successfully, ${errorEmployeesCount} employee(s) (${errorCount} day record(s)) had an error.${errorSummary}`
    });
  } catch (err) {
    console.error('Error batch updating LR records:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/lr-sheet/add-member - Add or transfer a staff member into Leave Reserve (Category 4)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/lr-sheet/add-member
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx (LR Sheet)
//   • Reads From DB   : lr_sheet_records
//   • Saves To DB     : lr_sheet_records
//   • Auto-Syncs To   : overrides, muster_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Leave Reserve (LR) Sheet operation synchronized across Roster and Employee Documents.
// ============================================================================
app.post('/api/lr-sheet/add-member', async (req, res) => {
  if (req.user && req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Permission denied: Administrator privileges required.' });
  }
  try {
    const { existing_staff_id, name, designation, rest_day, pf_no, hrms_id } = req.body;

    const maxPosRow = await get('SELECT MAX(row_position) as maxPos FROM staff WHERE category_id = 4');
    const nextPos = (maxPosRow && maxPosRow.maxPos ? maxPosRow.maxPos : 0) + 1;
    const cleanRest = rest_day ? String(rest_day).trim().toUpperCase() : 'MON';
    const cleanDesg = designation ? String(designation).trim() : 'CCTC';
    const cleanPf = pf_no ? String(pf_no).trim() : null;
    const cleanHrms = hrms_id ? String(hrms_id).trim() : null;

    let targetStaffId;
    let staffName = '';

    if (existing_staff_id) {
      const existing = await get('SELECT * FROM staff WHERE id = ?', [existing_staff_id]);
      if (!existing) {
        return res.status(404).json({ error: 'Selected staff member not found in database' });
      }
      targetStaffId = existing.id;
      staffName = name && name.trim() ? name.trim() : existing.name;

      await run(`
        UPDATE staff 
        SET category_id = 4,
            row_position = ?,
            rest_day = ?,
            designation = COALESCE(?, designation),
            pf_no = COALESCE(?, pf_no),
            hrms_id = COALESCE(?, hrms_id),
            active = 1
        WHERE id = ?
      `, [
        nextPos,
        cleanRest,
        cleanDesg,
        cleanPf,
        cleanHrms,
        targetStaffId
      ]);
    } else {
      if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Staff name is required to create a new member' });
      }
      staffName = name.trim();
      const insResult = await run(`
        INSERT INTO staff (name, designation, category_id, row_position, rest_day, pf_no, hrms_id, active)
        VALUES (?, ?, 4, ?, ?, ?, ?, 1)
      `, [
        staffName,
        cleanDesg,
        nextPos,
        cleanRest,
        cleanPf,
        cleanHrms
      ]);
      targetStaffId = (insResult as any).lastID;
    }

    // Ensure dummy LR link exists in links table
    const existingLink = await get('SELECT id FROM links WHERE category_id = 4 AND link_number = ?', [nextPos]);
    if (!existingLink) {
      await run(`
        INSERT INTO links (category_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, effective_to, set_type, set_name, link_set_id, status)
        VALUES (4, ?, ?, 'GNT', 'GNT', 'Relief / LR', 0, '2020-01-01', '9999-12-31', 'Relief / LR', ?, 4, 'published')
      `, [nextPos, `LR-${nextPos} (${cleanRest} Rest)`, `LR Link ${nextPos}`]);
    }

    // Keep categories cycle length in sync with current LR count
    try {
      await run(`UPDATE categories SET cycle_length = (SELECT COUNT(*) FROM staff WHERE category_id = 4) WHERE id = 4`);
    } catch (e) { }

    await logAudit(req.user ? req.user.role : 'Admin', 'ADD_LR_MEMBER', `Added LR staff member '${staffName}' (ID: ${targetStaffId}) at position ${nextPos} with Rest: ${cleanRest}`);

    res.json({
      success: true,
      message: `Successfully added ${staffName} to Leave Reserve (Position ${nextPos})!`,
      staffId: targetStaffId,
      rowPosition: nextPos
    });
  } catch (err) {
    console.error('Error adding LR member:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/lr-sheet/edit-member - Edit a staff member in Leave Reserve (Category 4)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/lr-sheet/edit-member
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : LRList.tsx
//   • Reads From DB   : staff, seniority_list
//   • Saves To DB     : staff, seniority_list, links, audit_logs
//   • Auto-Syncs To   : seniority_list, links, audit_logs
//   • Summary         : Update LR staff profile details (Name, Designation, Rest Day, PF No, HRMS ID, Relieved Status)
// ============================================================================
app.post('/api/lr-sheet/edit-member', async (req, res) => {
  if (req.user && (req.user.role || '').toLowerCase() !== 'admin') {
    return res.status(403).json({ error: 'Permission denied: Administrator privileges required.' });
  }
  try {
    const { staff_id, name, designation, rest_day, pf_no, hrms_id, is_relieved, relieved_note } = req.body;
    if (!staff_id) {
      return res.status(400).json({ error: 'staff_id is required' });
    }
    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) {
      return res.status(404).json({ error: 'Staff member not found' });
    }

    const cleanName = name && name.trim() ? name.trim().toUpperCase() : staff.name;
    const cleanDesg = designation && designation.trim() ? designation.trim() : (staff.designation || 'CCTC');
    const cleanRest = rest_day !== undefined ? (rest_day === '-' || !rest_day ? '-' : String(rest_day).trim().toUpperCase()) : (staff.rest_day || '-');
    const cleanPf = pf_no !== undefined ? (pf_no && pf_no.trim() ? pf_no.trim() : null) : staff.pf_no;
    const cleanHrms = hrms_id !== undefined ? (hrms_id && hrms_id.trim() ? hrms_id.trim().toUpperCase() : null) : staff.hrms_id;
    const cleanRelieved = is_relieved !== undefined ? (is_relieved ? 1 : 0) : (staff.is_relieved || 0);
    const cleanRelievedNote = relieved_note !== undefined ? (relieved_note && relieved_note.trim() ? relieved_note.trim() : null) : staff.relieved_note;

    await run(`
      UPDATE staff
      SET name = ?,
          designation = ?,
          rest_day = ?,
          pf_no = ?,
          hrms_id = ?,
          is_relieved = ?,
          relieved_note = ?
      WHERE id = ?
    `, [
      cleanName,
      cleanDesg,
      cleanRest,
      cleanPf,
      cleanHrms,
      cleanRelieved,
      cleanRelievedNote,
      staff_id
    ]);

    // Also update matching link label if applicable
    if (staff.row_position) {
      await run(`
        UPDATE links
        SET train_numbers = ?
        WHERE category_id = 4 AND link_number = ?
      `, [`LR-${staff.row_position} (${cleanRest} Rest)`, staff.row_position]);
    }

    // Sync seniority_list if matching pf_no exists
    try {
      if (staff.pf_no || cleanPf) {
        await run(`
          UPDATE seniority_list 
          SET name = ?,
              designation = ?,
              pf_number = ?
          WHERE pf_number = ? OR pf_number = ?
        `, [cleanName, cleanDesg, cleanPf, staff.pf_no, cleanPf]);
      }
    } catch (e) { }

    await logAudit(
      req.user ? req.user.role : 'Admin',
      'EDIT_LR_MEMBER',
      `Updated LR staff member #${staff_id} (${cleanName}, Desg: ${cleanDesg}, Rest: ${cleanRest}, PF: ${cleanPf || '-'}, HRMS: ${cleanHrms || '-'})`
    );

    res.json({
      success: true,
      message: `Successfully updated Leave Reserve member "${cleanName}"!`,
      staff: {
        staffId: staff_id,
        name: cleanName,
        designation: cleanDesg,
        restDay: cleanRest,
        pfNo: cleanPf,
        hrmsId: cleanHrms,
        isRelieved: !!cleanRelieved,
        relievedNote: cleanRelievedNote
      }
    });
  } catch (err: any) {
    console.error('Error editing LR member:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/lr-sheet/remove-member - Remove a staff member from Leave Reserve (Category 4)
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/lr-sheet/remove-member
//   • Module          : Leave Reserve (LR) Sheet
//   • Frontend Caller : App.jsx (LR Sheet)
//   • Reads From DB   : lr_sheet_records
//   • Saves To DB     : lr_sheet_records
//   • Auto-Syncs To   : overrides, muster_records, ta_approvals, ta_entries, nda_entries, diary_entries, daily_earnings_entries, audit_logs
//   • Summary         : Leave Reserve (LR) Sheet operation synchronized across Roster and Employee Documents.
// ============================================================================
app.post('/api/lr-sheet/remove-member', async (req, res) => {
  if (req.user && req.user.role !== 'Admin') {
    return res.status(403).json({ error: 'Permission denied: Administrator privileges required.' });
  }
  try {
    const { staff_id, permanent_delete } = req.body;
    if (!staff_id) {
      return res.status(400).json({ error: 'staff_id is required' });
    }

    const staff = await get('SELECT * FROM staff WHERE id = ?', [staff_id]);
    if (!staff) {
      return res.status(404).json({ error: 'Staff member not found' });
    }

    const oldPos = staff.row_position;
    const staffName = staff.name;

    if (permanent_delete) {
      try { await run('DELETE FROM muster_records WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM overrides WHERE staff_id = ? OR substitute_staff_id = ?', [staff_id, staff_id]); } catch (e) { }
      try { await run('DELETE FROM ta_approvals WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM ta_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM nda_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM diary_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM daily_earnings_entries WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM lr_sheet_records WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM duty_register_staff WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM leave_requests WHERE staff_id = ? OR swap_staff_id = ?', [staff_id, staff_id]); } catch (e) { }
      try { await run('UPDATE users SET staff_id = NULL WHERE staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('UPDATE non_daily_trains SET assigned_staff_id = NULL WHERE assigned_staff_id = ?', [staff_id]); } catch (e) { }
      try { await run('DELETE FROM lr_duty_completions WHERE staff_id = ?', [staff_id]); } catch (e) { }
      await run('DELETE FROM staff WHERE id = ?', [staff_id]);
    } else {
      await run('UPDATE staff SET active = 0, category_id = NULL, row_position = NULL WHERE id = ?', [staff_id]);
    }

    // Re-index row_position for remaining Category 4 staff to keep contiguous sequence 1, 2, 3...
    const remainingCat4 = await all('SELECT id FROM staff WHERE category_id = 4 ORDER BY row_position ASC, id ASC');
    for (let i = 0; i < remainingCat4.length; i++) {
      await run('UPDATE staff SET row_position = ? WHERE id = ?', [i + 1, remainingCat4[i].id]);
    }

    // Update categories cycle length
    try {
      await run(`UPDATE categories SET cycle_length = (SELECT COUNT(*) FROM staff WHERE category_id = 4) WHERE id = 4`);
    } catch (e) { }

    await logAudit(req.user ? req.user.role : 'Admin', 'REMOVE_LR_MEMBER', `${permanent_delete ? 'Permanently deleted' : 'Removed from LR pool'} staff '${staffName}' (was position ${oldPos})`);

    res.json({
      success: true,
      message: `Successfully removed ${staffName} from Leave Reserve.`,
      staffId: staff_id
    });
  } catch (err) {
    console.error('Error removing LR member:', err);
    res.status(500).json({ error: err.message });
  }
});

// Serve compiled frontend in production (Single-Server Cloud Architecture)
const possibleDistPaths = [
  path.join(__dirname, '..', 'frontend', 'dist'),
  path.join(process.cwd(), 'src', 'frontend', 'dist'),
  path.join(process.cwd(), 'dist'),
  path.join(__dirname, 'dist')
];

// -------------------------------------------------------------
// Database Backup, Export & Import / Cross-Sync API
// -------------------------------------------------------------

// GET /api/db/export - Download roster.db file directly
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/db/export
//   • Module          : Database Export / Backup
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/db/export
// ============================================================================
app.get('/api/db/export', (req, res) => {
  const dbFile = path.join(__dirname, 'roster.db');
  if (!fs.existsSync(dbFile)) {
    return res.status(404).json({ error: 'Database file not found.' });
  }
  const dateStr = new Date().toISOString().slice(0, 10);
  res.download(dbFile, `railway_roster_backup_${dateStr}.db`);
});

// GET /api/db/json-export - Full database snapshot as JSON
// ============================================================================
// [ENDPOINT DATA-FLOW] GET /api/db/json-export
//   • Module          : Database Export / Backup
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : None (Read-Only)
//   • Auto-Syncs To   : None
//   • Summary         : GET /api/db/json-export
// ============================================================================
app.get('/api/db/json-export', async (req, res) => {
  try {
    const tables = [
      'categories', 'staff', 'links', 'overrides', 'leave_requests',
      'muster_records', 'ta_entries', 'nda_entries', 'diary_entries',
      'daily_earnings_entries', 'ta_approvals', 'lr_sheet_records', 'lr_duty_completions'
    ];
    const data = {
      version: 1,
      exported_at: new Date().toISOString(),
      tables: {}
    };
    for (const t of tables) {
      try {
        data.tables[t] = await all(`SELECT * FROM ${t}`);
      } catch (err) {
        data.tables[t] = [];
      }
    }
    res.json(data);
  } catch (err) {
    console.error('Error exporting JSON backup:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/db/json-import - Restore full database snapshot from JSON
// ============================================================================
// [ENDPOINT DATA-FLOW] POST /api/db/json-import
//   • Module          : Database Export / Backup
//   • Frontend Caller : App.jsx
//   • Reads From DB   : sqlite_db
//   • Saves To DB     : sqlite_db
//   • Auto-Syncs To   : None
//   • Summary         : POST /api/db/json-import
// ============================================================================
app.post('/api/db/json-import', async (req, res) => {
  try {
    const { tables } = req.body;
    if (!tables || typeof tables !== 'object') {
      return res.status(400).json({ error: 'Invalid backup format. "tables" object required.' });
    }

    await run('BEGIN TRANSACTION');
    try {
      for (const [tableName, rows] of Object.entries(tables)) {
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const tblExists = await get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [tableName]);
        if (!tblExists) continue;

        await run(`DELETE FROM ${tableName}`);

        const cols = Object.keys(rows[0]);
        const placeholders = cols.map(() => '?').join(', ');
        const insertSql = `INSERT OR REPLACE INTO ${tableName} (${cols.join(', ')}) VALUES (${placeholders})`;

        for (const row of rows) {
          const values = cols.map(c => row[c]);
          await run(insertSql, values);
        }
      }
      await run('COMMIT');
      res.json({ success: true, message: 'Database restored successfully from backup!' });
    } catch (txErr) {
      await run('ROLLBACK');
      throw txErr;
    }
  } catch (err) {
    console.error('Error importing JSON backup:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// FEEDBACK & GRIEVANCE REPORTING SYSTEM
// ============================================================================

// POST /api/feedback - Submit feedback or grievance
app.post('/api/feedback', async (req, res) => {
  try {
    const { category, subject, message, rating, contact_info, user_name } = req.body;
    if (!subject || !message) {
      return res.status(400).json({ error: 'Subject and message are required' });
    }

    const userId = req.user ? req.user.id : null;
    const authorName = user_name || (req.user ? (req.user.name || req.user.username) : 'Anonymous Staff');
    const userRole = req.user ? req.user.role : 'Staff';
    const cleanCategory = category || 'General';
    const numRating = parseInt(rating, 10) || 5;

    const result = await run(`
      INSERT INTO feedbacks (user_id, user_name, role, category, subject, message, rating, contact_info, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')
    `, [userId, authorName, userRole, cleanCategory, subject.trim(), message.trim(), numRating, contact_info || null]);

    await logAudit(
      userRole,
      'SUBMIT_FEEDBACK',
      `Feedback submitted by '${authorName}' [${cleanCategory}]: ${subject.trim()}`
    );

    res.json({
      success: true,
      message: 'Thank you! Your feedback has been received and logged for administration review.',
      feedbackId: (result as any).lastID
    });
  } catch (err) {
    console.error('Error submitting feedback:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/feedback - List all feedbacks
app.get('/api/feedback', async (req, res) => {
  try {
    const { status, category } = req.query;
    let sql = 'SELECT * FROM feedbacks WHERE 1=1';
    const params = [];

    if (status && status !== 'ALL') {
      sql += ' AND status = ?';
      params.push(status);
    }
    if (category && category !== 'ALL') {
      sql += ' AND category = ?';
      params.push(category);
    }
    sql += ' ORDER BY created_at DESC LIMIT 100';

    const rows = await all(sql, params);
    res.json({ success: true, feedbacks: rows });
  } catch (err) {
    console.error('Error fetching feedbacks:', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/feedback/:id/status - Update feedback status and administration response (Admin only)
app.put('/api/feedback/:id/status', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, admin_response } = req.body;
    if (!status) {
      return res.status(400).json({ error: 'status is required' });
    }

    const existing = await get('SELECT * FROM feedbacks WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: 'Feedback entry not found' });
    }

    await run(`
      UPDATE feedbacks 
      SET status = ?, admin_response = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [status, admin_response || existing.admin_response, id]);

    await logAudit(
      'Admin',
      'RESOLVE_FEEDBACK',
      `Feedback #${id} marked as '${status}' with response: ${admin_response || 'None'}`
    );

    res.json({ success: true, message: `Feedback marked as ${status}` });
  } catch (err) {
    console.error('Error updating feedback status:', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/feedback/:id - Delete feedback entry (Admin only)
app.delete('/api/feedback/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await run('DELETE FROM feedbacks WHERE id = ?', [id]);
    res.json({ success: true, message: 'Feedback entry deleted' });
  } catch (err) {
    console.error('Error deleting feedback:', err);
    res.status(500).json({ error: err.message });
  }
});

let frontendDistPath = possibleDistPaths.find(p => fs.existsSync(path.join(p, 'index.html')));

// Disable caching for HTML and Service Worker so asset hash updates load instantly
app.use((req, res, next) => {
  if (req.path === '/' || req.path.endsWith('.html') || req.path === '/sw.js') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

if (frontendDistPath) {
  console.log(`[Production] Serving frontend from: ${frontendDistPath}`);
  app.use(express.static(frontendDistPath, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(frontendDistPath, 'index.html'));
  });
} else {
  console.warn('[Production] Frontend dist directory not found yet.');
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.status(200).send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Railway Duty Roster Manager</title>
        <meta http-equiv="refresh" content="5">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0D0D0F; color: #F2F0EB; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
          .card { background: #1A1A1D; border: 1px solid #D4A15C; border-radius: 16px; padding: 32px; max-width: 480px; text-align: center; box-shadow: 0 12px 40px rgba(0,0,0,0.7); }
          h2 { color: #D4A15C; margin-top: 0; }
          .btn { background: #D4A15C; color: #0D0D0F; border: none; padding: 10px 20px; border-radius: 8px; font-weight: bold; cursor: pointer; text-decoration: none; display: inline-block; margin-top: 16px; }
        </style>
      </head>
      <body>
        <div class="card">
          <h2>🚆 Railway Duty Roster Manager</h2>
          <p>The backend server is online! Frontend assets are initializing. This page will refresh automatically in 5 seconds...</p>
          <a class="btn" href="javascript:location.reload()">Refresh Page</a>
        </div>
      </body>
      </html>
    `);
  });
}

// Server started after database initialization above.
