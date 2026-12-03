import pg from 'pg';
import nodemailer from 'nodemailer';
import {createHash,randomUUID} from 'node:crypto';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {purchaseMessage} from './email-template.js';
import {resolveLessonPhotoPath} from './mail-photo.js';

// Email goes ONLY to the recipient of the original, already paid and SENT
// admin-only 10 RUB promo order. The allowlist prevents contacting customers.
const EXPECTED_RECIPIENT_SHA256=
 'e4b488dd60bbed6f7dc3d9fae738a75f78eecbafd0ff3a2691c0908e6e501cd8';
function sha256(text){return createHash('sha256').update(text).digest('hex')}
export function authorizedReviewRecipient(email){
 return typeof email==='string'&&
  sha256(email.trim().toLowerCase())===EXPECTED_RECIPIENT_SHA256;
}
export function makeReviewEmail(order,photoPath,{uuid=randomUUID()}={}){
 if(!authorizedReviewRecipient(order.email))throw Error('Preview recipient not authorized');
 if(order.status!=='paid'||Number(order.amount_kopecks)!==1000||
  !Array.isArray(order.items)||order.items.length!==1||
  order.items[0].sku!=='promo_carbon_care'||order.items[0].quantity!==1||
  Number(order.items[0].unit_price_kopecks)!==1000)
  throw Error('Only the confirmed 10 RUB promo order can be previewed');
 if(!photoPath)throw Error('Required project photo is absent');
 const m=purchaseMessage({
  id:order.id,email:order.email,amount_kopecks:1000,items:order.items,
  hasProjectPhoto:true,lessonNumbers:[]
 });
 const revision=process.env.EMAIL_REVIEW_VERSION==='2'?' №2':'';
 const notice='ТЕСТ МАКЕТА'+revision+' — повторное письмо для проверки оформления. '+
  'Новой оплаты и нового заказа не было.';
 const banner='<div style="margin:12px 0;padding:12px 14px;'+
  'border:1px solid #ff737c;background:#35232a;color:#fff;'+
  'font-size:13px;line-height:1.5;font-weight:bold">'+notice+'</div>';
 if(!m.html.includes('</h1>')||!m.html.includes('cid:artems-project-photo'))
  throw Error('Unexpected buyer email template: image not present');
 const senderDomain=String(process.env.SMTP_USER||'').split('@').at(-1);
 return {...m,
  subject:'[ТЕСТ МАКЕТА]'+(revision?' [МАКЕТ №2]':'')+' '+m.subject,
  text:notice+'\n\n'+m.text,
  html:m.html.replace('</h1>','</h1>'+banner),
  messageId:'<artems-review-'+uuid+'@'+senderDomain+'>',
  attachments:[{filename:'5.jpg',path:photoPath,cid:'artems-project-photo',
   contentType:'image/jpeg',contentDisposition:'inline'}]
 };
}
async function run(){
 if(process.env.EMAIL_ENABLED!=='true')throw Error('Email is disabled');
 if(process.env.PAYMENTS_ENABLED!=='false')
  throw Error('Public payments must stay disabled during review');
 for(const name of ['DATABASE_URL','SMTP_HOST','SMTP_USER','SMTP_PASSWORD','SMTP_FROM']){
  if(!process.env[name])throw Error(name+' is not configured');
 }
 const photoPath=resolveLessonPhotoPath();
 if(!photoPath)throw Error('Cannot send preview without the project photo');
 const size=statSync(photoPath).size;
 if(size<100||size>12*1024*1024)throw Error('Unexpected project photo size');

 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1});
 let row;
 try{
  const query=[
   'SELECT o.id,o.status,o.amount_kopecks,c.email,',
   'i.sku,i.quantity,i.unit_price_kopecks',
   'FROM orders o',
   'JOIN customers c ON c.id=o.customer_id',
   'JOIN order_items i ON i.order_id=o.id',
   "JOIN email_outbox e ON e.order_id=o.id AND e.kind='order_confirmation'",
   "WHERE o.status='paid' AND o.amount_kopecks=1000",
   "AND i.sku='promo_carbon_care' AND e.state='sent'",
   'ORDER BY o.paid_at DESC LIMIT 2'
  ].join(' ');
  const r=await pool.query(query);
  if(r.rowCount!==1)throw Error('Expected exactly one paid, already emailed promo order');
  row=r.rows[0];
 }finally{await pool.end()}
 const mail=makeReviewEmail({
  id:row.id,email:row.email,status:row.status,
  amount_kopecks:Number(row.amount_kopecks),
  items:[{sku:row.sku,quantity:row.quantity,
   unit_price_kopecks:Number(row.unit_price_kopecks)}]
 },photoPath);
 const smtp=nodemailer.createTransport({
  host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT||465),
  secure:process.env.SMTP_SECURE!=='false',
  requireTLS:process.env.SMTP_SECURE==='false',
  auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},
  tls:{rejectUnauthorized:true},
  connectionTimeout:12000,greetingTimeout:10000,socketTimeout:20000
 });
 try{
  const info=await smtp.sendMail({from:process.env.SMTP_FROM,...mail});
  if(!info.accepted?.some(addr=>addr.toLowerCase()===row.email.toLowerCase()))
   throw Error('SMTP did not accept preview recipient');
  console.log('MAIL_REVIEW_PREVIEW_ACCEPTED: paid promo; photo attached; no DB writes');
 }finally{smtp.close()}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 run().catch(err=>{console.error('MAIL_REVIEW_PREVIEW_FAILED:',err.message);process.exitCode=1});
}
