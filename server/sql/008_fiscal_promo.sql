-- 008: Add one admin-only digital promo SKU for an actual 10 RUB CloudKassir test.
-- Idempotent schema change. Does not create paid orders, alter lesson numbers,
-- delete rows or turn on any payment gateway. Apply before enabling the smoke route.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid='public.order_items'::regclass
    AND conname='order_items_sku_check'
    AND pg_get_constraintdef(oid) LIKE '%promo_carbon_care%'
 ) THEN
  ALTER TABLE public.order_items DROP CONSTRAINT IF EXISTS order_items_sku_check;
  ALTER TABLE public.order_items ADD CONSTRAINT order_items_sku_check
   CHECK (sku IN (
    'video_lesson','carbon_helmet','carbon_spoon','carbon_knife','promo_carbon_care'
   ));
 END IF;
END $$;
COMMIT;
