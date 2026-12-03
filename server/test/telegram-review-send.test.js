import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {makeTelegramReviewEmail} from '../src/telegram-review-send.js';

const SAMPLE_INVITE='https://t.me/+EXAMPLE_LINK_ONLY_12345';

test('final Telegram preview contains active button only from a runtime-only invite, all numbers masked',()=>{
 const prior=process.env.SMTP_USER;
 process.env.SMTP_USER='sender@example.org';
 try{
  const msg=makeTelegramReviewEmail({
   uuid:'12345678-1234-1234-1234-123456789012',
   telegramInviteUrl:SAMPLE_INVITE
  });
  assert.equal(msg.to,'motostrelok@yandex.ru');
  assert.match(msg.subject,/^\[ТЕСТ TELEGRAM\]/);
  assert.match(msg.html,/href="https:\/\/t\.me\/\+EXAMPLE_LINK_ONLY_12345">Смотреть приобретённый видеоурок<\/a>/);
  assert.match(msg.text,/Открыть ваш видеоурок: https:\/\/t\.me\/\+EXAMPLE_LINK_ONLY_12345/);
  assert.match(msg.html,/ТЕСТ РАБОЧЕЙ КНОПКИ TELEGRAM/);
  assert.match(msg.html,/Номера участия скрыты \(XXXX\)/);
  assert.match(msg.html,/XXXX · XXXX · XXXX · XXXX · XXXX/);
  assert.match(msg.html,/Видеоурок «Изготовление карбоновой детали»/);
  assert.match(msg.html,/Итого: 10\s*000 ₽/);
  assert.match(msg.html,/4 индивидуальных вопроса/);
  assert.match(msg.html,/cid:artems-project-photo/);
  assert.match(msg.html,/width="600" align="center" class="email-shell"/);
  assert.doesNotMatch(msg.html,/900[1-5]/);
  assert.doesNotMatch(msg.text,/900[1-5]/);
  assert.doesNotMatch(msg.html,/href="https:\/\/api\.artemcarbon\.ru\/api\/lesson\/watch/);
  assert.doesNotMatch(msg.html,/PREVIEW_ONLY_NOT_VALID/);
  assert.doesNotMatch(msg.html,/ссылка на урок неактивна/);
  assert.doesNotMatch(msg.text,/ссылка на урок неактивна/);
  assert.doesNotMatch(msg.html,/пример кнопки/);
  assert.equal(msg.messageId,
   '<artems-telegram-review-12345678-1234-1234-1234-123456789012@example.org>');
 }finally{
  if(prior===undefined)delete process.env.SMTP_USER;
  else process.env.SMTP_USER=prior;
 }
});

test('final Telegram preview rejects missing or unsafe invite before SMTP',()=>{
 for(const candidate of [
  undefined,'',null,'https://t.me/other_channel',
  'http://t.me/+EXAMPLE_LINK_ONLY_12345',
  'https://bad.example/+EXAMPLE_LINK_ONLY_12345'
 ])assert.throws(()=>makeTelegramReviewEmail({telegramInviteUrl:candidate}));
});

test('one-time review never reads DB or initializes payments; deployment cannot resend',()=>{
 const source=readFileSync(new URL('../src/telegram-review-send.js',import.meta.url),'utf8');
 assert.doesNotMatch(source,/\b(pg|DATABASE_URL|INSERT|UPDATE|DELETE|TRUNCATE)\b/);
 assert.doesNotMatch(source,/reserveLessonNumbers|assignLessonNumbers|initPayment|cancelNewPayment/);
 assert.match(source,/process\.env\.PAYMENTS_ENABLED!=='false'/);
 assert.match(source,/validateTelegramLessonInviteUrl\(telegramInviteUrl\)/);
 assert.match(source,/makeMaskedLessonApprovalEmail\(\{recipient:REVIEW_EMAIL,uuid\}\)/);
 assert.match(source,/process\.env\.LESSON_TELEGRAM_INVITE_URL/);
 const locations=[
  new URL('../../scripts/deploy-full-vds.sh',import.meta.url),
  new URL('../../repo/scripts/deploy-full-vds.sh',import.meta.url)
 ];
 const file=locations.find(existsSync);
 assert.ok(file,'Deployment script is present');
 const deploy=readFileSync(file,'utf8');
 assert.match(deploy,/TELEGRAM_REVIEW_MARKER=.*email-telegram-review-20261203-attempted/);
 assert.match(deploy,/install -o root -g root -m 0600 \/dev\/null "\$TELEGRAM_REVIEW_MARKER"/);
 assert.match(deploy,/systemctl start artems-carbon-mail-telegram-review-20261203\.service/);
});
