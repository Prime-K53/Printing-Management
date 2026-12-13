import type { Account } from '../types/accounting';

/**
 * Default Chart of Accounts structure matching the server-seeded baseline.
 * Live balances and rows are always owned by PostgreSQL via `/api/accounts`.
 */
export const DEFAULT_CHART_OF_ACCOUNTS: Account[] = [
  { id: '1010', code: '1010', name: 'Operating Checking', type: 'Bank', description: 'Primary operating bank account', balance: 0, isSystem: true },
  { id: '1100', code: '1100', name: 'Accounts Receivable', type: 'AccountsReceivable', description: 'Customer trade receivables', balance: 0, isSystem: true },
  { id: '1200', code: '1200', name: 'Inventory Asset', type: 'Inventory', description: 'Paper, toner & stocked stationery asset', balance: 0, isSystem: true },
  { id: '1500', code: '1500', name: 'Printing Presses & Equipment', type: 'FixedAsset', description: 'Press machinery & bindery equipment', balance: 0, isSystem: true },
  { id: '1590', code: '1590', name: 'Accumulated Depreciation', type: 'FixedAsset', description: 'Contra fixed asset depreciation', balance: 0, isSystem: true },
  { id: '2000', code: '2000', name: 'Accounts Payable', type: 'AccountsPayable', description: 'Supplier trade payables', balance: 0, isSystem: true },
  { id: '2050', code: '2050', name: 'Corporate Press Card', type: 'CreditCard', description: 'Corporate credit card liability', balance: 0, isSystem: true },
  { id: '2100', code: '2100', name: 'Payroll Liabilities', type: 'PayrollLiability', description: 'PAYE, NAPSA & statutory payroll withholdings', balance: 0, isSystem: true },
  { id: '2200', code: '2200', name: 'Sales Tax Payable', type: 'OtherCurrentLiability', description: 'VAT / Sales & Use Tax payable', balance: 0, isSystem: true },
  { id: '2300', code: '2300', name: 'Unearned Contract Retainers', type: 'OtherCurrentLiability', description: 'Prepaid printing contract deposits', balance: 0, isSystem: true },
  { id: '2500', code: '2500', name: 'Equipment Financing Loan', type: 'LongTermLiability', description: 'Long-term press financing obligation', balance: 0, isSystem: true },
  { id: '3000', code: '3000', name: 'Owner Capital & Equity', type: 'Equity', description: 'Paid-in owner capital', balance: 0, isSystem: true },
  { id: '3200', code: '3200', name: 'Retained Earnings', type: 'Equity', description: 'Accumulated historical net earnings', balance: 0, isSystem: true },
  { id: '3900', code: '3900', name: 'Opening Balance Equity', type: 'Equity', description: 'System opening balance offset', balance: 0, isSystem: true },
  { id: '4000', code: '4000', name: 'Printing & Sales Revenue', type: 'Income', description: 'Commercial printing, exams & stationery revenue', balance: 0, isSystem: true },
  { id: '4900', code: '4900', name: 'Other Miscellaneous Income', type: 'Income', description: 'Realized FX gains & miscellaneous income', balance: 0, isSystem: true },
  { id: '5000', code: '5000', name: 'Cost of Goods Sold', type: 'CostOfGoodsSold', description: 'Paper, toner & direct production COGS', balance: 0, isSystem: true },
  { id: '6100', code: '6100', name: 'Payroll Expenses', type: 'Expense', description: 'Press & administrative salaries and benefits', balance: 0, isSystem: true },
  { id: '6200', code: '6200', name: 'Rent & Utilities Expense', type: 'Expense', description: 'Press floor rent, electricity & water', balance: 0, isSystem: true },
  { id: '6300', code: '6300', name: 'Depreciation & Press Wear', type: 'Expense', description: 'Equipment depreciation expense', balance: 0, isSystem: true },
  { id: '6320', code: '6320', name: 'Bad Debt Expense', type: 'Expense', description: 'Written-off uncollectible receivables', balance: 0, isSystem: true },
  { id: '6810', code: '6810', name: 'Bank Charges & Fees', type: 'Expense', description: 'Banking & wire service fees', balance: 0, isSystem: true },
  { id: '6900', code: '6900', name: 'Other Non-Operating Expense', type: 'OtherExpense', description: 'Realized FX losses & other expenses', balance: 0, isSystem: true },
];
