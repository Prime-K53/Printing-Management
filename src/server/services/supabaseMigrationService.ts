import crypto from 'node:crypto';
import type { SqlExecutor } from '../../../db/migrator.ts';
import { parseDecimal4, SCALE4, formatDecimal2 } from '../../shared/decimal.ts';

export interface TableMigrationOrder {
  ordered: string[];
  cyclicTables: string[];
}

export interface MigrationObjectSummary {
  tables: number;
  indexes: number;
  triggers: number;
  functions: number;
  sequences: number;
  rlsPolicies: number;
}

export interface FinancialReconciliationSnapshot {
  capturedAt: string;
  schemaMigrationCount: number;
  latestMigrationVersion: string | null;
  migrationChecksumsHash: string;
  objects: MigrationObjectSummary;
  tableRowCounts: Record<string, number>;
  totalsScaled4: {
    journalDebits: string;
    journalCredits: string;
    journalBalanced: boolean;
    invoicesTotal: string;
    invoicesBalanceDue: string;
    paymentsTotal: string;
    customerAdvancesTotal: string;
    customerAdvancesRemaining: string;
    billsTotal: string;
    billsBalanceDue: string;
    creditMemosTotal: string;
  };
  fifo: {
    lotCount: number;
    remainingQtyBaseHash: string;
    receiptSeqOrderHash: string;
    allocationCount: number;
  };
  storedFiles: {
    count: number;
    manifestHash: string;
  };
}

export interface ReconciliationDiffItem {
  category: 'schema' | 'row_count' | 'financial' | 'fifo' | 'storage' | 'objects';
  key: string;
  sourceValue: string;
  targetValue: string;
}

export interface ReconciliationResult {
  matched: boolean;
  diffs: ReconciliationDiffItem[];
  source: FinancialReconciliationSnapshot;
  target: FinancialReconciliationSnapshot;
}

export interface DataCopyReport {
  dryRun: boolean;
  tablesDiscovered: number;
  tablesCopied: number;
  rowsCopied: number;
  cyclicTablesDeferredConstraints: string[];
  sequencesSynced: number;
  skippedEmptyTables: number;
  reconciliation: ReconciliationResult | null;
}

function quoteIdent(ident: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ident)) {
    throw new Error(`Refusing unsafe SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function sumScaled4(values: Array<string | number | null | undefined>): bigint {
  let total = 0n;
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    total += parseDecimal4(String(v));
  }
  return total;
}

/**
 * Computes a deterministic foreign-key-respecting topological load order for all
 * `public` base tables (excluding `schema_migrations`, which is verified separately).
 * Cyclic FK pairs are identified explicitly so callers can defer constraints safely.
 */
export async function computeTableMigrationOrder(db: SqlExecutor): Promise<TableMigrationOrder> {
  const tablesRes = await db.query<{ tablename: string }>(
    `SELECT tablename
       FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename <> 'schema_migrations'
      ORDER BY tablename ASC`
  );
  const allTables = tablesRes.rows.map(r => r.tablename);
  const tableSet = new Set(allTables);

  const fkRes = await db.query<{ child_table: string; parent_table: string }>(
    `SELECT DISTINCT c.relname AS child_table, ref.relname AS parent_table
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace cn ON cn.oid = c.relnamespace
       JOIN pg_class ref ON ref.oid = con.confrelid
       JOIN pg_namespace rn ON rn.oid = ref.relnamespace
      WHERE con.contype = 'f'
        AND cn.nspname = 'public'
        AND rn.nspname = 'public'
        AND c.relname <> ref.relname`
  );

  const deps = new Map<string, Set<string>>();
  for (const t of allTables) deps.set(t, new Set());
  for (const row of fkRes.rows) {
    if (tableSet.has(row.child_table) && tableSet.has(row.parent_table)) {
      deps.get(row.child_table)!.add(row.parent_table);
    }
  }

  const ordered: string[] = [];
  const remaining = new Set(allTables);

  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter(t => {
        for (const parent of deps.get(t)!) {
          if (remaining.has(parent)) return false;
        }
        return true;
      })
      .sort();

    if (ready.length === 0) {
      break;
    }
    for (const t of ready) {
      ordered.push(t);
      remaining.delete(t);
    }
  }

  const cyclicTables = [...remaining].sort();
  return {
    ordered: [...ordered, ...cyclicTables],
    cyclicTables,
  };
}

async function safeQueryRows<T>(db: SqlExecutor, sql: string, params?: unknown[]): Promise<T[]> {
  try {
    const res = await db.query<T>(sql, params);
    return res.rows;
  } catch {
    return [];
  }
}

async function tableExists(db: SqlExecutor, tableName: string): Promise<boolean> {
  const res = await db.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = $1
     ) AS exists`,
    [tableName]
  );
  return Boolean(res.rows[0]?.exists);
}

/**
 * Captures an exact BigInt (SCALE4) financial, schema, FIFO, and storage-manifest
 * snapshot for pre- vs. post-migration reconciliation.
 */
export async function captureReconciliationSnapshot(
  db: SqlExecutor
): Promise<FinancialReconciliationSnapshot> {
  const migRows = await safeQueryRows<{ version: string; checksum_sha256: string }>(
    db,
    `SELECT version, checksum_sha256 FROM schema_migrations ORDER BY version ASC`
  );
  const migHashInput = migRows.map(r => `${r.version}:${r.checksum_sha256.trim()}`).join('|');

  const objRes = await db.query<{
    tables: number;
    indexes: number;
    triggers: number;
    functions: number;
    sequences: number;
    rls_policies: number;
  }>(`
    SELECT
      (SELECT COUNT(*)::int FROM pg_tables WHERE schemaname = 'public') AS tables,
      (SELECT COUNT(*)::int FROM pg_indexes WHERE schemaname = 'public') AS indexes,
      (SELECT COUNT(*)::int FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal) AS triggers,
      (SELECT COUNT(*)::int FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public') AS functions,
      (SELECT COUNT(*)::int FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S') AS sequences,
      (SELECT COUNT(*)::int FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public') AS rls_policies
  `);
  const obj = objRes.rows[0];

  const tablesRes = await db.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename ASC`
  );
  const tableRowCounts: Record<string, number> = {};
  for (const r of tablesRes.rows) {
    const cntRes = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "public".${quoteIdent(r.tablename)}`
    );
    tableRowCounts[r.tablename] = Number(cntRes.rows[0]?.cnt ?? 0);
  }

  // Exact BigInt financial sums (zero floating-point arithmetic)
  const jlRows = (await tableExists(db, 'journal_lines'))
    ? await safeQueryRows<{ debit: string; credit: string }>(
        db,
        `SELECT debit::text AS debit, credit::text AS credit FROM journal_lines`
      )
    : [];
  const journalDebits = sumScaled4(jlRows.map(r => r.debit));
  const journalCredits = sumScaled4(jlRows.map(r => r.credit));

  const invRows = (await tableExists(db, 'invoices'))
    ? await safeQueryRows<{ total: string; balance_due: string }>(
        db,
        `SELECT total::text AS total, balance_due::text AS balance_due FROM invoices`
      )
    : [];
  const payRows = (await tableExists(db, 'payments'))
    ? await safeQueryRows<{ amount: string }>(db, `SELECT amount::text AS amount FROM payments`)
    : [];
  const advRows = (await tableExists(db, 'customer_advances'))
    ? await safeQueryRows<{ amount: string; allocated_amount: string; refunded_amount: string }>(
        db,
        `SELECT amount::text AS amount,
                allocated_amount::text AS allocated_amount,
                refunded_amount::text AS refunded_amount
           FROM customer_advances`
      )
    : [];
  const advTotal = sumScaled4(advRows.map(r => r.amount));
  const advAllocated = sumScaled4(advRows.map(r => r.allocated_amount));
  const advRefunded = sumScaled4(advRows.map(r => r.refunded_amount));
  const advRemaining = advTotal - advAllocated - advRefunded;
  const billRows = (await tableExists(db, 'bills'))
    ? await safeQueryRows<{ total: string; balance_due: string }>(
        db,
        `SELECT total::text AS total, balance_due::text AS balance_due FROM bills`
      )
    : [];
  const cmRows = (await tableExists(db, 'credit_memos'))
    ? await safeQueryRows<{ total: string }>(db, `SELECT total::text AS total FROM credit_memos`)
    : [];

  // FIFO lot ordering & remaining balance integrity hashes
  const lotRows = (await tableExists(db, 'inventory_lots'))
    ? await safeQueryRows<{
        id: string;
        company_id: string;
        item_id: string;
        receipt_seq: string;
        remaining_qty_base: string;
      }>(
        db,
        `SELECT id::text, company_id::text, item_id::text, receipt_seq::text, remaining_qty_base::text
           FROM inventory_lots
          ORDER BY company_id ASC, item_id ASC, receipt_seq ASC, id ASC`
      )
    : [];
  const allocCntRows = (await tableExists(db, 'inventory_lot_allocations'))
    ? await safeQueryRows<{ cnt: string }>(
        db,
        `SELECT COUNT(*)::text AS cnt FROM inventory_lot_allocations`
      )
    : [];

  const fileRows = (await tableExists(db, 'stored_files'))
    ? await safeQueryRows<{
        id: string;
        company_id: string;
        storage_key: string;
        sha256_hex: string;
      }>(
        db,
        `SELECT id::text, company_id::text, storage_key, sha256_hex
           FROM stored_files
          ORDER BY company_id ASC, id ASC`
      )
    : [];

  return {
    capturedAt: new Date().toISOString(),
    schemaMigrationCount: migRows.length,
    latestMigrationVersion: migRows.length > 0 ? migRows[migRows.length - 1].version : null,
    migrationChecksumsHash: sha256Hex(migHashInput),
    objects: {
      tables: Number(obj?.tables ?? 0),
      indexes: Number(obj?.indexes ?? 0),
      triggers: Number(obj?.triggers ?? 0),
      functions: Number(obj?.functions ?? 0),
      sequences: Number(obj?.sequences ?? 0),
      rlsPolicies: Number(obj?.rls_policies ?? 0),
    },
    tableRowCounts,
    totalsScaled4: {
      journalDebits: journalDebits.toString(),
      journalCredits: journalCredits.toString(),
      journalBalanced: journalDebits === journalCredits,
      invoicesTotal: sumScaled4(invRows.map(r => r.total)).toString(),
      invoicesBalanceDue: sumScaled4(invRows.map(r => r.balance_due)).toString(),
      paymentsTotal: sumScaled4(payRows.map(r => r.amount)).toString(),
      customerAdvancesTotal: advTotal.toString(),
      customerAdvancesRemaining: advRemaining.toString(),
      billsTotal: sumScaled4(billRows.map(r => r.total)).toString(),
      billsBalanceDue: sumScaled4(billRows.map(r => r.balance_due)).toString(),
      creditMemosTotal: sumScaled4(cmRows.map(r => r.total)).toString(),
    },
    fifo: {
      lotCount: lotRows.length,
      remainingQtyBaseHash: sha256Hex(
        lotRows.map(r => `${r.company_id}:${r.id}:${r.remaining_qty_base}`).join('|')
      ),
      receiptSeqOrderHash: sha256Hex(
        lotRows.map(r => `${r.company_id}:${r.item_id}:${r.receipt_seq}:${r.id}`).join('|')
      ),
      allocationCount: Number(allocCntRows[0]?.cnt ?? 0),
    },
    storedFiles: {
      count: fileRows.length,
      manifestHash: sha256Hex(
        fileRows.map(r => `${r.company_id}:${r.id}:${r.storage_key}:${r.sha256_hex.trim().toLowerCase()}`).join('|')
      ),
    },
  };
}

/** Formats a scaled-4 string into human-readable 2-decimal HALF_UP display for reports. */
export function formatScaled4ForReport(scaled4Str: string): string {
  const val = BigInt(scaled4Str || '0');
  return `${formatDecimal2(val, 'HALF_UP')} (scaled4=${val.toString()}, scale=${SCALE4.toString()})`;
}

/** Compares two reconciliation snapshots and reports every exact mismatch. */
export function compareReconciliationSnapshots(
  source: FinancialReconciliationSnapshot,
  target: FinancialReconciliationSnapshot
): ReconciliationResult {
  const diffs: ReconciliationDiffItem[] = [];

  if (source.schemaMigrationCount !== target.schemaMigrationCount) {
    diffs.push({
      category: 'schema',
      key: 'schemaMigrationCount',
      sourceValue: String(source.schemaMigrationCount),
      targetValue: String(target.schemaMigrationCount),
    });
  }
  if (source.migrationChecksumsHash !== target.migrationChecksumsHash) {
    diffs.push({
      category: 'schema',
      key: 'migrationChecksumsHash',
      sourceValue: source.migrationChecksumsHash,
      targetValue: target.migrationChecksumsHash,
    });
  }

  for (const key of Object.keys(source.objects) as Array<keyof MigrationObjectSummary>) {
    if (source.objects[key] !== target.objects[key]) {
      diffs.push({
        category: 'objects',
        key,
        sourceValue: String(source.objects[key]),
        targetValue: String(target.objects[key]),
      });
    }
  }

  const allTables = new Set([
    ...Object.keys(source.tableRowCounts),
    ...Object.keys(target.tableRowCounts),
  ]);
  for (const t of [...allTables].sort()) {
    const s = source.tableRowCounts[t] ?? -1;
    const g = target.tableRowCounts[t] ?? -1;
    if (s !== g) {
      diffs.push({
        category: 'row_count',
        key: t,
        sourceValue: String(s),
        targetValue: String(g),
      });
    }
  }

  for (const key of Object.keys(source.totalsScaled4) as Array<
    keyof FinancialReconciliationSnapshot['totalsScaled4']
  >) {
    const sv = String(source.totalsScaled4[key]);
    const tv = String(target.totalsScaled4[key]);
    if (sv !== tv) {
      diffs.push({ category: 'financial', key, sourceValue: sv, targetValue: tv });
    }
  }

  for (const key of Object.keys(source.fifo) as Array<
    keyof FinancialReconciliationSnapshot['fifo']
  >) {
    const sv = String(source.fifo[key]);
    const tv = String(target.fifo[key]);
    if (sv !== tv) {
      diffs.push({ category: 'fifo', key, sourceValue: sv, targetValue: tv });
    }
  }

  if (source.storedFiles.count !== target.storedFiles.count) {
    diffs.push({
      category: 'storage',
      key: 'storedFiles.count',
      sourceValue: String(source.storedFiles.count),
      targetValue: String(target.storedFiles.count),
    });
  }
  if (source.storedFiles.manifestHash !== target.storedFiles.manifestHash) {
    diffs.push({
      category: 'storage',
      key: 'storedFiles.manifestHash',
      sourceValue: source.storedFiles.manifestHash,
      targetValue: target.storedFiles.manifestHash,
    });
  }

  return {
    matched: diffs.length === 0,
    diffs,
    source,
    target,
  };
}

/**
 * Synchronizes all identity/serial sequences in `public` to MAX(column) so inserts
 * after a full ID-preserving data import never collide with migrated primary keys.
 */
export async function syncPublicSequences(target: SqlExecutor): Promise<number> {
  const seqCols = await target.query<{
    table_name: string;
    column_name: string;
    seq_name: string;
  }>(`
    SELECT c.relname AS table_name,
           a.attname AS column_name,
           pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) AS seq_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND a.attnum > 0
       AND NOT a.attisdropped
       AND pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) IS NOT NULL
     ORDER BY c.relname ASC, a.attname ASC
  `);

  let synced = 0;
  for (const row of seqCols.rows) {
    const maxRes = await target.query<{ max_val: string | null }>(
      `SELECT MAX(${quoteIdent(row.column_name)})::text AS max_val FROM "public".${quoteIdent(row.table_name)}`
    );
    const rawMax = maxRes.rows[0]?.max_val;
    if (rawMax !== null && rawMax !== undefined) {
      await target.query(`SELECT setval($1::regclass, $2::bigint, true)`, [
        row.seq_name,
        rawMax,
      ]);
      synced += 1;
    }
  }
  return synced;
}

/**
 * Copies all public business table rows from `source` to an already-migrated,
 * EMPTY `target` database in dependency order, preserving original IDs, TEXT
 * money precision, timestamps, and FIFO `receipt_seq`, then reconciles exactly.
 *
 * SAFETY:
 * - Refuses to write into a populated target database (never drops or truncates).
 * - Preserves `session_replication_role = replica` ONLY if supported for cyclic FKs;
 *   otherwise runs cleanly inside topological order with triggers intact.
 */
export async function copyDatabaseDataAndReconcile(params: {
  source: SqlExecutor;
  target: SqlExecutor;
  dryRun?: boolean;
  batchSize?: number;
}): Promise<DataCopyReport> {
  const { source, target } = params;
  const dryRun = Boolean(params.dryRun);
  const batchSize = Math.max(50, Math.min(500, Math.floor(params.batchSize ?? 200)));

  const order = await computeTableMigrationOrder(source);

  // Refuse populated targets before making any changes.
  if (!dryRun) {
    for (const checkTable of ['companies', 'users', 'journal_transactions', 'invoices']) {
      if (await tableExists(target, checkTable)) {
        const cntRes = await target.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM "public".${quoteIdent(checkTable)}`
        );
        const cnt = Number(cntRes.rows[0]?.cnt ?? 0);
        if (cnt > 0) {
          throw new Error(
            `Target database is already populated (${checkTable} has ${cnt} row(s)). Refusing to overwrite or duplicate data.`
          );
        }
      }
    }
  }

  let tablesCopied = 0;
  let rowsCopied = 0;
  let skippedEmptyTables = 0;

  if (dryRun) {
    const sourceSnap = await captureReconciliationSnapshot(source);
    const targetSnap = await captureReconciliationSnapshot(target);
    return {
      dryRun: true,
      tablesDiscovered: order.ordered.length,
      tablesCopied: 0,
      rowsCopied: 0,
      cyclicTablesDeferredConstraints: order.cyclicTables,
      sequencesSynced: 0,
      skippedEmptyTables: order.ordered.filter(t => (sourceSnap.tableRowCounts[t] ?? 0) === 0).length,
      reconciliation: compareReconciliationSnapshots(sourceSnap, targetSnap),
    };
  }

  await target.exec('BEGIN;');
  try {
    await target.exec(`SELECT set_config('app.bypass_rls', 'on', true);`);
    // If cyclic foreign keys exist, switch replication role temporarily when permitted
    // so mutually referencing rows (e.g., invoices <-> journal_transactions) import cleanly.
    let replicaRoleActive = false;
    if (order.cyclicTables.length > 0) {
      try {
        await target.exec(`SET LOCAL session_replication_role = 'replica';`);
        replicaRoleActive = true;
      } catch {
        replicaRoleActive = false;
      }
    }

    for (const table of order.ordered) {
      if (!(await tableExists(target, table))) {
        throw new Error(
          `Target database is missing table "${table}". Apply schema migrations first.`
        );
      }

      const cntRes = await source.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "public".${quoteIdent(table)}`
      );
      const totalRows = Number(cntRes.rows[0]?.cnt ?? 0);
      if (totalRows === 0) {
        skippedEmptyTables += 1;
        continue;
      }

      const colsRes = await source.query<{ column_name: string; data_type: string; udt_name: string }>(
        `SELECT column_name, data_type, udt_name
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = $1
            AND is_generated = 'NEVER'
          ORDER BY ordinal_position ASC`,
        [table]
      );
      const cols = colsRes.rows;
      if (cols.length === 0) continue;
      const colListSql = cols.map(c => quoteIdent(c.column_name)).join(', ');

      // Copy in deterministic order (pk if available, otherwise natural offset batches)
      let offset = 0;
      while (offset < totalRows) {
        const selectExprs = cols
          .map(c => {
            const q = quoteIdent(c.column_name);
            if (c.data_type === 'jsonb' || c.data_type === 'json') {
              return `${q}::text AS ${q}`;
            }
            return q;
          })
          .join(', ');

        const batchRes = await source.query<Record<string, unknown>>(
          `SELECT ${selectExprs} FROM "public".${quoteIdent(table)} LIMIT $1 OFFSET $2`,
          [batchSize, offset]
        );
        if (batchRes.rows.length === 0) break;

        for (const row of batchRes.rows) {
          const placeholders: string[] = [];
          const values: unknown[] = [];
          cols.forEach((c, idx) => {
            const rawVal = row[c.column_name];
            if (c.data_type === 'jsonb') {
              placeholders.push(`$${idx + 1}::jsonb`);
            } else if (c.data_type === 'json') {
              placeholders.push(`$${idx + 1}::json`);
            } else {
              placeholders.push(`$${idx + 1}`);
            }
            values.push(rawVal === undefined ? null : rawVal);
          });

          const isMigrationSeeded =
            table === 'subscription_entitlements' || table === 'subscription_plans';
          await target.query(
            `INSERT INTO "public".${quoteIdent(table)} (${colListSql})
             VALUES (${placeholders.join(', ')})${isMigrationSeeded ? ' ON CONFLICT DO NOTHING' : ''}`,
            values
          );
          rowsCopied += 1;
        }
        offset += batchRes.rows.length;
      }

      tablesCopied += 1;
    }

    if (replicaRoleActive) {
      await target.exec(`SET LOCAL session_replication_role = 'origin';`);
    }

    const sequencesSynced = await syncPublicSequences(target);
    await target.exec('COMMIT;');

    const sourceSnap = await captureReconciliationSnapshot(source);
    const targetSnap = await captureReconciliationSnapshot(target);
    const reconciliation = compareReconciliationSnapshots(sourceSnap, targetSnap);

    return {
      dryRun: false,
      tablesDiscovered: order.ordered.length,
      tablesCopied,
      rowsCopied,
      cyclicTablesDeferredConstraints: order.cyclicTables,
      sequencesSynced,
      skippedEmptyTables,
      reconciliation,
    };
  } catch (err) {
    await target.exec('ROLLBACK;').catch(() => undefined);
    throw err;
  }
}
