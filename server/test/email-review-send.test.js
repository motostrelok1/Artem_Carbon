import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {authorizedReviewRecipient,makeReviewEmail} from '../src/email-review-send.js';

const order={
 id:'12345678-1234-1234-1234-123456789012',
 email:'motostrelok@yandex.ru',status:'paid',amount_kopecks:1000,
 items:[{sku:'promo_carbon_care',quantity:1,unit_price_kopecks:1000}]
};
test('review email is the exact paid promo template plus clearly flagged TEST banner and inline 5.jpg',()=>{
 const prior=process.env.SMTP_USER;
 process.env.SMTP_USER='sender@example.org';
 try{
  const m=makeReviewEmail(order,'/opt/artems-carbon/site/5.jpg',{uuid:'12345678-1234-1234-1234-123456789012'});
  assert.equal(m.to,'motostrelok@yandex.ru');
  assert.match(m.subject,/^\[ТЕСТ МАКЕТА\]/);
  assert.match(m.text,/Новой оплаты и нового заказа не было/);
  assert.match(m.html,/ТЕСТ МАКЕТА/);
  assert.match(m.html,/cid:artems-project-photo/);
  assert.ok(m.html.indexOf('ТЕСТ МАКЕТА')<m.html.indexOf('cid:artems-project-photo'));
  assert.equal(m.attachments.length,1);
  assert.equal(m.attachments[0].cid,'artems-project-photo');
  assert.equal(m.attachments[0].path,'/opt/artems-carbon/site/5.jpg');
  assert.doesNotMatch(m.html,/Номера ваших видеоуроков/);
  assert.doesNotMatch(m.html,/Смотреть приобретённый видеоурок/);
  assert.equal(m.messageId,'<artems-review-12345678-1234-1234-1234-123456789012@example.org>');
 }finally{
  if(prior===undefined)delete process.env.SMTP_USER;
  else process.env.SMTP_USER=prior;
 }
});
test('email preview refuses a different buyer, unpaid order or unexpected amount',()=>{
 assert.equal(authorizedReviewRecipient('motostrelok@yandex.ru'),true);
 assert.equal(authorizedReviewRecipient('other@example.org'),false);
 assert.throws(()=>makeReviewEmail({...order,email:'other@example.org'},'/tmp/5.jpg'),/not authorized/);
 assert.throws(()=>makeReviewEmail({...order,status:'pending'},'/tmp/5.jpg'),/Only the confirmed/);
 assert.throws(()=>makeReviewEmail({...order,amount_kopecks:2000},'/tmp/5.jpg'),/Only the confirmed/);
 assert.throws(()=>makeReviewEmail({...order,items:[{sku:'video_lesson',quantity:1,unit_price_kopecks:1000}]},'/tmp/5.jpg'),/Only the confirmed/);
 assert.throws(()=>makeReviewEmail(order,null),/Required project photo/);
});
test('one-time sender does not mutate orders, email_outbox, or initiate bank requests',()=>{
 const source=readFileSync(new URL('../src/email-review-send.js',import.meta.url),'utf8');
 assert.doesNotMatch(source,/\b(INSERT|UPDATE|DELETE|TRUNCATE)\b\s+(?:INTO\s+)?(?:orders|email_outbox|order_items)/i);
 assert.doesNotMatch(source,/initPayment|cancelNewPayment|reserveLessonNumbers|assignLessonNumbers/);
 // In a source checkout scripts/ is next to server/. On VDS the API is
 // copied to /opt/artems-carbon/server, while scripts/ lives in repo/.
 const candidates=[
  new URL('../../scripts/deploy-full-vds.sh',import.meta.url),
  new URL('../../repo/scripts/deploy-full-vds.sh',import.meta.url)
 ];
 const deployPath=candidates.find(url=>existsSync(url));
 assert.ok(deployPath,'deployment script must exist in checkout or VDS repo');
 const deploy=readFileSync(deployPath,'utf8');
 assert.match(deploy,/REVIEW_MARKER=.*email-preview-20261203-v2-attempted/);
 assert.match(deploy,/install -o root -g root -m 0600 \/dev\/null "\$REVIEW_MARKER"/);
 assert.match(deploy,/systemctl start artems-carbon-mail-preview-20261202\.service/);
});

test('review v2 subject and notice distinguish corrected layout from prior draft',()=>{
 const prior=process.env.EMAIL_REVIEW_VERSION;
 const priorUser=process.env.SMTP_USER;
 process.env.EMAIL_REVIEW_VERSION='2';
 process.env.SMTP_USER='sender@example.org';
 try{
  const m=makeReviewEmail(order,'/opt/artems-carbon/site/5.jpg',{uuid:'12345678-1234-1234-1234-123456789012'});
  assert.match(m.subject,/^\[ТЕСТ МАКЕТА\] \[МАКЕТ №2\]/);
  assert.match(m.html,/ТЕСТ МАКЕТА №2/);
  assert.match(m.html,/class="email-shell" style="width:600px;max-width:100%/);
  assert.match(m.html,/cid:artems-project-photo/);
  assert.match(m.text,/Новой оплаты и нового заказа не было/);
 }finally{
  if(prior===undefined)delete process.env.EMAIL_REVIEW_VERSION;
  else process.env.EMAIL_REVIEW_VERSION=prior;
  if(priorUser===undefined)delete process.env.SMTP_USER;
  else process.env.SMTP_USER=priorUser;
 }
});
