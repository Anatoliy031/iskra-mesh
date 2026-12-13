(()=>{
'use strict';
const $=s=>document.querySelector(s),app=$('#app'),sheet=$('#sheet'),shade=$('#shade');
const android=window.Android,ios=window.webkit?.messageHandlers?.iskra,bridge=android||ios,native=!!bridge;
const command=(op,data,peer,name)=>bridge?.postMessage(JSON.stringify({op,data,peer,name}));
const bgCapable=!!(android?.supportsBackground?.()||window.webkit?.messageHandlers?.iskraBackground);
let handoff,bg={allowed:true,running:false,stopped:false,detail:''};
const nfc=!!android?.hasNfc?.();
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const time=t=>new Date(t).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
const path={
 chat:'M21 11.6a9 9 0 0 1-9 9H4l1-4a9 9 0 1 1 16-5ZM8 10h8m-8 4h5',
 air:'M9 8a5 5 0 0 0 0 8m6-8a5 5 0 0 1 0 8M6 5a9 9 0 0 0 0 14M18 5a9 9 0 0 1 0 14M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
 net:'M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0zM8 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0zM22 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0zM8 18h8m-10-3 4-7m4 0 4 7',
 help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9.1 9a3 3 0 1 1 4.7 2.45Q12 12.5 12 14m0 3v.1',
 qr:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM6.5 6.5h.01M17.5 6.5h.01M6.5 17.5h.01M14 14h3v3h-3v4m7-7v2m0 4v1h-3',
 scan:'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M2 12h20',
 plus:'M12 5v14M5 12h14',close:'M6 6l12 12M6 18 18 6',next:'M9 6l6 6-6 6',
 up:'M12 20V4m-7 7 7-7 7 7',lock:'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
 share:'M12 15V3m-4 4 4-4 4 4M5 10H4v10h16V10h-1',copy:'M9 9h11v12H9zM5 16H3V3h11v2',
 file:'M14 2H5v20h14V7l-5-5v6h5M9 13h6m-6 4h4',
 wave:'M2 10v4m4-8v12m4-15v18m4-14v10m4-12v14m4-9v4',
 bt:'M5 6l13 12-6 4V2l6 4L5 18',
 photo:'M3 4h18v16H3zM4 17l5-5 4 4 3-3 5 5M15 8a1 1 0 1 0 .1 0',
 ok:'M4 12l5 5L20 6',
 play:'M6 3l14 9-14 9z',
 loop:'M3 7h17l-4-4M21 17H4l4 4',
};
const icon=(i,n=22)=>`<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path[i]}"/></svg>`;
const btn=(a,t,c='hot',i)=>`<button type="button" class="${c}" data-a="${a}">${i?icon(i,20):''}${t}</button>`;
const only=(a,i,t)=>`<button type="button" class="only" data-a="${a}" aria-label="${t}">${icon(i)}</button>`;
const tile=(i,c='')=>`<span class="tile ${c}">${icon(i)}</span>`;
const row=(a,i,title,sub,c='',side=icon('next',17))=>`<button type="button" class="row" data-a="${a}">${tile(i,c)}<span class="grow">${title}<small>${sub}</small></span>${side}</button>`;
const toggle=b=>`<span class="switch ${b?'on':''}"></span>`;
const brand=`<svg width="35" height="35" viewBox="0 0 40 40"><g fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="4"><path d="M20 3v7m0 20v7M3 20h7m20 0h7M8 8l5 5m14 14 5 5M8 32l5-5m14-14 5-5"/></g><circle cx="20" cy="20" r="4" fill="currentColor"/></svg>`;
function artwork(){
 const phone=(x,angle,color)=>`<g transform="translate(${x} 94) rotate(${angle})"><rect x="-29" y="-56" width="61" height="114" rx="13" fill="#080d15" stroke="#54647b" stroke-width="1.5"/><rect x="-28" y="-57" width="56" height="110" rx="11" fill="url(#screen)" stroke="#8794a9" stroke-width="1.2"/><rect x="-10" y="-52" width="20" height="4" rx="2" fill="#0c121c"/><circle r="19" fill="${color}" opacity=".13"/><circle r="14" fill="${color}"/><path d="M-6 0l4 4 8-8" stroke="#142231" stroke-width="2.8" stroke-linecap="round" fill="none"/><path d="M-9 46H9" stroke="#64758b" stroke-width="2" stroke-linecap="round"/></g>`;
 return `<div class="art"><svg viewBox="0 0 360 176" aria-hidden="true"><defs><linearGradient id="screen" x2="1" y2="1"><stop stop-color="#324055"/><stop offset="1" stop-color="#131a27"/></linearGradient><pattern id="grid" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="6" cy="6" r=".8" fill="#9babc4" opacity=".23"/></pattern></defs>
 <rect x="0" y="12" width="360" height="163" fill="url(#grid)"/>
 ${[38,56,74].map(r=>`<circle cx="180" cy="91" r="${r}" fill="none" stroke="#ff9262" stroke-opacity="${.36-r/300}" stroke-dasharray="3 4"/>`).join('')}
 ${Array.from({length:31},(_,i)=>{const h=2+Math.sin(i/30*Math.PI)**2*(10+25*Math.cos(i*.47)**4);return `<path d="M${105+5*i} ${91-h}v${2*h}" stroke="${i>24?'#7ce4c5':'#ff845b'}" stroke-linecap="round" stroke-width="2.6"/>`}).join('')}
 ${phone(70,-10,'#ff8159')}${phone(290,10,'#76e6c6')}
 <path stroke="#ff936d" d="M117 36h10m-5-5v10M237 145h8m-4-4v8"/><circle cx="245" cy="50" r="2" fill="#71e4c5"/></svg></div>`;
}
let chat,mesh,link,webBLE,enabled=false,route='chat',lastResult,draft='',pendingRender,log='',toastTimer,view='',activeStream,qrStream,player,ctx,proc,collector=new Iskra.Collector(),input,audio=false,autoAt=0,busyUntil=0,modeIndex=0,selected=[],queueItem=null,playingTimer;
let awake=false;
const tried=new Map(),peers=new Set();
function toast(t){const el=$('#toast');el.hidden=false;el.textContent=t;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,3400);}
const fail=e=>toast(e?.name==='QuotaExceededError'?'Память заполнена. Освободите место.':e?.message||String(e));
function emit(peer,data){if(native)command('send',data,peer);else webBLE.send(peer,data);}
function changed(){
 if(!pendingRender)pendingRender=setTimeout(()=>{pendingRender=null;refresh();},130);
}
function arrived(r){
 lastResult=r;
 if(r.error){toast(r.error);return;}
 if(route!=='chat'&&!r.duplicate&&(!r.total||r.index===r.total-1))toast(r.ack?'Подтверждение получено':'Получено сообщение');
 changed();
}
try{
 if(bgCapable)handoff=new Handoff(localStorage,command);
 const store=handoff?.store||localStorage;
 chat=new Iskra.Chat(store);
 mesh=new Mesh(store,chat,emit,arrived,changed);
 link=new Iskra.Link(chat,emit,arrived,changed);
 webBLE=new BrowserBLE(e=>window.iskraEvent(e));
}catch(e){app.textContent='Не удалось открыть «Искру». Проверьте доступ к локальному хранилищу и версию браузера. '+e.message;return;}
function close(){
 if(view==='nfc')command('nfcStop');
 if(view==='play')stopPlay();
 if(qrStream)qrStream.getTracks().forEach(t=>t.stop());
 qrStream=null;view='';shade.hidden=true;sheet.innerHTML='';app.inert=false;document.body.style.overflow='';
}
function modal(title,html,name='box'){
 close();$('#toast').hidden=true;view=name;
 sheet.innerHTML=`<div class="line"><h2>${title}</h2>${only('close','close','Закрыть')}</div>`+html;
 app.inert=true;shade.hidden=false;document.body.style.overflow='hidden';sheet.scrollTop=0;
}
function status(){return link.ready?'Пара на связи':peers.size?'Каналов · '+peers.size:enabled?'Идёт поиск':audio?'Звук включён':'Без интернета';}
function welcome(){
 return `<div class="grid"><section class="panel hero">${artwork()}
 <h1>Связь без интернета</h1>
 <p>Свяжите два телефона один раз. Дальше «Искра» сама найдёт путь для сообщений через устройства рядом.</p>
 ${btn('create','Создать пару','hot','plus')}${btn('join','Подключиться по коду','soft','scan')}</section>
 <div class="side"><div class="kicker">Участие в сети</div><div class="panel slab">
 ${row('relay','net','Переносить сообщения',mesh.relay?'Перенос включён':'Помогайте другим без доступа к тексту','cool',toggle(mesh.relay))}
 ${row('net','air','Каналы связи','Поиск устройств и очередь пакетов')}</div>
 <div class="panel slab">${row('test','wave','Проверить «Искру»','Тест на одном телефоне без передачи в эфир','warm')}</div>
 <p class="channel">${icon('lock',15)} Сквозное шифрование</p></div></div>`;
}
function conversation(){
 return `<section id="dialog">
 <div class="bar panel">${tile('lock','cool')}<div class="grow"><b>Пара · ${chat.mark}</b><small id="state"></small></div>${only('pair','qr','Настройки пары')}</div>
 <div class="messages"></div>
 <form id="send" class="composer"><textarea id="draft" rows="1" aria-label="Сообщение" placeholder="Напишите сообщение">${esc(draft)}</textarea><button type="submit" class="only" aria-label="Отправить">${icon('up',24)}</button></form>
 <small id="size"></small></section>`;
}
function size(){
 const el=$('#draft');if(!el)return;
 const count=Iskra.enc(el.value.trim()).length;
 $('.composer button').disabled=!count;
 el.style.height='auto';el.style.height=el.scrollHeight+'px';
 $('#size').textContent=count>480?'Длинный текст будет передан частями':enabled||audio?'Автодоставка включена':'Сообщения сохранятся в очереди';
}
function messages(){
 const el=$('.messages');if(!el)return;
 $('#state').textContent=link.ready?'Прямое соединение':enabled?(peers.size?'Автодоставка · каналов '+peers.size:'Ищу устройства рядом'):audio?'Приём и передача звуком':'Выберите канал в разделе «Сеть»';
 const near=el.scrollHeight-el.scrollTop-el.clientHeight<75;
 const rows=chat.timeline();
 const queued=new Set(mesh.queue.map(p=>p.wire));
 const html=rows.length?rows.map((r,j)=>{
  const stat=!r.out?'':r.done?' · Доставлено':r.items.some(m=>queued.has(m.wire))?' · В очереди':' · Без подтверждения';
  return `<div class="bubble ${r.out?'out':''}"><div dir="auto">${r.complete?esc(r.text):'Получено частей: '+r.items.length+' из '+r.total}</div>
  <small>${time(r.at)}${stat}</small>${r.done?'':btn('details:'+j,r.out?'Способы передачи':'Квитанция','',r.out?'share':'ok')}</div>`;
 }).join(''):`<div class="empty">${tile('chat','warm')}<h2>Пара создана</h2><p>Сверьте номер ${chat.mark} на обоих экранах. Теперь напишите сообщение.</p>
 ${!enabled&&!audio?btn('net','Выбрать канал','soft','air'):'<small>'+esc(audio&&!enabled?'Звуковой канал работает при открытом приложении.':bgSummary())+'</small>'}</div>`;
 if(html!==el.innerHTML){el.innerHTML=html;if(near)el.scrollTop=el.scrollHeight;}
 size();
}
function bgSummary(){
 if(!bgCapable)return 'Обмен идёт, пока открыт экран приложения.';
 if(!bg.allowed)return 'Поиск будет приостановлен при сворачивании.';
 if(!enabled)return 'Возобновится после включения поиска.';
 if(!bg.running)return bg.detail||'Фоновый обмен пока не активен.';
 return android?'Служба активна · Bluetooth и локальная сеть':'Bluetooth · по событиям iOS';
}
function backgroundPanel(){
 if(!bgCapable)return '';
 const active=enabled&&bg.allowed&&bg.running;
 const detail=bg.detail&&bg.detail!==bgSummary()?bg.detail:android?
  'Уведомление «Искры» позволяет остановить обмен. Принудительная остановка Android завершает службу.':
  'После смахивания приложения на iPhone откройте его снова. В фоне работает только Bluetooth.';
 return '<div class="panel standby">'+row('background','lock','Фоновая доставка',esc(bgSummary()),active?'cool':'',toggle(bg.allowed))+
  '<small>'+esc(detail)+'</small></div>';
}
function network(){
 const bt=[...peers].filter(k=>k.startsWith('ble:')).length;
 const q=mesh.queue;
 return `<div class="grid"><div>
 <section class="panel"><div class="line"><h2>Автодоставка</h2>${icon('air',26)}</div>
 <p>${native?'Автоматический поиск по Bluetooth и в общей локальной сети без интернета.':'В браузере выберите устройство Bluetooth, если он доступен, или включите звуковой канал. Постоянный поиск и локальная сеть доступны в приложении.'}</p>
 ${native||BrowserBLE.supported?btn('start',enabled?'Остановить поиск':native?'Включить поиск':'Выбрать устройство',enabled?'soft':'hot','bt'):''}
 <div class="stats"><div><b>${bt}</b><small>Bluetooth</small></div><div><b>${peers.size-bt}</b><small>Локальная сеть</small></div></div>
 ${log?'<p class="hint">'+esc(log)+'</p>':''}</section>
 ${backgroundPanel()}<div class="panel slab">${row('relay','net','Перенос чужой почты',mesh.relay?'Разрешён на этом устройстве':'Только с вашего согласия','cool',toggle(mesh.relay))}
 ${row('audio','wave','Звуковой канал',audio?'Микрофон активен':'Автообмен через динамик и микрофон','warm',toggle(audio))}
 ${native?row('wake','air','Не гасить экран','До закрытия приложения. Расходует заряд.','',toggle(awake)):''}</div>
 </div><section class="panel"><div class="line"><h2>Очередь</h2><b>${q.length}</b></div>
 <p>До 7 дней на передачу. Соседи получают зашифрованные копии. Доставку подтверждает только второй телефон пары.</p>
 ${q.length?q.slice().reverse().map(p=>row('queue:'+p.id,p.kind==='ack'?'ok':p.kind==='out'?'chat':'net',({ack:'Квитанция',out:'Исходящее',relay:'Чужой пакет'})[p.kind],esc(p.id.slice(0,6))+' · до '+new Date(p.exp*1000).toLocaleDateString('ru-RU'))).join(''):'<small>Очередь пуста</small>'}</section></div>`;
}
function receivePage(){return `<div class="narrow">
 <h1>Приём</h1><p>При включённом поиске пакеты приходят сами. Здесь можно подключить дополнительные каналы.</p>
 <div class="panel slab">${row('net','air','Автодоставка',status(),'cool')}
 ${row('audio','wave','Звуковой канал',audio?'Микрофон включён':'Работает без Bluetooth и Wi-Fi','warm',toggle(audio))}
 ${nfc?row('nfcread','air','Считать NFC-метку','Поднесите метку после нажатия'):''}</div>
 <div class="panel slab">${row('scan','scan','Сканировать QR','С экрана или с бумаги')}${row('photo','photo','Выбрать изображение','Снимок QR-кода')}${row('wav','wave','Открыть файл WAV','Принять запись звукового сигнала')}${row('pastebox','copy','Ввести текст кода','Код пары или пакет сообщения')}</div>
 ${btn('test','Проверить «Искру»','soft','ok')}</div>`;}
function render(){
 app.innerHTML=`<header><button class="logo" data-a="chat">${brand}ИСКРА</button><button class="chip" data-a="net"><i></i>${status()}</button>${only('help','help','Инструкция')}</header>
 <main>${route==='chat'?(chat.s?conversation():welcome()):route==='net'?network():receivePage()}</main>
 <nav>${[['chat','Чат','chat'],['receive','Приём','scan'],['net','Сеть','net']].map(([a,t,i])=>btn(a,t,a===route?'active':'',i)).join('')}</nav>`;
 if(route==='chat'&&chat.s)messages();
}
function refresh(){
 if(route==='chat'&&chat.s&&$('.messages')){$('.chip').innerHTML='<i></i>'+status();messages();}
 else render();
}
function go(where){close();route=where;render();window.scrollTo(0,0);}
function qr(s){
 const q=qrcode(0,'M');q.addData(s,'Byte');q.make();
 const c=$('#qr'),ctx=c.getContext('2d'),n=q.getModuleCount(),z=7;
 c.width=c.height=z*(n+8);ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='#0c121c';
 for(let i=0;i<n;i++)for(let j=0;j<n;j++)if(q.isDark(i,j))ctx.fillRect((j+4)*z,(i+4)*z,z,z);
}
function pair(){
 modal('Пара · '+chat.mark,(chat.s.side===0?`<p>На втором телефоне нажмите «Подключиться по коду» и отсканируйте этот QR-код.</p>
 <canvas id="qr"></canvas><code>${chat.s.code}</code>
 <p class="hint">Это секретный ключ переписки. Показывайте его только собеседнику.</p>${btn('close','Готово')}`:'<p>Сверьте номер пары с первым телефоном. Если номера совпадают, можно общаться.</p>')+
 '<small style="margin-top:14px">История и ключ хранятся на устройстве без дополнительного пароля.</small>'+btn('reset','Удалить пару и данные','warn'));
 if($('#qr'))qr(chat.s.code);
}
function join(){
 modal('Подключиться',`<p>На первом телефоне нажмите «Создать пару». Сканируйте код только с доверенного устройства.</p>${btn('scan','Сканировать QR','hot','scan')}${btn('photo','Выбрать фото кода','soft','photo')}
 <form id="codeform"><p>Или введите секретный код</p><input id="code" placeholder="I1-…" autocomplete="off" autocapitalize="characters" maxlength="80" aria-label="Код пары">
 <button class="soft" type="submit">Подключиться</button></form>`);
}
function offer(){
 const m=selected[modeIndex],wire=m.wire;
 modal((m.out?'Сообщение':m.out===false?'Квитанция':'Пакет')+(selected.length>1?' · '+(modeIndex+1)+'/'+selected.length:''),`
 ${selected.length>1?'<div class="duo">'+btn('prev','← Назад','soft')+btn('next','Далее →','soft')+'</div>':''}
 <small>Автоматический обмен работает независимо от этих дополнительных способов.</small>
 <canvas id="qr"></canvas>
 <div class="duo">${btn('copy','Код','soft','copy')}${btn('share','Поделиться','soft','share')}</div>
 ${btn('play','Передать звуком · '+(Iskra.frames(wire).length*1.6).toFixed(1)+' с','hot','play')}
 ${btn('save','Сохранить WAV','soft','file')}
 ${nfc?btn('nfcwrite','Записать на NFC-метку','soft','air'):''}
 ${queueItem?btn('drop','Убрать из очереди','warn'):''}`,'offer');
 qr(wire);
}
function help(){
 modal('Как работает «Искра»',`
 <h3>Один раз создайте пару</h3><p>На первом устройстве создайте код, на втором выберите «Подключиться по коду». Сверьте номер пары. Секретный код даёт доступ ко всей переписке этой пары.</p>
 <h3>Отправляйте как обычно</h3><p>В приложении разрешите поиск. Сообщения и подтверждения передаются автоматически по Bluetooth и общей сети Wi-Fi без интернета. В браузере, для передачи звуком и для камеры экран приложения должен оставаться открытым.</p>
 <h3>Доставка с выключенным экраном</h3><p>В приложении включите поиск. В разделе «Сеть» проверьте фоновую доставку. На Android работает служба с уведомлением, на iPhone обмен зависит от событий Bluetooth. После принудительной остановки снова откройте «Искру». Режимы экономии заряда могут задержать передачу.</p>
 <h3>Расширяйте маршрут</h3><p>На промежуточных телефонах включите «Перенос чужой почты». Пару им создавать не нужно. Они сохранят пакеты до 7 дней и передадут их при следующей встрече. Видны размер и время обмена, но текст зашифрован.</p>
 <h3>Без радиосвязи</h3><p>При необходимости включите звуковой канал на обоих устройствах. Динамик издаёт слышимые тоны. Держите устройства рядом в тихом месте. По умолчанию микрофон выключен.</p>
 <h3>Границы связи</h3><p>Без цепочки встреч доставка на расстояние невозможна. Работа в фоне и после блокировки экрана не гарантирована. Не полагайтесь на «Искру» для экстренной связи. Система экспериментальная.</p>
 ${btn('test','Проверить на одном устройстве','soft','wave')}${btn('close','Понятно')}`);
}
function schedule(){mesh.refill();}
function send(){
 const el=$('#draft');
 chat.compose(el.value);draft=el.value='';
 try{schedule();}finally{messages();$('.messages').scrollTop=$('.messages').scrollHeight;}
 if(!enabled&&!audio){
  if(!native)audioSetup();
  else toast('Сохранено. Включите канал связи в разделе «Сеть».');
 }
}
async function start(){
 if(enabled)return;
 enabled=true;log='';
 if(native){localStorage.setItem('iskra-auto','on');handoff?.flush();command('start');}
 else enabled=await webBLE.connect();
 refresh();
}
function pause(){
 enabled=false;localStorage.setItem('iskra-auto','off');
 if(native)command('stopBLE');else webBLE.stop();
 for(const p of peers){link.down(p);mesh.down(p);}peers.clear();log='';
 changed();
}
function setup(code,role){
 chat.pair(code,role);
 go('chat');
 if(native)start().catch(fail);
 if(!role)pair();
}
function importPacket(raw,quiet=false){
 const wire=raw.trim();
 if(/^i1[- ]/i.test(wire)&&!quiet){setup(wire,1);return;}
 lastResult=null;
 const result=mesh.import(wire);
 if(result==='in'&&lastResult?.wire)mesh.enqueue(lastResult.wire);
 if(quiet&&result==='duplicate'&&chat.s){
  // If a sender repeats an authenticated packet, the receipt may have been lost.
  const bytes=wire.slice(4).replaceAll('-','+').replaceAll('_','/');
  const nonce=btoa(atob(bytes).slice(0,16)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  const msg=chat.s.messages.find(m=>!m.out&&m.id===nonce);
  const ack=msg&&mesh.queue.find(x=>x.wire===msg.wire);
  if(ack)tried.delete(ack.id);
 }
 if(!quiet){
  if(result==='in'||result==='ack')go('chat');
  else if(result==='relay')go('net');
  else close();
 }
 if(result==='relay')toast('Пакет принят для переноса');
 if(result==='duplicate'&&!quiet)toast('Пакет уже получен');
 changed();
}
function readQR(img,w,h){
 const c=document.createElement('canvas'),s=Math.min(1,1400/Math.max(w,h));c.width=w*s;c.height=h*s;
 const g=c.getContext('2d',{willReadFrequently:true});g.drawImage(img,0,0,c.width,c.height);
 return jsQR(g.getImageData(0,0,c.width,c.height).data,c.width,c.height)?.data;
}
async function scan(){
 if(ios){command('scan');return;}
 if(!navigator.mediaDevices?.getUserMedia){$('#image').click();return;}
 modal('Сканирование','<video muted playsinline autoplay></video><p>Поместите код в кадр.</p>'+btn('photo','Выбрать снимок','soft','photo'),'scan');
 const v=$('video');
 try{
  const cam=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280}},audio:false});
  if(!v.isConnected){cam.getTracks().forEach(t=>t.stop());return;}
  qrStream=cam;v.srcObject=cam;await v.play();
  function frame(){
   if(qrStream!==cam||!v.isConnected)return;
   const data=v.readyState>=2&&readQR(v,v.videoWidth,v.videoHeight);
   if(data){close();try{importPacket(data);}catch(e){fail(e);}return;}
   setTimeout(frame,200);
  }
  frame();
 }catch(e){if(v.isConnected){close();toast('Камера недоступна. Выберите снимок QR или введите код.');}}
}
$('#image').onchange=async e=>{
 const file=e.target.files[0];if(!file)return;
 const url=URL.createObjectURL(file),img=new Image();
 try{
  img.src=url;await img.decode();
  const data=readQR(img,img.naturalWidth,img.naturalHeight);
  if(!data)throw Error('QR не распознан. Выберите другое изображение.');
  importPacket(data);
 }catch(e){fail(e);}finally{URL.revokeObjectURL(url);e.target.value='';}
};
$('#wave').onchange=async e=>{
 const file=e.target.files[0];if(!file)return;
 try{
  if(file.size>16777216)throw Error('Выберите WAV меньше 16 МБ.');
  const {pcm,rate}=Sound.readWav(new Uint8Array(await file.arrayBuffer()));
  let wire;
  const col=new Iskra.Collector(),decoder=new Sound.Input(f=>{const r=col.push(f);if(r?.wire)wire=r.wire;});
  decoder.push(pcm,rate);
  if(!wire)throw Error('Не удалось восстановить пакет из записи.');
  importPacket(wire);
 }catch(e){fail(e);}finally{e.target.value='';}
};
function b64(bytes){let s='';for(let i=0;i<bytes.length;i+=16000)s+=String.fromCharCode(...bytes.slice(i,i+16000));return btoa(s);}
function save(wire){
 const bytes=Sound.wav(Sound.samples(wire)),name='Iskra-'+Date.now()+'.wav';
 if(native)return command('save',b64(bytes),null,name);
 const a=document.createElement('a');a.download=name;a.href=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
function getContext(){
 if(!ctx||ctx.state==='closed')ctx=new (window.AudioContext||window.webkitAudioContext)();
 return ctx;
}
function stopPlay(){
 clearInterval(playingTimer);
 if(player){player.onended=null;try{player.stop();}catch{}player.disconnect();player=null;}
}
async function play(wire,automatic){
 if(player)return;
 const c=getContext();
 if(!automatic){
  modal('Звуковая передача','<p>Передаю пакет. На втором телефоне должен быть включён звуковой канал.</p><div class="progress"><i id="progress"></i></div>'+btn('close','Остановить','soft'),'play');
 }
 const src=c.createBufferSource();player=src;
 try{
  if(ios&&!audio)command('prepare');
  await c.resume();if(player!==src)return;
  const pcm=Sound.samples(wire),buffer=c.createBuffer(1,pcm.length,Modem.rate);
  buffer.getChannelData(0).set(pcm);src.buffer=buffer;src.connect(c.destination);
  const from=c.currentTime;
  src.onended=()=>{
   if(player!==src)return;
   stopPlay();autoAt=Date.now()+6500+Math.random()*1600;
   if(view==='play'){close();toast('Сигнал передан. Ожидается подтверждение.');}
   changed();
  };
  if(!automatic)playingTimer=setInterval(()=>{if($('#progress'))$('#progress').style.width=Math.min(100,(c.currentTime-from)*100/buffer.duration)+'%';},120);
  src.start();changed();
 }catch(e){stopPlay();throw e;}
}
function pumpAudio(){
 if(!audio||player||peers.size||document.hidden||Date.now()<Math.max(autoAt,busyUntil)||!input)return;
 const now=Date.now();
 for(const kind of ['ack','out','relay']){
  for(const p of mesh.queue){
   if(p.kind!==kind||p.exp*1000<=now)continue;
   const old=tried.get(p.id);
   if(p.kind==='ack'&&old?.count>=2)continue;
   if(p.kind==='relay'&&old?.count>=2)continue;
   if(old&&old.next>now)continue;
   const count=(old?.count||0)+1;
   tried.set(p.id,{count,next:now+Math.min(180000,14000*2**Math.min(4,count-1))});
   play(p.wire,true).catch(e=>{silence();fail(e);});
   return;
  }
 }
}
function processFrame(f){
 if(!audio)return;
 busyUntil=Date.now()+2600+Math.random()*1200;
 try{
  const r=collector.push(f);if(!r)return;
  if(r.wire){importPacket(r.wire,true);}
  if($('#signal'))$('#signal').textContent='Кадры · '+r.have+' / '+r.k;
 }catch(e){if(!/для этого телефона|Пакет другой пары/.test(e.message))fail(e);}
}
function pcm(x,rate){
 if(!audio||!input||player)return;
 let v=0;for(let i=0;i<x.length;i+=5)v+=x[i]*x[i];
 v=Math.sqrt(v*5/x.length);
 if(v>.015)busyUntil=Math.max(busyUntil,Date.now()+250);
 if($('#level'))$('#level').style.width=Math.min(100,v*500)+'%';
 input.push(x,rate);
}
function silence(){
 audio=false;input=null;stopPlay();
 if(proc){proc.onaudioprocess=null;proc.disconnect();proc=null;}
 if(activeStream){activeStream.getTracks().forEach(t=>t.stop());activeStream=null;}
 if(ios)command('stop');
 changed();
}
function audioSetup(){
 if(audio){
  modal('Звуковой канал','<p>Микрофон активен. Если Bluetooth или локальная сеть недоступны, приложение само передаёт пакеты звуковыми сигналами.</p><div class="progress"><i id="level"></i></div><small id="signal">Ожидание сигнала</small>'+btn('mute','Выключить канал','warn'),'audio');return;
 }
 modal('Автообмен звуком','<p>Включите этот режим на обоих устройствах. Понадобятся микрофон и динамик. Начните в тихой комнате с умеренной громкости, держите телефоны рядом.</p><p class="hint">При отсутствии других подключений «Искра» будет сама издавать слышимые сигналы для передачи пакетов и повторов. Не используйте наушники. Запись не сохраняется.</p><p>При уходе с экрана звуковой канал выключается.</p>'+btn('listen','Включить на время сеанса','hot','wave'));
}
async function listen(){
 if(!chat.s&&!mesh.relay)throw Error('Создайте пару или включите перенос чужой почты.');
 close();const c=getContext();await c.resume();
 audio=true;collector=new Iskra.Collector();autoAt=Date.now()+1300+Math.random()*1700;busyUntil=0;tried.clear();
 try{
  if(ios){command('listen');}
  else{
   if(!navigator.mediaDevices?.getUserMedia)throw Error('Браузер не предоставляет доступ к микрофону. Откройте приложение или защищённую страницу.');
   const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},video:false});
   if(!audio||document.hidden){stream.getTracks().forEach(t=>t.stop());silence();return;}
   activeStream=stream;const source=c.createMediaStreamSource(stream);
   input=new Sound.Input(processFrame);
   proc=c.createScriptProcessor(4096,1,1);
   proc.onaudioprocess=e=>pcm(e.inputBuffer.getChannelData(0),c.sampleRate);
   source.connect(proc);proc.connect(c.destination);
  }
  refresh();toast('Звуковой канал включён. Микрофон активен.');
 }catch(e){silence();throw e;}
}
function runTest(){
 const r=Sound.selfTest();
 const mem=()=>{const v=new Map();return {getItem:k=>v.get(k),setItem:(k,x)=>v.set(k,x)}};
 const a=new Iskra.Chat(mem()),b=new Iskra.Chat(mem()),c=new Iskra.Chat(mem());
 const code=Iskra.invite();a.pair(code,0);b.pair(code,1);
 const pipes={},nodes=[a,c,b].map((chat,i)=>new Mesh(mem(),chat,(peer,data)=>pipes[peer]?.data(String(i),data)));
 nodes[1].setRelay(true);nodes[0].enqueue(a.send('Привет!').wire);
 function meet(i,j){
  pipes[i]=nodes[i];pipes[j]=nodes[j];
  nodes[i].up(String(j));nodes[j].up(String(i));
  for(const [x,y] of [[i,j],[j,i]])nodes[x].down(String(y));delete pipes[i];delete pipes[j];
 }
 meet(0,1);meet(1,2);meet(1,0);
 if(!a.s.messages[0].done||b.s.messages[0].text!=='Привет!'||c.s)throw Error('Ошибка проверки маршрута');
 modal('Проверка пройдена',`<p>Запущены три виртуальных устройства в памяти этого телефона. Ваша переписка не использовалась.</p>
 ${row('close','ok','Маршрут через посредника','Сообщение и квитанция вернулись по цепочке.','cool')}
 ${row('close','ok','Восстановление звука','Удалён один кадр из '+r.total+'. Текст восстановлен из цифровой записи.','cool')}
 <p class="hint">Это проверка программы. Антенна, микрофон и реальная дальность не проверялись.</p>${btn('close','Закрыть')}`);
}
function nfcDialog(write){
 modal(write?'Запись NFC':'Чтение NFC','<p>Поднесите телефон к NDEF-метке. '+(write?'Запись заменит предыдущий пакет «Искры» на этой метке. Используйте пустую метку или свою метку «Искры».':'Поддерживаются метки с пакетом «Искры».')+'</p>'+btn('close','Отменить','soft'),'nfc');
 command(write?'nfcWrite':'nfcRead',write?selected[modeIndex].wire:undefined);
}
async function action(key){
 const [a,k]=key.split(':');
 const wire=selected[modeIndex]?.wire;
 switch(a){
  case 'chat':case 'net':case 'receive':go(a);break;
  case 'help':help();break;
  case 'close':close();break;
  case 'test':runTest();break;
  case 'create':setup(Iskra.invite(),0);break;
  case 'pair':pair();break;
  case 'join':join();break;
  case 'start':
   if(enabled)pause();
   else if(!chat.s&&!mesh.relay)throw Error('Сначала создайте пару или включите перенос.');
   else await start();break;
  case 'relay':
   modal(mesh.relay?'Отключить перенос?':'Перенос чужой почты',mesh.relay?
    '<p>Чужие пакеты в очереди будут удалены. Сообщения вашей пары останутся.</p>'+btn('toggle','Отключить и удалить','warn'):
    '<p>При встрече с другим участником «Искра» автоматически забирает пакеты и передаёт их дальше. Владелец телефона не видит чужую переписку.</p><p>До 192 чужих пакетов хранятся до 7 дней. Видны размер и время обмена. Режим расходует заряд.</p>'+btn('toggle','Разрешить перенос'));
   break;
  case 'toggle':
   mesh.setRelay(!mesh.relay);close();
   if(mesh.relay&&native&&!enabled)await start();
   if(!mesh.relay&&!chat.s){silence();pause();}
   go('net');break;
  case 'reset':modal('Удалить все данные?','<p>Пара, ключ, история и очередь этого телефона будут удалены без восстановления. Копии на других устройствах останутся.</p>'+btn('forget','Удалить данные','warn'));break;
  case 'forget':awake=false;command('wake','off');silence();pause();mesh.reset();chat.commit(null);handoff?.clear();selected=[];queueItem=null;lastResult=null;draft='';go('chat');break;
  case 'details':selected=chat.timeline()[Number(k)].items;modeIndex=0;queueItem=null;offer();break;
  case 'queue':queueItem=mesh.queue.find(p=>p.id===k);if(queueItem){selected=[queueItem];modeIndex=0;offer();}break;
  case 'drop':{
   const item=queueItem;
   modal('Остановить передачу?','<p>Пакет исчезнет из очереди на этом устройстве. Копии на других телефонах могут продолжать передачу.</p>'+btn('remove:'+item.id,'Убрать пакет','warn'));break;
  }
  case 'remove':{
   const item=mesh.queue.find(p=>p.id===k);
   if(item&&chat.s)chat.commit({...chat.s,messages:chat.s.messages.map(m=>m.wire===item.wire?{...m,removed:true}:m)});
   mesh.drop(k);close();break;
  }
  case 'prev':modeIndex=(modeIndex+selected.length-1)%selected.length;offer();break;
  case 'next':modeIndex=(modeIndex+1)%selected.length;offer();break;
  case 'scan':await scan();break;
  case 'photo':$('#image').click();break;
  case 'wav':$('#wave').click();break;
  case 'audio':audioSetup();break;
  case 'listen':await listen();break;
  case 'background':
   if(bgCapable){
    handoff.flush();
    command('background',bg.allowed?'off':'on');
   }
   break;
  case 'wake':awake=!awake;command('wake',awake?'on':'off');refresh();break;
  case 'mute':silence();close();break;
  case 'save':save(wire);break;
  case 'play':if(player)throw Error('Дождитесь окончания передачи.');await play(wire,false);break;
  case 'nfcwrite':modal('Записать метку?','<p>Старый пакет «Искры» на метке будет заменён. Чужие форматы не перезаписываются.</p>'+btn('writeconfirmed','Начать запись'));break;
  case 'writeconfirmed':nfcDialog(true);break;
  case 'nfcread':nfcDialog(false);break;
  case 'pastebox':modal('Ввод кода','<form id="codeform"><textarea id="code" rows="4" maxlength="800" placeholder="I1-… или IM1.…" aria-label="Введите код"></textarea><div class="duo">'+btn('paste','Вставить','soft')+'<button class="hot" type="submit">Принять</button></div></form>');break;
  case 'paste':
   if(native)command('paste');
   else try{$('#code').value=await navigator.clipboard.readText();}catch{$('#code').focus();toast('Вставьте код в поле вручную.');}
   break;
  case 'copy':case 'share':
   if(native){command(a,wire);return;}
   if(a==='share'&&navigator.share){try{await navigator.share({text:wire});return;}catch(e){if(e.name==='AbortError')return;}}
   try{await navigator.clipboard.writeText(wire);toast('Скопировано');}
   catch{modal('Скопируйте пакет','<textarea rows="7" readonly>'+esc(wire)+'</textarea>');$('textarea[readonly]').select();}
   break;
 }
}
document.addEventListener('click',e=>{
 if(e.target===shade){close();return;}
 const el=e.target.closest('[data-a]');if(el){e.preventDefault();action(el.dataset.a).catch(fail);}
});
document.addEventListener('submit',e=>{
 e.preventDefault();
 try{if(e.target.id==='send')send();else if(e.target.id==='codeform')importPacket($('#code').value);}catch(e){fail(e);}
});
document.addEventListener('input',e=>{if(e.target.id==='draft'){draft=e.target.value;size();}});
window.iskraBack=()=>{if(!shade.hidden)close();else if(route!=='chat')go('chat');else return false;return true;};
document.addEventListener('keydown',e=>{
 if(e.key==='Escape')window.iskraBack();
 if(e.key==='Enter'&&e.target.id==='draft'&&!e.isComposing&&!e.shiftKey&&!matchMedia('(pointer:coarse)').matches){
  e.preventDefault();if(draft.trim())try{send();}catch(e){fail(e);}
 }
});
window.iskraEvent=({type,data,peer,rate})=>{
 try{
  if(type==='bgResume'&&handoff){handoff.resume();return;}
  if(type==='bgState'&&handoff){
   handoff.restore(data,chat,mesh);peers.clear();link.peers.clear();
   schedule();refresh();return;
  }
  if(type==='bgStatus'&&handoff){
   const initial=!handoff.ready;
   bg=JSON.parse(data);
   handoff.ready=true;
   if(bg.stopped){
    enabled=false;peers.clear();link.peers.clear();mesh.peers.clear();
    localStorage.setItem('iskra-auto','off');
   }
   if(initial){
    if(!handoff.pending){schedule();handoff.flush();}
    if(!bg.stopped&&(chat.s||mesh.relay)&&localStorage.getItem('iskra-auto')!=='off')start().catch(fail);
   }
   changed();return;
  }
  if(type==='up'&&enabled){
   peers.add(peer);if(chat.s)link.up(peer);mesh.up(peer);changed();
  }else if(type==='down'){
   peers.delete(peer);link.down(peer);mesh.down(peer);if(!native)enabled=false;changed();
  }else if(type==='data'&&enabled&&peers.has(peer)){
   if(data[0]==='M')mesh.data(peer,data);else if(chat.s)link.data(peer,data);
  }else if(type==='scan'||type==='nfc'){close();importPacket(data);}
  else if(type==='nfcDone'){close();toast('Пакет записан на метку');}
  else if(type==='paste'&&$('#code'))$('#code').value=data;
  else if(type==='status'){if(view==='nfc'&&data.startsWith('NFC'))close();log=data;toast(data);changed();}
  else if(type==='error'){if(audio)silence();toast(data);}
  else if(type==='listening'&&audio)input=new Sound.Input(processFrame);
  else if(type==='stopped'&&audio){audio=false;input=null;changed();}
  else if(type==='pcm'&&audio){
   const b=atob(data),x=new Float32Array(b.length>>1);
   for(let i=0;i<x.length;i++)x[i]=((b.charCodeAt(2*i)|(b.charCodeAt(2*i+1)<<8))<<16>>16)/32768;
   pcm(x,Number(rate));
  }
 }catch(e){fail(e);}
};
window.iskraCheckpoint=()=>handoff?.flush();
window.iskraPause=()=>{
 handoff?.flush();if(audio)silence();stopPlay();
 if(['audio','play','scan','nfc'].includes(view))close();
};
document.addEventListener('visibilitychange',()=>{if(document.hidden)window.iskraPause();});
setInterval(()=>{if(handoff&&(document.hidden||!handoff.ready||handoff.pending))return;try{mesh.tick();link.tick();schedule();}catch(e){fail(e);}},5000);
setInterval(pumpAudio,350);
if(!native&&!$('meta[name=offline-bundle]')&&'serviceWorker' in navigator&&location.protocol.startsWith('http'))navigator.serviceWorker.register('./sw.js').catch(()=>toast('Кэш для работы без сети недоступен.'));
render();
if(handoff){
 command('bgHello');
}else{
 if(native&&(chat.s||mesh.relay)&&localStorage.getItem('iskra-auto')!=='off')start().catch(fail);
 try{schedule();}catch(e){fail(e);}
}
})();
