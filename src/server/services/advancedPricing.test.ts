import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServerDatabase, type ServerDatabase } from '../db.ts';
import { loadServerConfig } from '../config.ts';
import { hasPermission } from '../permissions.ts';
import { parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import {
  computeGrossMarginFloor4,
  computeProfitMetrics4,
  enforceDocumentPricingPolicy,
  ensureDefaultSegmentsAndPriceLists,
  resolveItemPrice,
} from './pricingEngineService.ts';
import {
  analyzePriceChangeImpact,
  archivePriceList,
  comparePriceLists,
  decidePricingApproval,
  detectPricingRuleConflicts,
  duplicatePriceList,
  executeBulkPriceUpdate,
  exportPriceListCsv,
  getPricingAnalyticsReport,
  importPriceListRows,
  listPricingAuditLogs,
  previewBulkPriceUpdate,
  requestPricingRuleApproval,
  simulatePricing,
  validatePriceImportRows,
} from './advancedPricingService.ts';
import { createQuote } from './quoteService.ts';
import type { ActorContext } from './accountingEngine.ts';
import { updateSettingsSection } from './settingsService.ts';

describe('Advanced Pricing Management — real PGlite integration suite', () => {
  let db: ServerDatabase;
  let companyId: number;
  let adminActor: ActorContext;
  let checkerActor: ActorContext;
  let customerId: number;
  let itemId: number;
  let itemSku: string;
  let schoolsListId: number;
  let baseListId: number;

  beforeAll(async () => {
    const config = loadServerConfig();
    db = await createServerDatabase(config, { inMemory: true, seedDemo: true });

    await db.withSystemDb(async (tx) => {
      const cRes = await tx.query<{ id: number }>(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`);
      companyId = Number(cRes.rows[0].id);

      const uRes = await tx.query<{ id: number; username: string }>(
        `SELECT id, username FROM users ORDER BY id ASC LIMIT 2`
      );
      adminActor = {
        userId: Number(uRes.rows[0].id),
        username: uRes.rows[0].username,
        role: 'Administrator',
      };
      if (uRes.rows.length > 1) {
        checkerActor = {
          userId: Number(uRes.rows[1].id),
          username: uRes.rows[1].username,
          role: 'Accountant',
        };
      } else {
        const ins = await tx.query<{ id: number }>(
          `INSERT INTO users (username, email, password_hash, role, company_id)
           VALUES ('checker_acct', 'checker@test.local', 'hash', 'Accountant', $1)
           RETURNING id`,
          [companyId]
        );
        checkerActor = {
          userId: Number(ins.rows[0].id),
          username: 'checker_acct',
          role: 'Accountant',
        };
      }
    });

    await db.withCompanyDb(companyId, async (tx) => {
      // Ensure test settings enforce floor and 7-tier deterministic precedence
      await updateSettingsSection(tx, companyId, adminActor, 'pricingRules', {
        pricingPoliciesActive: true,
        pricingPrecedence: 'deterministic_7_tier',
        enforceMinSellingPrice: true,
        blockBelowCostSales: true,
        allowBelowCostWithApproval: false,
        defaultMinimumMarginPct: 15,
        discountStackingPolicy: 'highest_precedence',
        maxStackedDiscountPct: 25,
        promotionCompatibility: 'no_stack_with_negotiated',
        quantityDiscountPolicy: 'apply_best_tier',
        approvalThresholdDiscountPct: 20,
        approvalThresholdBelowMarginPct: 15,
        requireMakerCheckerForApprovals: true,
      });

      await ensureDefaultSegmentsAndPriceLists(tx, companyId);

      const listsRes = await tx.query<{ id: number; code: string }>(
        `SELECT id, code FROM price_lists WHERE company_id = $1`,
        [companyId]
      );
      baseListId = Number(listsRes.rows.find((r) => r.code === 'individual_retail')?.id ?? listsRes.rows[0].id);
      schoolsListId = Number(listsRes.rows.find((r) => r.code === 'schools')?.id ?? listsRes.rows[0].id);

      const segRes = await tx.query<{ id: number }>(
        `SELECT id FROM customer_segments WHERE company_id = $1 AND code = 'schools' LIMIT 1`,
        [companyId]
      );
      const schoolsSegId = segRes.rows[0]?.id ?? null;

      const distRes = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW', 'Lilongwe', 'Central') RETURNING id`,
        [companyId]
      );
      const testDistrictId = Number(distRes.rows[0].id);
      const zoneRes = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'APX', 'Apex Zone') RETURNING id`,
        [companyId, testDistrictId]
      );
      const testZoneId = Number(zoneRes.rows[0].id);

      // Create dedicated deterministic test customer & item (cost=60, standard selling price=100)
      const custIns = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_code, company_name, name, email, terms_label, customer_type, customer_segment_id, price_list_id, customer_status, district_id, zone_id, location_verified_at)
         VALUES ($1, 'CUST-ADV-01', 'Apex Academy', 'Bursar', 'bursar@apex.test', 'Net 30', 'school', $2, $3, 'active', $4, $5, NOW())
         RETURNING id`,
        [companyId, schoolsSegId, schoolsListId, testDistrictId, testZoneId]
      );
      customerId = Number(custIns.rows[0].id);

      const refItemRes = await tx.query<{ asset_account_id: number; income_account_id: number; cogs_account_id: number }>(
        `SELECT asset_account_id, income_account_id, cogs_account_id
           FROM inventory_items
          WHERE company_id = $1
          LIMIT 1`,
        [companyId]
      );
      const refItem = refItemRes.rows[0];

      itemSku = 'ADV-BOOK-001';
      const itemIns = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items (
           company_id, sku, name, item_type, sales_price, unit_cost, avg_cost, on_hand,
           asset_account_id, income_account_id, cogs_account_id, is_active
         )
         VALUES ($1, $2, 'Exercise Book A4', 'stationery', 100.0000, 60.000000, 60.000000, 500, $3, $4, $5, TRUE)
         RETURNING id`,
        [companyId, itemSku, refItem.asset_account_id, refItem.income_account_id, refItem.cogs_account_id]
      );
      itemId = Number(itemIns.rows[0].id);
    }, adminActor.userId);
  }, 60000);

  afterAll(async () => {
    await db?.close();
  });

  it('computes exact BigInt gross margin % vs markup % and ceiling floor without float drift', () => {
    const metrics = computeProfitMetrics4(parseDecimal4(100), parseDecimal4(60));
    expect(toMoneyNumber(metrics.grossProfit4)).toBe(40);
    // Gross margin % = (100 - 60) / 100 * 100 = 40%
    expect(toMoneyNumber(metrics.grossMarginPct4)).toBe(40);
    // Markup % = (100 - 60) / 60 * 100 = 66.6667% (BigInt 4dp exact; toMoneyNumber rounds to 2dp)
    expect(metrics.markupPct4).toBe(666667n);
    expect(toMoneyNumber(metrics.markupPct4)).toBe(66.67);

    // Min gross margin floor for cost=60 at 20% gross margin => ceil(60 / 0.80) = 75
    const floor4 = computeGrossMarginFloor4(parseDecimal4(60), 20);
    expect(floor4).not.toBeNull();
    expect(toMoneyNumber(floor4!)).toBe(75);
  });

  it('enforces exact 7-tier deterministic precedence and excludes inactive/suspended/expired/future/unapproved rules', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      await tx.query(`DELETE FROM pricing_rules WHERE company_id = $1 AND item_id = $2`, [companyId, itemId]);

      const today = new Date().toISOString().slice(0, 10);
      const past = '2020-01-01';
      const future = '2099-01-01';

      // Level 4: price_list = 95
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, price_list_id, item_id, min_qty, price_mode, rule_value, priority, status, approval_status, is_active)
         VALUES ($1, 'Schools PL Rate', 'product_pricing', $2, $3, 1, 'fixed_price', 95.0000, 100, 'active', 'approved', TRUE)`,
        [companyId, schoolsListId, itemId]
      );
      // Level 5: standard promo = 92
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, item_id, min_qty, price_mode, rule_value, priority, is_promotional, status, approval_status, is_active)
         VALUES ($1, 'Global Promo', 'promotional', $2, 1, 'fixed_price', 92.0000, 100, TRUE, 'active', 'approved', TRUE)`,
        [companyId, itemId]
      );

      // Invalid rules that MUST be ignored
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, priority, status, approval_status, is_active)
         VALUES
           ($1, 'Pending Negotiated', 'customer_specific', $2, $3, 1, 'fixed_price', 70.0000, 1, 'active', 'pending_approval', TRUE),
           ($1, 'Rejected Negotiated', 'customer_specific', $2, $3, 1, 'fixed_price', 71.0000, 1, 'active', 'rejected', TRUE),
           ($1, 'Suspended Negotiated', 'customer_specific', $2, $3, 1, 'fixed_price', 72.0000, 1, 'suspended', 'approved', TRUE),
           ($1, 'Inactive Negotiated', 'customer_specific', $2, $3, 1, 'fixed_price', 73.0000, 1, 'active', 'approved', FALSE)`,
        [companyId, customerId, itemId]
      );
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, effective_from, effective_to, status, approval_status, is_active)
         VALUES
           ($1, 'Expired Promo', 'customer_promotional', $2, $3, 1, 'fixed_price', 74.0000, $4, $4, 'active', 'approved', TRUE),
           ($1, 'Future Promo', 'customer_promotional', $2, $3, 1, 'fixed_price', 75.0000, $5, NULL, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId, past, future]
      );

      // With only Level 4 & 5 valid, Level 4 (Schools PL = 95) MUST beat Level 5 (Global Promo = 92)
      let res = await resolveItemPrice(tx, companyId, { customerId, itemId, quantity: 1, asOfDate: today });
      expect(res.resolvedPrice).toBe(95);
      expect(res.appliedRuleName).toBe('Schools PL Rate');

      // Add Level 3: approved customer_promotional = 89 -> must beat Level 4
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, is_promotional, status, approval_status, is_active)
         VALUES ($1, 'Customer Flash Promo', 'customer_promotional', $2, $3, 1, 'fixed_price', 89.0000, TRUE, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId]
      );
      res = await resolveItemPrice(tx, companyId, { customerId, itemId, quantity: 1, asOfDate: today });
      expect(res.resolvedPrice).toBe(89);
      expect(res.appliedRuleName).toBe('Customer Flash Promo');

      // Add Level 2: approved negotiated = 86 -> must beat Level 3
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, status, approval_status, is_active)
         VALUES ($1, 'Approved Negotiated', 'customer_specific', $2, $3, 1, 'fixed_price', 86.0000, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId]
      );
      res = await resolveItemPrice(tx, companyId, { customerId, itemId, quantity: 1, asOfDate: today });
      expect(res.resolvedPrice).toBe(86);
      expect(res.appliedRuleName).toBe('Approved Negotiated');

      // Add Level 1: contract_specific = 82 -> must beat Level 2
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, status, approval_status, is_active)
         VALUES ($1, 'Master Supply Contract', 'contract_specific', $2, $3, 1, 'fixed_price', 82.0000, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId]
      );
      res = await resolveItemPrice(tx, companyId, { customerId, itemId, quantity: 1, asOfDate: today });
      expect(res.resolvedPrice).toBe(82);
      expect(res.appliedRuleName).toBe('Master Supply Contract');
      expect(res.precedenceLevel).toBe(1);
    }, adminActor.userId);
  }, 60000);

  it('never allows higher-precedence contract rules to bypass below-cost / minimum gross margin floor', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      await tx.query(`DELETE FROM pricing_rules WHERE company_id = $1 AND item_id = $2`, [companyId, itemId]);
      // Contract price 40 is below cost 60 AND below 15% gross margin floor (ceil(60/0.85) = 70.5883)
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, status, approval_status, is_active)
         VALUES ($1, 'Loss Leader Contract', 'contract_specific', $2, $3, 1, 'fixed_price', 40.0000, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId]
      );

      const res = await resolveItemPrice(tx, companyId, { customerId, itemId, quantity: 1 });
      const expectedFloor = toMoneyNumber(computeGrossMarginFloor4(parseDecimal4(60), 15)!);
      expect(res.floorApplied).toBe(true);
      expect(res.resolvedPrice).toBe(expectedFloor);
      expect(res.resolvedPrice).toBeGreaterThanOrEqual(60);
      expect(res.grossMarginPct).toBeGreaterThanOrEqual(15);
    }, adminActor.userId);
  }, 60000);

  it('detects overlapping quantity brackets and simulates changes read-only without mutating DB', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      await tx.query(`DELETE FROM pricing_rules WHERE company_id = $1 AND item_id = $2`, [companyId, itemId]);
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, price_list_id, item_id, min_qty, max_qty, price_mode, rule_value, status, approval_status, is_active)
         VALUES
           ($1, 'Tier A 1-10', 'volume_discount', $2, $3, 1, 10, 'fixed_price', 95.0000, 'active', 'approved', TRUE),
           ($1, 'Tier B 5-20', 'volume_discount', $2, $3, 5, 20, 'fixed_price', 90.0000, 'active', 'approved', TRUE)`,
        [companyId, schoolsListId, itemId]
      );

      const conflicts = await detectPricingRuleConflicts(tx, companyId);
      expect(conflicts.some((c) => c.code === 'QTY_TIER_OVERLAP')).toBe(true);

      const countBefore = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM pricing_rules WHERE company_id = $1`,
        [companyId]
      );
      const sim = await simulatePricing(tx, companyId, {
        customerId,
        itemId,
        quantity: 6,
        proposedRule: {
          name: 'What-If 25% Off',
          ruleType: 'customer_specific',
          priceMode: 'percent_discount',
          ruleValue: 25,
        },
        proposedPolicy: {
          discountStackingPolicy: 'highest_precedence',
        },
      });
      expect(sim.readOnly).toBe(true);
      expect(sim.proposed.resolvedPrice).toBe(75);
      expect(sim.comparison.priceDelta).toBeLessThan(0);

      const countAfter = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM pricing_rules WHERE company_id = $1`,
        [companyId]
      );
      expect(countAfter.rows[0].cnt).toBe(countBefore.rows[0].cnt);
    }, adminActor.userId);
  }, 60000);

  it('supports price-list duplicate, compare, archive, CSV export, and import validation', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      const dup = await duplicatePriceList(tx, companyId, adminActor, schoolsListId, {
        name: 'Schools 2027 Copy',
        code: 'schools_2027_copy',
      });
      expect(dup.id).not.toBe(schoolsListId);
      expect(dup.isActive).toBe(false);

      const cmp = await comparePriceLists(tx, companyId, baseListId, schoolsListId, { quantity: 6 });
      expect(cmp.rows.some((r) => r.itemId === itemId)).toBe(true);

      const csv = await exportPriceListCsv(tx, companyId, schoolsListId);
      expect(csv).toContain(itemSku);

      const preview = await validatePriceImportRows(tx, companyId, dup.id, [
        { sku: itemSku, priceMode: 'fixed_price', value: 88, minQty: 1 },
        { sku: 'NON-EXISTENT-SKU', priceMode: 'fixed_price', value: 50, minQty: 1 },
        { sku: itemSku, priceMode: 'fixed_price', value: 88, minQty: 1 }, // duplicate in file
      ]);
      expect(preview.validCount).toBe(1);
      expect(preview.failedCount).toBe(2);

      const imported = await importPriceListRows(tx, companyId, adminActor, dup.id, [
        { sku: itemSku, priceMode: 'fixed_price', value: 88, minQty: 1 },
      ], 'CSV import test');
      expect(imported.imported).toBe(1);

      const archived = await archivePriceList(tx, companyId, adminActor, dup.id, 'End of cycle');
      expect(archived.status).toBe('archived');
      await expect(
        validatePriceImportRows(tx, companyId, dup.id, [{ sku: itemSku, priceMode: 'fixed_price', value: 85 }])
      ).rejects.toThrow(/archived/i);
    }, adminActor.userId);
  }, 60000);

  it('aborts bulk updates atomically on below-cost violation and commits valid adjustments', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      // -60% drops 95 down to 38 (< cost 60) -> must abort atomically
      const badPreview = await previewBulkPriceUpdate(tx, companyId, {
        scope: 'selected_items',
        itemIds: [itemId],
        adjustmentType: 'percent',
        adjustmentValue: -60,
      });
      expect(badPreview.blockedCount).toBeGreaterThan(0);

      await expect(
        executeBulkPriceUpdate(tx, companyId, adminActor, {
          scope: 'selected_items',
          itemIds: [itemId],
          adjustmentType: 'percent',
          adjustmentValue: -60,
        })
      ).rejects.toThrow(/below cost/i);

      // +5% valid update commits atomically
      const okExec = await executeBulkPriceUpdate(tx, companyId, adminActor, {
        scope: 'selected_items',
        itemIds: [itemId],
        adjustmentType: 'percent',
        adjustmentValue: 5,
        reason: 'Valid bulk test',
      });
      expect(okExec.updatedCount).toBeGreaterThan(0);
      expect(okExec.atomic).toBe(true);
    }, adminActor.userId);
  }, 60000);

  it('enforces maker-checker approvals and keeps pricing_audit_logs strictly immutable', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      const ruleIns = await tx.query<{ id: number }>(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, status, approval_status, is_active)
         VALUES ($1, 'Big Discount Exception', 'customer_specific', $2, $3, 1, 'percent_discount', 25.0000, 'suspended', 'pending_approval', FALSE)
         RETURNING id`,
        [companyId, customerId, itemId]
      );
      const ruleId = Number(ruleIns.rows[0].id);

      const req = await requestPricingRuleApproval(tx, companyId, adminActor, {
        ruleId,
        reason: 'Annual tender exception',
        actionType: 'pricing_exception',
      });

      // Requester CANNOT approve their own request
      await expect(
        decidePricingApproval(tx, companyId, adminActor, req.approvalRequestId, 'approve', 'Self-approve attempt')
      ).rejects.toThrow(/own|self/i);

      // Independent checker CAN approve
      const decided = await decidePricingApproval(
        tx,
        companyId,
        checkerActor,
        req.approvalRequestId,
        'approve',
        'Verified margin acceptable'
      );
      expect(decided.status).toBe('approved');

      const rCheck = await tx.query<{ approval_status: string; is_active: boolean }>(
        `SELECT approval_status, is_active FROM pricing_rules WHERE company_id = $1 AND id = $2`,
        [companyId, ruleId]
      );
      expect(rCheck.rows[0].approval_status).toBe('approved');
      expect(rCheck.rows[0].is_active).toBe(true);

      // Verify audit logs were written
      const logs = await listPricingAuditLogs(tx, companyId, { limit: 10 });
      expect(logs.length).toBeGreaterThan(0);
      return logs[0].id;
    }, adminActor.userId).then(async (logId) => {
      // Under pms_app_role (UPDATE/DELETE revoked)
      await expect(
        db.withCompanyDb(companyId, (appTx) =>
          appTx.query(`UPDATE pricing_audit_logs SET reason = 'tampered' WHERE id = $1`, [logId])
        , adminActor.userId)
      ).rejects.toThrow(/permission denied|append-only|immutable/i);
      await expect(
        db.withCompanyDb(companyId, (appTx) =>
          appTx.query(`DELETE FROM pricing_audit_logs WHERE id = $1`, [logId])
        , adminActor.userId)
      ).rejects.toThrow(/permission denied|append-only|immutable/i);

      // Even under the DB owner role, trg_pricing_audit_immutable blocks UPDATE & DELETE
      await expect(
        db.withSystemDb((sysTx) =>
          sysTx.query(`UPDATE pricing_audit_logs SET reason = 'tampered' WHERE id = $1`, [logId])
        )
      ).rejects.toThrow(/append-only|immutable/i);
      await expect(
        db.withSystemDb((sysTx) =>
          sysTx.query(`DELETE FROM pricing_audit_logs WHERE id = $1`, [logId])
        )
      ).rejects.toThrow(/append-only|immutable/i);
    });
  });

  it('auto-resolves server-side customer prices on quotes and reports impact analysis', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      await tx.query(`DELETE FROM pricing_rules WHERE company_id = $1 AND item_id = $2`, [companyId, itemId]);
      await tx.query(
        `INSERT INTO pricing_rules (company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_value, status, approval_status, is_active)
         VALUES ($1, 'School Quote Rate', 'customer_specific', $2, $3, 1, 'fixed_price', 84.0000, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId]
      );

      const created = await createQuote(tx, companyId, adminActor, {
        customerId,
        title: 'Exercise Book Supply Quote',
        lines: [
          {
            itemId,
            description: 'Exercise Book A4',
            quantity: 10,
            // rate omitted intentionally -> must auto-resolve to 84.00 server-side
          } as any,
        ],
      });
      const v0 = Array.isArray(created.versions) ? created.versions[0] : created.versions;
      expect(Number(v0?.subtotal ?? created.quote?.subtotal ?? 0)).toBe(840);

      const impact = await analyzePriceChangeImpact(tx, companyId, { priceListId: schoolsListId, customerId, itemId });
      expect(impact.historicalDocumentsImmutable).toBe(true);
      expect(impact.summary.affectedCustomers).toBeGreaterThanOrEqual(1);
      expect(impact.summary.pendingQuotations).toBeGreaterThanOrEqual(1);
    }, adminActor.userId);
  }, 60000);

  it('enforces granular pricing RBAC permissions across all 5 roles', () => {
    expect(hasPermission('Administrator', 'pricing:policies:manage')).toBe(true);
    expect(hasPermission('Administrator', 'pricing:bulk_update')).toBe(true);
    expect(hasPermission('Administrator', 'pricing:approve')).toBe(true);

    expect(hasPermission('Accountant', 'pricing:read')).toBe(true);
    expect(hasPermission('Accountant', 'pricing:price_lists:manage')).toBe(true);
    expect(hasPermission('Accountant', 'pricing:approve')).toBe(true);
    expect(hasPermission('Accountant', 'pricing:policies:manage')).toBe(false);

    expect(hasPermission('Bookkeeper', 'pricing:negotiated_rates:manage')).toBe(true);
    expect(hasPermission('Bookkeeper', 'pricing:approve')).toBe(false);

    expect(hasPermission('ProductionManager', 'pricing:simulate')).toBe(true);
    expect(hasPermission('ProductionManager', 'pricing:price_lists:manage')).toBe(false);

    expect(hasPermission('Read-Only', 'pricing:read')).toBe(true);
    expect(hasPermission('Read-Only', 'pricing:simulate')).toBe(false);
    expect(hasPermission('Read-Only', 'pricing:policies:manage')).toBe(false);
  });

  it('separates selling-price adjustments from discounts and enforces before_discount vs after_discount order with exact BigInt math', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      // Dedicated item with standard selling price K6,500 and cost K3,000
      const refRes = await tx.query<{ asset_account_id: number; income_account_id: number; cogs_account_id: number }>(
        `SELECT asset_account_id, income_account_id, cogs_account_id FROM inventory_items WHERE company_id = $1 LIMIT 1`,
        [companyId]
      );
      const ref = refRes.rows[0];
      const adjItemRes = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items (
           company_id, sku, name, item_type, sales_price, unit_cost, avg_cost, on_hand,
           asset_account_id, income_account_id, cogs_account_id, is_active
         ) VALUES ($1, 'ADJ-PRINT-6500', 'Large Format Banner', 'printing_service', 6500.0000, 3000.000000, 3000.000000, 0, $2, $3, $4, TRUE)
         RETURNING id`,
        [companyId, ref.asset_account_id, ref.income_account_id, ref.cogs_account_id]
      );
      const adjItemId = Number(adjItemRes.rows[0].id);

      // Add a +K500 fixed_increase selling-price adjustment and a 10% customer discount
      await tx.query(
        `INSERT INTO pricing_rules (
           company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_class, rule_value,
           priority, status, approval_status, is_active
         ) VALUES
           ($1, 'Paper Surcharge +500', 'product_pricing', NULL, $2, 1, 'fixed_increase', 'price_adjustment', 500.0000, 10, 'active', 'approved', TRUE),
           ($1, 'School 10% Discount', 'customer_specific', $3, $2, 1, 'percent_discount', 'discount', 10.0000, 20, 'active', 'approved', TRUE)`,
        [companyId, adjItemId, customerId]
      );

      // Case 1: before_discount => K6,500 + K500 = K7,000, then -10% = K6,300
      const beforeRes = await resolveItemPrice(tx, companyId, {
        customerId,
        itemId: adjItemId,
        quantity: 1,
        policyOverride: { adjustmentApplicationOrder: 'before_discount' },
      });
      expect(beforeRes.listPrice).toBe(6500);
      expect(beforeRes.adjustedBasePrice).toBe(7000);
      expect(beforeRes.adjustmentAmount).toBe(500);
      expect(beforeRes.resolvedPrice).toBe(6300);
      expect(beforeRes.costMethod).toBeTruthy();

      // Case 2: after_discount => K6,500 - 10% = K5,850, then + K500 = K6,350
      const afterRes = await resolveItemPrice(tx, companyId, {
        customerId,
        itemId: adjItemId,
        quantity: 1,
        policyOverride: { adjustmentApplicationOrder: 'after_discount' },
      });
      expect(afterRes.listPrice).toBe(6500);
      expect(afterRes.adjustmentAmount).toBe(500);
      expect(afterRes.resolvedPrice).toBe(6350);

      // Case 3: Read-only simulator with proposedAdjustment leaves DB row count unchanged
      const cntBefore = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM pricing_rules WHERE company_id = $1`,
        [companyId]
      );
      const sim = await simulatePricing(tx, companyId, {
        customerId,
        itemId: adjItemId,
        quantity: 1,
        proposedAdjustment: {
          name: 'What-If +1000 Surcharge',
          priceMode: 'fixed_increase',
          ruleValue: 1000,
        },
        proposedPolicy: { adjustmentApplicationOrder: 'before_discount' },
      });
      expect(sim.readOnly).toBe(true);
      expect(sim.proposed.adjustmentAmount).toBeGreaterThanOrEqual(1000);
      const cntAfter = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM pricing_rules WHERE company_id = $1`,
        [companyId]
      );
      expect(cntAfter.rows[0].cnt).toBe(cntBefore.rows[0].cnt);
    }, adminActor.userId);
  }, 60000);

  it('supports fixed_discount mode and enforces document-level discount & quote floor guardrails', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      await tx.query(`DELETE FROM pricing_rules WHERE company_id = $1 AND item_id = $2`, [companyId, itemId]);
      // Fixed K12 discount on K100 item -> K88
      await tx.query(
        `INSERT INTO pricing_rules (
           company_id, name, rule_type, customer_id, item_id, min_qty, price_mode, rule_class, rule_value,
           status, approval_status, is_active
         ) VALUES ($1, 'Fixed K12 Off', 'customer_specific', $2, $3, 1, 'fixed_discount', 'discount', 12.0000, 'active', 'approved', TRUE)`,
        [companyId, customerId, itemId]
      );
      const resolved = await resolveItemPrice(tx, companyId, { customerId, itemId, quantity: 1 });
      // Earlier bulk update raised itemId sales_price +5% (100 -> 105); fixed K12 discount yields 93
      expect(resolved.listPrice).toBe(105);
      expect(resolved.resolvedPrice).toBe(93);
      expect(resolved.ruleClass).toBe('discount');

      // Quote explicit rate below cost/min-margin must be rejected (cannot bypass engine)
      await expect(
        createQuote(tx, companyId, adminActor, {
          customerId,
          title: 'Attempted Below-Cost Quote',
          lines: [
            {
              itemId,
              description: 'Exercise Book A4',
              quantity: 5,
              rate: 40, // below cost 60 and margin floor
            } as any,
          ],
        })
      ).rejects.toThrow(/minimum selling price/i);

      // enforceDocumentPricingPolicy blocks max manual discount & below-cost
      await updateSettingsSection(tx, companyId, adminActor, 'pricingRules', {
        allowManualDiscounts: true,
        maxManualDiscountPct: 10,
        maxStackedDiscountPct: 20,
        blockBelowCostSales: true,
      });
      await expect(
        enforceDocumentPricingPolicy(tx, companyId, {
          channel: 'invoice',
          grossSubtotal4: parseDecimal4(1000),
          discount4: parseDecimal4(150), // 15% > maxManual 10%
          totalEstimatedCost4: parseDecimal4(600),
          isManualDiscount: true,
        })
      ).rejects.toThrow(/maximum allowed manual discount/i);

      await expect(
        enforceDocumentPricingPolicy(tx, companyId, {
          channel: 'pos',
          grossSubtotal4: parseDecimal4(1000),
          discount4: parseDecimal4(250), // 25% > maxStacked 20%
          totalEstimatedCost4: parseDecimal4(600),
          isManualDiscount: false,
        })
      ).rejects.toThrow(/maximum cumulative discount cap/i);

      await expect(
        enforceDocumentPricingPolicy(tx, companyId, {
          channel: 'invoice',
          grossSubtotal4: parseDecimal4(1000),
          discount4: parseDecimal4(100), // 10% <= cap 20%, net 900 < cost 950
          totalEstimatedCost4: parseDecimal4(950),
          isManualDiscount: false,
        })
      ).rejects.toThrow(/below authoritative cost/i);

      // Disable manual discounts entirely
      await updateSettingsSection(tx, companyId, adminActor, 'pricingRules', {
        allowManualDiscounts: false,
      });
      await expect(
        enforceDocumentPricingPolicy(tx, companyId, {
          channel: 'quote',
          grossSubtotal4: parseDecimal4(1000),
          discount4: parseDecimal4(50),
          totalEstimatedCost4: parseDecimal4(500),
          isManualDiscount: true,
        })
      ).rejects.toThrow(/Manual discounts are disabled/i);
    }, adminActor.userId);
  }, 60000);

  it('reports pricing analytics honestly and labels legacy lines without snapshots as snapshot_unavailable', async () => {
    await db.withCompanyDb(companyId, async (tx) => {
      // Insert a synthetic legacy invoice line without applied_price_source snapshot
      const invRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (
           company_id, invoice_number, customer_id, invoice_date, due_date, status,
           gross_subtotal, discount_amount, subtotal, tax_amount, total, balance_due
         ) VALUES ($1, 'INV-HIST-TEST-1', $2, CURRENT_DATE, CURRENT_DATE, 'sent', 500, 0, 500, 0, 500, 500)
         RETURNING id`,
        [companyId, customerId]
      );
      const invId = Number(invRes.rows[0].id);
      await tx.query(
        `INSERT INTO invoice_lines (company_id, invoice_id, line_order, item_id, description, quantity, rate, amount, total_cost)
         VALUES ($1, $2, 1, $3, 'Legacy Historical Line', 5, 100, 500, 300)`,
        [companyId, invId, itemId]
      );

      const report = await getPricingAnalyticsReport(tx, companyId, {});
      expect(report.dataCompleteness.incompleteHistoricalLines).toBeGreaterThanOrEqual(1);
      expect(report.dataCompleteness.note).toContain('snapshot_unavailable');
      expect(report.byRuleSource.some((s) => s.appliedSource === 'snapshot_unavailable')).toBe(true);
      expect(report.totals.netSalesAfterDiscounts).toBeGreaterThanOrEqual(500);
    }, adminActor.userId);
  }, 60000);
});
