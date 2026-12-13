DROP TRIGGER IF EXISTS trg_financial_years_updated_at ON financial_years;
DROP FUNCTION IF EXISTS fn_financial_years_touch_updated_at();
DROP POLICY IF EXISTS p_financial_years_isolation ON financial_years;
DROP TABLE IF EXISTS financial_years;
