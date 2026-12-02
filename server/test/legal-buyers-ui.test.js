import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

async function site(path){
 try{return await readFile(new URL('../../site/'+path,import.meta.url),'utf8')}
 catch(err){if(err.code!=='ENOENT')throw err}
 return readFile(new URL('../../'+path,import.meta.url),'utf8');
}
test('complete public offer and privacy policy are live on dedicated pages',async()=>{
 const offer=await site('offer.html'),privacy=await site('privacy.html');
 assert.match(offer,/Публичная оферта Artems Carbon/);
 assert.match(offer,/1\. Общие положения/);
 assert.match(offer,/14\. Сведения о Продавце/);
 assert.match(offer,/2 декабря 2026 года/);
 assert.match(privacy,/Политика обработки персональных данных/);
 assert.match(privacy,/1\. Оператор и область действия/);
 assert.match(privacy,/8\. Обновление политики/);
 assert.match(privacy,/2 декабря 2026 года/);
 assert.ok(offer.length>20000);
 assert.ok(privacy.length>20000);
});
test('both checkouts and footer link legal documents, and obsolete demo labels are gone',async()=>{
 const home=await site('index.html'),script=await site('script.js');
 assert.match(home,/<nav class="footer-legal"/);
 assert.match(home,/href="\.\/offer\.html"/);
 assert.match(home,/href="\.\/privacy\.html"/);
 assert.match(home,/id="courseOfferConsent"/);
 assert.match(home,/id="coursePersonalConsent"/);
 assert.match(home,/id="productOfferConsent"/);
 assert.match(home,/id="productPrivacyConsent"/);
 assert.match(script,/consentOffer\.checked/);
 assert.match(script,/productOfferConsent/);
 assert.doesNotMatch(home,/демо|демонстрацион/i);
 assert.doesNotMatch(script,/Демонстрация:/i);
});
test('favicon is available as real svg in public and admin entrypoints',async()=>{
 const svg=await site('favicon.svg'),index=await site('index.html');
 const admin=await site('admin/index.html');
 assert.match(svg,/<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
 assert.match(index,/favicon\.svg\?v=2/);
 assert.match(admin,/favicon\.svg\?v=2/);
});
test('buyers export and list require an authenticated admin session',async()=>{
 const app=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
 const js=await site('admin/admin.js'),html=await site('admin/index.html');
 assert.match(app,/app\.get\('\/api\/admin\/buyers',adminAuth/);
 assert.match(app,/app\.get\('\/api\/admin\/buyers\/export\.xlsx',adminAuth/);
 assert.match(app,/Cache-Control','private, no-store/);
 assert.match(html,/id="buyersRows"/);
 assert.match(html,/id="analyticsBuyersTab"/);
 assert.match(html,/id="analyticsBuyers"/);
 assert.match(js,/selectAnalyticsTab\('buyers'\)/);
 assert.match(html,/id="buyersExport"/);
 assert.match(js,/async function loadBuyers/);
 assert.match(js,/buyersSearch/);
 assert.doesNotMatch(js,/\.innerHTML\s*=/);
});
