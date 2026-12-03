import express from 'express';
import pg from 'pg';
import {randomUUID,createHmac,scryptSync,timingSafeEqual} from 'node:crypto';
import {catalog,validateCart} from './catalog.js';
import {validateCourseBuyer} from './buyer-validation.js';
import {validateCheckoutConsents} from './checkout-consents.js';
import {buildInit,initPayment,validToken,getPaymentState,cancelNewPayment} from './tbank.js';
import {reserveLessonNumbers,assignLessonNumbers,voidLessonNumbers} from './lesson-numbers.js';
import {createReadStream,readFileSync,statSync} from 'node:fs';
import {lessonDeliveryReady,lessonVideoPath,verifyLessonLink,makeLessonSessionCookie,verifyLessonSession,parseVideoRange} from './lesson-access.js';
import {paidBuyerCountSql,paidBuyerRowsSql,paidLessonNumbersSql,paidOrderRowsSql,normalizeBuyer} from './buyers.js';
import {buildXlsx} from './xlsx-export.js';

const app=express();
app.disable('x-powered-by');
app.use(express.json({limit:'64kb'}));
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:10,connectionTimeoutMillis:5000});
const origin=process.env.PUBLIC_SITE_URL||'https://artemcarbon.ru';
const basePath=process.env.PUBLIC_BASE_PATH||'/';
const serverOrigin=process.env.API_PUBLIC_URL||'';
const enabled=process.env.PAYMENTS_ENABLED==='true';
const fiscalSmokeEnabled=process.env.FISCAL_SMOKE_ENABLED==='true';
const config={terminal:process.env.TBANK_TERMINAL_KEY,password:process.env.TBANK_PASSWORD,endpoint:process.env.TBANK_API_URL||'https://securepay.tinkoff.ru/v2'};
const prices=Object.fromEntries(Object.entries(catalog).map(([sku,item])=>[sku,item.price]));
function reject(res,status,message){return res.status(status).json({error:message})}
function validEmail(value){
 return typeof value==='string' && value.length<=254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
function makeReceipt(email,item){
 return {Email:email,Taxation:process.env.TBANK_TAXATION,Items:[{
  Name:catalog[item.sku].name,Quantity:item.quantity,Price:item.unitPrice,Amount:item.amount,
  Tax:process.env.TBANK_ITEM_TAX,PaymentMethod:'full_payment',
  PaymentObject:item.sku==='video_lesson'?'service':
   item.sku==='promo_carbon_care'?'intellectual_activity':'commodity'
 }]};
}
function paymentConfigured(){
 return Boolean(config.terminal&&config.password&&serverOrigin&&
  process.env.TBANK_TAXATION&&process.env.TBANK_ITEM_TAX);
}
function formatPeriod(period){
 if(period==='day')return '1 day';
 if(period==='week')return '7 days';
 if(period==='month')return '30 days';
 if(period==='all')return null;
 throw new Error('Invalid period');
}
const allowedOrigins=new Set([origin,serverOrigin].filter(Boolean));
app.use((req,res,next)=>{
 res.setHeader('Vary','Origin');
 const requestOrigin=req.headers.origin;
 if(allowedOrigins.has(requestOrigin)){
  res.setHeader('Access-Control-Allow-Origin',requestOrigin);
  res.setHeader('Access-Control-Allow-Credentials','true');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
  res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
 }
 if(req.method==='OPTIONS')return allowedOrigins.has(requestOrigin)?res.sendStatus(204):res.sendStatus(403);
 next();
});
app.get('/health',(req,res)=>res.json({status:'ok',paymentsEnabled:enabled}));
app.get('/api/public/stats',async(req,res)=>{
 try{
  const r=await pool.query('SELECT sold_lessons FROM public_lesson_sales');
  res.setHeader('Cache-Control','public,max-age=30');
  res.json({soldLessons:Number(r.rows[0].sold_lessons)});
 }catch(err){console.error('public stats failed',err);reject(res,503,'Statistics unavailable')}
});

// Real admin authentication lives exclusively on the API; the GitHub Pages
// demo password must never be used to authorize bank data.
const adminHash=process.env.ADMIN_PASSWORD_HASH||'';
const secret=process.env.SESSION_SECRET||'';
function validPassword(plain){
 const [salt,hash]=adminHash.split(':');
 if(!salt||!hash||!secret)return false;
 try{const expected=Buffer.from(hash,'hex');const actual=scryptSync(plain,salt,expected.length);return actual.length===expected.length&&timingSafeEqual(actual,expected)}catch{return false}
}
function sign(value){return createHmac('sha256',secret).update(value).digest('hex')}
function adminAuth(req,res,next){
 if(!secret)return reject(res,503,'Admin not configured');
 const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('artems_admin='));
 const token=cookie?.split('=')[1]||'';
 const parts=token.split('.');
 if(parts.length!==2)return reject(res,401,'Authentication required');
 const [body,mac]=parts;
 if(!/^[a-zA-Z0-9_-]+$/.test(body)||!/^[0-9a-f]{64}$/.test(mac))return reject(res,401,'Authentication required');
 const expected=Buffer.from(sign(body),'hex'),actual=Buffer.from(mac,'hex');
 if(!timingSafeEqual(expected,actual))return reject(res,401,'Authentication required');
 try{
  const payload=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
  if(payload.role!=='admin'||!Number.isSafeInteger(payload.exp)||payload.exp<Date.now())return reject(res,401,'Session expired');
  next();
 }catch{return reject(res,401,'Authentication required')}
}
app.get('/api/admin/session',adminAuth,(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.json({authenticated:true,expiresInSeconds:28800});
});
const attempts=new Map();
app.post('/api/admin/login',(req,res)=>{
 if(req.headers.origin!==origin)return reject(res,403,'Forbidden origin');
 const ip=req.ip||'unknown';const now=Date.now();
 const state=attempts.get(ip)||{count:0,until:0};
 if(state.until>now)return reject(res,429,'Try later');
 if(state.until!==0&&state.until<=now){state.count=0;state.until=0;}
 if(typeof req.body?.password!=='string'||!validPassword(req.body.password)){
  state.count++;state.until=state.count>=5?now+15*60*1000:0;attempts.set(ip,state);
  return reject(res,401,'Invalid credentials');
 }
 attempts.delete(ip);
 const payload=Buffer.from(JSON.stringify({role:'admin',exp:now+8*60*60*1000})).toString('base64url');
 res.setHeader('Set-Cookie','artems_admin='+payload+'.'+sign(payload)+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800');
 res.json({authenticated:true});
});
app.post('/api/admin/logout',(req,res)=>{
 if(req.headers.origin!==serverOrigin)return reject(res,403,'Forbidden origin');
 res.setHeader('Set-Cookie','artems_admin=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
 res.json({ok:true});
});
// All customer details stay server-side and are available only after adminAuth.
// Read-only dashboard: no client-side demo counters or simulated transactions.
app.get('/api/admin/overview',adminAuth,async(req,res)=>{
 try{
  const r=await pool.query(`
   SELECT (SELECT COUNT(*)::int FROM orders WHERE status='paid') AS paid_orders,
          (SELECT COUNT(DISTINCT customer_id)::int FROM orders WHERE status='paid') AS customers,
          (SELECT COALESCE(SUM(amount_kopecks),0)::bigint FROM orders WHERE status='paid') AS revenue_kopecks,
          (SELECT COUNT(*)::int FROM orders WHERE status='pending') AS pending_orders,
          (SELECT COUNT(*)::int FROM orders WHERE status='pending'
            AND provider_payment_id IS NULL AND created_at < NOW()-INTERVAL '2 minutes') AS payment_id_unconfirmed,
          (SELECT COUNT(*)::int FROM orders WHERE status='refunded') AS refunded_orders,
          (SELECT sold_lessons FROM public_lesson_sales) AS sold_lessons,
          (SELECT COUNT(*)::int FROM email_outbox WHERE state IN ('queued','sending','failed')) AS email_pending
  `);
  const x=r.rows[0];res.setHeader('Cache-Control','no-store');
  res.json(Object.fromEntries(Object.entries(x).map(([k,v])=>[k,Number(v)])));
 }catch(err){console.error('overview unavailable',err);reject(res,503,'Overview unavailable')}
});
app.get('/api/admin/orders',adminAuth,async(req,res)=>{
 const status=String(req.query.status||'all');
 if(!['all','pending','paid','cancelled','refunded'].includes(status))return reject(res,400,'Invalid status');
 const page=Number(req.query.page||1);
 if(!Number.isSafeInteger(page)||page<1||page>100000)return reject(res,400,'Invalid page');
 const limit=30;
 try{
  const [total,result]=await Promise.all([
   pool.query("SELECT COUNT(*)::int AS total FROM orders WHERE ($1::text='all' OR status=$1)",[status]),
   pool.query(`
    SELECT o.id::text AS order_id,o.status,o.created_at,o.paid_at,o.refunded_at,
      o.amount_kopecks::text,o.provider_payment_id,c.email,
      o.buyer_last_name,o.buyer_first_name,o.buyer_patronymic,
      o.buyer_phone,o.buyer_instagram,
      o.personal_data_consent_at,o.marketing_email_consent_at,o.consent_policy_version,
      (o.status='pending' AND o.provider_payment_id IS NULL AND
       o.created_at < NOW()-INTERVAL '2 minutes') AS bank_review_required,
      COALESCE((SELECT json_agg(json_build_object('sku',i.sku,'quantity',i.quantity,
      'unitPriceKopecks',i.unit_price_kopecks::text)) FROM order_items i WHERE i.order_id=o.id),'[]'::json) AS items,
      COALESCE((SELECT array_agg(p.number ORDER BY p.number) FROM lesson_number_pool p
      WHERE p.order_id=o.id AND p.voided_at IS NULL),'{}'::int[]) AS active_numbers
    FROM orders o JOIN customers c ON c.id=o.customer_id
    WHERE ($1::text='all' OR o.status=$1)
    ORDER BY o.created_at DESC,o.id DESC LIMIT $2 OFFSET $3
   `,[status,limit,(page-1)*limit])
  ]);
  res.setHeader('Cache-Control','no-store');
  res.json({total:total.rows[0].total,page,pageSize:limit,items:result.rows});
 }catch(err){console.error('orders unavailable',err);reject(res,503,'Orders unavailable')}
});
// Admin-only unpaid orders report. Bank information is the last known webhook
// or recorded reconciliation outcome, NOT a live GetState query.
app.get('/api/admin/unpaid-orders',adminAuth,async(req,res)=>{
 const status=String(req.query.status||'all'),page=Number(req.query.page||1);
 if(!['all','pending','cancelled'].includes(status)||!Number.isSafeInteger(page)||
    page<1||page>100000)return reject(res,400,'Invalid report filter');
 const pageSize=30;
 try{
  const [counts,rows]=await Promise.all([
   pool.query(`SELECT COUNT(*)::int AS total,
    COUNT(*) FILTER(WHERE status='pending')::int AS pending,
    COUNT(*) FILTER(WHERE status='cancelled')::int AS cancelled,
    COUNT(*) FILTER(WHERE status='pending' AND provider_payment_id IS NULL
      AND created_at<NOW()-INTERVAL '2 minutes')::int AS missing_payment_id,
    (SELECT COUNT(DISTINCT o.id)::int FROM orders o
      JOIN lesson_number_pool n ON n.reserved_order_id=o.id
      WHERE o.status='pending' AND n.reservation_expires_at<NOW()) AS expired_holds
    FROM orders WHERE status IN ('pending','cancelled')`),
   pool.query(`SELECT o.id::text AS order_id,o.created_at,o.status,
     o.amount_kopecks::text,c.email,o.provider_payment_id,
     COALESCE((SELECT json_agg(json_build_object('sku',i.sku,'quantity',i.quantity)
      ORDER BY i.id) FROM order_items i WHERE i.order_id=o.id),'[]'::json) AS items,
     COALESCE((SELECT array_agg(n.number ORDER BY n.number) FROM lesson_number_pool n
      WHERE n.reserved_order_id=o.id AND n.order_id IS NULL),'{}'::int[]) AS held_numbers,
     (SELECT MIN(n.reservation_expires_at) FROM lesson_number_pool n
      WHERE n.reserved_order_id=o.id AND n.order_id IS NULL) AS reservation_expires_at,
     a.bank_status AS cancellation_bank_status,a.reconciled_at AS released_at,
     r.bank_status AS recovered_bank_status,r.outcome AS recovery_outcome,
     (SELECT e.status FROM payment_events e WHERE e.order_id=o.id
      ORDER BY e.created_at DESC LIMIT 1) AS last_webhook_status,
     (o.status='pending' AND o.provider_payment_id IS NULL
      AND o.created_at<NOW()-INTERVAL '2 minutes') AS bank_review_required
    FROM orders o JOIN customers c ON c.id=o.customer_id
    LEFT JOIN lesson_reservation_release_audit a ON a.order_id=o.id
    LEFT JOIN payment_recovery_audit r ON r.order_id=o.id
    WHERE o.status IN ('pending','cancelled')
      AND ($1::text='all' OR o.status=$1)
    ORDER BY o.created_at DESC,o.id DESC LIMIT $2 OFFSET $3`,
    [status,pageSize,(page-1)*pageSize])
  ]);
  const metrics=counts.rows[0];
  const total=status==='pending'?metrics.pending:status==='cancelled'?metrics.cancelled:metrics.total;
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Pragma','no-cache');
  res.json({total,page,pageSize,metrics,items:rows.rows});
 }catch(err){
  console.error('unpaid orders report failed',err.name);
  reject(res,503,'Unpaid orders report unavailable');
 }
});

// Restricted personal data; no public buyer list and no banking card details.
app.get('/api/admin/buyers',adminAuth,async(req,res)=>{
 const page=Number(req.query.page||1),search=String(req.query.search||'').trim();
 if(!Number.isSafeInteger(page)||page<1||page>100000||search.length>80)return reject(res,400,'Invalid buyers filter');
 const pageSize=50;
 try{
  const [count,rows]=await Promise.all([
   pool.query(paidBuyerCountSql,[search]),
   pool.query(paidBuyerRowsSql,[search,pageSize,(page-1)*pageSize])
  ]);
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Pragma','no-cache');
  res.json({total:count.rows[0].total,page,pageSize,items:rows.rows.map(normalizeBuyer)});
 }catch(err){console.error('buyers unavailable',err.name);reject(res,503,'Buyers unavailable')}
});
app.get('/api/admin/buyers/export.xlsx',adminAuth,async(req,res)=>{
 const search=String(req.query.search||'').trim();
 if(search.length>80)return reject(res,400,'Invalid buyers filter');
 const dateLocal=v=>v?new Date(v).toLocaleString('ru-RU',{
  timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hour12:false}):'';
 try{
  const count=await pool.query(paidBuyerCountSql,[search]);
  if(count.rows[0].total>10000)return reject(res,413,'Too many buyers to export at once');
  const buyers=(await pool.query(paidBuyerRowsSql,[search,10001,0])).rows.map(normalizeBuyer);
  if(buyers.length>10000)throw Error('Buyer export limit');
  // Order and serial sheets are complete for PAID purchases, regardless of the
  // UI pagination. A search filters the buyer sheet; secondary sheets follow it.
  const emails=new Set(buyers.map(x=>x.email));
  const [orders,numbers]=await Promise.all([
   pool.query(paidOrderRowsSql+' LIMIT 50001'),
   pool.query(paidLessonNumbersSql+' LIMIT 10001')
  ]);
  if(orders.rows.length>50000||numbers.rows.length>10000)return reject(res,413,'Export size limit');
  const buyerRows=buyers.map(x=>[
   x.email,x.lastName,x.firstName,x.patronymic,x.phone,x.instagram,
   x.orders,x.paidKopecks/100,dateLocal(x.firstPaidAt),dateLocal(x.lastPaidAt),
   x.lessonQuantity,x.products
  ]);
  const orderRows=orders.rows.filter(x=>emails.has(x.email)).map(x=>[
   x.email,x.order_id,dateLocal(x.paid_at),Number(x.amount_kopecks)/100,x.products||''
  ]);
  const numberRows=numbers.rows.filter(x=>emails.has(x.email)).map(x=>[
   x.email,x.order_id,String(x.number).padStart(4,'0'),dateLocal(x.paid_at)
  ]);
  const file=buildXlsx([
   {name:'Покупатели',headers:['Email','Фамилия','Имя','Отчество','Телефон','Instagram',
    'Оплаченных заказов','Оплачено, ₽','Первая оплата (МСК)','Последняя оплата (МСК)',
    'Видеоуроков','Товары'],rows:buyerRows,numericColumns:[6,7,10]},
   {name:'Заказы',headers:['Email','Номер заказа','Дата оплаты (МСК)','Сумма, ₽','Товары'],
    rows:orderRows,numericColumns:[3]},
   {name:'Номера уроков',headers:['Email','Номер заказа','Номер видеоурока','Дата оплаты (МСК)'],
    rows:numberRows}
  ]);
  res.setHeader('Cache-Control','private, no-store, no-cache, must-revalidate');
  res.setHeader('Pragma','no-cache');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',
   'attachment; filename="artems-carbon-buyers-'+new Date().toISOString().slice(0,10)+'.xlsx"');
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(file);
  console.info('Authenticated Excel buyers export completed',buyers.length);
 }catch(err){console.error('Buyers export failed',err.name);reject(res,503,'Excel export unavailable')}
});
app.get('/api/admin/catalog',adminAuth,(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.json({items:Object.entries(catalog).map(([sku,p])=>({sku,name:p.name,priceKopecks:p.price}))});
});
app.get('/api/admin/system',adminAuth,(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.json({paymentsEnabled:enabled,emailEnabled:process.env.EMAIL_ENABLED==='true',
  bankConfigured:Boolean(config.terminal&&config.password),apiConfigured:Boolean(serverOrigin),
  fiscalizationConfigured:Boolean(process.env.TBANK_TAXATION&&process.env.TBANK_ITEM_TAX),
  lessonDeliveryReady:lessonDeliveryReady(),
  editableSettings:false,fiscalSmokeEnabled:fiscalSmokeEnabled&&!enabled});
});
// Internal 10 RUB digital promo test. Never visible in public checkout.
// Up to THREE actually completed 10 RUB diagnostic purchases. Canceled attempts
// remain in history but can be retried; an unknown or pending Init blocks new
// attempts until the bank state is reconciled. Never open public checkout.
const MAX_FISCAL_SMOKE_COMPLETED=3;
async function fiscalSmokeCounts(db=pool){
 const result=await db.query(`
  SELECT
   COUNT(*) FILTER(WHERE o.status IN ('paid','refunded'))::int AS completed,
   COUNT(*) FILTER(WHERE o.status NOT IN ('paid','refunded','cancelled'))::int AS unresolved
  FROM orders o JOIN order_items i ON i.order_id=o.id
  WHERE i.sku='promo_carbon_care'`);
 return result.rows[0];
}
app.get('/api/admin/fiscal-smoke',adminAuth,async(req,res)=>{
 try{
  const [r,counts]=await Promise.all([pool.query(`
   SELECT o.id::text AS order_id,o.status,o.amount_kopecks::text,
    o.provider_payment_id,o.smoke_payment_url AS payment_url,o.created_at,o.paid_at,c.email,
    (SELECT state FROM email_outbox e WHERE e.order_id=o.id AND e.kind='order_confirmation') AS email_state
   FROM orders o
   JOIN order_items i ON i.order_id=o.id
   JOIN customers c ON c.id=o.customer_id
   WHERE i.sku='promo_carbon_care'
   ORDER BY o.created_at DESC LIMIT 1`),fiscalSmokeCounts()]);
  res.setHeader('Cache-Control','no-store');
  res.json({enabled:fiscalSmokeEnabled&&!enabled,bankConfigured:paymentConfigured(),
   emailEnabled:process.env.EMAIL_ENABLED==='true',order:r.rows[0]||null,
   completedPayments:counts.completed,maxCompletedPayments:MAX_FISCAL_SMOKE_COMPLETED,
   pendingPayments:counts.unresolved,
   canCreate:fiscalSmokeEnabled&&!enabled&&paymentConfigured()&&
    process.env.EMAIL_ENABLED==='true'&&counts.completed<MAX_FISCAL_SMOKE_COMPLETED&&
    counts.unresolved===0});
 }catch(err){console.error('Fiscal smoke status failed',err.name);reject(res,503,'Test status unavailable')}
});
app.post('/api/admin/fiscal-smoke',adminAuth,async(req,res)=>{
 if(req.headers.origin!==origin)return reject(res,403,'Forbidden origin');
 if(!fiscalSmokeEnabled||enabled)return reject(res,503,'Fiscal test disabled; public payments must remain off');
 if(process.env.EMAIL_ENABLED!=='true')return reject(res,503,'Email delivery must be enabled');
 if(!paymentConfigured())return reject(res,503,'Payment configuration incomplete');
 if(req.body?.confirmRealPayment!==true)return reject(res,400,'Confirm the real 10 RUB test');
 const email=typeof req.body.email==='string'?req.body.email.trim().toLowerCase():'';
 if(!validEmail(email))return reject(res,400,'Valid email required');
 const item=validateCart([{sku:'promo_carbon_care',quantity:1}],{allowPromo:true});
 const orderId=randomUUID();
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  // Serialize admin checkout creations with bank cancellation, including
  // multiple tabs/browsers. Never allow a second payment while one is pending.
  await client.query('SELECT pg_advisory_xact_lock(2026,1000)');
  const counts=await fiscalSmokeCounts(client);
  if(counts.completed>=MAX_FISCAL_SMOKE_COMPLETED||counts.unresolved>0){
   await client.query('ROLLBACK');
   return reject(res,409,counts.unresolved>0?
    'Existing fiscal test is unresolved. Reconcile the bank before retry':
    'Maximum of three completed 10 RUB fiscal tests reached');
  }
  const customer=await client.query(
   'INSERT INTO customers(email) VALUES($1) ON CONFLICT(email) DO UPDATE SET email=EXCLUDED.email RETURNING id',
   [email]);
  await client.query('INSERT INTO orders(id,customer_id,amount_kopecks) VALUES($1,$2,$3)',
   [orderId,customer.rows[0].id,item.amount]);
  await client.query('INSERT INTO order_items(order_id,sku,quantity,unit_price_kopecks) VALUES($1,$2,$3,$4)',
   [orderId,item.sku,item.quantity,item.unitPrice]);
  await client.query('COMMIT');
 }catch(err){
  await client.query('ROLLBACK');
  console.error('Fiscal test order insert failed',err.name);
  return reject(res,503,'Fiscal test unavailable');
 }finally{client.release()}
 try{
  const payload=buildInit({
   terminalKey:config.terminal,password:config.password,orderId,amount:item.amount,
   description:catalog[item.sku].name,receipt:makeReceipt(email,item),email,
   notificationUrl:serverOrigin+'/api/payments/tbank/notification',
   successUrl:origin+'/admin/',failUrl:origin+'/admin/'
  });
  const payment=await initPayment(payload,config.endpoint);
  await pool.query('UPDATE orders SET provider_payment_id=$2,smoke_payment_url=$3 WHERE id=$1',
   [orderId,String(payment.PaymentId),String(payment.PaymentURL)]);
  res.setHeader('Cache-Control','no-store');
  res.json({orderId,amountKopecks:item.amount,paymentUrl:payment.PaymentURL});
 }catch(err){
  // Do NOT recreate a possibly successful bank Init. Manually reconcile it.
  console.error('Fiscal test Init result uncertain; bank review required',orderId,err.name);
  res.status(503).json({error:'Payment initiation unconfirmed; inspect order before retry',orderId});
 }
});
// Explicitly cancel only a confirmed UNPAID (NEW) test attempt.
// No public customer can invoke this; a pending attempt must never be deleted.
app.post('/api/admin/fiscal-smoke/cancel',adminAuth,async(req,res)=>{
 if(req.headers.origin!==origin)return reject(res,403,'Forbidden origin');
 if(!fiscalSmokeEnabled||enabled)return reject(res,503,'Fiscal test disabled');
 if(req.body?.confirmCancel!==true)return reject(res,400,'Explicit cancellation confirmation required');
 if(!paymentConfigured())return reject(res,503,'Bank configuration incomplete');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(2026,1000)');
  const r=await client.query(`
    SELECT o.id,o.status,o.provider_payment_id,o.amount_kopecks
    FROM orders o JOIN order_items i ON i.order_id=o.id
    WHERE i.sku='promo_carbon_care' AND o.status='pending'
    ORDER BY o.created_at DESC LIMIT 1 FOR UPDATE OF o`);
  if(r.rowCount!==1||!r.rows[0].provider_payment_id){
   await client.query('ROLLBACK');return reject(res,409,'No pending bank payment to cancel');
  }
  const order=r.rows[0];
  if(Number(order.amount_kopecks)!==1000){
   await client.query('ROLLBACK');return reject(res,409,'Unexpected payment amount');
  }
  const state=await getPaymentState({
   terminalKey:config.terminal,password:config.password,
   paymentId:order.provider_payment_id,endpoint:config.endpoint
  });
  if(!['NEW','CANCELED'].includes(state.Status)||
     state.TerminalKey!==config.terminal||
     String(state.OrderId)!==String(order.id)||
     Number(state.Amount)!==Number(order.amount_kopecks)){
   await client.query('ROLLBACK');
   return reject(res,409,'Bank payment not verified as unpaid. Cancellation blocked');
  }
  if(state.Status==='NEW'){
   await cancelNewPayment({
    terminalKey:config.terminal,password:config.password,
    paymentId:order.provider_payment_id,endpoint:config.endpoint
   });
  }
  // A verified CANCELED result also recovers a previous bank-success/DB-failure.
  // Only an unpaid test order can be marked canceled; never reverse paid orders here.
  const updated=await client.query(
   "UPDATE orders SET status='cancelled',smoke_payment_url=NULL WHERE id=$1 AND status='pending' RETURNING id",
   [order.id]);
  if(updated.rowCount!==1)throw Error('Order state changed while cancelling');
  await client.query('COMMIT');
  res.setHeader('Cache-Control','no-store');
  res.json({cancelled:true,orderId:String(order.id)});
 }catch(err){
  await client.query('ROLLBACK').catch(()=>{});
  console.error('Fiscal smoke cancellation requires manual bank verification',err.name);
  return reject(res,503,'Bank cancellation unconfirmed. Do not retry payment until reconciled');
 }finally{client.release()}
});
app.get('/api/admin/email-status',adminAuth,async(req,res)=>{
 try{
  const r=await pool.query(`SELECT e.id,o.id::text AS order_id,e.state,e.attempts,
   e.sent_at,e.next_attempt_at,e.created_at
   FROM email_outbox e JOIN orders o ON o.id=e.order_id
   ORDER BY e.created_at DESC LIMIT 100`);
  res.setHeader('Cache-Control','no-store');res.json({items:r.rows});
 }catch(err){console.error('email status unavailable',err);reject(res,503,'Email status unavailable')}
});
app.get('/api/admin/analytics',adminAuth,async(req,res)=>{
 let interval;try{interval=formatPeriod(req.query.period||'month')}catch{return reject(res,400,'Invalid period')}
 const since=interval?new Date(Date.now()-({day:1,week:7,month:30}[req.query.period||'month'])*86400000):null;
 try{
  // Period filtering is applied to paid_at, including unique customer count.
  const [aggregate,series,orders]=await Promise.all([
   pool.query(`SELECT COUNT(*)::int AS paid_orders, COUNT(DISTINCT customer_id)::int AS customers,
   COALESCE(SUM(amount_kopecks),0)::bigint AS revenue,
   COALESCE(SUM((SELECT SUM(quantity) FROM order_items oi WHERE oi.order_id=o.id AND sku='video_lesson')),0)::bigint AS lessons
   FROM orders o WHERE status='paid' AND ($1::timestamptz IS NULL OR paid_at >= $1)`,[since]),
   pool.query(`SELECT TO_CHAR(paid_at AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD') AS date,
   SUM(amount_kopecks)::bigint AS amount FROM orders WHERE status='paid'
   AND ($1::timestamptz IS NULL OR paid_at >= $1)
   GROUP BY 1 ORDER BY 1 DESC LIMIT 31`,[since]),
   pool.query(`SELECT o.id::text AS order_id, TO_CHAR(o.paid_at AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD HH24:MI') AS paid_at,
   oi.sku AS product,oi.quantity,o.amount_kopecks
   FROM orders o JOIN order_items oi ON oi.order_id=o.id
   WHERE status='paid' AND ($1::timestamptz IS NULL OR paid_at >= $1)
   ORDER BY o.paid_at DESC LIMIT 20`,[since])
  ]);
  const a=aggregate.rows[0];
  res.setHeader('Cache-Control','no-store');
  res.json({uniquePaidCustomers:Number(a.customers),paidOrders:Number(a.paid_orders),
   soldLessons:Number(a.lessons),netRevenueKopecks:Number(a.revenue),
   dailyRevenue:series.rows.reverse().map(x=>({date:x.date,amountKopecks:Number(x.amount)})),
   orders:orders.rows.map(x=>({orderId:x.order_id,paidAt:x.paid_at,product:x.product,quantity:x.quantity,amountKopecks:Number(x.amount_kopecks)}))});
 }catch(err){console.error('analytics failed',err);reject(res,503,'Analytics unavailable')}
});

app.post('/api/orders',async(req,res)=>{
 if(!enabled)return reject(res,503,'Payments not enabled');
 if(req.headers.origin!==origin)return reject(res,403,'Forbidden origin');
 if(!paymentConfigured())return reject(res,503,'Payment configuration incomplete');
 let buyer=null;let consents=null;
 try{
  // Do not allow bypassing the visible legal checkboxes via direct API calls,
  // for either videos or tangible goods.
  consents=validateCheckoutConsents(req.body?.buyer);
  if(Array.isArray(req.body?.items)&&req.body.items[0]?.sku==='video_lesson')
   buyer=validateCourseBuyer(req.body?.buyer);
 }catch(err){return reject(res,400,err.message)}
 const email=buyer?.email||String(req.body?.email||'').trim().toLowerCase();
 if(!validEmail(email))return reject(res,400,'Valid email required');
 let item;try{item=validateCart(req.body.items)}catch{return reject(res,400,'Invalid product or quantity')}
 const orderId=randomUUID();const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const customer=await client.query('INSERT INTO customers(email) VALUES($1) ON CONFLICT(email) DO UPDATE SET email=EXCLUDED.email RETURNING id',[email]);
  await client.query('INSERT INTO orders(id,customer_id,amount_kopecks) VALUES($1,$2,$3)',[orderId,customer.rows[0].id,item.amount]);
  await client.query('INSERT INTO order_items(order_id,sku,quantity,unit_price_kopecks) VALUES($1,$2,$3,$4)',[orderId,item.sku,item.quantity,item.unitPrice]);
  // Reserve available scarce serials before T-Bank Init and before the customer
  // can be charged. Transaction rollback also rolls back these reservations.
  if(item.sku==='video_lesson')await reserveLessonNumbers(client,orderId,item.quantity);
  if(item.sku==='video_lesson'){
   await client.query(`UPDATE orders SET buyer_last_name=$2,buyer_first_name=$3,buyer_patronymic=$4,buyer_phone=$5,buyer_instagram=$6,
      personal_data_consent_at=NOW(),offer_accepted_at=NOW(),
      offer_version=$7,
      marketing_email_consent_at=CASE WHEN $8::boolean THEN NOW() ELSE NULL END,
      consent_policy_version=$7 WHERE id=$1`,
    [orderId,buyer.lastName,buyer.firstName,buyer.patronymic,buyer.phone,buyer.instagram,'2026-12-02',consents.marketingConsent]);
  }else{
   // Even if only email is collected for a product, record the affirmative
   // offer and personal-data consents before contacting T-Bank.
   await client.query(`UPDATE orders SET personal_data_consent_at=NOW(),
     offer_accepted_at=NOW(),offer_version=$2,consent_policy_version=$2
     WHERE id=$1`,[orderId,'2026-12-02']);
  }
  await client.query('COMMIT');
 }catch(err){await client.query('ROLLBACK');console.error('order insert failed',err);
  return err.message==='Lesson numbers unavailable'
   ? reject(res,409,'Insufficient available lesson numbers')
   : reject(res,503,'Order unavailable')}
 finally{client.release()}
 const name=catalog[item.sku].name;
 const receipt=makeReceipt(email,item);
 try{
  const payload=buildInit({terminalKey:config.terminal,password:config.password,orderId,
   amount:item.amount,description:name,receipt,email,
   notificationUrl:serverOrigin+'/api/payments/tbank/notification',
   successUrl:origin+basePath+'?payment=return',failUrl:origin+basePath+'?payment=failed'});
  const payment=await initPayment(payload,config.endpoint);
  const recorded=await pool.query(
    'UPDATE orders SET provider_payment_id=$2 WHERE id=$1 '+
    'AND (provider_payment_id IS NULL OR provider_payment_id=$2) RETURNING id',
    [orderId,String(payment.PaymentId)]);
   if(recorded.rowCount!==1)throw Error('Bank PaymentId conflicts with recovered order');
  res.json({orderId,paymentUrl:payment.PaymentURL});
 }catch(err){
  // /Init may have succeeded at the bank even if its response (or the DB write)
  // failed. Keep the reservation and give support a traceable order ID.
  // NEVER free the serials based on timeout or on this exception.
  console.error('Payment Init result uncertain; bank check required',orderId,err.name);
  res.status(503).json({error:'Payment initiation unconfirmed',orderId});
 }
});
app.post('/api/payments/tbank/notification',async(req,res)=>{
 if(!enabled&&!fiscalSmokeEnabled)return reject(res,503,'Payments not enabled');
 const event=req.body||{};
 if(!config.password||event.TerminalKey!==config.terminal||!validToken(event,config.password))return reject(res,403,'Invalid notification');
 const orderId=String(event.OrderId||''),paymentId=String(event.PaymentId||'');
 if(!/^[0-9a-f-]{36}$/i.test(orderId)||!paymentId||!Number.isSafeInteger(Number(event.Amount)))return reject(res,400,'Invalid payment');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const r=await client.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[orderId]);
  if(!r.rowCount||String(r.rows[0].provider_payment_id)!==paymentId||Number(r.rows[0].amount_kopecks)!==Number(event.Amount)){
   await client.query('ROLLBACK');return reject(res,409,'Payment/order mismatch');
  }
  if(!enabled){
   // With public sales OFF, only this ONE admin-created promo may process webhooks.
   const sku=await client.query('SELECT sku,quantity FROM order_items WHERE order_id=$1',[orderId]);
   if(sku.rowCount!==1||sku.rows[0].sku!=='promo_carbon_care'||sku.rows[0].quantity!==1){
    await client.query('ROLLBACK');return reject(res,503,'Public payments remain disabled');
   }
  }
  if(event.Success===true&&event.Status==='CONFIRMED'&&r.rows[0].status==='cancelled'){
   // A payment confirmation for an order that reconciliation already closed
   // requires manual bank reconciliation/refund; never silently acknowledge.
   await client.query('ROLLBACK');
   console.error('CRITICAL: paid notification for cancelled order',orderId);
   return reject(res,409,'Manual payment reconciliation required');
  }
  await client.query('INSERT INTO payment_events(provider_payment_id,status,order_id,payload) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[paymentId,String(event.Status),orderId,event]);
  if(event.Success===true&&event.Status==='CONFIRMED'&&r.rows[0].status==='pending'){
   // The bank captured payment; finalize ONLY the pre-existing reservation.
   const lessons=await client.query("SELECT COALESCE(SUM(quantity),0)::integer AS quantity FROM order_items WHERE order_id=$1 AND sku='video_lesson'",[orderId]);
   if(lessons.rows[0].quantity>0)await assignLessonNumbers(client,orderId,lessons.rows[0].quantity);
   await client.query("UPDATE orders SET status='paid',paid_at=NOW() WHERE id=$1",[orderId]);
   await client.query("INSERT INTO email_outbox(order_id,kind) VALUES($1,'order_confirmation') ON CONFLICT (order_id,kind) DO NOTHING",[orderId]);
  }
  // A full REFUNDED is removed from active paid sales; partial refunds require
  // a dedicated item-level reconciliation workflow before live launch.
  if(event.Success===true&&event.Status==='REFUNDED'&&r.rows[0].status==='paid'){
   await client.query("UPDATE orders SET status='refunded',refunded_at=NOW() WHERE id=$1",[orderId]);
   await voidLessonNumbers(client,orderId);
  }
  await client.query('COMMIT');
  res.type('text/plain').send('OK');
 }catch(err){await client.query('ROLLBACK');console.error('webhook failed',err);reject(res,503,'Temporary processing error')}
 finally{client.release()}
});

// Private paid-lesson delivery. The video must live OUTSIDE the public Nginx site root.
// Access links contain a signed grant in the URL fragment, never sent in HTTP requests.
const lessonWatchJs=readFileSync(new URL('../static/lesson-watch.js',import.meta.url),'utf8');
const lessonWatchHtml=[
 '<!doctype html><html lang="ru"><head><meta charset="utf-8">',
 '<meta name="viewport" content="width=device-width,initial-scale=1">',
 '<title>Видеоурок — Artem Carbon</title>',
 '<style>body{margin:0;background:#101014;color:#fff;font:16px Arial,sans-serif}',
 'main{max-width:840px;margin:8vh auto;padding:24px}',
 'h1{font-size:28px}video{width:100%;background:#000;border-radius:12px}',
 'p{line-height:1.5;color:#ddd}a{color:#ff7780}</style></head>',
 '<body><main><h1>ARTEM CARBON — ваш видеоурок</h1>',
 '<p id="lessonStatus" role="status">Проверяем доступ…</p>',
 '<video id="lessonVideo" controls controlslist="nodownload" playsinline preload="metadata" hidden></video>',
 '<p>Ссылка предназначена покупателю. Если доступ не открывается, свяжитесь с организатором.</p>',
 '</main><script src="/api/lesson/watch.js" defer></script></body></html>'
].join('');
function privateLessonHeaders(res){
 res.set('Cache-Control','private, no-store');
 res.set('Referrer-Policy','no-referrer');
 res.set('X-Content-Type-Options','nosniff');
}
async function hasPaidLesson(orderId){
 const r=await pool.query("SELECT 1 FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.id=$1 AND o.status='paid' AND i.sku='video_lesson' LIMIT 1",[orderId]);
 return r.rowCount===1;
}
app.get('/api/lesson/watch',(req,res)=>{
 privateLessonHeaders(res);
 res.set('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
 res.type('html').send(lessonWatchHtml);
});
app.get('/api/lesson/watch.js',(req,res)=>{
 privateLessonHeaders(res);
 res.type('application/javascript').send(lessonWatchJs);
});
app.post('/api/lesson/start',async(req,res)=>{
 privateLessonHeaders(res);
 if(!lessonDeliveryReady())return reject(res,503,'Lesson not published');
 if(req.headers.origin&&req.headers.origin!==new URL(process.env.API_PUBLIC_URL).origin)
  return reject(res,403,'Forbidden origin');
 const order=typeof req.body?.order==='string'?req.body.order:'';
 const token=typeof req.body?.token==='string'?req.body.token:'';
 if(!verifyLessonLink(order,token))return reject(res,403,'Invalid lesson link');
 try{
  if(!await hasPaidLesson(order))return reject(res,403,'Lesson unavailable');
  res.set('Set-Cookie',makeLessonSessionCookie(order));
  res.json({ok:true});
 }catch(error){console.error('Lesson access unavailable',error.name);reject(res,503,'Lesson unavailable')}
});
app.get('/api/lesson/media',async(req,res)=>{
 privateLessonHeaders(res);
 const order=typeof req.query.order==='string'?req.query.order:'';
 if(!verifyLessonSession(req.headers.cookie,order))return reject(res,401,'Lesson access required');
 if(!lessonDeliveryReady())return reject(res,503,'Lesson not published');
 try{
  if(!await hasPaidLesson(order))return reject(res,403,'Lesson unavailable');
  const path=lessonVideoPath(),info=statSync(path);
  let range;
  try{range=parseVideoRange(req.headers.range,info.size)}
  catch{
   res.set('Content-Range','bytes */'+info.size);
   return reject(res,416,'Invalid byte range');
  }
  const {start,end,partial}=range;
  res.status(partial?206:200);
  res.set('Content-Type','video/mp4');
  res.set('Accept-Ranges','bytes');
  res.set('Content-Length',String(end-start+1));
  res.set('X-Accel-Buffering','no');
  if(partial)res.set('Content-Range','bytes '+start+'-'+end+'/'+info.size);
  const stream=createReadStream(path,{start,end});
  stream.on('error',error=>{
   console.error('Lesson media stream failed',error.name);
   if(!res.headersSent)res.status(503).end();
   else res.destroy();
  });
  stream.pipe(res);
 }catch(error){console.error('Lesson media unavailable',error.name);reject(res,503,'Lesson unavailable')}
});

const port=Number(process.env.PORT)||3002;
app.listen(port,'127.0.0.1',()=>console.log('ARTEMS CARBON API listening on localhost:'+port+'; payments '+(enabled?'enabled':'disabled')));
