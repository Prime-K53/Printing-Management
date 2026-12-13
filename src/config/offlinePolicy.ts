/**
 * Authoritative client offline policy registry (V2 / P2 #8).
 *
 * Prime Printing ERP does NOT maintain a client-side durable IndexedDB mutation
 * queue. Financial, operational, inventory, POS, payroll, printing, and settings
 * mutations require server-authoritative validation (GL balance, idempotency
 * keys, fiscal period locks, and RBAC checks), so every mutation domain is
 * explicitly `online-only`.
 */

export type OfflinePolicyMode = 'online-only';

export interface OfflineDomainRule {
  readonly domain: string;
  readonly label: string;
  readonly mode: OfflinePolicyMode;
  readonly reason: string;
}

export const MUTATION_OFFLINE_POLICY = {
  accounting: {
    domain: 'accounting',
    label: 'Accounting & journal postings',
    mode: 'online-only',
    reason: 'Requires server-authoritative double-entry validation, period lock checks, and ledger sequencing.',
  },
  commercial: {
    domain: 'commercial',
    label: 'Sales, invoices, quotes, bills & payments',
    mode: 'online-only',
    reason: 'Requires live AR/AP balance checks, stock reservation, and idempotency keys.',
  },
  pos: {
    domain: 'pos',
    label: 'POS checkout, refunds & shift closures',
    mode: 'online-only',
    reason: 'Requires real-time inventory deduction, shift drawer verification, and receipt numbering.',
  },
  payroll: {
    domain: 'payroll',
    label: 'Payroll runs, advances & bank exports',
    mode: 'online-only',
    reason: 'Requires server PAYE/pension calculations and payroll disbursement controls.',
  },
  printing: {
    domain: 'printing',
    label: 'Printing contracts, production & exams',
    mode: 'online-only',
    reason: 'Requires live batch allocation, billing guardrails, and material issue tracking.',
  },
  inventory: {
    domain: 'inventory',
    label: 'Inventory adjustments, transfers & lots',
    mode: 'online-only',
    reason: 'Requires live stock-on-hand and negative-stock enforcement.',
  },
  delivery: {
    domain: 'delivery',
    label: 'Deliveries, fleet & dispatch',
    mode: 'online-only',
    reason: 'Requires synchronized fulfillment status and delivery note numbering.',
  },
  communications: {
    domain: 'communications',
    label: 'Customer messaging & consents',
    mode: 'online-only',
    reason: 'Requires server gateway dispatch and opt-in consent enforcement.',
  },
  ai_ocr: {
    domain: 'ai_ocr',
    label: 'AI assistant & document OCR',
    mode: 'online-only',
    reason: 'Requires live server provider execution, PII redaction, and quota enforcement.',
  },
  settings: {
    domain: 'settings',
    label: 'Company & master settings',
    mode: 'online-only',
    reason: 'Requires server schema normalization, RBAC permission verification, and audit logging.',
  },
  admin: {
    domain: 'admin',
    label: 'Users, approvals, backups & governance',
    mode: 'online-only',
    reason: 'Requires cryptographic audit chain updates and administrative authorization.',
  },
  auth: {
    domain: 'auth',
    label: 'Authentication & session controls',
    mode: 'online-only',
    reason: 'Requires live credential, MFA, and CSRF validation.',
  },
} as const satisfies Record<string, OfflineDomainRule>;

export type MutationOfflineDomain = keyof typeof MUTATION_OFFLINE_POLICY;

export function getMutationScopeFromUrl(url: string): OfflineDomainRule {
  const path = url.toLowerCase();
  if (path.includes('/auth/')) return MUTATION_OFFLINE_POLICY.auth;
  if (path.includes('/pos/')) return MUTATION_OFFLINE_POLICY.pos;
  if (path.includes('/payroll')) return MUTATION_OFFLINE_POLICY.payroll;
  if (path.includes('/printing') || path.includes('/exams') || path.includes('/work-orders') || path.includes('/production')) {
    return MUTATION_OFFLINE_POLICY.printing;
  }
  if (path.includes('/inventory') || path.includes('/lots') || path.includes('/warehouses')) {
    return MUTATION_OFFLINE_POLICY.inventory;
  }
  if (path.includes('/delivery') || path.includes('/vehicles') || path.includes('/drivers')) {
    return MUTATION_OFFLINE_POLICY.delivery;
  }
  if (path.includes('/communications') || path.includes('/consent')) {
    return MUTATION_OFFLINE_POLICY.communications;
  }
  if (path.includes('/ai/')) return MUTATION_OFFLINE_POLICY.ai_ocr;
  if (path.includes('/settings')) return MUTATION_OFFLINE_POLICY.settings;
  if (
    path.includes('/users') ||
    path.includes('/admin') ||
    path.includes('/approvals') ||
    path.includes('/audit') ||
    path.includes('/backups')
  ) {
    return MUTATION_OFFLINE_POLICY.admin;
  }
  if (
    path.includes('/accounts') ||
    path.includes('/journal') ||
    path.includes('/bank') ||
    path.includes('/fixed-assets') ||
    path.includes('/periods')
  ) {
    return MUTATION_OFFLINE_POLICY.accounting;
  }
  return MUTATION_OFFLINE_POLICY.commercial;
}

export function formatOfflineMutationMessage(scopeLabel = 'This action'): string {
  return `Offline — ${scopeLabel} is online-only because financial and operational updates require live server validation (there is no background queue). Your form entries remain on screen; reconnect and retry.`;
}
