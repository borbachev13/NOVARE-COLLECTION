'use strict';
const $=id=>document.getElementById(id);
const brl=c=>(c/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sizeName=s=>s==='U'?'Único':s;
function toast(t){const el=$('toast');el.textContent=t;el.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>el.style.display='none',2600)}
async function api(path,opt={}){
  const r=await fetch(path,{...opt,headers:opt.body?{'Content-Type':'application/json'}:{},body:opt.body?JSON.stringify(opt.body):undefined,credentials:'same-origin'});
  let d={};try{d=await r.json()}catch{}
  if(!r.ok){const e=new Error(d.error||'Erro de conexão');e.status=r.status;throw e}
  return d;
}
function art(type,color){
  const c=/^#[0-9a-f]{6}$/i.test(color)?color:'#888888';
  const sh='<ellipse cx="100" cy="186" rx="62" ry="7" fill="#000" opacity=".15"/>';
  if(type==='hoodie')return `<svg viewBox="0 0 200 200" aria-hidden="true">${sh}<path d="M70 40 Q100 10 130 40 L160 52 L186 120 L164 130 L150 96 L150 176 Q100 184 50 176 L50 96 L36 130 L14 120 L40 52Z" fill="${c}"/><path d="M75 42 Q100 22 125 42 Q118 66 100 70 Q82 66 75 42Z" fill="#000" opacity=".28"/><path d="M130 40 L160 52 L186 120 L164 130 L150 96 L150 176 Q130 179 118 180 Q140 120 130 40Z" fill="#000" opacity=".18"/><rect x="74" y="118" width="52" height="30" rx="6" fill="#000" opacity=".16"/><path d="M94 70 L92 100 M106 70 L108 100" stroke="#fff" stroke-width="2.5" opacity=".7"/></svg>`;
  if(type==='cap')return `<svg viewBox="0 0 200 200" aria-hidden="true">${sh}<path d="M40 120 Q42 56 100 50 Q158 56 160 120Z" fill="${c}"/><path d="M100 50 Q158 56 160 120 L128 120 Q130 74 100 50Z" fill="#000" opacity=".16"/><path d="M30 120 Q100 108 186 128 Q190 146 150 148 Q90 140 30 132Z" fill="${c}"/><path d="M30 126 Q100 116 186 132 Q188 146 150 148 Q90 140 30 132Z" fill="#000" opacity=".25"/><circle cx="100" cy="52" r="5" fill="#000" opacity=".3"/><path d="M100 52 L100 120 M70 60 L62 120 M130 60 L138 120" stroke="#000" opacity=".15" stroke-width="2" fill="none"/></svg>`;
  if(type==='shorts')return `<svg viewBox="0 0 200 200" aria-hidden="true">${sh}<path d="M46 40 L154 40 L172 160 L112 168 L100 96 L88 168 L28 160Z" fill="${c}"/><path d="M100 40 L154 40 L172 160 L112 168 L100 96Z" fill="#000" opacity=".18"/><rect x="46" y="40" width="108" height="16" fill="#000" opacity=".25"/><path d="M96 56 L96 76 M104 56 L104 76" stroke="#fff" stroke-width="2.5" opacity=".7"/></svg>`;
  return `<svg viewBox="0 0 200 200" aria-hidden="true">${sh}<path d="M72 30 L46 38 L14 72 L36 96 L52 84 L52 178 Q100 184 148 178 L148 84 L164 96 L186 72 L154 38 L128 30 Q100 52 72 30Z" fill="${c}"/><path d="M128 30 L154 38 L186 72 L164 96 L148 84 L148 178 Q126 181 114 182 Q132 120 128 30Z" fill="#000" opacity=".18"/><path d="M72 30 Q100 52 128 30 Q100 42 72 30Z" fill="#000" opacity=".3"/><text x="100" y="112" text-anchor="middle" font-family="Anton,Impact,sans-serif" font-size="21" fill="#ff3b1f">NOVARE</text></svg>`;
}
new MutationObserver(()=>{for(const c of document.querySelectorAll('.stack td:not([data-l])')){let i=0,p=c;while(p=p.previousElementSibling)i+=p.colSpan;c.dataset.l=c.closest('table').rows[0].cells[i]?.textContent||''}}).observe(document,{childList:true,subtree:true});
