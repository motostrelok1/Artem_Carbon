import nodemailer from 'nodemailer';
import {randomUUID} from 'node:crypto';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {makeMaskedLessonApprovalEmail} from './lesson-approval-send.js';
import {validateTelegramLessonInviteUrl} from './lesson-telegram.js';
import {resolveLessonPhotoPath} from './mail-photo.js';

// A single test email sent only to the previously confirmed review inbox.
// Builds on the masked five-lesson approval email; no real orders, SQL,
// bank requests or allocated ticket numbers are accessed.
const REVIEW_EMAIL='motostrelok@yandex.ru';

export function makeTelegramReviewEmail({uuid=randomUUID(),telegramInviteUrl}={}){
 const url=validateTelegramLessonInviteUrl(telegramInviteUrl);
 const preview=makeMaskedLessonApprovalEmail({recipient:REVIEW_EMAIL,uuid});
 const oldButton='<span style="display:inline-block;background:#f22532;padding:12px 18px;color:#fff;text-decoration:none;font-weight:bold;border-radius:3px">Смотреть приобретённый видеоурок (пример кнопки)</span>';
 const liveButton='<a style="display:inline-block;background:#f22532;padding:12px 18px;color:#fff;text-decoration:none;font-weight:bold" href="'+url+'">Смотреть приобретённый видеоурок</a>';
 const oldNotice='ПРИМЕР ДЛЯ СОГЛАСОВАНИЯ — оплаты и заказа не было. Номера участия скрыты (XXXX), ссылка на урок неактивна.';
 const newNotice='ТЕСТ РАБОЧЕЙ КНОПКИ TELEGRAM — оплаты и заказа не было. Номера участия скрыты (XXXX). Кнопка открывает закрытый Telegram-канал.';
 const oldTextUrl='XXXX (в реальном письме будет приглашение в Telegram)';
 // Fail closed if the approval template changes unexpectedly.
 if(!preview.html.includes(oldButton)||!preview.html.includes(oldNotice)||
    !preview.text.includes(oldNotice)||!preview.text.includes(oldTextUrl))
  throw Error('Preview email template is not compatible with live Telegram review');
 const html=preview.html.replace(oldButton,liveButton).replace(oldNotice,newNotice);
 const text=preview.text.replace(oldNotice,newNotice).replace(oldTextUrl,url);
 if(!html.includes('cid:artems-project-photo')||
    !html.includes('XXXX · XXXX · XXXX · XXXX · XXXX')||
    !html.includes('4 индивидуальных вопроса')||
    !html.includes('href="'+url+'"')||
    !text.includes(url)||!html.includes('ТЕСТ РАБОЧЕЙ КНОПКИ TELEGRAM')||
    /900[1-5]/.test(html+' '+text)||/PREVIEW_ONLY_NOT_VALID/.test(html+' '+text)||
    html.includes('href="https://api.artemcarbon.ru/api/lesson/watch'))
  throw Error('Private Telegram email review failed safety validation');
 return {...preview,
  subject:'[ТЕСТ TELEGRAM] Artem Carbon — проверка рабочей кнопки видеоурока (XXXX)',
  html,text,messageId:'<artems-telegram-review-'+uuid+'@'+String(process.env.SMTP_USER||'').split('@').at(-1)+'>'
 };
}

async function send(){
 if(process.env.PAYMENTS_ENABLED!=='false')
  throw Error('Public payments must remain disabled for test preview');
 if(process.env.EMAIL_ENABLED!=='true')throw Error('Transactional email must be enabled');
 for(const name of ['SMTP_HOST','SMTP_USER','SMTP_PASSWORD','SMTP_FROM']){
  if(!process.env[name])throw Error('SMTP setup incomplete');
 }
 const preview=makeTelegramReviewEmail({telegramInviteUrl:process.env.LESSON_TELEGRAM_INVITE_URL});
 const photo=resolveLessonPhotoPath();
 if(!photo)throw Error('Project photo unavailable');
 const photoSize=statSync(photo).size;
 if(photoSize<100||photoSize>12*1024*1024)throw Error('Project photo failed size validation');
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
  const sent=await smtp.sendMail({
   from:process.env.SMTP_FROM,...preview,
   attachments:[{
    filename:'5.jpg',path:photo,cid:'artems-project-photo',
    contentType:'image/jpeg',contentDisposition:'inline'
   }]
  });
  if(!sent.accepted?.some(email=>email.toLowerCase()===REVIEW_EMAIL))
   throw Error('SMTP recipient was not accepted');
  console.log('TELEGRAM_REVIEW_ACCEPTED: masked sample numbers, real button, no payment or order');
 }finally{smtp.close()}
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 send().catch(error=>{
  // Do not print SMTP payload, invite URL or raw credentials.
  console.error('TELEGRAM_REVIEW_FAILED:',error.name);
  process.exitCode=1;
 });
}
