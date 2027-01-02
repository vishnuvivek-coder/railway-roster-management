require('dotenv').config();
// sqlite3 is loaded lazily only when SQLite fallback is taken in local development.
// Primary SQL engine is PostgreSQL via node-postgres ('pg').
const { Pool, types: pgTypes } = require('pg');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { applySeniorityPdfEnrichment } = require('./seniority_pdf_enrichment');
const { buildPgConnectionConfig } = require('./pg_connection');

// Align node-postgres type parsing with SQLite/MySQL JS return expectations:
// - OID 20 (INT8 / COUNT(*) / BIGINT) -> integer number
// - OID 1700 (NUMERIC / DECIMAL) -> float number
// - OID 1082 (DATE), 1114 (TIMESTAMP), 1184 (TIMESTAMPTZ) -> raw string (no timezone shift)
pgTypes.setTypeParser(20, (val: string) => (val === null ? null : parseInt(val, 10)));
pgTypes.setTypeParser(1700, (val: string) => (val === null ? null : parseFloat(val)));
pgTypes.setTypeParser(1082, (val: string) => val);
pgTypes.setTypeParser(1114, (val: string) => val);
pgTypes.setTypeParser(1184, (val: string) => val);

const bundledDbPath = path.join(__dirname, 'roster.db');
const dbPath = process.env.SQLITE_DB_PATH || process.env.DB_PATH || (fs.existsSync('/data') ? '/data/roster.db' : bundledDbPath);
const schemaSqlPath = path.join(__dirname, 'postgres_schema.sql');

// Lazy SQLite instance — created only when falling back to local SQLite in dev.
let _sqliteDb: any = null;
function getSqliteDb() {
  if (_sqliteDb) return _sqliteDb;
  try {
    const dbDir = path.dirname(dbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    if (dbPath !== bundledDbPath && !fs.existsSync(dbPath) && fs.existsSync(bundledDbPath)) {
      fs.copyFileSync(bundledDbPath, dbPath);
      console.log(`[DB Engine] Seeded persistent SQLite volume at ${dbPath} from bundled roster.db.`);
    }
  } catch (copyErr: any) {
    console.warn(`[DB Engine] Could not initialize persistent DB path ${dbPath}:`, copyErr?.message || copyErr);
  }
  let sqlite3: any;
  try {
    sqlite3 = require('sqlite3').verbose();
  } catch (e) {
    throw new Error(
      '[DB Engine] Neither PostgreSQL nor sqlite3 is configured. ' +
      'Configure DATABASE_URL (or PGHOST/PGUSER/PGPASSWORD/PGDATABASE) with DB_TYPE=postgres.'
    );
  }
  _sqliteDb = new sqlite3.Database(dbPath);
  _sqliteDb.configure('busyTimeout', 10000);
  _sqliteDb.run('PRAGMA journal_mode = WAL');
  _sqliteDb.run('PRAGMA synchronous = NORMAL');
  _sqliteDb.run('PRAGMA busy_timeout = 10000');
  return _sqliteDb;
}

/**
 * Closes active database pools / SQLite WAL cleanly so SIGINT/SIGTERM restarts
 * never drop committed writes or leave hanging connections.
 */
let _closePromise: Promise<void> | null = null;
const closeDatabase = async () => {
  if (_closePromise) return _closePromise;
  _closePromise = (async () => {
    try {
      if (_sqliteDb) {
        const dbHandle = _sqliteDb;
        _sqliteDb = null;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 4000);
          try {
            dbHandle.run('PRAGMA wal_checkpoint(TRUNCATE)', () => {
              dbHandle.close((closeErr: any) => {
                clearTimeout(timer);
                if (closeErr) {
                  console.warn('[DB Shutdown] Warning while closing SQLite:', closeErr.message || closeErr);
                } else {
                  console.log(`[DB Shutdown] SQLite WAL checkpointed and closed cleanly (${dbPath}).`);
                }
                resolve();
              });
            });
          } catch (_) {
            clearTimeout(timer);
            resolve();
          }
        });
      }
      if (pgPool) {
        const pool = pgPool;
        pgPool = null;
        await pool.end().catch(() => {});
        console.log('[DB Shutdown] PostgreSQL connection pool closed.');
      }
    } catch (err: any) {
      console.warn('[DB Shutdown] Error closing database:', err?.message || err);
    }
  })();
  return _closePromise;
};
let pgPool: any = null;
let activePgDatabaseLabel = '';
let activeEngine = 'sqlite'; // 'postgres' | 'sqlite'
let isInitializing = false;
let initDbPromise: Promise<void> | null = null;

const ensureDbReady = async () => {
  if (isInitializing) return;
  if (initDbPromise) {
    try {
      await initDbPromise;
    } catch (e) {
      // Fallback allowed in local development
    }
  }
};

const { AsyncLocalStorage } = require('async_hooks');
const txStorage = new AsyncLocalStorage();

// Tables that match ON CONFLICT targets for INSERT OR REPLACE / ON DUPLICATE KEY translation
const PG_CONFLICT_TARGETS: Record<string, string[]> = {
  actual_train_runs: ['train_no', 'run_date', 'station_code'],
  daily_earnings_entries: ['date', 'staff_id'],
  ta_approvals: ['staff_id', 'duty_date', 'train_no', 'from_station', 'to_station'],
  muster_records: ['staff_id', 'date'],
  overrides: ['staff_id', 'date'],
  lr_sheet_records: ['staff_id', 'date'],
  lr_duty_completions: ['staff_id', 'arrival_date'],
  train_ta_nda_rules: ['category_id', 'link_number', 'train_number'],
  slot_customizations: ['custom_key'],
  general_summary_remittance: ['staff_id', 'month_year'],
  staff_pins: ['pf_no'],
  seniority_list: ['sl_no'],
  categories: ['code'],
  users: ['username'],
  staff: ['category_id', 'row_position'],
  duty_register_staff: ['entry_id', 'staff_id']
};

// Tables without an 'id' primary key column (do not append RETURNING id)
const PG_NO_ID_TABLES = new Set(['duty_register_staff', 'slot_customizations', 'staff_pins']);

/**
 * Splits a SQL query into code, single-quoted string literals, and comments so
 * keyword/placeholder normalization never mutates literal string values.
 */
function splitSqlSegments(sql: string): Array<{ type: 'code' | 'string' | 'comment'; text: string }> {
  const segments: Array<{ type: 'code' | 'string' | 'comment'; text: string }> = [];
  let i = 0;
  let codeBuf = '';
  const flushCode = () => {
    if (codeBuf) {
      segments.push({ type: 'code', text: codeBuf });
      codeBuf = '';
    }
  };

  while (i < sql.length) {
    const ch = sql[i];
    // Single-quoted literal (supports '' escaping)
    if (ch === "'") {
      flushCode();
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          j += 2;
        } else if (sql[j] === "'") {
          j += 1;
          break;
        } else {
          j += 1;
        }
      }
      segments.push({ type: 'string', text: sql.slice(i, j) });
      i = j;
      continue;
    }
    // Line comment --
    if (ch === '-' && sql[i + 1] === '-') {
      flushCode();
      const nl = sql.indexOf('\n', i + 2);
      const end = nl === -1 ? sql.length : nl + 1;
      segments.push({ type: 'comment', text: sql.slice(i, end) });
      i = end;
      continue;
    }
    // Block comment /* ... */
    if (ch === '/' && sql[i + 1] === '*') {
      flushCode();
      const close = sql.indexOf('*/', i + 2);
      const end = close === -1 ? sql.length : close + 2;
      segments.push({ type: 'comment', text: sql.slice(i, end) });
      i = end;
      continue;
    }
    codeBuf += ch;
    i += 1;
  }
  flushCode();
  return segments;
}

/**
 * Replaces SQLite `date(expr)` calls with empty-string-safe PostgreSQL
 * `NULLIF(TRIM(CAST(expr AS TEXT)), '')::date` using balanced parenthesis matching.
 */
function replaceDateFunctionCalls(code: string): string {
  const re = /\bdate\s*\(/gi;
  let out = '';
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const matchStart = m.index;
    const prefix = code.slice(Math.max(0, matchStart - 16), matchStart);
    // Do not rewrite table/dot column references like `x.date(` or DDL names
    if (/\.\s*$/.test(prefix)) continue;

    out += code.slice(lastIdx, matchStart);
    const openParenIdx = code.indexOf('(', matchStart);
    let depth = 1;
    let j = openParenIdx + 1;
    while (j < code.length && depth > 0) {
      if (code[j] === "'") {
        j++;
        while (j < code.length) {
          if (code[j] === "'" && code[j + 1] === "'") j += 2;
          else if (code[j] === "'") { j++; break; }
          else j++;
        }
        continue;
      }
      if (code[j] === '(') depth++;
      else if (code[j] === ')') depth--;
      j++;
    }
    if (depth !== 0) {
      out += code.slice(matchStart);
      lastIdx = code.length;
      break;
    }
    const innerExpr = code.slice(openParenIdx + 1, j - 1).trim();
    out += `NULLIF(TRIM(CAST(${innerExpr} AS TEXT)), '')::date`;
    lastIdx = j;
    re.lastIndex = j;
  }
  out += code.slice(lastIdx);
  return out;
}

function resolveConflictTargets(tableName: string, cols: string[]): string[] | null {
  const cleanTable = tableName.replace(/[`"]/g, '').toLowerCase();
  const mapped = PG_CONFLICT_TARGETS[cleanTable];
  if (mapped && mapped.every(c => cols.includes(c))) {
    return mapped;
  }
  if (cols.includes('id')) return ['id'];
  return null;
}

function rewriteInsertOrReplace(sql: string): string {
  const m = sql.match(/^(\s*)INSERT\s+OR\s+REPLACE\s+INTO\s+([a-zA-Z0-9_`"]+)\s*\(([^)]+)\)\s*VALUES\s*([\s\S]+)$/i);
  if (!m) return sql;
  const [, indent, rawTable, rawCols, rest] = m;
  const tableName = rawTable.replace(/[`"]/g, '');
  const cols = rawCols.split(',').map(c => c.trim().replace(/[`"]/g, '')).filter(Boolean);
  const conflictCols = resolveConflictTargets(tableName, cols);
  const cleanRest = rest.replace(/;\s*$/, '');
  if (!conflictCols) {
    return `${indent}INSERT INTO ${tableName} (${cols.join(', ')}) VALUES ${cleanRest}`;
  }
  const updateCols = cols.filter(c => !conflictCols.includes(c));
  const conflictClause = updateCols.length > 0
    ? `ON CONFLICT (${conflictCols.join(', ')}) DO UPDATE SET ${updateCols.map(c => `${c} = EXCLUDED.${c}`).join(', ')}`
    : `ON CONFLICT (${conflictCols.join(', ')}) DO NOTHING`;
  return `${indent}INSERT INTO ${tableName} (${cols.join(', ')}) VALUES ${cleanRest} ${conflictClause}`;
}

function rewriteOnDuplicateKeyUpdate(sql: string): string {
  const m = sql.match(/^([\s\S]*?\bINSERT\s+INTO\s+([a-zA-Z0-9_`"]+)\s*\(([^)]+)\)[\s\S]*?)\bON\s+DUPLICATE\s+KEY\s+UPDATE\s+([\s\S]+)$/i);
  if (!m) return sql;
  const [, before, rawTable, rawCols, updateClause] = m;
  const tableName = rawTable.replace(/[`"]/g, '');
  const cols = rawCols.split(',').map(c => c.trim().replace(/[`"]/g, '')).filter(Boolean);
  const conflictCols = resolveConflictTargets(tableName, cols) || PG_CONFLICT_TARGETS[tableName.toLowerCase()];
  if (!conflictCols) return sql;
  const pgUpdateClause = updateClause.replace(/\bVALUES\s*\(\s*([a-zA-Z0-9_`"]+)\s*\)/gi, (_, col) => `EXCLUDED.${col.replace(/[`"]/g, '')}`);
  return `${before}ON CONFLICT (${conflictCols.join(', ')}) DO UPDATE SET ${pgUpdateClause}`;
}

// Helper to normalize SQL syntax differences from SQLite / MySQL into PostgreSQL
const normalizeSqlForPostgres = (sql: string, options: { returningId?: boolean } = {}): string => {
  if (!sql || typeof sql !== 'string') return sql;
  let cleanSql = sql.trim();

  if (cleanSql.toUpperCase() === 'BEGIN TRANSACTION') {
    return 'BEGIN';
  }

  // PRAGMA table_info(table) -> PostgreSQL information_schema.columns
  const pragmaMatch = cleanSql.match(/^PRAGMA\s+table_info\s*\(\s*[`"]?([a-zA-Z0-9_]+)[`"]?\s*\)\s*;?$/i);
  if (pragmaMatch) {
    return `SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${pragmaMatch[1].toLowerCase()}' ORDER BY ordinal_position`;
  }

  // SQLite catalog lookup -> pg_tables
  if (/FROM\s+sqlite_master/i.test(cleanSql)) {
    cleanSql = cleanSql.replace(
      /SELECT\s+name\s+FROM\s+sqlite_master\s+WHERE\s+type\s*=\s*'table'\s+AND\s+name\s*=\s*\?/gi,
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename = ?"
    );
  }

  // Upserts & INSERT OR IGNORE / REPLACE
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(cleanSql)) {
    cleanSql = cleanSql.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO').replace(/;\s*$/, '') + ' ON CONFLICT DO NOTHING';
  } else if (/^\s*INSERT\s+OR\s+REPLACE\s+INTO\b/i.test(cleanSql)) {
    cleanSql = rewriteInsertOrReplace(cleanSql);
  } else if (/\bON\s+DUPLICATE\s+KEY\s+UPDATE\b/i.test(cleanSql)) {
    cleanSql = rewriteOnDuplicateKeyUpdate(cleanSql);
  }

  // Transform only code segments (never inside string literals or comments)
  let paramIndex = 0;
  const segments = splitSqlSegments(cleanSql).map(seg => {
    if (seg.type !== 'code') return seg.text;
    let c = seg.text;
    // Backtick identifiers -> double quotes
    c = c.replace(/`([^`]+)`/g, '"$1"');
    // Double-quoted SQL string literals after comparison operators -> single quotes
    c = c
      .replace(/(=\s*)"([^"]*)"/g, "$1'$2'")
      .replace(/(!=\s*)"([^"]*)"/g, "$1'$2'")
      .replace(/(<>\s*)"([^"]*)"/g, "$1'$2'");
    // Cast & function alignment
    c = c.replace(/\bCAST\s*\(\s*([\s\S]*?)\s+AS\s+SIGNED\s*\)/gi, 'CAST($1 AS INTEGER)');
    c = c.replace(/\bCAST\s*\(\s*([\s\S]*?)\s+AS\s+CHAR\s*\)/gi, 'CAST($1 AS TEXT)');
    c = c.replace(/\bIFNULL\s*\(/gi, 'COALESCE(');
    c = c.replace(/\bGROUP_CONCAT\s*\(([^)]+)\)/gi, "STRING_AGG(CAST($1 AS TEXT), ',')");
    // PostgreSQL LIKE is case-sensitive; ILIKE matches SQLite/MySQL case-insensitivity
    c = c.replace(/\bLIKE\b/gi, 'ILIKE');
    // Date comparisons on string columns
    c = replaceDateFunctionCalls(c);
    // ? placeholders -> $1, $2, ...
    c = c.replace(/\?/g, () => `$${++paramIndex}`);
    return c;
  });

  cleanSql = segments.join('').trim();

  if (options.returningId) {
    const insMatch = cleanSql.match(/^\s*INSERT\s+INTO\s+"?([a-zA-Z0-9_]+)"?\s+/i);
    if (insMatch && !/\bRETURNING\b/i.test(cleanSql)) {
      const tableName = insMatch[1].toLowerCase();
      if (!PG_NO_ID_TABLES.has(tableName)) {
        cleanSql = cleanSql.replace(/;\s*$/, '') + ' RETURNING id';
      }
    }
  }

  return cleanSql;
};

// Transient PostgreSQL connection errors safe to retry once on a fresh pooled connection
const isTransientPgError = (err: any) => {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === '08000' ||
    code === '08003' ||
    code === '08006' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    msg.includes('Connection terminated') ||
    msg.includes('connection error') ||
    msg.includes('closed state')
  );
};

const runPgPoolQuery = async (client: any, isInTx: boolean, cleanSql: string, params: any) => {
  try {
    return await client.query(cleanSql, params);
  } catch (err) {
    if (!isInTx && pgPool && isTransientPgError(err)) {
      return await pgPool.query(cleanSql, params);
    }
    throw err;
  }
};

// Helper to run SQL with automatic dialect normalization
const run = async (sql: any, params: any = []): Promise<any> => {
  await ensureDbReady();
  const txStore = txStorage.getStore();
  if (activeEngine === 'postgres') {
    const cleanSql = normalizeSqlForPostgres(sql, { returningId: true });
    const isInTx = Boolean(txStore && txStore.pgClient);
    const client = isInTx ? txStore.pgClient : pgPool;
    if (client) {
      const result = await runPgPoolQuery(client, isInTx, cleanSql, params);
      return {
        lastID: result.rows && result.rows.length > 0 && result.rows[0].id !== undefined ? result.rows[0].id : null,
        changes: result.rowCount ?? 0
      };
    }
  }

  return new Promise((resolve, reject) => {
    getSqliteDb().run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
};

// Helper to query all rows
const all = async (sql: any, params: any = []): Promise<any> => {
  await ensureDbReady();
  const txStore = txStorage.getStore();
  if (activeEngine === 'postgres') {
    const cleanSql = normalizeSqlForPostgres(sql);
    const isInTx = Boolean(txStore && txStore.pgClient);
    const client = isInTx ? txStore.pgClient : pgPool;
    if (client) {
      const result = await runPgPoolQuery(client, isInTx, cleanSql, params);
      return result.rows || [];
    }
  }

  return new Promise((resolve, reject) => {
    getSqliteDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
};

// Helper to query single row
const get = async (sql: any, params: any = []): Promise<any> => {
  await ensureDbReady();
  const txStore = txStorage.getStore();
  if (activeEngine === 'postgres') {
    const cleanSql = normalizeSqlForPostgres(sql);
    const isInTx = Boolean(txStore && txStore.pgClient);
    const client = isInTx ? txStore.pgClient : pgPool;
    if (client) {
      const result = await runPgPoolQuery(client, isInTx, cleanSql, params);
      return result.rows && result.rows.length > 0 ? result.rows[0] : null;
    }
  }

  return new Promise((resolve, reject) => {
    getSqliteDb().get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row || null);
    });
  });
};

// Global async mutex to prevent SQLite concurrent transaction collisions
let txMutex: Promise<any> = Promise.resolve();

/**
 * Executes a callback within an atomic ACID database transaction.
 * Automatically commits on success, and rolls back all operations if any error occurs.
 * Supports transparent nesting and automatic connection pooling.
 */
const withTransaction = async (callback) => {
  await ensureDbReady();
  const existingTx = txStorage.getStore();
  // If already executing inside an active transaction, reuse it (prevents nested transaction collision)
  if (existingTx && existingTx.inTx) {
    return await callback({ run, all, get });
  }

  if (activeEngine === 'postgres' && pgPool) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      return await txStorage.run({ inTx: true, pgClient: client }, async () => {
        try {
          const result = await callback({ run, all, get });
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        }
      });
    } finally {
      client.release();
    }
  }

  // SQLite transaction with async lock to prevent concurrent transaction collision
  let releaseLock;
  const currentLock = new Promise(resolve => { releaseLock = resolve; });
  const prevLock = txMutex;
  txMutex = txMutex.then(() => currentLock);

  await prevLock;
  return txStorage.run({ inTx: true }, async () => {
    try {
      await run('BEGIN TRANSACTION');
      const result = await callback({ run, all, get });
      await run('COMMIT');
      return result;
    } catch (err) {
      await run('ROLLBACK').catch(() => { });
      throw err;
    } finally {
      releaseLock();
    }
  });
};

function buildPostgresPoolConfig(): { poolConfig: any; displayLabel: string; sslLabel: string } {
  const { pgConfig, displayLabel, sslLabel } = buildPgConnectionConfig(false);
  return { poolConfig: pgConfig, displayLabel, sslLabel };
}

async function initDbInternal() {
  const dbTypePref = (process.env.DB_TYPE || '').toLowerCase();
  const isProduction = process.env.NODE_ENV === 'production';
  const hasPgUrl = Boolean(process.env.DATABASE_URL && /^postgres(ql)?:\/\//i.test(process.env.DATABASE_URL.trim()));
  const hasPgVars = Boolean(process.env.PGHOST || process.env.PGDATABASE);
  const usePostgres = dbTypePref === 'postgres' || dbTypePref === 'postgresql' || hasPgUrl || hasPgVars || (isProduction && dbTypePref !== 'sqlite');

  if (usePostgres) {
    const { poolConfig, displayLabel, sslLabel } = buildPostgresPoolConfig();
    if (!hasPgUrl && !hasPgVars) {
      const missingErr = new Error(
        'PostgreSQL configuration missing: set DATABASE_URL (e.g. postgresql://user:pass@host:5432/dbname?sslmode=require) or PGHOST/PGUSER/PGPASSWORD/PGDATABASE.'
      );
      if (isProduction) {
        console.error(`\n❌ [FATAL] ${missingErr.message}`);
        throw missingErr;
      }
      console.warn(`\n⚠️  [DATABASE WARNING] ${missingErr.message}`);
      console.warn(`   Falling back to SQLite at ${dbPath} until PostgreSQL is configured in .env.\n`);
    } else {
      try {
        console.log(`[DB Engine] Connecting to PostgreSQL at ${displayLabel}...`);
        console.log(`[DB Engine] SSL: ${sslLabel}`);

        pgPool = new Pool(poolConfig);
        pgPool.on('error', (poolErr: any) => {
          console.warn('[DB Engine] Idle PostgreSQL client error:', poolErr?.message || poolErr);
        });

        // Verify connection with brief retry to absorb Neon/cloud cold starts
        let verified = false;
        let lastVerifyErr: any = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            await pgPool.query('SELECT 1');
            verified = true;
            break;
          } catch (vErr: any) {
            lastVerifyErr = vErr;
            if (attempt < 3) {
              console.warn(`[DB Engine] PostgreSQL handshake attempt ${attempt}/3 failed (${vErr.message}); retrying...`);
              await new Promise(resolve => setTimeout(resolve, 1500));
            }
          }
        }
        if (!verified) throw lastVerifyErr;

        activeEngine = 'postgres';
        activePgDatabaseLabel = displayLabel;

        console.log(`\n================================================================`);
        console.log(`🐘 [DATABASE ENGINE] PostgreSQL Active: ${displayLabel}`);
        console.log(`   SSL: ${sslLabel}`);
        console.log(`================================================================\n`);

        // Apply complete idempotent PostgreSQL schema (CREATE TABLE IF NOT EXISTS)
        if (fs.existsSync(schemaSqlPath)) {
          const schemaSql = fs.readFileSync(schemaSqlPath, 'utf8');
          await pgPool.query(schemaSql);
          console.log('[DB Engine] PostgreSQL schema verified (CREATE TABLE IF NOT EXISTS — existing data preserved).');
        }

        // Safe incremental column checks for any older PostgreSQL tables
        const pgSafeAlters = [
          "ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT DEFAULT NULL",
          "ALTER TABLE ta_entries ADD COLUMN IF NOT EXISTS duty_date TEXT DEFAULT NULL",
          "ALTER TABLE ta_entries ADD COLUMN IF NOT EXISTS ta_ord TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS pin_hash TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS cug_number TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS contact_number TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS email TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS signature_data TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS signature_updated_at TEXT DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS hrms_id TEXT DEFAULT ''",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS seniority_no INTEGER DEFAULT NULL",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS is_relieved INTEGER DEFAULT 0",
          "ALTER TABLE staff ADD COLUMN IF NOT EXISTS relieved_note TEXT DEFAULT NULL",
          "ALTER TABLE non_daily_trains ADD COLUMN IF NOT EXISTS last_day_train_number TEXT DEFAULT NULL",
          "ALTER TABLE non_daily_trains ADD COLUMN IF NOT EXISTS last_day_coaches TEXT DEFAULT 'SL / AC'",
          "ALTER TABLE non_daily_trains ADD COLUMN IF NOT EXISTS from_date TEXT DEFAULT NULL",
          "ALTER TABLE non_daily_trains ADD COLUMN IF NOT EXISTS to_date TEXT DEFAULT NULL",
          "ALTER TABLE non_daily_trains ADD COLUMN IF NOT EXISTS total_days INTEGER DEFAULT 2",
          "ALTER TABLE nda_entries ADD COLUMN IF NOT EXISTS is_manual_row INTEGER DEFAULT 0",
          "ALTER TABLE diary_entries ADD COLUMN IF NOT EXISTS is_manual_row INTEGER DEFAULT 0",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS hrms_id TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS depot TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS working_station TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS joining_date_depot TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS actually_working_depot TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS pay_level TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS pay_grade TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS basic_pay TEXT DEFAULT NULL",
          "ALTER TABLE seniority_list ADD COLUMN IF NOT EXISTS gross_amount TEXT DEFAULT NULL"
        ];
        for (const alterSql of pgSafeAlters) {
          try { await pgPool.query(alterSql); } catch (_) {}
        }

        // Ensure Admin 12345 / CLICKME exists
        console.log('[DB Engine] Checking admin user...');
        const clickmeHash = await bcrypt.hash('CLICKME', 10);
        const primaryAdmin = await get("SELECT * FROM users WHERE username = '12345'");
        if (!primaryAdmin) {
          await run(
            `INSERT INTO users (username, name, email, password_hash, role, status, approved_at, approved_by)
             VALUES (?, ?, ?, ?, 'Admin', 'APPROVED', CURRENT_TIMESTAMP, 'SYSTEM')`,
            ['12345', 'Railway Officer / Administrator', 'admin12345@railway.gov.in', clickmeHash]
          );
          console.log('[DB Engine] Seeded Admin (ID: 12345 / Password: CLICKME) in PostgreSQL.');
        } else {
          await run(
            `UPDATE users SET password_hash = ?, role = 'Admin', status = 'APPROVED' WHERE username = '12345'`,
            [clickmeHash]
          );
        }

        const staffCount = await get("SELECT COUNT(*) as count FROM staff");
        if (!staffCount || staffCount.count === 0) {
          console.log(`[DB Engine] ℹ️ PostgreSQL tables are ready but no staff data found yet.`);
          console.log(`   → Run 'npm run migrate:postgres' to migrate existing roster.db data, or wait for auto-seeding.`);
        } else {
          await applySeniorityPdfEnrichment({ run, get, all }).catch((e: any) =>
            console.warn('Seniority PDF enrichment warning (PostgreSQL):', e?.message || e)
          );
          return;
        }
        // If DB is completely empty, fall through to shared initial seeding logic below!
      } catch (pgErr: any) {
        if (pgPool) {
          await pgPool.end().catch(() => {});
          pgPool = null;
        }
        activeEngine = 'sqlite';
        if (isProduction) {
          console.error(`\n❌ [FATAL] Cannot connect to PostgreSQL in production: ${pgErr.message}`);
          console.error(`   Target: ${displayLabel}`);
          console.error(`   Verify DATABASE_URL or PGHOST / PGPORT / PGUSER / PGPASSWORD / PGDATABASE environment variables.`);
          throw pgErr;
        }
        console.warn(`\n⚠️  [DATABASE WARNING] Could not connect to PostgreSQL (${pgErr.message}).`);
        console.warn(`   Falling back to SQLite at ${dbPath} (local development only).\n`);
      }
    }
  }

  if (activeEngine === 'sqlite') {
    console.log(`[DB Engine] Using SQLite database (${dbPath})`);

  // Create users table for authentication & admin verification
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      pin_hash TEXT,
      role TEXT NOT NULL DEFAULT 'Staff', -- 'Admin', 'Staff', 'Viewer'
      status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'APPROVED', 'REJECTED'
      staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      approved_at TEXT,
      approved_by TEXT
    )
  `);

  // Ensure pin_hash column exists on existing SQLite databases (users & staff)
  try {
    await run("ALTER TABLE users ADD COLUMN pin_hash TEXT DEFAULT NULL");
  } catch (e) {
    // Column already exists
  }
  try {
    await run("ALTER TABLE staff ADD COLUMN pin_hash TEXT DEFAULT NULL");
  } catch (e) {
    // Column already exists
  }

  // Seed Registered Admin Account (ID: 12345 / Password: CLICKME)
  const clickmeHash = await bcrypt.hash('CLICKME', 10);
  const primaryAdmin = await get("SELECT * FROM users WHERE username = '12345'");
  if (!primaryAdmin) {
    await run(
      `INSERT INTO users (username, name, email, password_hash, role, status, approved_at, approved_by)
       VALUES (?, ?, ?, ?, 'Admin', 'APPROVED', CURRENT_TIMESTAMP, 'SYSTEM')`,
      ['12345', 'Railway Officer / Administrator', 'admin12345@railway.gov.in', clickmeHash]
    );
    console.log('Admin account registered (ID: 12345 / Password: CLICKME)');
  } else {
    // Ensure password and role are updated to CLICKME / Admin
    await run(
      `UPDATE users SET password_hash = ?, role = 'Admin', status = 'APPROVED' WHERE username = '12345'`,
      [clickmeHash]
    );
  }
  // Create tables
  await run(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT UNIQUE NOT NULL,
      cycle_length INTEGER NOT NULL,
      anchor_date TEXT NOT NULL
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      link_number INTEGER NOT NULL,
      train_numbers TEXT,
      from_station TEXT,
      to_station TEXT,
      coaches TEXT,
      is_rest BOOLEAN DEFAULT 0,
      effective_from TEXT NOT NULL,
      effective_to TEXT DEFAULT '9999-12-31',
      set_type TEXT DEFAULT '2-Day Set',
      set_name TEXT
    )
  `);

  try {
    await run(`ALTER TABLE links ADD COLUMN set_type TEXT DEFAULT '2-Day Set'`);
  } catch (e) {
    // Ignore if column already exists
  }

  try {
    await run(`ALTER TABLE links ADD COLUMN set_name TEXT`);
  } catch (e) {
    // Ignore if column already exists
  }

  // LINK SETS TABLE (for Published and Draft Link Schedules)
  await run(`
    CREATE TABLE IF NOT EXISTS link_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published', -- 'draft', 'published'
      effective_from TEXT,                      -- Empty / blank for draft sets until set manually
      effective_to TEXT DEFAULT '9999-12-31',
      cloned_from_id INTEGER REFERENCES link_sets(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  try {
    await run(`ALTER TABLE links ADD COLUMN link_set_id INTEGER REFERENCES link_sets(id) ON DELETE CASCADE`);
  } catch (e) { }

  try {
    await run(`ALTER TABLE links ADD COLUMN status TEXT DEFAULT 'published'`);
  } catch (e) { }

  await run(`
    CREATE TABLE IF NOT EXISTS slot_customizations (
      custom_key TEXT PRIMARY KEY,
      first_train TEXT,
      last_train TEXT,
      first_coach TEXT,
      last_coach TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      designation TEXT,
      category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      row_position INTEGER NOT NULL,
      active BOOLEAN DEFAULT 1,
      rest_day TEXT,
      join_date TEXT,
      leave_date TEXT,
      UNIQUE(category_id, row_position)
    )
  `);

  try {
    await run(`ALTER TABLE staff ADD COLUMN rest_day TEXT`);
  } catch (e) {
    // Ignore if column already exists
  }
  try {
    await run(`ALTER TABLE staff ADD COLUMN cug_number TEXT`);
  } catch (e) {}
  try {
    await run(`ALTER TABLE staff ADD COLUMN contact_number TEXT`);
  } catch (e) {}
  try {
    await run(`ALTER TABLE staff ADD COLUMN email TEXT`);
  } catch (e) {
    // Ignore if column already exists
  }
  try {
    await run(`ALTER TABLE staff ADD COLUMN signature_data TEXT`);
  } catch (e) {}
  try {
    await run(`ALTER TABLE staff ADD COLUMN signature_updated_at TEXT`);
  } catch (e) {}

  await run(`
    CREATE TABLE IF NOT EXISTS overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      original_link_number INTEGER,
      overridden_link_number INTEGER, -- NULL means REST
      reason TEXT NOT NULL,
      created_by TEXT DEFAULT 'Admin',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(staff_id, date)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      from_date TEXT,
      to_date TEXT,
      type TEXT NOT NULL, -- 'LEAVE', 'SWAP'
      swap_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
      status TEXT DEFAULT 'PENDING', -- 'PENDING', 'APPROVED', 'REJECTED'
      reason TEXT,
      approved_by TEXT,
      approved_at TEXT
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_role TEXT,
      action_type TEXT,
      description TEXT,
      timestamp TEXT DEFAULT CURRENT_TIMESTAMP,
      undo_data TEXT,
      is_undone INTEGER DEFAULT 0
    )
  `);

  try {
    await run(`ALTER TABLE audit_logs ADD COLUMN undo_data TEXT`);
  } catch (e) {
    // Ignore if column already exists
  }

  try {
    await run(`ALTER TABLE audit_logs ADD COLUMN is_undone INTEGER DEFAULT 0`);
  } catch (e) {
    // Ignore if column already exists
  }

  await run(`
    CREATE TABLE IF NOT EXISTS duty_register_entry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      page_number INTEGER,
      train_out TEXT,
      coach_out TEXT,
      train_return TEXT,
      coach_return TEXT,
      duty_label TEXT,
      notes TEXT
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS duty_register_staff (
      entry_id INTEGER REFERENCES duty_register_entry(id) ON DELETE CASCADE,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      UNIQUE(entry_id, staff_id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS ta_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      month_year TEXT NOT NULL, -- e.g. '2026-08'
      duty_date TEXT,           -- e.g. '2026-08-01'
      date_str TEXT NOT NULL,   -- e.g. '1/8/26'
      train_no TEXT,
      from_station TEXT,
      to_station TEXT,
      dep_time TEXT,
      arr_time TEXT,
      ta_a1 TEXT,
      ta_a TEXT,
      ta_b1 TEXT,
      ta_ord TEXT,
      days_claiming_ta REAL,
      object_of_journey TEXT DEFAULT 'MANNING AC COACHES',
      remarks TEXT,
      row_order INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS nda_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      month_year TEXT NOT NULL, -- e.g. '2026-08'
      date_str TEXT NOT NULL,   -- e.g. '1/8/26'
      train_no TEXT,
      sched_dep TEXT,
      sched_arr TEXT,
      act_dep TEXT,
      act_arr TEXT,
      from_station TEXT,
      to_station TEXT,
      night_hours REAL,
      row_order INTEGER DEFAULT 0,
      is_manual_row INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  try { await run("ALTER TABLE nda_entries ADD COLUMN is_manual_row INTEGER DEFAULT 0"); } catch (_) {}

  await run(`
    CREATE TABLE IF NOT EXISTS diary_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      month_year TEXT NOT NULL, -- e.g. '2026-06'
      date_str TEXT NOT NULL,   -- e.g. '3/6/26'
      train_no TEXT,
      dep_time TEXT,
      arr_time TEXT,
      from_station TEXT,
      to_station TEXT,
      eft_from TEXT,
      eft_to TEXT,
      total_issued INTEGER,
      no_of_cases INTEGER,
      collected_rs REAL,
      gst_cases INTEGER,
      gst_amount REAL,
      total_amount REAL,
      remit_station TEXT,
      remit_mr_no TEXT,
      remit_date TEXT,
      remit_amount REAL,
      row_order INTEGER DEFAULT 0,
      is_manual_row INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  try { await run("ALTER TABLE diary_entries ADD COLUMN is_manual_row INTEGER DEFAULT 0"); } catch (_) {}

  await run(`
    CREATE TABLE IF NOT EXISTS actual_train_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS muster_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      code TEXT NOT NULL,
      remarks TEXT,
      updated_by TEXT DEFAULT 'Admin',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(staff_id, date)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS daily_earnings_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      staff_id INTEGER REFERENCES staff(id) ON DELETE CASCADE,
      staff_name TEXT NOT NULL,
      designation TEXT DEFAULT 'TTI',
      depot_title TEXT DEFAULT 'GNT ATY-1D2',
      twt_nc INTEGER DEFAULT 0,
      twt_fare REAL DEFAULT 0,
      twt_penalty REAL DEFAULT 0,
      ir_nc INTEGER DEFAULT 0,
      ir_fare REAL DEFAULT 0,
      ir_penalty REAL DEFAULT 0,
      ubl_nc INTEGER DEFAULT 0,
      ubl_amt REAL DEFAULT 0,
      gst REAL DEFAULT 0,
      z652_nc INTEGER DEFAULT 0,
      z652_amt REAL DEFAULT 0,
      oc_nc INTEGER DEFAULT 0,
      oc_amt REAL DEFAULT 0,
      duty TEXT,
      remarks TEXT,
      row_order INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(date, staff_id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS lr_duty_completions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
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
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS train_ta_nda_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL,
      link_number INTEGER NOT NULL,
      train_number TEXT NOT NULL,
      ta_percentage REAL DEFAULT 0.7,
      ta_amount INTEGER DEFAULT 560,
      nda_hours REAL DEFAULT 0,
      nda_amount INTEGER DEFAULT 0,
      absence_hours REAL DEFAULT 0,
      remarks TEXT,
      actual_arr_time TEXT,
      sched_arr_time TEXT,
      extra_next_day_ta REAL DEFAULT 0,
      ntes_status TEXT,
      updated_by TEXT DEFAULT 'Admin',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(category_id, link_number, train_number)
    )
  `);

  // Safe ALTER TABLE migrations for existing installations
  const existingTaCols = await all('PRAGMA table_info(train_ta_nda_rules)');
  const colNames = existingTaCols.map(c => c.name);
  if (!colNames.includes('actual_arr_time')) {
    await run('ALTER TABLE train_ta_nda_rules ADD COLUMN actual_arr_time TEXT');
  }
  if (!colNames.includes('sched_arr_time')) {
    await run('ALTER TABLE train_ta_nda_rules ADD COLUMN sched_arr_time TEXT');
  }
  if (!colNames.includes('extra_next_day_ta')) {
    await run('ALTER TABLE train_ta_nda_rules ADD COLUMN extra_next_day_ta REAL DEFAULT 0');
  }
  if (!colNames.includes('ntes_status')) {
    await run('ALTER TABLE train_ta_nda_rules ADD COLUMN ntes_status TEXT');
  }

  await run(`
    CREATE TABLE IF NOT EXISTS lr_sheet_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      duty_code TEXT NOT NULL,
      remarks TEXT,
      updated_by TEXT DEFAULT 'Admin',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(staff_id, date)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS ta_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
      month_year TEXT NOT NULL,
      duty_date TEXT NOT NULL,
      date_str TEXT NOT NULL,
      link_number INTEGER,
      train_no TEXT,
      from_station TEXT,
      to_station TEXT,
      dep_time TEXT,
      arr_time TEXT,
      absence_hours REAL,
      ta_percentage REAL,
      da_rate REAL DEFAULT 800,
      claim_amount REAL,
      status TEXT DEFAULT 'PENDING',
      approved_by TEXT,
      approved_at TEXT,
      rejection_reason TEXT,
      object_of_journey TEXT DEFAULT 'MANNING AC COACHES',
      remarks TEXT,
      row_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(staff_id, duty_date, train_no, from_station, to_station)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS sms_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS general_summary_remittance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      month_year TEXT NOT NULL,
      data_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(staff_id, month_year)
    )
  `);

  const staffAddCols = [
    `ALTER TABLE staff ADD COLUMN pf_no TEXT DEFAULT NULL`,
    `ALTER TABLE staff ADD COLUMN bill_unit TEXT DEFAULT NULL`,
    `ALTER TABLE staff ADD COLUMN pay_amount INTEGER DEFAULT 68000`,
    `ALTER TABLE staff ADD COLUMN doa TEXT DEFAULT NULL`,
    `ALTER TABLE staff ADD COLUMN hq_station TEXT DEFAULT 'GNT'`,
    `ALTER TABLE staff ADD COLUMN t_code_no TEXT DEFAULT '7133'`,
    `ALTER TABLE staff ADD COLUMN hrms_id TEXT DEFAULT ''`,
    `ALTER TABLE staff ADD COLUMN seniority_no INTEGER`
  ];

  for (const alterSql of staffAddCols) {
    try {
      await run(alterSql);
    } catch (e) {
      // Column may already exist
    }
  }

  const overrideAddCols = [
    `ALTER TABLE overrides ADD COLUMN status TEXT DEFAULT 'DUTY'`,
    `ALTER TABLE overrides ADD COLUMN substitute_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL`,
    `ALTER TABLE overrides ADD COLUMN substitute_name TEXT`,
    `ALTER TABLE overrides ADD COLUMN leave_type TEXT`,
    `ALTER TABLE overrides ADD COLUMN advance_train_no TEXT`,
    `ALTER TABLE overrides ADD COLUMN is_advance_duty INTEGER DEFAULT 0`,
    `ALTER TABLE overrides ADD COLUMN target_category_id INTEGER`,
    `ALTER TABLE overrides ADD COLUMN shifted_place TEXT`,
    `ALTER TABLE overrides ADD COLUMN extra_train_no TEXT`,
    `ALTER TABLE overrides ADD COLUMN is_extra INTEGER DEFAULT 0`,
    `ALTER TABLE overrides ADD COLUMN shifted_from_link INTEGER`,
    `ALTER TABLE overrides ADD COLUMN shifted_from_train TEXT`
  ];

  for (const alterSql of overrideAddCols) {
    try {
      await run(alterSql);
    } catch (e) {
      // Column may already exist
    }
  }

  try {
    await run(`ALTER TABLE ta_entries ADD COLUMN duty_date TEXT`);
  } catch (e) {
    // Column already exists
  }
  try {
    await run(`ALTER TABLE ta_entries ADD COLUMN ta_ord TEXT`);
  } catch (e) {
    // Column already exists
  }

  try {
    const nullRows = await all('SELECT id, month_year, date_str FROM ta_entries WHERE duty_date IS NULL');
    for (const row of nullRows) {
      if (row.month_year && row.date_str) {
        const parts = row.date_str.split('/');
        if (parts.length >= 2) {
          const day = parts[0].padStart(2, '0');
          const [yearStr, monthStr] = row.month_year.split('-');
          const iso = `${yearStr}-${monthStr}-${day}`;
          await run('UPDATE ta_entries SET duty_date = ? WHERE id = ?', [iso, row.id]);
        }
      }
    }
  } catch (e) {
    // Ignore migration backfill error
  }

  // Composite Indexes for Phase 1 Performance Enhancement (10x faster queries)
  const compositeIndexes = [
    'CREATE INDEX IF NOT EXISTS idx_overrides_date_staff ON overrides(date, staff_id)',
    'CREATE INDEX IF NOT EXISTS idx_overrides_sub_date ON overrides(substitute_staff_id, date)',
    'CREATE INDEX IF NOT EXISTS idx_muster_date_staff ON muster_records(date, staff_id)',
    'CREATE INDEX IF NOT EXISTS idx_muster_staff_date ON muster_records(staff_id, date)',
    'CREATE INDEX IF NOT EXISTS idx_ta_approvals_staff_duty_date ON ta_approvals(staff_id, duty_date)',
    'CREATE INDEX IF NOT EXISTS idx_ta_approvals_month_staff ON ta_approvals(month_year, staff_id)',
    'CREATE INDEX IF NOT EXISTS idx_lr_sheet_date_staff ON lr_sheet_records(date, staff_id)',
    'CREATE INDEX IF NOT EXISTS idx_lr_sheet_staff_date ON lr_sheet_records(staff_id, date)',
    'CREATE INDEX IF NOT EXISTS idx_staff_cat_pos ON staff(category_id, row_position)',
    'CREATE INDEX IF NOT EXISTS idx_staff_active ON staff(active)',
    'CREATE INDEX IF NOT EXISTS idx_daily_earnings_date_staff ON daily_earnings_entries(date, staff_id)',
    'CREATE INDEX IF NOT EXISTS idx_train_runs_date_no ON actual_train_runs(run_date, train_no)',
    'CREATE INDEX IF NOT EXISTS idx_links_cat_link ON links(category_id, link_number)'
  ];
  for (const idxSql of compositeIndexes) {
    try {
      await run(idxSql);
    } catch (e) {
      // Ignore if index already exists or syntax differs
    }
  }
  } // end SQLite schema & index initialization

  // Check if categories are seeded
  const catCount = await get('SELECT COUNT(*) as count FROM categories');
  if (catCount.count === 0) {
    console.log('Seeding database...');
    // Seed Categories
    await run(`INSERT INTO categories (id, name, code, cycle_length, anchor_date) VALUES 
      (1, 'Conductors (COR)', 'COR', 21, '2026-08-01'),
      (2, 'TTI / Sleeper Staff', 'TTI_SLEEPER', 63, '2026-08-01'),
      (3, 'Ladies Staff / TTE', 'LADIES_TTE', 7, '2026-08-01')
    `);
    if (activeEngine === 'postgres' && pgPool) {
      await pgPool.query("SELECT setval(pg_get_serial_sequence('categories', 'id'), COALESCE(MAX(id), 1)) FROM categories").catch(() => {});
    }

    // Seed COR links (21 links)
    const corLinks = [
      { num: 1, trains: '17281, 17225', from: 'GNT, BZA', to: 'BZA, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (17225/26)', set_type: '3-Day Set' },
      { num: 2, trains: '17225, 17226', from: '--, GTL', to: 'GTL, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (17225/26)', set_type: '3-Day Set' },
      { num: 3, trains: '17226, 57210', from: '--, BZA', to: 'BZA, GNT', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (17225/26)', set_type: '3-Day Set' },
      { num: 4, trains: '17261', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'GNT-TPTY Exp (17261/12733)', set_type: '3-Day Set' },
      { num: 5, trains: '17261, 12733', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'GNT-TPTY Exp (17261/12733)', set_type: '3-Day Set' },
      { num: 6, trains: '12733', from: '--', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'GNT-TPTY Exp (17261/12733)', set_type: '3-Day Set' },
      { num: 7, trains: 'REST', from: '', to: '', coaches: '', rest: 1, set_name: 'Weekly Rest 1', set_type: 'Other / REST' },
      { num: 8, trains: '20629', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'VB & Narayanadri Exp (20629/12733)', set_type: '3-Day Set' },
      { num: 9, trains: '20629, 12733', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'VB & Narayanadri Exp (20629/12733)', set_type: '3-Day Set' },
      { num: 10, trains: '12733', from: '--', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'VB & Narayanadri Exp (20629/12733)', set_type: '3-Day Set' },
      { num: 11, trains: '12734', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'Narayanadri & VB Exp (12734/20630)', set_type: '3-Day Set' },
      { num: 12, trains: '12734, 20630', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'Narayanadri & VB Exp (12734/20630)', set_type: '3-Day Set' },
      { num: 13, trains: '20630', from: '--', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'Narayanadri & VB Exp (12734/20630)', set_type: '3-Day Set' },
      { num: 14, trains: 'REST', from: '', to: '', coaches: '', rest: 1, set_name: 'Weekly Rest 2', set_type: 'Other / REST' },
      { num: 15, trains: '67230, 18047', from: 'GNT, BZA', to: 'BZA, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (18047/17226)', set_type: '3-Day Set' },
      { num: 16, trains: '18047, 17226', from: '--, GTL', to: 'GTL, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (18047/17226)', set_type: '3-Day Set' },
      { num: 17, trains: '17226, 57201', from: '--, BZA', to: 'BZA, GNT', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (18047/17226)', set_type: '3-Day Set' },
      { num: 18, trains: '12734', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'Narayanadri & TPTY Exp (12734/17262)', set_type: '3-Day Set' },
      { num: 19, trains: '12734, 17262', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'Narayanadri & TPTY Exp (12734/17262)', set_type: '3-Day Set' },
      { num: 20, trains: '17262', from: '--', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'Narayanadri & TPTY Exp (12734/17262)', set_type: '3-Day Set' },
      { num: 21, trains: 'REST', from: '', to: '', coaches: '', rest: 1, set_name: 'Weekly Rest 3', set_type: 'Other / REST' }
    ];

    for (const link of corLinks) {
      await run(
        `INSERT INTO links (category_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, set_name, set_type) 
         VALUES (1, ?, ?, ?, ?, ?, ?, '2026-07-01', ?, ?)`,
        [link.num, link.trains, link.from, link.to, link.coaches, link.rest, link.set_name, link.set_type]
      );
    }

    // Seed COR Staff (21 staff members)
    const corStaff = [
      {
        "pos": 1,
        "name": "SK SALEEM",
        "desg": "TTI"
      },
      {
        "pos": 2,
        "name": "BRK REDDY",
        "desg": "CTI"
      },
      {
        "pos": 3,
        "name": "M KESHAVULU",
        "desg": "CTI"
      },
      {
        "pos": 4,
        "name": "S NAGALINGAPPA",
        "desg": "CTI"
      },
      {
        "pos": 5,
        "name": "VV PAVAN KUMAR",
        "desg": "CTI"
      },
      {
        "pos": 6,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 7,
        "name": "BV RAO",
        "desg": "CTI"
      },
      {
        "pos": 8,
        "name": "R BANGARAIAH",
        "desg": "TTI"
      },
      {
        "pos": 9,
        "name": "PRM ALI KHAN",
        "desg": "CTI"
      },
      {
        "pos": 10,
        "name": "VAN REDDY",
        "desg": "CTI"
      },
      {
        "pos": 11,
        "name": "MN RAO",
        "desg": "CTI"
      },
      {
        "pos": 12,
        "name": "KAKI SRINIVASA RAO",
        "desg": "CTI"
      },
      {
        "pos": 13,
        "name": "K RAMANAIAH",
        "desg": "CTI"
      },
      {
        "pos": 14,
        "name": "I DASARADHI",
        "desg": "CTI"
      },
      {
        "pos": 15,
        "name": "BP RAJA KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 16,
        "name": "TRS REDDY",
        "desg": "CTI"
      },
      {
        "pos": 17,
        "name": "KRM REDDY",
        "desg": "CTI"
      },
      {
        "pos": 18,
        "name": "CH RAMESH BABU",
        "desg": "TTI"
      },
      {
        "pos": 19,
        "name": "M SRINIVASULU",
        "desg": "CTI"
      },
      {
        "pos": 20,
        "name": "S PRAKASA RAO",
        "desg": "CTI"
      },
      {
        "pos": 21,
        "name": "KV RAMANA RAO",
        "desg": "CTI"
      }
    ];

    for (const person of corStaff) {
      await run(
        `INSERT INTO staff (name, designation, category_id, row_position, active, join_date) 
         VALUES (?, ?, 1, ?, 1, '2026-07-01')`,
        [person.name, person.desg, person.pos]
      );
    }

    // Seed TTI/Sleeper Links (63 links)
    const sleeperLinks = [
      { num: 1, trains: '17253', from: 'GNT', to: 'DHNE', coaches: 'AC+SL', rest: 0 },
      { num: 2, trains: '17252', from: 'DHNE', to: 'GNT', coaches: 'AC+SL', rest: 0 },
      { num: 3, trains: '12604', from: 'GNT', to: 'GNT/MAS (Day 1)', coaches: 'S1-S5', rest: 0 },
      { num: 4, trains: '12604,12603', from: 'GNT/MAS (Day 2)', to: 'MAS/GNT', coaches: 'S1-S5', rest: 0 },
      { num: 5, trains: '17251', from: 'GNT', to: 'GNT/DHNE (Day 1)', coaches: 'AC+SL', rest: 0 },
      { num: 61, trains: 'NON DAILY LINKS', from: '', to: '', coaches: '', rest: 0 },
      { num: 62, trains: 'NON DAILY LINKS', from: '', to: '', coaches: '', rest: 0 },
      { num: 63, trains: 'REST', from: '', to: '', coaches: '', rest: 1 }
    ];

    for (const link of sleeperLinks) {
      await run(
        `INSERT INTO links (category_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from) 
         VALUES (2, ?, ?, ?, ?, ?, ?, '2026-07-01')`,
        [link.num, link.trains, link.from, link.to, link.coaches, link.rest]
      );
    }

    // Seed TTI/Sleeper Staff (63 staff)
    const sleeperStaff = [
      {
        "pos": 1,
        "name": "P GOPALA RAO",
        "desg": "SRCCTC"
      },
      {
        "pos": 2,
        "name": "K KOTI REDDY",
        "desg": "TTI"
      },
      {
        "pos": 3,
        "name": "PV SUBBA RAO",
        "desg": "TTI"
      },
      {
        "pos": 4,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 5,
        "name": "LP KUMAR",
        "desg": "CTI"
      },
      {
        "pos": 6,
        "name": "K NARESH",
        "desg": "TTI"
      },
      {
        "pos": 7,
        "name": "D VANIL KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 8,
        "name": "K KUSHWANTH SINGH",
        "desg": "SRCCTC"
      },
      {
        "pos": 9,
        "name": "N KISHAN KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 10,
        "name": "Y MURALI KRISHNA",
        "desg": "TTI"
      },
      {
        "pos": 11,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 12,
        "name": "T SRIHARSHA",
        "desg": "TTI"
      },
      {
        "pos": 13,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 14,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 15,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 16,
        "name": "B RAJA KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 17,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 18,
        "name": "K GOPI",
        "desg": "SRCCTC"
      },
      {
        "pos": 19,
        "name": "P KRISHNA MOHAN",
        "desg": "TTI"
      },
      {
        "pos": 20,
        "name": "D ANVESH",
        "desg": "TTI"
      },
      {
        "pos": 21,
        "name": "Y KORNEL BABU",
        "desg": "TTI"
      },
      {
        "pos": 22,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 23,
        "name": "G VARADARAJULU",
        "desg": "TTI"
      },
      {
        "pos": 24,
        "name": "S SUBRAHMANYAM",
        "desg": "TTI"
      },
      {
        "pos": 25,
        "name": "D KHADER BASH",
        "desg": "SRTE"
      },
      {
        "pos": 26,
        "name": "A VENKI REDDY",
        "desg": "TTI"
      },
      {
        "pos": 27,
        "name": "P RAVI KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 28,
        "name": "O ANIL",
        "desg": "TTI"
      },
      {
        "pos": 29,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 30,
        "name": "SK JHA",
        "desg": "TTI"
      },
      {
        "pos": 31,
        "name": "SH MADHU BABU",
        "desg": "TTI"
      },
      {
        "pos": 32,
        "name": "K KRANTHI KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 33,
        "name": "SVSR KRISHNA",
        "desg": "TTI"
      },
      {
        "pos": 34,
        "name": "J VINAY KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 35,
        "name": "BVS REDDY",
        "desg": "TTI"
      },
      {
        "pos": 36,
        "name": "RNR NAIK",
        "desg": "SRCCTC"
      },
      {
        "pos": 37,
        "name": "NRC REDDY",
        "desg": "TTI"
      },
      {
        "pos": 38,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 39,
        "name": "P BALA KRISHNA",
        "desg": "TTI"
      },
      {
        "pos": 40,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 41,
        "name": "SK KHASIM",
        "desg": "TTI"
      },
      {
        "pos": 42,
        "name": "K DURGA RAO",
        "desg": "SRTE"
      },
      {
        "pos": 43,
        "name": "SK KARIMULLAH",
        "desg": "TTI"
      },
      {
        "pos": 44,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 45,
        "name": "KV SURESH",
        "desg": "TTI"
      },
      {
        "pos": 46,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 47,
        "name": "M NAGARAJU",
        "desg": "TTI"
      },
      {
        "pos": 48,
        "name": "U RAMA KRISHNA",
        "desg": "TTI"
      },
      {
        "pos": 49,
        "name": "M SURESH",
        "desg": "TTI"
      },
      {
        "pos": 50,
        "name": "U BALA JOJI",
        "desg": "SRCCTC"
      },
      {
        "pos": 51,
        "name": "B PAVAN KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 52,
        "name": "SUVVADA SRINU",
        "desg": "SRCCTC"
      },
      {
        "pos": 53,
        "name": "N VENKATESH",
        "desg": "TTI"
      },
      {
        "pos": 54,
        "name": "T SIVA KUMAR",
        "desg": "TTI"
      },
      {
        "pos": 55,
        "name": "KVB SANKAR",
        "desg": "TTI"
      },
      {
        "pos": 56,
        "name": "M VENKATESWARLU",
        "desg": "TTI"
      },
      {
        "pos": 57,
        "name": "SK MASTAN BASHA",
        "desg": "SRTE"
      },
      {
        "pos": 58,
        "name": "B SURESH",
        "desg": "TTI"
      },
      {
        "pos": 59,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 60,
        "name": "VACANT (V)",
        "desg": ""
      },
      {
        "pos": 61,
        "name": "N SWARNA BABU",
        "desg": "TTI"
      },
      {
        "pos": 62,
        "name": "Y SRIKANTH",
        "desg": "TTI"
      },
      {
        "pos": 63,
        "name": "VACANT (V)",
        "desg": ""
      }
    ];

    for (const person of sleeperStaff) {
      await run(
        `INSERT INTO staff (name, designation, category_id, row_position, active, join_date) 
         VALUES (?, ?, 2, ?, 1, '2026-07-01')`,
        [person.name, person.desg, person.pos]
      );
    }

    // Seed Ladies Staff Links (7 links)
    const ladiesLinks = [
      { num: 1, trains: '17261', from: 'GNT', to: '---', coaches: 'SL', rest: 0 },
      { num: 2, trains: '17261', from: '---', to: 'TPTY', coaches: 'SL', rest: 0 },
      { num: 3, trains: '12733', from: 'TPTY', to: '---', coaches: 'SL', rest: 0 },
      { num: 4, trains: '12733', from: '---', to: 'GNT', coaches: 'SL', rest: 0 },
      { num: 5, trains: '17261,17261', from: 'GNT/---', to: '---/TPTY', coaches: 'SL', rest: 0 },
      { num: 6, trains: '20630,20630', from: 'TPTY/---', to: '---/GNT', coaches: 'SL', rest: 0 },
      { num: 7, trains: 'REST', from: '', to: '', coaches: '', rest: 1 }
    ];

    for (const link of ladiesLinks) {
      await run(
        `INSERT INTO links (category_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from) 
         VALUES (3, ?, ?, ?, ?, ?, ?, '2026-07-01')`,
        [link.num, link.trains, link.from, link.to, link.coaches, link.rest]
      );
    }

    // Seed Ladies Staff (7 staff)
    const ladiesNames = [
      "VS CHANDRIKA", "V UMADEVI", "EV RAMANAMMA", "B KEJIA KUMARI", "SD SHAHEDA", "K SIVA PARVATHI", "M SIVA KUMARI"
    ];
    const ladiesStaff = ladiesNames.map((name, i) => ({
      name,
      desg: 'TTI',
      pos: i + 1
    }));

    for (const person of ladiesStaff) {
      await run(
        `INSERT INTO staff (name, designation, category_id, row_position, active, join_date) 
         VALUES (?, ?, 3, ?, 1, '2026-07-01')`,
        [person.name, person.desg, person.pos]
      );
    }

    console.log('Database seeded successfully!');
  }

  // Ensure Category 4: Leave Reserve (LR) Staff exists
  const lrCat = await get("SELECT * FROM categories WHERE id = 4 OR code = 'LR_STAFF'");
  if (!lrCat) {
    await run(
      `INSERT INTO categories (id, name, code, cycle_length, anchor_date)
       VALUES (4, 'Leave Reserve (LR) Staff', 'LR_STAFF', 22, '2026-08-01')`
    );
    if (activeEngine === 'postgres' && pgPool) {
      await pgPool.query("SELECT setval(pg_get_serial_sequence('categories', 'id'), COALESCE(MAX(id), 1)) FROM categories").catch(() => {});
    }
  }

  // Check if Category 4 staff is already seeded in the database
  const cat4StaffCount = await get("SELECT COUNT(*) as count FROM staff WHERE category_id = 4");
  if (!cat4StaffCount || cat4StaffCount.count === 0) {
    // Purge duplicate VA CHAKRAVARTHY from Category 4 only during initial seeding
    await run("DELETE FROM staff WHERE id = 119 OR (category_id = 4 AND (name LIKE '%CHAKRAVARTHY%' OR name LIKE '%CHAKRAVARTHI%'))");
    await run("DELETE FROM links WHERE category_id = 4 AND link_number = 23");

    // Seed LR Staff list initially ONLY IF no Category 4 staff exist
    const lrStaffSeed = [
      { pos: 1, name: 'CH SRINIVASA RAO', desg: 'CTI', rest: 'SUN' },
      { pos: 2, name: 'AG KRISHNA', desg: 'Sr.CCTC', rest: 'TUE' },
      { pos: 3, name: 'D RAKESH', desg: 'Sr.CCTC', rest: 'FRI' },
      { pos: 4, name: 'G SHIVAN', desg: 'Sr.CCTC', rest: 'MON' },
      { pos: 5, name: 'MVS NAGI REDDY', desg: 'Sr.CCTC', rest: 'MON' },
      { pos: 6, name: 'B VENKAT REDDY', desg: 'Sr.CCTC', rest: 'TUE' },
      { pos: 7, name: 'MSA RAJU', desg: 'Sr.CCTC', rest: 'MON' },
      { pos: 8, name: 'KB RAO', desg: 'Sr.CCTC', rest: 'FRI' },
      { pos: 9, name: 'SANJAY KUMAR', desg: 'Sr.CCTC', rest: 'MON' },
      { pos: 10, name: 'NC MEENA', desg: 'Sr.CCTC', rest: 'MON' },
      { pos: 11, name: 'T KANTHA RAO', desg: 'Sr.CCTC', rest: 'TUE' },
      { pos: 12, name: 'BR MEENA', desg: 'Sr.CCTC', rest: 'WED' },
      { pos: 13, name: 'T ANKAMMA RAO', desg: 'Sr.CCTC', rest: 'MON' },
      { pos: 14, name: 'MV RAMA REDDY', desg: 'Sr.CCTC', rest: 'FRI' },
      { pos: 15, name: 'MV ANJANEYULU', desg: 'Sr.CCTC', rest: 'FRI' },
      { pos: 16, name: 'SV SIVA KUMAR', desg: 'CCTC', rest: 'SUN' },
      { pos: 17, name: 'ELN RAO', desg: 'CCTC', rest: 'MON' },
      { pos: 18, name: 'V SRINIVASA RAO', desg: 'CCTC', rest: 'THU' },
      { pos: 19, name: 'K NAGA NAIK', desg: 'CCTC', rest: 'TUE' },
      { pos: 20, name: 'B P SINGH', desg: 'CCTC', rest: 'WED' },
      { pos: 21, name: 'R SAIDA NAIK', desg: 'CCTC', rest: 'SAT' },
      { pos: 22, name: 'S HYMA TULASI', desg: 'Sr.CCTC', rest: 'THU' }
    ];

    for (const s of lrStaffSeed) {
      const existing = await get('SELECT * FROM staff WHERE category_id = 4 AND row_position = ?', [s.pos]);
      if (!existing) {
        await run(
          `INSERT INTO staff (name, designation, category_id, row_position, active, rest_day, join_date)
           VALUES (?, ?, 4, ?, 1, ?, '2026-07-01')`,
          [s.name, s.desg, s.pos, s.rest]
        );
      }

      const existingLink = await get('SELECT * FROM links WHERE category_id = 4 AND link_number = ?', [s.pos]);
      if (!existingLink) {
        await run(
          `INSERT INTO links (category_id, link_number, train_numbers, from_station, to_station, coaches, is_rest, effective_from, set_name, set_type)
           VALUES (4, ?, ?, 'GNT', 'GNT', 'Relief / LR', 0, '2026-07-01', ?, 'Relief / LR')`,
          [s.pos, `LR-${s.pos} (${s.rest} Rest)`, `LR Link ${s.pos}`]
        );
      }
    }
  } else {
    // Keep category 4 cycle_length dynamically synced to actual staff count
    await run(`UPDATE categories SET cycle_length = ? WHERE id = 4 OR code = 'LR_STAFF'`, [cat4StaffCount.count]);
  }

  // Ensure published link_sets exist for seeded categories (runs on both PostgreSQL & SQLite)
  try {
    const existingSets = await all('SELECT COUNT(*) as count FROM link_sets');
    if (!existingSets || existingSets[0].count === 0) {
      const cats = await all('SELECT * FROM categories');
      for (const cat of cats) {
        const defaultDate = cat.id === 1 ? '2026-07-01' : '2020-01-01';
        const res = await run(
          `INSERT INTO link_sets (category_id, name, status, effective_from) VALUES (?, ?, 'published', ?)`,
          [cat.id, `${cat.name} (Current Link Schedule)`, defaultDate]
        );
        await run(
          `UPDATE links SET link_set_id = ?, status = 'published' WHERE category_id = ? AND (link_set_id IS NULL OR link_set_id = 0)`,
          [(res as any).lastID, cat.id]
        );
      }
    } else {
      await run(`UPDATE links SET status = 'published' WHERE status IS NULL OR status = ''`);
    }
  } catch (err) {
    console.error('Error migrating link sets in db.ts:', err);
  }

  if (activeEngine === 'sqlite') {
    // Create Non-Daily Trains table (PostgreSQL creates it via postgres_schema.sql)
    await run(`
      CREATE TABLE IF NOT EXISTS non_daily_trains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        day_of_week TEXT NOT NULL, -- 'SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'
        train_number TEXT NOT NULL,
        last_day_train_number TEXT,
        departure_station TEXT,
        departure_time TEXT,
        arrival_station TEXT,
        arrival_time TEXT,
        coaches TEXT DEFAULT 'SL / AC',
        last_day_coaches TEXT DEFAULT 'SL / AC',
        remarks TEXT,
        assigned_staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
        assigned_staff_name TEXT,
        total_days INTEGER DEFAULT 2,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);

    try { await run(`ALTER TABLE non_daily_trains ADD COLUMN last_day_train_number TEXT`); } catch (e) {}
    try { await run(`ALTER TABLE non_daily_trains ADD COLUMN last_day_coaches TEXT DEFAULT 'SL / AC'`); } catch (e) {}
    try { await run(`ALTER TABLE non_daily_trains ADD COLUMN from_date TEXT`); } catch (e) {}
    try { await run(`ALTER TABLE non_daily_trains ADD COLUMN to_date TEXT`); } catch (e) {}
    try { await run(`ALTER TABLE non_daily_trains ADD COLUMN total_days INTEGER DEFAULT 2`); } catch (e) {}
  }

  try {
    const known3Day = ['22882', '17221', '17069', '17261'];
    for (const tr of known3Day) {
      await run(`UPDATE non_daily_trains SET total_days = 3 WHERE train_number = ?`, [tr]);
    }
  } catch (e) {
    // ignore
  }

  // Auto-populate well-known return train pairs for non-daily services if not already populated
  try {
    const knownReturnPairs = [
      { day: 'SUNDAY', first: '17032', last: '17031' },
      { day: 'SUNDAY', first: '17231', last: '17232' },
      { day: 'SUNDAY', first: '02811', last: '02812' },
      { day: 'SUNDAY', first: '17425', last: '17426' },
      { day: 'MONDAY', first: '07609', last: '07610' },
      { day: 'MONDAY', first: '17646', last: '17625' },
      { day: 'MONDAY', first: '17637', last: '17638' },
      { day: 'MONDAY', first: '20629', last: '07198' },
      { day: 'MONDAY', first: '07227', last: '07228' },
      { day: 'TUESDAY', first: '17041', last: '17042' },
      { day: 'TUESDAY', first: '07615', last: '07616' },
      { day: 'TUESDAY', first: '17077', last: '17078' },
      { day: 'WEDNESDAY', first: '22882', last: '22881' },
      { day: 'WEDNESDAY', first: '17221', last: '17222' },
      { day: 'WEDNESDAY', first: '17069', last: '17262' },
      { day: 'THURSDAY', first: '12755', last: '12756' },
      { day: 'THURSDAY', first: '12604', last: '16357' },
      { day: 'THURSDAY', first: '17261', last: '17070' },
      { day: 'THURSDAY', first: '07001', last: '07002' },
      { day: 'FRIDAY', first: '17231', last: '17232' },
      { day: 'FRIDAY', first: '18063', last: '18064' },
      { day: 'FRIDAY', first: '07125', last: '07126' },
      { day: 'FRIDAY', first: '07195', last: '20630' },
      { day: 'FRIDAY', first: '17607', last: '17608' },
      { day: 'SATURDAY', first: '17221', last: '17222' },
      { day: 'SATURDAY', first: '17646', last: '17625' },
      { day: 'SATURDAY', first: '07193', last: '07194' },
      { day: 'SATURDAY', first: '16358', last: '12603' },
      { day: 'SATURDAY', first: '20629', last: '07196' }
    ];
    for (const p of knownReturnPairs) {
      if (p.day) {
        await run(`UPDATE non_daily_trains SET last_day_train_number = ? WHERE train_number = ? AND day_of_week = ? AND (last_day_train_number IS NULL OR last_day_train_number = '')`, [p.last, p.first, p.day]);
      } else {
        await run(`UPDATE non_daily_trains SET last_day_train_number = ? WHERE train_number = ? AND (last_day_train_number IS NULL OR last_day_train_number = '')`, [p.last, p.first]);
      }
    }
  } catch (e) {
    // Ignore migration errors
  }

  // Seed Non-Daily Trains if empty
  const nonDailyCount = await get('SELECT COUNT(*) as count FROM non_daily_trains');
  if (nonDailyCount.count === 0) {
    const nonDailyTrainsSeed = [
      // SUNDAY (4 beats)
      { day: 'SUNDAY', train: '17032', last: '17031', dep_stn: 'BZA', dep_time: '11:05', arr_stn: 'CHZ', arr_time: '12:40', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'SUNDAY', train: '17231', last: '17232', dep_stn: 'BZA', dep_time: '13:50', arr_stn: 'CHZ', arr_time: '20:40', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'SUNDAY', train: '02811', last: '02812', dep_stn: 'GNT', dep_time: '08:30', arr_stn: 'DMM', arr_time: '21:00', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'SUNDAY', train: '17425', last: '17426', dep_stn: 'GNT', dep_time: '10:40', arr_stn: 'SC', arr_time: '16:00', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },

      // MONDAY (5 beats)
      { day: 'MONDAY', train: '07609', last: '07610', dep_stn: 'GNT', dep_time: '02:55', arr_stn: 'RU', arr_time: '09:30', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: 'Runs TUE' },
      { day: 'MONDAY', train: '17646', last: '17625', dep_stn: 'GNT', dep_time: '08:50', arr_stn: 'SC', arr_time: '16:00', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'MONDAY', train: '17637', last: '17638', dep_stn: 'GNT', dep_time: '07:00', arr_stn: 'RU', arr_time: '14:30', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'MONDAY', train: '20629', last: '07198', dep_stn: 'GNT', dep_time: '19:10', arr_stn: 'RU', arr_time: '01:50', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'MONDAY', train: '07227', last: '07228', dep_stn: 'GNT', dep_time: '06:00', arr_stn: 'CHZ', arr_time: '12:00', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },

      // TUESDAY (3 beats)
      { day: 'TUESDAY', train: '17041', last: '17042', dep_stn: 'GNT', dep_time: '12:20', arr_stn: 'RU', arr_time: '19:20', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'TUESDAY', train: '07615', last: '07616', dep_stn: 'GNT', dep_time: '23:10', arr_stn: 'RU', arr_time: '08:10', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'TUESDAY', train: '17077', last: '17078', dep_stn: 'GNT', dep_time: '18:00', arr_stn: 'TPTY', arr_time: '02:30', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },

      // WEDNESDAY (3 beats)
      { day: 'WEDNESDAY', train: '22882', last: '22881', dep_stn: 'GNT', dep_time: '10:35', arr_stn: 'WADI', arr_time: '21:10', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'WEDNESDAY', train: '17221', last: '17222', dep_stn: 'GNT', dep_time: '13:35', arr_stn: 'WADI', arr_time: '00:05', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'WEDNESDAY', train: '17069', last: '17262', dep_stn: 'GNT', dep_time: '22:40', arr_stn: 'RU', arr_time: '07:15', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },

      // THURSDAY (4 beats)
      { day: 'THURSDAY', train: '12755', last: '12756', dep_stn: 'BZA', dep_time: '08:40', arr_stn: 'SC', arr_time: '02:40', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'THURSDAY', train: '12604', last: '16357', dep_stn: 'GNT', dep_time: '22:00', arr_stn: 'MAS', arr_time: '05:40', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'THURSDAY', train: '17261', last: '17070', dep_stn: 'GNT', dep_time: '16:30', arr_stn: 'TPTY', arr_time: '03:50', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'THURSDAY', train: '07001', last: '07002', dep_stn: 'GNT', dep_time: '16:30', arr_stn: 'TPTY', arr_time: '03:50', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },

      // FRIDAY (5 beats)
      { day: 'FRIDAY', train: '17231', last: '17232', dep_stn: 'BZA', dep_time: '13:50', arr_stn: 'CHZ', arr_time: '20:40', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'FRIDAY', train: '18063', last: '18064', dep_stn: 'GNT', dep_time: '09:45', arr_stn: 'DMM', arr_time: '20:30', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'FRIDAY', train: '07125', last: '07126', dep_stn: 'GNT', dep_time: '17:40', arr_stn: 'RU', arr_time: '01:10', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'FRIDAY', train: '07195', last: '20630', dep_stn: 'GNT', dep_time: '19:10', arr_stn: 'RU', arr_time: '01:50', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'FRIDAY', train: '17607', last: '17608', dep_stn: 'GNT', dep_time: '12:20', arr_stn: 'RU', arr_time: '19:20', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },

      // SATURDAY (5 beats)
      { day: 'SATURDAY', train: '17221', last: '17222', dep_stn: 'GNT', dep_time: '13:35', arr_stn: 'WADI', arr_time: '00:05', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'SATURDAY', train: '17646', last: '17625', dep_stn: 'GNT', dep_time: '13:35', arr_stn: 'SC', arr_time: '00:05', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'SATURDAY', train: '07193', last: '07194', dep_stn: 'GNT', dep_time: '05:30', arr_stn: 'KPD', arr_time: '16:30', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: 'Runs SUN' },
      { day: 'SATURDAY', train: '16358', last: '12603', dep_stn: 'GNT', dep_time: '14:00', arr_stn: 'MS', arr_time: '22:55', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' },
      { day: 'SATURDAY', train: '20629', last: '07196', dep_stn: 'GNT', dep_time: '19:10', arr_stn: 'RU', arr_time: '01:50', coaches: 'SL / AC', last_coaches: 'SL / AC', remarks: '' }
    ];

    for (const t of nonDailyTrainsSeed) {
      await run(
        `INSERT INTO non_daily_trains (day_of_week, train_number, last_day_train_number, departure_station, departure_time, arrival_station, arrival_time, coaches, last_day_coaches, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [t.day, t.train, t.last, t.dep_stn, t.dep_time, t.arr_stn, t.arr_time, t.coaches || 'SL / AC', t.last_coaches || 'SL / AC', t.remarks || null]
      );
    }
  }

  // ----------------------------------------------------
  // SENIORITY LIST TABLE & SEEDING (139 STAFF MEMBERS)
  // Hierarchy Priority: 1. CTI > 2. TTI > 3. SRTE > 4. Sr.CCTC > 5. CCTC
  // ----------------------------------------------------
  if (activeEngine === 'sqlite') {
    await run(`
      CREATE TABLE IF NOT EXISTS seniority_list (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sl_no INTEGER UNIQUE NOT NULL,
        name TEXT NOT NULL,
        designation TEXT NOT NULL,
        cug_number TEXT,
        contact_number TEXT,
        pf_number TEXT,
        email TEXT,
        desg_rank INTEGER,
        hierarchy_tier INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Ensure desg_rank, hierarchy_tier, and working_designation columns exist on existing DBs
    try { await run('ALTER TABLE seniority_list ADD COLUMN desg_rank INTEGER'); } catch (e) { }
    try { await run('ALTER TABLE seniority_list ADD COLUMN hierarchy_tier INTEGER'); } catch (e) { }
    try { await run("ALTER TABLE seniority_list ADD COLUMN working_designation TEXT"); } catch (e) { }
    for (const colName of [
      'hrms_id',
      'depot',
      'working_station',
      'joining_date_depot',
      'actually_working_depot',
      'pay_level',
      'pay_grade',
      'basic_pay',
      'gross_amount'
    ]) {
      try {
        await run(`ALTER TABLE seniority_list ADD COLUMN ${colName} TEXT`);
      } catch (e) { }
    }
  }

  // Keep VS Chandrika in TTI list (not in COR list) for working purposes
  try {
    await run("UPDATE seniority_list SET working_designation = 'TTI' WHERE name LIKE '%CHANDRIKA%'");
    await run("UPDATE staff SET designation = 'TTI' WHERE name LIKE '%CHANDRIKA%'");
  } catch (e) { }

  const seniorityCount = await get("SELECT COUNT(*) as count FROM seniority_list");
  if (seniorityCount.count === 0) {
    try {
      const seedData = JSON.parse(fs.readFileSync(path.join(__dirname, 'seniority_seed.json'), 'utf8'));
      for (const item of seedData) {
        const workingDesg = (item.name && item.name.includes('CHANDRIKA')) ? 'TTI' : item.desg;
        await run(
          `INSERT INTO seniority_list (sl_no, name, designation, cug_number, contact_number, pf_number, email, desg_rank, hierarchy_tier, working_designation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [item.sl_no, item.name, item.desg, item.cug, item.contact, item.pf, item.email, item.desg_rank, item.tier, workingDesg]
        );
      }
      console.log(`Seeded ${seedData.length} ticket checking staff into seniority_list.`);
    } catch (e) {
      console.error('Failed to seed seniority_list:', e.message);
    }
  } else {
    // Backfill any null desg_rank or hierarchy_tier in existing table (only if needed)
    try {
      const nullRank = await get("SELECT COUNT(*) as count FROM seniority_list WHERE desg_rank IS NULL");
      if (nullRank && nullRank.count > 0) {
      const tierMap = { 'CTI': 1, 'TTI': 2, 'SRTE': 3, 'Sr.CCTC': 4, 'SRCCTC': 4, 'CCTC': 5 };
      const allRows = await all("SELECT id, designation, sl_no, name FROM seniority_list ORDER BY sl_no ASC");
      const counters = {};
      for (const r of allRows) {
        const d = r.designation;
        counters[d] = (counters[d] || 0) + 1;
        const tier = tierMap[d] || 999;
        const workingDesg = (r.name && r.name.includes('CHANDRIKA')) ? 'TTI' : d;
        await run("UPDATE seniority_list SET desg_rank = ?, hierarchy_tier = ?, working_designation = ? WHERE id = ?", [counters[d], tier, workingDesg, r.id]);
      }
      }
    } catch (e) {
      console.error('Failed to backfill desg_rank in seniority_list:', e.message);
    }
  }

  // Apply PDF seniority enrichment (new detail columns + PF corrections + K Danial if missing) before staff sync
  try {
    await applySeniorityPdfEnrichment({ run, get, all });
  } catch (e: any) {
    console.error('Failed to apply seniority PDF enrichment:', e?.message || e);
  }

  // Sync staff table with seniority_list table (seniority_no, pf_no, designation)
  try {
    const norm = (s) => (s || '').toUpperCase().replace(/[\.\s_\-]/g, '');
    const manualMap = {
      'BP RAJA KUMAR': 67,
      'LP KUMAR': 21,
      'RNR NAIK': 110,
      'KV SURESH': 76,
      'B PAVAN KUMAR': 88,
      'Y SRIKANTH': 71,
      'K GOPI': 114,
      'O ANIL': 99,
      'B KEZIA KUMARI': 73,
      'AG KRISHNA': 108,
      'MVS NAGI REDDY': 118,
      'KB RAO': 121,
      'NC MEENA': 124,
      'BR MEENA': 126,
      'MV ANJANEYULU': 129,
      'ELN RAO': 137,
      'B P SINGH': 133
    };

    const allStaff = await all("SELECT id, name, designation, pf_no, seniority_no FROM staff");
    const allSeniority = await all("SELECT * FROM seniority_list");

    for (const staff of allStaff) {
      if (!staff.name || staff.name.toUpperCase().includes('VACANT')) continue;
      if (staff.name.trim().toUpperCase() === 'K DANIAL' && staff.designation !== 'CCTC' && staff.seniority_no) continue;

      let match = null;
      if (manualMap[staff.name.trim()]) {
        const slNo = manualMap[staff.name.trim()];
        match = allSeniority.find(s => s.sl_no === slNo);
      }

      if (!match) {
        const sNorm = norm(staff.name);
        match = allSeniority.find(sen => norm(sen.name) === sNorm && (!staff.designation || norm(sen.designation) === norm(staff.designation)))
          || allSeniority.find(sen => norm(sen.name) === sNorm);
      }

      if (!match) {
        const sNorm = norm(staff.name);
        match = allSeniority.find(sen => norm(sen.name).includes(sNorm) || sNorm.includes(norm(sen.name)));
      }

      if (match) {
        await run(
          `UPDATE staff SET seniority_no = ?, pf_no = ?, designation = COALESCE(NULLIF(designation, ''), ?), hrms_id = COALESCE(NULLIF(TRIM(hrms_id), ''), ?) WHERE id = ?`,
          [match.sl_no, match.pf_number, match.designation, match.hrms_id || null, staff.id]
        );
      }
    }

    // Ensure MV PRASAD (#1) and P PRATHAP (#6) exist in staff for Muster sheet (category_id = NULL) - only seed on initial database setup
    if (catCount && catCount.count === 0) {
      const musterExtra = [
        { name: 'MV PRASAD', desg: 'CTI', pf: '24609272641', seniority_no: 1 },
        { name: 'P PRATHAP', desg: 'CTI', pf: '24603967967', seniority_no: 6 }
      ];
      for (const m of musterExtra) {
        const existing = await get('SELECT id FROM staff WHERE seniority_no = ? AND category_id IS NULL', [m.seniority_no]);
        if (!existing) {
          await run(
            `INSERT INTO staff (name, designation, category_id, row_position, pf_no, seniority_no, active, join_date, bill_unit, pay_amount, doa, hq_station, rest_day, t_code_no, hrms_id)
             VALUES (?, ?, NULL, 0, ?, ?, 1, '2026-07-01', NULL, 68000, NULL, 'GNT', 'SUN', '7133', '')`,
            [m.name, m.desg, m.pf, m.seniority_no]
          );
        }
      }
    }

    // Always keep Category 1 (COR Links 1-21) strictly synced to official reference sheets
    const corLinkSync = [
      { num: 1, trains: '17281, 17225', from: 'GNT, BZA', to: 'BZA, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (17225/26)', set_type: '3-Day Set' },
      { num: 2, trains: '17225, 17226', from: '--, GTL', to: 'GTL, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (17225/26)', set_type: '3-Day Set' },
      { num: 3, trains: '17226, 57210', from: '--, BZA', to: 'BZA, GNT', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (17225/26)', set_type: '3-Day Set' },
      { num: 4, trains: '17261', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'GNT-TPTY Exp (17261/12733)', set_type: '3-Day Set' },
      { num: 5, trains: '17261, 12733', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'GNT-TPTY Exp (17261/12733)', set_type: '3-Day Set' },
      { num: 6, trains: '12733', from: '--', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'GNT-TPTY Exp (17261/12733)', set_type: '3-Day Set' },
      { num: 7, trains: 'REST', from: '', to: '', coaches: '', rest: 1, set_name: 'Weekly Rest 1', set_type: 'Other / REST' },
      { num: 8, trains: '20629', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'VB & Narayanadri Exp (20629/12733)', set_type: '3-Day Set' },
      { num: 9, trains: '20629, 12733', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'VB & Narayanadri Exp (20629/12733)', set_type: '3-Day Set' },
      { num: 10, trains: '12733/12734', from: 'GNT', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'VB & Narayanadri Exp (20629/12733)', set_type: '3-Day Set' },
      { num: 11, trains: '12734/20630', from: 'TPTY', to: 'TPTY', coaches: 'AC', rest: 0, set_name: 'Narayanadri & VB Exp (12734/20630)', set_type: '3-Day Set' },
      { num: 12, trains: '20630/12604', from: 'TPTY', to: 'GNT/GNT', coaches: 'AC', rest: 0, set_name: 'Narayanadri & VB Exp (12734/20630)', set_type: '3-Day Set' },
      { num: 13, trains: '12604/12603', from: 'MAS/MAS', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'Narayanadri & VB Exp (12734/20630)', set_type: '3-Day Set' },
      { num: 14, trains: 'REST', from: '', to: '', coaches: '', rest: 1, set_name: 'Weekly Rest 2', set_type: 'Other / REST' },
      { num: 15, trains: '67230, 18047', from: 'GNT, BZA', to: 'BZA, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (18047/17226)', set_type: '3-Day Set' },
      { num: 16, trains: '18047, 17226', from: '--, GTL', to: 'GTL, --', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (18047/17226)', set_type: '3-Day Set' },
      { num: 17, trains: '17226, 57201', from: '--, BZA', to: 'BZA, GNT', coaches: 'AC', rest: 0, set_name: 'Amaravati Exp (18047/17226)', set_type: '3-Day Set' },
      { num: 18, trains: '12734', from: 'GNT', to: '--', coaches: 'AC', rest: 0, set_name: 'Narayanadri & TPTY Exp (12734/17262)', set_type: '3-Day Set' },
      { num: 19, trains: '12734, 17262', from: '--, TPTY', to: 'TPTY, --', coaches: 'AC', rest: 0, set_name: 'Narayanadri & TPTY Exp (12734/17262)', set_type: '3-Day Set' },
      { num: 20, trains: '17262', from: '--', to: 'GNT', coaches: 'AC', rest: 0, set_name: 'Narayanadri & TPTY Exp (12734/17262)', set_type: '3-Day Set' },
      { num: 21, trains: 'REST', from: '', to: '', coaches: '', rest: 1, set_name: 'Weekly Rest 3', set_type: 'Other / REST' }
    ];

    // Initial Category 1 seed only when Category 1 links are empty so Train-Centric Roster edits persist across restarts
    const corLinkCount = await get('SELECT COUNT(*) as count FROM links WHERE category_id = 1');
    if (!corLinkCount || corLinkCount.count === 0) {
      for (const link of corLinkSync) {
        await run(
          `UPDATE links SET train_numbers = ?, from_station = ?, to_station = ?, coaches = ?, is_rest = ?, set_name = ?, set_type = ? 
           WHERE category_id = 1 AND link_number = ?`,
          [link.trains, link.from, link.to, link.coaches, link.rest, link.set_name, link.set_type, link.num]
        );
      }
    }
  } catch (e) {
    console.error('Failed to sync staff seniority/pf details:', e.message);
  }
}

async function initDb() {
  if (initDbPromise) return initDbPromise;
  isInitializing = true;
  initDbPromise = (async () => {
    try {
      await initDbInternal();
    } finally {
      isInitializing = false;
    }
  })();
  return initDbPromise;
}

/**
 * Synchronize staff PF numbers into users table
 * Allows employees to log in using their PF number as username and password
 */
async function syncStaffPfAccounts(runFn, allFn, getFn) {
  try {
    // 1. Ensure VACANT positions never retain dummy PF numbers or create ghost user accounts
    try {
      await runFn("UPDATE staff SET pf_no = NULL WHERE (name LIKE '%VACANT%' OR designation = '') AND pf_no = '07323475'");
      await runFn("DELETE FROM users WHERE username = '07323475' OR name LIKE '%VACANT%'");
    } catch (cleanErr) { }

    // Fast-path check: if staff user accounts are already provisioned, skip redundant network updates
    const userCount = await getFn("SELECT COUNT(*) as count FROM users WHERE role = 'Employee'");
    if (userCount && userCount.count >= 50) {
      console.log(`[Auth Provisioning] Staff PF accounts already synchronized (${userCount.count} accounts).`);
      return;
    }

    const staffList = await allFn("SELECT id, name, pf_no, designation, pin_hash FROM staff WHERE pf_no IS NOT NULL AND TRIM(pf_no) != '' AND name NOT LIKE '%VACANT%'");
    if (!staffList || staffList.length === 0) return;

    let createdCount = 0;
    for (const s of staffList) {
      const cleanPf = s.pf_no.trim().toLowerCase();
      const existing = await getFn(
        'SELECT id, username, role, staff_id, pin_hash FROM users WHERE LOWER(TRIM(username)) = ? OR staff_id = ? ORDER BY (CASE WHEN pin_hash IS NOT NULL THEN 0 ELSE 1 END), id ASC',
        [cleanPf, s.id]
      );

      let pinRow = null;
      try {
        pinRow = await getFn('SELECT pin_hash FROM staff_pins WHERE pf_no = ? OR staff_id = ?', [cleanPf, s.id]);
      } catch (e) { }
      const effectivePin = (pinRow && pinRow.pin_hash) || (existing && existing.pin_hash) || s.pin_hash || null;

      if (!existing) {
        const hash = await bcrypt.hash(s.pf_no.trim(), 10);
        await runFn(
          `INSERT INTO users (username, name, email, password_hash, pin_hash, role, status, staff_id, created_at, approved_at, approved_by)
           VALUES (?, ?, NULL, ?, ?, 'Employee', 'APPROVED', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'System PF Auto-Provision')`,
          [cleanPf, s.name, hash, effectivePin, s.id]
        );
        createdCount++;
      } else {
        const targetRole = (existing.role || '').toLowerCase() === 'admin' ? 'Admin' : 'Employee';
        // Always preserve existing PIN hash and synchronize
        await runFn(
          "UPDATE users SET staff_id = ?, username = ?, role = ?, status = 'APPROVED', pin_hash = COALESCE(pin_hash, ?) WHERE id = ?",
          [s.id, cleanPf, targetRole, effectivePin, existing.id]
        );
      }

      // If staff table was missing the pin_hash but user/staff_pins had it, sync to staff table
      if (effectivePin && !s.pin_hash) {
        await runFn("UPDATE staff SET pin_hash = ? WHERE id = ?", [effectivePin, s.id]);
      }

      // If staff_pins was missing it but effectivePin was present, store in staff_pins
      if (effectivePin && (!pinRow || !pinRow.pin_hash)) {
        try {
          await runFn(
            `INSERT INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until)
             VALUES (?, ?, ?, 0, NULL)
             ON CONFLICT (pf_no) DO UPDATE SET pin_hash = COALESCE(staff_pins.pin_hash, EXCLUDED.pin_hash)`,
            [cleanPf, s.id, effectivePin]
          );
        } catch (e) {
          try {
            await runFn(`INSERT OR IGNORE INTO staff_pins (pf_no, staff_id, pin_hash, failed_attempts, locked_until) VALUES (?, ?, ?, 0, NULL)`, [cleanPf, s.id, effectivePin]);
          } catch (err) { }
        }
      }
    }
    if (createdCount > 0) {
      console.log(`[Auth Provisioning] Synchronized ${createdCount} staff PF accounts.`);
    }
  } catch (err) {
    console.error('Error synchronizing staff PF accounts:', err.message);
  }
}

const getDbEngine = () => activeEngine;
const getDbPath = () => (activeEngine === 'postgres' ? `postgres://${activePgDatabaseLabel || 'postgresql'}` : dbPath);
const getPool = () => pgPool;

module.exports = {
  db: getSqliteDb,
  getDbEngine,
  getDbPath,
  getPool,
  normalizeSqlForPostgres,
  initDb,
  closeDatabase,
  syncStaffPfAccounts: () => syncStaffPfAccounts(run, all, get),
  run,
  all,
  get,
  withTransaction
};

export {
  getSqliteDb as db,
  getDbEngine,
  getDbPath,
  getPool,
  activeEngine,
  pgPool,
  normalizeSqlForPostgres,
  initDb,
  closeDatabase,
  run,
  all,
  get,
  withTransaction
};

