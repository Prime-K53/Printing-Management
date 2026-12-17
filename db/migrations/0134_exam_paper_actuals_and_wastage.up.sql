-- Store planned sheets_per_learner plus actual production quantities & wastage
-- recorded upon completing an examination class pack production run.

ALTER TABLE exam_papers
  ADD COLUMN IF NOT EXISTS sheets_per_learner INTEGER CHECK (sheets_per_learner IS NULL OR sheets_per_learner > 0),
  ADD COLUMN IF NOT EXISTS waste_pages NUMERIC(19, 6) NOT NULL DEFAULT 0.000000 CHECK (waste_pages >= 0),
  ADD COLUMN IF NOT EXISTS actual_pages_per_learner INTEGER CHECK (actual_pages_per_learner IS NULL OR actual_pages_per_learner > 0),
  ADD COLUMN IF NOT EXISTS actual_sheets_per_learner INTEGER CHECK (actual_sheets_per_learner IS NULL OR actual_sheets_per_learner > 0);
