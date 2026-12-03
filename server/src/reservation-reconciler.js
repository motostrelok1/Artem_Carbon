import pg from 'pg';
import {getPaymentState,cancelNewPayment} from './tbank.js';

// Automatic release is NEVER permitted on timeout alone. Every release must be
// backed by a fresh, matching final T-Bank GetState result.
const RELEASEABLE=new Set(['CANCELED','REJECTED']);
// T-Bank allows cancellation of unpaid NEW and FORM_SHOWED. Never attempt
// cancel of AUTHORIZED/CONFIRMED/REFUNDED or an unrecognized status.
const UNPAID_CANCELLABLE=new Set(['NEW','FORM_SHOWED']);
const limit=Number(process.env.RECONCILIATION_BATCH_SIZE)||20;

function isSameBankPayment(state,order,terminalKey){
 return state?.Success===true &&
    String(state.PaymentId)===String(order.provider_payment_id) &&
    String(state.OrderId)===String(order.id) &&
    Number.isSafeInteger(Number(state.Amount)) &&
    Number(state.Amount)===Number(order.amount_kopecks) &&
    state.TerminalKey===terminalKey;
}

export function isSafeTerminalBankState(state,order,terminalKey){
 return isSameBankPayment(state,order,terminalKey) && RELEASEABLE.has(state.Status);
}

export function isSafeUnpaidBankState(state,order,terminalKey){
 return isSameBankPayment(state,order,terminalKey) && UNPAID_CANCELLABLE.has(state.Status);
}

// Called only inside a transaction. Keep lock ordering identical to the
// payment-confirmation webhook: SELECT order FOR UPDATE, then advisory pool lock.
export async function releaseLockedReservation(client,order,state,terminalKey){
 if(!isSafeTerminalBankState(state,order,terminalKey))
  return {released:0,reason:'bank_state_not_safe'};
 const current=await client.query(
  'SELECT id,status,provider_payment_id,amount_kopecks FROM orders WHERE id=$1 FOR UPDATE',
  [order.id]);
 if(current.rowCount!==1||current.rows[0].status!=='pending'||
    String(current.rows[0].provider_payment_id)!==String(order.provider_payment_id)||
    Number(current.rows[0].amount_kopecks)!==Number(order.amount_kopecks))
  return {released:0,reason:'local_order_changed'};

 await client.query('SELECT pg_advisory_xact_lock(9500, 2026)');
 const expected=await client.query(
  "SELECT COALESCE(SUM(quantity),0)::integer AS quantity FROM order_items WHERE order_id=$1 AND sku='video_lesson'",
  [order.id]);
 const quantity=Number(expected.rows[0]?.quantity||0);
 const held=await client.query(
  'SELECT number FROM lesson_number_pool WHERE reserved_order_id=$1 AND order_id IS NULL FOR UPDATE',
  [order.id]);
 if(quantity<1||quantity>100||held.rowCount!==quantity)
  return {released:0,reason:'reservation_inconsistent'};
 const released=await client.query(
  'UPDATE lesson_number_pool SET reserved_order_id=NULL,reserved_at=NULL,reservation_expires_at=NULL '+
  'WHERE reserved_order_id=$1 AND order_id IS NULL RETURNING number',
  [order.id]);
 if(released.rowCount!==quantity)throw new Error('Reservation release count conflict');
 const changed=await client.query(
  "UPDATE orders SET status='cancelled' WHERE id=$1 AND status='pending' RETURNING id",
  [order.id]);
 if(changed.rowCount!==1)throw new Error('Order status race');
 await client.query(
  'INSERT INTO lesson_reservation_release_audit(order_id,provider_payment_id,bank_status,released_quantity) '+
  'VALUES($1,$2,$3,$4)',
  [order.id,String(order.provider_payment_id),state.Status,quantity]);
 return {released:quantity,reason:'released'};
}

// Public, transaction-owning helper is preserved for manual bank-verified
// reconciliation. Automatic cancellation uses releaseLockedReservation from
// within its existing row-lock transaction and does not nest BEGIN/COMMIT.
export async function releaseReconciledReservation(client,order,state,terminalKey){
 await client.query('BEGIN');
 try{
  const result=await releaseLockedReservation(client,order,state,terminalKey);
  if(result.released>0)await client.query('COMMIT');
  else await client.query('ROLLBACK');
  return result;
 }catch(error){
  await client.query('ROLLBACK');
  throw error;
 }
}

export async function reconcileReservations({
 pool,terminalKey,password,endpoint,fetcher,logger=console,autoCancel=false
}){
 if(!terminalKey||!password||!endpoint)throw new Error('Bank reconciliation is not configured');
 if(!Number.isInteger(limit)||limit<1||limit>100)throw new Error('Invalid batch size');
 // Never select an order without a known PaymentId. Lost Init responses need
 // a separate manual/merchant-side OrderId reconciliation.
 const pending=await pool.query(
  'SELECT DISTINCT o.id,o.provider_payment_id,o.amount_kopecks '+
  'FROM orders o JOIN lesson_number_pool p ON p.reserved_order_id=o.id '+
  "WHERE o.status='pending' AND o.provider_payment_id IS NOT NULL "+
  'AND p.reservation_expires_at < NOW() ORDER BY o.id LIMIT $1',
  [limit]);
 const results=[];
 for(const order of pending.rows){
  const client=await pool.connect();
  let inTransaction=false;
  try{
   // Hold the order row lock THROUGH fresh GetState, optional Cancel, fresh
   // GetState and release. A simultaneous paid webhook waits for this lock.
   // After the bank confirms a payment, it cannot be released as unpaid.
   await client.query('BEGIN');
   inTransaction=true;
   const locked=await client.query(
    'SELECT id,status,provider_payment_id,amount_kopecks FROM orders WHERE id=$1 FOR UPDATE',
    [order.id]);
   const local=locked.rows[0];
   if(!local||local.status!=='pending'||
      String(local.provider_payment_id)!==String(order.provider_payment_id)||
      Number(local.amount_kopecks)!==Number(order.amount_kopecks)){
    await client.query('ROLLBACK');inTransaction=false;
    results.push({orderId:order.id,released:0,reason:'local_order_changed'});
    continue;
   }
   const expired=await client.query(
    'SELECT 1 FROM lesson_number_pool WHERE reserved_order_id=$1 '+
    'AND order_id IS NULL AND reservation_expires_at < NOW() LIMIT 1',
    [order.id]);
   if(!expired.rowCount){
    await client.query('ROLLBACK');inTransaction=false;
    results.push({orderId:order.id,released:0,reason:'reservation_not_expired'});
    continue;
   }

   const bankArgs={terminalKey,password,paymentId:order.provider_payment_id,endpoint};
   const before=await getPaymentState(bankArgs,fetcher);
   let verified=before;
   let triedCancel=false;

   if(autoCancel&&isSafeUnpaidBankState(before,order,terminalKey)){
    // Even if Cancel times out or returns an ambiguous error, make a fresh
    // GetState. An authoritative final CANCELED/REJECTED can release; an
    // unknown, NEW, FORM_SHOWED or paid result MUST keep the reservation.
    triedCancel=true;
    try{
     await cancelNewPayment(bankArgs,fetcher);
    }catch(error){
     logger.error('Bank cancellation not confirmed for order',order.id,error.name);
    }
    verified=await getPaymentState(bankArgs,fetcher);
   }

   const result=await releaseLockedReservation(client,order,verified,terminalKey);
   if(result.released>0)await client.query('COMMIT');
   else await client.query('ROLLBACK');
   inTransaction=false;
   results.push({
    orderId:order.id,...result,
    ...(triedCancel?{cancelAttempted:true}:{}),
    ...(triedCancel&&result.released===0?{reason:'cancellation_unconfirmed'}:{})
   });
  }catch(error){
   if(inTransaction)await client.query('ROLLBACK').catch(()=>{});
   // Fail closed; errors and ambiguous outcomes stay reserved for the next
   // cycle or manual investigation. Never print buyer data or bank payloads.
   logger.error('Reservation reconciliation failed for order',order.id,error.name);
   results.push({orderId:order.id,released:0,reason:'error'});
  }finally{client.release()}
 }
 return results;
}

if(process.argv[1]&&import.meta.url===new URL('file://'+process.argv[1]).href){
 // Defense in depth in addition to systemd ExecCondition.
 if(process.argv.includes('--once')&&process.env.RECONCILIATION_ENABLED==='true'&&
    process.env.PAYMENTS_ENABLED==='true'){
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
  try{
   const outcomes=await reconcileReservations({
    pool,
    terminalKey:process.env.TBANK_TERMINAL_KEY,
    password:process.env.TBANK_PASSWORD,
    endpoint:process.env.TBANK_API_URL||'https://securepay.tinkoff.ru/v2',
    autoCancel:process.env.RECONCILIATION_AUTO_CANCEL_ENABLED==='true'
   });
   console.log('Reconciliation done:',outcomes.length,'checked,',
    outcomes.reduce((n,x)=>n+x.released,0),'serials released,',
    outcomes.filter(x=>x.cancelAttempted).length,'cancellation attempts,',
    outcomes.filter(x=>x.reason==='error'||x.reason==='cancellation_unconfirmed').length,
    'items requiring review');
  }finally{await pool.end()}
 }else{
  console.error('Reconciliation disabled. Require --once, PAYMENTS_ENABLED=true and RECONCILIATION_ENABLED=true.');
  process.exitCode=2;
 }
}
