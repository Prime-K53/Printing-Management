import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerDatabase } from '../src/server/db.ts';
import { AccountingError, ActorContext } from '../src/server/services/accountingEngine.ts';
import { createCustomer, createInvoiceOrSalesReceipt } from '../src/server/services/salesService.ts';

const cfg = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  supabaseServiceRoleKey: '',
  jwtSecret: 'test-secret-key-for-testing-only',
  isProduction: false,
  nodeEnv: 'test',
};

test('customer creation and raw material invoice rejection', async () => {
  const db = await createServerDatabase(cfg as any, { inMemory: true, seedDemo: true });
  try {
    const users = await db.withSystemDb(async (tx: any) => {
      const r = await tx.query(
        `SELECT u.id, u.username, m.company_id
           FROM users u
           JOIN company_memberships m ON m.user_id = u.id
          WHERE u.is_active = TRUE
          ORDER BY u.id ASC`
      );
      return r.rows;
    });

    assert.ok(users.length > 0, 'Expected at least one seeded active user');
    const admin = users.find((u: any) => String(u.username).toLowerCase() === 'admin') || users[0];
    const companyId = Number(admin.company_id);
    const actor: ActorContext = {
      userId: Number(admin.id),
      username: String(admin.username),
      role: 'Administrator',
    };

    const cust = await db.withCompanyDb(companyId, tx =>
      createCustomer(tx, companyId, actor, {
        name: 'Test Customer',
        companyName: 'Test Co',
        creditLimit: 10000,
      })
    );
    assert.ok(cust.id > 0, 'Expected created customer id');
    assert.equal(cust.customerStatus, 'active');

    const rawMat = await db.withCompanyDb(companyId, async tx => {
      const rows = await tx.query(
        `SELECT id, name, item_type FROM inventory_items WHERE company_id = $1 AND item_type = 'raw_material' LIMIT 1`,
        [companyId]
      );
      return rows.rows[0] as { id: number; name: string; item_type: string } | undefined;
    });
    assert.ok(rawMat && rawMat.id > 0, 'Expected seeded raw_material item');

    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          createInvoiceOrSalesReceipt(tx, companyId, actor, {
            customerId: cust.id,
            lines: [
              {
                itemId: rawMat.id,
                description: 'Raw Paper Sale Attempt',
                quantity: 2,
                rate: 200,
                taxable: false,
              },
            ],
          })
        ),
      (err: unknown) => {
        assert.ok(err instanceof AccountingError, 'Expected AccountingError for raw_material sale');
        assert.ok(err.statusCode >= 400 && err.statusCode < 500, 'Expected 4xx client rejection');
        return true;
      }
    );
  } finally {
    await db.close();
  }
});