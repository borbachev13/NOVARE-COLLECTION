/* Chat flutuante do painel: botão no canto de todas as páginas do painel, com as conversas dos revendedores.
   Abre por cima da página (lista → conversa). Usa $, api, esc, toast, num e agoBR do common.js. */
(function () {
  let on = false, open = false, list = [], cur = 0, cust = null, msgs = [], last = 0, seen = 0, busy = false, timer = null;
  const fmt = s => esc(s).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>').replace(/\n/g, '<br>');
  const hm = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const day = t => { const d = new Date(t), y = new Date(Date.now() - 864e5);
    return d.toDateString() === new Date().toDateString() ? 'Hoje' : d.toDateString() === y.toDateString() ? 'Ontem' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long' }); };
  const el = id => document.getElementById(id);

  function mount() {
    if (el('pcFab')) return;
    document.body.insertAdjacentHTML('beforeend', `
      <button type="button" class="chatfab pcfab" id="pcFab" aria-label="Abrir o chat com os revendedores">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2Zm3 6v2h2v-2H7Zm4 0v2h2v-2h-2Zm4 0v2h2v-2h-2Z"/></svg>
        <span>Chat</span><b class="chatcount" id="pcCount" hidden></b></button>
      <section class="chatbox pcbox" id="pcBox" hidden role="dialog" aria-label="Chat com os revendedores">
        <div class="chathd"><button type="button" class="ghost pcback" id="pcBack" hidden aria-label="Voltar às conversas">‹</button>
          <div id="pcHead"><b>Conversas</b><small>Revendedores pelo chat do site</small></div>
          <button type="button" class="ghost" id="pcClose">Fechar</button></div>
        <div class="pcbody" id="pcBody"></div>
      </section>`);
    el('pcFab').onclick = () => openChat();
    el('pcClose').onclick = close;
    el('pcBack').onclick = () => { cur = 0; showList(); };
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && open) close(); });
    // "Abrir chat" nas páginas do painel abre aqui mesmo, sem sair da página
    document.addEventListener('click', e => {
      const a = e.target.closest('a[href^="/painel#chat-"]'); if (!a || !on) return;
      if (location.pathname === '/painel' && typeof window.__painelChatTab === 'function') return; // no painel, a aba Chat cuida
      e.preventDefault(); openChat(+a.getAttribute('href').split('-').pop());
    });
    document.addEventListener('novare:notif', e => { if (e.detail.some(n => n.kind === 'chat')) refresh(); });
    document.addEventListener('novare:chatdel', e => { if (cur === e.detail) { cur = 0; cust = null; msgs = []; if (open) showList(); } loadList(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }
  function badge(n) { const b = el('pcCount'); if (b) { b.textContent = n > 99 ? '99+' : n; b.hidden = !n; } }

  async function loadList() {
    try { const r = await api('/api/admin/chats'); list = r.chats; badge(r.unread); if (open && !cur) renderList(); }
    catch (e) { if (e.status === 401) stop(); }
  }
  function showList() {
    el('pcBack').hidden = true; el('pcHead').innerHTML = '<b>Conversas</b><small>Revendedores pelo chat do site</small>';
    el('pcBody').innerHTML = '<input id="pcQ" class="pcq" placeholder="Buscar conversa" aria-label="Buscar conversa"><div id="pcList" class="pclist"></div>';
    el('pcQ').oninput = renderList; renderList(); loadList(); schedule();
  }
  function renderList() {
    const box = el('pcList'); if (!box) return;
    const q = (el('pcQ')?.value || '').toLowerCase().trim(), l = list.filter(c => !q || (c.name + ' ' + c.whatsapp).toLowerCase().includes(q));
    box.innerHTML = l.length ? l.map(c => `<button type="button" class="acitem${c.unread ? ' unread' : ''}" data-pc="${c.id}"><span><b>${esc(c.name)}</b><small>${c.from_admin ? 'Você: ' : ''}${esc(c.last)}</small></span><span class="acr"><small>${agoBR(c.at)}</small>${c.unread ? `<b class="acn">${c.unread}</b>` : ''}</span></button>`).join('')
      : `<p class="chatempty">${list.length ? 'Nenhuma conversa com essa busca.' : 'Nenhuma mensagem ainda. Quando um revendedor escrever no chat do site, aparece aqui.'}</p>`;
    box.querySelectorAll('[data-pc]').forEach(b => b.onclick = () => openThread(+b.dataset.pc));
  }
  async function openThread(id) {
    cur = id; cust = null; msgs = []; last = 0; seen = 0;
    el('pcBack').hidden = false; el('pcHead').innerHTML = '<b>Carregando…</b>';
    el('pcBody').innerHTML = `<div class="chatlist" id="pcMsgs"></div>
      <form class="chatform" id="pcForm"><button type="button" class="ghost chatclip" id="pcClip" aria-label="Enviar foto ou PDF">📎</button><input type="file" id="pcFile" accept="image/jpeg,image/png,image/webp,application/pdf" hidden>
        <textarea id="pcText" rows="1" maxlength="4000" placeholder="Responder…" aria-label="Mensagem"></textarea><button type="submit" id="pcSend">Enviar</button></form>`;
    const ta = el('pcText'), grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(140, ta.scrollHeight) + 'px'; };
    ta.oninput = grow;
    ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && innerWidth > 700) { e.preventDefault(); el('pcForm').requestSubmit(); } };
    el('pcForm').onsubmit = e => { e.preventDefault(); const t = ta.value.trim(); if (t) send(t).then(ok => { if (ok) { ta.value = ''; grow(); } }); };
    el('pcClip').onclick = () => el('pcFile').click();
    el('pcFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) send('', f); };
    await pull(); schedule(); if (innerWidth > 700) ta.focus();
  }
  async function pull() {
    if (!cur || busy) return; busy = true;
    try {
      const r = await api(`/api/admin/chat?id=${cur}${last ? '&after=' + last : ''}`);
      if (!cust) { cust = r.customer; const w = cust.whatsapp.replace(/\D/g, '');
        el('pcHead').innerHTML = `<b>${esc(cust.name)}</b><small><a href="/painel/cliente?id=${cust.id}">Ver cliente</a>${w.length >= 10 ? ` · <a href="https://wa.me/${w.length <= 11 ? '55' + w : w}" target="_blank" rel="noopener">WhatsApp</a>` : ''} · <button type="button" class="pcdel" id="pcDel">Excluir conversa</button></small>`;
        el('pcDel').onclick = async () => { if (await chatDelete(cust)) { cur = 0; cust = null; msgs = []; showList(); } };
        el('pcText').placeholder = `Responder ${cust.name.split(' ')[0]}…`; }
      const add = r.msgs.filter(m => !msgs.some(x => x.id === m.id)); msgs = msgs.concat(add); last = msgs.length ? msgs[msgs.length - 1].id : 0;
      const ch = r.seen_upto !== seen; seen = r.seen_upto;
      if (add.length || ch || !msgs.length) render(add.length > 0);
      loadList(); // atualiza o número de não lidas
    } catch (e) { if (e.status === 401) stop(); else if (e.status === 404) el('pcHead').innerHTML = '<b>Cliente não encontrado</b>'; }
    finally { busy = false; }
  }
  function render(scroll) {
    const box = el('pcMsgs'); if (!box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80; let h = '', ld = '';
    if (!msgs.length) h = '<p class="chatempty">Nenhuma mensagem ainda. Escreva abaixo: o revendedor vê no chat do site.</p>';
    for (const m of msgs) {
      const d = day(m.at); if (d !== ld) { h += `<div class="chatday"><span>${d}</span></div>`; ld = d; }
      const mine = m.mine_admin, f = m.file, u = f ? '/api/admin/chat/arquivo?f=' + encodeURIComponent(f.id) : '';
      h += `<div class="msg ${mine ? 'me' : 'them'}">${chatCards(m, true)}${f ? (f.kind === 'img' ? `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="${esc(f.name || 'foto')}" loading="lazy"></a>` : `<a class="chatpdf" href="${u}">📎 ${esc(f.name || 'arquivo.pdf')}</a>`) : ''}${m.body ? `<div>${fmt(m.body)}</div>` : ''}<small>${hm(m.at)}${mine ? ` <span class="tick ${m.id <= seen ? 'seen' : ''}">${m.id <= seen ? '✓✓' : '✓'}</span>` : ''}</small></div>`;
    }
    box.innerHTML = h; if (scroll || near) box.scrollTop = box.scrollHeight;
  }
  async function send(text, file) {
    const id = cur; el('pcSend').disabled = true;
    try {
      let body = { id, body: text };
      if (file) {
        if (file.size > 8 * 1024 * 1024) { toast('Arquivo grande demais (até 8 MB)'); return false; }
        const up = await fetch('/api/admin/chat/arquivo?nome=' + encodeURIComponent(file.name), { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
        const u = await up.json(); if (!up.ok) throw new Error(u.error || 'Não foi possível enviar');
        body = { id, file: u.file, file_name: u.name, body: el('pcText').value.trim() }; el('pcText').value = '';
      }
      const m = await api('/api/admin/chat', { method: 'POST', body });
      if (id === cur) { msgs.push(m); last = Math.max(last, m.id); render(true); }
      loadList(); return true;
    } catch (e) { toast(e.message); return false; }
    finally { if (el('pcSend')) el('pcSend').disabled = false; }
  }
  function schedule() { clearInterval(timer); if (on) timer = setInterval(() => { if (document.hidden) return; if (open && cur) pull(); else loadList(); }, open ? 4000 : 20000); }
  function refresh() { if (!on) return; if (open && cur) pull(); else loadList(); }
  async function openChat(id, text) {
    if (!on) return; open = true; el('pcBox').hidden = false; el('pcFab').hidden = true; document.body.classList.add('chatopen');
    if (id) await openThread(id); else if (cur) await openThread(cur); else showList();
    if (text && el('pcText')) { el('pcText').value = text; el('pcText').dispatchEvent(new Event('input')); el('pcText').focus(); }
  }
  function close() { open = false; el('pcBox').hidden = true; el('pcFab').hidden = !on; document.body.classList.remove('chatopen'); schedule(); loadList(); }
  function stop() { on = false; open = false; clearInterval(timer); el('pcFab')?.remove(); el('pcBox')?.remove(); document.body.classList.remove('chatopen'); }

  window.adminChatOpen = openChat;
  window.adminChatInit = () => { if (on) return; mount(); on = true; el('pcFab').hidden = false; loadList(); schedule(); };
  window.adminChatStop = stop;
})();
