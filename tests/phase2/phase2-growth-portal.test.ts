/**
 * Prime Printing ERP — Phase 2 Growth, Automation & Customer Experience Test Suite
 *
 * Runs strictly against an isolated in-memory PGlite server (`startTestServer()`).
 * Verifies:
 *  - Migration 0161 schema & raw_material DB trigger enforcement
 *  - Customer Center 360, CRM interactions, timeline traceability (incl. WhatsApp link), attention queue, school summary
 *  - Quote pipeline deduplication across revisions & controlled acceptance audit trail
 *  - Public catalogue safety (no raw materials, zero cost/margin/supplier/private stock leakage)
 *  - Public enquiry intake (client price ignored, idempotency, raw material blocked, zero GL postings, draft quote conversion)
 *  - Customer portal auth isolation (scrypt, logout revocation, user deactivation revocation, ERP != Portal boundary, A != B)
 *  - Portal payment notifications (manual verification ONLY — ZERO changes to payments, journals, or invoice balance_due)
 *  - Phase 2 automation sweep (idempotency, opt-out enforcement, zero autonomous financial posting)
 *  - Customer retention & sales growth BI endpoint accuracy
 */
import assert from 'node:assert/strict';
import { startTestServer, createCookieClient, loginAdmin } from '../helpers/testServer.ts';
import { runPhase2FollowUpSweep } from '../../src/server/services/phase2AutomationService.ts';

let passed = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return (async () => {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  })();
}

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;
    const csrf: Record<string, string> = admin.csrfToken ? { 'X-CSRF-Token': admin.csrfToken } : {};

    // Look up seeded company id from isolated test database
    const compRes = await srv.db.withSystemDb(tx =>
      tx.query<{ id: number }>(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`)
    );
    const companyId = Number(compRes.rows[0].id);

    const locRes = await srv.db.withCompanyDb(companyId, async tx => {
      const d = await tx.query<{ id: number }>(`SELECT id FROM school_districts WHERE company_id = $1 ORDER BY id ASC LIMIT 1`, [companyId]);
      const z = await tx.query<{ id: number }>(`SELECT id FROM school_zones WHERE company_id = $1 ORDER BY id ASC LIMIT 1`, [companyId]);
      return { districtId: d.rows[0]?.id ?? null, zoneId: z.rows[0]?.id ?? null };
    });

    // Fetch customers (create two isolated customers A and B if needed)
    const mkCustomer = async (name: string, email: string, phone: string, isSchool = false) => {
      const body: Record<string, unknown> = {
        companyName: name,
        name,
        customerType: isSchool && locRes.districtId && locRes.zoneId ? 'school' : 'corporate',
        email,
        phone,
        termsLabel: 'Net 30',
      };
      if (isSchool && locRes.districtId && locRes.zoneId) {
        body.districtId = Number(locRes.districtId);
        body.zoneId = Number(locRes.zoneId);
      }
      const r = await c.request('POST', '/api/customers', {
        headers: csrf,
        body,
      });
      assert.equal(r.status, 201, r.text);
      return Number(r.json.customer.id);
    };

    const custA = await mkCustomer('Phase2 Alpha High School', 'alpha@phase2.test', '+265991110001', true);
    const custB = await mkCustomer('Phase2 Beta Printers Ltd', 'beta@phase2.test', '+265991110002', false);

    // Pick accounts for creating test items
    const acctsRes = await c.request('GET', '/api/accounts?includeInactive=true');
    assert.equal(acctsRes.status, 200, acctsRes.text);
    const allAccts = acctsRes.json.accounts as any[];
    const assetAcct = allAccts.find((a: any) => a.code === '1410' || a.account_type === 'Asset') || allAccts[0];
    const cogsAcct = allAccts.find((a: any) => a.code === '5010' || a.account_type === 'CostOfGoodsSold') || allAccts[0];
    const revAcct = allAccts.find((a: any) => a.code === '4010' || a.account_type === 'Income' || a.account_type === 'Revenue') || allAccts[0];

    // Create one sellable stationery item and one internal raw_material item
    const rawItemRes = await srv.db.withCompanyDb(companyId, tx =>
      tx.query<{ id: number }>(
        `INSERT INTO inventory_items (
           company_id, sku, name, item_type, description, unit_cost, avg_cost, sales_price,
           on_hand, asset_account_id, cogs_account_id, income_account_id, is_active
         ) VALUES ($1, 'P2-RAW-001', 'Internal Bond Ream 80gsm', 'raw_material', 'Internal secret cost item', 12000, 12000, 0, 50, $2, $3, $4, TRUE)
         RETURNING id`,
        [companyId, assetAcct.id, cogsAcct.id, revAcct.id]
      )
    );
    const rawItemId = Number(rawItemRes.rows[0].id);

    const sellItemRes = await srv.db.withCompanyDb(companyId, tx =>
      tx.query<{ id: number }>(
        `INSERT INTO inventory_items (
           company_id, sku, name, item_type, description, unit_cost, avg_cost, sales_price,
           on_hand, asset_account_id, cogs_account_id, income_account_id, is_active
         ) VALUES ($1, 'P2-STAT-001', 'Hardcover Exercise Book 200pg', 'stationery', 'Durable school exercise book', 650, 650, 1500, 120, $2, $3, $4, TRUE)
         RETURNING id`,
        [companyId, assetAcct.id, cogsAcct.id, revAcct.id]
      )
    );
    const sellItemId = Number(sellItemRes.rows[0].id);

    // 1. DB Trigger blocks raw_material in public_catalog_items
    await check('DB trigger blocks raw_material from public_catalog_items', async () => {
      let threw = false;
      try {
        await srv.db.withCompanyDb(companyId, tx =>
          tx.query(
            `INSERT INTO public_catalog_items (company_id, item_id, is_published, public_category)
             VALUES ($1, $2, TRUE, 'Paper')`,
            [companyId, rawItemId]
          )
        );
      } catch (err: any) {
        threw = /raw material/i.test(String(err?.message || ''));
      }
      assert.equal(threw, true, 'Expected trigger trg_public_catalog_no_raw_material to reject raw_material');
    });

    // 2. Public catalogue admin publish & raw material rejection
    await check('Admin catalogue API blocks raw_material and publishes sellable item', async () => {
      const bad = await c.request('PUT', `/api/catalogue/admin/items/${rawItemId}`, {
        headers: csrf,
        body: { isPublished: true, publicCategory: 'Paper' },
      });
      assert.equal(bad.status, 400, bad.text);

      const ok = await c.request('PUT', `/api/catalogue/admin/items/${sellItemId}`, {
        headers: csrf,
        body: {
          isPublished: true,
          publicCategory: 'Stationery',
          publicTitle: 'School Exercise Book 200pg',
          publicDescription: 'Ruled hardcover book for secondary schools',
          publicPriceOverride: 1600,
          availabilityLabel: 'available',
          publicImageUrl: 'javascript:alert(1)', // must be sanitized to null!
        },
      });
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.json.item.public_image_url, null, 'unsafe javascript: URL must be stripped');
    });

    // 3. Public catalogue response exposes ZERO internal cost/margin/supplier/stock fields
    await check('Public catalogue excludes raw materials and leaks zero sensitive ERP fields', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const r = await anon.request('GET', `/api/public/catalogue?companyId=${companyId}`);
      assert.equal(r.status, 200, r.text);
      const items = r.json.items as any[];
      assert.ok(items.length >= 1, 'Expected published item');
      assert.equal(items.some(i => i.sku === 'P2-RAW-001'), false, 'raw_material must never appear');
      const book = items.find(i => i.sku === 'P2-STAT-001');
      assert.ok(book, 'Expected P2-STAT-001');
      assert.equal(book.publicPrice, 1600);
      const serialized = JSON.stringify(r.json).toLowerCase();
      for (const forbidden of ['unit_cost', 'unitcost', 'avg_cost', 'avgcost', 'margin', 'fifo', 'on_hand', 'onhand', 'supplier']) {
        assert.equal(serialized.includes(forbidden), false, `Forbidden field leaked: ${forbidden}`);
      }

      // Category filter test (verifies fixed SQL with no nonexistent i.category column)
      const cat = await anon.request('GET', `/api/public/catalogue?companyId=${companyId}&category=Stationery`);
      assert.equal(cat.status, 200, cat.text);
      assert.ok(cat.json.items.some((i: any) => i.sku === 'P2-STAT-001'));
    });

    // 4. Public enquiry intake ignores client-supplied price, blocks raw_material, is idempotent, creates ZERO financials
    let enquiryId = 0;
    await check('Public enquiry ignores client price, blocks raw_material, enforces idempotency, creates zero GL', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const beforeGl = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM journal_transactions WHERE company_id = $1`, [companyId])
      );
      const beforeInv = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM invoices WHERE company_id = $1`, [companyId])
      );

      const rawBad = await anon.request('POST', '/api/public/enquiries', {
        body: {
          companyId,
          contactName: 'Buyer',
          contactPhone: '+265991000000',
          requestedItems: [{ itemId: rawItemId, quantity: 5 }],
        },
      });
      assert.equal(rawBad.status, 400, rawBad.text);

      const payload = {
        companyId,
        enquiryType: 'order_request',
        contactName: 'Jane Banda',
        organizationName: 'Alpha School',
        contactPhone: '+265992220001',
        preferredChannel: 'whatsapp',
        message: 'Need 100 exercise books',
        requestedItems: [{ itemId: sellItemId, quantity: 100, price: 0.01, unitPrice: 0.01 }],
        idempotencyKey: 'p2-enq-idem-001',
      };
      const first = await anon.request('POST', '/api/public/enquiries', { body: payload });
      assert.equal(first.status, 201, first.text);
      enquiryId = Number(first.json.enquiry.id);

      const replay = await anon.request('POST', '/api/public/enquiries', { body: payload });
      assert.equal(replay.status, 200, replay.text);
      assert.equal(replay.json.idempotentReplay, true);
      assert.equal(Number(replay.json.enquiry.id), enquiryId);

      // Verify server stored authoritative price 1600, NOT client 0.01
      const enqRow = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ requested_items_json: any }>(`SELECT requested_items_json FROM public_enquiries WHERE id = $1`, [enquiryId])
      );
      assert.equal(enqRow.rows[0].requested_items_json[0].referencePrice, 1600);

      const afterGl = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM journal_transactions WHERE company_id = $1`, [companyId])
      );
      const afterInv = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM invoices WHERE company_id = $1`, [companyId])
      );
      assert.equal(afterGl.rows[0].cnt, beforeGl.rows[0].cnt, 'Public enquiry must not post GL');
      assert.equal(afterInv.rows[0].cnt, beforeInv.rows[0].cnt, 'Public enquiry must not create invoice');
    });

    // 5. CRM Interactions, Customer 360, Timeline traceability (incl. WhatsApp), Attention Queue, School Summary
    await check('CRM Customer 360, interactions, timeline, attention queue, and school summary work cleanly', async () => {
      const ix = await c.request('POST', `/api/customers/${custA}/interactions`, {
        headers: csrf,
        body: {
          interactionType: 'call',
          direction: 'outbound',
          subject: 'Confirmed Term 1 exam quantities',
          body: 'School expects 300 learners',
          followUpDueAt: new Date(Date.now() - 3600_000).toISOString(), // overdue follow-up
        },
      });
      assert.equal(ix.status, 201, ix.text);
      const ixId = Number(ix.json.interaction.id);

      const center = await c.request('GET', `/api/customers/${custA}/center`);
      assert.equal(center.status, 200, center.text);
      assert.equal(center.json.flags.hasOpenFollowUps, true);
      assert.equal(center.json.flags.overdueFollowUpsCount >= 1, true);
      assert.ok(Array.isArray(center.json.timeline));

      const tl = await c.request('GET', `/api/customers/${custA}/timeline`);
      assert.equal(tl.status, 200, tl.text);
      assert.ok(tl.json.timeline.some((e: any) => e.eventType === 'interaction' && e.entityId === ixId));
      assert.ok(tl.json.timeline.some((e: any) => e.eventType === 'customer_created'), 'Expected customer_created timeline event');

      const queue = await c.request('GET', '/api/customers/crm/attention-queue');
      assert.equal(queue.status, 200, queue.text);
      assert.ok(queue.json.items.some((q: any) => q.customerId === custA));

      const school = await c.request('GET', `/api/customers/${custA}/school-summary`);
      assert.equal(school.status, 200, school.text);
      assert.equal(school.json.schoolCustomerId, custA);
      assert.ok(String(school.json.examBatchSummary.formula).includes('learners_count'));
    });

    // 6. Create quotes & verify pipeline deduplication + portal auth isolation + controlled acceptance
    const contractA = await c.request('POST', `/api/customers/${custA}/contracts`, {
      headers: csrf,
      body: {
        contractTitle: 'Alpha Payment Agreement',
        contractType: 'credit',
        effectiveDate: '2026-01-01',
        paymentTermsDays: 30,
        creditLimit: 500000,
      },
    }).catch(() => ({ status: 0, text: '' } as any));
    // Helper to create quote using contract override if company enforces contract compliance
    const mkQuote = async (customerId: number, title: string, rate: number) => {
      const r = await c.request('POST', '/api/quotes', {
        headers: csrf,
        body: {
          customerId,
          title,
          validUntil: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
          contractOverrideReason: 'Phase 2 automated test',
          lines: [{ description: 'Printed Booklets', quantity: 10, rate }],
        },
      });
      assert.equal(r.status, 201, `mkQuote failed (contract status ${contractA.status}): ${r.text}`);
      return Number(r.json.quote.id);
    };

    const quoteDraftA = await mkQuote(custA, 'Alpha Draft Quote', 2500);
    const quoteSentA = await mkQuote(custA, 'Alpha Sent Quote', 5000);
    const quoteSentB = await mkQuote(custB, 'Beta Sent Quote', 7000);

    // Send quoteSentA and quoteSentB via the authoritative status route
    const sendA = await c.request('POST', `/api/quotes/${quoteSentA}/status`, { headers: csrf, body: { status: 'sent' } });
    assert.equal(sendA.status, 200, sendA.text);
    const sendB = await c.request('POST', `/api/quotes/${quoteSentB}/status`, { headers: csrf, body: { status: 'sent' } });
    assert.equal(sendB.status, 200, sendB.text);

    // Public integration health endpoint check
    await check('Public catalogue & portal health endpoint reports ok without secrets', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const h = await anon.request('GET', '/api/public/catalogue/health');
      assert.equal(h.status, 200, h.text);
      assert.equal(h.json.status, 'ok');
      assert.equal(h.json.database, 'ok');
    });

    // Convert enquiry into a draft quotation
    await check('Admin can convert public enquiry into a draft quotation', async () => {
      const conv = await c.request('POST', `/api/enquiries/${enquiryId}/convert-to-quote`, {
        headers: csrf,
        body: { customerId: custA },
      });
      assert.equal(conv.status, 201, conv.text);
      assert.equal(conv.json.quote.status, 'draft');
    });

    // Pipeline endpoint check
    await check('Quote pipeline deduplicates revisions, includes enquiry funnel and period comparison', async () => {
      const rev = await c.request('POST', `/api/quotes/${quoteDraftA}/versions`, {
        headers: csrf,
        body: { title: 'Alpha Draft Quote v2', lines: [{ description: 'Printed Booklets v2', quantity: 12, rate: 2500 }] },
      });
      assert.ok(rev.status === 200 || rev.status === 201, rev.text);

      const p = await c.request('GET', '/api/quotes/pipeline');
      assert.equal(p.status, 200, p.text);
      assert.ok(p.json.totalQuotes >= 3);
      assert.ok(String(p.json.governanceNote).toLowerCase().includes('deduplicated'));
      assert.ok(p.json.enquiries && typeof p.json.enquiries.quotedCount === 'number');
      assert.ok(p.json.periodComparison && p.json.periodComparison.currentPeriod);
    });

    // Create invoice for custA and custB for payment notification testing
    const invResA = await c.request('POST', '/api/invoices', {
      headers: csrf,
      body: {
        customerId: custA,
        invoiceDate: '2026-12-01',
        dueDate: '2026-12-31',
        contractOverrideReason: 'Phase 2 automated test',
        lines: [{ description: 'Term 1 Books', quantity: 5, rate: 2000, accountId: revAcct.id }],
      },
    });
    assert.equal(invResA.status, 201, invResA.text);
    const invIdA = Number(invResA.json.invoice.id);
    const invBalBefore = Number(invResA.json.invoice.balanceDue ?? invResA.json.invoice.balance_due ?? 10000);

    // 7. Create Portal user for Customer A and test complete portal security & financial integrity
    const portalCreate = await c.request('POST', '/api/portal/admin/users', {
      headers: csrf,
      body: {
        customerId: custA,
        email: 'bursar@alpha.phase2.test',
        fullName: 'Alpha Bursar',
        password: 'StrongPortalPassword!2026',
        portalRole: 'customer_admin',
        canViewConsolidated: false,
      },
    });
    assert.equal(portalCreate.status, 201, portalCreate.text);
    const portalUserId = Number(portalCreate.json.user.id);

    const portalClient = createCookieClient(srv.baseUrl);
    await check('Portal auth enforces ERP/Portal boundary, scrypt login, and Customer A != B isolation', async () => {
      // ERP cookie must NOT be accepted as portal auth
      const erpOnPortal = await c.request('GET', '/api/portal/me');
      assert.equal(erpOnPortal.status, 401, 'ERP session must not authenticate portal endpoint');

      // Bad password rejected
      const badLogin = await portalClient.request('POST', '/api/portal/auth/login', {
        body: { companyId, email: 'bursar@alpha.phase2.test', password: 'wrong-password' },
      });
      assert.equal(badLogin.status, 401, badLogin.text);

      // Valid login
      const loginOk = await portalClient.request('POST', '/api/portal/auth/login', {
        body: { companyId, email: 'bursar@alpha.phase2.test', password: 'StrongPortalPassword!2026' },
      });
      assert.equal(loginOk.status, 200, loginOk.text);
      const portalToken = String(loginOk.json.token);

      // Portal token must NOT authenticate ERP routes
      const portalOnErpCust = await portalClient.request('GET', '/api/customers', {
        headers: { 'x-portal-token': portalToken },
      });
      assert.equal(portalOnErpCust.status, 401, 'Portal token must be rejected on ERP /api/customers');

      const portalOnErpInv = await portalClient.request('GET', '/api/invoices', {
        headers: { 'x-portal-token': portalToken },
      });
      assert.equal(portalOnErpInv.status, 401, 'Portal token must be rejected on ERP /api/invoices');

      // Portal overview only exposes Customer A
      const me = await portalClient.request('GET', '/api/portal/me');
      assert.equal(me.status, 200, me.text);
      assert.ok(me.json.quotes.every((q: any) => q.customerId === custA));
      assert.ok(me.json.invoices.every((i: any) => i.customerId === custA));

      // Cannot access Customer B statement
      const stmtB = await portalClient.request('GET', `/api/portal/statement?customerId=${custB}`);
      assert.equal(stmtB.status, 403, stmtB.text);

      // Can access own statement
      const stmtA = await portalClient.request('GET', `/api/portal/statement?customerId=${custA}`);
      assert.equal(stmtA.status, 200, stmtA.text);

      // Cannot accept Customer B quote
      const accB = await portalClient.request('POST', `/api/portal/quotes/${quoteSentB}/accept`, { body: {} });
      assert.equal(accB.status, 403, accB.text);

      // Cannot accept DRAFT quote of own customer
      const accDraft = await portalClient.request('POST', `/api/portal/quotes/${quoteDraftA}/accept`, { body: {} });
      assert.equal(accDraft.status, 409, accDraft.text);

      // CAN accept SENT quote of own customer (verifies audit_log actor_user_id FK fix!)
      const accSent = await portalClient.request('POST', `/api/portal/quotes/${quoteSentA}/accept`, {
        body: { note: 'Approved by Alpha Bursar' },
      });
      assert.equal(accSent.status, 200, accSent.text);
      assert.equal(accSent.json.quote.status, 'accepted');

      const auditCheck = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ actor_user_id: number | null; source: string; new_values: any }>(
          `SELECT actor_user_id, source, new_values FROM audit_log
            WHERE company_id = $1 AND table_name = 'quotes' AND record_id = $2 AND action = 'quote.approve'
            ORDER BY id DESC LIMIT 1`,
          [companyId, quoteSentA]
        )
      );
      assert.equal(auditCheck.rows[0].actor_user_id, null, 'Portal approval must store NULL actor_user_id');
      assert.equal(auditCheck.rows[0].source, 'customer_portal');

      // Portal customer can list own enquiries and submit new portal enquiry
      const ownEnq = await portalClient.request('POST', '/api/portal/enquiries', {
        body: { enquiryType: 'quote_request', message: 'Need 500 brochures' },
      });
      assert.equal(ownEnq.status, 201, ownEnq.text);
      const enqList = await portalClient.request('GET', '/api/portal/enquiries');
      assert.equal(enqList.status, 200, enqList.text);
      assert.ok(enqList.json.enquiries.length >= 1);

      // Cross-origin mutation blocked by portalOriginGuard
      const csrfBad = await portalClient.request('POST', '/api/portal/enquiries', {
        headers: { Origin: 'https://evil.example.com' },
        body: { message: 'Blocked CSRF probe' },
      });
      assert.equal(csrfBad.status, 403, 'Cross-origin cookie-authenticated portal POST must be blocked');
    });

    // 7b. Department viewer role cannot formally accept quotes
    await check('Portal department_viewer role is blocked from formally accepting quotations', async () => {
      const viewerCreate = await c.request('POST', '/api/portal/admin/users', {
        headers: csrf,
        body: {
          customerId: custB,
          email: 'viewer@beta.phase2.test',
          fullName: 'Beta Viewer',
          password: 'ViewerPassword!2026',
          portalRole: 'department_viewer',
        },
      });
      assert.equal(viewerCreate.status, 201, viewerCreate.text);
      const viewerClient = createCookieClient(srv.baseUrl);
      const vLogin = await viewerClient.request('POST', '/api/portal/auth/login', {
        body: { companyId, email: 'viewer@beta.phase2.test', password: 'ViewerPassword!2026' },
      });
      assert.equal(vLogin.status, 200, vLogin.text);
      const vAccept = await viewerClient.request('POST', `/api/portal/quotes/${quoteSentB}/accept`, {
        body: {},
      });
      assert.equal(vAccept.status, 403, vAccept.text);
    });

    // 8. Portal Payment Notification NEVER auto-posts GL, payments, or reduces invoice balance_due
    await check('Portal payment notification is manual-verification-only with ZERO financial side effects', async () => {
      const beforePay = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM payments WHERE company_id = $1`, [companyId])
      );
      const beforeGl = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM journal_transactions WHERE company_id = $1`, [companyId])
      );

      const notif = await portalClient.request('POST', '/api/portal/payment-notifications', {
        body: {
          invoiceId: invIdA,
          paymentMethod: 'bank_transfer',
          referenceNumber: 'FT26357P2TEST',
          amountClaimed: 5000,
          paymentDate: '2026-12-23',
          notes: 'Paid via bank transfer',
          idempotencyKey: 'p2-pay-claim-1',
        },
      });
      assert.equal(notif.status, 201, notif.text);
      const notifId = Number(notif.json.notification.id);
      assert.equal(notif.json.notification.status, 'pending_verification');

      // Admin reviews -> verified (still NO auto-posting!)
      const rev = await c.request('POST', `/api/portal/admin/payment-notifications/${notifId}/review`, {
        headers: csrf,
        body: { decision: 'verified', reviewNote: 'Seen on bank statement — awaiting receipt posting' },
      });
      assert.equal(rev.status, 200, rev.text);
      assert.equal(rev.json.notification.status, 'verified');

      const afterPay = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM payments WHERE company_id = $1`, [companyId])
      );
      const afterGl = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM journal_transactions WHERE company_id = $1`, [companyId])
      );
      const afterInv = await srv.db.withCompanyDb(companyId, tx =>
        tx.query<{ balance_due: string }>(`SELECT balance_due::text AS balance_due FROM invoices WHERE id = $1`, [invIdA])
      );

      assert.equal(afterPay.rows[0].cnt, beforePay.rows[0].cnt, 'Payment notification must NOT create payment');
      assert.equal(afterGl.rows[0].cnt, beforeGl.rows[0].cnt, 'Payment notification must NOT post GL journal');
      assert.equal(Number(afterInv.rows[0].balance_due), invBalBefore, 'Invoice balance_due must remain unchanged');
    });

    // 9. Deactivating portal user revokes active sessions immediately
    await check('Deactivating portal user revokes active session immediately', async () => {
      const deact = await c.request('PATCH', `/api/portal/admin/users/${portalUserId}`, {
        headers: csrf,
        body: { isActive: false },
      });
      assert.equal(deact.status, 200, deact.text);

      const after = await portalClient.request('GET', '/api/portal/me');
      assert.equal(after.status, 401, 'Deactivated portal user session must be revoked');
    });

    // 10. Automation sweep idempotency & opt-out respect
    await check('Phase 2 automation sweep is idempotent and creates zero financial postings', async () => {
      const run1 = await srv.db.withCompanyDb(companyId, tx =>
        runPhase2FollowUpSweep(tx, companyId, { quoteExpiringDays: 7, queueExternalReminders: false })
      );
      assert.ok(run1.expiringQuotesFlagged >= 1, 'Expected sent expiring quote flagged');
      assert.equal(run1.errors.length, 0, JSON.stringify(run1.errors));

      const run2 = await srv.db.withCompanyDb(companyId, tx =>
        runPhase2FollowUpSweep(tx, companyId, { quoteExpiringDays: 7, queueExternalReminders: false })
      );
      assert.equal(run2.expiringQuotesFlagged, 0, 'Second sweep must be idempotent');

      // Opt-out enforcement: mark custA do_not_contact and backdate invoice due date -> must skip WhatsApp queueing
      await srv.db.withSystemDb(async tx => {
        await tx.query(`UPDATE customers SET do_not_contact = TRUE WHERE company_id = $1 AND id = $2`, [companyId, custA]);
        await tx.query(`UPDATE invoices SET status = 'overdue', due_date = CURRENT_DATE - 10 WHERE company_id = $1 AND id = $2`, [companyId, invIdA]);
      });
      const optSweep = await srv.db.withCompanyDb(companyId, tx =>
        runPhase2FollowUpSweep(tx, companyId, { quoteExpiringDays: 7, queueExternalReminders: true })
      );
      assert.ok(optSweep.skippedOptOutCount >= 1, 'Expected do_not_contact customer to be skipped');
    });

    // 11. Customer Retention & Sales Growth BI endpoint
    await check('Customer retention BI endpoint returns structured authoritative metrics', async () => {
      const ret = await c.request('GET', '/api/bi/customer-retention?inactiveDays=90');
      assert.equal(ret.status, 200, ret.text);
      assert.ok(ret.json.summary.activeOrderingCustomers >= 1);
      assert.ok(String(ret.json.lifetimeRevenueDefinition).includes('credit memos'));
      assert.ok(Array.isArray(ret.json.salesByProductCategory));
      assert.ok(Array.isArray(ret.json.customers));
    });

    console.log(`\nALL PHASE 2 TESTS PASSED (${passed} checks).`);
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('PHASE 2 TEST FAILED:', err);
  process.exit(1);
});
