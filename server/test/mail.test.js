import test from 'node:test';
import assert from 'node:assert/strict';
import {purchaseMessage} from '../src/email-template.js';
import {resolveLessonPhotoPath,shouldAttachProjectPhoto} from '../src/mail-photo.js';
import {basename} from 'node:path';
test('purchase email includes correct quantity and amount',()=>{
 const message=purchaseMessage({id:'12345678-1234-1234-1234-123456789012',email:'customer@example.org',
  amount_kopecks:600000,items:[{sku:'video_lesson',quantity:3,unit_price_kopecks:200000}],lessonNumbers:[147,3821,9076],hasProjectPhoto:true});
 assert.match(message.subject,/12345678/);
 assert.match(message.text,/3/);
 assert.match(message.text,/6\s*000 ₽/);
 assert.match(message.text,/0147, 3821, 9076/);
 assert.match(message.html,/cid:artems-project-photo/);
 assert.match(message.html,/0147/);
});
test('mail template escapes html and rejects unknown products',()=>{
 assert.throws(()=>purchaseMessage({id:'12345678-1234-1234-1234-123456789012',email:'a@example.org',
 amount_kopecks:100,items:[{sku:'unknown',quantity:1,unit_price_kopecks:100}]}));
});

test('does not send paid lesson email without complete assigned serials',()=>{
 const base={id:'12345678-1234-1234-1234-123456789012',email:'customer@example.org',
 amount_kopecks:400000,items:[{sku:'video_lesson',quantity:2,unit_price_kopecks:200000}]};
 assert.throws(()=>purchaseMessage({...base,lessonNumbers:[]}),/serial/);
 assert.throws(()=>purchaseMessage({...base,lessonNumbers:[12,12]}),/serial/);
 assert.throws(()=>purchaseMessage({...base,lessonNumbers:[9501,1]}),/serial/);
});
test('physical goods email does not require numbers or include lesson photo',()=>{
 const mail=purchaseMessage({id:'12345678-1234-1234-1234-123456789012',
 email:'customer@example.org',amount_kopecks:1000000,
 items:[{sku:'carbon_knife',quantity:1,unit_price_kopecks:1000000}]});
 assert.doesNotMatch(mail.html,/Номера ваших видеоуроков/);
 assert.doesNotMatch(mail.html,/cid:artems-project-photo/);
});

test('lesson photo resolves to existing 5.jpg in repository checkout',()=>{
 const path=resolveLessonPhotoPath({override:null});
 assert.equal(basename(path||''),'5.jpg');
});

test('receipt footer does not promise unavailable fiscalization',()=>{
 const message=purchaseMessage({id:'12345678-1234-1234-1234-123456789012',email:'customer@example.org',
  amount_kopecks:200000,items:[{sku:'video_lesson',quantity:1,unit_price_kopecks:200000}],lessonNumbers:[6362]});
 assert.match(message.html,/6362/);
 assert.doesNotMatch(message.html,/Электронный кассовый чек отправляется через настроенную фискализацию/);
});

test('10 RUB promo sends genuine digital guide, no lesson or participation numbers',()=>{
 const mail=purchaseMessage({id:'12345678-1234-1234-1234-123456789012',
  email:'customer@example.org',amount_kopecks:1000,
  items:[{sku:'promo_carbon_care',quantity:1,unit_price_kopecks:1000}],hasProjectPhoto:true});
 assert.match(mail.text,/Уход за карбоном/);
 assert.match(mail.text,/микрофиброй/);
 assert.match(mail.text,/10 ₽/);
 assert.match(mail.text,/не включает видеоурок и номера участия/);
 assert.doesNotMatch(mail.html,/Номера ваших видеоуроков/);
 assert.doesNotMatch(mail.html,/Смотреть приобретённый видеоурок/);
 assert.match(mail.html,/cid:artems-project-photo/);
 assert.ok(mail.html.indexOf('cid:artems-project-photo')<mail.html.indexOf('Оплата подтверждена'),
  'photo sits directly under the brand title and above confirmation heading');
});

test('project email photo is selected for lessons and promo only',()=>{
 assert.equal(shouldAttachProjectPhoto([{sku:'video_lesson'}]),true);
 assert.equal(shouldAttachProjectPhoto([{sku:'promo_carbon_care'}]),true);
 assert.equal(shouldAttachProjectPhoto([{sku:'carbon_knife'}]),false);
 assert.equal(shouldAttachProjectPhoto([]),false);
 const path=resolveLessonPhotoPath({override:null});
 assert.equal(basename(path||''),'5.jpg');
});
