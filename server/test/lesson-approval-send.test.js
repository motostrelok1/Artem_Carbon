import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {makeMaskedLessonApprovalEmail} from '../src/lesson-approval-send.js';

test('complete masked lesson approval email is based on the real production template',()=>{
 const previous=process.env.SMTP_USER;
 process.env.SMTP_USER='sender@example.org';
 try{
  const msg=makeMaskedLessonApprovalEmail({uuid:'12345678-1234-1234-1234-123456789012'});
  assert.equal(msg.to,'motostrelok@yandex.ru');
  assert.match(msg.subject,/^\[НА СОГЛАСОВАНИЕ\]/);
  assert.match(msg.html,/width="600" align="center" class="email-shell"/);
  assert.match(msg.html,/cid:artems-project-photo/);
  assert.match(msg.html,/Видеоурок «Изготовление карбоновой детали»/);
  assert.match(msg.html,/Итого: 10\s*000 ₽/);
  assert.match(msg.html,/Ваши номера участия/);
  assert.match(msg.html,/4 индивидуальных вопроса/);
  assert.match(msg.html,/XXXX · XXXX · XXXX · XXXX · XXXX/);
  assert.match(msg.html,/Смотреть приобретённый видеоурок \(пример кнопки\)/);
  assert.match(msg.html,/href="https:\/\/www\.instagram\.com\/artems_carbon"/);
  assert.match(msg.html,/не являющееся кассовым чеком/);
  assert.match(msg.html,/ПРИМЕР ДЛЯ СОГЛАСОВАНИЯ/);
  assert.equal((msg.html.match(/XXXX/g)||[]).length>=6,true);
  assert.doesNotMatch(msg.html,/900[1-5]/);
  assert.doesNotMatch(msg.text,/900[1-5]/);
  assert.doesNotMatch(msg.html,/ffffffff/i);
  assert.doesNotMatch(msg.text,/ffffffff/i);
  assert.doesNotMatch(msg.html,/href="https:\/\/api\.artemcarbon\.ru\/api\/lesson\/watch/);
  assert.doesNotMatch(msg.text,/#token=/);
  assert.doesNotMatch(msg.html,/href="https:\/\/t\.me\/\+/);
  assert.doesNotMatch(msg.text,/PREVIEW_ONLY_NOT_VALID/);
  assert.equal(msg.messageId,'<artems-lesson-approval-12345678-1234-1234-1234-123456789012@example.org>');
 }finally{
  if(previous===undefined)delete process.env.SMTP_USER;else process.env.SMTP_USER=previous;
 }
});
test('masked lesson approval never accepts another email',()=>{
 assert.throws(()=>makeMaskedLessonApprovalEmail({recipient:'customer@example.org'}),/approved review inbox/);
 assert.throws(()=>makeMaskedLessonApprovalEmail({recipient:''}),/approved review inbox/);
});
test('preview is read-only, never reserves numbers, never invokes bank, and sends only once on deploy',()=>{
 const source=readFileSync(new URL('../src/lesson-approval-send.js',import.meta.url),'utf8');
 assert.doesNotMatch(source,/\b(pg|DATABASE_URL|INSERT|UPDATE|DELETE|TRUNCATE)\b/);
 assert.doesNotMatch(source,/reserveLessonNumbers|assignLessonNumbers|initPayment|cancelNewPayment/);
 const paths=[
  new URL('../../scripts/deploy-full-vds.sh',import.meta.url),
  new URL('../../repo/scripts/deploy-full-vds.sh',import.meta.url)
 ];
 const deployFile=paths.find(existsSync);
 assert.ok(deployFile,'Deploy script not found in source checkout or VDS');
 const deploy=readFileSync(deployFile,'utf8');
 assert.match(deploy,/LESSON_REVIEW_MARKER=.*email-lesson-approval-20261203-attempted/);
 assert.match(deploy,/install -o root -g root -m 0600 \/dev\/null "\$LESSON_REVIEW_MARKER"/);
 assert.match(deploy,/systemctl start artems-carbon-mail-lesson-approval-20261203\.service/);
});
