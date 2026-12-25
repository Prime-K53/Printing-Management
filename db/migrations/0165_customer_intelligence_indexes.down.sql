-- Down migration 0165: Remove Customer Intelligence snapshot table and additive indexes.

DROP INDEX IF EXISTS idx_credit_memos_cust_intel_date;
DROP INDEX IF EXISTS idx_customer_advances_cust_intel_status;
DROP INDEX IF EXISTS idx_payment_allocations_cust_intel_inv;
DROP INDEX IF EXISTS idx_delivery_notes_cust_intel_date;
DROP INDEX IF EXISTS idx_printing_jobs_cust_intel_date;
DROP INDEX IF EXISTS idx_sales_orders_cust_intel_date;
DROP INDEX IF EXISTS idx_quotes_cust_intel_status;
DROP INDEX IF EXISTS idx_invoice_lines_cust_intel_item;
DROP INDEX IF EXISTS idx_invoices_cust_intel_date;
DROP INDEX IF EXISTS idx_cust_intel_snap_lookup;
DROP TABLE IF EXISTS customer_intelligence_snapshots;
