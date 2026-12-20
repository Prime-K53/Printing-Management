import { chromium } from '@playwright/test';

const BASE = 'http://localhost:3000';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
});
const page = await browser.newPage({ viewport: { width: 1470, height: 1000 } });

const failures = [];
page.on('response', async res => {
  if (res.status() >= 400) {
    let body = '';
    try { body = (await res.text()).slice(0, 300); } catch {}
    failures.push(`${res.status()} ${res.request().method()} ${res.url()} :: ${body}`);
  }
});
page.on('console', msg => {
  if (msg.type() === 'error') console.log('CONSOLE', msg.text().slice(0, 300));
});

await page.goto(BASE + '/');
await page.locator('#auth-identifier').fill('admin');
await page.locator('#auth-password').fill('PrintingAdmin#2026');
await page.getByRole('button', { name: 'Sign In', exact: true }).click();
await page.locator('#main-workspace').waitFor({ state: 'visible', timeout: 30000 });
await page.goto(BASE + '/#/workspace/finance-controls');
await page.getByText('Finance Controls & Reporting').waitFor({ state: 'visible', timeout: 60000 });
await sleep(3000);

async function bannerText() {
  return page.evaluate(() => {
    const el = [...document.querySelectorAll('div')].find(d =>
      d.className?.includes?.('border-rose-200') && d.textContent?.trim()
    );
    return el ? el.textContent.trim().slice(0, 300) : '(no banner)';
  });
}

const tabLabels = ['Approvals', 'Period Close', 'Operational Reports', 'Scheduled Reports', 'Alerts', 'Expense Claims', 'Accounting Controls', 'SIG & Recovery'];
console.log('initial banner:', await bannerText());

for (const label of tabLabels) {
  const before = failures.length;
  const tab = page.getByRole('tab', { name: new RegExp(label, 'i') }).first();
  if ((await tab.count()) === 0) {
    console.log(`TAB ${label}: not found`);
    continue;
  }
  await tab.click().catch(() => {});
  await sleep(3500);
  console.log(`TAB ${label}: banner="${await bannerText()}" newFailures=${failures.length - before}`);
  for (const f of failures.slice(before)) console.log('  FAIL', f);
}

await page.screenshot({ path: 'C:/Users/Rhonald Chiwatu/AppData/Local/Temp/opencode/finance-controls.png' });
await browser.close();
console.log('ALL FAILURES:\n' + failures.join('\n'));
