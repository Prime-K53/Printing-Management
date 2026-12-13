import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildWorkspaceHash,
  dispatchRecordDeepLink,
  parseWorkspaceLocation,
} from './workspaceRoutes';
import {
  consumePendingInvoiceTarget,
  consumePendingQuoteTarget,
  consumePendingCustomer,
  consumePendingContractTarget,
  consumePendingViewTabTarget,
} from '../services/recordNavigation';

describe('workspaceRoutes', () => {
  beforeEach(() => {
    consumePendingInvoiceTarget();
    consumePendingQuoteTarget();
    consumePendingCustomer();
    consumePendingContractTarget();
    consumePendingViewTabTarget('bills');
    consumePendingViewTabTarget('finance-controls');
    vi.restoreAllMocks();
  });

  it('parses workspace view hashes and record-level hashes', () => {
    expect(parseWorkspaceLocation({ hash: '#/workspace/invoices', pathname: '/' })).toEqual({
      view: 'invoices',
      recordId: null,
      recordRef: null,
    });
    expect(parseWorkspaceLocation({ hash: '#/workspace/invoices/42', pathname: '/' })).toEqual({
      view: 'invoices',
      recordId: 42,
      recordRef: '42',
    });
    expect(parseWorkspaceLocation({ hash: '#/workspace/contracts/CTR-009', pathname: '/' })).toEqual({
      view: 'contracts',
      recordId: null,
      recordRef: 'CTR-009',
    });
  });

  it('parses hub landing routes and tab/filter query parameters', () => {
    expect(
      parseWorkspaceLocation({ hash: '#/workspace/hub/customers-sales', pathname: '/' })
    ).toEqual({
      view: 'hub-customers-sales',
      recordId: null,
      recordRef: null,
    });

    expect(
      parseWorkspaceLocation({ hash: '#/workspace/hub-finance-accounting', pathname: '/' })
    ).toEqual({
      view: 'hub-finance-accounting',
      recordId: null,
      recordRef: null,
    });

    expect(
      parseWorkspaceLocation({ hash: '#/workspace/bills?tab=purchaseOrders', pathname: '/' })
    ).toEqual({
      view: 'bills',
      recordId: null,
      recordRef: null,
      query: { tab: 'purchaseOrders' },
    });

    expect(
      parseWorkspaceLocation({
        hash: '#/workspace/invoices?tab=invoices&filter=open',
        pathname: '/',
      })
    ).toEqual({
      view: 'invoices',
      recordId: null,
      recordRef: null,
      query: { tab: 'invoices', filter: 'open' },
    });
  });

  it('parses non-hash history paths for server-rendered SPA routes', () => {
    expect(parseWorkspaceLocation({ hash: '', pathname: '/workspace/quotes/15' })).toEqual({
      view: 'quotes',
      recordId: 15,
      recordRef: '15',
    });
    expect(parseWorkspaceLocation({ hash: '', pathname: '/unknown/route' })).toBeNull();
  });

  it('builds canonical workspace hashes with optional record id and query params', () => {
    expect(buildWorkspaceHash('dashboard')).toBe('#/workspace/dashboard');
    expect(buildWorkspaceHash('invoices', 99)).toBe('#/workspace/invoices/99');
    expect(buildWorkspaceHash('bills', null, { tab: 'purchaseOrders' })).toBe(
      '#/workspace/bills?tab=purchaseOrders'
    );
  });

  it('dispatches record-level and tab-level deep links to recordNavigation targets', () => {
    dispatchRecordDeepLink({ view: 'invoices', recordId: 101, recordRef: '101' });
    expect(consumePendingInvoiceTarget()).toMatchObject({ invoiceId: 101, mode: 'workspace' });

    dispatchRecordDeepLink({ view: 'quotes', recordId: 55, recordRef: '55' });
    expect(consumePendingQuoteTarget()).toMatchObject({ recordId: 55 });

    dispatchRecordDeepLink({ view: 'customers', recordId: 12, recordRef: '12' });
    expect(consumePendingCustomer()).toBe(12);

    dispatchRecordDeepLink({ view: 'contracts', recordId: null, recordRef: 'CTR-11' });
    expect(consumePendingContractTarget()).toMatchObject({ recordNumber: 'CTR-11' });

    dispatchRecordDeepLink({
      view: 'bills',
      recordId: null,
      recordRef: null,
      query: { tab: 'purchaseOrders' },
    });
    expect(consumePendingViewTabTarget('bills')).toEqual({
      view: 'bills',
      tab: 'purchaseOrders',
      filter: undefined,
    });
  });
});
