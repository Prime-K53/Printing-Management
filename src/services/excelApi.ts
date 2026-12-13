import { emitAccountingUpdated } from './accountingApi';
import { requestJson } from './http';

export type ExcelExportEntity =
  | 'customers'
  | 'vendors'
  | 'inventory'
  | 'accounts'
  | 'journals'
  | 'exams'
  | 'invoices'
  | 'bills';
export type ExcelMasterEntity =
  | 'customers'
  | 'vendors'
  | 'inventory'
  | 'accounts'
  | 'journals'
  | 'exams';
export type ExcelDuplicateMode = 'skip' | 'update';

export interface ExcelPreviewRow {
  rowNumber: number;
  identifier: string;
  label: string;
  secondary?: string;
  action: 'create' | 'update' | 'skip' | 'error';
  matchedId?: number;
  reason?: string;
  errors: string[];
}

export interface ExcelPreviewResult {
  entity: ExcelMasterEntity;
  sheetName: string;
  totalRows: number;
  createCount: number;
  updateCount: number;
  skipCount: number;
  errorCount: number;
  warnings: string[];
  rows: ExcelPreviewRow[];
}

export interface ExcelImportResult {
  entity: ExcelMasterEntity;
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: Array<{ rowNumber: number; identifier: string; message: string }>;
}

const MAX_CLIENT_BYTES = 4 * 1024 * 1024;

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileToBase64(file: File): Promise<string> {
  if (file.size > MAX_CLIENT_BYTES) {
    return Promise.reject(new Error('Excel file exceeds the 4 MB upload limit.'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected Excel file.'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',').pop() || '' : result;
      if (!base64) reject(new Error('Selected file is empty.'));
      else resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

async function downloadXlsx(path: string, fallbackName: string): Promise<void> {
  const res = await fetch(path, {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) msg = String(data.error);
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(msg);
  }
  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const blob = await res.blob();
  triggerBlobDownload(blob, filename);
}

export const excelApi = {
  async exportEntity(entity: ExcelExportEntity): Promise<void> {
    const stamp = new Date().toISOString().slice(0, 10);
    await downloadXlsx(`/api/excel/${entity}/export`, `prime-${entity}-${stamp}.xlsx`);
  },

  async downloadTemplate(entity: ExcelMasterEntity): Promise<void> {
    await downloadXlsx(`/api/excel/${entity}/template`, `prime-${entity}-template.xlsx`);
  },

  async previewImport(
    entity: ExcelMasterEntity,
    file: File,
    duplicateMode: ExcelDuplicateMode
  ): Promise<ExcelPreviewResult> {
    const base64 = await fileToBase64(file);
    const data = await requestJson<{ preview: ExcelPreviewResult }>(`/api/excel/${entity}/preview`, {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, base64, duplicateMode }),
    });
    return data.preview;
  },

  async runImport(
    entity: ExcelMasterEntity,
    file: File,
    duplicateMode: ExcelDuplicateMode
  ): Promise<ExcelImportResult> {
    const base64 = await fileToBase64(file);
    const data = await requestJson<{ result: ExcelImportResult }>(`/api/excel/${entity}/import`, {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, base64, duplicateMode }),
    });
    emitAccountingUpdated();
    return data.result;
  },
};
