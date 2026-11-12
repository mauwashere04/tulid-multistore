-- Manual bank transfer / e-wallet proof on the order. Accounts themselves live in settings.
ALTER TABLE orders ADD COLUMN transfer_reference TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN transfer_proof_key TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN transfer_review TEXT NOT NULL DEFAULT '';
