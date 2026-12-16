'use strict';
const $=id=>document.getElementById(id);
const brl=c=>(c/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sizeName=s=>s==='U'?'Único':s;
const TYPE_NAMES={tote:'Tote',ombro:'Bolsa de ombro',transversal:'Transversal',mochila:'Mochila',clutch:'Clutch',pochete:'Pochete'};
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
// Desenho da bolsa, usado quando o produto ainda não tem foto.
function art(type,color){
  const c=/^#[0-9a-f]{6}$/i.test(color)?color:'#888888';
  const sh='<ellipse cx="100" cy="184" rx="64" ry="7" fill="#000" opacity=".15"/>';
  const dark='fill="#000" opacity=".2"';
  const svg=b=>`<svg viewBox="0 0 200 200" aria-hidden="true">${sh}${b}</svg>`;
  switch(type){
    case 'ombro':return svg(`<path d="M58 92 Q100 6 142 92" fill="none" stroke="${c}" stroke-width="9" stroke-linecap="round"/><path d="M58 92 Q100 6 142 92" fill="none" stroke="#000" stroke-width="9" opacity=".18"/><path d="M36 96 Q34 88 44 88 L156 88 Q166 88 164 96 L152 170 Q150 178 140 178 L60 178 Q50 178 48 170Z" fill="${c}"/><path d="M110 88 L156 88 Q166 88 164 96 L152 170 Q150 178 140 178 L112 178 Q126 130 110 88Z" ${dark}/><rect x="90" y="104" width="20" height="10" rx="3" fill="#000" opacity=".35"/>`);
    case 'transversal':return svg(`<path d="M30 20 L66 104 M170 20 L134 104" stroke="${c}" stroke-width="5" stroke-linecap="round"/><path d="M30 20 L66 104 M170 20 L134 104" stroke="#000" stroke-width="5" opacity=".2"/><rect x="58" y="98" width="84" height="74" rx="12" fill="${c}"/><path d="M58 110 Q58 98 70 98 L130 98 Q142 98 142 110 L142 132 L58 132Z" fill="#000" opacity=".22"/><circle cx="100" cy="132" r="5" fill="#000" opacity=".4"/><path d="M118 98 L130 98 Q142 98 142 110 L142 160 Q142 172 130 172 L120 172Z" ${dark}/>`);
    case 'mochila':return svg(`<path d="M80 34 Q100 14 120 34" fill="none" stroke="${c}" stroke-width="8" stroke-linecap="round"/><rect x="50" y="34" width="100" height="144" rx="30" fill="${c}"/><path d="M120 34 Q150 34 150 64 L150 148 Q150 178 120 178 L112 178 Q132 110 120 34Z" ${dark}/><rect x="66" y="108" width="68" height="52" rx="14" fill="#000" opacity=".18"/><path d="M70 118 L130 118" stroke="#fff" stroke-width="3" opacity=".5"/><path d="M62 70 L138 70" stroke="#000" stroke-width="3" opacity=".25"/>`);
    case 'clutch':return svg(`<path d="M150 104 Q186 84 174 58 Q166 44 150 56" fill="none" stroke="#c9a24a" stroke-width="3" stroke-dasharray="5 3"/><rect x="24" y="80" width="152" height="80" rx="10" fill="${c}"/><path d="M24 90 Q24 80 34 80 L166 80 Q176 80 176 90 L100 128Z" fill="#000" opacity=".25"/><rect x="92" y="120" width="16" height="10" rx="2" fill="#c9a24a"/><path d="M130 80 L166 80 Q176 80 176 90 L176 150 Q176 160 166 160 L140 160Z" ${dark}/>`);
    case 'pochete':return svg(`<path d="M14 112 L44 116 M186 112 L156 116" stroke="#111" stroke-width="10" stroke-linecap="round"/><path d="M40 104 Q100 76 160 104 Q172 152 100 162 Q28 152 40 104Z" fill="${c}"/><path d="M48 112 Q100 90 152 112" stroke="#000" stroke-width="3" fill="none" opacity=".45"/><path d="M120 92 Q150 96 160 104 Q172 152 100 162 Q140 130 120 92Z" ${dark}/><rect x="146" y="106" width="10" height="16" rx="2" fill="#000" opacity=".45"/>`);
    default:return svg(`<path d="M68 76 Q68 26 100 26 Q132 26 132 76" fill="none" stroke="${c}" stroke-width="8" stroke-linecap="round"/><path d="M68 76 Q68 26 100 26 Q132 26 132 76" fill="none" stroke="#000" stroke-width="8" opacity=".2"/><path d="M40 72 L160 72 L148 178 L52 178Z" fill="${c}"/><path d="M118 72 L160 72 L148 178 L120 178 Q134 120 118 72Z" ${dark}/><path d="M40 72 L160 72 L159 82 L41 82Z" fill="#000" opacity=".18"/><text x="100" y="134" text-anchor="middle" font-family="Anton,Impact,sans-serif" font-size="19" fill="#fff" opacity=".85">NOVARE</text>`);
  }
}
// Primeira foto do produto (vídeos não viram capa) ou o desenho, se não houver foto.
function cover(p,cls=''){const u=(p.images||[]).map(safeImg).find(Boolean);return u?`<img class="${cls}" src="${u}" alt="${esc(p.name)}" loading="lazy">`:art(p.type,p.color)}
new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true});
