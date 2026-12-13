import {
  openBillRecord,
  openContractRecord,
  openCustomerRecord,
  openExamRecord,
  openInventoryRecord,
  openInvoiceRecord,
  openJournalRecord,
  openQuoteRecord,
  openVendorRecord,
  openViewTabTarget,
} from '../services/recordNavigation';

export const WORKSPACE_HASH_PREFIX = '#/workspace/';
export const WORKSPACE_PATH_PREFIX = '/workspace/';

export interface WorkspaceRouteQuery {
  tab?: string;
  filter?: string;
}

export interface ParsedWorkspaceRoute {
  view: string;
  recordId: number | null;
  recordRef: string | null;
  query?: WorkspaceRouteQuery;
}

function parseRecordSegment(rawSegment: string | undefined): {
  recordId: number | null;
  recordRef: string | null;
} {
  if (!rawSegment) return { recordId: null, recordRef: null };
  const decoded = decodeURIComponent(rawSegment).trim();
  if (!decoded || !/^[a-z0-9_.-]+$/i.test(decoded)) {
    return { recordId: null, recordRef: null };
  }
  const asNum = Number(decoded);
  if (Number.isInteger(asNum) && asNum > 0) {
    return { recordId: asNum, recordRef: decoded };
  }
  return { recordId: null, recordRef: decoded };
}

function parseWorkspaceQuery(rawQuery: string | undefined): WorkspaceRouteQuery | undefined {
  if (!rawQuery) return undefined;
  const params = new URLSearchParams(rawQuery);
  const query: WorkspaceRouteQuery = {};
  const tab = params.get('tab')?.trim();
  const filter = params.get('filter')?.trim();
  if (tab && /^[a-z0-9_-]+$/i.test(tab)) query.tab = tab;
  if (filter && /^[a-z0-9_-]+$/i.test(filter)) query.filter = filter;
  return Object.keys(query).length > 0 ? query : undefined;
}

function parseWorkspaceSuffix(suffix: string, fallbackSearch?: string): ParsedWorkspaceRoute | null {
  const qIndex = suffix.indexOf('?');
  const pathPart = qIndex >= 0 ? suffix.slice(0, qIndex) : suffix;
  const inlineQuery = qIndex >= 0 ? suffix.slice(qIndex + 1) : undefined;
  const trimmed = pathPart.replace(/^\/+|\/+$/g, '');
  if (!trimmed) return null;

  const [rawView, rawRecord] = trimmed.split('/');
  const firstSegment = decodeURIComponent(rawView || '').trim();
  if (!/^[a-z0-9-]+$/i.test(firstSegment)) return null;

  const query = parseWorkspaceQuery(inlineQuery || fallbackSearch?.replace(/^\?/, ''));

  // Support both `#/workspace/hub/<slug>` and `#/workspace/hub-<slug>`
  if (firstSegment === 'hub' && rawRecord && /^[a-z0-9-]+$/i.test(rawRecord)) {
    const slug = decodeURIComponent(rawRecord).trim();
    const result: ParsedWorkspaceRoute = {
      view: `hub-${slug}`,
      recordId: null,
      recordRef: null,
    };
    if (query) result.query = query;
    return result;
  }

  const { recordId, recordRef } = parseRecordSegment(rawRecord);
  const result: ParsedWorkspaceRoute = { view: firstSegment, recordId, recordRef };
  if (query) result.query = query;
  return result;
}

/**
 * Parse canonical workspace route from either `#/workspace/<view>[/<record>][?tab=...]`
 * or direct history path `/workspace/<view>[/<record>]`.
 */
export function parseWorkspaceLocation(
  loc: Pick<Location, 'hash' | 'pathname'> & { search?: string } = window.location
): ParsedWorkspaceRoute | null {
  const hash = loc.hash || '';
  if (hash.startsWith(WORKSPACE_HASH_PREFIX)) {
    return parseWorkspaceSuffix(hash.slice(WORKSPACE_HASH_PREFIX.length));
  }
  const pathname = loc.pathname || '';
  if (pathname.startsWith(WORKSPACE_PATH_PREFIX)) {
    return parseWorkspaceSuffix(pathname.slice(WORKSPACE_PATH_PREFIX.length), loc.search);
  }
  return null;
}

export function buildWorkspaceHash(
  view: string,
  recordId?: number | string | null,
  query?: WorkspaceRouteQuery
): string {
  const base = `${WORKSPACE_HASH_PREFIX}${encodeURIComponent(view)}`;
  const pathWithRecord =
    recordId === null || recordId === undefined || String(recordId).trim() === ''
      ? base
      : `${base}/${encodeURIComponent(String(recordId).trim())}`;

  if (!query) return pathWithRecord;
  const params = new URLSearchParams();
  if (query.tab) params.set('tab', query.tab);
  if (query.filter) params.set('filter', query.filter);
  const qs = params.toString();
  return qs ? `${pathWithRecord}?${qs}` : pathWithRecord;
}

/**
 * Dispatch a record-level deep link to the owning workspace view so direct
 * links like `#/workspace/invoices/42` or `/workspace/quotes/18` select/open
 * the target record after the view mounts.
 */
export function dispatchRecordDeepLink(route: ParsedWorkspaceRoute): void {
  const { view, recordId, recordRef, query } = route;
  if (query && (query.tab || query.filter)) {
    openViewTabTarget({ view, tab: query.tab, filter: query.filter });
  }
  if (!recordId && !recordRef) return;

  switch (view) {
    case 'invoices':
      openInvoiceRecord({
        invoiceId: recordId ?? undefined,
        invoiceNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'invoices',
        mode: recordId ? 'workspace' : 'highlight',
      });
      break;
    case 'payments':
      openInvoiceRecord({
        paymentId: recordId ?? undefined,
        paymentNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'payments',
        mode: 'highlight',
      });
      break;
    case 'credit-memos':
      openInvoiceRecord({
        creditMemoId: recordId ?? undefined,
        creditNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'creditMemos',
        mode: 'highlight',
      });
      break;
    case 'quotes':
    case 'estimates':
      openQuoteRecord({
        recordId: recordId ?? undefined,
        recordNumber: !recordId ? recordRef ?? undefined : undefined,
      });
      break;
    case 'customers':
      if (recordId) openCustomerRecord(recordId);
      break;
    case 'vendors':
      if (recordId) openVendorRecord(recordId);
      break;
    case 'bills':
      openBillRecord({
        billId: recordId ?? undefined,
        billNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'bills',
      });
      break;
    case 'purchase-orders':
      openBillRecord({
        poId: recordId ?? undefined,
        poNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'purchaseOrders',
      });
      break;
    case 'requisitions':
      openBillRecord({
        requisitionId: recordId ?? undefined,
        requisitionNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'requisitions',
      });
      break;
    case 'goods-receipts':
      openBillRecord({
        goodsReceiptId: recordId ?? undefined,
        receiptNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'goodsReceipts',
      });
      break;
    case 'bill-payments':
      openBillRecord({
        paymentId: recordId ?? undefined,
        paymentNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'billPayments',
      });
      break;
    case 'vendor-credits':
      openBillRecord({
        vendorCreditId: recordId ?? undefined,
        creditNumber: !recordId ? recordRef ?? undefined : undefined,
        tab: 'vendorCredits',
      });
      break;
    case 'contracts':
      openContractRecord({
        recordId: recordId ?? undefined,
        recordNumber: !recordId ? recordRef ?? undefined : undefined,
      });
      break;
    case 'examinations':
      openExamRecord({
        recordId: recordId ?? undefined,
        recordNumber: !recordId ? recordRef ?? undefined : undefined,
      });
      break;
    case 'inventory':
      openInventoryRecord({
        recordId: recordId ?? undefined,
        recordNumber: !recordId ? recordRef ?? undefined : undefined,
      });
      break;
    case 'accounts':
      openJournalRecord({
        recordId: recordId ?? undefined,
        recordNumber: !recordId ? recordRef ?? undefined : undefined,
      });
      break;
    default:
      break;
  }
}
