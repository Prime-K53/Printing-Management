-- Add Assessment Type, Pricing Model, Expected Candidates, Production Actuals/Wastage,
-- and Completion Receipt columns to Printing Contracts & Milestones.

ALTER TABLE printing_contracts
  ADD COLUMN IF NOT EXISTS expected_candidates INTEGER CHECK (expected_candidates IS NULL OR expected_candidates >= 0),
  ADD COLUMN IF NOT EXISTS assessment_type_id VARCHAR(80),
  ADD COLUMN IF NOT EXISTS assessment_type_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS pricing_model VARCHAR(32),
  ADD COLUMN IF NOT EXISTS charge_per_candidate NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS print_sides VARCHAR(32);

ALTER TABLE contract_assessment_milestones
  ADD COLUMN IF NOT EXISTS learners_count INTEGER CHECK (learners_count IS NULL OR learners_count >= 0),
  ADD COLUMN IF NOT EXISTS pages_per_learner INTEGER CHECK (pages_per_learner IS NULL OR pages_per_learner >= 1),
  ADD COLUMN IF NOT EXISTS sheets_per_learner INTEGER CHECK (sheets_per_learner IS NULL OR sheets_per_learner >= 1),
  ADD COLUMN IF NOT EXISTS actual_pages_per_learner INTEGER CHECK (actual_pages_per_learner IS NULL OR actual_pages_per_learner >= 1),
  ADD COLUMN IF NOT EXISTS actual_sheets_per_learner INTEGER CHECK (actual_sheets_per_learner IS NULL OR actual_sheets_per_learner >= 1),
  ADD COLUMN IF NOT EXISTS waste_sheets NUMERIC(19, 6) NOT NULL DEFAULT 0 CHECK (waste_sheets >= 0),
  ADD COLUMN IF NOT EXISTS waste_pages NUMERIC(19, 6) NOT NULL DEFAULT 0 CHECK (waste_pages >= 0),
  ADD COLUMN IF NOT EXISTS completion_receipt_number VARCHAR(64);
