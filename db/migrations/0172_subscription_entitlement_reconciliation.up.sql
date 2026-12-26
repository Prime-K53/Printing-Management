-- Phase 2B-2.1: Reconcile canonical subscription entitlements against the
-- approved Phase 0 commercial package matrix without altering migration 0163.
--
-- Non-destructive & additive:
--   - Inserts new canonical keys with ON CONFLICT (key) DO NOTHING.
--   - Merges new keys into Gold / Diamond subscription_plans.features via ||
--     so any existing custom overrides or add-ons remain intact.
--   - Silver plan features are NOT expanded here.
--   - `printing.exams.basic` is intentionally NOT enabled in Gold base pending
--     commercial sign-off (matrix marks basic exam orders as "optional add-on").

INSERT INTO subscription_entitlements (
  key, display_name, category, tier_group, is_universal, dependencies, description
)
VALUES
  (
    'inventory.advanced',
    'Advanced Inventory, Transfers & Stock Counts',
    'inventory',
    'gold',
    FALSE,
    '["inventory.core"]'::JSONB,
    'Item variants, variant BOMs, full item workspace, supplier history, inter-warehouse transfers, stock counts, damage/scrap write-offs, and read-only FIFO valuation/lot listing.'
  ),
  (
    'tax.compliance',
    'Tax Account Mappings & Filing Periods',
    'finance',
    'gold',
    FALSE,
    '["finance.core"]'::JSONB,
    'Tax account mappings, filing period workflows, and draft compliance summaries.'
  ),
  (
    'printing.shifts',
    'Machine Shift Calendars & Downtime',
    'printing',
    'gold',
    FALSE,
    '["printing.core"]'::JSONB,
    'Machine shift calendars and downtime event tracking.'
  ),
  (
    'printing.contracts',
    'Standard Printing Retainer Contracts',
    'printing',
    'gold',
    FALSE,
    '["printing.core","customer_advances.core"]'::JSONB,
    'Standard prepaid school/institutional printing retainer contracts (GL 2300).'
  ),
  (
    'printing.contracts.enterprise',
    'Enterprise Contract Amendments & SIG Recovery',
    'printing',
    'diamond',
    FALSE,
    '["printing.contracts"]'::JSONB,
    'Retainer amendments, assessment change approvals, legal template sign-off, multi-zone SIG authorisation, 14-day recovery clock, 10% interest, and school locations.'
  ),
  (
    'printing.exams.basic',
    'Basic Examination Orders (Optional Add-On)',
    'printing',
    'gold',
    FALSE,
    '["printing.core"]'::JSONB,
    'Basic exam order entry and listing only; confidential batching, QC, group workflows, and reconciliation require Diamond printing.exams. Not included in Gold base pending commercial sign-off.'
  ),
  (
    'customers.departments',
    'Customer Departments & Consolidated Statements',
    'sales',
    'diamond',
    FALSE,
    '["sales.crm"]'::JSONB,
    'Customer department hierarchies and consolidated parent-customer statements.'
  ),
  (
    'customers.reseller_permits',
    'Reseller Permits',
    'sales',
    'diamond',
    FALSE,
    '["sales.core"]'::JSONB,
    'Customer reseller permit registry and exemption tracking (backend gated).'
  ),
  (
    'documents.control',
    'Document Versioning, Approval & Retention Control',
    'documents',
    'diamond',
    FALSE,
    '["documents.vault"]'::JSONB,
    'Controlled document versioning, approval workflows, retention policies, and retention purges.'
  ),
  (
    'notifications.rules',
    'Notification Rules Engine & Scheduled Alerts',
    'growth',
    'diamond',
    FALSE,
    '["core.consent_suppression"]'::JSONB,
    'Configurable notification rules engine and manual reconciliation triggers.'
  )
ON CONFLICT (key) DO NOTHING;

-- Gold plan: additive merge of reconciled Gold-included keys only.
-- Note: `printing.exams.basic` is intentionally excluded from Gold base
-- (default-deny pending commercial decision on base vs paid add-on).
UPDATE subscription_plans
   SET features = COALESCE(features, '{}'::JSONB) || jsonb_build_object(
         'inventory.advanced', true,
         'tax.compliance', true,
         'printing.shifts', true,
         'printing.contracts', true
       ),
       updated_at = NOW()
 WHERE slug = 'gold';

-- Diamond plan: additive merge of all reconciled Gold + Diamond keys.
UPDATE subscription_plans
   SET features = COALESCE(features, '{}'::JSONB) || jsonb_build_object(
         'inventory.advanced', true,
         'tax.compliance', true,
         'printing.shifts', true,
         'printing.contracts', true,
         'printing.contracts.enterprise', true,
         'printing.exams.basic', true,
         'customers.departments', true,
         'customers.reseller_permits', true,
         'documents.control', true,
         'notifications.rules', true
       ),
       updated_at = NOW()
 WHERE slug = 'diamond';
