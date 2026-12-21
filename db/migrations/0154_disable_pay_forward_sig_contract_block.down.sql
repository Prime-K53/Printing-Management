-- Restore default blocking policy for Schools — Pay Forward Scheme (SIG)
UPDATE customer_agreement_policies
   SET requires_executed_contract = TRUE,
       block_sales_orders = TRUE,
       block_credit_invoices = TRUE,
       updated_at = NOW()
 WHERE supply_arrangement = 'pay_forward_sig'
    OR policy_name = 'Schools — Pay Forward Scheme (SIG)';
