-- Revert nullable agreement_id on SIG recovery tables (only safe when no NULLs exist)
ALTER TABLE contract_debt_recovery_events
  ALTER COLUMN agreement_id SET NOT NULL;

ALTER TABLE contract_interest_transactions
  ALTER COLUMN agreement_id SET NOT NULL;

ALTER TABLE contract_interest_accruals
  ALTER COLUMN agreement_id SET NOT NULL;

ALTER TABLE contract_sig_authorisations
  ALTER COLUMN agreement_id SET NOT NULL;
