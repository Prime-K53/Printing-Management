import { ACCOUNTING_UPDATED_EVENT } from '../services/accountingApi';
import type { FinancialDataDomain } from './AccountingContext';

export interface EntityOwnershipSpec {
  entity: string;
  authoritativeEndpoint: string;
  clientOwner: 'AccountingContext' | 'ViewQuery' | 'MasterSettings';
  invalidatedByEvents: string[];
  contextDomain?: FinancialDataDomain;
}

/**
 * Canonical client-side server-query ownership map.
 * Every financial and operational entity has a single authoritative API source
 * and invalidation signal; demo/working-copy overrides are disallowed.
 */
export const ENTITY_QUERY_OWNERSHIP: Record<string, EntityOwnershipSpec> = {
  accounts: {
    entity: 'accounts',
    authoritativeEndpoint: 'GET /api/accounts',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'accounts',
  },
  customers: {
    entity: 'customers',
    authoritativeEndpoint: 'GET /api/customers',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'customers',
  },
  vendors: {
    entity: 'vendors',
    authoritativeEndpoint: 'GET /api/vendors',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'vendors',
  },
  inventoryItems: {
    entity: 'inventoryItems',
    authoritativeEndpoint: 'GET /api/inventory',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'inventoryItems',
  },
  invoices: {
    entity: 'invoices',
    authoritativeEndpoint: 'GET /api/invoices',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'invoices',
  },
  bills: {
    entity: 'bills',
    authoritativeEndpoint: 'GET /api/bills',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'bills',
  },
  journalEntries: {
    entity: 'journalEntries',
    authoritativeEndpoint: 'GET /api/journals',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'journalEntries',
  },
  bankTransactions: {
    entity: 'bankTransactions',
    authoritativeEndpoint: 'GET /api/banking/transactions',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'bankTransactions',
  },
  reconciliations: {
    entity: 'reconciliations',
    authoritativeEndpoint: 'GET /api/reconciliations',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'reconciliations',
  },
  quickPrintJobs: {
    entity: 'quickPrintJobs',
    authoritativeEndpoint: 'GET /api/printing/quick-print-jobs',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'quickPrintJobs',
  },
  employees: {
    entity: 'employees',
    authoritativeEndpoint: 'GET /api/payroll/employees',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'employees',
  },
  payrollRuns: {
    entity: 'payrollRuns',
    authoritativeEndpoint: 'GET /api/payroll/runs',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'payrollRuns',
  },
  printingContracts: {
    entity: 'printingContracts',
    authoritativeEndpoint: 'GET /api/printing/contracts',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'printingContracts',
  },
  examPapers: {
    entity: 'examPapers',
    authoritativeEndpoint: 'GET /api/printing/exam-papers',
    clientOwner: 'AccountingContext',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
    contextDomain: 'examPapers',
  },
  quotes: {
    entity: 'quotes',
    authoritativeEndpoint: 'GET /api/quotes',
    clientOwner: 'ViewQuery',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
  },
  salesOrders: {
    entity: 'salesOrders',
    authoritativeEndpoint: 'GET /api/sales-orders',
    clientOwner: 'ViewQuery',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
  },
  workOrders: {
    entity: 'workOrders',
    authoritativeEndpoint: 'GET /api/work-orders',
    clientOwner: 'ViewQuery',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
  },
  deliveryNotes: {
    entity: 'deliveryNotes',
    authoritativeEndpoint: 'GET /api/delivery/notes',
    clientOwner: 'ViewQuery',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
  },
  masterSettings: {
    entity: 'masterSettings',
    authoritativeEndpoint: 'GET /api/settings',
    clientOwner: 'MasterSettings',
    invalidatedByEvents: [ACCOUNTING_UPDATED_EVENT],
  },
};

export function invalidateEntityQueries(reason?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(ACCOUNTING_UPDATED_EVENT, {
      detail: { reason: reason || 'mutation', timestamp: Date.now() },
    })
  );
}
