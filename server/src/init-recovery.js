import {checkOrder,getPaymentState} from './tbank.js';
import {assignLessonNumbers} from './lesson-numbers.js';
import {releaseLockedReservation} from './reservation-reconciler.js';

// Never repeat /Init. Discover by the same merchant OrderId, then independently
// verify a single bank PaymentId using /GetState before attaching it.
const STATUSES=new Set(['NEW','FORM_SHOWED','AUTHORIZED','CONFIRMED','CANCELED','REJECTED',
 'REFUNDED','PARTIAL_REFUNDED']);

export function verifyRecoveredPayment(payments,state,order,terminalKey){
 if(!Array.isArray(payments)||payments.length!==1)return false;
 const p=payments[0];
 const id=String(p?.PaymentId??'');
 if(!/^[a-zA-Z0-9_-]{1,36}$/.test(id)||
    !Number.isSafeInteger(Number(p.Amount))||
    Number(p.Amount)!==Number(order.amount_kopecks))return false;
 return state?.Success===true&&state.TerminalKey===terminalKey&&
   String(state.PaymentId)===id&&String(state.OrderId)===String(order.id)&&
   Number.isSafeInteger(Number(state.Amount))&&
   Number(state.Amount)===Number(order.amount_kopecks)&&STATUSES.has(state.Status);
}

// The shared transaction lock also serializes with the bank CONFIRMED webhook.
// No ticket can be released without the actual bank's FINAL cancellation.
export async function recoverMissingPaymentIds({
 pool,terminalKey,password,endpoint,fetcher,logger=console,maxOrders=10,onlyOrderId=null
}){
 if(!terminalKey||!password||!endpoint)throw Error('Bank Init recovery is not configured');
 if(!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>50)throw Error('Invalid recovery batch');
 const pending=await pool.query(
  "SELECT DISTINCT o.id FROM orders o JOIN lesson_number_pool n ON n.reserved_order_id=o.id "+
  "WHERE o.status='pending' AND o.provider_payment_id IS NULL "+
  "AND o.created_at<NOW()-INTERVAL '2 minutes' "+
  "AND ($2::uuid IS NULL OR o.id=$2) ORDER BY o.id LIMIT $1",
  [maxOrders,onlyOrderId]
 );
 const outcomes=[];
 for(const {id} of pending.rows){
  const client=await pool.connect();
  let started=false;
  try{
   await client.query('BEGIN');started=true;
   const locked=await client.query(
    "SELECT id,status,amount_kopecks,provider_payment_id FROM orders WHERE id=$1 FOR UPDATE",
    [id]);
   const order=locked.rows[0];
   if(!order||order.status!=='pending'||order.provider_payment_id!==null){
    await client.query('ROLLBACK');started=false;
    outcomes.push({orderId:id,result:'already_handled'});continue;
   }
   const bankArgs={terminalKey,password,orderId:id,endpoint};
   const payments=await checkOrder(bankArgs,fetcher);
   // Even if one of several CheckOrder operations looks paid, never guess
   // which belongs to this transaction. Require merchant-side manual review.
   if(payments.length!==1){
    await client.query('ROLLBACK');started=false;
    outcomes.push({orderId:id,result:payments.length===0?'not_found':'ambiguous'});continue;
   }
   const paymentId=String(payments[0]?.PaymentId??'');
   if(!/^[a-zA-Z0-9_-]{1,36}$/.test(paymentId)){
    await client.query('ROLLBACK');started=false;
    outcomes.push({orderId:id,result:'invalid_bank_id'});continue;
   }
   const verified=await getPaymentState({
    terminalKey,password,paymentId,endpoint
   },fetcher);
   if(!verifyRecoveredPayment(payments,verified,order,terminalKey)){
    await client.query('ROLLBACK');started=false;
    outcomes.push({orderId:id,result:'bank_mismatch'});continue;
   }
   const attached=await client.query(
    "UPDATE orders SET provider_payment_id=$2 WHERE id=$1 "+
    "AND status='pending' AND provider_payment_id IS NULL RETURNING id",
    [id,paymentId]);
   if(attached.rowCount!==1)throw Error('Concurrent payment identification change');
   let result='linked_pending';
   if(verified.Status==='CONFIRMED'){
    // Bank has collected payment: preserve exactly the buyer's reservation.
    const items=await client.query(
     "SELECT COALESCE(SUM(quantity),0)::integer AS count FROM order_items "+
     "WHERE order_id=$1 AND sku='video_lesson'",[id]);
    const count=Number(items.rows[0]?.count||0);
    if(count<1||count>100)throw Error('Unexpected lesson quantity on recovered payment');
    await assignLessonNumbers(client,id,count);
    await client.query("UPDATE orders SET status='paid',paid_at=NOW() WHERE id=$1",[id]);
    await client.query(
     "INSERT INTO email_outbox(order_id,kind) VALUES($1,'order_confirmation') "+
     "ON CONFLICT (order_id,kind) DO NOTHING",[id]);
    result='paid';
   }else if(verified.Status==='CANCELED'||verified.Status==='REJECTED'){
    const released=await releaseLockedReservation(client,{...order,
     provider_payment_id:paymentId},verified,terminalKey);
    if(released.released<1)throw Error('Verified cancellation did not release ticket');
    result='cancelled';
   }else if(!['NEW','FORM_SHOWED'].includes(verified.Status)){
    // A 2-stage authorization, refund, or other unexpected bank state must
    // not grant access and must not release the reservation.
    result='manual_review';
   }
   await client.query(
    'INSERT INTO payment_recovery_audit(order_id,provider_payment_id,bank_status,outcome) '+
    'VALUES($1,$2,$3,$4) ON CONFLICT(order_id) DO NOTHING',
    [id,paymentId,verified.Status,result]);
   await client.query('COMMIT');started=false;
   outcomes.push({orderId:id,result});
  }catch(error){
   if(started)await client.query('ROLLBACK').catch(()=>{});
   logger.error('OrderId bank recovery failed',id,error.name);
   outcomes.push({orderId:id,result:'error'});
  }finally{client.release()}
 }
 return outcomes;
}
