-- Additive mirror support; protected sync records keep their optional wire fields.
ALTER TABLE fund_entries
  ADD COLUMN personal_amount numeric,
  ADD COLUMN is_return boolean NOT NULL DEFAULT false,
  ADD COLUMN rate_home numeric,
  ADD COLUMN home_currency text,
  ADD CONSTRAINT fund_entry_personal_amount_valid CHECK
    (personal_amount IS NULL OR (type = 'expense' AND personal_amount >= 0 AND personal_amount <= amount)),
  ADD CONSTRAINT fund_entry_return_valid CHECK
    (NOT is_return OR (type = 'expense' AND source IS NOT NULL AND source = 'me' AND personal_amount IS NULL)),
  ADD CONSTRAINT fund_entry_home_conversion_valid CHECK
    ((rate_home IS NULL AND home_currency IS NULL) OR
     (rate_home IS NOT NULL AND rate_home > 0 AND home_currency IS NOT NULL AND home_currency ~ '^[A-Z]{3}$'));
