ALTER TABLE exam_papers
  DROP COLUMN IF EXISTS actual_sheets_per_learner,
  DROP COLUMN IF EXISTS actual_pages_per_learner,
  DROP COLUMN IF EXISTS waste_pages,
  DROP COLUMN IF EXISTS sheets_per_learner;
