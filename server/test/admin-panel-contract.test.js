import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// In CI the admin assets live next to server/ in the repository.
// On the VDS they are deployed to /opt/artems-carbon/site/admin/;
// /opt/artems-carbon/admin/ may contain stale files from older deployments.
// Prefer the actual deployed site to avoid false failures and stale checks.
const read = async path => {
 if(path.startsWith('../../admin/')){
  const livePath='../../site/admin/'+path.slice('../../admin/'.length);
  try{return await readFile(new URL(livePath,import.meta.url),'utf8')}
  catch(error){if(error.code!=='ENOENT')throw error}
 }
 return readFile(new URL(path,import.meta.url),'utf8');
};

test('admin panel uses server-side session and has no demo password fallback', async()=>{
 const html=await read('../../admin/index.html');
 const js=await read('../../admin/admin.js');
 const api=await read('../src/app.js');
 assert.match(html,/admin\.js/);
 assert.match(html,/admin\.css/);
 assert.doesNotMatch(html,/666666|демо-админку/i);
 assert.doesNotMatch(js,/666666|localStorage|sessionStorage/);
 assert.match(js,/\/api\/admin\/login/);
 assert.match(js,/\/api\/admin\/session/);
 assert.match(js,/credentials:'same-origin'/);
 assert.doesNotMatch(js,/\.innerHTML\s*=/);
 assert.match(api,/app\.get\('\/api\/admin\/session',adminAuth/);
 assert.match(api,/HttpOnly; Secure; SameSite=Strict/);
 assert.match(api,/scryptSync/);
});

test('all admin views are wired to read-only server endpoints', async()=>{
 const html=await read('../../admin/index.html');
 const js=await read('../../admin/admin.js');
 const api=await read('../src/app.js');
 for(const view of ['overview','analytics','orders','catalog','mail','system']){
  assert.match(html,new RegExp('data-view="'+view+'"'));
  assert.match(js,new RegExp(view+':load'));
 }
 for(const route of ['overview','analytics','orders','catalog','email-status','system']){
  assert.ok(api.includes('/api/admin/'+route), 'missing admin API route '+route);
 }
 assert.match(api,/app\.get\('\/api\/admin\/orders'/);
 assert.match(api,/app\.get\('\/api\/admin\/analytics'/);
 assert.match(api,/app\.get\('\/api\/admin\/email-status'/);
});

test('admin interface renders external data as text, not HTML', async()=>{
 const js=await read('../../admin/admin.js');
 assert.match(js,/textContent/);
 assert.match(js,/createElement/);
 assert.doesNotMatch(js,/\.innerHTML\s*=/);
});

test('unknown bank Init outcomes are visible to admin, not auto-released',async()=>{
 const js=await read('../../admin/admin.js');
 const api=await read('../src/app.js');
 assert.match(api,/payment_id_unconfirmed/);
 assert.match(api,/bank_review_required/);
 assert.match(api,/Payment initiation unconfirmed/);
 assert.match(js,/Нужна сверка с банком/);
 assert.match(js,/Не освобождать номера автоматически/);
});

test('fiscal smoke is admin-only and checkout never exposes the promo SKU',async()=>{
 const html=await read('../../admin/index.html');
 const js=await read('../../admin/admin.js');
 const api=await read('../src/app.js');
 assert.match(html,/id="fiscalSmokeForm"/);
 assert.match(html,/id="fiscalSmokeConfirm"/);
 assert.match(js,/\/api\/admin\/fiscal-smoke/);
 assert.match(api,/app\.post\('\/api\/admin\/fiscal-smoke',adminAuth/);
 assert.match(api,/if\(!fiscalSmokeEnabled\|\|enabled\)/);
 assert.match(api,/if\(req\.headers\.origin!==origin\)/);
 assert.doesNotMatch(js,/\.innerHTML\s*=/);
});

test('recovery controls use admin-authenticated routes and preserve bank URL',async()=>{
 const html=await read('../../admin/index.html');
 const js=await read('../../admin/admin.js');
 const api=await read('../src/app.js');
 assert.match(html,/id="fiscalSmokeCancel"/);
 assert.match(js,/parseBankPaymentUrl/);
 assert.match(js,/payment_url/);
 assert.match(js,/confirmCancel:true/);
 assert.match(api,/smoke_payment_url/);
 assert.match(api,/app\.post\('\/api\/admin\/fiscal-smoke\/cancel',adminAuth/);
 assert.match(api,/state\.Status==='NEW'/);
 assert.match(api,/state\.TerminalKey!==config\.terminal/);
});


test('new fiscal test payment opens bank tab automatically and keeps manual fallback',async()=>{
 const html=await read('../../admin/index.html');
 const js=await read('../../admin/admin.js');
 const start=js.indexOf("document.getElementById('fiscalSmokeForm')"); // optional alias
 const handlerStart=js.indexOf("$('fiscalSmokeForm').addEventListener('submit'");
 const handlerEnd=js.indexOf("$('fiscalSmokeCancel').addEventListener",handlerStart);
 assert.ok(handlerStart>=0&&handlerEnd>handlerStart);
 const handler=js.slice(handlerStart,handlerEnd);
 const open=handler.indexOf("window.open('about:blank','_blank')");
 const init=handler.indexOf("await api('/api/admin/fiscal-smoke'");
 assert.ok(open>=0&&init>open,'open new tab before any async Init request');
 assert.match(handler,/checkoutTab\.opener=null/);
 assert.match(handler,/parseBankPaymentUrl\(result\.paymentUrl\)/);
 assert.match(handler,/checkoutTab\.location\.replace\(url\.href\)/);
 assert.match(handler,/link\.href=url\.href;link\.hidden=false/);
 assert.match(handler,/checkoutTab\.close\(\)/);
 assert.match(handler,/Не создавайте заказ повторно/);
 assert.match(handler,/не создавайте второй/);
 assert.match(html,/id="fiscalSmokePayLink" hidden target="_blank" rel="noopener noreferrer"/);
 assert.doesNotMatch(handler,/window\.location\s*=/,
  'keep the admin tab open while the bank checkout opens separately');
});
