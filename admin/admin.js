const $=id=>document.getElementById(id);const API='';let currentView='overview',orderPage=1,buyersPage=1,buyersSearch='',unpaidPage=1,analyticsTab='sales';
const money=v=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:0}).format(Number(v||0)/100);
const num=v=>new Intl.NumberFormat('ru-RU').format(Number(v||0));
const date=v=>v?new Date(v).toLocaleString('ru-RU'):'—';
async function api(path,options={}){const r=await fetch(API+path,{...options,credentials:'same-origin',cache:'no-store',headers:{...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}});if(r.status===401){showLogin();throw Error('Сессия завершена. Войдите снова.')}if(!r.ok){let m='Ошибка запроса ('+r.status+')';try{m=(await r.json()).error||m}catch{}throw Error(m)}return r.json()}
function cell(tr,value){const td=document.createElement('td');td.textContent=value==null?'—':String(value);tr.append(td);return td}
function metric(label,value,sub=''){const d=document.createElement('div');d.className='metric';const s=document.createElement('span');s.textContent=label;const b=document.createElement('strong');b.textContent=value;d.append(s,b);if(sub){const x=document.createElement('small');x.textContent=sub;d.append(x)}return d}
function setStatus(message,error=false){$('status').textContent=message;$('status').className='status'+(error?' error':'')}
function showLogin(){ $('application').hidden=true;$('login').hidden=false}
function showApp(){ $('login').hidden=true;$('application').hidden=false}
async function loadOverview(){const d=await api('/api/admin/overview');const root=$('overviewMetrics');root.replaceChildren(metric('Оплаченные заказы',num(d.paid_orders)),metric('Покупатели',num(d.customers)),metric('Выручка',money(d.revenue_kopecks)),metric('Ожидают оплаты',num(d.pending_orders)),metric('Нужна сверка с банком',num(d.payment_id_unconfirmed),'Нет PaymentId более 2 минут'),metric('Возвращено заказов',num(d.refunded_orders)),metric('Продано видеоуроков',num(d.sold_lessons),'из 9 500'),metric('Писем в очереди / ошибке',num(d.email_pending)));$('overviewProgress').textContent='Продано '+num(d.sold_lessons)+' из 9 500 видеоуроков'}
async function loadAnalytics(){const d=await api('/api/admin/analytics?period='+encodeURIComponent($('period').value));const root=$('analyticsMetrics');root.replaceChildren(metric('Оплатившие покупатели',num(d.uniquePaidCustomers)),metric('Оплаченные заказы',num(d.paidOrders)),metric('Проданные видеоуроки',num(d.soldLessons)),metric('Выручка',money(d.netRevenueKopecks)));const chart=$('chart');chart.replaceChildren();const points=d.dailyRevenue||[];const max=Math.max(1,...points.map(x=>Number(x.amountKopecks)||0));if(!points.length)chart.textContent='За выбранный период продаж нет';for(const p of points){const bar=document.createElement('div');bar.className='chart-column';bar.style.height=Math.max(3,(Number(p.amountKopecks)||0)/max*125)+'px';bar.title=p.date+' · '+money(p.amountKopecks);const t=document.createElement('span');t.textContent=p.date.slice(5);bar.append(t);chart.append(bar)}const body=$('analyticsRows');body.replaceChildren();for(const x of d.orders||[]){const tr=document.createElement('tr');cell(tr,x.orderId);cell(tr,x.paidAt);cell(tr,x.product);cell(tr,num(x.quantity));cell(tr,money(x.amountKopecks));body.append(tr)}if(!body.rows.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=5;td.textContent='Нет оплаченных заказов'}await loadBuyers();if(analyticsTab==='unpaid')await loadUnpaidOrders()}
function selectAnalyticsTab(name){
 analyticsTab=['sales','buyers','unpaid'].includes(name)?name:'sales';
 for(const [tab,panel] of [['sales','analyticsSales'],['buyers','analyticsBuyers'],
  ['unpaid','analyticsUnpaid']]){
  const selected=analyticsTab===tab;
  $(panel).hidden=!selected;
  const btn=$(tab==='sales'?'analyticsSalesTab':tab==='buyers'?'analyticsBuyersTab':'analyticsUnpaidTab');
  btn.classList.toggle('selected',selected);
  btn.setAttribute('aria-selected',String(selected));
 }
 if(analyticsTab==='unpaid')loadUnpaidOrders().catch(e=>setStatus(e.message,true));
}
async function loadUnpaidOrders(){
 const status=$('unpaidStatus').value;
 const data=await api('/api/admin/unpaid-orders?status='+encodeURIComponent(status)+'&page='+unpaidPage);
 const m=data.metrics;
 const metrics=$('unpaidMetrics');
 metrics.replaceChildren(
  metric('Ожидают',num(m.pending)),
  metric('Отменены',num(m.cancelled)),
  metric('Неизвестен Payment ID',num(m.missing_payment_id),'Нужна банковская сверка'),
  metric('Просроченные резервы',num(m.expired_holds),'Номер нельзя освобождать без ответа банка')
 );
 const body=$('unpaidRows');body.replaceChildren();
 for(const x of data.items){
  const tr=document.createElement('tr');
  cell(tr,date(x.created_at));cell(tr,x.email);
  cell(tr,x.order_id);
  cell(tr,(x.items||[]).map(v=>(v.sku==='video_lesson'?'Видеоурок':v.sku)+' × '+v.quantity).join(', '));
  cell(tr,money(x.amount_kopecks));
  const st=cell(tr,'');st.append(pill(x.status));
  if(x.bank_review_required){
   const w=document.createElement('div');w.className='warn';
   w.textContent='Требуется сверка с Т-Банком (нет PaymentId)';
   st.append(w);
  }
  const held=(x.held_numbers||[]).map(n=>String(n).padStart(4,'0'));
  cell(tr,held.length?held.join(', '):(x.released_at?'Освобождены':'—'));
  cell(tr,x.reservation_expires_at?date(x.reservation_expires_at):'—');
  cell(tr,x.provider_payment_id||'—');
  const bank=[x.cancellation_bank_status,x.recovered_bank_status,x.last_webhook_status]
   .filter(Boolean);
  cell(tr,[
   bank.length?'Статус: '+bank[0]:'Статус банка неизвестен',
   x.recovery_outcome?'Восстановление: '+x.recovery_outcome:'',
   x.released_at?'Освобождено: '+date(x.released_at):''
  ].filter(Boolean).join(' · '));
  body.append(tr);
 }
 if(!data.items.length){
  const tr=body.insertRow(),td=tr.insertCell();
  td.colSpan=10;td.textContent='Неоплаченных и отменённых заказов не найдено';
 }
 $('unpaidCount').textContent='Всего: '+num(data.total)+' · Страница '+data.page;
 $('unpaidPrev').disabled=unpaidPage<=1;
 $('unpaidNext').disabled=unpaidPage*data.pageSize>=data.total;
}
async function loadBuyers(){
 const query='?page='+buyersPage+'&search='+encodeURIComponent(buyersSearch);
 const result=await api('/api/admin/buyers'+query);
 const body=$('buyersRows');body.replaceChildren();
 for(const x of result.items){
  const tr=document.createElement('tr');
  for(const value of [x.email,x.lastName,x.firstName,x.patronymic,x.phone,x.instagram,
   num(x.orders),money(x.paidKopecks),num(x.lessonQuantity),
   date(x.firstPaidAt),date(x.lastPaidAt),x.products]){
   cell(tr,value||'—');
  }
  body.append(tr);
 }
 if(!result.items.length){const tr=body.insertRow();const td=tr.insertCell();
  td.colSpan=12;td.textContent='Оплаченных покупателей не найдено';}
 $('buyersCount').textContent='Всего покупателей: '+num(result.total)+' · Страница '+buyersPage;
 $('buyersPrev').disabled=buyersPage<=1;
 $('buyersNext').disabled=buyersPage*result.pageSize>=result.total;
 $('buyersExport').href='/api/admin/buyers/export.xlsx?search='+encodeURIComponent(buyersSearch);
}
const statuses={pending:'Ожидает оплаты',paid:'Оплачен',cancelled:'Отменён',refunded:'Возвращён',queued:'В очереди',sending:'Отправляется',sent:'Отправлено',failed:'Ошибка',cancelled:'Отменено'};
function pill(status){const s=document.createElement('span');s.className='pill '+status;s.textContent=statuses[status]||status;s.title=status;return s}
async function loadOrders(){const d=await api('/api/admin/orders?status='+encodeURIComponent($('orderStatus').value)+'&page='+orderPage);const body=$('orderRows');body.replaceChildren();for(const x of d.items){const tr=document.createElement('tr');cell(tr,date(x.created_at));cell(tr,[x.buyer_last_name,x.buyer_first_name,x.buyer_patronymic].filter(Boolean).join(' ')||'—');cell(tr,[x.email,x.buyer_phone,x.buyer_instagram].filter(Boolean).join('\n')||'—');cell(tr,(x.items||[]).map(i=>(i.sku==='video_lesson'?'Видеоурок':i.sku)+' × '+i.quantity).join('\n'));cell(tr,money(x.amount_kopecks));const st=cell(tr,'');st.append(pill(x.status));if(x.bank_review_required){const note=document.createElement('div');note.className='warn';note.textContent='⚠ Уточнить результат Init в Т-Банке. Не освобождать номера автоматически';st.append(note)}cell(tr,(x.active_numbers||[]).map(n=>String(n).padStart(4,'0')).join(', ')||'—');cell(tr,'ПДн: '+(x.personal_data_consent_at?'да':'нет')+'\nРассылка: '+(x.marketing_email_consent_at?'да':'нет')+'\nВерсия: '+(x.consent_policy_version||'—'));const pay=cell(tr,'');pay.textContent=x.provider_payment_id||'—';body.append(tr)}$('orderCount').textContent='Всего: '+num(d.total)+' · Страница '+d.page;$('prevPage').disabled=orderPage<=1;$('nextPage').disabled=orderPage* d.pageSize>=d.total;if(!d.items.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=9;td.textContent='Заказов нет'}}
async function loadCatalog(){const d=await api('/api/admin/catalog');const body=$('catalogRows');body.replaceChildren();for(const x of d.items){const tr=document.createElement('tr');cell(tr,x.sku);cell(tr,x.name);cell(tr,money(x.priceKopecks));body.append(tr)}}
async function loadMail(){const d=await api('/api/admin/email-status');const body=$('mailRows');body.replaceChildren();for(const x of d.items){const tr=document.createElement('tr');cell(tr,x.order_id);const st=cell(tr,'');st.append(pill(x.state));cell(tr,x.attempts);cell(tr,date(x.created_at));cell(tr,date(x.sent_at));body.append(tr)}if(!body.rows.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=5;td.textContent='Писем пока нет'}}
async function loadSystem(){const d=await api('/api/admin/system');const entries=[['Платежи',d.paymentsEnabled?'Включены':'Выключены',d.paymentsEnabled],['Email',d.emailEnabled?'Включена':'Выключена',d.emailEnabled],['Терминал и пароль',d.bankConfigured?'Настроены':'Не настроены',d.bankConfigured],['Публичный адрес API',d.apiConfigured?'Настроен':'Не настроен',d.apiConfigured],['Параметры чека Т-Банка',d.fiscalizationConfigured?'Заполнены (кассу проверить отдельно)':'Не заполнены',d.fiscalizationConfigured]];const root=$('systemMetrics');root.replaceChildren();for(const [k,v,ok] of entries){const d=document.createElement('div');d.className='status-item';const l=document.createElement('span');l.className='muted';l.textContent=k;const b=document.createElement('strong');b.textContent=v;b.className=ok?'good':'warn';d.append(l,b);root.append(d)}await loadFiscalSmoke()}
// PaymentURL is returned by the authenticated Artem Carbon API from T-Bank Init
// over HTTPS. No hardcoded brand-domain list: the bank may change checkout hosts.
function parseBankPaymentUrl(value){
 const url=new URL(value);
 if(url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname)
  throw Error('Платёжный адрес банка должен использовать HTTPS');
 return url;
}
function showBankPaymentLink(value){
 const link=$('fiscalSmokePayLink');
 link.hidden=true;
 if(!value)return null;
 const url=parseBankPaymentUrl(value);
 link.href=url.href;link.hidden=false;
 return url.hostname;
}
async function loadFiscalSmoke(){
 const d=await api('/api/admin/fiscal-smoke');
 const start=$('fiscalSmokeStart'),cancel=$('fiscalSmokeCancel');
 const info=$('fiscalSmokeStatus');
 start.disabled=!d.canCreate;
 cancel.hidden=!(d.enabled&&d.order?.status==='pending'&&d.order.provider_payment_id);
 const link=$('fiscalSmokePayLink');
 link.hidden=true;
 if(d.order){
  const x=d.order;
  let message='Тестовый заказ '+x.order_id+' — '+(statuses[x.status]||x.status)+
   '. Email: '+x.email+'; письмо: '+(statuses[x.email_state]||x.email_state||'пока нет')+'. ';
  if(x.status==='pending'&&x.payment_url){
   try{
    const host=showBankPaymentLink(x.payment_url);
    message+='Ссылка на уже созданный платёж восстановлена. Домен: '+host+
     '. Перед оплатой убедитесь, что это страница Т-Банка и сумма 10 ₽.';
   }catch{
    message+='Нестандартный адрес банка. Не проводите оплату до проверки.';
   }
  }else if(x.status==='pending'){
   message+='Ссылка первого платежа не была сохранена. Не создавайте второй: '+
    'при статусе NEW первый можно безопасно отменить через кнопку ниже.';
  }else if(x.status==='cancelled'){
   message+='Банк подтвердил отмену неоплаченной попытки. '+
    (d.canCreate?'Можно создать следующую оплату на 10 ₽.':'Следующая оплата пока недоступна.');
  }else if(d.canCreate){
   message+='Первая покупка учтена. Можно провести ЕЩЁ ОДИН контрольный платёж на 10 ₽.';
  }else if(d.completedPayments>=d.maxCompletedPayments){
   message+='Оба контрольных платежа выполнены. Новые тестовые оплаты заблокированы.';
  }else if(d.pendingPayments>0){
   message+='Есть незавершённая попытка: повторная оплата запрещена до сверки.';
  }else{
   message+='Новая тестовая оплата недоступна. Проверьте настройки.';
  }
  info.textContent=message+' Подтверждённых проверок: '+d.completedPayments+
   ' из '+d.maxCompletedPayments+'.';
 }else if(!d.enabled){
  info.textContent='Изолированный тест выключен на VDS. Требуется FISCAL_SMOKE_ENABLED=true при PAYMENTS_ENABLED=false.';
 }else if(!d.bankConfigured||!d.emailEnabled){
  info.textContent='Для теста требуются банковские параметры и включённая отправка email.';
 }else{
  info.textContent='Доступен контрольный платёж на реальные 10 ₽. Не более двух подтверждённых проверок.';
 }
}
const loaders={overview:loadOverview,analytics:loadAnalytics,orders:loadOrders,catalog:loadCatalog,mail:loadMail,system:loadSystem};
async function navigate(view){currentView=view;document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('selected',b.dataset.view===view));document.querySelectorAll('.view').forEach(s=>s.hidden=s.id!==view);$('pageTitle').textContent={overview:'Обзор',analytics:'Аналитика',orders:'Заказы',catalog:'Каталог',mail:'Письма',system:'Настройки'}[view];try{await loaders[view]();setStatus('Данные обновлены')}catch(e){setStatus(e.message,true)}}
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();$('loginStatus').textContent='Проверка…';try{await api('/api/admin/login',{method:'POST',body:JSON.stringify({password:$('password').value})});$('password').value='';showApp();await api('/api/admin/session');await navigate('overview')}catch(err){$('loginStatus').textContent=err.message}});
$('logout').addEventListener('click',async()=>{try{await api('/api/admin/logout',{method:'POST'})}catch{}showLogin()});
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.view)));
$('fiscalSmokeForm').addEventListener('submit',async e=>{
 e.preventDefault();
 const start=$('fiscalSmokeStart'),link=$('fiscalSmokePayLink');
 start.disabled=true;link.hidden=true;
 $('fiscalSmokeStatus').textContent='Создаём платёж через Т-Банк…';
 let checkoutTab=null;
 let paymentCreated=false;
 try{
  if(!$('fiscalSmokeConfirm').checked)throw Error('Подтвердите реальный платёж');

  // Open the tab synchronously during the user gesture: window.open after
  // awaiting /Init would be blocked by most browsers as an unwanted popup.
  // The bank URL is only known after the authenticated server reply arrives.
  try{checkoutTab=window.open('about:blank','_blank')}catch{}
  if(checkoutTab){
   try{
    checkoutTab.opener=null; // do not expose the admin window to the bank tab
    checkoutTab.document.title='Открываем оплату Т-Банка';
    checkoutTab.document.body.textContent='Создаём платёж на 10 ₽. Переход к Т-Банку…';
   }catch{}
  }

  const result=await api('/api/admin/fiscal-smoke',{method:'POST',
   body:JSON.stringify({email:$('fiscalSmokeEmail').value,confirmRealPayment:true})});
  paymentCreated=true;
  const url=parseBankPaymentUrl(result.paymentUrl);
  // Always retain the manual fallback; NEVER call Init twice if navigation fails.
  link.href=url.href;link.hidden=false;
  let autoOpened=false;
  if(checkoutTab&&!checkoutTab.closed){
   try{
    checkoutTab.location.replace(url.href);
    autoOpened=true;
   }catch{
    try{checkoutTab.close()}catch{}
   }
  }
  $('fiscalSmokeStatus').textContent='Создан заказ '+result.orderId+
   ' на 10 ₽. Ссылка сохранена в админке. Домен платежа: '+url.hostname+
   (autoOpened
    ? '. Страница оплаты автоматически открыта в новой вкладке. Проверьте сумму 10 ₽.'
    : '. Браузер заблокировал новую вкладку — нажмите ссылку ниже для оплаты. Не создавайте заказ повторно.');
 }catch(error){
  if(checkoutTab){
   try{if(!checkoutTab.closed)checkoutTab.close()}catch{}
  }
  $('fiscalSmokeStatus').textContent=error.message+
   (paymentCreated
    ? '. Заказ уже создан: не создавайте второй. Обновите раздел, чтобы восстановить ссылку на оплату.'
    : '. Если /Init завершился неопределённо, не повторяйте оплату без сверки с банком.');
 }
});
$('fiscalSmokeCancel').addEventListener('click',async()=>{
 if(!confirm('Отменить текущий неоплаченный тест в Т-Банке? '+
  'Отмена разрешена только если банк подтвердит статус NEW. '+
  'Никакие оплаченные операции отменяться не будут.'))return;
 const cancel=$('fiscalSmokeCancel');
 cancel.disabled=true;
 $('fiscalSmokeStatus').textContent='Проверяем в Т-Банке, что платёж неоплачен (NEW), и отменяем…';
 try{
  await api('/api/admin/fiscal-smoke/cancel',{method:'POST',body:JSON.stringify({confirmCancel:true})});
  await loadFiscalSmoke();
 }catch(error){
  $('fiscalSmokeStatus').textContent=error.message+
   '. Если платёж не в статусе NEW, не создавайте новый заказ до сверки.';
  cancel.disabled=false;
 }
});
$('analyticsSalesTab').addEventListener('click',()=>selectAnalyticsTab('sales'));
$('analyticsBuyersTab').addEventListener('click',()=>selectAnalyticsTab('buyers'));
$('analyticsUnpaidTab').addEventListener('click',()=>selectAnalyticsTab('unpaid'));
$('unpaidStatus').addEventListener('change',()=>{unpaidPage=1;loadUnpaidOrders().catch(e=>setStatus(e.message,true))});
$('unpaidPrev').addEventListener('click',()=>{unpaidPage=Math.max(1,unpaidPage-1);loadUnpaidOrders().catch(e=>setStatus(e.message,true))});
$('unpaidNext').addEventListener('click',()=>{unpaidPage++;loadUnpaidOrders().catch(e=>setStatus(e.message,true))});
$('buyersFind').addEventListener('click',()=>{
 buyersSearch=$('buyersSearch').value.trim();buyersPage=1;loadBuyers().catch(e=>setStatus(e.message,true));
});
$('buyersSearch').addEventListener('keydown',e=>{
 if(e.key==='Enter'){e.preventDefault();buyersSearch=e.currentTarget.value.trim();buyersPage=1;
  loadBuyers().catch(err=>setStatus(err.message,true));}
});
$('buyersPrev').addEventListener('click',()=>{
 buyersPage=Math.max(1,buyersPage-1);loadBuyers().catch(e=>setStatus(e.message,true));
});
$('buyersNext').addEventListener('click',()=>{
 buyersPage++;loadBuyers().catch(e=>setStatus(e.message,true));
});
$('refresh').addEventListener('click',()=>navigate(currentView));$('period').addEventListener('change',()=>navigate('analytics'));$('orderStatus').addEventListener('change',()=>{orderPage=1;navigate('orders')});$('prevPage').addEventListener('click',()=>{orderPage--;navigate('orders')});$('nextPage').addEventListener('click',()=>{orderPage++;navigate('orders')});
(async()=>{try{await api('/api/admin/session');showApp();await navigate('overview')}catch{showLogin()}})();