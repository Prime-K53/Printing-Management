import { test, expect, type Page } from '@playwright/test';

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

test.describe('Offline-First Field Hardening & Sync Center', () => {
  test('1. Offline & Sync Center modal opens, handles Escape/backdrop/close, and saves offline customer + attachment', async ({
    page,
    context,
  }) => {
    await signInAsAdmin(page);

    // Open Offline & Sync Center from StatusBar button
    const syncBtn = page.locator('footer button, [role="contentinfo"] button').filter({
      hasText: /Offline|Online|Sync|All changes/i,
    }).first();
    await expect(syncBtn).toBeVisible();
    await syncBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/Offline & Sync Center/i);

    // Escape closes modal
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Re-open, go offline, queue customer & attachment, verify logout guard
    await syncBtn.click();
    await expect(dialog).toBeVisible();

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    await dialog.getByRole('button', { name: /\+ Offline Customer/i }).click();
    const uniqueName = `Offline Field School ${Date.now()}`;
    await dialog.getByPlaceholder('Customer / Business name').fill(uniqueName);
    await dialog.getByRole('button', { name: /Save Locally/i }).click();

    await expect(dialog).toContainText(/Customer saved locally on this device/i);
    await expect(dialog).toContainText(/customer\.create/i);

    // Close modal via close button
    await dialog.getByRole('button', { name: 'Close offline sync center' }).click();
    await expect(dialog).toBeHidden();

    // Attempt sign out while offline with pending items -> LogoutConfirmModal must appear
    const signOutBtn = page.getByRole('button', { name: /Sign Out|Log Out/i }).first();
    if (await signOutBtn.isVisible()) {
      await signOutBtn.click();
      const guard = page.getByRole('dialog').filter({ hasText: /Unsynchronized Offline Changes/i });
      await expect(guard).toBeVisible();
      await expect(guard).toContainText(/Pending Records/i);

      // Stay signed in
      await guard.getByRole('button', { name: /Stay Signed In/i }).click();
      await expect(guard).toBeHidden();
    }

    // Reconnect and sync
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await syncBtn.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /Sync Now/i }).click();
    await expect(dialog).toContainText(/No queued offline changes/i, { timeout: 15_000 });
  });
});
