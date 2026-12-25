-- Additive mirror support. Older records keep an unknown payment method.
-- Protected payloads carry the optional field without plaintext projections.
ALTER TABLE transactions
  ADD COLUMN payment_method text,
  ADD CONSTRAINT transaction_payment_method_valid CHECK
    (payment_method IS NULL OR (type = 'expense' AND payment_method IN ('card', 'cash')));
