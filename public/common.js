'use strict';
const $=id=>document.getElementById(id);
const brl=c=>(c/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sizeName=s=>s==='U'?'Único':s;
const num=c=>'#'+c;
// Data de postagem prevista ("2026-12-21") em palavras: "hoje (17/12)", "amanhã (18/12)", "segunda (21/12)".
function shipLabel(d,today){
  if(!d)return '';const [y,m,dd]=d.split('-').map(Number),t=today?today.split('-').map(Number):null;
  const a=Date.UTC(y,m-1,dd),diff=t?Math.round((a-Date.UTC(t[0],t[1]-1,t[2]))/864e5):99,ddmm=`${String(dd).padStart(2,'0')}/${String(m).padStart(2,'0')}`;
  if(diff<0)return `${ddmm} (atrasado)`;if(diff===0)return `hoje (${ddmm})`;if(diff===1)return `amanhã (${ddmm})`;
  return `${['domingo','segunda','terça','quarta','quinta','sexta','sábado'][new Date(a).getUTCDay()]} (${ddmm})`;
}
// "150", "150,50" ou "1.150,50" em centavos.
const toCents=v=>{const t=String(v).trim().replace(/\s|R\$/g,'');return Math.round(parseFloat(/,/.test(t)?t.replace(/\./g,'').replace(',','.'):t)*100)||0}; // número do pedido como aparece na tela
const safeImg=u=>/^\/img\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(u)?u:'';
const safeVid=u=>/^\/vid\/[a-f0-9]{32}\.(mp4|webm|mov)$/.test(u)?u:'';
// Miniatura leve (600 px) de uma foto; o servidor manda a original se a miniatura ainda não existir.
const thumb=u=>safeImg(u)?u.replace(/\.(jpg|png|webp)$/,'-t.jpg'):'';
// Estoque: variações ilimitadas contam como infinito.
const unlimited=p=>p.stock.some(s=>s.unlimited);
const left=p=>unlimited(p)?Infinity:p.stock.reduce((a,s)=>a+s.qty,0);
const varLeft=(p,size)=>{const s=p?.stock.find(x=>x.size===size);return !s?0:s.unlimited?Infinity:s.qty};
function toast(t){const el=$('toast');el.textContent=t;el.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>el.style.display='none',2800)}
async function api(path,opt={}){
  const r=await fetch(path,{...opt,headers:opt.body?{'Content-Type':'application/json'}:{},body:opt.body?JSON.stringify(opt.body):undefined,credentials:'same-origin'});
  let d={};try{d=await r.json()}catch{}
  if(!r.ok){const e=new Error(d.error||'Erro de conexão');e.status=r.status;throw e}
  return d;
}
// Desenho neutro de bolsa, usado quando o produto ainda não tem foto.
function art(){
  return `<svg viewBox="0 0 200 200" aria-hidden="true"><ellipse cx="100" cy="182" rx="56" ry="5" fill="#e9dcc3" opacity=".7"/><path d="M76 74 C76 38 124 38 124 74" fill="none" stroke="#b8975a" stroke-width="2.5" stroke-linecap="round"/><path d="M46 74 L154 74 L164 170 Q164 176 158 176 L42 176 Q36 176 36 170 Z" fill="#fff" stroke="#b8975a" stroke-width="2" stroke-linejoin="round"/><path d="M46 74 L154 74 L152 98 Q100 114 48 98 Z" fill="#fbf7ef" stroke="#b8975a" stroke-width="1.5" stroke-linejoin="round"/><rect x="93" y="100" width="14" height="10" rx="2" fill="#fff" stroke="#b8975a" stroke-width="1.5"/><text x="100" y="146" text-anchor="middle" font-family="Cormorant Garamond,Georgia,serif" font-size="15" letter-spacing="4" fill="#8a6d3b">NOVARE</text></svg>`;
}
// Capa (miniatura da primeira foto; vídeos não viram capa) ou o desenho.
function cover(p,cls='',img){const u=safeImg(img)||(p.images||[]).map(safeImg).find(Boolean);return u?`<img class="${cls}" src="${thumb(u)}" alt="${esc(p.name)}" loading="lazy" decoding="async">`:art()}

/* Aviso de "pedido pronto para retirada" pelo WhatsApp do cliente (painel e página do pedido). */
const waLink=(o,msg)=>{const w=String(o.whatsapp||'').replace(/\D/g,'');return w.length<10||!msg?'':`https://wa.me/${w.length<=11?'55'+w:w}?text=${encodeURIComponent(msg)}`};
function readyLink(o,cfg){return waLink(o,readyMsg(o,cfg))}
function readyMsg(o,cfg){
  const first=String(o.name||'').split(' ')[0];
  const pickup=String(cfg.pickup||'').trim().replace(/\s*\n\s*/g,' – ');
  const fiado=o.pay==='Fiado'&&!o.paid?' O pagamento fica no fiado, como combinado.':'';
  const msg=o.delivery==='etiqueta'
    ?`Oi, ${first}! Seu pedido ${num(o.code)} foi postado com a etiqueta que você enviou. Acompanhe pelo rastreio da sua etiqueta.${fiado} Valeu pela compra!`
    :`Oi, ${first}! Seu pedido ${num(o.code)} está pronto para retirada.${pickup?` Local e horário: ${pickup}.`:''} É só informar o número do pedido.${fiado} Valeu pela compra!`;
  return msg;
}
// QR Code do PIX (para quem está no computador: aponta o celular e paga). Precisa de /qr.js.
const pixQr=code=>code&&typeof qrSvg==='function'?`<div class="pixqr">${qrSvg(code,{px:196,label:'QR Code do PIX'})}<span class="small">Pague pelo QR Code (app do banco › PIX › ler QR Code) ou pelo copia e cola abaixo.</span></div>`:'';
/* Mensagem de WhatsApp para o status atual do pedido (aparece quando você muda o status).
   Enviado e Cancelado não mostram o aviso. */
function statusLink(o,cfg){return waLink(o,statusMsg(o,cfg))}
function statusMsg(o,cfg){
  const first=String(o.name||'').split(' ')[0],n=num(o.code),etq=o.delivery==='etiqueta';
  const due=o.paid?0:(o.total_cents||0)-(o.paid_cents||0);let msg='';
  switch(o.status){
    case 'Pronto para retirada':return readyMsg({...o,delivery:'retirada'},cfg);
    case 'Aguardando pagamento':{
      if(!(due>0))return '';
      const pix=cfg.pix&&due>0&&typeof pixCode==='function'?pixCode({key:cfg.pix,name:cfg.pix_name||cfg.name,city:cfg.pix_city,cents:due,txid:'PED'+o.code}):'';
      msg=`Oi, ${first}! Seu pedido ${n} está aguardando o pagamento de ${brl(due)}.${pix?`\n\nPIX copia e cola (já com o valor):\n${pix}\n\n`:' '}Assim que cair, a gente ${etq?'prepara o envio':'separa tudo'}. Depois de pagar, me manda o comprovante.`;break}
    case 'Pago':msg=`Oi, ${first}! Pagamento do pedido ${n} confirmado. ${etq?'Já vamos preparar o envio com a sua etiqueta.':'Já estamos separando a sua bolsa; aviso quando estiver pronta para retirar.'}`;break;
    case 'Retirado':msg=`Oi, ${first}! Pedido ${n} retirado. Obrigado pela compra e boas vendas!`;break;
    default:return '';
  }
  return msg;
}
// Aviso no canto da tela depois de mudar o status: um botão para avisar o cliente no WhatsApp.
function askWa(o,cfg){
  const msg=statusMsg(o,cfg),chat=!!(msg&&o.customer_id);let el=document.getElementById('waAsk');
  if(!chat){el?.remove();return}
  if(!el){el=document.createElement('div');el.id='waAsk';el.className='waask';el.setAttribute('role','status');document.body.appendChild(el)}
  el.innerHTML=`<div><b>Pedido ${esc(num(o.code))}: ${esc(o.status)}</b><div class="small">Quer avisar ${esc(String(o.name||'').split(' ')[0])}?</div></div>
    <button type="button" class="btn ready" data-wachat>Avisar no chat</button><button type="button" class="ghost" data-wax aria-label="Fechar">Agora não</button>`;
  el.querySelector('[data-wax]').addEventListener('click',()=>el.remove());
  el.querySelector('[data-wachat]')?.addEventListener('click',async e=>{e.target.disabled=true;
    try{await api('/api/admin/chat',{method:'POST',body:{id:o.customer_id,body:msg,order_code:o.code}});toast(`Mandado no chat para ${String(o.name||'').split(' ')[0]}`);el.remove()}
    catch(err){toast(err.message);e.target.disabled=false}});
}
// Status que aparecem no menu. Enviado e Cancelado não entram (só aparecem se o pedido já estiver nele).
const HIDDEN_ST=['Enviado','Cancelado'];
const statusOpts=(all,cur)=>all.filter(s=>!HIDDEN_ST.includes(s)||s===cur).map(s=>`<option ${s===cur?'selected':''}>${esc(s)}</option>`).join('');
// "Etiqueta impressa às 14:32" (com a data se não for hoje).
const printedAt=t=>{if(!t)return '';const d=new Date(t),h=d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
  return d.toDateString()===new Date().toDateString()?`hoje às ${h}`:`${d.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit'})} às ${h}`};
// Clicou em baixar etiqueta: depois de um instante recarrega para aparecer "impressa".
document.addEventListener('click',e=>{if(e.target.closest('a[href*="/api/admin/etiqueta"]')&&typeof window.__reloadAfterLabel==='function')setTimeout(window.__reloadAfterLabel,1200)});
const canReady=o=>!['Retirado','Enviado','Cancelado'].includes(o.status)||(o.delivery==='etiqueta'&&o.status==='Enviado');
// Status que o aviso marca: envio com etiqueta vira "Enviado"; retirada vira "Pronto para retirada".
const readyStatus=o=>o.delivery==='etiqueta'?'Enviado':'Pronto para retirada';
const readyText=(o,long)=>o.status===readyStatus(o)?(long?'Avisar o cliente de novo no chat':'Avisar de novo no chat'):o.delivery==='etiqueta'?(long?'Avisar no chat que foi enviado':'Avisar no chat que foi enviado'):(long?'Avisar no chat que está pronto':'Avisar no chat que está pronto');
new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true});
/* Arrastar para reordenar. Mouse: clicar e arrastar. Dedo: segurar meio segundo e arrastar
   (um toque rápido rola a página normalmente). onDrop recebe os elementos na nova ordem. */
function makeSortable(box,itemSel,onDrop,{axis='xy'}={}){
  let d=null;
  const blockScroll=e=>{if(d&&d.on)e.preventDefault()};
  document.addEventListener('touchmove',blockScroll,{passive:false});
  box.addEventListener('contextmenu',e=>{if(e.target.closest(itemSel))e.preventDefault()});
  const start=()=>{d.on=true;d.el.classList.add('dragging');box.classList.add('sorting');navigator.vibrate?.(15)};
  box.addEventListener('pointerdown',e=>{
    const el=e.target.closest(itemSel);if(!el||!box.contains(el)||e.target.closest('a,button,input,select,label')||e.button>0)return;
    d={el,x:e.clientX,y:e.clientY,on:false,id:e.pointerId,touch:e.pointerType!=='mouse'};
    if(d.touch)d.timer=setTimeout(()=>{if(d)start()},450);
  });
  window.addEventListener('pointermove',e=>{
    if(!d||e.pointerId!==d.id)return;
    const dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(!d.on){
      if(Math.hypot(dx,dy)<8)return;
      if(d.touch){clearTimeout(d.timer);d=null;return} // o dedo se mexeu antes: é rolagem
      start();
    }
    e.preventDefault();
    d.el.style.translate=axis==='y'?`0 ${dy}px`:`${dx}px ${dy}px`;d.el.style.pointerEvents='none';
    const over=document.elementFromPoint(e.clientX,e.clientY)?.closest(itemSel);
    if(over&&over!==d.el&&box.contains(over)){
      const r0=d.el.getBoundingClientRect(),items=[...box.querySelectorAll(itemSel)];
      box.insertBefore(d.el,items.indexOf(d.el)<items.indexOf(over)?over.nextSibling:over);
      const r1=d.el.getBoundingClientRect();d.x+=r1.left-r0.left;d.y+=r1.top-r0.top;
      d.el.style.translate=axis==='y'?`0 ${e.clientY-d.y}px`:`${e.clientX-d.x}px ${e.clientY-d.y}px`;
    }
    // Perto da borda da tela, a página rola sozinha.
    if(e.clientY<70)window.scrollBy(0,-12);else if(e.clientY>innerHeight-70)window.scrollBy(0,12);
  },{passive:false});
  const end=e=>{
    if(!d||e.pointerId!==d.id)return;
    clearTimeout(d.timer);const was=d.on,el=d.el;d=null;
    el.classList.remove('dragging');box.classList.remove('sorting');el.style.translate='';el.style.pointerEvents='';
    if(was)onDrop([...box.querySelectorAll(itemSel)]);
  };
  window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
}

/* ---------- Sininho de notificações do painel (estilo "Você vendeu!") ----------
   Aparece no topo de todas as páginas do painel. Confere a cada 20 s; venda nova mostra um aviso
   no canto com a foto da bolsa, toca um som e soma no contador. Clicar abre o pedido. */
const BELL_SVG='<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1Z"/></svg>';
const agoBR=t=>{const s=(Date.now()-t)/1e3;if(s<60)return 'agora';if(s<3600)return `há ${Math.floor(s/60)} min`;if(s<86400)return `há ${Math.floor(s/3600)} h`;
  const d=Math.floor(s/86400);return d===1?'ontem':d<7?`há ${d} dias`:new Date(t).toLocaleDateString('pt-BR')};
function bellChime(){try{const A=window.AudioContext||window.webkitAudioContext;if(!A)return;const c=bellChime.c||(bellChime.c=new A());if(c.state==='suspended')c.resume();
  [[988,0],[1319,.14]].forEach(([f,t])=>{const o=c.createOscillator(),g=c.createGain();o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,c.currentTime+t);
    g.gain.linearRampToValueAtTime(.22,c.currentTime+t+.02);g.gain.exponentialRampToValueAtTime(.001,c.currentTime+t+.5);o.connect(g).connect(c.destination);o.start(c.currentTime+t);o.stop(c.currentTime+t+.55)})}catch{}}
const NB={on:false,last:0,unread:0,items:[]};
function bellIcon(n){return n.image?`<img src="${esc(thumb(n.image))}" alt="">`:`<span class="nbic nb-${esc(n.kind)}">${n.kind==='venda'?'R$':n.kind==='senha'?'🔑':'＋'}</span>`}
function bellRender(){
  const b=document.getElementById('nbBtn');if(!b)return;
  b.querySelector('.nbcount').textContent=NB.unread>99?'99+':NB.unread;b.querySelector('.nbcount').hidden=!NB.unread;
  b.setAttribute('aria-label',`Notificações${NB.unread?` (${NB.unread} não lidas)`:''}`);
  document.title=(NB.unread?`(${NB.unread}) `:'')+document.title.replace(/^\(\d+\+?\) /,'');
  appBadge(NB.unread);
  const p=document.getElementById('nbPanel');if(!p||p.hidden)return;
  p.innerHTML=`<div class="nbhead"><b>Notificações</b>${NB.unread?'<button type="button" class="nblink" id="nbAll">Marcar todas como lidas</button>':''}</div>`+
    (NB.items.length?`<div class="nblist">${NB.items.map(n=>`<a class="nbitem${n.read?'':' unread'}" href="${esc(n.link||'#')}" data-nid="${n.id}">${bellIcon(n)}<span class="nbtxt"><b>${esc(n.title)}</b><span>${esc(n.body)}</span><small>${agoBR(n.at)}</small></span></a>`).join('')}</div>`
      :'<p class="small" style="padding:14px">Nenhuma notificação ainda. Quando alguém comprar no site, aparece aqui.</p>');
}
function bellToast(n){
  let w=document.getElementById('nbToasts');if(!w){w=document.createElement('div');w.id='nbToasts';w.className='nbtoasts';document.body.appendChild(w)}
  const el=document.createElement('a');el.className='nbtoast nbt-'+n.kind;el.href=n.link||'#';el.dataset.nid=n.id;el.setAttribute('role','status');
  el.innerHTML=`${bellIcon(n)}<span class="nbtxt"><b>${esc(n.title)}</b><span>${esc(n.body)}</span><small>${n.kind==='venda'?'Ver a venda ›':'Ver ›'}</small></span><button type="button" class="nbx" aria-label="Fechar">×</button>`;
  w.prepend(el);while(w.children.length>3)w.lastElementChild.remove();
  setTimeout(()=>{el.classList.add('out');setTimeout(()=>el.remove(),400)},12000);
}
async function bellRead(id){try{const r=await api('/api/admin/notifs/read',{method:'POST',body:id?{id}:{all:true}});NB.unread=r.unread;
  NB.items.forEach(n=>{if(!id||n.id===id)n.read=true});bellRender()}catch{}}
async function bellPoll(first){
  try{const r=await api('/api/admin/notifs'+(first?'':`?after=${NB.last}`));
    if(first){NB.items=r.items}else if(r.items.length){
      NB.items=r.items.concat(NB.items).slice(0,40);r.items.slice().reverse().forEach(bellToast);bellChime();
      document.dispatchEvent(new CustomEvent('novare:notif',{detail:r.items}))}
    NB.last=Math.max(NB.last,r.last);NB.unread=r.unread;bellRender()}
  catch(e){if(e.status===401){document.getElementById('nbWrap')?.remove();NB.on=false;clearInterval(NB.t)}}
}
function adminBell(){
  if(NB.on)return;const h=document.querySelector('header');if(!h)return;NB.on=true;window.adminChatInit?.();
  const w=document.createElement('div');w.id='nbWrap';w.className='nbwrap';
  w.innerHTML=`<button type="button" class="nbbtn" id="nbBtn" aria-haspopup="true" aria-expanded="false">${BELL_SVG}<span class="nbcount" hidden></span></button><div class="nbpanel" id="nbPanel" hidden></div>`;
  const ref=h.querySelector('.btn,button');ref?h.insertBefore(w,ref):h.appendChild(w);
  const btn=w.querySelector('#nbBtn'),panel=w.querySelector('#nbPanel');
  btn.addEventListener('click',e=>{e.stopPropagation();panel.hidden=!panel.hidden;if(!panel.hidden)document.getElementById('nbToasts')?.replaceChildren();btn.setAttribute('aria-expanded',!panel.hidden);bellRender()});
  document.addEventListener('click',e=>{
    if(e.target.closest('.nbx')){e.preventDefault();e.target.closest('.nbtoast').remove();return}
    if(e.target.closest('#nbAll')){e.preventDefault();bellRead(0);return}
    const it=e.target.closest('[data-nid]');if(it){const id=+it.dataset.nid,n=NB.items.find(x=>x.id===id);if(n&&!n.read)fetch('/api/admin/notifs/read',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id}),keepalive:true}).catch(()=>{});return}
    if(!panel.hidden&&!e.target.closest('#nbWrap')){panel.hidden=true;btn.setAttribute('aria-expanded','false')}});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden){panel.hidden=true;btn.focus()}});
  document.addEventListener('pointerdown',()=>{try{const A=window.AudioContext||window.webkitAudioContext;if(A&&!bellChime.c)bellChime.c=new A();bellChime.c?.resume()}catch{}},{once:true});
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/painel-sw.js',{scope:'/painel'}).catch(()=>{});
  bellPoll(true);NB.t=setInterval(()=>bellPoll(false),20000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)bellPoll(false)});
}
if(location.pathname.startsWith('/painel'))document.addEventListener('DOMContentLoaded',()=>{if(location.pathname!=='/painel')adminBell()});

/* ---------- App do painel: número no ícone (igual WhatsApp) e avisos no celular ----------
   Com o painel instalado na tela de início e os avisos ativados, o servidor manda um aviso a cada venda
   e o ícone mostra quantas notificações não foram lidas, mesmo com o app fechado. */
function appBadge(n){try{if('setAppBadge' in navigator)(n>0?navigator.setAppBadge(n):navigator.clearAppBadge()).catch(()=>{})}catch{}}
const isIOS=()=>/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const isApp=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
const pushOK=()=>'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
const keyBytes=k=>{const s=atob(k.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-k.length%4)%4));return Uint8Array.from(s,c=>c.charCodeAt(0))};
const deviceName=()=>{const u=navigator.userAgent;return (/iPhone/.test(u)?'iPhone':/iPad/.test(u)?'iPad':/Android/.test(u)?'Android':/Mac/.test(u)?'Mac':/Windows/.test(u)?'Windows':'Aparelho')+(/Edg\//.test(u)?' · Edge':/Chrome\//.test(u)&&!/Android/.test(u)?' · Chrome':/Firefox\//.test(u)?' · Firefox':isIOS()?'':'')};
async function pushSub(){if(!pushOK())return null;const r=await navigator.serviceWorker.getRegistration('/painel');return r?r.pushManager.getSubscription():null}
// Desenha o quadro "Avisos no celular" num elemento (Configurações e Início). onChange: chamado depois de ativar/desativar.
async function pushBox(el,{compact=false,key,devices=0,list=[]}={}){
  if(!el)return;const sub=await pushSub().catch(()=>null);
  const act=(label,cls='')=>`<button type="button" class="${cls}" data-push="${label}">${label}</button>`;
  let html;
  if(sub)html=`<p class="pushok"><b>Avisos ligados neste aparelho.</b> Cada venda chega como notificação e o ícone do app mostra o número de não lidas.</p><div class="bar">${act('Mandar um teste','ghost')}${compact?'':act('Desligar neste aparelho','ghost danger')}</div>`;
  else if(pushOK()&&Notification.permission==='denied')html=`<p class="small owe" style="margin:0">Os avisos estão bloqueados neste aparelho. ${isIOS()?'No iPhone: Ajustes › Notificações › NOVARE › Permitir Notificações.':'Libere nas configurações do site, no cadeado ao lado do endereço.'}</p>`;
  else if(pushOK())html=`<p class="small" style="margin:0">Receba cada venda como notificação, com o número no ícone do app, igual ao WhatsApp, mesmo com o painel fechado.</p><div class="bar">${act('Ativar avisos','')}</div>`;
  else if(isIOS()&&!isApp())html=`<p class="small" style="margin:0"><b>No iPhone, primeiro instale o painel:</b> abra este endereço no <b>Safari</b>, toque em <b>Compartilhar</b> <span aria-hidden="true">⬆︎</span> › <b>Adicionar à Tela de Início</b> › Adicionar. Depois abra o painel pelo ícone <b>NOVARE</b> e toque em <b>Ativar avisos</b>. (Precisa do iOS 16.4 ou mais novo.)</p>`;
  else html='<p class="small" style="margin:0">Este navegador não recebe avisos. No celular, use o Chrome (Android) ou instale o painel na tela de início pelo Safari (iPhone).</p>';
  if(!compact&&list?.length)html+=`<div class="small" style="margin-top:8px"><b>Aparelhos com avisos ligados:</b>${list.map(d=>`<div>${esc(d.device||'Aparelho')} · desde ${new Date(d.created_at).toLocaleDateString('pt-BR')}${d.last_at?` · último envio ${new Date(d.last_at).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}: ${/^2\d\d/.test(d.last_status)?'<span style="color:#1f6b3d">entregue ao '+(d.host.includes('apple')?'serviço da Apple':d.host.includes('google')?'serviço do Google':'serviço de push')+'</span>':`<span class="owe">recusado (${esc(d.last_status)})</span>`}`:''}</div>`).join('')}</div>`;
  el.innerHTML=html;el.dataset.key=key||el.dataset.key||'';
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-push]');if(!b)return;const box=b.closest('[data-pushbox]'),what=b.dataset.push;b.disabled=true;
  try{
    if(what==='Ativar avisos'){
      const perm=await Notification.requestPermission();if(perm!=='granted')throw new Error(perm==='denied'?'Avisos bloqueados. Libere nas configurações do aparelho.':'Avisos não autorizados');
      const reg=await navigator.serviceWorker.register('/painel-sw.js',{scope:'/painel'});await navigator.serviceWorker.ready;
      const sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(box.dataset.key)});
      await api('/api/admin/push/subscribe',{method:'POST',body:{subscription:sub.toJSON(),device:deviceName()}});
      toast('Avisos ligados neste aparelho');appBadge(NB.unread);
    }else if(what==='Mandar um teste'){const sub=await pushSub();await api('/api/admin/push/test',{method:'POST',body:{endpoint:sub?.endpoint||''}});toast('Teste enviado: deve chegar em instantes')}
    else if(what==='Desligar neste aparelho'){const sub=await pushSub();if(sub){await api('/api/admin/push/unsubscribe',{method:'POST',body:{endpoint:sub.endpoint}});await sub.unsubscribe()}appBadge(0);toast('Avisos desligados neste aparelho')}
  }catch(err){toast(err.message||'Não foi possível')}
  finally{b.disabled=false;document.dispatchEvent(new CustomEvent('novare:push'))}
});

// Excluir a conversa do chat com um revendedor (aba Chat e chat flutuante). Devolve true se excluiu.
async function chatDelete(c){
  if(!confirm(`Excluir a conversa com ${c.name}?\n\nApaga todas as mensagens, fotos e PDFs, aqui e no chat do site do revendedor. Não dá para desfazer.`))return false;
  try{await api('/api/admin/chat',{method:'DELETE',body:{id:c.id}});toast('Conversa excluída');document.dispatchEvent(new CustomEvent('novare:chatdel',{detail:c.id}));return true}
  catch(e){toast(e.message);return false}
}

/* Cartões do chat (estilo Shopee): pedido ou bolsa mandados na conversa. admin=true leva para o painel. */
function chatCards(m,admin){
  let h='';const o=m.order,p=m.product;
  if(o){const ph=o.img?`<img src="${esc(thumb(o.img))}" alt="" loading="lazy">`:'<span class="ccic">📦</span>';
    h+=`<a class="chatcard" href="${admin?'/painel/pedido?code='+encodeURIComponent(o.code):'/conta'}">${ph}<span><b>Pedido ${esc(num(o.code))}</b><small>${esc(o.items)}</small>
      <small>${new Date(o.at).toLocaleDateString('pt-BR')} · ${o.bags} ${o.bags===1?'bolsa':'bolsas'} · ${esc(o.pay)}${o.delivery==='etiqueta'?' · etiqueta':''}</small><span class="ccfoot"><span class="pill">${esc(o.status)}</span><b>${brl(o.total_cents)}</b></span></span></a>`}
  else if(m.order_code)h+=`<span class="chatchip">Pedido ${esc(num(m.order_code))} (excluído)</span>`;
  if(p){const ph=p.img?`<img src="${esc(thumb(p.img))}" alt="" loading="lazy">`:'<span class="ccic">🛍️</span>';
    h+=`<a class="chatcard" href="${admin?'/painel/produto?id='+p.id:'/bolsa/'+p.id}">${ph}<span><b>${esc(p.name)}</b><small>${p.active?'Bolsa da loja':'Fora da loja agora'}</small><span class="ccfoot"><span></span><b>${brl(p.price_cents)}</b></span></span></a>`}
  return h;
}

/* Avisos ao revendedor pelo chat do site (no lugar do WhatsApp). Devolve true se mandou. */
async function chatNotify(customerId,text,orderCode='',who=''){
  if(!customerId){toast('Esse pedido não tem cliente com conta no site');return false}
  try{await api('/api/admin/chat',{method:'POST',body:{id:customerId,body:text,order_code:orderCode||''}});toast(`Mandado no chat${who?' para '+String(who).split(' ')[0]:''}`);return true}
  catch(e){toast(e.message);return false}
}

/* Cobrança pelo WhatsApp do revendedor (muitos não entram no site para ver o chat).
   Abre o WhatsApp na hora do toque (senão o navegador bloqueia) e guarda uma cópia no chat do site.
   pre: uma aba já aberta (quando a mensagem só fica pronta depois de esperar o servidor). */
function waNumber(w){const d=String(w||'').replace(/\D/g,'');return d.length<10?'':d.length<=11?'55'+d:d}
function cobrarWhats(customer,text,orderCode='',pre=null){
  const n=waNumber(customer.whatsapp),url=n?`https://wa.me/${n}?text=${encodeURIComponent(text)}`:'';
  if(url){if(pre)pre.location.href=url;else window.open(url,'_blank','noopener')}else{pre?.close();toast('Esse cliente não tem WhatsApp válido: mandei só no chat')}
  api('/api/admin/chat',{method:'POST',body:{id:customer.id,body:text,order_code:orderCode||''}}).catch(()=>{}); // cópia no chat
  return !!url;
}
