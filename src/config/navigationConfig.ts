import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  Archive,
  ArrowLeftRight,
  BadgeDollarSign,
  Banknote,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Calculator,
  Calendar,
  CircleDollarSign,
  ClipboardCheck,
  ClipboardList,
  Cog,
  CreditCard,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gauge,
  Gift,
  Globe,
  Image as ImageIcon,
  Landmark,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Mail,
  Megaphone,
  MessageSquareQuote,
  Package,
  PackageCheck,
  Percent,
  Printer,
  Receipt,
  RefreshCw,
  Repeat,
  Route,
  Scale,
  Scissors,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Target,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Wallet,
  Wrench,
  Zap,
} from 'lucide-react';
import { canAccessView } from './viewPermissions';
import type { WorkspaceRouteQuery } from '../routing/workspaceRoutes';

export type NavBadgeTone = 'warning' | 'success' | 'danger' | 'neutral';

export type NavigationBadgeKey =
  | 'openInvoices'
  | 'overdueInvoices'
  | 'openBills'
  | 'lowStock'
  | 'readyExams'
  | 'activeContracts'
  | 'activeQuickJobs'
  | 'pendingApprovals'
  | 'pendingDeliveries'
  | 'pendingCommunications'
  | 'unreadNotifications';

export type NavigationBadgeCounts = Partial<Record<NavigationBadgeKey, number | null | undefined>>;

export interface GlobalWorkspaceItem {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  routeViewId: string;
  aliases?: string[];
}

export interface HubModuleDefinition {
  id: string;
  hubId: string;
  label: string;
  description: string;
  icon: LucideIcon;
  routeViewId: string;
  queryParams?: WorkspaceRouteQuery;
  /** Route aliases that also map back to this hub module for breadcrumbs/sidebar highlight. */
  routeAliases?: string[];
  /** Explicit permission override for modules that share a route view but belong to a specific permission scope. */
  requiredPermission?: string | null;
  aliases?: string[];
  badgeKey?: NavigationBadgeKey;
  fallbackBadgeKey?: NavigationBadgeKey;
  badgeTone?: NavBadgeTone;
  badgeSuffix?: string;
  fallbackBadgeSuffix?: string;
  badgeAriaSuffix?: string;
  /** Optional query parameters applied when clicking an actionable alert badge. */
  badgeRouteQuery?: WorkspaceRouteQuery;
}

export interface BusinessHubDefinition {
  id: string;
  slug: string;
  title: string;
  description: string;
  /**
   * Accent stop for the hub page's serif "Command" title gradient, mirroring
   * PrimeERP `GenericHub`'s per-hub `accentColor`. Falls back to `#2eb12e`.
   */
  accentColor?: string;
  icon: LucideIcon;
  aliases?: string[];
  modules: HubModuleDefinition[];
}

export const GLOBAL_WORKSPACE_ITEMS: GlobalWorkspaceItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    description: 'Review financial position, cash overview, and key business trends.',
    icon: LayoutDashboard,
    routeViewId: 'dashboard',
    aliases: ['home', 'overview', 'executive', 'executive dashboard'],
  },
  {
    id: 'documents',
    label: 'All Documents',
    description: 'Search invoices, quotes, contracts, and files in one centralized vault.',
    icon: FolderOpen,
    routeViewId: 'documents',
    aliases: ['files', 'library', 'vault'],
  },
];

export const BUSINESS_HUBS: BusinessHubDefinition[] = [
  {
    id: 'hub-customers-sales',
    slug: 'customers-sales',
    title: 'Sales',
    description: 'Create quotes, track orders, and manage customer invoicing and deliveries.',
    accentColor: '#3b82f6',
    icon: Receipt,
    aliases: ['sales', 'customers & sales', 'accounts receivable', 'AR', 'clients', 'billing'],
    modules: [
      {
        id: 'quotes',
        hubId: 'hub-customers-sales',
        label: 'Quotations',
        description: 'Prepare printing estimates, proposals, and quote conversions for approval.',
        icon: MessageSquareQuote,
        routeViewId: 'quotes',
        routeAliases: ['estimates'],
        aliases: ['estimates', 'proposals', 'rfq'],
      },
      {
        id: 'sales-orders',
        hubId: 'hub-customers-sales',
        label: 'Sales Orders',
        description: 'Track confirmed customer orders through production and fulfillment.',
        icon: ShoppingCart,
        routeViewId: 'sales-orders',
        aliases: ['orders', 'SO'],
      },
      {
        id: 'delivery-notes',
        hubId: 'hub-customers-sales',
        label: 'Delivery Notes (POD)',
        description: 'Track dispatch notes, handovers, and proof of delivery for customer orders.',
        icon: Truck,
        routeViewId: 'delivery-notes',
        aliases: ['proof of delivery', 'POD', 'dispatch notes'],
        badgeKey: 'pendingDeliveries',
        badgeTone: 'warning',
        badgeSuffix: 'pending',
        badgeAriaSuffix: 'pending deliveries',
      },
      {
        id: 'invoices',
        hubId: 'hub-customers-sales',
        label: 'Invoices & A/R',
        description: 'Create sales invoices, receive customer payments, and track outstanding receivables.',
        icon: Receipt,
        routeViewId: 'invoices',
        queryParams: { tab: 'invoices', filter: 'all' },
        aliases: ['accounts receivable', 'bill customer', 'sales invoice', 'payments'],
        badgeKey: 'overdueInvoices',
        badgeTone: 'warning',
        badgeSuffix: 'overdue',
        badgeAriaSuffix: 'overdue invoices',
        badgeRouteQuery: { tab: 'invoices', filter: 'open' },
        fallbackBadgeKey: 'openInvoices',
        fallbackBadgeSuffix: 'open',
      },
      {
        id: 'credit-memos',
        hubId: 'hub-customers-sales',
        label: 'Credit Memos',
        description: 'Issue credit memos and adjustments against customer invoices.',
        icon: Scissors,
        routeViewId: 'credit-memos',
        aliases: ['credit notes', 'credit memo', 'adjustments'],
      },
      {
        id: 'sales-exchanges',
        hubId: 'hub-customers-sales',
        label: 'Sales Exchanges',
        description: 'Manage defect and supply-error exchanges for printed books and stationery with no additional charge.',
        icon: ArrowLeftRight,
        routeViewId: 'sales-exchanges',
        aliases: ['exchanges', 'returns', 'defects', 'replacements', 'sales exchange'],
      },
      {
        id: 'payments',
        hubId: 'hub-customers-sales',
        label: 'Payments',
        description: 'Record and track customer payments received against invoices.',
        icon: CreditCard,
        routeViewId: 'payments',
        aliases: ['receive payment', 'customer payments', 'receipts'],
      },
      {
        id: 'recurring',
        hubId: 'hub-customers-sales',
        label: 'Recurring',
        description: 'Schedule recurring invoices and run due billing automatically.',
        icon: Repeat,
        routeViewId: 'recurring',
        aliases: ['recurring invoices', 'schedules', 'subscriptions'],
      },
      {
        id: 'reminders-log',
        hubId: 'hub-customers-sales',
        label: 'Reminders & Log',
        description: 'Send payment reminders and review the collections log.',
        icon: Mail,
        routeViewId: 'reminders-log',
        aliases: ['reminders', 'collections', 'payment reminders', 'log'],
      },
    ],
  },
  {
    id: 'hub-customers',
    slug: 'customers',
    title: 'Customers',
    description: 'Manage customer profiles, supplier directory, credit limits, and customer statements.',
    accentColor: '#0ea5e9',
    icon: Users,
    aliases: ['customers', 'vendors', 'suppliers', 'contacts', 'customer center', 'vendor center', 'statements'],
    modules: [
      {
        id: 'customers',
        hubId: 'hub-customers',
        label: 'Customer Center',
        description: 'Maintain the customer directory, balances, credit limits, and terms.',
        icon: Users,
        routeViewId: 'customers',
        aliases: ['clients', 'debtors', 'schools'],
      },
      {
        id: 'segments-pricing',
        hubId: 'hub-customers',
        label: 'Segments & Price Lists',
        description: 'Manage customer segments, price lists, quantity tiers, auto-promo rules, bulk updates, and pricing approvals.',
        icon: Layers,
        routeViewId: 'segments-pricing',
        aliases: ['segments', 'price lists', 'pricing management', 'auto-promo', 'bulk pricing', 'pricing simulator'],
      },
      {
        id: 'customer-contracts',
        hubId: 'hub-customers',
        label: 'Customer Contracts',
        description: 'Payment agreement templates, digital signing status, supply enforcement policies, and override audit log.',
        icon: FileCheck2,
        routeViewId: 'customer-contracts',
        aliases: ['payment agreement', 'contracts', 'digital signing', 'pay forward', 'SIG agreement'],
      },
      {
        id: 'growth-portal',
        hubId: 'hub-customers',
        label: 'Catalogue & Portal',
        description: 'Public online catalogue, incoming enquiries, customer portal accounts, and manual payment claim reviews.',
        icon: Globe,
        routeViewId: 'growth-portal',
        aliases: ['online catalogue', 'customer portal', 'enquiries', 'storefront', 'payment claims'],
      },
      {
        id: 'vendors',
        hubId: 'hub-customers',
        label: 'Vendor Center',
        description: 'Manage paper merchants, suppliers, banking details, and payable balances.',
        icon: Building2,
        routeViewId: 'vendors',
        aliases: ['suppliers', 'creditors'],
      },
      {
        id: 'customer-statement',
        hubId: 'hub-customers',
        label: 'Customer Statements',
        description: 'Generate aging statements and customer account summaries on demand.',
        icon: ScrollText,
        routeViewId: 'customer-statement',
        aliases: ['statements', 'AR statement', 'aging'],
      },
    ],
  },
  {
    id: 'hub-operations',
    slug: 'operations',
    title: 'Operations',
    description: 'Run marketing messages, price cards, referrals, cashier shifts, promotions, and transcription.',
    accentColor: '#6366f1',
    icon: Zap,
    aliases: ['operations', 'operations hub', 'smart operations', 'smart ops', 'marketing', 'POS', 'counter'],
    modules: [
      {
        id: 'marketing-messages',
        hubId: 'hub-operations',
        label: 'Marketing Messages',
        description: 'Automate WhatsApp messages, bulk campaigns, and customer communications.',
        icon: Megaphone,
        routeViewId: 'marketing-messages',
        routeAliases: ['smart-operations'],
        aliases: ['marketing', 'whatsapp', 'campaigns', 'bulk messages'],
      },
      {
        id: 'price-cards',
        hubId: 'hub-operations',
        label: 'Price Cards',
        description: 'Generate WhatsApp-ready price cards from live POS pricing.',
        icon: ImageIcon,
        routeViewId: 'price-cards',
        aliases: ['price sheets', 'POS pricing'],
      },
      {
        id: 'referrals',
        hubId: 'hub-operations',
        label: 'Referrals',
        description: 'Manage referral programs, rewards, payouts, and analytics.',
        icon: Gift,
        routeViewId: 'referrals',
        aliases: ['referral', 'advocate codes', 'rewards'],
      },
      {
        id: 'cashier-shift',
        hubId: 'hub-operations',
        label: 'Cashier Shift',
        description: 'Open and close the till, record cash movements, and reconcile expected cash.',
        icon: Banknote,
        routeViewId: 'cashier-shift',
        aliases: ['till', 'cashier', 'shift', 'float', 'reconciliation'],
      },
      {
        id: 'promotions',
        hubId: 'hub-operations',
        label: 'Promo Codes & Offers',
        description: 'Manage coupon codes, BOGO offers, bundle deals, and redemptions at POS.',
        icon: Percent,
        routeViewId: 'promotions',
        aliases: ['promotions', 'promo codes', 'coupons', 'BOGO', 'bundles'],
      },
      {
        id: 'transcription-redesign',
        hubId: 'hub-operations',
        label: 'Transcription & Redesign',
        description: 'Transcribe uploads into text and redesign them into print-ready exam papers.',
        icon: FileText,
        routeViewId: 'transcription-redesign',
        aliases: ['transcription', 'redesign', 'OCR', 'exam papers'],
      },
    ],
  },
  {
    id: 'hub-purchasing-suppliers',
    slug: 'purchasing-suppliers',
    title: 'Procurement',
    description: 'Handle purchase orders, requisitions, goods receipts, supplier bills, payments, vendor credits, expenses, and expense claims.',
    accentColor: '#1f8577',
    icon: Wallet,
    aliases: ['purchasing', 'purchasing & suppliers', 'procurement', 'accounts payable', 'AP', 'vendors'],
    modules: [
      {
        id: 'bills',
        hubId: 'hub-purchasing-suppliers',
        label: 'Bills',
        description: 'Record vendor bills, three-way match deliveries, and track outstanding payables.',
        icon: Wallet,
        routeViewId: 'bills',
        queryParams: { tab: 'bills', filter: 'open' },
        aliases: ['bills & a/p', 'accounts payable', 'supplier bills', 'payables'],
        badgeKey: 'openBills',
        badgeTone: 'warning',
        badgeSuffix: 'open',
        badgeAriaSuffix: 'open bills',
        badgeRouteQuery: { tab: 'bills', filter: 'open' },
      },
      {
        id: 'purchase-orders',
        hubId: 'hub-purchasing-suppliers',
        label: 'Purchase Orders',
        description: 'Issue supplier purchase orders, approve drafts, and track ordered stock.',
        icon: ClipboardList,
        routeViewId: 'purchase-orders',
        aliases: ['PO', 'procurement orders'],
      },
      {
        id: 'auto-replenish',
        hubId: 'hub-purchasing-suppliers',
        label: 'Auto-Replenish',
        description: 'Run automated shortage forecasts, supplier ranking, replenishment approvals, and delivery tracking.',
        icon: RefreshCw,
        routeViewId: 'auto-replenish',
        aliases: ['replenishment', 'shortage forecast', 'reorder automation'],
      },
      {
        id: 'requisitions',
        hubId: 'hub-purchasing-suppliers',
        label: 'Requisitions',
        description: 'Create and approve material demand requisitions before converting to purchase orders.',
        icon: FileCheck2,
        routeViewId: 'requisitions',
        aliases: ['purchase requisitions', 'PR', 'demand requests'],
      },
      {
        id: 'goods-receipts',
        hubId: 'hub-purchasing-suppliers',
        label: 'Goods Receipts',
        description: 'Record physical stock deliveries against open purchase orders for three-way matching.',
        icon: PackageCheck,
        routeViewId: 'goods-receipts',
        aliases: ['GRN', 'goods received notes', 'receiving'],
      },
      {
        id: 'bill-payments',
        hubId: 'hub-purchasing-suppliers',
        label: 'Bill Payments',
        description: 'Record supplier disbursements, execute batch payment runs, and track allocations.',
        icon: Banknote,
        routeViewId: 'bill-payments',
        aliases: ['pay bills', 'supplier payments', 'disbursements', 'BP'],
      },
      {
        id: 'vendor-credits',
        hubId: 'hub-purchasing-suppliers',
        label: 'Vendor Credits',
        description: 'Record supplier credit memos for returns or allowances and apply them to open bills.',
        icon: Scissors,
        routeViewId: 'vendor-credits',
        aliases: ['debit notes', 'supplier credits', 'returns', 'VC'],
      },
      {
        id: 'expenses',
        hubId: 'hub-purchasing-suppliers',
        label: 'Expenses',
        description: 'Record direct bank, card, and petty-cash expenses with multi-line GL splits and track unified spend.',
        icon: Receipt,
        routeViewId: 'expenses',
        requiredPermission: 'expenses:read',
        aliases: ['expenses', 'operating expenses', 'direct expenses', 'cash expenses', 'petty cash', 'disbursements'],
      },
      {
        id: 'expense-claims',
        hubId: 'hub-purchasing-suppliers',
        label: 'Expense Claims',
        description: 'Submit, approve, and reimburse employee out-of-pocket expense claims.',
        icon: CreditCard,
        routeViewId: 'finance-controls',
        queryParams: { tab: 'expenses' },
        requiredPermission: 'expenses:read',
        aliases: ['expense claims', 'reimbursements', 'employee claims', 'staff expenses'],
      },
    ],
  },
  {
    id: 'hub-inventory-materials',
    slug: 'inventory-materials',
    title: 'Inventory',
    description: 'Control paper stock, inks, bills of materials, stock movements, and lots.',
    accentColor: '#2eb12e',
    icon: Package,
    aliases: ['inventory', 'inventory & materials', 'stock', 'materials', 'warehouse', 'BOM'],
    modules: [
      {
        id: 'inventory',
        hubId: 'hub-inventory-materials',
        label: 'Inventory & BOM Catalog',
        description: 'Manage paper stock, inks, SKUs, and bills of materials.',
        icon: Package,
        routeViewId: 'inventory',
        aliases: ['stock', 'materials', 'catalogue', 'BOM'],
        badgeKey: 'lowStock',
        badgeTone: 'warning',
        badgeSuffix: 'low',
        badgeAriaSuffix: 'items low on stock',
      },
      {
        id: 'inventory-operations',
        hubId: 'hub-inventory-materials',
        label: 'Inventory Operations',
        description: 'Adjust stock levels, transfer between warehouses, and receive goods inwards.',
        icon: ArrowLeftRight,
        routeViewId: 'inventory-operations',
        aliases: ['stock movements', 'adjustments', 'goods in'],
      },
      {
        id: 'lots',
        hubId: 'hub-inventory-materials',
        label: 'Inventory Lots & Costing',
        description: 'Trace material batches, FIFO cost layers, and item unit costs.',
        icon: Layers,
        routeViewId: 'lots',
        aliases: ['lots', 'FIFO', 'batches', 'item cost'],
      },
    ],
  },
  {
    id: 'hub-production-printing',
    slug: 'production-printing',
    title: 'Production',
    description: 'Run counter jobs, press schedules, work orders, examinations, and fleet dispatch.',
    accentColor: '#8b5cf6',
    icon: Printer,
    aliases: ['production', 'production & printing', 'printing', 'press', 'exams', 'fleet'],
    modules: [
      {
        id: 'quick-print',
        hubId: 'hub-production-printing',
        label: 'Quick Photocopy & Print',
        description: 'Process counter photocopy and print jobs with live material costing.',
        icon: Calculator,
        routeViewId: 'quick-print',
        aliases: ['photocopy', 'quick print', 'counter printing'],
        badgeKey: 'activeQuickJobs',
        badgeTone: 'neutral',
        badgeSuffix: 'active',
        badgeAriaSuffix: 'active print jobs',
      },
      {
        id: 'production-schedule',
        hubId: 'hub-production-printing',
        label: 'Production Schedule',
        description: 'Plan press capacity, job queues, and delivery due dates.',
        icon: LayoutGrid,
        routeViewId: 'production-schedule',
        aliases: ['schedule', 'planner', 'press queue'],
      },
      {
        id: 'work-orders',
        hubId: 'hub-production-printing',
        label: 'Work Orders',
        description: 'Track print production jobs, proofs, and finishing stages.',
        icon: Wrench,
        routeViewId: 'work-orders',
        aliases: ['jobs', 'production jobs', 'WO'],
      },
      {
        id: 'examinations',
        hubId: 'hub-production-printing',
        label: 'Examination Module',
        description: 'Schedule, batch, price, and invoice secure school examination printing.',
        icon: Printer,
        routeViewId: 'examinations',
        aliases: ['exams', 'exam papers', 'assessments'],
        badgeKey: 'readyExams',
        badgeTone: 'success',
        badgeSuffix: 'ready',
        badgeAriaSuffix: 'exam papers ready',
      },
      {
        id: 'contracts',
        hubId: 'hub-production-printing',
        label: 'Printing Contracts',
        description: 'Manage prepaid school retainers, balances, and assessment deductions.',
        icon: FileSpreadsheet,
        routeViewId: 'contracts',
        aliases: ['contracts', 'retainers'],
        badgeKey: 'activeContracts',
        badgeTone: 'neutral',
        badgeSuffix: 'active',
        badgeAriaSuffix: 'active contracts',
      },
      {
        id: 'delivery-fleet',
        hubId: 'hub-production-printing',
        label: 'Delivery & Fleet',
        description: 'Schedule dispatch, assign vehicles and drivers, and track deliveries.',
        icon: Route,
        routeViewId: 'delivery-fleet',
        aliases: ['vehicles', 'drivers', 'fleet', 'dispatch'],
      },
    ],
  },
  {
    id: 'hub-finance-accounting',
    slug: 'finance-accounting',
    title: 'Finance',
    description: 'Manage banking, reconciliation, fixed assets, the ledger, and approvals.',
    accentColor: '#d99a3f',
    icon: Landmark,
    aliases: ['finance', 'finance & accounting', 'accounting', 'banking', 'ledger', 'GL'],
    modules: [
      {
        id: 'banking',
        hubId: 'hub-finance-accounting',
        label: 'Check Register',
        description: 'Manage bank accounts, deposits, transfers, and the cheque register.',
        icon: Landmark,
        routeViewId: 'banking',
        aliases: ['bank account', 'cheques', 'register'],
      },
      {
        id: 'reconciliation',
        hubId: 'hub-finance-accounting',
        label: 'Bank Reconciliation',
        description: 'Match bank statements and clear outstanding ledger transactions.',
        icon: Scale,
        routeViewId: 'reconciliation',
        aliases: ['rec', 'bank rec'],
      },
      {
        id: 'fixed-assets',
        hubId: 'hub-finance-accounting',
        label: 'Fixed Assets',
        description: 'Track presses, equipment, acquisitions, disposals, and depreciation.',
        icon: Archive,
        routeViewId: 'fixed-assets',
        aliases: ['assets', 'equipment register', 'depreciation'],
      },
      {
        id: 'accounts',
        hubId: 'hub-finance-accounting',
        label: 'Chart of Accounts',
        description: 'Maintain general ledger accounts, balances, and journal postings.',
        icon: BookOpen,
        routeViewId: 'accounts',
        aliases: ['GL', 'ledger accounts', 'COA', 'journals'],
      },
      {
        id: 'finance-controls',
        hubId: 'hub-finance-accounting',
        label: 'Finance Controls',
        description: 'Review approval queues and close accounting periods with controls.',
        icon: ClipboardCheck,
        routeViewId: 'finance-controls',
        queryParams: { tab: 'approvals' },
        aliases: ['controls', 'approvals', 'period close'],
        badgeKey: 'pendingApprovals',
        badgeTone: 'warning',
        badgeSuffix: 'pending',
        badgeAriaSuffix: 'pending approvals',
        badgeRouteQuery: { tab: 'approvals' },
      },
      {
        id: 'transport-reserve',
        hubId: 'hub-finance-accounting',
        label: 'Transport Reserve Fund',
        description: 'Reserve a configurable % of sales for transport expenses, approvals, and fund statements.',
        icon: Truck,
        routeViewId: 'transport-reserve',
        requiredPermission: 'transport_reserve:read',
        aliases: ['transport reserve', 'transport fund', 'transport allocation', 'delivery expenses', 'fuel reserve'],
      },
      {
        id: 'customer-advances',
        hubId: 'hub-finance-accounting',
        label: 'Customer Advances',
        description: 'Record verified pre-invoice advances, allocate to invoices, manage same-department transfers, and process refunds.',
        icon: Wallet,
        routeViewId: 'customer-advances',
        requiredPermission: 'customer_advances:view',
        aliases: ['advances', 'deposits', 'customer deposits', 'prepayments', 'retainers', 'advance transfers', 'advance refunds'],
      },
      {
        id: 'sig-recovery',
        hubId: 'hub-finance-accounting',
        label: 'SIG & Recovery',
        description: 'Track multi-zone SIG authorisations, 14-day payment clocks, 10% p.a. simple interest, demands, and approvals.',
        icon: Scale,
        routeViewId: 'sig-recovery',
        requiredPermission: 'contracts:read',
        aliases: ['sig', 'recovery', 'school improvement grant', 'late interest', 'districts', 'zones'],
      },
    ],
  },
  {
    id: 'hub-people-compliance',
    slug: 'people-compliance',
    title: 'Workforce',
    description: 'Run payroll, manage leave and advances, file statutory tax, and track consent.',
    accentColor: '#6366f1',
    icon: CircleDollarSign,
    aliases: ['workforce', 'people & compliance', 'payroll', 'HR', 'people', 'compliance', 'tax'],
    modules: [
      {
        id: 'payroll',
        hubId: 'hub-people-compliance',
        label: 'Payroll Center',
        description: 'Process payroll runs, pay stubs, and statutory deductions.',
        icon: CircleDollarSign,
        routeViewId: 'payroll',
        aliases: ['salaries', 'wages', 'payslips'],
      },
      {
        id: 'leave-management',
        hubId: 'hub-people-compliance',
        label: 'Leave & Absences',
        description: 'Approve time-off requests and monitor staff leave balances.',
        icon: Calendar,
        routeViewId: 'leave-management',
        aliases: ['leave', 'absence', 'holidays'],
      },
      {
        id: 'salary-advances',
        hubId: 'hub-people-compliance',
        label: 'Salary Advances',
        description: 'Issue, approve, and recover staff salary advances.',
        icon: BadgeDollarSign,
        routeViewId: 'salary-advances',
        aliases: ['advances', 'staff loans'],
      },
      {
        id: 'deduction-rules',
        hubId: 'hub-people-compliance',
        label: 'Deduction Rules',
        description: 'Configure recurring payroll deductions, formulas, and thresholds.',
        icon: SlidersHorizontal,
        routeViewId: 'deduction-rules',
        aliases: ['deductions', 'rules'],
      },
      {
        id: 'tax-forms',
        hubId: 'hub-people-compliance',
        label: 'Tax Forms (PAYE / P45)',
        description: 'Generate PAYE returns, P45 certificates, and statutory payroll filings.',
        icon: FileCheck2,
        routeViewId: 'tax-forms',
        aliases: ['PAYE', 'P45', 'tax forms'],
      },
      {
        id: 'tax-codes',
        hubId: 'hub-people-compliance',
        label: 'Tax Codes & Rates',
        description: 'Configure VAT, sales tax, and withholding tax rates and codes.',
        icon: Percent,
        routeViewId: 'tax-codes',
        aliases: ['tax', 'VAT', 'rates'],
      },
      {
        id: 'consent-management',
        hubId: 'hub-people-compliance',
        label: 'Consent Management',
        description: 'Track customer messaging opt-ins, preferences, and privacy consent.',
        icon: UserCheck,
        routeViewId: 'consent-management',
        aliases: ['consent', 'privacy', 'opt-in'],
      },
    ],
  },
  {
    id: 'hub-communications',
    slug: 'communications',
    title: 'Communications',
    description: 'Monitor outbound customer messaging, delivery states, and operational alerts.',
    accentColor: '#6366f1',
    icon: Megaphone,
    aliases: ['communications', 'messages', 'notifications', 'whatsapp', 'email'],
    modules: [
      {
        id: 'communications-inbox',
        hubId: 'hub-communications',
        label: 'Communications Inbox',
        description: 'Track SMS, WhatsApp, and email logs with delivery states and failures.',
        icon: Megaphone,
        routeViewId: 'communications-inbox',
        aliases: ['messages', 'whatsapp inbox', 'sms', 'email'],
        badgeKey: 'pendingCommunications',
        badgeTone: 'warning',
        badgeSuffix: 'pending',
        badgeAriaSuffix: 'pending or failed messages',
      },
      {
        id: 'notifications',
        hubId: 'hub-communications',
        label: 'Notification Centre',
        description: 'Manage system alerts, due reminders, failures, and alert rules.',
        icon: Bell,
        routeViewId: 'notifications',
        queryParams: { tab: 'inbox' },
        aliases: ['alerts', 'notifications', 'reminders'],
        badgeKey: 'unreadNotifications',
        badgeTone: 'warning',
        badgeSuffix: 'unread',
        badgeAriaSuffix: 'unread notifications',
        badgeRouteQuery: { tab: 'inbox', filter: 'unread' },
      },
    ],
  },
  {
    id: 'hub-analytics-reports',
    slug: 'analytics-reports',
    title: 'Analytics',
    description: 'Inspect financial statements, BI insights, sales trends, and KPI benchmarks.',
    accentColor: '#6366f1',
    icon: BarChart3,
    aliases: ['analytics', 'analytics & reports', 'reports', 'BI', 'KPI'],
    modules: [
      {
        id: 'reports',
        hubId: 'hub-analytics-reports',
        label: 'Financial Reports',
        description: 'Generate profit and loss, balance sheet, cash flow, and trial balance reports.',
        icon: BarChart3,
        routeViewId: 'reports',
        aliases: ['reports', 'financial statements', 'trial balance'],
      },
      {
        id: 'bi-dashboard',
        hubId: 'hub-analytics-reports',
        label: 'BI & Forecasting Suite',
        description: 'Executive BI, cash-flow forecasts, production demand, customer/supplier scoring, machine efficiency, and pricing scenarios.',
        icon: Gauge,
        routeViewId: 'bi-dashboard',
        aliases: ['analytics', 'insights', 'business intelligence', 'forecasting', 'cash flow', 'machine efficiency', 'scenario'],
      },
      {
        id: 'customer-intelligence',
        hubId: 'hub-analytics-reports',
        label: 'Customer Intelligence',
        description: 'Customer 360 profitability, explainable health scoring, reorder predictions, risk radar, and retention follow-ups.',
        icon: Users,
        routeViewId: 'customer-intelligence',
        aliases: ['customer 360', 'retention', 'profitability', 'churn risk', 'reorder radar', 'health score'],
      },
      {
        id: 'sales-trends',
        hubId: 'hub-analytics-reports',
        label: 'Sales Trends',
        description: 'Analyze revenue patterns, product mix, and period comparisons.',
        icon: TrendingUp,
        routeViewId: 'sales-trends',
        aliases: ['trends', 'sales analysis'],
      },
      {
        id: 'kpi-scorecard',
        hubId: 'hub-analytics-reports',
        label: 'KPI Scorecard',
        description: 'Monitor key operational and financial benchmarks against targets.',
        icon: Target,
        routeViewId: 'kpi-scorecard',
        aliases: ['kpi', 'scorecard', 'targets'],
      },
    ],
  },
  {
    id: 'hub-administration',
    slug: 'administration',
    title: 'Administration',
    description: 'Configure system settings, users and access, AI tools, and platform health.',
    accentColor: '#64748b',
    icon: Settings,
    aliases: ['administration', 'admin', 'settings', 'users', 'security'],
    modules: [
      {
        id: 'system-admin',
        hubId: 'hub-administration',
        label: 'System Administration',
        description: 'Manage tenant licensing, subscription plans, and system controls.',
        icon: Cog,
        routeViewId: 'system-admin',
        aliases: ['admin', 'system', 'subscription'],
      },
      {
        id: 'ai-agent',
        hubId: 'hub-administration',
        label: 'AI Assistant',
        description: 'Automate document OCR and assist the ledger with AI guidance.',
        icon: Sparkles,
        routeViewId: 'ai-agent',
        aliases: ['AI', 'assistant', 'OCR'],
      },
      {
        id: 'access-control',
        hubId: 'hub-administration',
        label: 'Users & Access Management',
        description: 'Manage users, roles, permissions, and multi-company access.',
        icon: ShieldCheck,
        routeViewId: 'access-control',
        aliases: ['users', 'roles', 'companies', 'permissions', 'RBAC'],
      },
      {
        id: 'settings',
        hubId: 'hub-administration',
        label: 'Master Settings Centre',
        description: 'Configure company details, fiscal years, currencies, and preferences.',
        icon: Settings,
        routeViewId: 'settings',
        aliases: ['settings', 'configuration', 'preferences'],
      },
      {
        id: 'health',
        hubId: 'hub-administration',
        label: 'System Health & Diagnostics',
        description: 'Inspect service health, database status, and runtime diagnostics.',
        icon: Activity,
        routeViewId: 'health',
        aliases: ['health', 'diagnostics', 'telemetry'],
      },
    ],
  },
];

export const BUSINESS_HUB_BY_ID: Map<string, BusinessHubDefinition> = new Map(
  BUSINESS_HUBS.map(hub => [hub.id, hub] as const)
);

export const BUSINESS_HUB_BY_SLUG: Map<string, BusinessHubDefinition> = new Map(
  BUSINESS_HUBS.map(hub => [hub.slug, hub] as const)
);

export const ALL_HUB_MODULES: HubModuleDefinition[] = BUSINESS_HUBS.flatMap(hub => hub.modules);

export const GLOBAL_ITEM_BY_ID: Map<string, GlobalWorkspaceItem> = new Map(
  GLOBAL_WORKSPACE_ITEMS.map(item => [item.id, item] as const)
);

export function canAccessHubModule(module: HubModuleDefinition, permissions: string[]): boolean {
  if (permissions.length === 0) return true;
  if (module.requiredPermission !== undefined) {
    if (module.requiredPermission === null) return true;
    return permissions.includes(module.requiredPermission);
  }
  return canAccessView(module.routeViewId, permissions);
}

export function getAuthorizedGlobalItems(permissions: string[]): GlobalWorkspaceItem[] {
  return GLOBAL_WORKSPACE_ITEMS.filter(item => canAccessView(item.routeViewId, permissions));
}

export function getAuthorizedModulesForHub(
  hubId: string,
  permissions: string[]
): HubModuleDefinition[] {
  const hub = BUSINESS_HUB_BY_ID.get(hubId);
  if (!hub) return [];
  return hub.modules.filter(mod => canAccessHubModule(mod, permissions));
}

export function getAuthorizedHubs(permissions: string[]): BusinessHubDefinition[] {
  return BUSINESS_HUBS.map(hub => ({
    ...hub,
    modules: hub.modules.filter(mod => canAccessHubModule(mod, permissions)),
  })).filter(hub => hub.modules.length > 0);
}

export function isHubViewId(viewId: string): boolean {
  return BUSINESS_HUB_BY_ID.has(viewId);
}

/**
 * Resolve which Business Hub owns the currently active Level 3 view (or Level 2 hub).
 * Accounts for tab-scoped views (`finance-controls?tab=expenses`).
 */
export function resolveHubForView(
  viewId: string,
  query?: WorkspaceRouteQuery
): { hub: BusinessHubDefinition; module: HubModuleDefinition | null } | null {
  const directHub = BUSINESS_HUB_BY_ID.get(viewId);
  if (directHub) {
    return { hub: directHub, module: null };
  }

  // Exact route + tab match first (for Purchase Orders and Expenses)
  if (query?.tab) {
    for (const hub of BUSINESS_HUBS) {
      const exact = hub.modules.find(
        m => m.routeViewId === viewId && m.queryParams?.tab === query.tab
      );
      if (exact) return { hub, module: exact };
    }
  }

  for (const hub of BUSINESS_HUBS) {
    const match = hub.modules.find(
      m => m.routeViewId === viewId || m.routeAliases?.includes(viewId)
    );
    if (match) return { hub, module: match };
  }

  return null;
}

export interface ResolvedModuleBadge {
  count: number;
  suffix?: string;
  tone: NavBadgeTone;
  ariaSuffix: string;
  isWarning: boolean;
  routeQuery?: WorkspaceRouteQuery;
}

export function resolveModuleBadge(
  module: HubModuleDefinition,
  counts: NavigationBadgeCounts
): ResolvedModuleBadge | null {
  if (module.badgeKey) {
    const primary = counts[module.badgeKey];
    if (typeof primary === 'number' && primary > 0) {
      const tone = module.badgeTone ?? 'neutral';
      return {
        count: primary,
        suffix: module.badgeSuffix,
        tone,
        ariaSuffix: module.badgeAriaSuffix ?? module.badgeSuffix ?? 'items',
        isWarning: tone === 'warning' || tone === 'danger',
        routeQuery: module.badgeRouteQuery,
      };
    }
  }

  if (module.fallbackBadgeKey) {
    const fallback = counts[module.fallbackBadgeKey];
    if (typeof fallback === 'number' && fallback > 0) {
      return {
        count: fallback,
        suffix: module.fallbackBadgeSuffix,
        tone: 'neutral',
        ariaSuffix: module.fallbackBadgeSuffix ? `${module.fallbackBadgeSuffix} items` : 'items',
        isWarning: false,
      };
    }
  }

  return null;
}

/**
 * Sum significant actionable alert counts for a hub (permission-aware).
 */
export function getHubActionableBadgeCount(
  hubId: string,
  permissions: string[],
  counts: NavigationBadgeCounts
): { count: number; tone: NavBadgeTone } {
  const modules = getAuthorizedModulesForHub(hubId, permissions);
  let total = 0;
  let hasWarning = false;
  let hasSuccess = false;

  for (const mod of modules) {
    const resolved = resolveModuleBadge(mod, counts);
    if (!resolved) continue;
    total += resolved.count;
    if (resolved.isWarning) hasWarning = true;
    else if (resolved.tone === 'success') hasSuccess = true;
  }

  return {
    count: total,
    tone: hasWarning ? 'warning' : hasSuccess ? 'success' : 'neutral',
  };
}

export interface NavigationSearchResult {
  kind: 'global' | 'hub' | 'module';
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  routeViewId: string;
  queryParams?: WorkspaceRouteQuery;
  parentHubId?: string;
  parentHubTitle?: string;
}

export function searchNavigation(
  rawQuery: string,
  permissions: string[]
): NavigationSearchResult[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const scored: Array<{ result: NavigationSearchResult; score: number; order: number }> = [];
  let order = 0;

  const scoreItem = (
    label: string,
    description: string,
    aliases: string[] | undefined,
    kind: NavigationSearchResult['kind']
  ): number | null => {
    const l = label.toLowerCase();
    const d = description.toLowerCase();
    const aliasExact = aliases?.some(a => a.toLowerCase() === q);
    const aliasStart = aliases?.some(a => a.toLowerCase().startsWith(q));
    const aliasIncludes = aliases?.some(a => a.toLowerCase().includes(q));

    let base = -1;
    if (l === q) base = 100;
    else if (l.startsWith(q)) base = 85;
    else if (aliasExact) base = 80;
    else if (l.includes(q)) base = 70;
    else if (aliasStart) base = 65;
    else if (aliasIncludes) base = 55;
    else if (d.includes(q)) base = 30;

    if (base < 0) return null;
    // Slight preference for direct destinations (modules/globals) when query matches a module name/description
    const kindBonus = kind === 'module' ? 4 : kind === 'global' ? 2 : 0;
    return base + kindBonus;
  };

  for (const item of getAuthorizedGlobalItems(permissions)) {
    const score = scoreItem(item.label, item.description, item.aliases, 'global');
    if (score !== null) {
      scored.push({
        score,
        order: order++,
        result: {
          kind: 'global',
          id: item.id,
          label: item.label,
          description: item.description,
          icon: item.icon,
          routeViewId: item.routeViewId,
        },
      });
    }
  }

  for (const hub of getAuthorizedHubs(permissions)) {
    const hubScore = scoreItem(hub.title, hub.description, hub.aliases, 'hub');
    if (hubScore !== null) {
      scored.push({
        score: hubScore,
        order: order++,
        result: {
          kind: 'hub',
          id: hub.id,
          label: hub.title,
          description: hub.description,
          icon: hub.icon,
          routeViewId: hub.id,
        },
      });
    }

    for (const mod of hub.modules) {
      const modScore = scoreItem(mod.label, mod.description, mod.aliases, 'module');
      if (modScore !== null) {
        scored.push({
          score: modScore,
          order: order++,
          result: {
            kind: 'module',
            id: mod.id,
            label: mod.label,
            description: mod.description,
            icon: mod.icon,
            routeViewId: mod.routeViewId,
            queryParams: mod.queryParams,
            parentHubId: hub.id,
            parentHubTitle: hub.title,
          },
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map(entry => entry.result);
}
