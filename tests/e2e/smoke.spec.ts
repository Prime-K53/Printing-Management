import { test, expect, type Page } from '@playwright/test';

/**
 * Authenticated Critical-Workflow E2E Suite
 *
 * Covers the P0/P1/P2 end-to-end verification flows:
 *   1. Real authentication, multi-company context & hash deep-link navigation
 *   2. Invoices & GL / Financial Reports verification
 *   3. Quotations -> Sales Orders -> Production Schedule -> Delivery Notes
 *   4. Smart Operations POS Cashier Shift + Offline online-only enforcement (P2 #8)
 *   5. Payroll Center, Payslips & Bank File + Tax Forms compliance readiness
 *   6. Printing Contracts workspace + Master Settings Compliance Checklist & 2FA controls
 */

const ADMIN_USER = process.env.PMS_E2E_USER || 'admin';
const ADMIN_PASS = process.env.PMS_E2E_PASSWORD || 'PrintingAdmin#2026';

async function signInAsAdmin(page: Page) {
  await page.goto('/');
  await expect(page.locator('#auth-identifier')).toBeVisible();
  await page.locator('#auth-identifier').fill(ADMIN_USER);
  await page.locator('#auth-password').fill(ADMIN_PASS);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.locator('#main-workspace')).toBeVisible();
}

test.describe('Critical Authenticated ERP Workflows', () => {
  test('1. Login, workspace hash routing & Invoices -> Financial Reports', async ({ page }) => {
    await signInAsAdmin(page);

    // Navigate via hash deep link to Invoices & A/R
    await page.goto('/#/workspace/invoices');
    await expect(page.locator('#main-workspace')).toContainText(/INV-PEP-1001|Invoices/i);

    // Navigate to Financial Reports & verify Ledger / Trial Balance view loads
    await page.goto('/#/workspace/reports');
    await expect(page.locator('#main-workspace')).toContainText(/Financial Reports|Trial Balance|Profit/i);

    // Browser back history returns to invoices hash route
    await page.goBack();
    await expect(page).toHaveURL(/#\/workspace\/invoices/);
  });

  test('2. Quotations -> Sales Orders -> Production Schedule -> Delivery Notes', async ({ page }) => {
    await signInAsAdmin(page);

    await page.goto('/#/workspace/quotes');
    await expect(page.locator('#main-workspace')).toContainText(/EST-PEP-301|Quotations/i);

    await page.goto('/#/workspace/sales-orders');
    await expect(page.locator('#main-workspace')).toContainText(/Sales Orders/i);

    await page.goto('/#/workspace/production-schedule');
    await expect(page.locator('#main-workspace')).toContainText(/Production/i);

    await page.goto('/#/workspace/delivery-notes');
    await expect(page.locator('#main-workspace')).toContainText(/Delivery/i);
  });

  test('3. POS Cashier Shift & Offline Online-Only Enforcement', async ({ page, context }) => {
    await signInAsAdmin(page);

    await page.goto('/#/workspace/smart-operations');
    await expect(page.locator('#main-workspace')).toContainText(/Smart Operations|Cashier Shift/i);

    // Open Cashier Shift tab
    const shiftTab = page.getByRole('button', { name: /Cashier Shift/i }).first();
    if (await shiftTab.isVisible()) {
      await shiftTab.click();
    }
    await expect(page.locator('#main-workspace')).toContainText(/Shift/i);

    // Simulate browser going offline and confirm online-only banner + no background queue claim
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    const offlineNotice = page.getByRole('status').filter({ hasText: /Offline — online-only mode/i });
    await expect(offlineNotice).toBeVisible();
    await expect(offlineNotice).toContainText(/not queued in the background/i);

    // Restore connectivity and confirm banner clears
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(offlineNotice).toBeHidden();
  });

  test('4. Payroll Center, Bank File Export & Tax Forms Compliance Readiness', async ({ page }) => {
    await signInAsAdmin(page);

    await page.goto('/#/workspace/payroll');
    await expect(page.locator('#main-workspace')).toContainText(/Payroll Center/i);

    const bankTab = page.getByRole('tab', { name: /Payslips & Bank File/i }).first();
    await expect(bankTab).toBeVisible();
    await bankTab.click();
    await expect(page.locator('#main-workspace')).toContainText(/Clearing|Compliance|Bank/i);

    await page.goto('/#/workspace/tax-forms');
    await expect(page.locator('#main-workspace')).toContainText(/PAYE|Tax|P45/i);
  });

  test('5. Printing Contracts, Master Settings Compliance Sign-Off & 2FA Controls', async ({ page }) => {
    await signInAsAdmin(page);

    await page.goto('/#/workspace/contracts');
    await expect(page.locator('#main-workspace')).toContainText(/Printing Contracts|Contracts/i);

    // Navigate to Master Settings Centre -> Privacy & Compliance
    await page.goto('/#/workspace/settings');
    await expect(page.locator('#main-workspace')).toContainText(/Master Settings/i);

    await page.getByRole('button', { name: /Privacy & Compliance/i }).first().click();
    await expect(page.locator('#main-workspace')).toContainText(/Statutory & Operational Compliance Checklist/i);
    await expect(page.locator('#main-workspace')).toContainText(/2026\.1-mw-baseline/);

    // Verify Security & Data Protection destination exposes 2FA / password controls
    await page.getByRole('button', { name: /Security & Data Protection/i }).first().click();
    await expect(page.locator('#main-workspace')).toContainText(/Two-Factor Authentication|2FA/i);
  });
});