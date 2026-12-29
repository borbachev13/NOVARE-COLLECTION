/* Chat do site: o revendedor conversa com a loja sem sair do site (estilo WhatsApp).
   Usa $, api, esc, toast e num do common.js. Na loja: chatInit(logado), openChat({texto, pedido, anexar}),
   chatSendText(texto, pedido). As mensagens novas chegam a cada 4 s com o chat aberto. */
(function () {
  let on = false, open = false, lastId = 0, seenUpto = 0, msgs = [], order = '', timer = null, sending = false;
  const fmtTime = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dayLabel = t => { const d = new Date(t), today = new Date(), y = new Date(Date.now() - 864e5);
    return d.toDateString() === today.toDateString() ? 'Hoje' : d.toDateString() === y.toDateString() ? 'Ontem' : d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long' }); };
  // Texto da mensagem: *negrito* como no WhatsApp, quebras de linha e links https.
  window.chatFmt = s => esc(s).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>').replace(/\n/g, '<br>');

  function mount() {
    if (document.getElementById('chatFab')) return;
    document.body.insertAdjacentHTML('beforeend', `
      <button type="button" class="chatfab" id="chatFab" aria-label="Abrir o chat com a loja" hidden>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2Zm3 6v2h2v-2H7Zm4 0v2h2v-2h-2Zm4 0v2h2v-2h-2Z"/></svg>
        <span>Chat</span><b class="chatcount" id="chatCount" hidden></b></button>
      <section class="chatbox" id="chatBox" hidden role="dialog" aria-label="Chat com a loja">
        <div class="chathd"><div><b>Chat com a loja</b><small id="chatSub">Responderemos por aqui</small></div><button type="button" class="ghost" id="chatClose">Fechar</button></div>
        <div class="chatlist" id="chatList" aria-live="polite"></div>
        <div class="chatref" id="chatRef" hidden></div>
        <form class="chatform" id="chatForm">
          <button type="button" class="ghost chatclip" id="chatClip" aria-label="Enviar foto ou PDF (ex.: comprovante)" title="Enviar foto ou PDF">📎</button>
          <input type="file" id="chatFile" accept="image/jpeg,image/png,image/webp,application/pdf" hidden>
          <textarea id="chatText" rows="1" maxlength="4000" placeholder="Escreva uma mensagem…" aria-label="Mensagem"></textarea>
          <button type="submit" id="chatSend">Enviar</button>
        </form>
      </section>`);
    $('chatFab').onclick = () => openChat();
    $('chatClose').onclick = closeChat;
    $('chatClip').onclick = () => $('chatFile').click();
    $('chatFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) sendFile(f); };
    $('chatForm').onsubmit = e => { e.preventDefault(); const t = $('chatText').value.trim(); if (t) chatSendText(t, order).then(ok => { if (ok) { $('chatText').value = ''; grow(); } }); };
    $('chatText').addEventListener('input', grow);
    $('chatText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && innerWidth > 700) { e.preventDefault(); $('chatForm').requestSubmit(); } });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && open) closeChat(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && on) poll(); });
  }
  const grow = () => { const t = $('chatText'); t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight) + 'px'; };

  function render(scroll) {
    const list = $('chatList'); if (!list) return;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    let html = '', lastDay = '';
    if (!msgs.length) html = '<p class="chatempty">Mande sua mensagem aqui: dúvidas, pedido, comprovante do PIX… A loja responde por este chat.</p>';
    for (const m of msgs) {
      const d = dayLabel(m.at); if (d !== lastDay) { html += `<div class="chatday"><span>${d}</span></div>`; lastDay = d; }
      const mine = !m.mine_admin, f = m.file;
      const file = f ? (f.kind === 'img' ? `<a href="/api/chat/arquivo?f=${encodeURIComponent(f.id)}" target="_blank" rel="noopener"><img src="/api/chat/arquivo?f=${encodeURIComponent(f.id)}" alt="${esc(f.name || 'foto')}" loading="lazy"></a>`
        : `<a class="chatpdf" href="/api/chat/arquivo?f=${encodeURIComponent(f.id)}">📎 ${esc(f.name || 'arquivo.pdf')}</a>`) : '';
      html += `<div class="msg ${mine ? 'me' : 'them'}">${m.order_code ? `<a class="chatchip" href="/conta">Pedido ${esc(num(m.order_code))}</a>` : ''}${file}${m.body ? `<div>${chatFmt(m.body)}</div>` : ''}
        <small>${fmtTime(m.at)}${mine ? ` <span class="tick ${m.id <= seenUpto ? 'seen' : ''}" title="${m.id <= seenUpto ? 'Lida pela loja' : 'Enviada'}">${m.id <= seenUpto ? '✓✓' : '✓'}</span>` : ''}</small></div>`;
    }
    list.innerHTML = html;
    if (scroll || nearBottom) list.scrollTop = list.scrollHeight;
  }
  function badge(n) { const b = $('chatCount'); if (!b) return; b.textContent = n > 99 ? '99+' : n; b.hidden = !n; }

  async function poll() {
    if (!on) return;
    try {
      if (!open) { const r = await api('/api/chat?so_contar=1'); badge(r.unread); return; }
      const r = await api('/api/chat' + (lastId ? `?after=${lastId}` : ''));
      if (r.msgs.length) { if (!lastId) msgs = r.msgs; else msgs = msgs.concat(r.msgs.filter(m => !msgs.some(x => x.id === m.id))); lastId = msgs.length ? msgs[msgs.length - 1].id : lastId; }
      const changed = r.seen_upto !== seenUpto; seenUpto = r.seen_upto || 0;
      if (r.msgs.length || changed || !lastId) render(!lastId || r.msgs.length);
      badge(0);
    } catch (e) { if (e.status === 401) chatInit(false); }
  }
  function schedule() { clearInterval(timer); if (on) timer = setInterval(poll, open ? 4000 : 30000); }

  function setRef(code) {
    order = String(code || ''); const r = $('chatRef'); if (!r) return;
    r.hidden = !order; r.innerHTML = order ? `Sobre o pedido <b>${esc(num(order))}</b> <button type="button" class="nblink" id="chatRefX" aria-label="Tirar o pedido">tirar</button>` : '';
    if (order) $('chatRefX').onclick = () => setRef('');
  }
  window.openChat = async (opt = {}) => {
    if (!on) return toast('Entre na sua conta para usar o chat');
    open = true; $('chatBox').hidden = false; $('chatFab').hidden = true; document.body.classList.add('chatopen');
    if (opt.order !== undefined) setRef(opt.order);
    if (opt.text !== undefined) { $('chatText').value = opt.text; grow(); }
    if (opt.attach) $('chatFile').click(); // antes de esperar a rede: o iPhone só abre a galeria logo depois do toque
    render(true); await poll(); schedule();
    if (!opt.attach && innerWidth > 700) $('chatText').focus();
  };
  function closeChat() { open = false; $('chatBox').hidden = true; $('chatFab').hidden = !on; document.body.classList.remove('chatopen'); schedule(); }

  window.chatSendText = async (text, code = '') => {
    if (sending) return false; sending = true; $('chatSend').disabled = true;
    try {
      const m = await api('/api/chat', { method: 'POST', body: { body: text, order_code: code || '' } });
      msgs.push(m); lastId = Math.max(lastId, m.id); setRef(''); render(true); return true;
    } catch (e) { toast(e.message); return false; }
    finally { sending = false; $('chatSend').disabled = false; }
  };
  async function sendFile(f) {
    if (f.size > 8 * 1024 * 1024) return toast('Arquivo grande demais (até 8 MB)');
    toast('Enviando…');
    try {
      const up = await fetch('/api/chat/arquivo?nome=' + encodeURIComponent(f.name), { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' } });
      const u = await up.json(); if (!up.ok) throw new Error(u.error || 'Não foi possível enviar');
      const text = $('chatText').value.trim();
      const m = await api('/api/chat', { method: 'POST', body: { file: u.file, file_name: u.name, body: text, order_code: order } });
      $('chatText').value = ''; grow(); msgs.push(m); lastId = Math.max(lastId, m.id); setRef(''); render(true); toast('Enviado');
    } catch (e) { toast(e.message); }
  }

  window.chatInit = logged => {
    mount();
    if (logged === on) return;
    on = !!logged; $('chatFab').hidden = !on || open;
    if (!on) { open = false; $('chatBox').hidden = true; msgs = []; lastId = 0; badge(0); clearInterval(timer); return; }
    poll(); schedule();
  };
})();
