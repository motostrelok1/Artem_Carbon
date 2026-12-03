import nodemailer from 'nodemailer';
import {createHash,randomUUID} from 'node:crypto';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {purchaseMessage} from './email-template.js';
import {resolveLessonPhotoPath} from './mail-photo.js';

const REVIEW_EMAIL='motostrelok@yandex.ru';
const REVIEW_EMAIL_SHA256='e4b488dd60bbed6f7dc3d9fae738a75f78eecbafd0ff3a2691c0908e6e501cd8';
const MOCK_ORDER_ID='ffffffff-ffff-ffff-ffff-ffffffffffff';
// Synthetic examples only; NEVER read actual lesson_number_pool or send real numbers.
const MOCK_NUMBERS=[9001,9002,9003,9004,9005];
const MOCK_ACCESS_URL='https://api.artemcarbon.ru/api/lesson/watch?order='+MOCK_ORDER_ID+
 '#token=PREVIEW_ONLY_NOT_VALID';

const sum=1000000; // 5 × 2000 ₽ (10000 ₽). No charge or bank operation.

export function makeMaskedLessonApprovalEmail({recipient=REVIEW_EMAIL,uuid=randomUUID()}={}){
 const digest=createHash('sha256').update(String(recipient).trim().toLowerCase()).digest('hex');
 if(digest!==REVIEW_EMAIL_SHA256)throw Error('Only the approved review inbox is permitted');
 const generated=purchaseMessage({
  id:MOCK_ORDER_ID,email:recipient,amount_kopecks:sum,
  items:[{sku:'video_lesson',quantity:5,unit_price_kopecks:200000}],
  lessonNumbers:MOCK_NUMBERS,lessonAccessUrl:MOCK_ACCESS_URL,hasProjectPhoto:true
 });
 let {html,text}=generated;

 // Use the REAL mail template, but redact every synthetic number before sending.
 // This also ensures the preview never reads or reveals any actual ticket number.
 for(const value of MOCK_NUMBERS){
  html=html.replaceAll(String(value),'XXXX');
  text=text.replaceAll(String(value),'XXXX');
 }
 html=html.replaceAll('FFFFFFFF','XXXX');
 text=text.replaceAll('FFFFFFFF','XXXX');

 // The real lesson CTA is shown for approval, but must not contain a usable URL.
 const originalLink='<a style="display:inline-block;background:#f22532;padding:12px 18px;color:#fff;text-decoration:none;font-weight:bold" href="'+MOCK_ACCESS_URL+'">Смотреть приобретённый видеоурок</a>';
 if(!html.includes(originalLink))throw Error('Lesson button no longer matches the approved template');
 const disabledLink='<span style="display:inline-block;background:#f22532;padding:12px 18px;color:#fff;text-decoration:none;font-weight:bold;border-radius:3px">Смотреть приобретённый видеоурок (пример кнопки)</span>';
 html=html.replace(originalLink,disabledLink);
 text=text.replaceAll(MOCK_ACCESS_URL,'XXXX (в реальном письме будет индивидуальная ссылка)');
 if(!html.includes('cid:artems-project-photo')||!html.includes('Ваши номера участия')||
    !html.includes('4 индивидуальных вопроса'))throw Error('Required preview sections missing');
 if(html.includes(MOCK_ACCESS_URL)||text.includes(MOCK_ACCESS_URL)||
    MOCK_NUMBERS.some(n=>html.includes(String(n))||text.includes(String(n)))||
    html.includes('href="https://api.artemcarbon.ru/api/lesson/watch'))
  throw Error('Preview contains an unredacted number or lesson access link');

 const notice='ПРИМЕР ДЛЯ СОГЛАСОВАНИЯ — оплаты и заказа не было. '+
  'Номера участия скрыты (XXXX), ссылка на урок неактивна.';
 const banner='<div style="margin:12px 0;padding:12px 14px;'+
  'border:1px solid #ff737c;background:#35232a;color:#fff;'+
  'font-size:13px;line-height:1.5;font-weight:bold">'+notice+'</div>';
 html=html.replace('</h1>','</h1>'+banner);
 text=notice+'\n\n'+text;
 const domain=String(process.env.SMTP_USER||'').split('@').at(-1);
 return {
  ...generated,to:recipient,
  subject:'[НА СОГЛАСОВАНИЕ] Artem Carbon — письмо покупателю 5 видеоуроков (номера XXXX)',
  html,text,
  messageId:'<artems-lesson-approval-'+uuid+'@'+domain+'>'
 };
}

async function send(){
 if(process.env.PAYMENTS_ENABLED!=='false')throw Error('Public sales must remain disabled for preview');
 if(process.env.EMAIL_ENABLED!=='true')throw Error('Email must be enabled');
 for(const field of ['SMTP_HOST','SMTP_USER','SMTP_PASSWORD','SMTP_FROM']){
  if(!process.env[field])throw Error(field+' is not configured');
 }
 const photoPath=resolveLessonPhotoPath();
 if(!photoPath)throw Error('Project photo missing; preview not sent');
 const size=statSync(photoPath).size;
 if(size<100||size>12*1024*1024)throw Error('Invalid photo size');
 const preview=makeMaskedLessonApprovalEmail();
 const smtp=nodemailer.createTransport({
  host:process.env.SMTP_HOST,
  port:Number(process.env.SMTP_PORT||465),
  secure:process.env.SMTP_SECURE!=='false',
  requireTLS:process.env.SMTP_SECURE==='false',
  auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},
  tls:{rejectUnauthorized:true},
  connectionTimeout:12000,greetingTimeout:10000,socketTimeout:20000
 });
 try{
  const info=await smtp.sendMail({
   from:process.env.SMTP_FROM,...preview,
   attachments:[{filename:'5.jpg',path:photoPath,cid:'artems-project-photo',
    contentType:'image/jpeg',contentDisposition:'inline'}]
  });
  if(!info.accepted?.some(x=>x.toLowerCase()===REVIEW_EMAIL))
   throw Error('SMTP did not accept the preview recipient');
  console.log('MASKED_LESSON_APPROVAL_ACCEPTED: 5 sample units, 5 XXXX serials, no live order or payment');
 }finally{smtp.close()}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 send().catch(error=>{console.error('MASKED_LESSON_APPROVAL_FAILED:',error.message);process.exitCode=1});
}
