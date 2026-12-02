-- 009: Persist only the guarded digital-promo bank checkout URL to allow
-- an admin to reopen a previously created T-Bank payment without calling Init again.
-- Existing orders may have NULL; do not manufacture a URL from PaymentId.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.orders
 ADD COLUMN IF NOT EXISTS smoke_payment_url TEXT;
COMMIT;
