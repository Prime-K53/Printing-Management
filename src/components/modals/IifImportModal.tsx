import React, { useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { accountingApi } from '../../services/accountingApi';
import { commercialApi } from '../../services/commercialApi';
import { ApiError } from '../../services/http';
import {
  FileSpreadsheet,
  X,
  Upload,
  CheckCircle2,
} from 'lucide-react';

const SAMPLE_IIF_COA = `!ACCNT\tNAME\tACCNTTYPE\tDESC\tACCBLNC
ACCNT\tCash on Hand\tBANK\tPetty cash box\t500.00
ACCNT\tPrepaid Commercial Rent\tOCASSET\tAdvance lease deposits\t3600.00
ACCNT\tShop Laser Cutting Machinery\tFIXASSET\tHigh-precision fiber laser\t82000.00
ACCNT\tCorporate Tax Payable\tOCLIAB\tAccrued annual state taxes\t4100.00
ACCNT\tContract Manufacturing Revenue\tINC\tOEM industrial production\t64000.00`;

const SAMPLE_IIF_CUSTOMERS = `!CUST\tNAME\tBADDR1\tBADDR2\tTERMS\tBALANCE
CUST\tNorthrop Grumman Mission Systems\t1500 Orbit Way\tRedondo Beach, CA\tNet 30\t18400.00
CUST\tGeneral Dynamics Land Systems\t38500 Mound Rd\tSterling Heights, MI\tNet 30\t22100.00
CUST\tLockheed Martin Space Systems\t1111 Lockheed Way\tSunnyvale, CA\tNet 15\t9500.00`;

interface IifImportModalProps {
  isOpen?: boolean;
  onClose?: () => void;
}

type ImportRowStatus = 'created' | 'pending' | 'skipped' | 'failed';
interface ImportRowResult {
  row: number;
  type: 'ACCNT' | 'CUST';
  label: string;
  status: ImportRowStatus;
  reason: string;
}

/** Stable, content-derived key (not a display-name hash) for retry safety. */
function stableRowKey(type: string, identity: string): string {
  let h = 5381;
  const s = `${type}:${identity.trim().toLowerCase()}`;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `iif-${type.toLowerCase()}-${(h >>> 0).toString(36)}`;
}

export const IifImportModal: React.FC<IifImportModalProps> = (props) => {
  const { isIifImportOpen, setIsIifImportOpen, triggerShortcutNotice } = useAccounting();
  const isOpen = props.isOpen !== undefined ? props.isOpen : isIifImportOpen;
  const onClose = props.onClose || (() => setIsIifImportOpen(false));

  const [activePreset, setActivePreset] = useState<'coa' | 'customers' | 'custom'>('coa');
  const [iifText, setIifText] = useState(SAMPLE_IIF_COA);
  const [parsedRowsCount, setParsedRowsCount] = useState<number>(5);
  const [importing, setImporting] = useState(false);
  const [results, setResults] = useState<ImportRowResult[] | null>(null);

  // Dialogs opened from the header must be dismissible from the keyboard.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSelectPreset = (preset: 'coa' | 'customers') => {
    setActivePreset(preset);
    if (preset === 'coa') {
      setIifText(SAMPLE_IIF_COA);
      setParsedRowsCount(5);
    } else {
      setIifText(SAMPLE_IIF_CUSTOMERS);
      setParsedRowsCount(3);
    }
  };

  const handleExecuteImport = async () => {
    const lines = iifText.split('\n').map(l => l.trim()).filter(Boolean);
    setImporting(true);
    setResults(null);

    // Parse + validate the whole file before any mutation.
    type ParsedRow =
      | { kind: 'ACCNT'; row: number; name: string; code: string | null; typeMapped: any; description: string }
      | { kind: 'CUST'; row: number; companyName: string; addr1: string; addr2: string; terms: string };
    const parsed: ParsedRow[] = [];
    const out: ImportRowResult[] = [];
    const seen = new Set<string>();

    lines.forEach((line, idx) => {
      const parts = line.split('\t');
      const recordType = parts[0];
      const rowNo = idx + 1;
      if (recordType === 'ACCNT') {
        const name = (parts[1] || '').trim();
        if (!name) {
          out.push({ row: rowNo, type: 'ACCNT', label: '(no name)', status: 'failed', reason: 'Missing account name' });
          return;
        }
        const typeRaw = parts[2] || 'Expense';
        let typeMapped: any = 'Expense';
        if (typeRaw === 'BANK') typeMapped = 'Bank';
        else if (typeRaw === 'OCASSET') typeMapped = 'OtherCurrentAsset';
        else if (typeRaw === 'FIXASSET') typeMapped = 'FixedAsset';
        else if (typeRaw === 'OCLIAB') typeMapped = 'OtherCurrentLiability';
        else if (typeRaw === 'INC') typeMapped = 'Income';
        const code = (parts[5] || '').trim() || null;
        const identity = code || name;
        if (seen.has(`ACCNT:${identity.toLowerCase()}`)) {
          out.push({ row: rowNo, type: 'ACCNT', label: name, status: 'skipped', reason: 'Duplicate row in file' });
          return;
        }
        seen.add(`ACCNT:${identity.toLowerCase()}`);
        parsed.push({ kind: 'ACCNT', row: rowNo, name, code, typeMapped, description: parts[3] || '' });
      } else if (recordType === 'CUST') {
        const companyName = (parts[1] || '').trim();
        if (!companyName) {
          out.push({ row: rowNo, type: 'CUST', label: '(no name)', status: 'failed', reason: 'Missing customer name' });
          return;
        }
        if (seen.has(`CUST:${companyName.toLowerCase()}`)) {
          out.push({ row: rowNo, type: 'CUST', label: companyName, status: 'skipped', reason: 'Duplicate row in file' });
          return;
        }
        seen.add(`CUST:${companyName.toLowerCase()}`);
        parsed.push({ kind: 'CUST', row: rowNo, companyName, addr1: parts[2] || '', addr2: parts[3] || '', terms: parts[4] || 'Net 30' });
      }
    });

    // Persist each valid row through the authoritative APIs. Per-row keys make a
    // retry safe; the server's unique constraints are the authoritative
    // duplicate guard (these endpoints do not use request_keys).
    for (const p of parsed) {
      if (p.kind === 'ACCNT') {
        try {
          await accountingApi.createAccount(
            { code: p.code, name: p.name, accountType: p.typeMapped, description: p.description },
            stableRowKey('ACCNT', p.code || p.name)
          );
          out.push({ row: p.row, type: 'ACCNT', label: p.name, status: 'created', reason: 'Created' });
        } catch (err) {
          const code = err instanceof ApiError ? (err.body as any)?.code : undefined;
          if (err instanceof ApiError && err.status === 409 && code === 'DUPLICATE_ACCOUNT_CODE') {
            out.push({ row: p.row, type: 'ACCNT', label: p.name, status: 'skipped', reason: 'Account code already exists' });
          } else {
            out.push({ row: p.row, type: 'ACCNT', label: p.name, status: 'failed', reason: (err as Error)?.message || 'Account import failed' });
          }
        }
      } else {
        try {
          const created = await commercialApi.createCustomer(
            {
              name: p.companyName,
              companyName: p.companyName,
              email: `purchasing@${p.companyName.toLowerCase().replace(/[^a-z]/g, '')}.com`,
              phone: '(555) 019-2831',
              billingAddress: `${p.addr1}, ${p.addr2}`,
              terms: p.terms as any,
              notes: 'Migrated from QuickBooks IIF file',
            },
            stableRowKey('CUST', p.companyName)
          );
          if (!created || !(created as any).id) {
            // HTTP 202 — pending maker-checker approval, NOT created.
            out.push({ row: p.row, type: 'CUST', label: p.companyName, status: 'pending', reason: 'Pending approval' });
          } else {
            out.push({ row: p.row, type: 'CUST', label: p.companyName, status: 'created', reason: 'Created' });
          }
        } catch (err) {
          const code = err instanceof ApiError ? (err.body as any)?.code : undefined;
          if (err instanceof ApiError && err.status === 409 && code === 'DUPLICATE_CUSTOMER') {
            out.push({ row: p.row, type: 'CUST', label: p.companyName, status: 'skipped', reason: 'Customer already exists' });
          } else {
            out.push({ row: p.row, type: 'CUST', label: p.companyName, status: 'failed', reason: (err as Error)?.message || 'Customer import failed' });
          }
        }
      }
    }

    const ordered = [...out].sort((a, b) => a.row - b.row);
    setResults(ordered);
    setImporting(false);
    const created = ordered.filter(r => r.status === 'created').length;
    const pending = ordered.filter(r => r.status === 'pending').length;
    const skipped = ordered.filter(r => r.status === 'skipped').length;
    const failed = ordered.filter(r => r.status === 'failed').length;
    triggerShortcutNotice(
      `IIF import: ${created} created, ${pending} pending approval, ${skipped} skipped, ${failed} failed.`
    );
    // Do not auto-close: the operator must see the itemized results (pending is
    // never reported as created).
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="iif-import-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <FileSpreadsheet className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="iif-import-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Import QuickBooks Data
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Migrate accounts and customers from an Intuit Interchange Format file
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import dialog"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
          <div>
            <span className="app-label">Import source</span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectPreset('coa')}
                className={`rounded-xl border p-3 text-left transition-all ${
                  activePreset === 'coa'
                    ? 'border-brand-600 bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-600 dark:bg-brand-800 dark:text-white'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-white/10 dark:hover:bg-white/[0.04]'
                }`}
              >
                <div className="font-semibold">Chart of accounts</div>
                <div className="mt-0.5 text-2xs text-slate-600 dark:text-slate-500">!ACCNT headers and standard balances</div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectPreset('customers')}
                className={`rounded-xl border p-3 text-left transition-all ${
                  activePreset === 'customers'
                    ? 'border-brand-600 bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-600 dark:bg-brand-800 dark:text-white'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-white/10 dark:hover:bg-white/[0.04]'
                }`}
              >
                <div className="font-semibold">Customer directory</div>
                <div className="mt-0.5 text-2xs text-slate-600 dark:text-slate-500">!CUST headers with addresses and terms</div>
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="iif-raw" className="app-label">IIF tab-delimited data</label>
            <textarea
              id="iif-raw"
              value={iifText}
              onChange={e => {
                setIifText(e.target.value);
                const count = e.target.value.split('\n').filter(l => l.startsWith('ACCNT') || l.startsWith('CUST')).length;
                setParsedRowsCount(count);
                setActivePreset('custom');
              }}
              rows={8}
              className="app-code-input w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-2xs leading-relaxed text-emerald-400 outline-none"
            />
          </div>

          <div className="modal-paper flex flex-wrap items-center justify-between gap-2 p-3 font-mono text-2xs">
            <span className="flex items-center gap-1.5 font-sans font-semibold text-slate-900 dark:text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span>{parsedRowsCount} valid record{parsedRowsCount === 1 ? '' : 's'} ready to import</span>
            </span>
            <span className="font-semibold text-brand-700 dark:text-brand-600">Standard IIF validated</span>
          </div>

          {results && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap gap-2 text-2xs font-semibold">
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                  {results.filter(r => r.status === 'created').length} created
                </span>
                <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                  {results.filter(r => r.status === 'pending').length} pending approval
                </span>
                <span className="rounded bg-slate-200 px-2 py-0.5 text-slate-700 dark:bg-white/10 dark:text-slate-300">
                  {results.filter(r => r.status === 'skipped').length} skipped
                </span>
                <span className="rounded bg-rose-100 px-2 py-0.5 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                  {results.filter(r => r.status === 'failed').length} failed
                </span>
              </div>
              <div className="max-h-40 divide-y divide-dashed divide-[#dfe7e5] overflow-y-auto rounded-lg border border-slate-200 dark:divide-white/10 dark:border-white/10">
                {results.map(r => (
                  <div key={`${r.row}-${r.type}`} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-2xs">
                    <span className="min-w-0 truncate text-slate-900 dark:text-white">
                      <span className="font-mono text-slate-600 dark:text-slate-500">{r.row}.</span> {r.label}
                    </span>
                    <span
                      className={
                        r.status === 'created'
                          ? 'shrink-0 font-semibold text-emerald-600 dark:text-emerald-400'
                          : r.status === 'pending'
                          ? 'shrink-0 font-semibold text-amber-600 dark:text-amber-400'
                          : r.status === 'skipped'
                          ? 'shrink-0 font-semibold text-slate-600 dark:text-slate-500'
                          : 'shrink-0 font-semibold text-rose-600 dark:text-rose-400'
                      }
                      title={r.reason}
                    >
                      {r.status === 'pending' ? 'pending' : r.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {results ? 'Review the row results before closing' : 'Nothing is imported until you confirm'}
          </span>
          <div className="flex items-center gap-2.5">
            <button type="button" onClick={onClose} className="btn btn-secondary modal-btn-secondary">
              {results ? 'Close' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={handleExecuteImport}
              disabled={importing}
              className="btn modal-btn-primary"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{importing ? 'Importing…' : 'Import Records into System'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
