ALTER TABLE contract_assessment_milestones
  DROP COLUMN IF EXISTS completion_receipt_number,
  DROP COLUMN IF EXISTS waste_pages,
  DROP COLUMN IF EXISTS waste_sheets,
  DROP COLUMN IF EXISTS actual_sheets_per_learner,
  DROP COLUMN IF EXISTS actual_pages_per_learner,
  DROP COLUMN IF EXISTS sheets_per_learner,
  DROP COLUMN IF EXISTS pages_per_learner,
  DROP COLUMN IF EXISTS learners_count;

ALTER TABLE printing_contracts
  DROP COLUMN IF EXISTS print_sides,
  DROP COLUMN IF EXISTS charge_per_candidate,
  DROP COLUMN IF EXISTS pricing_model,
  DROP COLUMN IF EXISTS assessment_type_name,
  DROP COLUMN IF EXISTS assessment_type_id,
  DROP COLUMN IF EXISTS expected_candidates;
