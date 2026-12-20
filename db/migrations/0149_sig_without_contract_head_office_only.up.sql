-- Allow SIG authorisations, interest accruals/transactions, and recovery events
-- to be recorded for schools with head-office balances even when they have no
-- contract agreement on file.

ALTER TABLE contract_sig_authorisations
  ALTER COLUMN agreement_id DROP NOT NULL;

ALTER TABLE contract_interest_accruals
  ALTER COLUMN agreement_id DROP NOT NULL;

ALTER TABLE contract_interest_transactions
  ALTER COLUMN agreement_id DROP NOT NULL;

ALTER TABLE contract_debt_recovery_events
  ALTER COLUMN agreement_id DROP NOT NULL;
