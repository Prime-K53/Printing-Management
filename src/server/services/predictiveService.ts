/**
 * Phase 6 — Predictive intelligence (deterministic, explainable, no ML).
 *
 * Produces review signals (never accusations) as ai_anomaly_alerts:
 *  - duplicate_payment: same vendor + total + date across different bills.
 *  - unusual_expense: a bill materially above the vendor's own historical average.
 *  - likely_shortage: on-hand cover (from recent consumption) below supplier lead time.
 *
 * Every alert cites the records that triggered it. A flag is a review signal only.
 */
import type { Transaction } from '@electric-sql/pglite';
import { getCashFlowForecast, getSupplierPerformance } from './biForecastingService.ts';
import { getProductionPlanningOverview } from './productionPlanningService.ts';

type Severity = 'info' | 'warning' | 'critical';

async function openAlert(
  tx: Transaction,
  companyId: number,
  anomalyType: string,
  severity: Severity,
  description: string,
  evidence: any,
  opts: { entityType?: string; entityId?: string; impactSummary?: string; recommendedAction?: string } = {}
): Promise<void> {
  const existing = await tx.query<{ id: number }>(
    `SELECT id FROM ai_anomaly_alerts
      WHERE company_id = $1 AND anomaly_type = $2
        AND COALESCE(entity_type, '') = COALESCE($3, '')
        AND COALESCE(entity_id, '') = COALESCE($4, '')
        AND status = 'open'
      LIMIT 1`,
    [companyId, anomalyType, opts.entityType ?? null, opts.entityId ?? null]
  );
  if (existing.rows.length > 0) {
    await tx.query(
      `UPDATE ai_anomaly_alerts
          SET severity = $3,
              description = $4,
              evidence = $5::jsonb,
              impact_summary = COALESCE($6, impact_summary),
              recommended_action = COALESCE($7, recommended_action),
              occurrence_count = COALESCE(occurrence_count, 1) + 1,
              last_seen_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        existing.rows[0].id,
        severity,
        description,
        JSON.stringify(evidence),
        opts.impactSummary ?? null,
        opts.recommendedAction ?? null,
      ]
    );
    return;
  }
  await tx.query(
    `INSERT INTO ai_anomaly_alerts
       (company_id, anomaly_type, severity, description, evidence, entity_type, entity_id, impact_summary, recommended_action, status)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, 'open')`,
    [
      companyId,
      anomalyType,
      severity,
      description,
      JSON.stringify(evidence),
      opts.entityType ?? null,
      opts.entityId ?? null,
      opts.impactSummary ?? null,
      opts.recommendedAction ?? null,
    ]
  );
}

/** Expense/transaction anomaly review signals. */
export async function detectExpenseAnomalies(tx: Transaction, companyId: number): Promise<void> {
  // Duplicate payment: identical vendor + total + date on more than one bill.
  const dup = await tx.query<any>(
    `SELECT vendor_id, total::text AS total, bill_date::text AS d, COUNT(*)::int AS c,
            array_agg(bill_number ORDER BY bill_number) AS bills
       FROM bills
      WHERE company_id = $1
      GROUP BY vendor_id, total, bill_date
     HAVING COUNT(*) > 1`,
    [companyId]
  );
  if (dup.rows.length > 0) {
    await openAlert(
      tx, companyId, 'duplicate_payment', 'warning',
      `${dup.rows.length} possible duplicate payment(s): same supplier, amount and date on multiple bills`,
      { count: dup.rows.length, examples: dup.rows.slice(0, 10) }
    );
  }

  // Unusual expense: a bill more than 3x the vendor's own average (excluding itself).
  const out = await tx.query<any>(
    `SELECT b.id, b.bill_number, b.total::text AS total, v.company_name,
            (SELECT AVG(b2.total) FROM bills b2
              WHERE b2.company_id = b.company_id AND b2.vendor_id = b.vendor_id AND b2.id <> b.id) AS avg_total
       FROM bills b
       JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
      WHERE b.company_id = $1`,
    [companyId]
  );
  const outliers = out.rows.filter((r: any) => {
    const avg = Number(r.avg_total);
    return avg > 0 && Number(r.total) > avg * 3;
  });
  if (outliers.length > 0) {
    await openAlert(
      tx, companyId, 'unusual_expense', 'warning',
      `${outliers.length} expense(s) more than 3x the supplier's historical average`,
      { count: outliers.length, examples: outliers.slice(0, 10).map((r: any) => ({ bill: r.bill_number, vendor: r.company_name, total: r.total, avg: r.avg_total })) }
    );
  }
}

/** Deterministic stock-shortage forecast from recent consumption, open incoming POs, and lead time. */
export async function forecastShortages(tx: Transaction, companyId: number): Promise<void> {
  const items = await tx.query<any>(
    `SELECT id, name, sku,
            on_hand::text AS on_hand,
            COALESCE(reserved_qty, 0)::text AS reserved_qty,
            COALESCE(reorder_point, 0)::text AS reorder_point,
            COALESCE(conversion_factor, 1)::text AS conversion_factor,
            lead_time_days
       FROM inventory_items
      WHERE company_id = $1 AND is_active = TRUE
        AND lead_time_days IS NOT NULL AND lead_time_days > 0`,
    [companyId]
  );
  const shortages: any[] = [];
  for (const it of items.rows) {
    const itemId = Number(it.id);
    const conv = Math.max(1, Number(it.conversion_factor || 1));
    const [consRes, poRes] = await Promise.all([
      tx.query<{ qty: string }>(
        `SELECT COALESCE(SUM(actual_good_usage_qty + waste_usage_qty), 0)::text AS qty
           FROM job_material_requirements
          WHERE company_id = $1 AND raw_material_item_id = $2
            AND created_at > NOW() - INTERVAL '30 days'`,
        [companyId, itemId]
      ),
      tx.query<{ incoming_qty: string }>(
        `SELECT COALESCE(SUM(GREATEST(0, pol.quantity - pol.received_qty)), 0)::text AS incoming_qty
           FROM purchase_order_lines pol
           JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
          WHERE pol.company_id = $1 AND pol.item_id = $2
            AND po.status IN ('open', 'partially_received')`,
        [companyId, itemId]
      ),
    ]);
    const consumed = Number(consRes.rows[0]?.qty ?? 0);
    const dailyRate = consumed / 30;
    if (dailyRate <= 0) continue; // insufficient history -> abstain for this item

    const onHand = Number(it.on_hand);
    const reserved = Number(it.reserved_qty || 0);
    const incomingUsage = Number(poRes.rows[0]?.incoming_qty ?? 0) * conv;
    const availablePlusIncoming = Math.max(0, onHand - reserved + incomingUsage);
    const reorderPoint = Number(it.reorder_point || 0);
    const daysCover = availablePlusIncoming / dailyRate;
    const leadTime = Number(it.lead_time_days);

    if (daysCover < leadTime && (reorderPoint <= 0 || availablePlusIncoming <= reorderPoint || availablePlusIncoming < dailyRate * leadTime)) {
      const expected = new Date(Date.now() + daysCover * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      shortages.push({
        itemId,
        sku: it.sku,
        name: it.name,
        onHand,
        incomingUsage,
        dailyRate: Number(dailyRate.toFixed(4)),
        daysCover: Number(daysCover.toFixed(1)),
        leadTime,
        expectedStockout: expected,
      });
    }
  }
  if (shortages.length > 0) {
    await openAlert(
      tx, companyId, 'likely_shortage', 'warning',
      `${shortages.length} item(s) likely to stock out before replenishment can arrive`,
      { count: shortages.length, items: shortages.slice(0, 20) }
    );
  }
}

/** Deterministic 90-day cash shortfall and supplier delivery risk signals. */
export async function forecastOperationalRisks(tx: Transaction, companyId: number): Promise<void> {
  const cash = await getCashFlowForecast(tx, companyId, 90);
  if (cash.cashShortfallRisk) {
    await openAlert(
      tx,
      companyId,
      'cash_shortfall_risk',
      'critical',
      `Projected cash balance drops to ${cash.lowestProjectedCash} by ${cash.lowestProjectedDate} within 90 days`,
      {
        openingCash: cash.openingCash,
        lowestProjectedCash: cash.lowestProjectedCash,
        lowestProjectedDate: cash.lowestProjectedDate,
      }
    );
  }

  const suppliers = await getSupplierPerformance(tx, companyId);
  const risky = suppliers.suppliers.filter(s => s.tier === 'D' || s.overduePoCount > 0);
  if (risky.length > 0) {
    await openAlert(
      tx,
      companyId,
      'supplier_delivery_risk',
      'warning',
      `${risky.length} supplier(s) flagged with overdue purchase orders or low performance tier`,
      {
        count: risky.length,
        suppliers: risky.slice(0, 10).map(s => ({
          vendorId: s.vendorId,
          vendorName: s.vendorName,
          tier: s.tier,
          overallScore: s.overallScore,
          overduePoCount: s.overduePoCount,
        })),
      }
    );
  }
}

/** Deterministic finite-capacity production bottleneck and job delay alerts. */
export async function forecastProductionRisks(tx: Transaction, companyId: number): Promise<void> {
  const planning = await getProductionPlanningOverview(tx, companyId, { horizonDays: 14 });
  if (planning.bottlenecks.length > 0) {
    const hasCritical = planning.bottlenecks.some(b => b.bottleneckSeverity === 'critical');
    await openAlert(
      tx,
      companyId,
      'production_bottleneck',
      hasCritical ? 'critical' : 'warning',
      `${planning.bottlenecks.length} printing machine(s) flagged as finite-capacity bottlenecks over the next ${planning.horizonDays} days`,
      {
        horizonDays: planning.horizonDays,
        machines: planning.bottlenecks.slice(0, 10).map(b => ({
          machineId: b.machineId,
          machineCode: b.machineCode,
          name: b.name,
          utilisationPct: b.utilisationPct,
          netAvailableHours: b.netAvailableHours,
          totalRequiredHours: b.totalRequiredHours,
          reasons: b.bottleneckReasons,
        })),
      }
    );
  }

  const lateJobs = planning.jobForecasts.filter(j => j.delayRisk === 'late');
  if (lateJobs.length > 0) {
    await openAlert(
      tx,
      companyId,
      'schedule_delay_risk',
      'warning',
      `${lateJobs.length} active production job(s) projected to finish after their due date based on finite press capacity`,
      {
        count: lateJobs.length,
        jobs: lateJobs.slice(0, 15).map(j => ({
          jobId: j.jobId,
          jobNumber: j.jobNumber,
          title: j.title,
          dueDate: j.dueDate,
          estimatedCompletionAt: j.estimatedCompletionAt,
          varianceHours: j.varianceHours,
        })),
      }
    );
  }
}

/** Run all predictive checks (called from the tenant scheduler). */
export async function runPredictiveChecks(tx: Transaction, companyId: number): Promise<void> {
  await detectExpenseAnomalies(tx, companyId);
  await forecastShortages(tx, companyId);
  await forecastOperationalRisks(tx, companyId);
  await forecastProductionRisks(tx, companyId);
}