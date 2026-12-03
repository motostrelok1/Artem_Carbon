import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {purchaseMessage} from '../src/email-template.js';
import {validateTelegramLessonInviteUrl} from '../src/lesson-telegram.js';

const INVITE='https://t.me/+TEST_APPROVAL_ABCD12345';
const base={
 id:'12345678-1234-1234-1234-123456789012',
 email:'buyer@example.org',
 amount_kopecks:400000,
 items:[{sku:'video_lesson',quantity:2,unit_price_kopecks:200000}],
 lessonNumbers:[123,456],
 hasProjectPhoto:true
};

test('paid lesson CTA retains exact text and goes to the configured Telegram channel',()=>{
 const message=purchaseMessage({...base,telegramInviteUrl:INVITE});
 assert.match(message.html,/href="https:\/\/t\.me\/\+TEST_APPROVAL_ABCD12345">Смотреть приобретённый видеоурок<\/a>/);
 assert.match(message.text,/Открыть ваш видеоурок: https:\/\/t\.me\/\+TEST_APPROVAL_ABCD12345/);
 assert.match(message.html,/Ваши номера участия/);
 assert.match(message.html,/0123 · 0456/);
 assert.match(message.html,/Ваш бонус: 1 индивидуальных вопрос/);
 assert.match(message.html,/Итого: 4\s*000 ₽/);
 assert.match(message.html,/cid:artems-project-photo/);
 assert.match(message.html,/background:#ffffff/);
 assert.match(message.html,/background:#1c1d22/);
 assert.doesNotMatch(message.html,/href="https:\/\/api\.artemcarbon\.ru\/api\/lesson\/watch/);
});
test('Telegram invite takes priority over the legacy HTTPS player, if both are supplied',()=>{
 const html=purchaseMessage({...base,
  telegramInviteUrl:INVITE,
  lessonAccessUrl:'https://api.artemcarbon.ru/api/lesson/watch?order=123#token=old'
 }).html;
 assert.match(html,/href="https:\/\/t\.me\/\+/);
 assert.doesNotMatch(html,/href="https:\/\/api\.artemcarbon\.ru\/api\/lesson\/watch/);
});
test('private invite must be a clean, secure t.me plus-invite URL',()=>{
 assert.equal(validateTelegramLessonInviteUrl(INVITE),INVITE);
 for(const value of [
  '',undefined,null,'https://evil.invalid/+TEST_APPROVAL_ABCD12345',
  'http://t.me/+TEST_APPROVAL_ABCD12345',
  'https://t.me.evil.invalid/+TEST_APPROVAL_ABCD12345',
  'https://t.me/@channel',
  'https://t.me/anotherchannel',
  'https://t.me/+short',
  'https://t.me/+TEST_APPROVAL_ABCD12345?track=1',
  'https://t.me/+TEST_APPROVAL_ABCD12345#fragment',
  'https://user:pass@t.me/+TEST_APPROVAL_ABCD12345',
  'javascript:alert(1)',
  'https://t.me:444/+TEST_APPROVAL_ABCD12345'
 ])assert.throws(()=>validateTelegramLessonInviteUrl(value));
 assert.throws(()=>purchaseMessage({...base,telegramInviteUrl:'https://evil.invalid/path'}),
  /Invalid Telegram lesson invite URL/);
});
test('non-lesson emails never include a Telegram invite or lesson button',()=>{
 const promo=purchaseMessage({
  ...base,amount_kopecks:1000,lessonNumbers:[],
  items:[{sku:'promo_carbon_care',quantity:1,unit_price_kopecks:1000}],
  telegramInviteUrl:INVITE
 });
 assert.doesNotMatch(promo.html,/t\.me/);
 assert.doesNotMatch(promo.html,/Смотреть приобретённый видеоурок/);
});
test('SMTP paid lesson email is not sent before private invite is configured',()=>{
 const code=readFileSync(new URL('../src/mail-worker.js',import.meta.url),'utf8');
 assert.match(code,/r\.rows\[0\]\.status!=='paid'/);
 assert.match(code,/const telegramInviteUrl=hasLessons\?/);
 assert.match(code,/validateTelegramLessonInviteUrl\(process\.env\.LESSON_TELEGRAM_INVITE_URL\)/);
 assert.match(code,/telegramInviteUrl\}\)/);
 assert.ok(code.indexOf('validateTelegramLessonInviteUrl(process.env.LESSON_TELEGRAM_INVITE_URL)')<
  code.indexOf('await transporter.sendMail'));
 assert.doesNotMatch(code,/lessonAccessUrl:hasLessons\?createLessonAccessUrl/);
});
