-- 0044: cash on delivery fee stored on the order. There are two 0043 files
-- (manual receipts and payment events); this uses the next free number.
-- Default 0 so existing orders are unchanged.

ALTER TABLE orders ADD COLUMN cod_fee_cents INTEGER NOT NULL DEFAULT 0;
