-- 0043: a receipt image for a manual transfer (GCash or bank) while it waits for review.
-- Additive. Null until the shopper uploads one.

ALTER TABLE pending_payments ADD COLUMN receipt_key TEXT;
