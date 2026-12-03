import {formatLessonNumber} from './lesson-numbers.js';
import {validateTelegramLessonInviteUrl} from './lesson-telegram.js';
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>new Intl.NumberFormat('ru-RU').format(n/100)+' ₽';
const names={
 video_lesson:'Видеоурок «Изготовление карбоновой детали»',
 carbon_helmet:'Каска карбоновая',carbon_spoon:'Ложка карбоновая',carbon_knife:'Нож карбоновый',
 promo_carbon_care:'Электронная памятка «Уход за карбоном»'
};
export function purchaseMessage(order){
 const id=String(order.id);
 const email=String(order.email);
 if(!/^[0-9a-f-]{36}$/i.test(id)||!Array.isArray(order.items)||!order.items.length)throw Error('Invalid order');
 const rows=order.items.map(i=>{
  if(!Object.hasOwn(names,i.sku)||!Number.isInteger(i.quantity)||i.quantity<1||!Number.isSafeInteger(i.unit_price_kopecks))throw Error('Invalid item');
  return {name:names[i.sku],quantity:i.quantity,price:i.unit_price_kopecks};
 });
 if(!Number.isSafeInteger(order.amount_kopecks)||order.amount_kopecks<0)throw Error('Invalid amount');
 const short=id.slice(0,8).toUpperCase();
 const title='Artem Carbon — подтверждение оплаты заказа '+short;
 const itemsText=rows.map(x=>'- '+x.name+' × '+x.quantity+' — '+fmt(x.price*x.quantity)).join('\n');
 const containsLesson=rows.some(x=>x.name.startsWith('Видеоурок'));
 const containsPromo=order.items.some(i=>i.sku==='promo_carbon_care');
 const lessonCount=order.items.filter(i=>i.sku==='video_lesson').reduce((n,i)=>n+i.quantity,0);
 const lessonNumbers=Array.isArray(order.lessonNumbers)?order.lessonNumbers:[];
 if(containsLesson&&(lessonNumbers.length!==lessonCount||new Set(lessonNumbers).size!==lessonCount||
   lessonNumbers.some(n=>!Number.isInteger(n)||n<1||n>9500)))throw Error('Paid lesson serial numbers missing or invalid');
 const formattedNumbers=lessonNumbers.map(formatLessonNumber);
 const additionalQuestions=containsLesson?Math.max(0,lessonCount-1):0;
 const questionNoun=n=>n%100>=11&&n%100<=14?'вопросов':n%10===1?'вопрос':n%10>=2&&n%10<=4?'вопроса':'вопросов';
 const bonusText=additionalQuestions>0?'\nВаш бонус: '+additionalQuestions+' индивидуальных '+questionNoun(additionalQuestions)+
  ' Артёму (за дополнительные участия после первого).\n':'';
 const bonusHtml=additionalQuestions>0?'<div style="margin:18px 0 16px;padding:14px 16px;border-left:3px solid #f22532;background:#29262b;color:#fff"><strong style="font-size:16px">Ваш бонус: '+additionalQuestions+' индивидуальных '+questionNoun(additionalQuestions)+' Артёму</strong><p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#e5e5ea">По одному вопросу за каждое дополнительное участие после первого. Связаться с Артёмом можно через Instagram.</p></div>':'';
 const numberText=containsLesson?'\nНомера приобретённых видеоуроков: '+formattedNumbers.join(', ')+'\n':'';
 const numberHtml=containsLesson?'<h3 style="margin:24px 0 10px;color:#fff;font-size:19px;line-height:1.35">Ваши номера участия</h3><p style="font-size:22px;line-height:1.6;font-weight:bold;color:#ff4555;margin:4px 0 12px;word-break:break-word">'+formattedNumbers.map(escapeHtml).join(' · ')+'</p><p style="font-size:13px;line-height:1.5;color:#c2c2ca">Сохраняйте письмо. Действительность номеров определяется реестром оплаченных заказов.</p>':'';
 // Prefer the paid Telegram channel. Retain legacy signed HTTPS links only
 // for explicitly configured legacy orders / isolated tests.
 const telegramUrl=containsLesson&&order.telegramInviteUrl!=null?
  validateTelegramLessonInviteUrl(order.telegramInviteUrl):null;
 const legacyUrl=!telegramUrl&&containsLesson&&typeof order.lessonAccessUrl==='string'?order.lessonAccessUrl:null;
 if(legacyUrl){
  const link=new URL(legacyUrl);
  if(link.protocol!=='https:'||!link.hash.startsWith('#token=')||!link.pathname.endsWith('/api/lesson/watch'))
   throw Error('Invalid lesson access URL');
 }
 const accessUrl=telegramUrl||legacyUrl;
 const accessText=accessUrl?'\\nОткрыть ваш видеоурок: '+accessUrl+'\\n':'';
 const accessHtml=accessUrl?'<p><a style="display:inline-block;background:#f22532;padding:12px 18px;color:#fff;text-decoration:none;font-weight:bold" href="'+escapeHtml(accessUrl)+'">Смотреть приобретённый видеоурок</a></p>':'';
 const photoHtml=order.hasProjectPhoto?'<tr><td style="padding:0 28px 24px"><img src="cid:artems-project-photo" alt="Artem Carbon — фото автомобильного проекта" width="544" style="display:block;width:100%;max-width:544px;height:auto;border:0;border-radius:3px"></td></tr>':'';
 const promoText=containsPromo?'\n\nВаша электронная памятка «Уход за карбоном»:\n1. Удаляйте пыль мягкой чистой микрофиброй.\n2. Для обычной очистки используйте воду и мягкое нейтральное моющее средство.\n3. Избегайте абразивов и агрессивных растворителей.\n4. Перед применением любого средства сверяйтесь с рекомендациями изготовителя покрытия.\n':'';
 const promoHtml=containsPromo?'<h3 style="margin:24px 0 10px;color:#fff;font-size:19px;line-height:1.35">Памятка «Уход за карбоном»</h3><ol style="margin:0 0 22px;padding-left:22px;font-size:16px;line-height:1.65;color:#e5e5ea"><li style="padding:0 0 8px">Удаляйте пыль мягкой чистой микрофиброй.</li><li style="padding:0 0 8px">Для обычной очистки используйте воду и мягкое нейтральное моющее средство.</li><li style="padding:0 0 8px">Избегайте абразивов и агрессивных растворителей.</li><li style="padding:0 0 8px">Перед применением любого средства сверяйтесь с рекомендациями изготовителя покрытия.</li></ol>':'';
 const note=containsPromo?'Памятка предоставлена в этом письме. Покупка не включает видеоурок и номера участия.':containsLesson?(accessUrl?'Ссылка предназначена для покупателя. Не пересылайте её посторонним.':'Информация о доступе к видеообучению будет направлена отдельно после настройки защищённой выдачи доступа.'):'По вопросам заказа свяжитесь с мастерской.';
 const text=`Здравствуйте!\n\nОплата заказа ${short} подтверждена.\n\n${itemsText}\nИтого: ${fmt(order.amount_kopecks)}\n${numberText}${bonusText}${accessText}${promoText}\n\n${note}\n\nАртём ответит на вопросы в Instagram: https://www.instagram.com/artems_carbon\n\nArtem Carbon\nЭто автоматическое письмо, отвечать на него не нужно.`;
 const tr=rows.map(x=>`<tr><td width="62%" style="padding:13px 12px;border-bottom:1px solid #e9e9eb;font-size:15px;line-height:1.4;word-break:break-word">${escapeHtml(x.name)}</td><td width="15%" align="center" style="padding:13px 5px;border-bottom:1px solid #e9e9eb;font-size:15px">${x.quantity}</td><td width="23%" align="right" style="padding:13px 12px;border-bottom:1px solid #e9e9eb;font-size:15px;white-space:nowrap">${escapeHtml(fmt(x.price*x.quantity))}</td></tr>`).join('');
 // Email-safe layout: fixed width presentation table with an adaptive 100% fallback.
 // Critical styles are inline for Mail.ru and other desktop mail readers.
 const html=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>@media only screen and (max-width:620px){.email-shell{width:100%!important;max-width:100%!important}.email-shell td{word-wrap:break-word}}</style></head>
<body style="margin:0;padding:0;background:#ffffff;color:#222;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;background:#ffffff"><tr><td align="center" style="padding:22px 10px">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="600" align="center" class="email-shell" style="width:600px;max-width:100%;border-collapse:collapse;background:#1c1d22">
<tr><td style="padding:26px 28px 20px">
<h1 style="margin:0;color:#fff;font-size:27px;line-height:1.2;font-weight:800;letter-spacing:.4px">ARTEM <span style="color:#f22532">CARBON</span></h1>
</td></tr>
${photoHtml}
<tr><td style="padding:0 28px 28px">
<h2 style="font-size:23px;line-height:1.3;color:#fff;margin:0 0 10px">Оплата подтверждена</h2>
<p style="font-size:15px;line-height:1.5;color:#d0d0d8;margin:0 0 22px">Номер заказа: <strong style="color:#fff">${escapeHtml(short)}</strong></p>
<table role="table" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;border-collapse:collapse;table-layout:fixed;background:#fff;color:#222">
<thead><tr style="background:#f0f0f2"><th width="62%" align="left" style="padding:12px;font-size:14px;line-height:1.3;color:#333">Товар</th><th width="15%" align="center" style="padding:12px 5px;font-size:14px;color:#333">Кол-во</th><th width="23%" align="right" style="padding:12px;font-size:14px;color:#333">Сумма</th></tr></thead>
<tbody>${tr}</tbody></table>
<p style="font-size:22px;font-weight:bold;margin:20px 0 12px;line-height:1.3;color:#fff">Итого: ${escapeHtml(fmt(order.amount_kopecks))}</p>
${numberHtml}${bonusHtml}${accessHtml}${promoHtml}
<p style="font-size:15px;line-height:1.6;color:#e5e5ea;margin:20px 0">${escapeHtml(note)}</p>
<p style="font-size:15px;line-height:1.6;color:#e5e5ea;margin:0 0 20px">Вопросы Артёму: <a style="color:#ff737c;text-decoration:underline" href="https://www.instagram.com/artems_carbon">Instagram</a></p>
<p style="font-size:12px;line-height:1.5;color:#a8a8af;border-top:1px solid #414149;padding-top:18px;margin:0">Это автоматическое письмо с информацией о заказе, не являющееся кассовым чеком.</p>
</td></tr></table>
</td></tr></table></body></html>`;
 return {to:email,subject:title,text,html,messageId:'<order-'+id+'@artems-carbon.example>'};
}
