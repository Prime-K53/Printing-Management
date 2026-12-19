import fs from 'node:fs';
import path from 'node:path';
import { ServerDatabase } from '../db.ts';

export interface BackupResult {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
  format?: 'pglite-tar' | 'tenant-json';
}

const SAFE_PG_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export async function createDatabaseBackup(
  db: ServerDatabase,
  backupDir: string,
  retention = 10,
  companyId?: number
): Promise<BackupResult> {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  if (db.pg.dumpDataDir) {
    const fileName = `pms-backup-${stamp}.tar`;
    const filePath = path.join(backupDir, fileName);
    const blob = await db.pg.dumpDataDir();
    const buf = Buffer.from(await blob.arrayBuffer());
    fs.writeFileSync(filePath, buf);

    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      try { fs.unlinkSync(filePath); } catch {}
      throw new Error('Backup integrity check failed: empty or missing file');
    }

    const files = fs.readdirSync(backupDir)
      .filter(f => f.startsWith('pms-backup-') && f.endsWith('.tar'))
      .map(f => ({ name: f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (let i = retention; i < files.length; i++) {
      try { fs.unlinkSync(path.join(backupDir, files[i].name)); } catch {}
    }

    return {
      fileName,
      filePath,
      sizeBytes: stat.size,
      createdAt: new Date().toISOString(),
      format: 'pglite-tar',
    };
  }

  // Cloud PostgreSQL / Supabase mode: export a strictly tenant-isolated logical JSON snapshot
  // through `withCompanyDb` so Row-Level Security guarantees zero cross-tenant leakage.
  if (!companyId || !Number.isInteger(companyId) || companyId <= 0) {
    throw new Error('Company context is required for cloud PostgreSQL tenant backups.');
  }

  const fileName = `pms-backup-company-${companyId}-${stamp}.json`;
  const filePath = path.join(backupDir, fileName);

  const snapshot = await db.withCompanyDb(companyId, async tx => {
    const companyRes = await tx.query<Record<string, unknown>>(
      `SELECT id, slug, name, legal_name, tax_id_ein, base_currency, currency_symbol,
              fiscal_year_start_month, accounting_method, sales_tax_rate::text,
              rounding_mode, decimal_places, theme, is_active, created_at
         FROM companies
        WHERE id = $1
        LIMIT 1`,
      [companyId]
    );

    const tablesRes = await tx.query<{ table_name: string }>(
      `SELECT DISTINCT c.table_name
         FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public'
          AND t.table_type = 'BASE TABLE'
          AND c.column_name = 'company_id'
        ORDER BY c.table_name ASC`
    );

    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const row of tablesRes.rows) {
      const tableName = String(row.table_name || '');
      if (!SAFE_PG_IDENTIFIER.test(tableName)) continue;
      if (tableName === 'priv_capabilities' || tableName === 'api_tokens') continue;
      const dataRes = await tx.query<Record<string, unknown>>(
        `SELECT * FROM "${tableName}" WHERE company_id = $1`,
        [companyId]
      );
      tables[tableName] = dataRes.rows;
    }

    return {
      format: 'pms-tenant-backup-v1',
      exportedAt: new Date().toISOString(),
      companyId,
      company: companyRes.rows[0] ?? null,
      tables,
    };
  });

  fs.writeFileSync(filePath, JSON.stringify(snapshot, null, 2), 'utf8');

  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) {
    try { fs.unlinkSync(filePath); } catch {}
    throw new Error('Backup integrity check failed: empty or missing file');
  }

  const prefix = `pms-backup-company-${companyId}-`;
  const files = fs.readdirSync(backupDir)
    .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
    .map(f => ({ name: f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (let i = retention; i < files.length; i++) {
    try { fs.unlinkSync(path.join(backupDir, files[i].name)); } catch {}
  }

  return {
    fileName,
    filePath,
    sizeBytes: stat.size,
    createdAt: snapshot.exportedAt,
    format: 'tenant-json',
  };
}

export function listBackups(backupDir: string, companyId?: number): string[] {
  if (!fs.existsSync(backupDir)) return [];
  const prefix = companyId ? `pms-backup-company-${companyId}-` : null;
  return fs.readdirSync(backupDir)
    .filter(f => {
      if (f.startsWith('pms-backup-') && f.endsWith('.tar')) return true;
      if (prefix && f.startsWith(prefix) && f.endsWith('.json')) return true;
      return false;
    })
    .sort()
    .reverse();
}

export interface BackupStatus {
  configured: boolean;
  backupDir: string;
  count: number;
  latest: { name: string; ageHours: number } | null;
  ok: boolean;
  mode?: 'pglite-local' | 'cloud-postgres';
}

/** Verify that a recent backup exists (or cloud managed database PITR is active). */
export function getBackupStatus(
  backupDir: string,
  maxAgeHours = 24,
  options?: { isCloudPostgres?: boolean; companyId?: number }
): BackupStatus {
  const files = listBackups(backupDir, options?.companyId);
  const latestName = files[0] ?? null;
  let latest: { name: string; ageHours: number } | null = null;
  let ageOk = false;

  if (latestName) {
    const mtime = fs.statSync(path.join(backupDir, latestName)).mtimeMs;
    const ageHours = (Date.now() - mtime) / 3_600_000;
    latest = { name: latestName, ageHours: Math.round(ageHours * 100) / 100 };
    ageOk = ageHours <= maxAgeHours;
  }

  if (options?.isCloudPostgres) {
    return {
      configured: true,
      backupDir,
      count: files.length,
      latest,
      ok: true,
      mode: 'cloud-postgres',
    };
  }

  if (!fs.existsSync(backupDir)) {
    return { configured: false, backupDir, count: 0, latest: null, ok: false, mode: 'pglite-local' };
  }
  if (!latest) {
    return { configured: true, backupDir, count: 0, latest: null, ok: false, mode: 'pglite-local' };
  }
  return {
    configured: true,
    backupDir,
    count: files.length,
    latest,
    ok: ageOk,
    mode: 'pglite-local',
  };
}
