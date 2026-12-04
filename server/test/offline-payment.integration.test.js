import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import pg from 'pg';
import {scryptSync,randomUUID} from 'node:crypto';
import {createToken,validToken,cancelNewPayment,getPaymentState,checkOrder} from '../src/tbank.js';
import {recoverMissingPaymentIds} from '../src/init-recovery.js';
import {reserveLessonNumbers} from '../src/lesson-numbers.js';
import {purchaseMessage} from '../src/email-template.js';
import {reconcileReservations} from '../src/reservation-reconciler.js';

const dbUrl=process.env.TEST_DATABASE_URL;
test('isolated T-Bank payment: Init, signed CONFIRMED, serials, email queue, duplicate and refund', {
 skip: !dbUrl && 'TEST_DATABASE_URL not configured; integration test only runs against an isolated CI database',
 timeout: 45000
}, async()=>{
 const db=new pg.Pool({connectionString:dbUrl,max:3});
 const bankRequests=[];
 const bankCancelRequests=[];
 let counter=0;let rejectNextInit=false;
 const bankStates=new Map();
 const mockBank=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||!['/v2/Init','/v2/GetState','/v2/Cancel','/v2/CheckOrder'].includes(req.url)){res.writeHead(404).end();return}
   const parts=[];
   for await(const chunk of req)parts.push(chunk);
   const payload=JSON.parse(Buffer.concat(parts).toString('utf8'));
   if(!validToken(payload,'CI-only-secret')){res.writeHead(400).end();return}
   res.setHeader('Content-Type','application/json');
   if(req.url==='/v2/CheckOrder'){
    const payments=[...bankStates.values()].filter(x=>x.OrderId===payload.OrderId)
     .map(x=>({PaymentId:x.PaymentId,Amount:x.Amount,Status:x.Status,Success:true}));
    res.end(JSON.stringify({Success:true,TerminalKey:payload.TerminalKey,
     OrderId:payload.OrderId,Payments:payments}));
    return;
   }
   if(req.url!=='/v2/Init'){
    const previous=bankStates.get(String(payload.PaymentId));
    if(!previous){res.writeHead(404).end();return}
    if(req.url==='/v2/Cancel'){
     bankCancelRequests.push(payload);
     if(!['NEW','FORM_SHOWED'].includes(previous.Status)){res.end(JSON.stringify({Success:false,Status:previous.Status}));return}
     previous.Status='CANCELED';
    }
    res.end(JSON.stringify({Success:true,...previous}));
    return;
   }
   bankRequests.push(payload);
   if(rejectNextInit){rejectNextInit=false;res.writeHead(503).end('mock Init unavailable');return}
   const paymentId='offline-'+(++counter);
   bankStates.set(paymentId,{PaymentId:paymentId,OrderId:payload.OrderId,
    TerminalKey:payload.TerminalKey,Amount:payload.Amount,Status:'NEW'});
   res.end(JSON.stringify({
    Success:true,PaymentId:paymentId,
    PaymentURL:'https://bank.invalid/offline-payment/'+counter
   }));
  }catch(e){res.writeHead(500).end('mock bank error')}
 });
 let app=null;
 const listen=()=>new Promise(resolve=>mockBank.listen(0,'127.0.0.1',resolve));
 try{
  // This database is provided by GitHub Actions, never the working artems_carbon database.
  await db.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='artems_app') THEN CREATE ROLE artems_app; END IF; END $$");
  for(const file of [
   '001_sales.sql','002_email_outbox.sql','003_course_buyer.sql',
   '004_lesson_numbers.sql','005_checkout_consents.sql',
   '006_pre_payment_reservations.sql','007_reservation_reconciliation.sql',
   '008_fiscal_promo.sql','009_smoke_payment_url.sql','010_init_recovery_audit.sql','011_offer_acceptance.sql'
  ]){
   await db.query(await readFile(new URL('../sql/'+file,import.meta.url),'utf8'));
  }
  // Reapplying the additive migration must be safe on a populated schema.
  for(const migration of ['006_pre_payment_reservations.sql','007_reservation_reconciliation.sql','008_fiscal_promo.sql','009_smoke_payment_url.sql','010_init_recovery_audit.sql','011_offer_acceptance.sql']){
   await db.query(await readFile(new URL('../sql/'+migration,import.meta.url),'utf8'));
  }
  const migrationShape=await db.query(`SELECT
   (SELECT COUNT(*)::int FROM information_schema.columns
     WHERE table_schema='public' AND table_name='lesson_number_pool'
       AND column_name IN ('reserved_order_id','reserved_at','reservation_expires_at')) AS reservation_columns,
   to_regclass('public.lesson_reservation_release_audit') IS NOT NULL AS has_audit`);
  assert.equal(migrationShape.rows[0].reservation_columns,3,'reservation migration columns exist');
  assert.equal(migrationShape.rows[0].has_audit,true,'audit migration table exists');
  await listen();
  const bankPort=mockBank.address().port;
  const port=39771;
  app=spawn(process.execPath,['src/app.js'],{
   cwd:new URL('..',import.meta.url).pathname,
   env:{
    ...process.env,
    DATABASE_URL:dbUrl,
    PAYMENTS_ENABLED:'true',
    EMAIL_ENABLED:'false',
    TBANK_TERMINAL_KEY:'offline-terminal',
    TBANK_PASSWORD:'CI-only-secret',
    TBANK_API_URL:'http://127.0.0.1:'+bankPort+'/v2',
    TBANK_TAXATION:'usn_income',
    TBANK_ITEM_TAX:'none',
    API_PUBLIC_URL:'https://offline.example.invalid',
    PUBLIC_SITE_URL:'https://motostrelok1.github.io',
    PUBLIC_BASE_PATH:'/Artem_Carbon/',
    PORT:String(port)
   },
   stdio:'ignore'
  });
  const base='http://127.0.0.1:'+port;
  let ready=false;
  for(let i=0;i<70;i++){
   if(app.exitCode!==null)throw Error('API terminated before readiness');
   try{const r=await fetch(base+'/health');if(r.ok){ready=true;break}}catch{}
   await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(ready,true,'isolated API starts with temporary database');
  const buyer={
   lastName:'Иванов',firstName:'Иван',patronymic:'Иванович',
   phone:'+7 (999) 123-45-67',email:'buyer@example.org',instagram:'@artems_carbon',
   personalConsent:true,offerConsent:true,marketingConsent:false
  };
  const create=await fetch(base+'/api/orders',{
   method:'POST',headers:{'Content-Type':'application/json','Origin':'https://motostrelok1.github.io'},
   body:JSON.stringify({email:buyer.email,buyer,items:[{sku:'video_lesson',quantity:2}]})
  });
  assert.equal(create.status,200,'signed Init creates order');
  const {orderId,paymentUrl}=await create.json();
  assert.match(orderId,/^[0-9a-f-]{36}$/i);
  assert.equal(paymentUrl,'https://bank.invalid/offline-payment/1');
  assert.equal(bankRequests.length,1);
  assert.equal(bankRequests[0].Amount,400000,'server owns 2 x 2000 RUB price');
  assert.equal(bankRequests[0].PayType,'O');
  assert.match(bankRequests[0].NotificationURL,/\/api\/payments\/tbank\/notification$/);
  assert.equal(bankRequests[0].Receipt.Taxation,'usn_income');
  assert.equal(bankRequests[0].Receipt.Items[0].Tax,'none');
  // CloudKassir is connected through the T-Bank merchant account: the site's
  // responsibility is to supply a consistent fiscal Receipt in /v2/Init.
  // A mock bank only verifies payload generation, never actual KKT registration.
  assert.equal(bankRequests[0].Receipt.Email,buyer.email);
  assert.equal(bankRequests[0].Receipt.Items.length,1);
  assert.equal(bankRequests[0].Receipt.Items[0].Name,'Изготовление карбоновой детали');
  assert.equal(bankRequests[0].Receipt.Items[0].Quantity,2);
  assert.equal(bankRequests[0].Receipt.Items[0].Price,200000);
  assert.equal(bankRequests[0].Receipt.Items[0].Amount,400000);
  assert.equal(bankRequests[0].Receipt.Items[0].PaymentObject,'service');
  assert.equal(bankRequests[0].Receipt.Items[0].PaymentMethod,'full_payment');
  assert.equal(bankRequests[0].Receipt.Items.reduce((n,i)=>n+i.Amount,0),
   bankRequests[0].Amount,'Fiscal items must match the charge');

  const before=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id IS NOT NULL');
  assert.equal(before.rows[0].n,0,'Init does not assign paid serials');
  const prepayment=await db.query('SELECT number FROM lesson_number_pool WHERE reserved_order_id=$1 ORDER BY number',[orderId]);
  assert.equal(prepayment.rowCount,2,'Init reserves 2 numbers before the bank can capture funds');
  const allReservations=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id IS NOT NULL');
  assert.equal(allReservations.rows[0].n,2);
  const pending=await db.query('SELECT status FROM orders WHERE id=$1',[orderId]);
  assert.equal(pending.rows[0].status,'pending');
  const storedConsents=await db.query(
   'SELECT personal_data_consent_at,marketing_email_consent_at,offer_accepted_at,offer_version FROM orders WHERE id=$1',[orderId]);
  assert.ok(storedConsents.rows[0].personal_data_consent_at,'required consent has timestamp');
   assert.ok(storedConsents.rows[0].offer_accepted_at,'offer acceptance has timestamp');
   assert.equal(storedConsents.rows[0].offer_version,'2026-12-02');
  assert.equal(storedConsents.rows[0].marketing_email_consent_at,null,
   'declined marketing opt-in is NOT recorded as consent');

  const event={
   TerminalKey:'offline-terminal',PaymentId:'offline-1',OrderId:orderId,
   Amount:400000,Success:true,Status:'CONFIRMED'
  };
  const notify=async payload=>fetch(base+'/api/payments/tbank/notification',{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
  });
  const invalid=await notify({...event,Amount:1,Token:createToken(event,'CI-only-secret')});
  assert.equal(invalid.status,403,'tampered amount rejected with invalid signature');
  const signed={...event,Token:createToken(event,'CI-only-secret')};
  const accepted=await notify(signed);
  assert.equal(accepted.status,200);assert.equal(await accepted.text(),'OK');
  const paid=await db.query('SELECT status FROM orders WHERE id=$1',[orderId]);
  assert.equal(paid.rows[0].status,'paid');
  const assigned=await db.query('SELECT number FROM lesson_number_pool WHERE order_id=$1 ORDER BY number',[orderId]);
  assert.equal(assigned.rowCount,2);
  assert.deepEqual(assigned.rows.map(x=>x.number),prepayment.rows.map(x=>x.number),
   'CONFIRMED finalizes original reservation; no newly allocated numbers');
  const remainingReservations=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',[orderId]);
  assert.equal(remainingReservations.rows[0].n,0,'reservation is cleared on confirmation');
  assert.notEqual(assigned.rows[0].number,assigned.rows[1].number);
  assert.ok(assigned.rows.every(x=>x.number>=1&&x.number<=9500));
  const count=await db.query('SELECT sold_lessons FROM public_lesson_sales');
  assert.equal(Number(count.rows[0].sold_lessons),2);
  const mail=await db.query('SELECT state FROM email_outbox WHERE order_id=$1',[orderId]);
  assert.equal(mail.rowCount,1);assert.equal(mail.rows[0].state,'queued');
  const rendered=purchaseMessage({
   id:orderId,email:buyer.email,amount_kopecks:400000,
   items:[{sku:'video_lesson',quantity:2,unit_price_kopecks:200000}],
   lessonNumbers:assigned.rows.map(x=>x.number)
  });
  for(const row of assigned.rows)assert.ok(rendered.text.includes(String(row.number).padStart(4,'0')));
  assert.match(rendered.text,/4\s*000 ₽/);

  const duplicate=await notify(signed);
  assert.equal(duplicate.status,200);
  const [serialCount,queuedCount,eventCount]=await Promise.all([
   db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id=$1',[orderId]),
   db.query('SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',[orderId]),
   db.query('SELECT COUNT(*)::int AS n FROM payment_events WHERE order_id=$1',[orderId])
  ]);
  assert.equal(serialCount.rows[0].n,2,'duplicate webhook does not allocate again');
  assert.equal(queuedCount.rows[0].n,1,'duplicate webhook does not queue again');
  assert.equal(eventCount.rows[0].n,1,'event is idempotent');

  const refund={...event,Status:'REFUNDED'};
  const refunded=await notify({...refund,Token:createToken(refund,'CI-only-secret')});
  assert.equal(refunded.status,200);
  const voided=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id=$1 AND voided_at IS NOT NULL',[orderId]);
  assert.equal(voided.rows[0].n,2,'refunded serials are void, not reissued');
  const afterRefund=await db.query('SELECT sold_lessons FROM public_lesson_sales');
  assert.equal(Number(afterRefund.rows[0].sold_lessons),0);
  assert.equal(bankRequests.length,1,'only local mock bank was called');
  // Independent, simultaneous orders must receive disjoint holds.
  const submit=(quantity)=>fetch(base+'/api/orders',{
   method:'POST',headers:{'Content-Type':'application/json','Origin':'https://motostrelok1.github.io'},
   body:JSON.stringify({email:buyer.email,buyer,items:[{sku:'video_lesson',quantity}]})
  });
  const concurrent=await Promise.all([submit(1),submit(1)]);
  assert.deepEqual(concurrent.map(x=>x.status),[200,200],'concurrent reservations succeed with inventory');
  const created=await Promise.all(concurrent.map(x=>x.json()));
  const rows=await db.query(
   'SELECT number,reserved_order_id FROM lesson_number_pool WHERE reserved_order_id=$1 OR reserved_order_id=$2',
   [created[0].orderId,created[1].orderId]);
  assert.equal(rows.rowCount,2);
  assert.notEqual(rows.rows[0].number,rows.rows[1].number,
   'each concurrent order holds a different serial');

  // A bank /Init error can mean a lost response; preserve the reservation
  // and surface the order ID to customer support without inventing a cancellation.
  rejectNextInit=true;
  const unknown=await submit(1);
  assert.equal(unknown.status,503,'uncertain bank Init is not reported as paid');
  const {orderId:unknownOrderId}=await unknown.json();
  assert.match(unknownOrderId,/^[0-9a-f-]{36}$/i);
  const unresolved=await db.query(
   "SELECT status,provider_payment_id FROM orders WHERE id=$1",[unknownOrderId]);
  assert.equal(unresolved.rows[0].status,'pending');
  assert.equal(unresolved.rows[0].provider_payment_id,null);
  const unknownHold=await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',[unknownOrderId]);
  assert.equal(unknownHold.rows[0].n,1,'unknown Init never releases held number');
  await db.query(
   "UPDATE orders SET created_at=NOW()-INTERVAL '5 minutes' WHERE id=$1",[unknownOrderId]);
  const toReview=await db.query(
   "SELECT COUNT(*)::int AS n FROM orders WHERE status='pending' AND provider_payment_id IS NULL AND created_at < NOW()-INTERVAL '2 minutes'");
  assert.equal(toReview.rows[0].n,1,'admin overview must count unresolved Init');

  // Simulate all remaining inventory being reserved by existing pending orders.
  // This isolated CI test database deliberately has no real payments.
  await db.query(
   `UPDATE lesson_number_pool SET reserved_order_id=$1,reserved_at=NOW(),
    reservation_expires_at=NOW()+INTERVAL '30 minutes'
    WHERE order_id IS NULL AND reserved_order_id IS NULL`,
   [created[0].orderId]);
  const noStock=await submit(1);
  assert.equal(noStock.status,409,'no payment can be initiated with exhausted serial pool');
  assert.equal(bankRequests.length,4,'unavailable order must never call bank Init');

  // Expiration alone is insufficient: pending bank payments remain reserved.
  const secondOrder=created[1].orderId;
  await db.query(
   "UPDATE lesson_number_pool SET reservation_expires_at=NOW()-INTERVAL '1 minute' WHERE reserved_order_id=$1",
   [secondOrder]);
  const bankState={Success:true,Status:'NEW',OrderId:secondOrder,
   PaymentId:'offline-3',TerminalKey:'offline-terminal',Amount:200000};
  const fetchState=async(_url,opts)=>({
   ok:true,json:async()=>({...bankState,PaymentId:JSON.parse(opts.body).PaymentId})
  });
  const reconcile=()=>reconcileReservations({pool:db,terminalKey:'offline-terminal',
   password:'CI-only-secret',endpoint:'http://127.0.0.1:1/v2',
   fetcher:fetchState,logger:{error(){}}});
  const untouched=await reconcile();
  assert.ok(untouched.some(x=>x.orderId===secondOrder&&x.released===0),
   'NEW payment cannot release stale reservation');
  const stillHeld=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',[secondOrder]);
  assert.equal(stillHeld.rows[0].n,1);

  // Wrong bank identity must fail closed even if status claims CANCELED.
  bankState.Status='CANCELED';bankState.Amount=1;
  const mismatch=await reconcile();
  assert.ok(mismatch.some(x=>x.orderId===secondOrder&&x.released===0),
   'GetState amount mismatch never releases');
  bankState.Amount=200000;
  // The bank's FINAL cancellation authorizes a single audited release.
  const safelyReleased=await reconcile();
  assert.ok(safelyReleased.some(x=>x.orderId===secondOrder&&x.released===1));
  const cancelled=await db.query('SELECT status FROM orders WHERE id=$1',[secondOrder]);
  assert.equal(cancelled.rows[0].status,'cancelled');
  const audit=await db.query('SELECT bank_status,released_quantity FROM lesson_reservation_release_audit WHERE order_id=$1',[secondOrder]);
  assert.equal(audit.rowCount,1);
  assert.equal(audit.rows[0].bank_status,'CANCELED');
  assert.equal(audit.rows[0].released_quantity,1);
  const doubleRelease=await reconcile();
  assert.ok(!doubleRelease.some(x=>x.orderId===secondOrder),
   'a cancelled order never enters reconciliation again');

  // Full abandoned video checkout: a real mock /Init reserves one ticket,
  // GetState keeps saying NEW after 30 min, and only a signed mock /Cancel
  // followed by a fresh matching GetState permits release and an audit row.
  // The real production DB, ticket pool and T-Bank terminal are NOT used.
  const availableBeforeRetry=await db.query(
   'SELECT number FROM lesson_number_pool WHERE order_id IS NULL AND reserved_order_id IS NULL');
  assert.equal(availableBeforeRetry.rowCount,1,
   'the earlier confirmed cancellation returned exactly one available number');
  const freedNumber=availableBeforeRetry.rows[0].number;
  const abandonedResponse=await submit(1);
  assert.equal(abandonedResponse.status,200,
   'the recovered ticket can be reserved for a different checkout');
  const abandoned=await abandonedResponse.json();
  const abandonedPaymentId='offline-'+counter;
  assert.equal(bankRequests.at(-1).Amount,200000,'new video checkout totals 2000 RUB');
  assert.equal(bankStates.get(abandonedPaymentId).Status,'NEW');
  assert.notEqual(abandoned.orderId,secondOrder);
  const abandonedHold=await db.query(
   'SELECT number FROM lesson_number_pool WHERE reserved_order_id=$1',[abandoned.orderId]);
  assert.deepEqual(abandonedHold.rows.map(x=>x.number),[freedNumber],
   'new unpaid buyer gets exactly the previously released number');
  const priorAudit=await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_reservation_release_audit WHERE order_id=$1',
   [abandoned.orderId]);
  assert.equal(priorAudit.rows[0].n,0);

  // Simulate expiration by moving only the isolated DB clock; do not wait
  // 30 real minutes or change any VDS reservations.
  await db.query(
   "UPDATE lesson_number_pool SET reservation_expires_at=NOW()-INTERVAL '1 minute' WHERE reserved_order_id=$1",
   [abandoned.orderId]);
  const params={terminalKey:'offline-terminal',password:'CI-only-secret',
   paymentId:abandonedPaymentId,endpoint:'http://127.0.0.1:'+bankPort+'/v2'};
  const beforeCancelState=await getPaymentState(params);
  assert.equal(beforeCancelState.Status,'NEW');
  const reconcileWithBank=()=>reconcileReservations({
   pool:db,terminalKey:'offline-terminal',password:'CI-only-secret',
   endpoint:params.endpoint,logger:{error(){}}
  });
  const whileOpen=await reconcileWithBank();
  assert.ok(whileOpen.some(x=>x.orderId===abandoned.orderId&&x.released===0),
   'deadline alone cannot release a still-open bank payment');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',
   [abandoned.orderId])).rows[0].n,1);

  const bankCancel=await cancelNewPayment(params);
  assert.equal(bankCancel.Status,'CANCELED',
   'mock bank accepted the signed Cancel for unpaid NEW operation');
  assert.equal(bankCancelRequests.length,1,'only one bank Cancel request is made');
  assert.equal(bankCancelRequests[0].PaymentId,abandonedPaymentId);
  assert.ok(validToken(bankCancelRequests[0],'CI-only-secret'),
   'Cancel is authenticated with the correct mock terminal secret');
  assert.equal(bankStates.get(abandonedPaymentId).Status,'CANCELED');
  const confirmedFinal=await getPaymentState(params);
  assert.equal(confirmedFinal.Status,'CANCELED',
   'independent GetState confirms bank terminal cancellation');
  assert.equal(confirmedFinal.OrderId,abandoned.orderId);
  assert.equal(confirmedFinal.Amount,200000);

  const finalOutcome=await reconcileWithBank();
  assert.ok(finalOutcome.some(x=>x.orderId===abandoned.orderId&&
   x.released===1&&x.reason==='released'),
   'only bank-confirmed CANCELED permits release of the reserved ticket');
  const lastOrder=await db.query(
   'SELECT status,provider_payment_id FROM orders WHERE id=$1',[abandoned.orderId]);
  assert.equal(lastOrder.rows[0].status,'cancelled');
  assert.equal(String(lastOrder.rows[0].provider_payment_id),abandonedPaymentId);
  const releasedSerial=await db.query(
   'SELECT number,reserved_order_id,order_id,reservation_expires_at FROM lesson_number_pool WHERE number=$1',
   [freedNumber]);
  assert.equal(releasedSerial.rows[0].number,freedNumber);
  assert.equal(releasedSerial.rows[0].reserved_order_id,null);
  assert.equal(releasedSerial.rows[0].order_id,null);
  assert.equal(releasedSerial.rows[0].reservation_expires_at,null);
  const cancellationAudit=await db.query(
   'SELECT bank_status,released_quantity,provider_payment_id FROM lesson_reservation_release_audit WHERE order_id=$1',
   [abandoned.orderId]);
  assert.equal(cancellationAudit.rowCount,1);
  assert.equal(cancellationAudit.rows[0].bank_status,'CANCELED');
  assert.equal(cancellationAudit.rows[0].released_quantity,1);
  assert.equal(cancellationAudit.rows[0].provider_payment_id,abandonedPaymentId);
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',
   [abandoned.orderId])).rows[0].n,0,
   'no confirmation email for a cancelled unpaid order');
  assert.equal(Number((await db.query('SELECT sold_lessons FROM public_lesson_sales'))
   .rows[0].sold_lessons),0,'unpaid cancellation never increases sales counter');
  assert.ok(!(await reconcileWithBank()).some(x=>x.orderId===abandoned.orderId),
   'second reconciliation does not release twice');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_reservation_release_audit WHERE order_id=$1',
   [abandoned.orderId])).rows[0].n,1,'exactly one durable cancellation audit');
  const lateConfirmation={TerminalKey:'offline-terminal',PaymentId:abandonedPaymentId,
   OrderId:abandoned.orderId,Amount:200000,Success:true,Status:'CONFIRMED'};
  const lateResponse=await notify({
   ...lateConfirmation,Token:createToken(lateConfirmation,'CI-only-secret')
  });
  assert.equal(lateResponse.status,409,
   'late CONFIRMED for cancelled order is flagged for manual bank review, not sold');
  assert.equal((await db.query(
   'SELECT status FROM orders WHERE id=$1',[abandoned.orderId]
  )).rows[0].status,'cancelled');


  // Real automatic cancellation is separately opt-in, even when reconciliation
  // itself is enabled. A second bank GetState is mandatory after /Cancel.
  const autoArgs={
   pool:db,terminalKey:'offline-terminal',password:'CI-only-secret',
   endpoint:'http://127.0.0.1:'+bankPort+'/v2',
   logger:{error(){}}
  };
  const autoReconcile=overrides=>reconcileReservations({...autoArgs,
   autoCancel:true,...overrides});

  const autoResponse=await submit(1);
  assert.equal(autoResponse.status,200);
  const autoOrder=await autoResponse.json();
  const autoPaymentId='offline-'+counter;
  const autoHeld=await db.query(
   'SELECT number FROM lesson_number_pool WHERE reserved_order_id=$1',
   [autoOrder.orderId]);
  assert.equal(autoHeld.rowCount,1,'automatic-cancel candidate has one held number');
  const allPreviousCancels=bankCancelRequests.length;

  const beforeExpiry=await autoReconcile();
  assert.ok(!beforeExpiry.some(x=>x.orderId===autoOrder.orderId),
   'automatic Cancel never runs before the full 30-minute deadline');
  assert.equal(bankCancelRequests.length,allPreviousCancels);
  await db.query(
   "UPDATE lesson_number_pool SET reservation_expires_at=NOW()-INTERVAL '1 minute' WHERE reserved_order_id=$1",
   [autoOrder.orderId]);

  const noAuto=await reconcileReservations({...autoArgs,autoCancel:false});
  assert.ok(noAuto.some(x=>x.orderId===autoOrder.orderId&&x.released===0),
   'explicit disabled auto-cancel still safely preserves NEW pending hold');
  assert.equal(bankCancelRequests.length,allPreviousCancels);

  // A wrong bank amount is not an unpaid-state authorization to Cancel.
  bankStates.get(autoPaymentId).Amount=1;
  const wrongAmount=await autoReconcile();
  assert.ok(wrongAmount.some(x=>x.orderId===autoOrder.orderId&&x.released===0));
  assert.equal(bankCancelRequests.length,allPreviousCancels,
   'mismatching GetState must not trigger bank Cancel');
  bankStates.get(autoPaymentId).Amount=200000;

  // Simulate Cancel reaching bank, but the second GetState failing. Keep the
  // number until another independent status inquiry proves CANCELED.
  let getStateCalls=0;
  const loseSecondState=async(url,options)=>{
   if(url.endsWith('/GetState')&&++getStateCalls===2)
    return {ok:false,json:async()=>({})};
   return fetch(url,options);
  };
  const uncertainCancel=await autoReconcile({fetcher:loseSecondState});
  assert.ok(uncertainCancel.some(x=>x.orderId===autoOrder.orderId&&x.released===0&&x.reason==='error'),
   'lost confirmation after bank Cancel preserves ticket and pending order');
  assert.equal(bankStates.get(autoPaymentId).Status,'CANCELED');
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1',
   [autoOrder.orderId])).rows[0].status,'pending');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',
   [autoOrder.orderId])).rows[0].n,1);
  assert.equal(bankCancelRequests.length,allPreviousCancels+1,
   'exactly one signed Cancel sent for the expired NEW payment');
  assert.ok(validToken(bankCancelRequests.at(-1),'CI-only-secret'));

  // Next timer run recovers an already CANCELED bank result idempotently.
  const recoveredAuto=await autoReconcile();
  assert.ok(recoveredAuto.some(x=>x.orderId===autoOrder.orderId&&x.released===1));
  assert.equal(bankCancelRequests.length,allPreviousCancels+1,
   'never send another Cancel when the bank is already CANCELED');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_reservation_release_audit WHERE order_id=$1',
   [autoOrder.orderId])).rows[0].n,1);
  assert.equal((await db.query(
   'SELECT status FROM orders WHERE id=$1',[autoOrder.orderId]
  )).rows[0].status,'cancelled');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',
   [autoOrder.orderId])).rows[0].n,0);
  assert.ok(!(await autoReconcile()).some(x=>x.orderId===autoOrder.orderId));

  // FORM_SHOWED means the customer opened the checkout but did not pay.
  // T-Bank allows Cancel of this unpaid status: verify the actual automatic
  // NEW/FORM_SHOWED → Cancel → GetState → release flow in one successful run.
  const formResponse=await submit(1);
  assert.equal(formResponse.status,200);
  const formOrder=await formResponse.json();
  const formPaymentId='offline-'+counter;
  bankStates.get(formPaymentId).Status='FORM_SHOWED';
  await db.query(
   "UPDATE lesson_number_pool SET reservation_expires_at=NOW()-INTERVAL '1 minute' WHERE reserved_order_id=$1",
   [formOrder.orderId]);
  const canceledForm=await autoReconcile();
  assert.ok(canceledForm.some(x=>x.orderId===formOrder.orderId&&
   x.released===1&&x.cancelAttempted===true),
   'bank FORM_SHOWED is cancelled and ticket released after verified CANCELED');
  assert.equal(bankStates.get(formPaymentId).Status,'CANCELED');
  assert.equal(bankCancelRequests.length,allPreviousCancels+2);
  assert.ok(validToken(bankCancelRequests.at(-1),'CI-only-secret'));
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',
   [formOrder.orderId])).rows[0].n,0);
  assert.equal((await db.query(
   'SELECT bank_status,released_quantity FROM lesson_reservation_release_audit WHERE order_id=$1',
   [formOrder.orderId])).rows[0].bank_status,'CANCELED');

  // A paid payment is never a candidate for automated bank Cancel, even if
  // the reservation is long overdue or status becomes AUTHORIZED/CONFIRMED.
  const paidStateResponse=await submit(1);
  assert.equal(paidStateResponse.status,200);
  const paidStateOrder=await paidStateResponse.json();
  const paidStatePaymentId='offline-'+counter;
  bankStates.get(paidStatePaymentId).Status='CONFIRMED';
  await db.query(
   "UPDATE lesson_number_pool SET reservation_expires_at=NOW()-INTERVAL '1 minute' WHERE reserved_order_id=$1",
   [paidStateOrder.orderId]);
  const blockedPaid=await autoReconcile();
  assert.ok(blockedPaid.some(x=>x.orderId===paidStateOrder.orderId&&
   x.released===0&&x.reason==='bank_state_not_safe'),
   'never Cancel a bank payment that has already been confirmed');
  assert.equal(bankCancelRequests.length,allPreviousCancels+2);
  assert.equal((await db.query(
   'SELECT status FROM orders WHERE id=$1',[paidStateOrder.orderId]
  )).rows[0].status,'pending',
   'out-of-order bank-confirmation notification remains for manual processing');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',
   [paidStateOrder.orderId])).rows[0].n,1);


  // Simulate a payment changing from NEW to CONFIRMED *between* GetState and
  // Cancel. This is an especially dangerous race for a single-stage terminal:
  // the worker must not release any serial or treat it as unpaid.
  bankStates.get(paidStatePaymentId).Status='NEW';
  const attemptsBeforeRace=bankCancelRequests.length;
  let movedToPaid=false;
  const racingBank=async(url,options)=>{
   if(url.endsWith('/Cancel')&&!movedToPaid){
    movedToPaid=true;
    bankStates.get(paidStatePaymentId).Status='CONFIRMED';
   }
   return fetch(url,options);
  };
  const race=await autoReconcile({fetcher:racingBank});
  assert.ok(race.some(x=>x.orderId===paidStateOrder.orderId&&
   x.released===0&&x.reason==='cancellation_unconfirmed'),
   'bank becomes CONFIRMED immediately before Cancel; no numbers released');
  assert.equal(movedToPaid,true);
  assert.equal(bankStates.get(paidStatePaymentId).Status,'CONFIRMED');
  assert.equal(bankCancelRequests.length,attemptsBeforeRace+1);
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1',
   [paidStateOrder.orderId])).rows[0].status,'pending');
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',
   [paidStateOrder.orderId])).rows[0].n,1);
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_reservation_release_audit WHERE order_id=$1',
   [paidStateOrder.orderId])).rows[0].n,0);


  {
  // Restart with ordinary sales OFF and admin-only 10 RUB fiscal test ON.
  await new Promise(resolve=>{app.once('exit',resolve);app.kill('SIGTERM')});
  app=spawn(process.execPath,['src/app.js'],{
   cwd:new URL('..',import.meta.url).pathname,
   env:{...process.env,DATABASE_URL:dbUrl,PORT:String(port),
    PAYMENTS_ENABLED:'false',FISCAL_SMOKE_ENABLED:'true',EMAIL_ENABLED:'true',
    ADMIN_PASSWORD_HASH:'ci-salt:'+scryptSync('ci-fiscal-admin','ci-salt',64).toString('hex'),
    SESSION_SECRET:'ci-only-fiscal-smoke-secret',
    TBANK_TERMINAL_KEY:'offline-terminal',TBANK_PASSWORD:'CI-only-secret',
    TBANK_API_URL:'http://127.0.0.1:'+bankPort+'/v2',
    TBANK_TAXATION:'usn_income',TBANK_ITEM_TAX:'none',
    API_PUBLIC_URL:'https://offline.example.invalid',
    PUBLIC_SITE_URL:'https://motostrelok1.github.io',PUBLIC_BASE_PATH:'/Artem_Carbon/'},
   stdio:'ignore'
  });
  let ready2=false;
  for(let i=0;i<70;i++){
   if(app.exitCode!==null)throw Error('Fiscal smoke process exited');
   try{const x=await fetch(base+'/health');if(x.ok){ready2=true;break}}catch{}
   await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(ready2,true);
  assert.equal((await fetch(base+'/api/orders',{
   method:'POST',headers:{'Content-Type':'application/json','Origin':'https://motostrelok1.github.io'},
   body:JSON.stringify({email:buyer.email,items:[{sku:'video_lesson',quantity:1}]})
  })).status,503,'public checkout remains disabled');
  const smokeRequest=(cookie,origin='https://motostrelok1.github.io')=>fetch(base+'/api/admin/fiscal-smoke',{
   method:'POST',headers:{'Content-Type':'application/json','Origin':origin,...(cookie?{Cookie:cookie}:{})},
   body:JSON.stringify({email:buyer.email,confirmRealPayment:true})
  });
  assert.equal((await smokeRequest()).status,401);
  const login=await fetch(base+'/api/admin/login',{
   method:'POST',headers:{'Content-Type':'application/json','Origin':'https://motostrelok1.github.io'},
   body:JSON.stringify({password:'ci-fiscal-admin'})
  });
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie?.startsWith('artems_admin='));
  const cancelledAdmin=await fetch(base+'/api/admin/orders?status=cancelled',{
   headers:{Cookie:cookie}
  });
  assert.equal(cancelledAdmin.status,200);
  const cancelledAdminData=await cancelledAdmin.json();
  const abandonedReport=cancelledAdminData.items.find(x=>x.order_id===abandoned.orderId);
  assert.ok(abandonedReport,'abandoned checkout is visible in the admin order report');
  assert.equal(abandonedReport.status,'cancelled');
  assert.equal(abandonedReport.amount_kopecks,'200000');
  assert.equal(abandonedReport.active_numbers.length,0,
   'cancelled checkout exposes no active ticket numbers to the admin');

  assert.equal((await fetch(base+'/api/admin/unpaid-orders')).status,401,
   'confidential unpaid order list requires admin authentication');
  assert.equal((await fetch(base+'/api/admin/unpaid-orders?status=wrong',{
   headers:{Cookie:cookie}
  })).status,400,'unknown unpaid filter rejected');
  const reportResponse=await fetch(base+'/api/admin/unpaid-orders?status=all',{
   headers:{Cookie:cookie}
  });
  assert.equal(reportResponse.status,200);
  assert.match(reportResponse.headers.get('cache-control'),/no-store/);
  const report=await reportResponse.json();
  assert.ok(report.metrics.pending>=1);
  assert.ok(report.metrics.cancelled>=1);
  assert.ok(report.metrics.missing_payment_id>=1);
  const pendingNoId=report.items.find(x=>x.order_id===unknownOrderId);
  assert.ok(pendingNoId,'missing PaymentId checkout is visible in the report');
  assert.equal(pendingNoId.bank_review_required,true);
  assert.equal(pendingNoId.held_numbers.length,1);
  assert.ok(pendingNoId.reservation_expires_at);
  const cancelledReport=report.items.find(x=>x.order_id===abandoned.orderId);
  assert.ok(cancelledReport,'cancelled order is visible in unpaid analytics');
  assert.equal(cancelledReport.status,'cancelled');
  assert.equal(cancelledReport.cancellation_bank_status,'CANCELED');
  assert.ok(cancelledReport.released_at);
  assert.equal(cancelledReport.held_numbers.length,0);
  const cancelledOnly=await fetch(base+'/api/admin/unpaid-orders?status=cancelled',{
   headers:{Cookie:cookie}
  });
  assert.equal(cancelledOnly.status,200);
  assert.ok((await cancelledOnly.json()).items.every(x=>x.status==='cancelled'));

  const adminAnalytics=await fetch(base+'/api/admin/analytics?period=all',{
   headers:{Cookie:cookie}
  });
  assert.equal(adminAnalytics.status,200);
  assert.equal((await adminAnalytics.json()).paidOrders,0,
   'abandoned checkout never contributes to paid sales analytics');

  assert.equal((await smokeRequest(cookie,'https://evil.example')).status,403);
  const start=await smokeRequest(cookie);
  assert.equal(start.status,200);
  let smoke=await start.json();
  assert.equal(smoke.amountKopecks,1000);
  assert.ok(smoke.paymentUrl.startsWith('https://bank.invalid/'));
  const bankSmoke=bankRequests.at(-1);
  assert.equal(bankSmoke.Amount,1000);
  assert.equal(bankSmoke.Receipt.Email,buyer.email);
  assert.equal(bankSmoke.Receipt.Items[0].Price,1000);
  assert.equal(bankSmoke.Receipt.Items[0].Amount,1000);
  assert.equal(bankSmoke.Receipt.Items[0].Quantity,1);
  assert.equal(bankSmoke.Receipt.Items[0].Tax,'none');
  assert.equal(bankSmoke.Receipt.Items[0].PaymentObject,'intellectual_activity');
  assert.equal((await smokeRequest(cookie)).status,409,'only one test order');
  const oldOrderId=smoke.orderId;
  const pendingStatus=await fetch(base+'/api/admin/fiscal-smoke',{headers:{Cookie:cookie}});
  assert.equal(pendingStatus.status,200);
  assert.equal((await pendingStatus.json()).order.payment_url,smoke.paymentUrl,
   'admin may safely reopen a saved bank PaymentURL without another Init');
  const cancelApi=(cookie,origin='https://motostrelok1.github.io')=>fetch(
   base+'/api/admin/fiscal-smoke/cancel',{
    method:'POST',headers:{'Content-Type':'application/json','Origin':origin,...(cookie?{Cookie:cookie}:{})},
    body:JSON.stringify({confirmCancel:true})
   });
  assert.equal((await cancelApi(null)).status,401,'anonymous cannot cancel');
  assert.equal((await cancelApi(cookie,'https://evil.example')).status,403,'cancellation blocks CSRF');
  // A forged bank amount must make cancellation fail closed.
  const oldBankId='offline-'+counter;
  bankStates.get(oldBankId).Amount=123;
  assert.equal((await cancelApi(cookie)).status,409,'bank identity mismatch cannot cancel');
  bankStates.get(oldBankId).Amount=1000;
  assert.equal((await cancelApi(cookie)).status,200,'unpaid NEW bank payment canceled');
  const oldState=await db.query('SELECT status FROM orders WHERE id=$1',[oldOrderId]);
  assert.equal(oldState.rows[0].status,'cancelled');
  assert.equal(bankStates.get(oldBankId).Status,'CANCELED');
  const second=await smokeRequest(cookie);
  assert.equal(second.status,200,'one replacement allowed only after confirmed bank cancellation');
  smoke=await second.json();
  assert.notEqual(smoke.orderId,oldOrderId);
  assert.equal(smoke.amountKopecks,1000);
  assert.equal((await smokeRequest(cookie)).status,409,'replacement is the only active test');

  const other={TerminalKey:'offline-terminal',PaymentId:'offline-2',OrderId:created[0].orderId,
   Amount:200000,Success:true,Status:'CONFIRMED'};
  assert.equal((await notify({...other,Token:createToken(other,'CI-only-secret')})).status,503,
   'smoke flag does not authorize ordinary webhook');
  const event={TerminalKey:'offline-terminal',PaymentId:'offline-'+counter,OrderId:smoke.orderId,
   Amount:1000,Success:true,Status:'CONFIRMED'};
  const signed={...event,Token:createToken(event,'CI-only-secret')};
  assert.equal((await notify(signed)).status,200);
  assert.equal((await notify(signed)).status,200,'duplicate webhook idempotent');
  const paid=await db.query('SELECT status FROM orders WHERE id=$1',[smoke.orderId]);
  assert.equal(paid.rows[0].status,'paid');
  assert.equal((await fetch(base+'/api/admin/buyers')).status,401,
   'buyers personal data must never be public');
  assert.equal((await fetch(base+'/api/admin/buyers/export.xlsx')).status,401,
   'Excel export must require admin session');
  const buyersResponse=await fetch(base+'/api/admin/buyers',{
   headers:{Cookie:cookie}});
  assert.equal(buyersResponse.status,200);
  const buyers=await buyersResponse.json();
  assert.ok(buyers.total>=1);
  const buyerRow=buyers.items.find(x=>x.email===buyer.email);
  assert.ok(buyerRow,'paid email appears in buyer summary');
  assert.ok(buyerRow.orders>=1);
  assert.equal(typeof buyerRow.paidKopecks,'number');
  const searchBuyer=await fetch(base+'/api/admin/buyers?search=nonexistent-888',{
   headers:{Cookie:cookie}});
  assert.equal((await searchBuyer.json()).total,0);
  const exportResponse=await fetch(base+'/api/admin/buyers/export.xlsx',{
   headers:{Cookie:cookie}});
  assert.equal(exportResponse.status,200);
  assert.match(exportResponse.headers.get('content-type'),/spreadsheetml/);
  assert.match(exportResponse.headers.get('cache-control'),/no-store/);
  const workbook=Buffer.from(await exportResponse.arrayBuffer());
  assert.equal(workbook.subarray(0,4).toString('hex'),'504b0304');
  assert.ok(workbook.includes(Buffer.from('Покупатели','utf8')));
  assert.ok(workbook.includes(Buffer.from(buyer.email,'utf8')));

  const mail=await db.query('SELECT COUNT(*)::int n FROM email_outbox WHERE order_id=$1',[smoke.orderId]);
  assert.equal(mail.rows[0].n,1);
  const numbers=await db.query('SELECT COUNT(*)::int n FROM lesson_number_pool WHERE order_id=$1 OR reserved_order_id=$1',[smoke.orderId]);
  assert.equal(numbers.rows[0].n,0);
  const sold=await db.query('SELECT sold_lessons FROM public_lesson_sales');
  assert.equal(Number(sold.rows[0].sold_lessons),0);
  const state=await fetch(base+'/api/admin/fiscal-smoke',{headers:{Cookie:cookie}});
  const firstPaidStatus=await state.json();
  assert.equal(firstPaidStatus.order.status,'paid');
  assert.equal(firstPaidStatus.completedPayments,1);
  assert.equal(firstPaidStatus.maxCompletedPayments,4);
  assert.equal(firstPaidStatus.canCreate,true,'one more admin-only payment is allowed');

  const repeatResponse=await smokeRequest(cookie);
  assert.equal(repeatResponse.status,200,'second independent 10 RUB order can be created');
  const repeat=await repeatResponse.json();
  assert.equal(repeat.amountKopecks,1000);
  assert.notEqual(repeat.orderId,smoke.orderId,'second order has a new identity');
  assert.notEqual(repeat.paymentUrl,smoke.paymentUrl,'second order has a new checkout link');
  assert.equal(bankRequests.at(-1).Amount,1000);
  assert.equal(bankRequests.at(-1).Receipt.Items[0].Tax,'none');
  assert.equal((await smokeRequest(cookie)).status,409,
   'cannot start a third attempt while second payment is pending');

  const repeatEvent={TerminalKey:'offline-terminal',PaymentId:'offline-'+counter,
   OrderId:repeat.orderId,Amount:1000,Success:true,Status:'CONFIRMED'};
  const repeatSigned={...repeatEvent,Token:createToken(repeatEvent,'CI-only-secret')};
  assert.equal((await notify(repeatSigned)).status,200,
   'second signed 10 RUB bank payment confirms successfully');
  assert.equal((await notify(repeatSigned)).status,200,
   'second webhook is idempotent');
  const repeatOrder=await db.query('SELECT status FROM orders WHERE id=$1',[repeat.orderId]);
  assert.equal(repeatOrder.rows[0].status,'paid');
  const repeatMail=await db.query('SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',[repeat.orderId]);
  assert.equal(repeatMail.rows[0].n,1,'second purchase queues its own confirmation email');
  const repeatNumbers=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id=$1 OR reserved_order_id=$1',[repeat.orderId]);
  assert.equal(repeatNumbers.rows[0].n,0,'second promo order cannot issue lesson numbers');
  const capResult=await fetch(base+'/api/admin/fiscal-smoke',{headers:{Cookie:cookie}});
  const cappedStatus=await capResult.json();
  assert.equal(cappedStatus.completedPayments,2);
  assert.equal(cappedStatus.pendingPayments,0);
  assert.equal(cappedStatus.canCreate,true,'one last admin-only 10 RUB payment is available');
  const thirdResponse=await smokeRequest(cookie);
  assert.equal(thirdResponse.status,200,'third independent 10 RUB payment can be created');
  const third=await thirdResponse.json();
  assert.equal(third.amountKopecks,1000);
  assert.notEqual(third.orderId,repeat.orderId);
  assert.equal((await smokeRequest(cookie)).status,409,
   'fourth attempt blocked while third is pending');
  const thirdEvent={TerminalKey:'offline-terminal',PaymentId:'offline-'+counter,
   OrderId:third.orderId,Amount:1000,Success:true,Status:'CONFIRMED'};
  const thirdSigned={...thirdEvent,Token:createToken(thirdEvent,'CI-only-secret')};
  assert.equal((await notify(thirdSigned)).status,200);
  assert.equal((await notify(thirdSigned)).status,200,'third payment webhook idempotent');
  const thirdOrder=await db.query('SELECT status FROM orders WHERE id=$1',[third.orderId]);
  assert.equal(thirdOrder.rows[0].status,'paid');
  const thirdMail=await db.query('SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',[third.orderId]);
  assert.equal(thirdMail.rows[0].n,1);
  const thirdNumbers=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id=$1 OR reserved_order_id=$1',[third.orderId]);
  assert.equal(thirdNumbers.rows[0].n,0,'third diagnostic must not consume lesson numbers');
  const finalCap=await fetch(base+'/api/admin/fiscal-smoke',{headers:{Cookie:cookie}});
  const finalCapStatus=await finalCap.json();
  assert.equal(finalCapStatus.completedPayments,3);
  assert.equal(finalCapStatus.maxCompletedPayments,4);
  assert.equal(finalCapStatus.canCreate,true,'fourth and final diagnostic payment remains available');
  const fourthResponse=await smokeRequest(cookie);
  assert.equal(fourthResponse.status,200,'fourth independent 10 RUB payment can be created');
  const fourth=await fourthResponse.json();
  assert.equal(fourth.amountKopecks,1000);
  assert.notEqual(fourth.orderId,third.orderId,'fourth payment must have unique order id');
  assert.equal((await smokeRequest(cookie)).status,409,
   'fifth attempt blocked while fourth is pending');
  const fourthEvent={TerminalKey:'offline-terminal',PaymentId:'offline-'+counter,
   OrderId:fourth.orderId,Amount:1000,Success:true,Status:'CONFIRMED'};
  const fourthSigned={...fourthEvent,Token:createToken(fourthEvent,'CI-only-secret')};
  assert.equal((await notify(fourthSigned)).status,200);
  assert.equal((await notify(fourthSigned)).status,200,'fourth payment webhook idempotent');
  const fourthOrder=await db.query('SELECT status FROM orders WHERE id=$1',[fourth.orderId]);
  assert.equal(fourthOrder.rows[0].status,'paid');
  const fourthMail=await db.query('SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',[fourth.orderId]);
  assert.equal(fourthMail.rows[0].n,1,'fourth payment queues confirmation');
  const fourthNumbers=await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id=$1 OR reserved_order_id=$1',[fourth.orderId]);
  assert.equal(fourthNumbers.rows[0].n,0,'fourth diagnostic must not consume lesson numbers');
  const fourthCap=await fetch(base+'/api/admin/fiscal-smoke',{headers:{Cookie:cookie}});
  const fourthCapStatus=await fourthCap.json();
  assert.equal(fourthCapStatus.completedPayments,4);
  assert.equal(fourthCapStatus.maxCompletedPayments,4);
  assert.equal(fourthCapStatus.pendingPayments,0);
  assert.equal(fourthCapStatus.canCreate,false);
  assert.equal((await smokeRequest(cookie)).status,409,'fifth paid 10 RUB test is blocked');

  const refund={...event,Status:'REFUNDED'};
  assert.equal((await notify({...refund,Token:createToken(refund,'CI-only-secret')})).status,200);
  const refunded=await db.query('SELECT status FROM orders WHERE id=$1',[smoke.orderId]);
  assert.equal(refunded.rows[0].status,'refunded');
  const afterRefund=await fetch(base+'/api/admin/fiscal-smoke',{headers:{Cookie:cookie}});
  assert.equal((await afterRefund.json()).canCreate,false,'refund does not reset the four-test limit');
  }

  // /Init succeeded at bank but DB never received its PaymentId.
  // Restore synthetic no-stock setup only inside disposable CI PostgreSQL.
  await db.query("UPDATE lesson_number_pool SET reserved_order_id=NULL,reserved_at=NULL,reservation_expires_at=NULL WHERE reserved_order_id=$1 AND order_id IS NULL",[created[0].orderId]);
  const ownerId=(await db.query('SELECT id FROM customers WHERE email=$1',[buyer.email])).rows[0].id;
  const rescue={pool:db,terminalKey:'offline-terminal',password:'CI-only-secret',
   endpoint:'http://127.0.0.1:'+bankPort+'/v2',logger:{error(){}}};
  const createOrphan=async(state='NEW')=>{
   const id=randomUUID(),c=await db.connect();
   try{
    await c.query('BEGIN');
    await c.query('INSERT INTO orders(id,customer_id,amount_kopecks) VALUES($1,$2,200000)',[id,ownerId]);
    await c.query("INSERT INTO order_items(order_id,sku,quantity,unit_price_kopecks) VALUES($1,'video_lesson',1,200000)",[id]);
    await reserveLessonNumbers(c,id,1);
    await c.query('COMMIT');
   }catch(error){await c.query('ROLLBACK').catch(()=>{});throw error}finally{c.release()}
   const payload={TerminalKey:'offline-terminal',OrderId:id,Amount:200000};
   const response=await fetch(rescue.endpoint+'/Init',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...payload,Token:createToken(payload,'CI-only-secret')})
   });
   assert.equal(response.status,200);
   const info=await response.json();
   bankStates.get(info.PaymentId).Status=state;
   await db.query("UPDATE orders SET created_at=NOW()-INTERVAL '5 minutes' WHERE id=$1",[id]);
   return {id,paymentId:info.PaymentId};
  };
  const lookup=await checkOrder({...rescue,orderId:unknownOrderId});
  assert.deepEqual(lookup,[]);
  const missing=await recoverMissingPaymentIds({...rescue,onlyOrderId:unknownOrderId});
  assert.equal(missing[0].result,'not_found');
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',[unknownOrderId])).rows[0].n,1);

  const pendingRecovery=await createOrphan('NEW');
  const initCalls=bankRequests.length;
  assert.equal((await recoverMissingPaymentIds({...rescue,onlyOrderId:pendingRecovery.id}))[0].result,'linked_pending');
  assert.equal(bankRequests.length,initCalls,'recovery must never re-run /Init');
  assert.equal((await db.query('SELECT provider_payment_id FROM orders WHERE id=$1',[pendingRecovery.id])).rows[0].provider_payment_id,pendingRecovery.paymentId);
  assert.deepEqual(await recoverMissingPaymentIds({...rescue,onlyOrderId:pendingRecovery.id}),[]);

  const paidRecovery=await createOrphan('CONFIRMED');
  assert.equal((await recoverMissingPaymentIds({...rescue,onlyOrderId:paidRecovery.id}))[0].result,'paid');
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1',[paidRecovery.id])).rows[0].status,'paid');
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE order_id=$1',[paidRecovery.id])).rows[0].n,1);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM email_outbox WHERE order_id=$1',[paidRecovery.id])).rows[0].n,1);

  const cancelledRecovery=await createOrphan('CANCELED');
  assert.equal((await recoverMissingPaymentIds({...rescue,onlyOrderId:cancelledRecovery.id}))[0].result,'cancelled');
  assert.equal((await db.query('SELECT status FROM orders WHERE id=$1',[cancelledRecovery.id])).rows[0].status,'cancelled');
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM lesson_reservation_release_audit WHERE order_id=$1',[cancelledRecovery.id])).rows[0].n,1);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',[cancelledRecovery.id])).rows[0].n,0);

  const ambiguousRecovery=await createOrphan('NEW');
  const second={TerminalKey:'offline-terminal',OrderId:ambiguousRecovery.id,Amount:200000};
  assert.equal((await fetch(rescue.endpoint+'/Init',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({...second,Token:createToken(second,'CI-only-secret')})})).status,200);
  assert.equal((await recoverMissingPaymentIds({...rescue,onlyOrderId:ambiguousRecovery.id}))[0].result,'ambiguous');
  assert.equal((await db.query('SELECT provider_payment_id FROM orders WHERE id=$1',[ambiguousRecovery.id])).rows[0].provider_payment_id,null);
  const wrongAmountRecovery=await createOrphan('NEW');
  bankStates.get(wrongAmountRecovery.paymentId).Amount=1;
  assert.equal((await recoverMissingPaymentIds({...rescue,onlyOrderId:wrongAmountRecovery.id}))[0].result,'bank_mismatch');
  assert.equal((await db.query('SELECT provider_payment_id FROM orders WHERE id=$1',[wrongAmountRecovery.id])).rows[0].provider_payment_id,null);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM lesson_number_pool WHERE reserved_order_id=$1',[wrongAmountRecovery.id])).rows[0].n,1);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM payment_recovery_audit WHERE order_id=ANY($1::uuid[])',
   [[pendingRecovery.id,paidRecovery.id,cancelledRecovery.id]])).rows[0].n,3);

  // Final isolated public-goods checkout: no direct API bypass of either
  // visible checkbox, even when only the buyer's email is collected.
  await new Promise(resolve=>{app.once('exit',resolve);app.kill('SIGTERM')});
  app=spawn(process.execPath,['src/app.js'],{
   cwd:new URL('..',import.meta.url).pathname,
   env:{...process.env,DATABASE_URL:dbUrl,PORT:String(port),
    PAYMENTS_ENABLED:'true',FISCAL_SMOKE_ENABLED:'false',EMAIL_ENABLED:'false',
    TBANK_TERMINAL_KEY:'offline-terminal',TBANK_PASSWORD:'CI-only-secret',
    TBANK_API_URL:'http://127.0.0.1:'+bankPort+'/v2',
    TBANK_TAXATION:'usn_income',TBANK_ITEM_TAX:'none',
    API_PUBLIC_URL:'https://offline.example.invalid',
    PUBLIC_SITE_URL:'https://motostrelok1.github.io',
    PUBLIC_BASE_PATH:'/Artem_Carbon/'},
   stdio:'ignore'
  });
  let goodsReady=false;
  for(let k=0;k<70;k++){
   if(app.exitCode!==null)throw Error('Physical checkout test API exited');
   try{const health=await fetch(base+'/health');if(health.ok){goodsReady=true;break}}catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(goodsReady,true);
  const physicalPayload={email:'physical@example.org',
   items:[{sku:'carbon_knife',quantity:1}]};
  const physicalHeaders={'Content-Type':'application/json',
   Origin:'https://motostrelok1.github.io'};
  const physicalCheckout=async payload=>fetch(base+'/api/orders',{
   method:'POST',headers:physicalHeaders,body:JSON.stringify(payload)
  });
  const missingLegal=await physicalCheckout(physicalPayload);
  assert.equal(missingLegal.status,400,'physical checkout requires explicit legal consents');
  assert.equal((await physicalCheckout({...physicalPayload,buyer:{
   offerConsent:true,personalConsent:false
  }})).status,400,'privacy consent cannot be bypassed');
  assert.equal((await physicalCheckout({...physicalPayload,buyer:{
   offerConsent:false,personalConsent:true
  }})).status,400,'offer cannot be bypassed');
  const goods=await physicalCheckout({...physicalPayload,buyer:{
   offerConsent:true,personalConsent:true,marketingConsent:false
  }});
  assert.equal(goods.status,200,'physical product can be purchased after both legal consents');
  const productOrder=await goods.json();
  assert.match(productOrder.paymentUrl,/^https:\/\//);
  const legalEvidence=await db.query(
   'SELECT offer_accepted_at,offer_version,personal_data_consent_at,consent_policy_version,'+
   'marketing_email_consent_at FROM orders WHERE id=$1',[productOrder.orderId]);
  assert.ok(legalEvidence.rows[0].offer_accepted_at);
  assert.ok(legalEvidence.rows[0].personal_data_consent_at);
  assert.equal(legalEvidence.rows[0].offer_version,'2026-12-02');
  assert.equal(legalEvidence.rows[0].consent_policy_version,'2026-12-02');
  assert.equal(legalEvidence.rows[0].marketing_email_consent_at,null);
  const goodItems=await db.query('SELECT sku,quantity FROM order_items WHERE order_id=$1',
   [productOrder.orderId]);
  assert.deepEqual(goodItems.rows.map(x=>x.sku),['carbon_knife']);
  assert.equal((await db.query(
   'SELECT COUNT(*)::int AS n FROM lesson_number_pool '+
   'WHERE reserved_order_id=$1 OR order_id=$1',[productOrder.orderId]
  )).rows[0].n,0,'physical goods must never reserve participation numbers');





 }finally{
  if(app && app.exitCode===null){app.kill('SIGTERM');await new Promise(resolve=>{app.once('exit',resolve);setTimeout(resolve,1000).unref()})}
  await new Promise(resolve=>mockBank.close(resolve));
  await db.end();
 }
});
