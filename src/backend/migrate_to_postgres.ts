/**
 * ============================================================================
 * RAILWAY ROSTER MANAGER — SQLITE TO POSTGRESQL DATA MIGRATION ENGINE
 * ============================================================================
 *
 * Usage:
 *   npm run migrate:postgres
 *   # or:
 *   npx tsx src/backend/migrate_to_postgres.ts
 *
 * Reads configuration from .env / environment variables:
 *   DATABASE_URL=postgresql://user:password@host:5432/dbname?sslmode=require
 *   (or PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PGSSLMODE, PGSSL_CA)
 */

require('dotenv').config();
import fs from 'fs';
import path from 'path';
import { buildPgConnectionConfig } from './pg_connection';
const sqlite3 = require('sqlite3').verbose();
const { Client } = require('pg');

const sqliteDbPath = process.env.SQLITE_DB_PATH || path.join(__dirname, 'roster.db');
const schemaSqlPath = path.join(__dirname, 'postgres_schema.sql');

const TABLES_IN_ORDER = [
  'categories',
  'link_sets',
  'links',
  'roster_versions',
  'staff',
  'users',
  'staff_pins',
  'seniority_list',
  'staff_roster_assignments',
  'non_daily_trains',
  'slot_customizations',
  'overrides',
  'leave_requests',
  'audit_logs',
  'duty_register_entry',
  'duty_register_staff',
  'ta_entries',
  'nda_entries',
  'diary_entries',
  'actual_train_runs',
  'muster_records',
  'daily_earnings_entries',
  'lr_duty_completions',
  'train_ta_nda_rules',
  'lr_sheet_records',
  'feedbacks',
  'ta_approvals',
  'sms_notifications',
  'general_summary_remittance'
];

const TABLES_WITH_ID = new Set([
  'categories',
  'link_sets',
  'links',
  'roster_versions',
  'staff',
  'users',
  'seniority_list',
  'staff_roster_assignments',
  'non_daily_trains',
  'overrides',
  'leave_requests',
  'audit_logs',
  'duty_register_entry',
  'ta_entries',
  'nda_entries',
  'diary_entries',
  'actual_train_runs',
  'muster_records',
  'daily_earnings_entries',
  'lr_duty_completions',
  'train_ta_nda_rules',
  'lr_sheet_records',
  'feedbacks',
  'ta_approvals',
  'sms_notifications',
  'general_summary_remittance'
]);

const NUMERIC_TYPES = new Set([
  'integer',
  'smallint',
  'bigint',
  'double precision',
  'real',
  'numeric',
  'decimal'
]);

function getMigrationClientConfig(): { clientConfig: any; displayLabel: string } {
  const hasPgUrl = Boolean((process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)?.trim());
  if (!hasPgUrl && !process.env.PGHOST && !process.env.PGDATABASE) {
    throw new Error(
      'Missing PostgreSQL credentials! Set DATABASE_URL=postgresql://... (or PGHOST/PGUSER/PGPASSWORD/PGDATABASE) in .env first.'
    );
  }
  const { pgConfig, displayLabel } = buildPgConnectionConfig(true);
  return { clientConfig: pgConfig, displayLabel };
}

function deduplicateStaffPins(rows: any[]): any[] {
  const byPf = new Map<string, any>();
  for (const r of rows) {
    const cleanPf = String(r.pf_no || '').trim().toLowerCase();
    if (!cleanPf) continue;
    const prev = byPf.get(cleanPf);
    if (!prev) {
      byPf.set(cleanPf, { ...r, pf_no: cleanPf });
      continue;
    }
    const prevHasPin = Boolean(prev.pin_hash && String(prev.pin_hash).trim());
    const currHasPin = Boolean(r.pin_hash && String(r.pin_hash).trim());
    const prevTs = String(prev.updated_at || prev.created_at || '');
    const currTs = String(r.updated_at || r.created_at || '');
    if ((!prevHasPin && currHasPin) || (currHasPin === prevHasPin && currTs >= prevTs)) {
      byPf.set(cleanPf, { ...r, pf_no: cleanPf });
    }
  }
  return Array.from(byPf.values());
}

function sanitizeValue(val: any, colName: string, pgType: string, tableName: string): any {
  if (val === undefined || val === null) return null;

  // Empty strings inside numeric/integer SQLite columns crash PostgreSQL typed columns
  if (NUMERIC_TYPES.has(pgType)) {
    if (val === '' || (typeof val === 'string' && val.trim() === '')) return null;
    const n = Number(val);
    return Number.isNaN(n) ? null : n;
  }

  if (tableName === 'users' && colName === 'email' && typeof val === 'string' && val.trim() === '') {
    return null;
  }

  return val;
}

async function migrate() {
  console.log('\n================================================================');
  console.log('🐘 RAILWAY ROSTER MANAGER — SQLITE → POSTGRESQL MIGRATION');
  console.log('================================================================\n');

  if (!fs.existsSync(sqliteDbPath)) {
    console.error(`❌ SQLite source database not found at: ${sqliteDbPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(schemaSqlPath)) {
    console.error(`❌ PostgreSQL schema file not found at: ${schemaSqlPath}`);
    process.exit(1);
  }

  const { clientConfig, displayLabel } = getMigrationClientConfig();
  console.log(`Source SQLite : ${sqliteDbPath}`);
  console.log(`Target Postgres: ${displayLabel}`);

  const pgClient = new Client(clientConfig);
  await pgClient.connect();
  console.log('✓ Connected to PostgreSQL.\n');

  const sqlite = new sqlite3.Database(sqliteDbPath, sqlite3.OPEN_READONLY);
  const sqliteAll = (sql: string, params: any[] = []): Promise<any[]> =>
    new Promise((resolve, reject) => {
      sqlite.all(sql, params, (err: any, rows: any[]) => (err ? reject(err) : resolve(rows || [])));
    });

  try {
    console.log('Applying PostgreSQL schema (postgres_schema.sql)...');
    const schemaSql = fs.readFileSync(schemaSqlPath, 'utf8');
    await pgClient.query(schemaSql);
    console.log('✓ Schema ready.\n');

    // Discover columns & PostgreSQL types per table
    const colInfoRes = await pgClient.query(
      `SELECT table_name, column_name, data_type
       FROM information_schema.columns
       WHERE table_schema = 'public'
       ORDER BY table_name, ordinal_position`
    );
    const pgColumnsByTable = new Map<string, Map<string, string>>();
    for (const r of colInfoRes.rows) {
      if (!pgColumnsByTable.has(r.table_name)) pgColumnsByTable.set(r.table_name, new Map());
      pgColumnsByTable.get(r.table_name)!.set(r.column_name, r.data_type.toLowerCase());
    }

    const sqliteTablesRows = await sqliteAll(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    );
    const sqliteTableSet = new Set(sqliteTablesRows.map(r => r.name));

    await pgClient.query('BEGIN');

    // Clear target tables idempotently so repeated runs never collide with seed data or PKs
    const existingPgTables = TABLES_IN_ORDER.filter(t => pgColumnsByTable.has(t));
    if (existingPgTables.length > 0) {
      await pgClient.query(`TRUNCATE TABLE ${existingPgTables.map(t => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
      console.log('✓ Cleared target PostgreSQL tables for clean idempotent migration.\n');
    }

    console.log('Table                          | Source Rows | Migrated Rows | Status');
    console.log('-------------------------------+-------------+---------------+--------');

    let totalSource = 0;
    let totalMigrated = 0;

    for (const tableName of TABLES_IN_ORDER) {
      const pgColsMap = pgColumnsByTable.get(tableName);
      if (!pgColsMap || !sqliteTableSet.has(tableName)) {
        console.log(`${tableName.padEnd(30)} |           0 |             0 | SKIPPED (missing)`);
        continue;
      }

      const rawRows = await sqliteAll(`SELECT * FROM "${tableName}"`);
      const sourceCount = rawRows.length;
      totalSource += sourceCount;

      const rows = tableName === 'staff_pins' ? deduplicateStaffPins(rawRows) : rawRows;
      if (rows.length === 0) {
        console.log(`${tableName.padEnd(30)} | ${String(sourceCount).padStart(11)} | ${String(0).padStart(13)} | OK (empty)`);
        continue;
      }

      // Only transfer columns present in both SQLite rows and PostgreSQL schema
      const sqliteColSet = new Set<string>();
      for (const r of rows) {
        for (const k of Object.keys(r)) sqliteColSet.add(k);
      }
      const cols = Array.from(pgColsMap.keys()).filter(c => sqliteColSet.has(c));

      // Keep batch size safely below Postgres 65,535 bind parameter limit
      const batchSize = Math.max(1, Math.min(200, Math.floor(5000 / Math.max(1, cols.length))));
      const colListSql = cols.map(c => `"${c}"`).join(', ');

      for (let offset = 0; offset < rows.length; offset += batchSize) {
        const batch = rows.slice(offset, offset + batchSize);
        const values: any[] = [];
        const rowPlaceholders: string[] = [];

        for (const row of batch) {
          const singleRowParams: string[] = [];
          for (const col of cols) {
            const pgType = pgColsMap.get(col) || 'text';
            values.push(sanitizeValue(row[col], col, pgType, tableName));
            singleRowParams.push(`$${values.length}`);
          }
          rowPlaceholders.push(`(${singleRowParams.join(', ')})`);
        }

        const insertSql = `INSERT INTO "${tableName}" (${colListSql}) VALUES ${rowPlaceholders.join(', ')}`;
        await pgClient.query(insertSql, values);
      }

      // Reset SERIAL sequence for tables with integer primary key `id`
      if (TABLES_WITH_ID.has(tableName)) {
        await pgClient.query(
          `SELECT setval(pg_get_serial_sequence($1, 'id'), COALESCE((SELECT MAX(id) FROM "${tableName}"), 1), (SELECT COUNT(*) > 0 FROM "${tableName}"))`,
          [tableName]
        );
      }

      const verifyRes = await pgClient.query(`SELECT COUNT(*)::int AS cnt FROM "${tableName}"`);
      const pgCount = verifyRes.rows[0]?.cnt ?? 0;
      totalMigrated += pgCount;

      const status =
        tableName === 'staff_pins'
          ? `OK (dedup ${sourceCount}→${pgCount})`
          : pgCount === sourceCount
            ? 'OK'
            : `MISMATCH (${pgCount} != ${sourceCount})`;

      console.log(
        `${tableName.padEnd(30)} | ${String(sourceCount).padStart(11)} | ${String(pgCount).padStart(13)} | ${status}`
      );
    }

    await pgClient.query('COMMIT');

    console.log('-------------------------------+-------------+---------------+--------');
    console.log(`\n🎉 MIGRATION COMPLETE! Migrated ${totalMigrated} rows (from ${totalSource} SQLite rows) into PostgreSQL.`);
    console.log('\nNext steps:');
    console.log('  1. Ensure your .env has:');
    console.log('       DB_TYPE=postgres');
    console.log('       DATABASE_URL=<your PostgreSQL connection string>');
    console.log('  2. Set the same DB_TYPE=postgres and DATABASE_URL in Render Environment Variables.');
    console.log('  3. Start/restart the server (`npm start` or `npm run dev:backend`).\n');
  } catch (err) {
    await pgClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    sqlite.close();
    await pgClient.end().catch(() => {});
  }
}

migrate().catch((err) => {
  console.error('\n❌ PostgreSQL Migration Failed:', err?.message || err);
  process.exit(1);
});
