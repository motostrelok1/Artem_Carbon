const $=id=>document.getElementById(id);const API='';let currentView='overview',orderPage=1;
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
async function loadAnalytics(){const d=await api('/api/admin/analytics?period='+encodeURIComponent($('period').value));const root=$('analyticsMetrics');root.replaceChildren(metric('Оплатившие покупатели',num(d.uniquePaidCustomers)),metric('Оплаченные заказы',num(d.paidOrders)),metric('Проданные видеоуроки',num(d.soldLessons)),metric('Выручка',money(d.netRevenueKopecks)));const chart=$('chart');chart.replaceChildren();const points=d.dailyRevenue||[];const max=Math.max(1,...points.map(x=>Number(x.amountKopecks)||0));if(!points.length)chart.textContent='За выбранный период продаж нет';for(const p of points){const bar=document.createElement('div');bar.className='chart-column';bar.style.height=Math.max(3,(Number(p.amountKopecks)||0)/max*125)+'px';bar.title=p.date+' · '+money(p.amountKopecks);const t=document.createElement('span');t.textContent=p.date.slice(5);bar.append(t);chart.append(bar)}const body=$('analyticsRows');body.replaceChildren();for(const x of d.orders||[]){const tr=document.createElement('tr');cell(tr,x.orderId);cell(tr,x.paidAt);cell(tr,x.product);cell(tr,num(x.quantity));cell(tr,money(x.amountKopecks));body.append(tr)}if(!body.rows.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=5;td.textContent='Нет оплаченных заказов'}}
const statuses={pending:'Ожидает оплаты',paid:'Оплачен',cancelled:'Отменён',refunded:'Возвращён',queued:'В очереди',sending:'Отправляется',sent:'Отправлено',failed:'Ошибка',cancelled:'Отменено'};
function pill(status){const s=document.createElement('span');s.className='pill '+status;s.textContent=statuses[status]||status;s.title=status;return s}
async function loadOrders(){const d=await api('/api/admin/orders?status='+encodeURIComponent($('orderStatus').value)+'&page='+orderPage);const body=$('orderRows');body.replaceChildren();for(const x of d.items){const tr=document.createElement('tr');cell(tr,date(x.created_at));cell(tr,[x.buyer_last_name,x.buyer_first_name,x.buyer_patronymic].filter(Boolean).join(' ')||'—');cell(tr,[x.email,x.buyer_phone,x.buyer_instagram].filter(Boolean).join('\n')||'—');cell(tr,(x.items||[]).map(i=>(i.sku==='video_lesson'?'Видеоурок':i.sku)+' × '+i.quantity).join('\n'));cell(tr,money(x.amount_kopecks));const st=cell(tr,'');st.append(pill(x.status));if(x.bank_review_required){const note=document.createElement('div');note.className='warn';note.textContent='⚠ Уточнить результат Init в Т-Банке. Не освобождать номера автоматически';st.append(note)}cell(tr,(x.active_numbers||[]).map(n=>String(n).padStart(4,'0')).join(', ')||'—');cell(tr,'ПДн: '+(x.personal_data_consent_at?'да':'нет')+'\nРассылка: '+(x.marketing_email_consent_at?'да':'нет')+'\nВерсия: '+(x.consent_policy_version||'—'));const pay=cell(tr,'');pay.textContent=x.provider_payment_id||'—';body.append(tr)}$('orderCount').textContent='Всего: '+num(d.total)+' · Страница '+d.page;$('prevPage').disabled=orderPage<=1;$('nextPage').disabled=orderPage* d.pageSize>=d.total;if(!d.items.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=9;td.textContent='Заказов нет'}}
async function loadCatalog(){const d=await api('/api/admin/catalog');const body=$('catalogRows');body.replaceChildren();for(const x of d.items){const tr=document.createElement('tr');cell(tr,x.sku);cell(tr,x.name);cell(tr,money(x.priceKopecks));body.append(tr)}}
async function loadMail(){const d=await api('/api/admin/email-status');const body=$('mailRows');body.replaceChildren();for(const x of d.items){const tr=document.createElement('tr');cell(tr,x.order_id);const st=cell(tr,'');st.append(pill(x.state));cell(tr,x.attempts);cell(tr,date(x.created_at));cell(tr,date(x.sent_at));body.append(tr)}if(!body.rows.length){const tr=body.insertRow();const td=tr.insertCell();td.colSpan=5;td.textContent='Писем пока нет'}}
async function loadSystem(){const d=await api('/api/admin/system');const entries=[['Платежи',d.paymentsEnabled?'Включены':'Выключены',d.paymentsEnabled],['Email',d.emailEnabled?'Включена':'Выключена',d.emailEnabled],['Терминал и пароль',d.bankConfigured?'Настроены':'Не настроены',d.bankConfigured],['Публичный адрес API',d.apiConfigured?'Настроен':'Не настроен',d.apiConfigured],['Параметры чека Т-Банка',d.fiscalizationConfigured?'Заполнены (кассу проверить отдельно)':'Не заполнены',d.fiscalizationConfigured]];const root=$('systemMetrics');root.replaceChildren();for(const [k,v,ok] of entries){const d=document.createElement('div');d.className='status-item';const l=document.createElement('span');l.className='muted';l.textContent=k;const b=document.createElement('strong');b.textContent=v;b.className=ok?'good':'warn';d.append(l,b);root.append(d)}await loadFiscalSmoke()}
async function loadFiscalSmoke(){
 const d=await api('/api/admin/fiscal-smoke');
 const button=$('fiscalSmokeStart');
 const info=$('fiscalSmokeStatus');
 button.disabled=!d.enabled||!d.bankConfigured||!d.emailEnabled||Boolean(d.order);
 if(d.order){
  info.textContent='Тестовый заказ '+d.order.order_id+' — '+(statuses[d.order.status]||d.order.status)+
   '. Email: '+d.order.email+'; письмо: '+(statuses[d.order.email_state]||d.order.email_state||'пока нет')+
   '. Новый платёж заблокирован; проверьте существующий.';
 }else if(!d.enabled){
  info.textContent='Изолированный тест выключен на VDS. Требуется FISCAL_SMOKE_ENABLED=true при PAYMENTS_ENABLED=false.';
 }else if(!d.bankConfigured||!d.emailEnabled){
  info.textContent='Для теста требуются банковские параметры и включённая отправка email.';
 }else{
  info.textContent='Доступен один контрольный заказ на реальные 10 ₽.';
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
 try{
  if(!$('fiscalSmokeConfirm').checked)throw Error('Подтвердите реальный платёж');
  const result=await api('/api/admin/fiscal-smoke',{method:'POST',
   body:JSON.stringify({email:$('fiscalSmokeEmail').value,confirmRealPayment:true})});
  const url=new URL(result.paymentUrl);
  if(url.protocol!=='https:'||!['tbank.ru','tinkoff.ru'].some(host=>url.hostname===host||url.hostname.endsWith('.'+host)))
   throw Error('Неожиданный адрес платёжной страницы — проверьте банк');
  link.href=url.href;link.hidden=false;
  $('fiscalSmokeStatus').textContent='Создан заказ '+result.orderId+
   ' на 10 ₽. Откройте ссылку ниже, оплатите реальной картой, затем проверьте email и статус заказа.';
 }catch(error){
  $('fiscalSmokeStatus').textContent=error.message+
   '. Если /Init завершился неопределённо, не повторяйте оплату без сверки с банком.';
 }
});
$('refresh').addEventListener('click',()=>navigate(currentView));$('period').addEventListener('change',()=>navigate('analytics'));$('orderStatus').addEventListener('change',()=>{orderPage=1;navigate('orders')});$('prevPage').addEventListener('click',()=>{orderPage--;navigate('orders')});$('nextPage').addEventListener('click',()=>{orderPage++;navigate('orders')});
(async()=>{try{await api('/api/admin/session');showApp();await navigate('overview')}catch{showLogin()}})();