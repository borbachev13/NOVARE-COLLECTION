'use strict';
const $=id=>document.getElementById(id);
const brl=c=>(c/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sizeName=s=>s==='U'?'Único':s;
const safeImg=u=>/^\/img\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(u)?u:'';
const safeVid=u=>/^\/vid\/[a-f0-9]{32}\.(mp4|webm|mov)$/.test(u)?u:'';
// Estoque: variações ilimitadas contam como infinito.
const unlimited=p=>p.stock.some(s=>s.unlimited);
const left=p=>unlimited(p)?Infinity:p.stock.reduce((a,s)=>a+s.qty,0);
const varLeft=(p,size)=>{const s=p?.stock.find(x=>x.size===size);return !s?0:s.unlimited?Infinity:s.qty};
function toast(t){const el=$('toast');el.textContent=t;el.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>el.style.display='none',2600)}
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
// Primeira foto do produto (vídeos não viram capa) ou o desenho, se não houver foto.
function cover(p,cls=''){const u=(p.images||[]).map(safeImg).find(Boolean);return u?`<img class="${cls}" src="${u}" alt="${esc(p.name)}" loading="lazy">`:art()}
new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true});
