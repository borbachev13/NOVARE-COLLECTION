'use strict';
const $=id=>document.getElementById(id);
const brl=c=>(c/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sizeName=s=>s==='U'?'Único':s;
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
  return `<svg viewBox="0 0 200 200" aria-hidden="true"><ellipse cx="100" cy="184" rx="64" ry="7" fill="#000" opacity=".12"/><path d="M68 76 Q68 26 100 26 Q132 26 132 76" fill="none" stroke="#2b2b2b" stroke-width="8" stroke-linecap="round"/><path d="M40 72 L160 72 L148 178 L52 178Z" fill="#2b2b2b"/><path d="M118 72 L160 72 L148 178 L120 178 Q134 120 118 72Z" fill="#000" opacity=".25"/><path d="M40 72 L160 72 L159 82 L41 82Z" fill="#000" opacity=".2"/><text x="100" y="134" text-anchor="middle" font-family="Anton,Impact,sans-serif" font-size="19" fill="#ff3b1f">NOVARE</text></svg>`;
}
// Capa (miniatura da primeira foto; vídeos não viram capa) ou o desenho.
function cover(p,cls='',img){const u=safeImg(img)||(p.images||[]).map(safeImg).find(Boolean);return u?`<img class="${cls}" src="${thumb(u)}" alt="${esc(p.name)}" loading="lazy" decoding="async">`:art()}

/* Endereço: campos comuns ao cadastro, à conta e ao checkout. O CEP preenche rua, bairro, cidade e UF. */
const UFS='AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
function addressFields(a={},prefix='a'){
  const v=k=>esc(a[k]||'');
  return `<div class="addr">
   <label>CEP *<input id="${prefix}Cep" inputmode="numeric" autocomplete="postal-code" maxlength="9" placeholder="00000-000" value="${v('cep').replace(/^(\d{5})(\d{3})$/,'$1-$2')}"></label>
   <span class="small cepmsg" id="${prefix}CepMsg" aria-live="polite"></span>
   <label class="wide">Rua *<input id="${prefix}Street" autocomplete="address-line1" maxlength="120" value="${v('street')}"></label>
   <label>Número *<input id="${prefix}Number" maxlength="20" value="${v('number')}"></label>
   <label>Complemento<input id="${prefix}Complement" autocomplete="address-line2" maxlength="80" value="${v('complement')}" placeholder="Apto, bloco…"></label>
   <label>Bairro *<input id="${prefix}District" maxlength="80" value="${v('district')}"></label>
   <label>Cidade *<input id="${prefix}City" autocomplete="address-level2" maxlength="80" value="${v('city')}"></label>
   <label>UF *<select id="${prefix}Uf" autocomplete="address-level1"><option value="">--</option>${UFS.map(u=>`<option ${a.uf===u?'selected':''}>${u}</option>`).join('')}</select></label>
  </div>`;
}
function readAddressFields(prefix='a'){
  const g=k=>$(prefix+k).value.trim();
  return {cep:g('Cep'),street:g('Street'),number:g('Number'),complement:g('Complement'),district:g('District'),city:g('City'),uf:$(prefix+'Uf').value};
}
function wireCep(prefix='a'){
  const el=$(prefix+'Cep');let last='';
  el.addEventListener('input',async()=>{
    let d=el.value.replace(/\D/g,'').slice(0,8);el.value=d.length>5?d.slice(0,5)+'-'+d.slice(5):d;
    if(d.length!==8||d===last)return;last=d;
    const msg=$(prefix+'CepMsg');msg.textContent='Buscando endereço…';
    try{
      const r=await fetch(`https://viacep.com.br/ws/${d}/json/`);const j=await r.json();
      if(j.erro)throw 0;
      const set=(k,v)=>{if(v)$(prefix+k).value=v};
      set('Street',j.logradouro);set('District',j.bairro);set('City',j.localidade);set('Uf',j.uf);
      msg.textContent='';$(prefix+(j.logradouro?'Number':'Street')).focus();
    }catch{msg.textContent='Não achei esse CEP. Preencha o endereço à mão.'}
  });
}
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
