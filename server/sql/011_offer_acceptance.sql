-- 011: keep immutable timestamp and version reference for accepted public offer.
-- Personal-data and marketing consent timestamps already live in orders.
ALTER TABLE orders
 ADD COLUMN IF NOT EXISTS offer_accepted_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS offer_version TEXT;
COMMENT ON COLUMN orders.offer_accepted_at IS 'Timestamp of explicit acceptance of the public offer during checkout';
COMMENT ON COLUMN orders.offer_version IS 'Published public offer version shown to the buyer';
