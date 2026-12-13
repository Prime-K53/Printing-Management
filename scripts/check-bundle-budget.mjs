import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST_ASSETS = path.resolve(process.cwd(), 'dist', 'assets');

// Budgets (KB) — calibrated for fast unauthenticated & authenticated first paint.
const BUDGETS = {
  entryMaxGzipKb: 180,
  authShellMaxGzipKb: 300, // entry + AuthenticatedShell + AccountingContext + initial HomeWorkflowView
};

if (!fs.existsSync(DIST_ASSETS)) {
  console.error('Missing dist/assets. Run `npm run build` first.');
  process.exit(1);
}

const files = fs.readdirSync(DIST_ASSETS).filter(f => f.endsWith('.js'));
const stats = files.map(file => {
  const buf = fs.readFileSync(path.join(DIST_ASSETS, file));
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  return {
    file,
    rawKb: +(buf.length / 1024).toFixed(2),
    gzipKb: +(gzipBytes / 1024).toFixed(2),
  };
});

const findChunk = (prefix) => stats.find(s => s.file.startsWith(prefix));
const entry = findChunk('index-');
const authShell = findChunk('AuthenticatedShell-');
const accountingCtx = findChunk('AccountingContext-');
const homeView = findChunk('HomeWorkflowView-');

if (!entry) {
  console.error('Could not locate entry chunk index-*.js in dist/assets');
  process.exit(1);
}

const initialAuthGzipKb = +(
  entry.gzipKb +
  (authShell?.gzipKb ?? 0) +
  (accountingCtx?.gzipKb ?? 0) +
  (homeView?.gzipKb ?? 0)
).toFixed(2);

console.log('=== JavaScript Bundle Budget Report ===');
console.log(`Entry chunk (${entry.file}): ${entry.rawKb} KB raw / ${entry.gzipKb} KB gzip (budget <= ${BUDGETS.entryMaxGzipKb} KB gzip)`);
if (authShell) console.log(`AuthenticatedShell (${authShell.file}): ${authShell.rawKb} KB raw / ${authShell.gzipKb} KB gzip`);
if (accountingCtx) console.log(`AccountingContext (${accountingCtx.file}): ${accountingCtx.rawKb} KB raw / ${accountingCtx.gzipKb} KB gzip`);
if (homeView) console.log(`HomeWorkflowView (${homeView.file}): ${homeView.rawKb} KB raw / ${homeView.gzipKb} KB gzip`);
console.log(`Initial authenticated route total: ${initialAuthGzipKb} KB gzip (budget <= ${BUDGETS.authShellMaxGzipKb} KB gzip)`);

let failed = false;
if (entry.gzipKb > BUDGETS.entryMaxGzipKb) {
  console.error(`FAIL: Entry gzip ${entry.gzipKb} KB exceeds budget ${BUDGETS.entryMaxGzipKb} KB`);
  failed = true;
}
if (initialAuthGzipKb > BUDGETS.authShellMaxGzipKb) {
  console.error(`FAIL: Initial authenticated route gzip ${initialAuthGzipKb} KB exceeds budget ${BUDGETS.authShellMaxGzipKb} KB`);
  failed = true;
}
if (failed) process.exit(1);
console.log('PASS: All bundle size budgets satisfied.');
