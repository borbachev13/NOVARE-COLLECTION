/* Chat do site: o revendedor conversa com a loja sem sair do site (estilo WhatsApp).
   Usa $, api, esc, toast e num do common.js. Na loja: chatInit(logado), openChat({texto, pedido, anexar}),
   chatSendText(texto, pedido). As mensagens novas chegam a cada 4 s com o chat aberto. */
(function () {
  let pushKey = '';
  let on = false, open = false, lastId = 0, seenUpto = 0, msgs = [], order = '', product = null, timer = null, sending = false, myOrders = null;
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
        <div class="chatpush" id="chatPush" hidden></div>
        <div class="chatlist" id="chatList" aria-live="polite"></div>
        <div class="chatref" id="chatRef" hidden></div>
        <div class="chatpick" id="chatPick" hidden></div>
        <form class="chatform" id="chatForm">
          <button type="button" class="ghost chatclip" id="chatClip" aria-label="Enviar foto ou PDF (ex.: comprovante)" title="Enviar foto ou PDF">📎</button>
          <button type="button" class="ghost chatclip" id="chatOrd" aria-label="Mandar um pedido" title="Mandar um pedido">📦</button>
          <input type="file" id="chatFile" accept="image/jpeg,image/png,image/webp,application/pdf" hidden>
          <textarea id="chatText" rows="1" maxlength="4000" placeholder="Mensagem…" aria-label="Mensagem"></textarea>
          <button type="submit" id="chatSend">Enviar</button>
        </form>
      </section>`);
    $('chatFab').onclick = () => openChat();
    $('chatClose').onclick = closeChat;
    $('chatClip').onclick = () => $('chatFile').click();
    $('chatFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) sendFile(f); };
    $('chatOrd').onclick = togglePick;
    // Enviar: com texto, ou só o cartão do pedido/bolsa escolhido
    $('chatForm').onsubmit = e => { e.preventDefault(); const t = $('chatText').value.trim(); if (t || order || product) chatSendText(t, order).then(ok => { if (ok) { $('chatText').value = ''; grow(); } }); };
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
      html += `<div class="msg ${mine ? 'me' : 'them'}${(m.order || m.product) && !m.body && !f ? ' cardonly' : ''}">${chatCards(m, false)}${file}${m.body ? `<div>${chatFmt(m.body)}</div>` : ''}
        <small>${fmtTime(m.at)}${mine ? ` <span class="tick ${m.id <= seenUpto ? 'seen' : ''}" title="${m.id <= seenUpto ? 'Lida pela loja' : 'Enviada'}">${m.id <= seenUpto ? '✓✓' : '✓'}</span>` : ''}</small></div>`;
    }
    list.innerHTML = html;
    if (scroll || nearBottom) list.scrollTop = list.scrollHeight;
  }
  function badge(n) { const b = $('chatCount'); if (!b) return; b.textContent = n > 99 ? '99+' : n; b.hidden = !n; }

  async function poll() {
    if (!on) return;
    try {
      if (!open) { const r = await api('/api/chat?so_contar=1'); pushKey = r.push_key || pushKey; badge(r.unread); appIcon(r.unread); return; }
      const r = await api('/api/chat' + (lastId ? `?after=${lastId}` : '')); pushKey = r.push_key || pushKey; appIcon(0);
      if (r.msgs.length) { if (!lastId) msgs = r.msgs; else msgs = msgs.concat(r.msgs.filter(m => !msgs.some(x => x.id === m.id))); lastId = msgs.length ? msgs[msgs.length - 1].id : lastId; }
      const changed = r.seen_upto !== seenUpto; seenUpto = r.seen_upto || 0;
      if (r.msgs.length || changed || !lastId) render(!lastId || r.msgs.length);
      badge(0);
    } catch (e) { if (e.status === 401) chatInit(false); }
  }
  function schedule() { clearInterval(timer); if (on) timer = setInterval(poll, open ? 4000 : 30000); }

  // O pedido ou a bolsa que vai junto com a próxima mensagem (aparece em cima da caixa de texto).
  function setRef(code, prod) {
    order = String(code || ''); if (prod !== undefined) product = prod; const r = $('chatRef'); if (!r) return;
    const what = order ? `o pedido <b>${esc(num(order))}</b>` : product ? `<b>${esc(product.name)}</b>` : '';
    const img = product && !order && product.img ? `<img src="${esc(thumb(product.img))}" alt="">` : '';
    r.hidden = !what; r.innerHTML = what ? `${img}<span>Sobre ${what}. Escreva sua dúvida ou toque em Enviar.</span> <button type="button" class="nblink" id="chatRefX" aria-label="Tirar">tirar</button>` : '';
    if (what) $('chatRefX').onclick = () => setRef('', null);
  }
  // Lista dos pedidos do revendedor para mandar no chat.
  async function togglePick() {
    const pk = $('chatPick'); if (!pk.hidden) { pk.hidden = true; return; }
    pk.hidden = false; pk.innerHTML = '<p class="small">Carregando seus pedidos…</p>';
    try {
      if (!myOrders) myOrders = (await api('/api/conta')).orders;
      const os = myOrders.slice(0, 30);
      pk.innerHTML = `<div class="payrow"><b>Mandar um pedido</b><button type="button" class="nblink" id="chatPickX">fechar</button></div>` + (os.length
        ? os.map(o => `<button type="button" class="pickord" data-pick="${esc(o.code)}"><span><b>Pedido ${esc(num(o.code))}</b><small>${new Date(o.created_at).toLocaleDateString('pt-BR')} · ${o.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</small></span><span><small>${esc(o.status)}</small><b>${brl(o.total_cents)}</b></span></button>`).join('')
        : '<p class="small">Você ainda não tem pedidos.</p>');
      $('chatPickX').onclick = () => { pk.hidden = true; };
      pk.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { pk.hidden = true; setRef(b.dataset.pick, null); $('chatText').focus(); });
    } catch (e) { pk.innerHTML = '<p class="small">Não foi possível carregar seus pedidos.</p>'; }
  }
  window.openChat = async (opt = {}) => {
    if (!on) return toast('Entre na sua conta para usar o chat');
    open = true; $('chatBox').hidden = false; $('chatFab').hidden = true; document.body.classList.add('chatopen');
    if (opt.product) setRef('', opt.product); else if (opt.order !== undefined) setRef(opt.order, null);
    myOrders = null; $('chatPick').hidden = true;
    if (opt.text !== undefined) { $('chatText').value = opt.text; grow(); }
    if (opt.attach) $('chatFile').click(); // antes de esperar a rede: o iPhone só abre a galeria logo depois do toque
    render(true); pushBanner(); await poll(); schedule();
    if (!opt.attach && innerWidth > 700) $('chatText').focus();
  };
  function closeChat() { open = false; $('chatBox').hidden = true; $('chatFab').hidden = !on; document.body.classList.remove('chatopen'); schedule(); }

  window.chatSendText = async (text, code = '') => {
    if (sending) return false; sending = true; $('chatSend').disabled = true;
    try {
      const m = await api('/api/chat', { method: 'POST', body: { body: text, order_code: code || '', product_id: !code && product ? product.id : 0 } });
      msgs.push(m); lastId = Math.max(lastId, m.id); setRef('', null); render(true); return true;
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
      const m = await api('/api/chat', { method: 'POST', body: { file: u.file, file_name: u.name, body: text, order_code: order, product_id: !order && product ? product.id : 0 } });
      $('chatText').value = ''; grow(); msgs.push(m); lastId = Math.max(lastId, m.id); setRef('', null); render(true); toast('Enviado');
    } catch (e) { toast(e.message); }
  }

  window.chatInit = logged => {
    mount();
    if (logged === on) return;
    on = !!logged; $('chatFab').hidden = !on || open;
    if (!on) { open = false; $('chatBox').hidden = true; msgs = []; lastId = 0; badge(0); clearInterval(timer); return; }
    poll(); schedule();
    if (/[?&]chat=1\b/.test(location.search)) { history.replaceState(null, '', location.pathname); openChat(); } // veio do aviso no celular
  };

  /* ---------- aviso no celular quando a loja responde (Web Push) ---------- */
  const appIcon = n => { try { if ('setAppBadge' in navigator) (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {}); } catch {} };
  async function mySub() { if (!pushOK()) return null; const r = await navigator.serviceWorker.getRegistration('/'); return r && r.scope === location.origin + '/' ? r.pushManager.getSubscription() : null; }
  async function pushState() {
    const sub = await mySub().catch(() => null);
    if (sub) return 'on';
    if (pushOK() && Notification.permission === 'denied') return 'denied';
    if (pushOK()) return 'can';
    if (isIOS() && !isApp()) return 'install';
    return 'none';
  }
  async function enablePush() {
    const perm = await Notification.requestPermission(); // precisa vir direto do toque
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Avisos bloqueados. Libere nos ajustes do celular.' : 'Avisos não autorizados');
    if (!pushKey) pushKey = (await api('/api/chat?so_contar=1')).push_key;
    const reg = await navigator.serviceWorker.register('/loja-sw.js', { scope: '/' }); await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(pushKey) });
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), device: deviceName() } });
  }
  // Convite dentro do chat (some depois de ativar ou de "Agora não").
  async function pushBanner() {
    const b = $('chatPush'); if (!b) return; const st = await pushState();
    if (localStorage.getItem('chatPushOff') === '1' || st === 'on' || st === 'denied' || st === 'none') { b.hidden = true; return; }
    b.hidden = false;
    b.innerHTML = st === 'can'
      ? `<span>🔔 Quer saber na hora quando a loja responder?</span><button type="button" id="chatPushOn">Ativar avisos</button><button type="button" class="nblink" id="chatPushX">Agora não</button>`
      : `<span>🔔 Para receber aviso no iPhone: no Safari, toque em <b>Compartilhar</b> › <b>Adicionar à Tela de Início</b> e abra a loja pelo ícone <b>NOVARE</b>.</span><button type="button" class="nblink" id="chatPushX">Ok</button>`;
    $('chatPushX').onclick = () => { localStorage.setItem('chatPushOff', '1'); b.hidden = true; };
    if ($('chatPushOn')) $('chatPushOn').onclick = async () => { try { await enablePush(); toast('Avisos ligados neste celular'); b.hidden = true; } catch (e) { toast(e.message); } };
  }
  // Quadro em "Minha conta": ligar, testar e desligar.
  window.chatPushBox = async el => {
    if (!el) return; const st = await pushState();
    const msg = { on: '<p class="pushok"><b>Avisos ligados neste celular.</b> Quando a loja responder no chat, chega uma notificação e o ícone mostra quantas mensagens novas.</p><div class="bar"><button type="button" class="ghost" data-cp="test">Mandar um teste</button><button type="button" class="ghost danger" data-cp="off">Desligar</button></div>',
      can: '<p class="small" style="margin:0">Receba uma notificação no celular quando a loja responder no chat.</p><div class="bar"><button type="button" data-cp="on">Ativar avisos</button></div>',
      denied: `<p class="small owe" style="margin:0">Os avisos estão bloqueados neste aparelho. ${isIOS() ? 'No iPhone: Ajustes › Notificações › NOVARE › Permitir.' : 'Libere nas configurações do site (cadeado ao lado do endereço).'}</p>`,
      install: '<p class="small" style="margin:0"><b>No iPhone, primeiro instale a loja:</b> no Safari, toque em <b>Compartilhar</b> › <b>Adicionar à Tela de Início</b>. Depois abra pelo ícone <b>NOVARE</b>, entre na sua conta e toque em Ativar avisos aqui. (Precisa do iOS 16.4 ou mais novo.)</p>',
      none: '<p class="small" style="margin:0">Este navegador não recebe avisos. No celular, use o Chrome (Android) ou instale a loja pelo Safari (iPhone).</p>' }[st];
    el.innerHTML = `<section class="fiadobox"><div class="lbl">Avisos do chat no celular</div>${msg}</section>`;
    el.querySelectorAll('[data-cp]').forEach(btn => btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (btn.dataset.cp === 'on') { await enablePush(); toast('Avisos ligados neste celular'); }
        else if (btn.dataset.cp === 'test') { const s = await mySub(); await api('/api/push/test', { method: 'POST', body: { endpoint: s?.endpoint || '' } }); toast('Teste enviado: deve chegar em instantes'); }
        else { const s = await mySub(); if (s) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: s.endpoint } }); await s.unsubscribe(); } appIcon(0); toast('Avisos desligados'); }
      } catch (e) { toast(e.message); }
      window.chatPushBox(el);
    });
  };
})();
