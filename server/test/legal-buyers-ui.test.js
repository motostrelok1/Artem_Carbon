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


test('legal links in footer and both checkouts open a full-height scrollable dialog',async()=>{
 const home=await site('index.html');
 const js=await site('script.js');
 const css=await site('styles.css');
 const embeddedCss=await site('legal-docs.css');
 const offer=await site('offer.html');
 const privacy=await site('privacy.html');
 assert.match(home,/<dialog id="legalModal" class="legal-modal"/);
 assert.match(home,/id="legalModalTitle"/);
 assert.match(home,/id="legalModalClose"[^>]*aria-label="Закрыть документ"/);
 assert.match(home,/<iframe id="legalModalFrame"[^>]*title="Юридический документ"/);
 assert.match(js,/new URL\('\.\/offer\.html',document\.baseURI\)/);
 assert.match(js,/new URL\('\.\/privacy\.html',document\.baseURI\)/);
 assert.match(js,/frame\.src=url\.pathname\+'\?embed=1'/);
 assert.match(js,/modal\.showModal\(\)/);
 assert.match(js,/modal\.close\(\)/);
 assert.match(js,/opener\.focus\(\)/);
 assert.match(js,/event\.source===frame\.contentWindow/);
 assert.match(css,/\.legal-modal\[open\]\{display:flex;flex-direction:column\}/);
 assert.match(css,/height:calc\(100dvh - 20px\)/);
 assert.match(css,/\.legal-modal-frame\{[^}]*flex:1 1 auto;min-height:0/s);
 assert.match(css,/\.legal-modal-header\{[^}]*flex:0 0 auto/s);
 assert.match(embeddedCss,/\.legal-embedded \.legal-docs-header/);
 for(const page of [offer,privacy]){
  assert.match(page,/url\.searchParams\.set\('embed','1'\)/);
  assert.match(page,/parent\.postMessage\(\{type:'artems-legal-close'\},location\.origin\)/);
  assert.match(page,/1\. /);
 }
});


test('buyer checkout captures mandatory offer and data consents for videos and goods',async()=>{
 const siteJs=await site('script.js');
 const server=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
 const migration=await readFile(new URL('../sql/011_offer_acceptance.sql',import.meta.url),'utf8');
 assert.match(siteJs,/offerConsent:consentOffer\.checked/);
 assert.match(siteJs,/personalConsent:consentPersonal\.checked/);
 assert.match(siteJs,/offerConsent:\$\('productOfferConsent'\)\.checked/);
 assert.match(siteJs,/personalConsent:\$\('productPrivacyConsent'\)\.checked/);
 assert.match(server,/consents=validateCheckoutConsents\(req\.body\?\.buyer\)/);
 assert.match(server,/offer_accepted_at=NOW\(\)/);
 assert.match(server,/offer_version=\$7/);
 assert.match(server,/offer_version=\$2/);
 assert.match(migration,/ADD COLUMN IF NOT EXISTS offer_accepted_at TIMESTAMPTZ/);
 assert.match(migration,/ADD COLUMN IF NOT EXISTS offer_version TEXT/);
});
