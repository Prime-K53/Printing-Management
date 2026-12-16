import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import {
  excelApi,
  type ExcelDuplicateMode,
  type ExcelImportResult,
  type ExcelMasterEntity,
  type ExcelPreviewResult,
  type ExcelPreviewRow,
} from '../../services/excelApi';
import {
  Button,
  InlineAlert,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  StatusBadge,
  type Tone,
} from '../common/ui';

export interface ExcelImportModalProps {
  open: boolean;
  onClose: () => void;
  entity: ExcelMasterEntity;
  onImported?: () => void | Promise<void>;
}

const ENTITY_META: Record<
  ExcelMasterEntity,
  {
    singular: string;
    plural: string;
    identifierLabel: string;
    matchHint: string;
    notes: string;
    supportsUpdate: boolean;
  }
> = {
  customers: {
    singular: 'Customer',
    plural: 'Customers',
    identifierLabel: 'Code / Email',
    matchHint: 'Matched by Customer Code, Email, Phone, or Name.',
    notes: 'Balances are read-only and never overwritten during import.',
    supportsUpdate: true,
  },
  vendors: {
    singular: 'Vendor',
    plural: 'Vendors',
    identifierLabel: 'Code / Email',
    matchHint: 'Matched by Vendor Code, Email, Phone, or Name.',
    notes: 'A/P balances are read-only and never overwritten during import.',
    supportsUpdate: true,
  },
  inventory: {
    singular: 'Inventory Item',
    plural: 'Inventory Items',
    identifierLabel: 'SKU',
    matchHint: 'Matched by SKU.',
    notes:
      'Opening stock applies only to newly created Raw Material or Stationery items. Existing stock quantities are left untouched.',
    supportsUpdate: true,
  },
  accounts: {
    singular: 'Account',
    plural: 'Accounts',
    identifierLabel: 'Code',
    matchHint: 'Matched by Account Code or Account Name.',
    notes: 'Ledger balances remain governed by posted journal entries and are never overwritten.',
    supportsUpdate: true,
  },
  journals: {
    singular: 'Journal Entry',
    plural: 'Journal Entries',
    identifierLabel: 'Reference / JV #',
    matchHint: 'Grouped by Reference; existing journals are skipped.',
    notes: 'Every journal must balance (Total Debits = Total Credits) with at least 2 lines.',
    supportsUpdate: false,
  },
  exams: {
    singular: 'Exam Batch',
    plural: 'Exam Batches',
    identifierLabel: 'Class',
    matchHint: 'Grouped by School + Assessment + Class; existing batches are skipped.',
    notes: 'Creates class assessment batches with all subject press jobs inside savepoints.',
    supportsUpdate: false,
  },
};

type RowFilter = 'all' | 'create' | 'update' | 'skip' | 'error';

const ACTION_BADGE_TONE: Record<ExcelPreviewRow['action'], Tone> = {
  create: 'success',
  update: 'info',
  skip: 'neutral',
  error: 'danger',
};

const ACTION_LABEL: Record<ExcelPreviewRow['action'], string> = {
  create: 'Create',
  update: 'Update',
  skip: 'Skip',
  error: 'Error',
};

export const ExcelImportModal: React.FC<ExcelImportModalProps> = ({
  open,
  onClose,
  entity,
  onImported,
}) => {
  const meta = ENTITY_META[entity];
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<ExcelDuplicateMode>('skip');
  const [dragActive, setDragActive] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [templateLoading, setTemplateLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<ExcelPreviewResult | null>(null);
  const [result, setResult] = useState<ExcelImportResult | null>(null);
  const [rowFilter, setRowFilter] = useState<RowFilter>('all');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const resetState = useCallback(() => {
    setFile(null);
    setDuplicateMode('skip');
    setDragActive(false);
    setPreviewLoading(false);
    setImporting(false);
    setPreview(null);
    setResult(null);
    setRowFilter('all');
    setErrorMsg(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  useEffect(() => {
    if (!open) {
      resetState();
    }
  }, [open, resetState]);

  const runPreview = useCallback(
    async (targetFile: File, mode: ExcelDuplicateMode) => {
      setErrorMsg(null);
      setResult(null);
      setPreviewLoading(true);
      try {
        const res = await excelApi.previewImport(entity, targetFile, mode);
        setPreview(res);
        setRowFilter('all');
      } catch (err) {
        setPreview(null);
        setErrorMsg(err instanceof Error ? err.message : 'Failed to preview Excel workbook.');
      } finally {
        setPreviewLoading(false);
      }
    },
    [entity]
  );

  const handleSelectFile = useCallback(
    (selected: File | null | undefined) => {
      if (!selected) return;
      const lower = selected.name.toLowerCase();
      if (!lower.endsWith('.xlsx')) {
        setErrorMsg('Please select a valid .xlsx Excel workbook.');
        return;
      }
      if (selected.size > 4 * 1024 * 1024) {
        setErrorMsg('Excel file exceeds the 4 MB upload limit.');
        return;
      }
      setFile(selected);
      void runPreview(selected, duplicateMode);
    },
    [duplicateMode, runPreview]
  );

  const handleModeChange = (mode: ExcelDuplicateMode) => {
    if (mode === duplicateMode) return;
    setDuplicateMode(mode);
    if (file && !result) {
      void runPreview(file, mode);
    }
  };

  const handleDownloadTemplate = async () => {
    setErrorMsg(null);
    setTemplateLoading(true);
    try {
      await excelApi.downloadTemplate(entity);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not download Excel template.');
    } finally {
      setTemplateLoading(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!file || !preview || importing) return;
    setErrorMsg(null);
    setImporting(true);
    try {
      const importRes = await excelApi.runImport(entity, file, duplicateMode);
      setResult(importRes);
      if (onImported) {
        await onImported();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Excel import failed.');
    } finally {
      setImporting(false);
    }
  };

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (rowFilter === 'all') return preview.rows;
    return preview.rows.filter(r => r.action === rowFilter);
  }, [preview, rowFilter]);

  const actionableCount = preview ? preview.createCount + preview.updateCount : 0;

  if (!open) return null;

  return (
    <ModalShell open={open} onClose={importing ? () => {} : onClose} size="3xl">
      <ModalHeader
        title={`Import ${meta.plural} from Excel`}
        subtitle={`Upload an .xlsx workbook to preview and import ${meta.plural.toLowerCase()}. Max 4 MB / 2,000 rows.`}
        icon={<FileSpreadsheet className="h-4 w-4" />}
        onClose={importing ? () => {} : onClose}
      />

      <ModalBody className="space-y-4">
        {/* Top bar: Template download + Duplicate handling toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3.5 py-2.5">
          <div className="flex flex-col gap-0.5 text-xs text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              Need the right columns?
            </span>
            <span>Download the formatted template with a sample row and instructions sheet.</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleDownloadTemplate}
            disabled={templateLoading || importing}
          >
            {templateLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Download Template (.xlsx)
          </Button>
        </div>

        {/* Completed summary state */}
        {result ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex items-start gap-3">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Import complete for {meta.plural}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Processed {result.totalRows} row{result.totalRows === 1 ? '' : 's'} from{' '}
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    {file?.name || 'workbook.xlsx'}
                  </span>
                  . Each row was committed inside its own savepoint so invalid rows never aborted valid ones.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-white dark:bg-slate-900 px-3 py-2.5">
                <div className="text-2xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  Created
                </div>
                <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {result.created}
                </div>
              </div>
              <div className="rounded-lg border border-blue-200 dark:border-blue-900/50 bg-white dark:bg-slate-900 px-3 py-2.5">
                <div className="text-2xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                  Updated
                </div>
                <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {result.updated}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2.5">
                <div className="text-2xs font-semibold uppercase tracking-wider text-slate-500">
                  Skipped
                </div>
                <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {result.skipped}
                </div>
              </div>
              <div className="rounded-lg border border-rose-200 dark:border-rose-900/50 bg-white dark:bg-slate-900 px-3 py-2.5">
                <div className="text-2xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                  Failed
                </div>
                <div className="mt-0.5 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {result.failed}
                </div>
              </div>
            </div>

            {result.errors.length > 0 && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 overflow-hidden">
                <div className="bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5" />
                  Row errors ({result.errors.length})
                </div>
                <div className="max-h-56 overflow-y-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th className="w-16 text-left">Row</th>
                        <th className="w-40 text-left">{meta.identifierLabel}</th>
                        <th className="text-left">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.errors.map((err, idx) => (
                        <tr key={`${err.rowNumber}-${idx}`}>
                          <td className="font-mono tabular-nums">{err.rowNumber}</td>
                          <td className="font-mono">{err.identifier || '—'}</td>
                          <td className="text-rose-700 dark:text-rose-300">{err.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Dropzone */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={e => handleSelectFile(e.target.files?.[0])}
            />

            <div
              role="button"
              tabIndex={0}
              onClick={() => !importing && fileInputRef.current?.click()}
              onKeyDown={e => {
                if ((e.key === 'Enter' || e.key === ' ') && !importing) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={e => {
                e.preventDefault();
                if (!importing) setDragActive(true);
              }}
              onDragLeave={e => {
                e.preventDefault();
                setDragActive(false);
              }}
              onDrop={e => {
                e.preventDefault();
                setDragActive(false);
                if (!importing) handleSelectFile(e.dataTransfer.files?.[0]);
              }}
              className={`rounded-xl border-2 border-dashed px-5 py-6 text-center transition-colors cursor-pointer ${
                dragActive
                  ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                  : 'border-slate-300 dark:border-slate-700 hover:border-blue-400 dark:hover:border-blue-500 bg-white dark:bg-slate-900/40'
              }`}
            >
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400">
                {previewLoading ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Upload className="h-5 w-5" />
                )}
              </div>
              {file ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {file.name}
                  </span>
                  <span className="text-slate-500 font-mono tabular-nums">
                    ({(file.size / 1024).toFixed(1)} KB)
                  </span>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      resetState();
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    aria-label="Clear selected file"
                  >
                    <X className="h-3 w-3" />
                    Change
                  </button>
                </div>
              ) : (
                <div className="mt-2.5 space-y-1">
                  <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    Drop an Excel (.xlsx) file here or click to browse
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {meta.matchHint} {meta.notes}
                  </div>
                </div>
              )}
            </div>

            {/* Duplicate mode toggle */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Existing records:
                </span>{' '}
                {meta.matchHint}
              </div>
              {meta.supportsUpdate && (
                <div className="seg" role="group" aria-label="Duplicate handling mode">
                  <button
                    type="button"
                    className={duplicateMode === 'skip' ? 'is-active' : ''}
                    onClick={() => handleModeChange('skip')}
                    disabled={previewLoading || importing}
                  >
                    Skip existing
                  </button>
                  <button
                    type="button"
                    className={duplicateMode === 'update' ? 'is-active' : ''}
                    onClick={() => handleModeChange('update')}
                    disabled={previewLoading || importing}
                  >
                    Update existing
                  </button>
                </div>
              )}
            </div>

            {/* Preview warnings */}
            {preview && preview.warnings.length > 0 && (
              <InlineAlert tone="warning">
                <div className="space-y-0.5 text-xs">
                  {preview.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              </InlineAlert>
            )}

            {/* Preview summary + table */}
            {preview && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {(
                    [
                      { id: 'all', label: 'Total', count: preview.totalRows, cls: 'text-slate-900 dark:text-slate-100' },
                      { id: 'create', label: 'Create', count: preview.createCount, cls: 'text-emerald-700 dark:text-emerald-400' },
                      { id: 'update', label: 'Update', count: preview.updateCount, cls: 'text-blue-700 dark:text-blue-400' },
                      { id: 'skip', label: 'Skip', count: preview.skipCount, cls: 'text-slate-600 dark:text-slate-300' },
                      { id: 'error', label: 'Errors', count: preview.errorCount, cls: 'text-rose-700 dark:text-rose-400' },
                    ] as const
                  ).map(chip => {
                    const active = rowFilter === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => setRowFilter(chip.id)}
                        className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                          active
                            ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/40'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="text-2xs font-semibold uppercase tracking-wider text-slate-500">
                          {chip.label}
                        </div>
                        <div className={`text-base font-bold font-mono tabular-nums ${chip.cls}`}>
                          {chip.count}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="flex items-center justify-between bg-slate-50 dark:bg-slate-900/80 px-3 py-1.5 text-2xs text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <span>
                      Sheet: <strong className="text-slate-700 dark:text-slate-200">{preview.sheetName}</strong>
                    </span>
                    <span>
                      Showing {filteredRows.length} of {preview.totalRows} row{preview.totalRows === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="max-h-72 overflow-y-auto">
                    <table className="data-table data-table-compact">
                      <thead>
                        <tr>
                          <th className="w-14 text-left">Row</th>
                          <th className="w-40 text-left">{meta.identifierLabel}</th>
                          <th className="text-left">Name</th>
                          <th className="w-24 text-left">Action</th>
                          <th className="text-left">Notes / Errors</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRows.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-slate-500">
                              No rows match this filter.
                            </td>
                          </tr>
                        ) : (
                          filteredRows.map(row => (
                            <tr key={row.rowNumber}>
                              <td className="font-mono tabular-nums text-slate-500">
                                {row.rowNumber}
                              </td>
                              <td className="font-mono text-slate-700 dark:text-slate-200">
                                {row.identifier || '—'}
                              </td>
                              <td>
                                <div className="font-medium text-slate-900 dark:text-slate-100">
                                  {row.label || '—'}
                                </div>
                                {row.secondary && (
                                  <div className="text-2xs text-slate-500">{row.secondary}</div>
                                )}
                              </td>
                              <td>
                                <StatusBadge tone={ACTION_BADGE_TONE[row.action]}>
                                  {ACTION_LABEL[row.action]}
                                </StatusBadge>
                              </td>
                              <td className="text-xs">
                                {row.errors.length > 0 ? (
                                  <span className="text-rose-700 dark:text-rose-300">
                                    {row.errors.join('; ')}
                                  </span>
                                ) : row.reason ? (
                                  <span className="text-slate-500 dark:text-slate-400">
                                    {row.reason}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Ready</span>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {errorMsg && (
          <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
            {errorMsg}
          </InlineAlert>
        )}
      </ModalBody>

      {result ? (
        <ModalFooter
          left={
            <Button variant="secondary" size="sm" onClick={resetState}>
              <RefreshCw className="h-3.5 w-3.5" />
              Import Another File
            </Button>
          }
          right={
            <Button variant="primary" size="sm" onClick={onClose}>
              Done
            </Button>
          }
        />
      ) : (
        <ModalFooter
          onCancel={importing ? undefined : onClose}
          onSubmit={handleConfirmImport}
          busy={importing}
          disabled={!file || !preview || previewLoading || importing || actionableCount === 0}
          submitIcon={<Upload className="h-3.5 w-3.5" />}
          submitLabel={
            importing
              ? 'Importing…'
              : actionableCount > 0
              ? `Import ${actionableCount} ${actionableCount === 1 ? meta.singular : meta.plural}`
              : `Import ${meta.plural}`
          }
        />
      )}
    </ModalShell>
  );
};
