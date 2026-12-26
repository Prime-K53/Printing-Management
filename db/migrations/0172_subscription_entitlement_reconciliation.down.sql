-- Reversible rollback for Phase 2B-2.1 entitlement reconciliation.
-- Removes only the entitlement keys introduced in 0172 without touching
-- pre-existing plan features or subscription data.

UPDATE subscription_plans
   SET features = COALESCE(features, '{}'::JSONB)
                    - 'inventory.advanced'
                    - 'tax.compliance'
                    - 'printing.shifts'
                    - 'printing.contracts'
                    - 'printing.contracts.enterprise'
                    - 'printing.exams.basic'
                    - 'customers.departments'
                    - 'customers.reseller_permits'
                    - 'documents.control'
                    - 'notifications.rules',
       updated_at = NOW()
 WHERE slug IN ('gold', 'diamond');

DELETE FROM subscription_entitlements
 WHERE key IN (
   'inventory.advanced',
   'tax.compliance',
   'printing.shifts',
   'printing.contracts',
   'printing.contracts.enterprise',
   'printing.exams.basic',
   'customers.departments',
   'customers.reseller_permits',
   'documents.control',
   'notifications.rules'
 );
