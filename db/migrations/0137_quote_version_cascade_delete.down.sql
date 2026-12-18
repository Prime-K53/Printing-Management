-- Restore the unconditional append-only guard from migration 0078.
CREATE OR REPLACE FUNCTION prevent_quote_version_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'quote_versions is append-only; versions cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;
