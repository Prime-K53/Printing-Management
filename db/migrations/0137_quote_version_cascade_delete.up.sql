-- Allow quote_versions rows to be cascade-deleted when their parent quote is
-- deleted (quoteService.deleteQuote), while keeping versions append-only for
-- every other path. Previously the immutability trigger (0078) fired on the
-- ON DELETE CASCADE from quotes, so DELETE /quotes/:id always failed with
-- P0001 and surfaced as a 500.
--
-- A version DELETE is allowed only when:
--   * the deleting transaction set app.allow_quote_version_delete = 'on'
--     (tx-local, set by quoteService.deleteQuote), or
--   * the parent quote row no longer exists (FK cascade in progress).
-- UPDATEs remain unconditionally blocked.

CREATE OR REPLACE FUNCTION prevent_quote_version_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.allow_quote_version_delete', true) = 'on' THEN
      RETURN OLD;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM quotes WHERE company_id = OLD.company_id AND id = OLD.quote_id
    ) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'quote_versions is append-only; versions cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;
