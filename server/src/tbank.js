import {createHash,timingSafeEqual} from 'node:crypto';
export function createToken(fields,password){
 const pairs=Object.entries({...fields,Password:password})
  .filter(([key,value])=>key!=='Token' && value!==null && value!==undefined && (typeof value==='string'||typeof value==='number'||typeof value==='boolean'))
  .sort(([a],[b])=>a.localeCompare(b,'en'));
 return createHash('sha256').update(pairs.map(([,v])=>String(v)).join(''),'utf8').digest('hex');
}
export function validToken(fields,password){
 if(typeof fields?.Token!=='string'||!/^[0-9a-f]{64}$/i.test(fields.Token))return false;
 const expected=Buffer.from(createToken(fields,password),'hex'),received=Buffer.from(fields.Token,'hex');
 return timingSafeEqual(expected,received);
}
export function buildInit({terminalKey,password,orderId,amount,description,notificationUrl,successUrl,failUrl,email,receipt}){
 const payload={
  TerminalKey:terminalKey,Amount:amount,OrderId:orderId,PayType:'O',Description:description,
  NotificationURL:notificationUrl,SuccessURL:successUrl,FailURL:failUrl,
  DATA:{Email:email},
  Receipt:receipt
 };
 payload.Token=createToken(payload,password);
 return payload;
}
export async function initPayment(payload,baseUrl,fetcher=fetch){
 const response=await fetcher(baseUrl.replace(/\/$/,'')+'/Init',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)
 });
 if(!response.ok)throw new Error('T-Bank endpoint unavailable');
 const result=await response.json();
 if(result.Success!==true||typeof result.PaymentURL!=='string'||!/^https:\/\//.test(result.PaymentURL)||!result.PaymentId)throw new Error('T-Bank Init failed');
 return result;
}

// Cancel ONLY a bank-verified unpaid NEW or FORM_SHOWED payment.
// The caller must first check bank and order identity, serialize against the
// webhook, then independently verify the final GetState CANCELED before
// releasing any reserved lesson number. Never use this to refund paid orders.
export async function cancelNewPayment({terminalKey,password,paymentId,endpoint},fetcher=fetch){
 if(!terminalKey||!password||!paymentId||!endpoint)throw Error('Cancel configuration incomplete');
 const payload={TerminalKey:terminalKey,PaymentId:String(paymentId)};
 payload.Token=createToken(payload,password);
 const response=await fetcher(endpoint.replace(/\/$/,'')+'/Cancel',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)
 });
 if(!response.ok)throw Error('Cancel request failed');
 const result=await response.json();
 if(result.Success!==true||String(result.PaymentId)!==String(paymentId)||
    result.Status!=='CANCELED')throw Error('Cancel result not authoritative');
 return result;
}

/**
 * Read-only status inquiry. A request timeout or malformed response must not
 * release a held serial number; the reconciliation worker fails closed.
 */
export async function getPaymentState({terminalKey,password,paymentId,endpoint},fetcher=fetch){
 if(!terminalKey||!password||!paymentId||!endpoint)throw new Error('GetState configuration incomplete');
 const payload={TerminalKey:terminalKey,PaymentId:String(paymentId)};
 payload.Token=createToken(payload,password);
 const response=await fetcher(endpoint.replace(/\/$/,'')+'/GetState',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)
 });
 if(!response.ok)throw new Error('GetState request failed');
 const state=await response.json();
 if(state.Success!==true||String(state.PaymentId)!==String(paymentId)||
    typeof state.Status!=='string')
  throw new Error('GetState response not authoritative');
 return state;
}


/**
 * Query an order by merchant OrderId when /Init's response was lost.
 * T-Bank's classic e-acquiring /v2/CheckOrder returns Payments[], not the
 * same response shape as /GetState. Treat it as DISCOVERY only: callers must
 * independently confirm each discovered PaymentId using /GetState.
 */
export async function checkOrder({terminalKey,password,orderId,endpoint},fetcher=fetch){
 if(!terminalKey||!password||!orderId||!endpoint)throw Error('CheckOrder configuration incomplete');
 const payload={TerminalKey:terminalKey,OrderId:String(orderId)};
 payload.Token=createToken(payload,password);
 const response=await fetcher(endpoint.replace(/\/$/,'')+'/CheckOrder',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)
 });
 if(!response.ok)throw Error('CheckOrder request failed');
 const data=await response.json();
 if(data.Success!==true||data.TerminalKey!==terminalKey||
    String(data.OrderId)!==String(orderId)||!Array.isArray(data.Payments)||
    data.Payments.length>25)
  throw Error('CheckOrder response not authoritative');
 return data.Payments;
}
