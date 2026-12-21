-- Disable the blocking contract requirement for Schools — Pay Forward Scheme (SIG)
-- so quotes, sales orders, and credit invoices are no longer blocked when no executed
-- Payment Agreement Contract is on file.
UPDATE customer_agreement_policies
   SET requires_executed_contract = FALSE,
       block_quotes = FALSE,
       block_sales_orders = FALSE,
       block_credit_invoices = FALSE,
       block_cash_sales = FALSE,
       updated_at = NOW()
 WHERE supply_arrangement = 'pay_forward_sig'
    OR policy_name = 'Schools — Pay Forward Scheme (SIG)';
