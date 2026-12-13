/**
 * Comprehensive BI Forecasting & Planning Suite integration tests.
 * Exercises all 6 new BI endpoints + deterministic predictive risk alerts against real PGlite.
 */
import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { runPredictiveChecks } from '../../src/server/services/predictiveService.ts';

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;
    const db: any = srv.db;

    const companyId = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM companies ORDER BY id LIMIT 1`)).rows[0].id)
    );
    const adminId = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM users WHERE username='admin'`)).rows[0].id)
    );

    // Seed machine, vendor, PO, goods receipt, and bill to test all 6 forecasting domains deterministically
    await db.withCompanyDb(
      companyId,
      async (tx: any) => {
        const machineRes = await tx.query(
          `INSERT INTO printing_machines (company_id, machine_code, name, machine_type, speed_ppm, click_cost_per_imp, status)
           VALUES ($1, 'PRESS-BI-01', 'Konica Bizhub BI Test', 'digital_press', 80, 0.04, 'active')
           ON CONFLICT (company_id, machine_code) DO UPDATE SET speed_ppm = 80
           RETURNING id`,
          [companyId]
        );
        const machineId = Number(machineRes.rows[0].id);

        await tx.query(
          `INSERT INTO machine_downtime_events (company_id, machine_id, downtime_minutes, reason_code, reason)
           VALUES ($1, $2, 90, 'CALIBRATION', 'Routine drum calibration')`,
          [companyId, machineId]
        );

        const paperRes = await tx.query(
          `SELECT id FROM inventory_items WHERE company_id = $1 AND sku = 'RM-A4-80G' LIMIT 1`,
          [companyId]
        );
        const tonerRes = await tx.query(
          `SELECT id FROM inventory_items WHERE company_id = $1 AND sku = 'RM-TONER-K' LIMIT 1`,
          [companyId]
        );
        const paperId = Number(paperRes.rows[0].id);
        const tonerId = Number(tonerRes.rows[0].id);

        const jobRes = await tx.query(
          `INSERT INTO printing_jobs (
             company_id, job_number, job_type, customer_name, machine_id,
             raw_paper_item_id, raw_toner_item_id, title, pages, copies,
             sheets_used, impressions_used, paper_cost, toner_cost, extra_cost,
             manual_selling_price, job_date, status, actual_waste_cost, actual_labour_cost, actual_machine_cost
           ) VALUES (
             $1, 'JOB-BI-TEST-1', 'exam_paper', 'Lusaka Boys Secondary School', $2,
             $3, $4, 'BI Forecast Test Job', 20, 100,
             1000, 2000, 290, 64, 50,
             1200, CURRENT_DATE, 'completed', 15, 80, 60
           ) RETURNING id`,
          [companyId, machineId, paperId, tonerId]
        );
        const jobId = Number(jobRes.rows[0].id);

        await tx.query(
          `INSERT INTO production_operations (
             company_id, printing_job_id, stage, machine_id, good_sheets, spoilage_sheets, actual_hours, machine_cost, status
           ) VALUES ($1, $2, 'press_run', $3, 980, 20, 4.5, 60, 'completed')`,
          [companyId, jobId, machineId]
        );

        await tx.query(
          `INSERT INTO quality_control_inspections (
             company_id, printing_job_id, sample_size, defect_count, disposition
           ) VALUES ($1, $2, 50, 1, 'approved')`,
          [companyId, jobId]
        );

        const vendorRes = await tx.query(
          `INSERT INTO vendors (company_id, name, company_name, vendor_category, is_preferred)
           VALUES ($1, 'Zambia Paper Mills BI', 'Zambia Paper Mills Ltd', 'goods', TRUE)
           ON CONFLICT (company_id, LOWER(name)) DO UPDATE SET is_preferred = TRUE
           RETURNING id`,
          [companyId]
        );
        const vendorId = Number(vendorRes.rows[0].id);

        const poRes = await tx.query(
          `INSERT INTO purchase_orders (
             company_id, po_number, vendor_id, po_date, expected_date, status, total
           ) VALUES (
             $1, 'PO-BI-1001', $2, CURRENT_DATE - 10, CURRENT_DATE - 2, 'open', 15000
           ) RETURNING id`,
          [companyId, vendorId]
        );
        const poId = Number(poRes.rows[0].id);

        await tx.query(
          `INSERT INTO purchase_order_lines (
             company_id, purchase_order_id, line_order, item_id, description, quantity, received_qty, rate, amount
           ) VALUES ($1, $2, 1, $3, 'A4 Paper Bulk', 100, 80, 150, 15000)`,
          [companyId, poId, paperId]
        );

        await tx.query(
          `INSERT INTO bills (
             company_id, bill_number, vendor_id, bill_date, due_date, status, total, amount_paid, balance_due
           ) VALUES (
             $1, 'BILL-BI-1001', $2, CURRENT_DATE - 5, CURRENT_DATE + 10, 'open', 5000, 0, 5000
           )`,
          [companyId, vendorId]
        );
      },
      adminId
    );

    // 1. Cash-Flow Forecast
    const cf = await c.request('GET', '/api/bi/cash-flow-forecast?horizonDays=90');
    assert.equal(cf.status, 200, cf.text);
    assert.ok(Number(cf.json.openingCash) > 0, 'openingCash should reflect seeded bank balance');
    assert.ok(Array.isArray(cf.json.weeklyProjection) && cf.json.weeklyProjection.length >= 12);
    assert.ok(Array.isArray(cf.json.buckets) && cf.json.buckets.length >= 4);
    assert.ok(Number(cf.json.totalExpectedOutflows) >= 5000, 'should include open bill outflow');

    // 2. Production Demand Forecast
    const pd = await c.request('GET', '/api/bi/production-demand-forecast?horizonDays=60');
    assert.equal(pd.status, 200, pd.text);
    assert.ok(pd.json.summary.projectedJobsNextHorizon >= 1);
    assert.ok(Array.isArray(pd.json.byJobType) && pd.json.byJobType.length >= 1);
    assert.ok(Array.isArray(pd.json.materialDemand) && pd.json.materialDemand.length >= 1);

    // 3. Customer Purchasing Trends
    const ct = await c.request('GET', '/api/bi/customer-trends?months=12');
    assert.equal(ct.status, 200, ct.text);
    assert.ok(ct.json.summary.buyersInWindow >= 1);
    assert.ok(Array.isArray(ct.json.bySegment) && ct.json.bySegment.length >= 1);
    assert.ok(Array.isArray(ct.json.customers) && ct.json.customers.length >= 1);

    // 4. Supplier Performance Scoring
    const sp = await c.request('GET', '/api/bi/supplier-performance');
    assert.equal(sp.status, 200, sp.text);
    assert.ok(sp.json.summary.ratedSuppliers >= 1);
    const zpm = sp.json.suppliers.find((s: any) => s.vendorName === 'Zambia Paper Mills Ltd');
    assert.ok(zpm, 'seeded vendor must appear in supplier performance');
    assert.ok(zpm.overallScore !== null && zpm.overduePoCount === 1);

    // 5. Machine Utilisation & Production Efficiency
    const me = await c.request('GET', '/api/bi/machine-efficiency?lookbackDays=30');
    assert.equal(me.status, 200, me.text);
    const press = me.json.machines.find((m: any) => m.machineCode === 'PRESS-BI-01');
    assert.ok(press, 'seeded machine must appear in efficiency breakdown');
    assert.equal(press.jobsProcessed, 1);
    assert.equal(press.qcPassRatePct, '100.0');
    assert.equal(press.downtimeHours, '1.5');

    // 6. Pricing & Profitability Scenario Modelling
    const sc = await c.request('POST', '/api/bi/pricing-scenario', {
      body: {
        lookbackDays: 365,
        priceChangePct: 10,
        volumeChangePct: 0,
        paperCostChangePct: 5,
        wasteReductionPct: 50,
        targetGrossMarginPct: 55,
      },
    });
    assert.equal(sc.status, 200, sc.text);
    assert.ok(Number(sc.json.projected.revenue) > Number(sc.json.baseline.revenue));
    assert.ok(Array.isArray(sc.json.sensitivityMatrix) && sc.json.sensitivityMatrix.length === 20);
    assert.ok(sc.json.requiredPriceChangeForTargetMarginPct !== null);

    // 7. Predictive checks produce deterministic supplier_delivery_risk alert
    await db.withCompanyDb(companyId, (tx: any) => runPredictiveChecks(tx, companyId), adminId);
    const alerts = await db.withCompanyDb(
      companyId,
      async (tx: any) =>
        (
          await tx.query(
            `SELECT anomaly_type FROM ai_anomaly_alerts WHERE company_id = $1 AND status = 'open'`,
            [companyId]
          )
        ).rows.map((r: any) => r.anomaly_type),
      adminId
    );
    assert.ok(alerts.includes('supplier_delivery_risk'), `expected supplier_delivery_risk in ${alerts}`);

    console.log('✅ All BI forecasting, planning, and deterministic predictive tests passed');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
