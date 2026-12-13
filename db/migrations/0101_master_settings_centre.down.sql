-- Down Migration 0101: Revert Master Settings & Configuration Centre schema additions
DROP TABLE IF EXISTS transport_cost_rates;
DROP TABLE IF EXISTS pricing_rules;
DROP TABLE IF EXISTS profit_markup_rules;
DROP TABLE IF EXISTS finishing_options;
DROP TABLE IF EXISTS units_of_measure;
DROP TABLE IF EXISTS warehouses;
DROP TABLE IF EXISTS payment_accounts_config;

DO $$
DECLARE
  c_name text;
BEGIN
  UPDATE companies
     SET theme = CASE WHEN theme = 'dark' THEN 'midnight' ELSE 'classic' END
   WHERE theme NOT IN ('classic', 'slate', 'midnight');

  FOR c_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'companies'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%theme%'
  LOOP
    EXECUTE format('ALTER TABLE companies DROP CONSTRAINT %I', c_name);
  END LOOP;
  ALTER TABLE companies
    ADD CONSTRAINT companies_theme_check
    CHECK (theme IN ('classic', 'slate', 'midnight'));
END
$$;

ALTER TABLE companies
  DROP COLUMN IF EXISTS accent_color,
  DROP COLUMN IF EXISTS tagline,
  DROP COLUMN IF EXISTS registration_number,
  DROP COLUMN IF EXISTS postal_address,
  DROP COLUMN IF EXISTS date_format,
  DROP COLUMN IF EXISTS locale;
