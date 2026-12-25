export type CompanyRole =
  | 'Administrator'
  | 'Bookkeeper'
  | 'Accountant'
  | 'ProductionManager'
  | 'Read-Only';

export const ALL_COMPANY_ROLES: CompanyRole[] = [
  'Administrator',
  'Bookkeeper',
  'Accountant',
  'ProductionManager',
  'Read-Only',
];

export type Permission =
  | 'companies:create'
  | 'companies:settings:write'
  | 'users:list'
  | 'users:invite'
  | 'users:manage'
  | 'audit:read'
  | 'accounts:read'
  | 'accounts:write'
  | 'accounts:rebuild'
  | 'journals:read'
  | 'journals:write'
  | 'periods:read'
  | 'periods:close'
  | 'periods:reopen'
  | 'approvals:read'
  | 'approvals:decide'
  | 'approvals:configure'
  | 'reports:schedule'
  | 'customers:read'
  | 'customers:write'
  | 'customers:approve'
  | 'customers:change_credit_limit'
  | 'customers:place_credit_hold'
  | 'customers:release_credit_hold'
  | 'customers:merge'
  | 'customers:manage_departments'
  | 'customers:consolidated'
  | 'customers:classify'
  | 'payments:allocate'
  | 'payments:reverse'
  | 'payments:void'
  | 'credit_memos:approve'
  | 'statements:send'
  | 'collections:manage'
  | 'fx:revalue'
  | 'reports:view_reconciliation'
  | 'invoices:read'
  | 'invoices:write'
  | 'invoices:writeoff'
  | 'estimates:read'
  | 'estimates:read_costs'
  | 'estimates:write'
  | 'vendors:read'
  | 'vendors:write'
  | 'bills:read'
  | 'bills:write'
  | 'banking:read'
  | 'banking:write'
  | 'banking:reconcile'
  | 'budgets:read'
  | 'budgets:write'
  | 'tax:read'
  | 'tax:write'
  | 'inventory:read'
  | 'inventory:write'
  | 'inventory:adjust'
  | 'inventory:transfer'
  | 'inventory:count'
  | 'inventory:damage'
  | 'inventory:deactivate'
  | 'inventory:reserve'
  | 'inventory:override_lot'
  | 'inventory:approve_valuation'
  | 'sales_orders:read'
  | 'sales_orders:write'
  | 'work_orders:read'
  | 'work_orders:write'
  | 'invoices:override_delivery_guard'
  | 'printing:read'
  | 'printing:write'
  | 'printing:contracts:manage'
  | 'exams:view'
  | 'exams:view_confidential'
  | 'exams:create'
  | 'exams:edit'
  | 'exams:approve'
  | 'exams:produce'
  | 'exams:qc'
  | 'exams:dispatch'
  | 'exams:deliver'
  | 'exams:invoice'
  | 'exams:cancel'
  | 'exams:manage_permissions'
  | 'wallet:read'
  | 'wallet:transactions:read'
  | 'wallet:deposit'
  | 'wallet:allocate'
  | 'wallet:apply'
  | 'wallet:refund'
  | 'wallet:reverse'
  | 'wallet:adjust'
  | 'wallet:reconcile'
  | 'wallet:configure'
  | 'employees:read'
  | 'employees:read_sensitive'
  | 'employees:write'
  | 'payroll:read'
  | 'payroll:write'
  | 'reports:read'
  | 'reports:export'
  | 'attachments:read'
  | 'attachments:write'
  | 'smart_ops:read'
  | 'smart_ops:write'
  | 'pos:read'
  | 'pos:write'
  | 'pos:manage_shifts'
  | 'referral:read'
  | 'referral:manage_programs'
  | 'referral:configure_financials'
  | 'referral:capture_verbal'
  | 'referral:change_attribution'
  | 'referral:activate_campaigns'
  | 'referral:approve_rewards'
  | 'referral:credit_rewards'
  | 'referral:reverse_rewards'
  | 'referral:investigate_fraud'
  | 'referral:decide_fraud'
  | 'referral:review_disputes'
  | 'referral:view_reports'
  // V2 gap-closure modules
  | 'ai:read'
  | 'ai:write'
  | 'ai:admin'
  | 'ai:memory:reindex'
  | 'delivery:read'
  | 'delivery:write'
  | 'delivery:assign'
  | 'delivery:cancel_in_transit'
  | 'delivery:override_gps'
  | 'bi:read'
  | 'bi:write'
  | 'admin:read'
  | 'admin:write'
  | 'communications:read'
  | 'communications:write'
  | 'notifications:read'
  | 'notifications:write'
  | 'notifications:manage_rules'
  | 'documents:qr:manage'
  | 'expenses:read'
  | 'expenses:write'
  | 'expenses:reimburse'
  | 'production:ops:read'
  | 'production:ops:write'
  | 'banking:rules:read'
  | 'banking:rules:manage'
  | 'tax:controls:read'
  | 'tax:controls:write'
  | 'reports:controls:read'
  | 'reports:controls:write'
  | 'documents:control:read'
  | 'documents:control:write'
  | 'accounting:controls:read'
  | 'accounting:controls:write'
  | 'transport_reserve:read'
  | 'transport_reserve:write'
  | 'transport_reserve:approve'
  | 'transport_reserve:manage'
  | 'pricing:read'
  | 'pricing:segments:manage'
  | 'pricing:price_lists:manage'
  | 'pricing:negotiated_rates:manage'
  | 'pricing:promotions:manage'
  | 'pricing:simulate'
  | 'pricing:approve'
  | 'pricing:policies:manage'
  | 'pricing:bulk_update'
  | 'pricing:audit:read'
  | 'contracts:read'
  | 'contracts:write'
  | 'contracts:countersign'
  | 'contracts:verify_admin'
  | 'contracts:policies:manage'
  | 'contracts:templates:manage'
  | 'contracts:override_supply'
  | 'contracts:audit:read'
  | 'contracts:sig:manage'
  | 'contracts:interest:post'
  | 'contracts:legal:approve'
  | 'customer_advances:view'
  | 'customer_advances:create'
  | 'customer_advances:allocate'
  | 'customer_advances:request_transfers'
  | 'customer_advances:approve_transfers'
  | 'customer_advances:request_refunds'
  | 'customer_advances:approve_refunds'
  | 'customer_advances:disburse_refunds'
  | 'customer_advances:reconcile'
  | 'customer_advances:reverse_allocations'
  | 'customer_advances:view_audit'
  | 'customer_advances:view_reports'
  | 'portal:manage'
  | 'catalogue:manage';

export interface RoleDefinition {
  role: CompanyRole;
  summary: string;
  permissions: Permission[];
}

export const ROLE_DEFINITIONS: Record<CompanyRole, RoleDefinition> = {
  Administrator: {
    role: 'Administrator',
    summary: 'Full access to company administration, users, memberships, accounting, commercial/banking, printing operations, payroll/HR, and exports.',
    permissions: [
      'companies:create',
      'companies:settings:write',
      'users:list',
      'users:invite',
      'users:manage',
      'audit:read',
      'accounts:read',
      'accounts:write',
      'accounts:rebuild',
      'journals:read',
      'journals:write',
      'periods:read',
      'periods:close',
      'periods:reopen',
      'approvals:read',
      'approvals:decide',
      'approvals:configure',
      'reports:schedule',
      'customers:read',
      'customers:write',
      'customers:approve',
      'customers:change_credit_limit',
      'customers:place_credit_hold',
      'customers:release_credit_hold',
      'customers:merge',
      'customers:manage_departments',
      'customers:consolidated',
      'customers:classify',
      'payments:allocate',
      'payments:reverse',
      'payments:void',
      'credit_memos:approve',
      'statements:send',
      'collections:manage',
      'fx:revalue',
      'reports:view_reconciliation',
      'invoices:read',
      'invoices:write',
      'invoices:writeoff',
      'estimates:read',
      'estimates:read_costs',
      'estimates:write',
      'vendors:read',
      'vendors:write',
      'bills:read',
      'bills:write',
      'banking:read',
      'banking:write',
      'banking:reconcile',
      'budgets:read',
      'budgets:write',
      'tax:read',
      'tax:write',
      'inventory:read',
      'inventory:write',
      'inventory:adjust',
      'inventory:transfer',
      'inventory:count',
      'inventory:damage',
      'inventory:deactivate',
      'inventory:reserve',
      'inventory:override_lot',
      'inventory:approve_valuation',
      'sales_orders:read',
      'sales_orders:write',
      'work_orders:read',
      'work_orders:write',
      'invoices:override_delivery_guard',
      'printing:read',
      'printing:write',
      'printing:contracts:manage',
      'exams:view',
      'exams:view_confidential',
      'exams:create',
      'exams:edit',
      'exams:approve',
      'exams:produce',
      'exams:qc',
      'exams:dispatch',
      'exams:deliver',
      'exams:invoice',
      'exams:cancel',
      'exams:manage_permissions',
      'wallet:read',
      'wallet:transactions:read',
      'wallet:deposit',
      'wallet:allocate',
      'wallet:apply',
      'wallet:refund',
      'wallet:reverse',
      'wallet:adjust',
      'wallet:reconcile',
      'wallet:configure',
      'employees:read',
      'employees:read_sensitive',
      'employees:write',
      'payroll:read',
      'payroll:write',
      'reports:read',
      'reports:export',
      'attachments:read',
      'attachments:write',
      'smart_ops:read',
      'smart_ops:write',
      'pos:read',
      'pos:write',
      'pos:manage_shifts',
      'referral:read',
      'referral:manage_programs',
      'referral:configure_financials',
      'referral:capture_verbal',
      'referral:change_attribution',
      'referral:activate_campaigns',
      'referral:approve_rewards',
      'referral:credit_rewards',
      'referral:reverse_rewards',
      'referral:investigate_fraud',
      'referral:decide_fraud',
      'referral:review_disputes',
      'referral:view_reports',
      'ai:read',
      'ai:write',
      'ai:admin',
      'ai:memory:reindex',
      'delivery:read',
      'delivery:write',
      'delivery:assign',
      'delivery:cancel_in_transit',
      'delivery:override_gps',
      'bi:read',
      'bi:write',
      'admin:read',
      'admin:write',
      'communications:read',
      'communications:write',
      'notifications:read',
      'notifications:write',
      'notifications:manage_rules',
      'documents:qr:manage',
      'expenses:read',
      'expenses:write',
      'expenses:reimburse',
      'production:ops:read',
      'production:ops:write',
      'banking:rules:read',
      'banking:rules:manage',
      'tax:controls:read',
      'tax:controls:write',
      'reports:controls:read',
      'reports:controls:write',
      'documents:control:read',
      'documents:control:write',
      'accounting:controls:read',
      'accounting:controls:write',
      'transport_reserve:read',
      'transport_reserve:write',
      'transport_reserve:approve',
      'transport_reserve:manage',
      'pricing:read',
      'pricing:segments:manage',
      'pricing:price_lists:manage',
      'pricing:negotiated_rates:manage',
      'pricing:promotions:manage',
      'pricing:simulate',
      'pricing:approve',
      'pricing:policies:manage',
      'pricing:bulk_update',
      'pricing:audit:read',
      'contracts:read',
      'contracts:write',
      'contracts:countersign',
      'contracts:verify_admin',
      'contracts:policies:manage',
      'contracts:templates:manage',
      'contracts:override_supply',
      'contracts:audit:read',
      'contracts:sig:manage',
      'contracts:interest:post',
      'contracts:legal:approve',
      'customer_advances:view',
      'customer_advances:create',
      'customer_advances:allocate',
      'customer_advances:request_transfers',
      'customer_advances:approve_transfers',
      'customer_advances:request_refunds',
      'customer_advances:approve_refunds',
      'customer_advances:disburse_refunds',
      'customer_advances:reconcile',
      'customer_advances:reverse_allocations',
      'customer_advances:view_audit',
      'customer_advances:view_reports',
      'portal:manage',
      'catalogue:manage',
    ],
  },
  Bookkeeper: {
    role: 'Bookkeeper',
    summary:
      'Daily sales, customers, vendors, bills, banking & reconciliation, inventory, printing operations, and estimate costing; restricted from user/company admin, payroll runs, sensitive HR pay/SSN/bank fields, and audit logs.',
    permissions: [
      'accounts:read',
      'accounts:write',
      'journals:read',
      'journals:write',
      'periods:read',
      'approvals:read',
      'customers:read',
      'customers:write',
      'customers:approve',
      'customers:change_credit_limit',
      'customers:place_credit_hold',
      'customers:release_credit_hold',
      'payments:allocate',
      'payments:reverse',
      'payments:void',
      'credit_memos:approve',
      'statements:send',
      'collections:manage',
      'fx:revalue',
      'reports:view_reconciliation',
      'invoices:read',
      'invoices:write',
      'estimates:read',
      'estimates:read_costs',
      'estimates:write',
      'sales_orders:read',
      'sales_orders:write',
      'work_orders:read',
      'work_orders:write',
      'vendors:read',
      'vendors:write',
      'bills:read',
      'bills:write',
      'banking:read',
      'banking:write',
      'banking:reconcile',
      'budgets:read',
      'tax:read',
      'inventory:read',
      'inventory:write',
      'inventory:adjust',
      'inventory:damage',
      'inventory:reserve',
      'inventory:override_lot',
      'printing:read',
      'printing:write',
      'exams:view',
      'exams:create',
      'exams:edit',
      'exams:invoice',
      'wallet:read',
      'wallet:transactions:read',
      'employees:read', // Redacted directory only (no payRate, SSN, bank accounts)
      'reports:read',
      'reports:export',
      'attachments:read',
      'attachments:write',
      'smart_ops:read',
      'smart_ops:write',
      'pos:read',
      'pos:write',
      'referral:read',
      'referral:capture_verbal',
      'bi:read',
      'communications:read',
      'communications:write',
      'notifications:read',
      'notifications:write',
      'delivery:read',
      'expenses:read',
      'expenses:write',
      'banking:rules:read',
      'banking:rules:manage',
      'transport_reserve:read',
      'transport_reserve:write',
      'pricing:read',
      'pricing:negotiated_rates:manage',
      'pricing:simulate',
      'contracts:read',
      'contracts:write',
      'contracts:sig:manage',
      'ai:read',
      'ai:write',
      'customer_advances:view',
      'customer_advances:create',
      'customer_advances:allocate',
      'customer_advances:request_transfers',
      'customer_advances:request_refunds',
      'customer_advances:view_audit',
      'customer_advances:view_reports',
      'portal:manage',
      'catalogue:manage',
    ],
  },
  Accountant: {
    role: 'Accountant',
    summary:
      'Reads financial ledgers, commercial ledgers, tax, budgets, and audit trail; reconciles banks, edits budgets/tax mappings, writes adjusting journal entries; restricted from HR/Payroll and estimate internal cost/profit breakdown (#824).',
    permissions: [
      'audit:read',
      'accounts:read',
      'accounts:rebuild',
      'journals:read',
      'journals:write',
      'periods:read',
      'periods:close',
      'approvals:read',
      'approvals:decide',
      'reports:schedule',
      'customers:read',
      'customers:approve',
      'customers:change_credit_limit',
      'customers:place_credit_hold',
      'customers:release_credit_hold',
      'payments:allocate',
      'payments:reverse',
      'payments:void',
      'credit_memos:approve',
      'statements:send',
      'collections:manage',
      'fx:revalue',
      'reports:view_reconciliation',
      'invoices:read',
      'invoices:writeoff',
      'estimates:read', // Redacted: unit_cost, total_cost, estimated_profit omitted
      'vendors:read',
      'bills:read',
      'banking:read',
      'banking:reconcile',
      'budgets:read',
      'budgets:write',
      'tax:read',
      'tax:write',
      'inventory:read',
      'printing:read',
      'printing:contracts:manage',
      'exams:view',
      'exams:view_confidential',
      'exams:invoice',
      'exams:cancel',
      'wallet:read',
      'wallet:transactions:read',
      'wallet:deposit',
      'wallet:allocate',
      'wallet:apply',
      'wallet:refund',
      'wallet:reverse',
      'wallet:adjust',
      'wallet:reconcile',
      'wallet:configure',
      'reports:read',
      'reports:export',
      'attachments:read',
      'smart_ops:read',
      'pos:read',
      'referral:read',
      'referral:configure_financials',
      'referral:approve_rewards',
      'referral:review_disputes',
      'referral:view_reports',
      'bi:read',
      'bi:write',
      'notifications:read',
      'notifications:write',
      'expenses:read',
      'expenses:reimburse',
      'banking:rules:read',
      'tax:controls:read',
      'tax:controls:write',
      'reports:controls:read',
      'reports:controls:write',
      'documents:control:read',
      'documents:control:write',
      'accounting:controls:read',
      'accounting:controls:write',
      'transport_reserve:read',
      'transport_reserve:write',
      'pricing:read',
      'pricing:price_lists:manage',
      'pricing:negotiated_rates:manage',
      'pricing:simulate',
      'pricing:approve',
      'pricing:audit:read',
      'contracts:read',
      'contracts:write',
      'contracts:countersign',
      'contracts:verify_admin',
      'contracts:override_supply',
      'contracts:audit:read',
      'contracts:sig:manage',
      'contracts:interest:post',
      'ai:read',
      'ai:write',
      'customer_advances:view',
      'customer_advances:allocate',
      'customer_advances:request_transfers',
      'customer_advances:approve_transfers',
      'customer_advances:request_refunds',
      'customer_advances:approve_refunds',
      'customer_advances:disburse_refunds',
      'customer_advances:reconcile',
      'customer_advances:reverse_allocations',
      'customer_advances:view_audit',
      'customer_advances:view_reports',
    ],
  },
  ProductionManager: {
    role: 'ProductionManager',
    summary:
      'Manages printing jobs, paper/toner specs, 4-type inventory & BOMs, examination batches, finishing, QC, and job attachments; restricted from COA/journals, banking, payroll/HR, and admin.',
    permissions: [
      'accounts:read',
      'periods:read',
      'approvals:read',
      'customers:read',
      'invoices:read',
      'estimates:read',
      'estimates:read_costs',
      'estimates:write',
      'vendors:read',
      'inventory:read',
      'inventory:write',
      'inventory:adjust',
      'inventory:transfer',
      'inventory:count',
      'inventory:damage',
      'inventory:deactivate',
      'inventory:reserve',
      'inventory:override_lot',
      'sales_orders:read',
      'work_orders:read',
      'work_orders:write',
      'printing:read',
      'printing:write',
      'exams:view',
      'exams:view_confidential',
      'exams:create',
      'exams:edit',
      'exams:approve',
      'exams:produce',
      'exams:qc',
      'exams:dispatch',
      'exams:deliver',
      'wallet:read',
      'wallet:transactions:read',
      'reports:read',
      'attachments:read',
      'attachments:write',
      'smart_ops:read',
      'smart_ops:write',
      'pos:read',
      'pos:write',
      'pos:manage_shifts',
      'referral:read',
      'delivery:read',
      'delivery:write',
      'delivery:assign',
      'bi:read',
      'communications:read',
      'notifications:read',
      'expenses:read',
      'production:ops:read',
      'banking:rules:read',
      'tax:controls:read',
      'reports:controls:read',
      'documents:control:read',
      'accounting:controls:read',
      'pricing:read',
      'pricing:simulate',
      'contracts:read',
      'ai:read',
      'ai:write',
    ],
  },
  'Read-Only': {
    role: 'Read-Only',
    summary:
      'Strictly GET/read access to financial summaries, commercial registers, inventory, and redacted estimates/directory; cannot mutate state, run payroll, view audit logs, or see HR/estimate cost margins.',
    permissions: [
      'accounts:read',
      'journals:read',
      'periods:read',
      'customers:read',
      'invoices:read',
      'estimates:read', // Redacted: unit_cost, total_cost, estimated_profit omitted
      'vendors:read',
      'bills:read',
      'banking:read',
      'budgets:read',
      'tax:read',
      'inventory:read',
      'printing:read',
      'exams:view',
      'wallet:read',
      'wallet:transactions:read',
      'employees:read', // Redacted directory only
      'reports:read',
      'attachments:read',
      'smart_ops:read',
      'pos:read',
      'referral:read',
      'bi:read',
      'delivery:read',
      'expenses:read',
      'production:ops:read',
      'banking:rules:read',
      'tax:controls:read',
      'reports:controls:read',
      'documents:control:read',
      'accounting:controls:read',
      'pricing:read',
      'contracts:read',
      'ai:read',
      'customer_advances:view',
      'customer_advances:view_audit',
      'customer_advances:view_reports',
    ],
  },
};

const ROLE_PERMISSION_SETS: Record<CompanyRole, Set<Permission>> = {
  Administrator: new Set(ROLE_DEFINITIONS.Administrator.permissions),
  Bookkeeper: new Set(ROLE_DEFINITIONS.Bookkeeper.permissions),
  Accountant: new Set(ROLE_DEFINITIONS.Accountant.permissions),
  ProductionManager: new Set(ROLE_DEFINITIONS.ProductionManager.permissions),
  'Read-Only': new Set(ROLE_DEFINITIONS['Read-Only'].permissions),
};

export function hasPermission(role: CompanyRole, permission: Permission): boolean {
  return ROLE_PERMISSION_SETS[role]?.has(permission) ?? false;
}

export function getRolePermissions(role: CompanyRole): Permission[] {
  return ROLE_DEFINITIONS[role]?.permissions ?? [];
}

export function isValidCompanyRole(value: unknown): value is CompanyRole {
  return typeof value === 'string' && ALL_COMPANY_ROLES.includes(value as CompanyRole);
}

export function getPermissionMatrixRows(): Array<{
  permission: Permission;
  roles: Record<CompanyRole, boolean>;
}> {
  const allPerms = ROLE_DEFINITIONS.Administrator.permissions;
  return allPerms.map(permission => ({
    permission,
    roles: {
      Administrator: hasPermission('Administrator', permission),
      Bookkeeper: hasPermission('Bookkeeper', permission),
      Accountant: hasPermission('Accountant', permission),
      ProductionManager: hasPermission('ProductionManager', permission),
      'Read-Only': hasPermission('Read-Only', permission),
    },
  }));
}
