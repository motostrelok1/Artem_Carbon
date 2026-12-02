import {formatLessonNumber} from './lesson-numbers.js';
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
 const numberText=containsLesson?'\nНомера приобретённых видеоуроков: '+formattedNumbers.join(', ')+'\n':'';
 const numberHtml=containsLesson?'<h3>Номера ваших видеоуроков</h3><p style="font-size:22px;font-weight:bold;color:#ff4555">'+formattedNumbers.map(escapeHtml).join(' · ')+'</p>':'';
 const accessUrl=containsLesson&&typeof order.lessonAccessUrl==='string'?order.lessonAccessUrl:null;
 if(accessUrl){
  const link=new URL(accessUrl);
  if(link.protocol!=='https:'||!link.hash.startsWith('#token=')||!link.pathname.endsWith('/api/lesson/watch'))
   throw Error('Invalid lesson access URL');
 }
 const accessText=accessUrl?'\\nОткрыть ваш видеоурок: '+accessUrl+'\\n':'';
 const accessHtml=accessUrl?'<p><a style="display:inline-block;background:#f22532;padding:12px 18px;color:#fff;text-decoration:none;font-weight:bold" href="'+escapeHtml(accessUrl)+'">Смотреть приобретённый видеоурок</a></p>':'';
 const photoHtml=order.hasProjectPhoto?'<img src="cid:artems-project-photo" alt="Artem Carbon — фото автомобильного проекта" width="600" style="display:block;width:100%;max-width:600px;height:auto;margin:15px auto;border:0">':'';
 const promoText=containsPromo?'\n\nВаша электронная памятка «Уход за карбоном»:\n1. Удаляйте пыль мягкой чистой микрофиброй.\n2. Для обычной очистки используйте воду и мягкое нейтральное моющее средство.\n3. Избегайте абразивов и агрессивных растворителей.\n4. Перед применением любого средства сверяйтесь с рекомендациями изготовителя покрытия.\n':'';
 const promoHtml=containsPromo?'<section><h3>Памятка «Уход за карбоном»</h3><ol><li>Удаляйте пыль мягкой чистой микрофиброй.</li><li>Для обычной очистки используйте воду и мягкое нейтральное моющее средство.</li><li>Избегайте абразивов и агрессивных растворителей.</li><li>Перед применением любого средства сверяйтесь с рекомендациями изготовителя покрытия.</li></ol></section>':'';
 const note=containsPromo?'Памятка предоставлена в этом письме. Покупка не включает видеоурок и номера участия.':containsLesson?(accessUrl?'Ссылка предназначена для покупателя. Не пересылайте её посторонним.':'Информация о доступе к видеообучению будет направлена отдельно после настройки защищённой выдачи доступа.'):'По вопросам заказа свяжитесь с мастерской.';
 const text=`Здравствуйте!\n\nОплата заказа ${short} подтверждена.\n\n${itemsText}\nИтого: ${fmt(order.amount_kopecks)}\n${numberText}${accessText}${promoText}\n\n${note}\n\nАртём ответит на вопросы в Instagram: https://www.instagram.com/artems_carbon\n\nArtem Carbon\nЭто автоматическое письмо, отвечать на него не нужно.`;
 const tr=rows.map(x=>`<tr><td style="padding:9px;border-bottom:1px solid #ddd">${escapeHtml(x.name)}</td><td style="padding:9px;border-bottom:1px solid #ddd">${x.quantity}</td><td style="padding:9px;border-bottom:1px solid #ddd">${escapeHtml(fmt(x.price*x.quantity))}</td></tr>`).join('');
 const html=`<!doctype html><html lang="ru"><meta charset="utf-8"><body style="font-family:Arial,sans-serif;background:#101014;color:#fff;padding:24px"><main style="max-width:650px;margin:auto;background:#1c1d22;padding:24px"><h1>ARTEM <span style="color:#f22532">CARBON</span></h1>${photoHtml}<h2>Оплата подтверждена</h2><p>Номер заказа: <strong>${escapeHtml(short)}</strong></p><table style="width:100%;background:#fff;color:#222;border-collapse:collapse"><thead><tr><th align="left">Товар</th><th>Кол-во</th><th>Сумма</th></tr></thead><tbody>${tr}</tbody></table><h2>Итого: ${escapeHtml(fmt(order.amount_kopecks))}</h2>${numberHtml}${accessHtml}${promoHtml}<p>${escapeHtml(note)}</p><p>Вопросы Артёму: <a style="color:#ff737c" href="https://www.instagram.com/artems_carbon">Instagram</a></p><p style="color:#aaa;font-size:12px">Это автоматическое письмо с информацией о заказе, не являющееся кассовым чеком.</p></main></body></html>`;
 return {to:email,subject:title,text,html,messageId:'<order-'+id+'@artems-carbon.example>'};
}
