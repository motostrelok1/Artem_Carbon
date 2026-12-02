// Only purchasers with at least one currently PAID order.
// Admin session required for any route returning this personal data.
const paidBuyersFrom=`
 FROM customers c
 JOIN LATERAL (
  SELECT COUNT(*)::int AS orders_count,COALESCE(SUM(o.amount_kopecks),0)::text AS total_kopecks,
         MIN(o.paid_at) AS first_paid_at,MAX(o.paid_at) AS last_paid_at,
         STRING_AGG(o.id::text, ', ' ORDER BY o.paid_at DESC,o.id DESC) AS order_ids
  FROM orders o WHERE o.customer_id=c.id AND o.status='paid'
 ) s ON s.orders_count>0
 LEFT JOIN LATERAL (
  SELECT o.buyer_last_name,o.buyer_first_name,o.buyer_patronymic,
         o.buyer_phone,o.buyer_instagram
  FROM orders o
  WHERE o.customer_id=c.id AND o.status='paid'
   AND (o.buyer_last_name IS NOT NULL OR o.buyer_phone IS NOT NULL)
  ORDER BY o.paid_at DESC,o.id DESC LIMIT 1
 ) info ON true
 WHERE ($1::text='' OR c.email ILIKE '%'||$1||'%' OR
  COALESCE(info.buyer_last_name,'') ILIKE '%'||$1||'%' OR
  COALESCE(info.buyer_first_name,'') ILIKE '%'||$1||'%' OR
  COALESCE(info.buyer_patronymic,'') ILIKE '%'||$1||'%' OR
  COALESCE(info.buyer_phone,'') ILIKE '%'||$1||'%')
`;
export const paidBuyerCountSql=`SELECT COUNT(*)::int AS total ${paidBuyersFrom}`;
export const paidBuyerRowsSql=`SELECT
 c.id::text AS customer_id,c.email,
 info.buyer_last_name,info.buyer_first_name,info.buyer_patronymic,
 info.buyer_phone,info.buyer_instagram,
 s.orders_count,s.total_kopecks,s.first_paid_at,s.last_paid_at,s.order_ids,
 COALESCE((
  SELECT SUM(i.quantity)::int
  FROM orders o JOIN order_items i ON i.order_id=o.id
  WHERE o.customer_id=c.id AND o.status='paid' AND i.sku='video_lesson'
 ),0) AS lesson_quantity,
 COALESCE((
  SELECT STRING_AGG(t.sku || ' × ' || t.qty::text, '; ' ORDER BY t.sku)
  FROM (
   SELECT i.sku, SUM(i.quantity)::int AS qty
   FROM orders o JOIN order_items i ON i.order_id=o.id
   WHERE o.customer_id=c.id AND o.status='paid'
   GROUP BY i.sku
  ) t
 ),'') AS purchased_products
 ${paidBuyersFrom}
 ORDER BY s.last_paid_at DESC,c.id DESC LIMIT $2 OFFSET $3`;
export const paidLessonNumbersSql=`
 SELECT c.email,o.id::text AS order_id,p.number,o.paid_at
 FROM lesson_number_pool p
 JOIN orders o ON o.id=p.order_id
 JOIN customers c ON c.id=o.customer_id
 WHERE o.status='paid' AND p.voided_at IS NULL
 ORDER BY c.email,o.paid_at,p.number
`;
export function normalizeBuyer(row){
 return {
  customerId:row.customer_id,email:row.email,
  lastName:row.buyer_last_name||'',firstName:row.buyer_first_name||'',
  patronymic:row.buyer_patronymic||'',phone:row.buyer_phone||'',
  instagram:row.buyer_instagram||'',orders:Number(row.orders_count),
  paidKopecks:Number(row.total_kopecks),firstPaidAt:row.first_paid_at,
  lastPaidAt:row.last_paid_at,lessonQuantity:Number(row.lesson_quantity),
  products:row.purchased_products||'',orderIds:row.order_ids||''
 };
}


export const paidOrderRowsSql=String.raw`
 SELECT o.id::text AS order_id,c.email,o.paid_at,o.amount_kopecks::text,
  STRING_AGG(i.sku||' × '||i.quantity::text,'; ' ORDER BY i.sku) AS products
 FROM orders o
 JOIN customers c ON c.id=o.customer_id
 JOIN order_items i ON i.order_id=o.id
 WHERE o.status='paid'
 GROUP BY o.id,c.email,o.paid_at,o.amount_kopecks
 ORDER BY o.paid_at DESC,o.id DESC
`;
