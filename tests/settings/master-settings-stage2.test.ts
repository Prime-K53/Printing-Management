import assert from 'node:assert/strict';
import { startTestServer, createCookieClient, loginAdmin } from '../helpers/testServer.ts';
import {
  getConfiguredDefaultLocation,
  getConfiguredOcrThreshold,
  getConfiguredWastageThresholdPct,
} from '../../src/server/services/settingsService.ts';
import { generateNextDocNumber } from '../../src/server/services/commercialHelpers.ts';

async function loginAs(baseUrl: string, identifier: string) {
  const client = createCookieClient(baseUrl);
  const res = await client.request('POST', '/api/auth/login', {
    body: { identifier, password: 'PrintingAdmin#2026' },
  });
  assert.equal(res.status, 200, `Expected login success for ${identifier}, got ${res.status}`);
  return client;
}

async function main() {
  console.log('=== Stage 2 Master Settings Integration & Consumer Suite ===\n');
  const srv = await startTestServer();

  try {
    const { client: admin } = await loginAdmin(srv.baseUrl);
    const accountant = await loginAs(srv.baseUrl, 'accountant');

    // 1. Canonical read returns full Master Settings bundle + domain tables
    const initialGet = await admin.request('GET', '/api/settings');
    assert.equal(initialGet.status, 200, 'GET /api/settings returns 200');
    assert.equal(initialGet.json.companyId, 1);
    assert.ok(initialGet.json.settings.organization, 'organization section present');
    assert.ok(initialGet.json.settings.salesPos, 'salesPos section present');
    assert.ok(Array.isArray(initialGet.json.tables.warehouses), 'warehouses array present');
    assert.ok(
      Array.isArray(initialGet.json.tables.paymentAccounts),
      'paymentAccounts array present'
    );
    console.log('  [PASS] Canonical GET /api/settings returns full bundle and domain tables');

    // 2. Invalid section rejected with 400 INVALID_SETTINGS_SECTION
    const badSec = await admin.request('PUT', '/api/settings/sections/notARealSection', {
      body: { anything: true },
    });
    assert.equal(badSec.status, 400);
    assert.equal(badSec.json.code, 'INVALID_SETTINGS_SECTION');
    console.log('  [PASS] Invalid settings section fails closed with 400 INVALID_SETTINGS_SECTION');

    // 3. Permission enforcement: non-admin without companies:settings:write receives 403
    const deniedWrite = await accountant.request('PUT', '/api/settings/sections/salesPos', {
      body: { allowSplitPayments: false },
    });
    assert.equal(
      deniedWrite.status,
      403,
      `Accountant lacking companies:settings:write expected 403, got ${deniedWrite.status}`
    );
    console.log('  [PASS] Role lacking companies:settings:write blocked with 403');

    // 4. Canonical organization update persists to companies & appends hash-chained audit_log
    const orgUpd = await admin.request('PUT', '/api/settings/sections/organization', {
      body: {
        name: 'Prime Printing Press Ltd — Stage 2',
        tagline: 'Centralized ERP Press',
        dateFormat: 'DD/MM/YYYY',
      },
    });
    assert.equal(orgUpd.status, 200);
    assert.equal(orgUpd.json.settings.organization.name, 'Prime Printing Press Ltd — Stage 2');
    assert.equal(orgUpd.json.settings.organization.dateFormat, 'DD/MM/YYYY');

    const auditCheck = await srv.db.pg.query<any>(
      `SELECT action, table_name, sha256_hash
         FROM audit_log
        WHERE company_id = 1 AND action LIKE 'SETTINGS_UPD_%'
        ORDER BY id DESC LIMIT 1`
    );
    assert.equal(auditCheck.rows.length, 1);
    assert.equal(auditCheck.rows[0].action, 'SETTINGS_UPD_ORGANIZATION');
    assert.ok(auditCheck.rows[0].sha256_hash, 'audit entry has SHA-256 hash');
    console.log('  [PASS] Organization settings persisted + audit_log hash entry recorded');

    // 5. Locked Referral & AI Guardrail invariants cannot be relaxed via API
    const refMut = await admin.request('PUT', '/api/settings/sections/referral', {
      body: {
        refereeDiscountPercent: 25,
        referrerRewardPercent: 18,
        walletSpendOnly: false,
        walletNonWithdrawable: false,
        minQualifyingSpend: 250,
      },
    });
    assert.equal(refMut.status, 200);
    assert.equal(refMut.json.settings.referral.refereeDiscountPercent, 5);
    assert.equal(refMut.json.settings.referral.referrerRewardPercent, 5);
    assert.equal(refMut.json.settings.referral.walletSpendOnly, true);
    assert.equal(refMut.json.settings.referral.walletNonWithdrawable, true);
    assert.equal(refMut.json.settings.referral.minQualifyingSpend, 250);

    const aiMut = await admin.request('PUT', '/api/settings/sections/ai', {
      body: {
        ocrConfidenceThreshold: 0.82,
        anomalyWastageThresholdPct: 14,
        aiMakerCheckerEnforced: false,
        aiAbstainWhenUngrounded: false,
        aiMemoryContextOnly: false,
      },
    });
    assert.equal(aiMut.status, 200);
    assert.equal(aiMut.json.settings.ai.aiMakerCheckerEnforced, true);
    assert.equal(aiMut.json.settings.ai.aiAbstainWhenUngrounded, true);
    assert.equal(aiMut.json.settings.ai.aiMemoryContextOnly, true);
    console.log('  [PASS] Fixed Referral (5%/5%/spend-only) & AI guardrails remain locked');

    // 6. AI provider secrets stay write-only (AES-256-GCM at rest, never echoed)
    const aiCfgSave = await admin.request('POST', '/api/ai/config', {
      body: {
        provider: 'openrouter',
        modelName: 'anthropic/claude-3.5-sonnet',
        apiKey: 'sk-test-primary-secret-1234',
        enabled: true,
        fallbackProvider: 'gemini',
        fallbackModel: 'gemini-2.5-flash',
        fallbackApiKey: 'sk-test-fallback-secret-5678',
      },
    });
    assert.equal(aiCfgSave.status, 200);
    assert.equal(aiCfgSave.json.config.hasApiKey, true);
    assert.equal(aiCfgSave.json.config.hasFallbackApiKey, true);
    assert.equal(aiCfgSave.json.config.apiKey, undefined);
    assert.equal(aiCfgSave.json.config.fallbackApiKey, undefined);

    // Updating fallbackProvider/fallbackModel without fallbackApiKey preserves existing key
    const aiCfgUpdate = await admin.request('POST', '/api/ai/config', {
      body: {
        provider: 'openrouter',
        modelName: 'anthropic/claude-3.5-sonnet',
        enabled: true,
        fallbackProvider: 'openai',
        fallbackModel: 'gpt-4o-mini',
      },
    });
    assert.equal(aiCfgUpdate.status, 200);
    assert.equal(aiCfgUpdate.json.config.hasFallbackApiKey, true);
    assert.equal(aiCfgUpdate.json.config.fallbackProvider, 'openai');

    const aiCfgGet = await admin.request('GET', '/api/ai/config');
    assert.equal(aiCfgGet.status, 200);
    assert.equal(aiCfgGet.json.config.hasApiKey, true);
    assert.equal(aiCfgGet.json.config.hasFallbackApiKey, true);
    assert.ok(!JSON.stringify(aiCfgGet.json).includes('sk-test-'), 'No secret leaked in GET');
    console.log('  [PASS] AI primary + fallback keys remain encrypted & write-only');

    // 7. Live consumer verification: OCR threshold, Wastage threshold, Document Numbering, Default Warehouse
    const ocrVal = await srv.db.withCompanyDb(1, tx => getConfiguredOcrThreshold(tx, 1));
    const wasteVal = await srv.db.withCompanyDb(1, tx => getConfiguredWastageThresholdPct(tx, 1));
    assert.equal(ocrVal, 0.82);
    assert.equal(wasteVal, 14);

    const numUpd = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { invoicePrefix: 'PINV', zeroPadding: 5 },
    });
    assert.equal(numUpd.status, 200);
    const nextInv = await srv.db.withCompanyDb(1, tx =>
      generateNextDocNumber(tx, 1, 'invoices', 'invoice_number', 'INV')
    );
    assert.ok(
      nextInv.startsWith('PINV-'),
      `Expected PINV- prefix from documentNumbering consumer, got ${nextInv}`
    );

    const whCreate = await admin.request('POST', '/api/settings/warehouses', {
      body: {
        code: 'BLT-PRESS',
        name: 'Blantyre Press Annex',
        siteCode: 'BLT',
        locationType: 'press_floor',
        isDefault: true,
      },
    });
    assert.equal(whCreate.status, 201);
    const defaultLoc = await srv.db.withCompanyDb(1, tx => getConfiguredDefaultLocation(tx, 1));
    assert.equal(defaultLoc, 'BLT-PRESS');
    console.log('  [PASS] Runtime consumers read OCR, wastage, doc prefixes, and default warehouse');

    // 8. POS checkout consumers obey Master Settings salesPos.allowSplitPayments & transactionPolicies.allowCreditSales
    const disSplit = await admin.request('PUT', '/api/settings/sections/salesPos', {
      body: { allowSplitPayments: false },
    });
    assert.equal(disSplit.status, 200);

    const splitTry = await admin.request('POST', '/api/pos/checkout', {
      body: {
        tenderMode: 'split',
        items: [{ itemType: 'stationery', description: 'A4 Rim', qty: 1, unitPrice: 100 }],
        tenders: [
          { method: 'cash', amount: 50 },
          { method: 'card', amount: 50 },
        ],
      },
    });
    assert.equal(splitTry.status, 403);
    assert.equal(splitTry.json.code, 'SPLIT_TENDER_DISABLED');

    const disCredit = await admin.request('PUT', '/api/settings/sections/transactionPolicies', {
      body: { allowCreditSales: false },
    });
    assert.equal(disCredit.status, 200);

    const creditTry = await admin.request('POST', '/api/pos/checkout', {
      body: {
        tenderMode: 'on_account',
        items: [{ itemType: 'stationery', description: 'A4 Rim', qty: 1, unitPrice: 100 }],
        tenders: [],
      },
    });
    assert.equal(creditTry.status, 403);
    assert.equal(creditTry.json.code, 'TENDER_MODE_DISABLED');
    console.log('  [PASS] POS checkout enforces allowSplitPayments=false and allowCreditSales=false');

    // 9. Company tenant isolation & Financial Ledger Lock (409 LEDGER_LOCKED_SETTING)
    // Post a balanced journal entry so Company 1 has posted ledger activity
    const accountsRes = await srv.db.pg.query<any>(
      `SELECT id FROM accounts WHERE company_id = 1 ORDER BY id ASC LIMIT 2`
    );
    const a1 = Number(accountsRes.rows[0].id);
    const a2 = Number(accountsRes.rows[1].id);
    const jeRes = await admin.request('POST', '/api/journals', {
      body: {
        txnDate: new Date().toISOString().slice(0, 10),
        description: 'Stage 2 ledger lock verification entry',
        memo: 'Stage 2 ledger lock verification entry',
        lines: [
          { accountId: a1, debit: '100.00', credit: '0' },
          { accountId: a2, debit: '0', credit: '100.00' },
        ],
      },
    });
    assert.ok([200, 201].includes(jeRes.status), `Expected journal creation 200/201, got ${jeRes.status}`);

    const fxLockTry = await admin.request('PUT', '/api/settings/sections/currencies', {
      body: { baseCurrency: 'USD' },
    });
    assert.equal(fxLockTry.status, 409);
    assert.equal(fxLockTry.json.code, 'LEDGER_LOCKED_SETTING');

    // Cross-company isolation: create Company 2 and verify Company 1 data cannot leak
    const comp2 = await srv.db.pg.query<any>(
      `INSERT INTO companies (slug, name, legal_name, currency_symbol, base_currency)
       VALUES ('comp2-stage2', 'Company Two Press', 'Company Two Press Ltd', '$', 'USD')
       RETURNING id`
    );
    const comp2Id = Number(comp2.rows[0].id);
    const crossRead = await admin.request('GET', `/api/settings?companyId=${comp2Id}`);
    assert.equal(crossRead.status, 403, 'Cross-company query parameter must be rejected with 403');
    console.log('  [PASS] Ledger-locked currency protection (409) & cross-company isolation (403) verified');

    console.log('\n✅ All Stage 2 Master Settings tests passed!');
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
