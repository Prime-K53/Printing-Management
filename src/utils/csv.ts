/**
 * Shared CSV export helper with RFC 4180 quoting, spreadsheet formula-injection
 * neutralisation (=, +, -, @, tab, CR), and guaranteed object-URL cleanup.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '');
  if (FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function buildSafeCsv(
  headers: ReadonlyArray<unknown>,
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const dataLines = rows.map(row => row.map(escapeCsvCell).join(','));
  return [headerLine, ...dataLines].join('\n');
}

export function downloadCsvText(filename: string, csvText: string): void {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSafeCsv(
  filename: string,
  headers: ReadonlyArray<unknown>,
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): void {
  downloadCsvText(filename, buildSafeCsv(headers, rows));
}
