-- Product supplier for the per-supplier export, and order notes/tags for the order page.
ALTER TABLE products ADD COLUMN supplier TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN tags TEXT NOT NULL DEFAULT '';
