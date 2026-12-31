// Loja de drop de bolsas: servidor próprio, sem dependências externas.
// Requer Node 22.13+ (usa o SQLite embutido do Node).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const webpush = require('./webpush.js');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
// No Railway, o volume anexado ao serviço é usado automaticamente, seja qual for o caminho dele.
const RAILWAY_VOLUME = process.env.RAILWAY_VOLUME_MOUNT_PATH || '';
const ON_RAILWAY = !!(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_ENVIRONMENT_NAME);
const DATA_DIR = RAILWAY_VOLUME || process.env.DATA_DIR || path.join(__dirname, 'data');
const STORAGE_OK = !ON_RAILWAY || !!RAILWAY_VOLUME;
const UPLOADS = path.join(DATA_DIR, 'uploads');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECURE_COOKIE = process.env.SECURE_COOKIE === '1';
// Domínio próprio: com CANONICAL_HOST=www.seudominio.com.br, quem abrir outro endereço
// (por exemplo o do Railway) é levado para ele.
const CANONICAL_HOST = (process.env.CANONICAL_HOST || '').trim().toLowerCase();
// Clientes criados no painel sem e-mail recebem um e-mail interno, que nunca aparece.
const NO_EMAIL = '@sem-email.novare';
// E-mail (só para o link de nova senha), pelo Resend. Sem RESEND_API_KEY, nada é enviado e o pedido
// vai para o painel, como antes. MAIL_FROM ex.: NOVARE COLLECTION <nao-responda@novarecollection.com.br>
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const RESEND_API_URL = process.env.RESEND_API_URL || 'https://api.resend.com/emails';
const MAIL_FROM = process.env.MAIL_FROM || '';
const MAIL_ON = !!(RESEND_API_KEY && MAIL_FROM);
const PUBLIC = path.join(__dirname, 'public');
// Backup automático: toda noite (3h, Brasília) manda uma cópia do banco para o painel NOVARE (outro serviço do Railway,
// com outro volume). PAINEL_URL = endereço do painel; PAINEL_TOKEN = a mesma senha longa colocada como SITE_TOKEN no painel.
const PAINEL_URL = (process.env.PAINEL_URL || '').trim().replace(/\/+$/, '');
const PAINEL_TOKEN = process.env.PAINEL_TOKEN || '';
const BACKUP_ON = !!(PAINEL_URL && PAINEL_TOKEN);
// A loja só trabalha com retirada (não envia).
// Retirada: ... Pronto para retirada → Retirado. Envio com etiqueta do cliente: ... Pago → Enviado.
const STATUS = ['Aguardando pagamento', 'Pago', 'Pronto para retirada', 'Retirado', 'Enviado', 'Cancelado'];
const LABELS = path.join(DATA_DIR, 'etiquetas'); // PDFs de etiqueta enviados pelos clientes
const CHATF = path.join(DATA_DIR, 'chat'); // fotos e PDFs mandados no chat (ex.: comprovante do PIX)
const PICKUP = 'Retirada no local';
// Fotos em /img/<id>.<ext> (miniatura em /img/<id>-t.jpg); vídeos em /vid/<id>.<ext>. Tudo na pasta uploads do volume.
const MEDIA_RE = /^\/(img\/[a-f0-9]{32}\.(jpg|png|webp)|vid\/[a-f0-9]{32}\.(mp4|webm|mov))$/;
const THUMB_RE = /^\/img\/([a-f0-9]{32})-t\.jpg$/;
const MAX_PHOTOS = 8, MAX_VIDEOS = 2;
const PHOTO_LIMIT = 8 * 1024 * 1024, VIDEO_LIMIT = 60 * 1024 * 1024, THUMB_LIMIT = 1024 * 1024;

if (!ADMIN_PASSWORD) {
  console.error('Defina a senha do painel: ADMIN_PASSWORD=suasenha node server.js');
  process.exit(1);
}
fs.mkdirSync(UPLOADS, { recursive: true });
fs.mkdirSync(LABELS, { recursive: true });
fs.mkdirSync(CHATF, { recursive: true });

/* ---------- backup: restauração pendente ----------
   O painel deixa o backup enviado em .restore/ e reinicia o servidor. Aqui, antes de abrir o banco,
   o banco atual vai para backups/antes-da-restauracao-<data>/ e o do backup entra no lugar. */
const BACKUPS = path.join(DATA_DIR, 'backups'), RESTORE = path.join(DATA_DIR, '.restore');
fs.mkdirSync(BACKUPS, { recursive: true });
if (fs.existsSync(path.join(RESTORE, 'loja.db'))) {
  const keep = path.join(BACKUPS, `antes-da-restauracao-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`);
  fs.mkdirSync(keep, { recursive: true });
  for (const f of ['loja.db', 'loja.db-wal', 'loja.db-shm']) if (fs.existsSync(path.join(DATA_DIR, f))) fs.renameSync(path.join(DATA_DIR, f), path.join(keep, f));
  fs.renameSync(path.join(RESTORE, 'loja.db'), path.join(DATA_DIR, 'loja.db'));
  for (const [sub, dest] of [['uploads', UPLOADS], ['etiquetas', LABELS], ['chat', CHATF]]) {
    const from = path.join(RESTORE, sub);
    if (fs.existsSync(from)) for (const f of fs.readdirSync(from)) fs.copyFileSync(path.join(from, f), path.join(dest, f));
  }
  fs.rmSync(RESTORE, { recursive: true, force: true });
  console.log(`Backup restaurado. O banco anterior ficou em ${keep}`);
}

/* ---------- banco ---------- */
const db = new DatabaseSync(path.join(DATA_DIR, 'loja.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL,
  color TEXT NOT NULL, price_cents INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS stock(
  product_id INTEGER NOT NULL REFERENCES products(id), size TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 0, sold INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(product_id, size));
CREATE TABLE IF NOT EXISTS categories(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, position INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS customers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, whatsapp TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT NOT NULL,
  cep TEXT NOT NULL DEFAULT '', street TEXT NOT NULL DEFAULT '', number TEXT NOT NULL DEFAULT '',
  complement TEXT NOT NULL DEFAULT '', district TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
  uf TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders(
  code TEXT PRIMARY KEY, created_at INTEGER NOT NULL, name TEXT NOT NULL, whatsapp TEXT NOT NULL,
  email TEXT, cep TEXT NOT NULL, address TEXT NOT NULL, pay TEXT NOT NULL,
  ship_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS coupons(
  code TEXT PRIMARY KEY, kind TEXT NOT NULL, value INTEGER NOT NULL, min_cents INTEGER NOT NULL DEFAULT 0,
  max_uses INTEGER NOT NULL DEFAULT 0, once INTEGER NOT NULL DEFAULT 0, expires TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS labels(
  id TEXT PRIMARY KEY, customer_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, order_code TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_code TEXT NOT NULL, amount_cents INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS order_items(
  order_code TEXT NOT NULL REFERENCES orders(code), product_id INTEGER NOT NULL,
  name TEXT NOT NULL, size TEXT NOT NULL, qty INTEGER NOT NULL, price_cents INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_msgs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, from_admin INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL DEFAULT '',
  file TEXT NOT NULL DEFAULT '', file_name TEXT NOT NULL DEFAULT '', order_code TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
  seen_admin INTEGER NOT NULL DEFAULT 0, seen_customer INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS chat_by_customer ON chat_msgs(customer_id, id);
CREATE TABLE IF NOT EXISTS push_subs(
  endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, device TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', read INTEGER NOT NULL DEFAULT 0);
`);
// Colunas novas: bancos criados antes delas ganham as colunas sem perder nada.
{
  const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  const add = (t, col, def) => { if (cols(t).includes(col)) return false; db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); return true; };
  add('products', 'description', "TEXT NOT NULL DEFAULT ''");
  add('products', 'images', "TEXT NOT NULL DEFAULT '[]'");
  add('products', 'cost_cents', 'INTEGER NOT NULL DEFAULT 0');
  add('products', 'category_id', 'INTEGER');
  add('products', 'new_at', 'INTEGER NOT NULL DEFAULT 0');       // quando entrou na loja (etiqueta "Novo" por 30 dias)
  add('products', 'announced_at', 'INTEGER NOT NULL DEFAULT 0'); // quando a loja avisou os revendedores
  add('stock', 'unlimited', 'INTEGER NOT NULL DEFAULT 0');   // estoque ilimitado por variação
  add('stock', 'image', "TEXT NOT NULL DEFAULT ''");          // foto da variação
  add('stock', 'sku', "TEXT NOT NULL DEFAULT ''");            // SKU da variação (só no painel)
  add('order_items', 'sku', "TEXT NOT NULL DEFAULT ''");      // SKU no momento da venda
  add('order_items', 'cost_cents', 'INTEGER NOT NULL DEFAULT 0'); // custo no momento da venda
  add('orders', 'customer_id', 'INTEGER');
  add('orders', 'tracking', "TEXT NOT NULL DEFAULT ''");      // código de rastreio (pedidos antigos)
  add('orders', 'origin', "TEXT NOT NULL DEFAULT 'site'");    // 'site' ou 'painel' (venda manual)
  add('orders', 'coupon', "TEXT NOT NULL DEFAULT ''");        // cupom usado
  add('orders', 'discount_cents', 'INTEGER NOT NULL DEFAULT 0'); // desconto do cupom (total já descontado)
  add('customers', 'fiado', 'INTEGER NOT NULL DEFAULT 0');   // cliente liberado para comprar fiado
  add('customers', 'free_label', 'INTEGER NOT NULL DEFAULT 0'); // cliente que não paga a taxa do envio com etiqueta
  add('push_subs', 'last_at', 'INTEGER NOT NULL DEFAULT 0');     // último envio para o aparelho
  add('chat_msgs', 'product_id', 'INTEGER NOT NULL DEFAULT 0');
  add('push_subs', 'customer_id', 'INTEGER NOT NULL DEFAULT 0');  // 0 = aparelho da loja; senão, do revendedor  // bolsa mandada no chat ("Perguntar no chat")
  add('push_subs', 'last_status', "TEXT NOT NULL DEFAULT ''");   // resposta do serviço de push (ex.: 201, 403 BadJwtToken)
  add('customers', 'cycle', "TEXT NOT NULL DEFAULT 'semanal'"); // fechamento do fiado: semanal ou mensal
  add('customers', 'reset_at', 'INTEGER NOT NULL DEFAULT 0'); // quando pediu "esqueci minha senha" (0 = sem pedido)
  add('customers', 'reset_hash', "TEXT NOT NULL DEFAULT ''");  // link de nova senha: só o hash do código fica guardado
  add('customers', 'reset_exp', 'INTEGER NOT NULL DEFAULT 0');  // validade do link
  // Pagamento separado da retirada (um fiado pode ser retirado antes de pago).
  if (add('orders', 'paid', 'INTEGER NOT NULL DEFAULT 0'))
    db.exec("UPDATE orders SET paid=1 WHERE status IN ('Pago','Pronto para retirada','Retirado','Enviado','Entregue')");
  // Códigos antigos (NVR-XXXXX) viram números, na ordem em que os pedidos foram feitos.
  // As chaves entre pedido e itens só são conferidas no fim (defer_foreign_keys). Se algo falhar,
  // nada muda e o servidor sobe mesmo assim.
  if (db.prepare("SELECT 1 FROM orders WHERE code GLOB '*[^0-9]*' LIMIT 1").get()) {
    try {
      db.exec('BEGIN; PRAGMA defer_foreign_keys=ON;');
      db.prepare('SELECT code FROM orders ORDER BY created_at, rowid').all().forEach((o, i) => {
        db.prepare('UPDATE orders SET code=? WHERE code=?').run(`tmp-${i + 1}`, o.code);
        db.prepare('UPDATE order_items SET order_code=? WHERE order_code=?').run(`tmp-${i + 1}`, o.code);
      });
      db.exec("UPDATE orders SET code=substr(code,5) WHERE code LIKE 'tmp-%'");
      db.exec("UPDATE order_items SET order_code=substr(order_code,5) WHERE order_code LIKE 'tmp-%'");
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} console.error('Renumeração dos pedidos não feita:', e.message); }
  }
  // Status antigos de envio viram os de retirada, uma única vez (o 'Enviado' voltou a existir com as etiquetas).
  if (add('orders', 'delivery', "TEXT NOT NULL DEFAULT 'retirada'")) { // 'retirada' ou 'etiqueta'
    db.exec("UPDATE orders SET status='Pronto para retirada' WHERE status='Enviado'");
    db.exec("UPDATE orders SET status='Retirado' WHERE status='Entregue'");
  }
  add('orders', 'label_id', "TEXT NOT NULL DEFAULT ''");
  add('orders', 'label_printed_at', 'INTEGER NOT NULL DEFAULT 0'); // quando a etiqueta foi baixada/impressa pela 1ª vez
  add('orders', 'charge_now', "TEXT NOT NULL DEFAULT ''");       // "Cobrar agora": dia em que a loja antecipou a cobrança
}

const DEFAULT_CFG = { backup_email: '', last_backup_mail: '', backup_mail_status: '', last_snapshot: '', name: 'NOVARE COLLECTION', drop: 'Drop Verão 26', date: '', pix: '', whatsapp: '', pickup: '', label_fee: '50', ship_cutoff: '13:15', pix_name: '', pix_city: '', charge_since: '', last_charge_run: '' }; // label_fee: taxa por bolsa do envio com etiqueta, em centavos
for (const [k, v] of Object.entries(DEFAULT_CFG)) db.prepare('INSERT OR IGNORE INTO config(k,v) VALUES(?,?)').run(k, v);
// Uma vez só: a loja trabalha com estoque ilimitado (drop), então todas as variações passam a ilimitado.
// O número antigo fica guardado: se desmarcar "Ilimitado" no produto, ele volta.
if (!db.prepare("SELECT 1 FROM config WHERE k='mig_ilimitado'").get()) {
  const n = db.prepare('UPDATE stock SET unlimited=1 WHERE unlimited=0').run().changes;
  db.prepare("INSERT INTO config(k,v) VALUES('mig_ilimitado',?)").run(String(Date.now()));
  if (n) console.log(`Estoque: ${n} variações passaram a ilimitado.`);
}
// Chaves dos avisos no celular (Web Push): criadas uma vez, guardadas no banco.
const VAPID = (() => {
  const g = k => db.prepare('SELECT v FROM config WHERE k=?').get(k)?.v;
  if (g('vapid_pub') && g('vapid_priv')) return { publicKey: g('vapid_pub'), privateKey: g('vapid_priv') };
  const v = webpush.newVapidKeys();
  db.prepare('INSERT OR REPLACE INTO config(k,v) VALUES(?,?)').run('vapid_pub', v.publicKey);
  db.prepare('INSERT OR REPLACE INTO config(k,v) VALUES(?,?)').run('vapid_priv', v.privateKey);
  return v;
})();
// Começo da cobrança semanal: fiado anterior a isto entra só na primeira cobrança depois (ninguém é bloqueado de surpresa).
db.prepare("UPDATE config SET v=? WHERE k='charge_since' AND v=''").run(String(Date.now()));
const pixCode = require('./public/pix.js');

// Produtos de exemplo só na primeira execução (banco vazio). Edite ou exclua pelo painel.
if (db.prepare('SELECT COUNT(*) n FROM products').get().n === 0) {
  const seed = [
    ['Bolsa Tote Couro', 38990, 'Tote ampla com alças reforçadas, cabe notebook de 14". Forro interno com bolso de zíper.', { Caramelo: 6, Preto: 8 }],
    ['Transversal Mini', 22990, 'Compacta, com alça regulável e fecho magnético. Cabe celular, carteira e chaves.', { Único: 12 }],
    ['Mochila Urbana', 34990, 'Mochila com bolso frontal, compartimento acolchoado e alças ajustáveis.', { Único: 7 }],
    ['Clutch Noite', 17990, 'Clutch de mão com alça de corrente removível.', { Único: 10 }],
  ];
  seed.forEach(([name, price, desc, st], i) => {
    const { lastInsertRowid: id } = db.prepare("INSERT INTO products(name,type,color,price_cents,position,description) VALUES(?,'tote','#888888',?,?,?)").run(name, price, i, desc);
    for (const [s, q] of Object.entries(st)) db.prepare('INSERT INTO stock(product_id,size,qty) VALUES(?,?,?)').run(id, s, q);
  });
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const getCfg = () => Object.fromEntries(db.prepare('SELECT k,v FROM config').all().map(r => [r.k, r.v]));
const parseImgs = s => { try { const a = JSON.parse(s); return Array.isArray(a) ? a.filter(x => MEDIA_RE.test(x)) : []; } catch { return []; } };
// withPrice: só clientes com conta (e o painel) recebem o preço. withCost: só o painel.
function getProducts({ all = false, withPrice = false, withCost = false } = {}) {
  const ps = db.prepare(`SELECT * FROM products ${all ? '' : 'WHERE active=1'} ORDER BY position, id`).all();
  const st = db.prepare('SELECT * FROM stock WHERE product_id=? ORDER BY rowid');
  return ps.map(p => {
    const images = parseImgs(p.images);
    return {
      id: p.id, name: p.name, category_id: p.category_id ?? null, active: !!p.active, description: p.description, images,
      new_at: p.new_at || 0, novo: !!p.new_at && Date.now() - p.new_at < NEW_DAYS * 864e5, ...(all ? { announced_at: p.announced_at || 0 } : {}),
      price_cents: withPrice ? p.price_cents : null,
      ...(withCost ? { cost_cents: p.cost_cents } : {}),
      stock: st.all(p.id).map(s => ({ size: s.size, qty: s.unlimited ? 0 : s.qty, sold: s.sold, unlimited: !!s.unlimited, image: images.includes(s.image) ? s.image : '', ...(withPrice ? { sku: s.sku } : {}) })),
    };
  });
}
const itemsOf = db.prepare('SELECT product_id,name,size,sku,qty,price_cents,cost_cents FROM order_items WHERE order_code=?');
// Pagamentos (inteiros ou parciais) de cada pedido. Um pedido marcado como pago sem lançamentos
// (pedidos antigos) conta como pago por inteiro.
const paysOf = db.prepare('SELECT id,amount_cents,created_at FROM payments WHERE order_code=? ORDER BY created_at, id');
const paidSum = code => db.prepare('SELECT COALESCE(SUM(amount_cents),0) s FROM payments WHERE order_code=?').get(code).s;
/* Prazo de postagem (envio com etiqueta): pedidos até o horário de corte (Configurações, padrão 13:15)
   saem no mesmo dia; depois, no próximo dia útil. Só segunda a sexta. Sempre no horário de Brasília. */
const BR_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' });
function brParts(ts) {
  const p = Object.fromEntries(BR_FMT.formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, min: +p.hour * 60 + +p.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
const ymd = dt => dt.toISOString().slice(0, 10);
const brToday = () => { const p = brParts(Date.now()); return ymd(new Date(Date.UTC(p.y, p.m - 1, p.d))); };
function shipDateFor(ts, cutoff = getCfg().ship_cutoff || '13:15') {
  const p = brParts(ts), [h, mi] = String(cutoff).split(':').map(Number);
  const day = new Date(Date.UTC(p.y, p.m - 1, p.d));
  let ok = p.wd >= 1 && p.wd <= 5 && p.min <= h * 60 + mi;
  while (!ok) { day.setUTCDate(day.getUTCDate() + 1); const w = day.getUTCDay(); ok = w >= 1 && w <= 5; }
  return ymd(day);
}

/* Cobrança do fiado. Semanal: semana de sábado a sexta; cobrança na quarta seguinte às 8h (Brasília).
   Mensal: o mês fecha no último dia; cobrança na primeira quarta depois, às 8h. Nos dois, vence 5 dias
   depois (segunda). Quem tem fiado vencido e não pago fica com o fiado bloqueado até pagar. */
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return ymd(x); };
const dayOf = ts => { const p = brParts(ts); return ymd(new Date(Date.UTC(p.y, p.m - 1, p.d))); };
const CHARGE_MIN = 8 * 60; // 8h
const NEW_DAYS = 30; // bolsa nova fica com a etiqueta "Novo" por 30 dias
let cycleOf = null;
function fiadoInfo(o) {
  if (o.pay !== 'Fiado' || o.status === 'Cancelado') return null;
  const since = +getCfg().charge_since || 0, base = dayOf(Math.max(o.created_at, since));
  const cycle = o.customer_id ? (cycleOf ||= db.prepare('SELECT cycle FROM customers WHERE id=?')).get(o.customer_id)?.cycle || 'semanal' : 'semanal';
  let week_start, week_end, charge;
  if (cycle === 'mensal') {
    const [y, m] = base.split('-').map(Number);
    week_start = base.slice(0, 8) + '01'; week_end = ymd(new Date(Date.UTC(y, m, 0))); // último dia do mês
    charge = addDays(week_end, (3 - new Date(week_end + 'T00:00:00Z').getUTCDay() + 7) % 7 || 7); // primeira quarta depois
  } else {
    const wd = new Date(base + 'T00:00:00Z').getUTCDay(); week_end = addDays(base, (5 - wd + 7) % 7); // sexta
    week_start = addDays(week_end, -6); charge = addDays(week_end, 5);
  }
  const today = brToday(), now = brParts(Date.now()).min;
  // Cobrança antecipada pela loja ("Cobrar agora"): conta como cobrado naquele dia e vence 5 dias depois.
  const early = o.charge_now && o.charge_now < charge ? o.charge_now : '';
  if (early) charge = early;
  const due = addDays(charge, 5);
  return { cycle, week_start, week_end, charge, due, early: !!early, charged: early ? today >= charge : today > charge || (today === charge && now >= CHARGE_MIN), overdue: today > due };
}
// Situação do fiado de um cliente: o que já foi cobrado, o que venceu e se está bloqueado.
function fiadoState(customerId) {
  const os = getOrders("WHERE customer_id=? AND pay='Fiado' AND status<>'Cancelado'", customerId).filter(o => o.due_cents > 0);
  const sum = f => os.filter(f).reduce((a, o) => a + o.due_cents, 0);
  const overdue = os.filter(o => o.fiado?.overdue);
  return { open_cents: sum(() => true), charged_cents: sum(o => o.fiado?.charged), overdue_cents: sum(o => o.fiado?.overdue),
    overdue_since: overdue.map(o => o.fiado.due).sort()[0] || '', orders: os };
}

function withPay(o) {
  const payments = paysOf.all(o.code), sum = payments.reduce((a, p) => a + p.amount_cents, 0);
  const paid_cents = o.paid ? o.total_cents : Math.min(o.total_cents, sum);
  return { ...o, payments, paid_cents, due_cents: o.status === 'Cancelado' ? 0 : o.total_cents - paid_cents, ship_by: o.delivery === 'etiqueta' ? shipDateFor(o.created_at) : '', fiado: fiadoInfo(o) };
}
function getOrders(where = '', ...args) {
  return db.prepare(`SELECT * FROM orders ${where} ORDER BY created_at DESC`).all(...args).map(o => withPay({ ...o, items: itemsOf.all(o.code) }));
}
// Lança um pagamento num pedido (até o que falta) e marca como pago quando completa. Devolve o valor usado.
function addPayment(o, amount) {
  const due = o.paid ? 0 : o.total_cents - paidSum(o.code);
  const use = Math.max(0, Math.min(amount, due));
  if (use > 0) db.prepare('INSERT INTO payments(order_code,amount_cents,created_at) VALUES(?,?,?)').run(o.code, use, Date.now());
  if (use >= due && due > 0) db.prepare('UPDATE orders SET paid=1 WHERE code=?').run(o.code);
  return use;
}
function clearPayments(code) { db.prepare('DELETE FROM payments WHERE order_code=?').run(code); db.prepare('UPDATE orders SET paid=0 WHERE code=?').run(code); }
const cents = v => { const n = Math.round(+v); if (!(n > 0)) bad('Informe um valor maior que zero'); return n; };
const getCategories = () => db.prepare('SELECT id,name FROM categories ORDER BY position, id').all();
const dropOpen = cfg => !cfg.date || new Date(cfg.date) <= new Date();
const thumbOf = u => u.startsWith('/img/') ? u.replace(/\.(jpg|png|webp)$/, '-t.jpg') : '';

// Apaga fotos e vídeos que nenhum produto usa mais (com mais de 1 hora, para não pegar envios em andamento).
// Etiquetas anexadas que não viraram pedido em 1 dia são apagadas.
function cleanLabels() {
  try {
    for (const l of db.prepare("SELECT id FROM labels WHERE order_code='' AND created_at<?").all(Date.now() - 864e5)) {
      fs.rmSync(path.join(LABELS, `${l.id}.pdf`), { force: true });
      db.prepare('DELETE FROM labels WHERE id=?').run(l.id);
    }
  } catch (e) { console.error('Limpeza de etiquetas:', e.message); }
}
function cleanUploads() {
  try {
    const used = new Set();
    for (const r of db.prepare('SELECT images FROM products').all())
      for (const u of parseImgs(r.images)) { used.add(u.slice(5)); if (thumbOf(u)) used.add(thumbOf(u).slice(5)); }
    for (const f of fs.readdirSync(UPLOADS)) {
      const full = path.join(UPLOADS, f);
      if (!used.has(f) && Date.now() - fs.statSync(full).mtimeMs > 3600e3) fs.unlinkSync(full);
    }
  } catch (e) { console.error('Limpeza de arquivos:', e.message); }
}

/* ---------- sessões: painel e clientes ---------- */
const SECRET = (() => {
  const f = path.join(DATA_DIR, '.secret');
  try { return fs.readFileSync(f, 'utf8'); } catch { const s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, s, { mode: 0o600 }); return s; }
})();
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
const sameSig = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const cookie = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || ''); return m ? decodeURIComponent(m[1]) : ''; };
const setCookie = (res, name, val, maxAge, sameSite) =>
  res.setHeader('Set-Cookie', `${name}=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`);

function isAdmin(req) {
  const [exp, sig] = cookie(req, 'adm').split('.');
  return !!exp && !!sig && +exp > Date.now() && sameSig(sig, sign(`adm.${exp}`));
}
const passOk = p => sameSig(crypto.createHash('sha256').update(String(p)).digest('hex'), crypto.createHash('sha256').update(ADMIN_PASSWORD).digest('hex'));

function hashPass(p) { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${crypto.scryptSync(String(p), salt, 64).toString('hex')}`; }
function checkPass(p, stored) { const [salt, h] = String(stored).split(':'); return !!h && sameSig(crypto.scryptSync(String(p), salt, 64).toString('hex'), h); }
// O fim do hash da senha entra na assinatura: trocar a senha encerra as sessões antigas.
const cliSig = (c, exp) => sign(`cli.${c.id}.${exp}.${c.pass.slice(-16)}`);
function loginCustomer(res, c) { const exp = Date.now() + 60 * 864e5; setCookie(res, 'cli', `${c.id}.${exp}.${cliSig(c, exp)}`, 60 * 86400, 'Lax'); }
function getCustomer(req) {
  const [id, exp, sig] = cookie(req, 'cli').split('.');
  if (!id || !exp || !sig || +exp < Date.now()) return null;
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(+id);
  return c && sameSig(sig, cliSig(c, exp)) ? c : null;
}
const publicCustomer = c => { const { pass, ...rest } = c; return { ...rest, email: String(c.email).endsWith('@sem-email.novare') ? '' : c.email }; };

// Limite de tentativas de senha por IP (painel e clientes).
const tries = new Map();
// IP do visitante: atrás do Railway, o último endereço de X-Forwarded-For é o que o próprio Railway anotou
// (o cliente não consegue forjar esse). Sem ele, cada pessoa contaria como o mesmo IP do Railway.
const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress;
function guardTries(req, key) {
  const k = `${key}:${clientIp(req)}`, t = tries.get(k) || { n: 0, at: 0 };
  if (t.n >= 8 && Date.now() - t.at < 15 * 60e3) throw new HttpError(429, 'Muitas tentativas. Espere 15 minutos.');
  return { fail: () => tries.set(k, { n: t.n + 1, at: Date.now() }), ok: () => tries.delete(k) };
}

/* ---------- http ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
const gzipOk = req => /\bgzip\b/.test(req.headers['accept-encoding'] || '');
function send(res, code, body, extra = {}) {
  const json = typeof body !== 'string';
  let data = Buffer.from(json ? JSON.stringify(body) : body);
  const head = { ...HEADERS, 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding, Cookie', ...extra };
  if (data.length > 1024 && res.req && gzipOk(res.req)) { data = zlib.gzipSync(data); head['Content-Encoding'] = 'gzip'; }
  res.writeHead(code, head);
  res.end(data);
}
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = msg => { throw new HttpError(400, msg); };
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Arquivo ou requisição grande demais')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Use JSON');
  const b = await readBody(req, 64e3);
  try { return b.length ? JSON.parse(b) : {}; } catch { throw new HttpError(400, 'JSON inválido'); }
}
const str = (v, max, req = true, label = '') => { const s = String(v ?? '').trim(); if (req && !s) bad(label ? `Preencha: ${label}` : 'Preencha todos os campos obrigatórios'); return s.slice(0, max); };
// Pedidos numerados em sequência (1, 2, 3…): o próximo é o maior número existente + 1.
// Se todos os pedidos forem excluídos, a numeração recomeça do 1.
const newCode = () => String(db.prepare('SELECT COALESCE(MAX(CAST(code AS INTEGER)),0)+1 n FROM orders').get().n);
function changeStock(code, dir) { // dir -1 devolve, +1 retira
  for (const i of db.prepare('SELECT * FROM order_items WHERE order_code=?').all(code))
    db.prepare('UPDATE stock SET qty=CASE WHEN unlimited THEN qty ELSE MAX(0,qty-?) END, sold=MAX(0,sold+?) WHERE product_id=? AND size=?').run(dir * i.qty, dir * i.qty, i.product_id, i.size);
}
// WhatsApp comparado só pelos números, sem o 55 do Brasil.
const phoneKey = w => { let d = String(w || '').replace(/\D/g, ''); if (d.length > 11 && d.startsWith('55')) d = d.slice(2); return d; };
const byPhone = w => { const k = phoneKey(w); return k.length >= 10 ? db.prepare('SELECT * FROM customers').all().find(c => phoneKey(c.whatsapp) === k) : null; };
const noEmail = c => String(c.email).endsWith(NO_EMAIL);

/* ---------- cupons ---------- */
const normCoupon = v => String(v || '').trim().toUpperCase().replace(/\s+/g, '');
const couponUses = code => db.prepare("SELECT COUNT(*) n FROM orders WHERE coupon=? AND status<>'Cancelado'").get(code).n;
// Confere o cupom para um cliente e um subtotal; devolve o desconto em centavos ou recusa com o motivo.
function evalCoupon(raw, customerId, subtotal) {
  const code = normCoupon(raw);
  const k = db.prepare('SELECT * FROM coupons WHERE code=?').get(code);
  if (!k || !k.active) bad('Cupom inválido ou encerrado');
  if (k.expires && new Date(k.expires) < new Date()) bad('Esse cupom já expirou');
  if (k.max_uses && couponUses(code) >= k.max_uses) bad('Esse cupom já atingiu o limite de usos');
  if (k.once && db.prepare("SELECT 1 FROM orders WHERE coupon=? AND customer_id=? AND status<>'Cancelado'").get(code, customerId)) bad('Você já usou esse cupom');
  if (subtotal < k.min_cents) bad(`Esse cupom vale para pedidos a partir de ${(k.min_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`);
  const discount = Math.min(subtotal, k.kind === 'percent' ? Math.round(subtotal * k.value / 100) : k.value);
  return { code, discount, kind: k.kind, value: k.value };
}
const subtotalOf = items => items.slice(0, 30).reduce((a, it) => {
  const p = db.prepare('SELECT price_cents FROM products WHERE id=? AND active=1').get(+it?.id);
  return a + (p ? p.price_cents * Math.max(0, Math.floor(+it?.qty || 0)) : 0);
}, 0);

// Cria um pedido (loja ou venda manual). items: [{id,size,qty,price_cents?}]. Precisa estar dentro de tx().
function createOrder(c, items, { pay, status = STATUS[0], origin = 'site', admin = false, coupon = '', delivery = 'retirada', labelId = '' }) {
  if (!items.length) bad('Nenhum item no pedido');
  const lines = [];
  for (const it of items.slice(0, 30)) {
    const qty = Math.floor(+it.qty);
    if (!(qty >= 1 && qty <= 9999)) bad('Quantidade inválida'); // sem limite por pedido (drop: cada bolsa vai separada); só o estoque trava
    const p = db.prepare(`SELECT * FROM products WHERE id=? ${admin ? '' : 'AND active=1'}`).get(+it.id);
    const s = p && db.prepare('SELECT * FROM stock WHERE product_id=? AND size=?').get(p.id, String(it.size));
    if (!p || !s) bad('Produto indisponível. Recarregue a página.');
    if (!s.unlimited && s.qty < qty) throw new HttpError(409, `Estoque acabou: ${p.name} (${s.size}). Restam ${s.qty}.`);
    // Na venda manual o preço pode ser ajustado (desconto); na loja vale sempre o preço do produto.
    const price = admin && it.price_cents !== undefined && it.price_cents !== '' ? Math.max(0, Math.round(+it.price_cents)) : p.price_cents;
    db.prepare('UPDATE stock SET qty=CASE WHEN unlimited THEN qty ELSE qty-? END, sold=sold+? WHERE product_id=? AND size=?').run(qty, qty, p.id, s.size);
    lines.push({ product_id: p.id, name: p.name, size: s.size, sku: s.sku, qty, price_cents: price, cost_cents: p.cost_cents });
  }
  const subtotal = lines.reduce((a, l) => a + l.qty * l.price_cents, 0);
  const cp = coupon ? evalCoupon(coupon, c.id, subtotal) : null; // conferido de novo aqui, na hora do pedido
  // Envio com etiqueta do cliente: taxa por bolsa (Configurações), e a etiqueta precisa ser dele.
  let ship = 0;
  if (delivery === 'etiqueta') {
    const l = db.prepare("SELECT * FROM labels WHERE id=? AND customer_id=? AND order_code=''").get(String(labelId), c.id);
    if (!l) bad('Anexe o PDF da etiqueta de envio');
    const free = db.prepare('SELECT free_label FROM customers WHERE id=?').get(c.id)?.free_label;
    ship = free ? 0 : Math.max(0, +getCfg().label_fee || 0) * lines.reduce((a, l) => a + l.qty, 0); // taxa por bolsa
  }
  const discount = cp ? cp.discount : 0, total = subtotal - discount + ship;
  const code = newCode();
  const etq = delivery === 'etiqueta';
  db.prepare('INSERT INTO orders(code,created_at,name,whatsapp,email,cep,address,pay,ship_cents,total_cents,status,customer_id,origin,coupon,discount_cents,delivery,label_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(code, Date.now(), c.name, c.whatsapp, noEmail(c) ? '' : c.email, '', etq ? 'Envio com etiqueta do cliente' : PICKUP, pay, ship, total, status, c.id, origin, cp ? cp.code : '', discount, etq ? 'etiqueta' : 'retirada', etq ? String(labelId) : '');
  if (etq) db.prepare('UPDATE labels SET order_code=? WHERE id=?').run(code, String(labelId));
  for (const l of lines) db.prepare('INSERT INTO order_items(order_code,product_id,name,size,sku,qty,price_cents,cost_cents) VALUES(?,?,?,?,?,?,?,?)').run(code, l.product_id, l.name, l.size, l.sku, l.qty, l.price_cents, l.cost_cents);
  if (origin === 'site') { // notificação "Você vendeu!" no painel, com a foto da primeira bolsa
    const p = db.prepare('SELECT images FROM products WHERE id=?').get(lines[0].product_id), img = p ? parseImgs(p.images)[0] || '' : '';
    const qty = lines.reduce((a, l) => a + l.qty, 0);
    notify('venda', code, qty > 1 ? `Você vendeu ${qty} bolsas!` : 'Você vendeu!',
      `${lines.map(l => `${l.qty}× ${l.name}${['U', 'Único'].includes(l.size) ? '' : ` (${l.size})`}`).join(', ')} · ${brl(total)} · ${pay}${etq ? ' · etiqueta' : ''} · ${c.name}`,
      img, `/painel/pedido?code=${encodeURIComponent(code)}`);
  }
  return { code, total, subtotal, discount, ship, coupon: cp ? cp.code : '', lines };
}

// Notificações do painel (sininho): venda nova no site, cadastro novo, pedido de nova senha.
function notify(kind, ref, title, body = '', image = '', link = '') {
  const id = Number(db.prepare('INSERT INTO notifs(at,kind,ref,title,body,image,link) VALUES(?,?,?,?,?,?,?)').run(Date.now(), kind, String(ref), title, body, image, link).lastInsertRowid);
  setImmediate(() => pushNotif(id)); // depois de gravar (se o pedido não for gravado, o aviso não sai)
  db.prepare('DELETE FROM notifs WHERE id <= (SELECT id FROM notifs ORDER BY id DESC LIMIT 1 OFFSET 300)').run(); // guarda as 300 últimas
}

// Avisos no celular: manda a notificação para todo aparelho onde o painel ativou os avisos, com o número para o ícone.
const PUSH_SUBJECT = CANONICAL_HOST ? `https://${CANONICAL_HOST}` : /<([^>]+@[^>]+)>/.test(MAIL_FROM) ? `mailto:${/<([^>]+)>/.exec(MAIL_FROM)[1]}` : 'mailto:loja@example.com';
async function pushTo(subs, payload) {
  let ok = 0;
  await Promise.all(subs.map(async s => {
    try {
      const { status: st, reason } = await webpush.sendPush(s, payload, VAPID, PUSH_SUBJECT);
      db.prepare('UPDATE push_subs SET last_at=?, last_status=? WHERE endpoint=?').run(Date.now(), `${st}${reason ? ' ' + reason : ''}`, s.endpoint);
      if (st === 404 || st === 410) db.prepare('DELETE FROM push_subs WHERE endpoint=?').run(s.endpoint); // aparelho desativou ou trocou
      else if (st >= 200 && st < 300) ok++;
      else console.error('Aviso no celular: serviço respondeu', st, reason);
    } catch (e) {
      db.prepare('UPDATE push_subs SET last_at=?, last_status=? WHERE endpoint=?').run(Date.now(), `erro ${e.message}`.slice(0, 200), s.endpoint);
      console.error('Aviso no celular:', e.message);
    }
  }));
  return ok;
}
function savePushSub(b, customerId) {
  const s = b.subscription || {}, endpoint = String(s.endpoint || ''), p256dh = String(s.keys?.p256dh || ''), auth = String(s.keys?.auth || '');
  if (!/^https:\/\/[^\s]{10,900}$/.test(endpoint) || !/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,30}$/.test(auth)) bad('Inscrição de avisos inválida');
  db.prepare(`INSERT INTO push_subs(endpoint,p256dh,auth,device,created_at,customer_id) VALUES(?,?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth,device=excluded.device,customer_id=excluded.customer_id`)
    .run(endpoint, p256dh, auth, str(b.device, 60, false), Date.now(), customerId);
}
// Revendedor: aviso no celular quando a loja responde no chat (com o número de não lidas para o ícone).
function pushCustomer(customerId, text) {
  const subs = db.prepare('SELECT * FROM push_subs WHERE customer_id=?').all(customerId); if (!subs.length) return;
  const unread = db.prepare('SELECT COUNT(*) n FROM chat_msgs WHERE customer_id=? AND from_admin=1 AND seen_customer=0').get(customerId).n;
  pushTo(subs, { title: getCfg().name, body: text, url: '/?chat=1', tag: 'chat', badge: unread }).catch(() => {});
}
function pushNotif(id) {
  const n = db.prepare('SELECT * FROM notifs WHERE id=?').get(id); if (!n) return;
  const subs = db.prepare('SELECT * FROM push_subs WHERE customer_id=0').all(); if (!subs.length) return; // só os aparelhos da loja
  const unread = db.prepare('SELECT COUNT(*) n FROM notifs WHERE read=0').get().n;
  pushTo(subs, { title: n.title, body: n.body, url: n.link || '/painel', tag: `n${n.id}`, badge: unread }).catch(() => {});
}

/* ---------- chat do site (revendedor ⇄ loja) ---------- */
const CHAT_FILE_RE = /^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/;
const chatFlood = new Map(); // no máximo 40 mensagens por minuto por revendedor
// Cartões do chat (estilo Shopee): o pedido ou a bolsa aparecem com foto, itens, status e valor.
function chatOrderCard(code) {
  const o = db.prepare('SELECT code,created_at,status,pay,total_cents,paid,delivery FROM orders WHERE code=?').get(code); if (!o) return null;
  const its = db.prepare('SELECT product_id,name,size,qty FROM order_items WHERE order_code=?').all(code);
  const p = its[0] && db.prepare('SELECT images FROM products WHERE id=?').get(its[0].product_id);
  return { code: o.code, at: o.created_at, status: o.status, pay: o.pay, total_cents: o.total_cents, delivery: o.delivery,
    bags: its.reduce((a, i) => a + i.qty, 0), items: its.slice(0, 3).map(i => `${i.qty}× ${i.name}${['U', 'Único'].includes(i.size) ? '' : ` (${i.size})`}`).join(', ') + (its.length > 3 ? ` e mais ${its.length - 3}` : ''),
    img: p ? parseImgs(p.images)[0] || '' : '' };
}
function chatProductCard(id) {
  const p = db.prepare('SELECT id,name,price_cents,images,active FROM products WHERE id=?').get(id); if (!p) return null;
  return { id: p.id, name: p.name, price_cents: p.price_cents, img: parseImgs(p.images)[0] || '', active: !!p.active };
}
function chatMsgOut(m) {
  return { id: m.id, mine_admin: !!m.from_admin, body: m.body, at: m.at, order_code: m.order_code,
    order: m.order_code ? chatOrderCard(m.order_code) : null, product: m.product_id ? chatProductCard(m.product_id) : null,
    file: m.file ? { id: m.file, name: m.file_name, kind: m.file.endsWith('.pdf') ? 'pdf' : 'img' } : null,
    seen_admin: !!m.seen_admin, seen_customer: !!m.seen_customer };
}
// Recebe o arquivo (foto ou PDF, até 8 MB) e devolve o nome guardado.
async function chatUpload(req, url) {
  const buf = await readBody(req, 8 * 1024 * 1024);
  const ext = buf.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg'
    : buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
    : buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : '';
  if (!ext) bad('Envie uma foto (JPG, PNG ou WEBP) ou um PDF');
  const id = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(CHATF, id), buf);
  return { file: id, name: str(url.searchParams.get('nome'), 120, false) || (ext === 'pdf' ? 'arquivo.pdf' : 'foto') };
}
function chatPost(customerId, fromAdmin, b) {
  const body = String(b.body ?? '').replace(/\r/g, '').trim().slice(0, 4000), file = String(b.file || '');
  if (file && (!CHAT_FILE_RE.test(file) || !fs.existsSync(path.join(CHATF, file)))) bad('Arquivo não encontrado. Envie de novo.');
  if (file && db.prepare('SELECT 1 FROM chat_msgs WHERE file=?').get(file)) bad('Esse arquivo já foi enviado');
  const order = String(b.order_code || '').replace(/\D/g, '').slice(0, 12), product = Math.max(0, Math.floor(+b.product_id || 0));
  if (order && !db.prepare('SELECT 1 FROM orders WHERE code=? AND customer_id=?').get(order, customerId)) bad('Pedido não encontrado');
  if (product && !db.prepare('SELECT 1 FROM products WHERE id=?').get(product)) bad('Bolsa não encontrada');
  if (!body && !file && !order && !product) bad('Escreva uma mensagem');
  const at = Date.now();
  const id = Number(db.prepare('INSERT INTO chat_msgs(customer_id,from_admin,body,file,file_name,order_code,product_id,at,seen_admin,seen_customer) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(customerId, fromAdmin ? 1 : 0, body, file, file ? str(b.file_name, 120, false) : '', order, product, at, fromAdmin ? 1 : 0, fromAdmin ? 0 : 1).lastInsertRowid);
  if (fromAdmin) setImmediate(() => pushCustomer(customerId, body ? body.replace(/\*/g, '').slice(0, 160) : order ? `Mandou o pedido #${order}` : file.endsWith('.pdf') ? '📎 Mandou um PDF' : file ? '📷 Mandou uma foto' : 'Nova mensagem no chat'));
  if (!fromAdmin) { // aviso no sininho e no celular: uma notificação por conversa, atualizada a cada mensagem
    const c = db.prepare('SELECT name FROM customers WHERE id=?').get(customerId), title = `Mensagem de ${String(c?.name || 'cliente').split(' ')[0]}`;
    const pn = product && db.prepare('SELECT name FROM products WHERE id=?').get(product)?.name;
    const text = (order && !body ? `📦 Mandou o pedido #${order}` : '') + (pn && !body ? `🛍️ Perguntou sobre ${pn}` : '')
      || (body ? (order ? `[Pedido #${order}] ` : pn ? `[${pn}] ` : '') + body.replace(/\*/g, '').slice(0, 140) : file.endsWith('.pdf') ? '📎 Mandou um PDF' : '📷 Mandou uma foto');
    const old = db.prepare("SELECT id FROM notifs WHERE kind='chat' AND ref=? AND read=0").get(String(customerId));
    if (old) db.prepare('DELETE FROM notifs WHERE id=?').run(old.id);
    notify('chat', customerId, title, text, '', `/painel#chat-${customerId}`);
  }
  return chatMsgOut(db.prepare('SELECT * FROM chat_msgs WHERE id=?').get(id));
}
function chatSend(res, file, admin) {
  const full = path.join(CHATF, file), pdf = file.endsWith('.pdf');
  if (!fs.existsSync(full)) throw new HttpError(404, 'Arquivo não encontrado');
  res.writeHead(200, { ...HEADERS, 'Content-Type': pdf ? 'application/pdf' : MIME['.' + file.split('.').pop()] || 'application/octet-stream',
    'Content-Disposition': `${pdf ? 'attachment' : 'inline'}; filename="${file}"`, 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "default-src 'none'; img-src 'self'" });
  res.end(fs.readFileSync(full));
}
function floodCheck(id) {
  const t = (chatFlood.get(id) || []).filter(x => Date.now() - x < 60e3);
  if (t.length >= 40) throw new HttpError(429, 'Muitas mensagens seguidas. Espere um pouquinho.');
  t.push(Date.now()); chatFlood.set(id, t);
}

function readContact(b, emailOptional = false) {
  const c = { name: str(b.name, 120, true, 'nome'), whatsapp: str(b.whatsapp, 30, true, 'WhatsApp'), email: str(b.email, 120, !emailOptional, 'e-mail').toLowerCase() };
  if (!/\d{10,}/.test(c.whatsapp.replace(/\D/g, ''))) bad('WhatsApp inválido: use DDD e número');
  if ((c.email || !emailOptional) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) bad('E-mail inválido');
  return c;
}

const routes = {
  /* ----- loja ----- */
  'GET /api/store': req => {
    const c = getCfg(), me = getCustomer(req);
    return {
      cfg: { name: c.name, drop: c.drop, date: c.date, pickup: c.pickup, label_fee: me?.free_label ? 0 : +c.label_fee || 0, label_free: !!me?.free_label, ship_cutoff: c.ship_cutoff || '13:15', ship_next: shipDateFor(Date.now(), c.ship_cutoff), today: brToday(), open: dropOpen(c) },
      me: me ? (() => { const st = me.fiado ? fiadoState(me.id) : null, blocked = !!(st && st.overdue_cents);
        return { name: me.name, cycle: me.cycle || 'semanal', fiado: !!me.fiado && !blocked, fiado_block: blocked ? { cents: st.overdue_cents, due: st.overdue_since } : null }; })() : null,
      categories: getCategories(), products: getProducts({ withPrice: !!me }),
    };
  },

  'POST /api/orders': async req => {
    const me = getCustomer(req);
    if (!me) throw new HttpError(401, 'Entre na sua conta para comprar');
    const b = await readJson(req);
    const cfg = getCfg();
    if (!dropOpen(cfg)) bad('O drop ainda não abriu');
    // PIX para todos; fiado só para quem você liberou na aba Clientes.
    if (b.pay === 'Fiado' && !me.fiado) throw new HttpError(403, 'Fiado não está liberado para a sua conta');
    if (b.pay === 'Fiado') { const st = fiadoState(me.id); if (st.overdue_cents) throw new HttpError(403, `Seu fiado está bloqueado: há ${(st.overdue_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} vencido. Pague para liberar, ou compre no PIX.`); }
    const pay = b.pay === 'Fiado' ? 'Fiado' : 'PIX';
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) bad('Carrinho vazio');
    return tx(() => {
      const delivery = b.delivery === 'etiqueta' ? 'etiqueta' : 'retirada';
      const { code, total, subtotal, discount, ship, coupon, lines } = createOrder(me, items.map(i => ({ id: i?.id, size: i?.size, qty: i?.qty })), { pay, coupon: normCoupon(b.coupon), delivery, labelId: b.label_id });
      // Os itens (com SKU) voltam só para quem acabou de comprar, para montar a mensagem à loja.
      return { code, total_cents: total, subtotal_cents: subtotal, discount_cents: discount, ship_cents: ship, delivery, ship_by: delivery === 'etiqueta' ? shipDateFor(Date.now()) : '', today: brToday(), coupon, pay, pix: cfg.pix, pix_code: pay === 'PIX' && cfg.pix ? pixCode({ key: cfg.pix, name: cfg.pix_name || cfg.name, city: cfg.pix_city, cents: total, txid: `PED${code}` }) : '', pickup: cfg.pickup, items: lines.map(l => ({ name: l.name, size: l.size, sku: l.sku, qty: l.qty, price_cents: l.price_cents })) };
    });
  },

  // O cliente anexa o PDF da etiqueta de envio (até 5 MB). Devolve o id para o pedido.
  // Chat (revendedor): mensagens da conversa com a loja. ?after=<id> traz só as novas. Abrir marca as da loja como lidas.
  'GET /api/chat': (req, res, url) => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    const after = Math.max(0, Math.floor(+url.searchParams.get('after') || 0)), peek = url.searchParams.get('so_contar') === '1';
    const unread = db.prepare('SELECT COUNT(*) n FROM chat_msgs WHERE customer_id=? AND from_admin=1 AND seen_customer=0').get(me.id).n;
    if (peek) return { unread, push_key: VAPID.publicKey };
    const msgs = (after ? db.prepare('SELECT * FROM chat_msgs WHERE customer_id=? AND id>? ORDER BY id').all(me.id, after)
      : db.prepare('SELECT * FROM (SELECT * FROM chat_msgs WHERE customer_id=? ORDER BY id DESC LIMIT 300) ORDER BY id').all(me.id)).map(chatMsgOut);
    db.prepare('UPDATE chat_msgs SET seen_customer=1 WHERE customer_id=? AND from_admin=1 AND seen_customer=0').run(me.id);
    const seen = db.prepare('SELECT COALESCE(MAX(id),0) m FROM chat_msgs WHERE customer_id=? AND from_admin=0 AND seen_admin=1').get(me.id).m;
    return { msgs, unread: 0, seen_upto: seen, store: getCfg().name, push_key: VAPID.publicKey };
  },
  'POST /api/chat': async req => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    floodCheck(me.id); return chatPost(me.id, false, await readJson(req));
  },
  'POST /api/chat/arquivo': async (req, res, url) => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    floodCheck(me.id); return chatUpload(req, url);
  },
  // Revendedor: ativar/desativar o aviso no celular quando a loja responder no chat.
  'POST /api/push/subscribe': async req => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    savePushSub(await readJson(req), me.id); return { ok: true };
  },
  'POST /api/push/unsubscribe': async req => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    db.prepare('DELETE FROM push_subs WHERE endpoint=? AND customer_id=?').run(String((await readJson(req)).endpoint || ''), me.id); return { ok: true };
  },
  'POST /api/push/test': async req => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    const endpoint = String((await readJson(req)).endpoint || '');
    const subs = db.prepare('SELECT * FROM push_subs WHERE customer_id=? AND endpoint=?').all(me.id, endpoint);
    if (!subs.length) bad('Avisos não estão ligados neste aparelho');
    if (!(await pushTo(subs, { title: getCfg().name, body: 'Avisos ligados! Quando a loja responder no chat, chega assim.', url: '/?chat=1', tag: 'teste', badge: 0 }))) bad('O aviso não saiu. Desligue e ative de novo.');
    return { ok: true };
  },
  'GET /api/chat/arquivo': (req, res, url) => {
    const me = getCustomer(req); if (!me) throw new HttpError(401, 'Entre na sua conta');
    const f = String(url.searchParams.get('f') || '');
    if (!CHAT_FILE_RE.test(f) || !db.prepare('SELECT 1 FROM chat_msgs WHERE file=? AND customer_id=?').get(f, me.id)) throw new HttpError(404, 'Arquivo não encontrado');
    chatSend(res, f);
  },

  'POST /api/etiqueta': async (req, res, url) => {
    const me = getCustomer(req);
    if (!me) throw new HttpError(401, 'Entre na sua conta');
    const buf = await readBody(req, 5 * 1024 * 1024);
    if (buf.subarray(0, 5).toString() !== '%PDF-') bad('Envie a etiqueta em PDF');
    if (db.prepare("SELECT COUNT(*) n FROM labels WHERE customer_id=? AND order_code='' AND created_at>?").get(me.id, Date.now() - 864e5).n >= 20) throw new HttpError(429, 'Muitas etiquetas enviadas. Tente mais tarde.');
    const id = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(path.join(LABELS, `${id}.pdf`), buf);
    db.prepare('INSERT INTO labels(id,customer_id,name,created_at) VALUES(?,?,?,?)').run(id, me.id, str(url.searchParams.get('nome'), 120, false), Date.now());
    cleanLabels();
    return { id };
  },

  // Confere o cupom antes do pedido, para mostrar o desconto no checkout.
  'POST /api/coupon': async req => {
    const me = getCustomer(req);
    if (!me) throw new HttpError(401, 'Entre na sua conta');
    const b = await readJson(req);
    const subtotal = subtotalOf(Array.isArray(b.items) ? b.items : []);
    const r = evalCoupon(b.code, me.id, subtotal);
    return { code: r.code, discount_cents: r.discount, subtotal_cents: subtotal, total_cents: subtotal - r.discount, label: r.kind === 'percent' ? `${r.value}% de desconto` : 'desconto' };
  },

  /* ----- conta do cliente ----- */
  'POST /api/conta/cadastro': async (req, res) => {
    const b = await readJson(req);
    const c = readContact(b);
    const pw = String(b.password || '');
    if (pw.length < 6) bad('A senha precisa ter pelo menos 6 caracteres');
    if (db.prepare('SELECT 1 FROM customers WHERE email=?').get(c.email)) throw new HttpError(409, 'Já existe uma conta com esse e-mail. Entre com ele.');
    const same = byPhone(c.whatsapp);
    if (same && !noEmail(same)) throw new HttpError(409, 'Já existe uma conta com esse WhatsApp. Entre com ele.');
    if (same) { // cliente que a loja cadastrou no painel: a conta passa a ser dele, com histórico e fiado
      db.prepare('UPDATE customers SET name=?,whatsapp=?,email=?,pass=? WHERE id=?').run(c.name, c.whatsapp, c.email, hashPass(pw), same.id);
      notify('cadastro', same.id, 'Revendedor criou a conta', `${c.name} · ${c.whatsapp} (já estava cadastrado no painel)`, '', `/painel/cliente?id=${same.id}`);
      loginCustomer(res, db.prepare('SELECT * FROM customers WHERE id=?').get(same.id));
      return { ok: true, joined: true };
    }
    const id = Number(db.prepare('INSERT INTO customers(name,whatsapp,email,pass,created_at) VALUES(?,?,?,?,?)')
      .run(c.name, c.whatsapp, c.email, hashPass(pw), Date.now()).lastInsertRowid);
    notify('cadastro', id, 'Novo cadastro na loja', `${c.name} · ${c.whatsapp} · ${c.email}`, '', `/painel/cliente?id=${id}`);
    loginCustomer(res, db.prepare('SELECT * FROM customers WHERE id=?').get(id));
    return { ok: true };
  },
  // "Esqueci minha senha": registra o pedido para a loja mandar uma senha provisória pelo WhatsApp.
  // A resposta é sempre a mesma, para ninguém descobrir quem é cliente.
  'POST /api/conta/esqueci': async req => {
    const g = guardTries(req, 'esq');
    const login = String((await readJson(req)).login || '').trim().toLowerCase();
    if (!login) bad('Digite seu e-mail ou WhatsApp');
    g.fail(); // conta como tentativa: no máximo alguns pedidos por IP a cada 15 minutos
    const c = login.includes('@') ? db.prepare('SELECT * FROM customers WHERE email=?').get(login) : byPhone(login);
    if (c) {
      // Com e-mail na conta: o link vai direto para o e-mail (no máximo um a cada 2 minutos).
      // Sem e-mail (ou sem o serviço configurado): o pedido aparece no painel para a loja mandar pelo WhatsApp.
      const recent = c.reset_exp && c.reset_exp - 864e5 > Date.now() - 120e3;
      if (MAIL_ON && !noEmail(c)) { if (!recent) sendResetMail(c, siteUrl(req)).catch(e => console.error('E-mail de nova senha:', e.message)); }
      else {
        if (!(c.reset_at > Date.now() - 36e5)) notify('senha', c.id, 'Pedido de nova senha', `${c.name} · ${c.whatsapp}. Mande o link de nova senha pelo WhatsApp.`, '', `/painel/cliente?id=${c.id}`);
        db.prepare('UPDATE customers SET reset_at=? WHERE id=?').run(Date.now(), c.id);
      }
    }
    const cfg = getCfg();
    return { ok: true, mail: MAIL_ON }; // mesma resposta exista ou não a conta (o WhatsApp da loja não vai para o cliente)
  },

  // Link de nova senha: o cliente escolhe a própria senha (vale 24 h e uma vez só).
  'POST /api/conta/nova-senha': async (req, res) => {
    const g = guardTries(req, 'nsn');
    const b = await readJson(req);
    const token = String(b.token || '');
    const c = /^[a-f0-9]{48}$/.test(token) ? db.prepare('SELECT * FROM customers WHERE reset_hash=?').get(crypto.createHash('sha256').update(token).digest('hex')) : null;
    if (!c || c.reset_exp < Date.now()) { g.fail(); bad('Esse link não vale mais. Peça um novo à loja em “Esqueci minha senha”.'); }
    if (String(b.password || '').length < 6) bad('A senha precisa ter pelo menos 6 caracteres');
    db.prepare("UPDATE customers SET pass=?, reset_hash='', reset_exp=0, reset_at=0 WHERE id=?").run(hashPass(b.password), c.id);
    g.ok(); loginCustomer(res, db.prepare('SELECT * FROM customers WHERE id=?').get(c.id));
    return { ok: true, name: c.name };
  },

  'POST /api/conta/entrar': async (req, res) => {
    const g = guardTries(req, 'cli');
    const b = await readJson(req);
    const login = String(b.email || '').trim().toLowerCase();
    const c = login.includes('@') ? db.prepare('SELECT * FROM customers WHERE email=?').get(login) : byPhone(login);
    if (!c || !checkPass(b.password || '', c.pass)) { g.fail(); throw new HttpError(401, 'E-mail/WhatsApp ou senha incorretos'); }
    g.ok(); if (c.reset_at) db.prepare('UPDATE customers SET reset_at=0 WHERE id=?').run(c.id); loginCustomer(res, c);
    return { ok: true };
  },
  'POST /api/conta/sair': (req, res) => { setCookie(res, 'cli', '', 0, 'Lax'); return { ok: true }; },
  'GET /api/conta': req => {
    const me = getCustomer(req);
    if (!me) throw new HttpError(401, 'Entre na sua conta');
    const cfg = getCfg();
    // Histórico de pagamentos do fiado: lançamentos feitos juntos (ex.: "acertar o fiado" em vários pedidos) viram um só.
    const rows = db.prepare(`SELECT p.amount_cents, p.created_at, p.order_code, o.total_cents, o.paid FROM payments p JOIN orders o ON o.code=p.order_code
      WHERE o.customer_id=? AND o.pay='Fiado' ORDER BY p.created_at DESC, p.id DESC LIMIT 300`).all(me.id);
    // Em ordem de data: o pagamento que completou o pedido aparece como "quitado"; os outros, como "parcial".
    const pay_history = [], run = {};
    for (const r of rows.reverse()) {
      run[r.order_code] = (run[r.order_code] || 0) + r.amount_cents;
      const item = { code: r.order_code, cents: r.amount_cents, total: r.total_cents, quitou: run[r.order_code] >= r.total_cents };
      const last = pay_history[pay_history.length - 1];
      if (last && r.created_at - last.at < 1000) { // mesmo lançamento (ex.: acerto que cobriu vários pedidos)
        last.cents += r.amount_cents; const same = last.orders.find(x => x.code === item.code);
        if (same) { same.cents += item.cents; same.quitou = item.quitou; } else last.orders.push(item);
      } else pay_history.push({ at: r.created_at, cents: r.amount_cents, orders: [item] });
    }
    pay_history.reverse(); // mais recente primeiro
    return { pay_history, me: publicCustomer(me), orders: getOrders('WHERE customer_id=?', me.id).map(({ customer_id, ...o }) => ({ ...o, items: o.items.map(({ cost_cents, sku, ...i }) => i) })), pix: cfg.pix, pix_name: cfg.pix_name, pix_city: cfg.pix_city, pickup: cfg.pickup, today: brToday() };
  },
  'PUT /api/conta': async (req, res) => {
    const me = getCustomer(req);
    if (!me) throw new HttpError(401, 'Entre na sua conta');
    const b = await readJson(req);
    // Quem foi cadastrado pela loja sem e-mail pode continuar sem.
    const c = readContact(b, noEmail(me));
    if (!c.email) c.email = me.email;
    if (db.prepare('SELECT 1 FROM customers WHERE email=? AND id<>?').get(c.email, me.id)) bad('Esse e-mail já está em outra conta');
    const other = byPhone(c.whatsapp);
    if (other && other.id !== me.id) bad('Esse WhatsApp já está em outra conta');
    db.prepare('UPDATE customers SET name=?,whatsapp=?,email=? WHERE id=?').run(c.name, c.whatsapp, c.email, me.id);
    return { ok: true };
  },
  'PUT /api/conta/senha': async (req, res) => {
    const me = getCustomer(req);
    if (!me) throw new HttpError(401, 'Entre na sua conta');
    const g = guardTries(req, 'cli');
    const b = await readJson(req);
    if (!checkPass(b.current || '', me.pass)) { g.fail(); bad('Senha atual incorreta'); }
    if (String(b.password || '').length < 6) bad('A senha nova precisa ter pelo menos 6 caracteres');
    db.prepare('UPDATE customers SET pass=? WHERE id=?').run(hashPass(b.password), me.id);
    loginCustomer(res, db.prepare('SELECT * FROM customers WHERE id=?').get(me.id));
    return { ok: true };
  },

  /* ----- painel ----- */
  'POST /api/login': async (req, res) => {
    const g = guardTries(req, 'adm');
    const b = await readJson(req);
    if (!passOk(b.password || '')) { g.fail(); throw new HttpError(401, 'Senha incorreta'); }
    g.ok();
    const exp = Date.now() + 7 * 864e5;
    setCookie(res, 'adm', `${exp}.${sign(`adm.${exp}`)}`, 604800, 'Strict');
    return { ok: true };
  },
  'POST /api/logout': (req, res) => { setCookie(res, 'adm', '', 0, 'Strict'); return { ok: true }; },

  'GET /api/admin/coupons': () => db.prepare('SELECT * FROM coupons ORDER BY created_at DESC').all().map(k => ({
    ...k, active: !!k.active, once: !!k.once, uses: couponUses(k.code),
    discounted_cents: db.prepare("SELECT COALESCE(SUM(discount_cents),0) s FROM orders WHERE coupon=? AND status<>'Cancelado'").get(k.code).s,
  })),
  'PUT /api/admin/coupons': async req => {
    const b = await readJson(req);
    const code = normCoupon(b.code);
    if (!/^[A-Z0-9_-]{3,20}$/.test(code)) bad('Código do cupom: de 3 a 20 letras ou números, sem espaço');
    const kind = b.kind === 'fixed' ? 'fixed' : 'percent';
    const value = Math.round(+b.value);
    if (kind === 'percent' && !(value >= 1 && value <= 100)) bad('A porcentagem vai de 1 a 100');
    if (kind === 'fixed' && !(value >= 1)) bad('Informe o valor do desconto');
    const min = Math.max(0, Math.round(+b.min_cents || 0)), max = Math.max(0, Math.floor(+b.max_uses || 0));
    const expires = str(b.expires, 30, false);
    if (expires && isNaN(new Date(expires))) bad('Data de validade inválida');
    const exists = db.prepare('SELECT 1 FROM coupons WHERE code=?').get(code);
    if (exists && !b.edit) bad('Já existe um cupom com esse código');
    db.prepare(`INSERT INTO coupons(code,kind,value,min_cents,max_uses,once,expires,active,created_at) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(code) DO UPDATE SET kind=excluded.kind,value=excluded.value,min_cents=excluded.min_cents,max_uses=excluded.max_uses,once=excluded.once,expires=excluded.expires,active=excluded.active`)
      .run(code, kind, value, min, max, b.once ? 1 : 0, expires, b.active === false ? 0 : 1, Date.now());
    return { ok: true, code };
  },
  'DELETE /api/admin/coupons': async req => {
    const code = normCoupon((await readJson(req)).code);
    // Cupom já usado não é apagado (os pedidos guardam o nome); ele só é desativado.
    if (couponUses(code) || db.prepare('SELECT 1 FROM orders WHERE coupon=?').get(code)) { db.prepare('UPDATE coupons SET active=0 WHERE code=?').run(code); return { ok: true, deactivated: true }; }
    db.prepare('DELETE FROM coupons WHERE code=?').run(code);
    return { ok: true };
  },

  // Sininho do painel: últimas notificações (ou só as depois de ?after=<id>) e quantas não foram lidas.
  'GET /api/admin/notifs': (req, res, url) => {
    const after = Math.max(0, Math.floor(+url.searchParams.get('after') || 0));
    const items = after ? db.prepare('SELECT * FROM notifs WHERE id>? ORDER BY id DESC LIMIT 30').all(after)
      : db.prepare('SELECT * FROM notifs ORDER BY id DESC LIMIT 40').all();
    return { unread: db.prepare('SELECT COUNT(*) n FROM notifs WHERE read=0').get().n, last: db.prepare('SELECT COALESCE(MAX(id),0) m FROM notifs').get().m,
      items: items.map(n => ({ ...n, read: !!n.read })) };
  },
  // Chat (loja): lista de conversas, mensagens de uma conversa, responder e arquivos.
  'GET /api/admin/chats': () => {
    const rows = db.prepare(`SELECT c.id, c.name, c.whatsapp, m.body, m.file, m.order_code, m.product_id, m.from_admin, m.at,
        (SELECT COUNT(*) FROM chat_msgs u WHERE u.customer_id=c.id AND u.from_admin=0 AND u.seen_admin=0) unread
      FROM customers c JOIN chat_msgs m ON m.id=(SELECT MAX(id) FROM chat_msgs WHERE customer_id=c.id) ORDER BY m.at DESC`).all();
    return { chats: rows.map(r => ({ id: r.id, name: r.name, whatsapp: r.whatsapp, at: r.at, unread: r.unread, from_admin: !!r.from_admin,
      last: r.body ? r.body.replace(/\*/g, '').slice(0, 90) : r.file ? (r.file.endsWith('.pdf') ? '📎 PDF' : '📷 Foto') : r.order_code ? `📦 Pedido #${r.order_code}` : r.product_id ? '🛍️ Bolsa' : '' })),
      unread: db.prepare('SELECT COUNT(*) n FROM chat_msgs WHERE from_admin=0 AND seen_admin=0').get().n };
  },
  'GET /api/admin/chat': (req, res, url) => {
    const id = Math.floor(+url.searchParams.get('id')), after = Math.max(0, Math.floor(+url.searchParams.get('after') || 0));
    const c = db.prepare('SELECT id,name,whatsapp,email FROM customers WHERE id=?').get(id); if (!c) throw new HttpError(404, 'Cliente não encontrado');
    const msgs = (after ? db.prepare('SELECT * FROM chat_msgs WHERE customer_id=? AND id>? ORDER BY id').all(id, after)
      : db.prepare('SELECT * FROM (SELECT * FROM chat_msgs WHERE customer_id=? ORDER BY id DESC LIMIT 300) ORDER BY id').all(id)).map(chatMsgOut);
    if (db.prepare('UPDATE chat_msgs SET seen_admin=1 WHERE customer_id=? AND from_admin=0 AND seen_admin=0').run(id).changes)
      db.prepare("UPDATE notifs SET read=1 WHERE kind='chat' AND ref=? AND read=0").run(String(id));
    const seen = db.prepare('SELECT COALESCE(MAX(id),0) m FROM chat_msgs WHERE customer_id=? AND from_admin=1 AND seen_customer=1').get(id).m;
    return { customer: { ...c, email: String(c.email).endsWith(NO_EMAIL) ? '' : c.email }, msgs, seen_upto: seen };
  },
  'POST /api/admin/chat': async req => {
    const b = await readJson(req), id = Math.floor(+b.id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new HttpError(404, 'Cliente não encontrado');
    return chatPost(id, true, b);
  },
  // Exclui a conversa inteira com um revendedor (mensagens, fotos e PDFs). Some também do chat dele.
  'DELETE /api/admin/chat': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    const files = db.prepare("SELECT file FROM chat_msgs WHERE customer_id=? AND file<>''").all(id).map(r => r.file);
    const n = tx(() => {
      db.prepare("DELETE FROM notifs WHERE kind='chat' AND ref=?").run(String(id));
      return db.prepare('DELETE FROM chat_msgs WHERE customer_id=?').run(id).changes;
    });
    for (const f of files) if (CHAT_FILE_RE.test(f)) fs.rmSync(path.join(CHATF, f), { force: true });
    return { ok: true, deleted: n };
  },
  'POST /api/admin/chat/arquivo': async (req, res, url) => chatUpload(req, url),
  'GET /api/admin/chat/arquivo': (req, res, url) => {
    const f = String(url.searchParams.get('f') || '');
    if (!CHAT_FILE_RE.test(f) || !db.prepare('SELECT 1 FROM chat_msgs WHERE file=?').get(f)) throw new HttpError(404, 'Arquivo não encontrado');
    chatSend(res, f, true);
  },

  // Avisos no celular: chave pública, ativar/desativar neste aparelho e mandar um teste.
  'POST /api/admin/push/subscribe': async req => {
    const b = await readJson(req), s = b.subscription || {};
    savePushSub(b, 0);
    return { ok: true, devices: db.prepare('SELECT COUNT(*) n FROM push_subs WHERE customer_id=0').get().n };
  },
  'POST /api/admin/push/unsubscribe': async req => {
    db.prepare('DELETE FROM push_subs WHERE endpoint=? AND customer_id=0').run(String((await readJson(req)).endpoint || ''));
    return { ok: true, devices: db.prepare('SELECT COUNT(*) n FROM push_subs WHERE customer_id=0').get().n };
  },
  'POST /api/admin/push/test': async req => {
    const endpoint = String((await readJson(req)).endpoint || '');
    const subs = db.prepare('SELECT * FROM push_subs WHERE customer_id=0' + (endpoint ? ' AND endpoint=?' : '')).all(...(endpoint ? [endpoint] : []));
    if (!subs.length) bad('Nenhum aparelho com avisos ativados');
    const unread = db.prepare('SELECT COUNT(*) n FROM notifs WHERE read=0').get().n;
    const ok = await pushTo(subs, { title: 'Avisos ligados!', body: 'É assim que chega quando alguém comprar no site.', url: '/painel', tag: 'teste', badge: unread || 1 });
    if (!ok) { const st = db.prepare('SELECT last_status FROM push_subs WHERE customer_id=0' + (endpoint ? ' AND endpoint=?' : '')).get(...(endpoint ? [endpoint] : []))?.last_status;
      bad(`O aviso não saiu${st ? ` (resposta: ${st})` : ''}. Desligue e ative de novo neste aparelho.`); }
    return { ok: true, sent: ok };
  },
  // Marca como lida uma notificação ({id}) ou todas ({all:true}).
  'POST /api/admin/notifs/read': async req => {
    const b = await readJson(req);
    if (b.all) db.prepare('UPDATE notifs SET read=1 WHERE read=0').run();
    else db.prepare('UPDATE notifs SET read=1 WHERE id=?').run(Math.floor(+b.id) || 0);
    return { unread: db.prepare('SELECT COUNT(*) n FROM notifs WHERE read=0').get().n };
  },

  'GET /api/admin': () => ({
    cfg: getCfg(), products: getProducts({ all: true, withPrice: true, withCost: true }), orders: getOrders(), status: STATUS, categories: getCategories(),
    customers: db.prepare(`SELECT c.id,c.name,c.whatsapp,CASE WHEN c.email LIKE '%${NO_EMAIL}' THEN '' ELSE c.email END email,c.created_at,c.fiado,c.free_label,c.cycle,c.reset_at,
      (SELECT COUNT(*) FROM orders o WHERE o.customer_id=c.id AND o.status<>'Cancelado') orders,
      (SELECT COALESCE(SUM(CASE WHEN o.paid=1 THEN o.total_cents ELSE MIN(o.total_cents,(SELECT COALESCE(SUM(amount_cents),0) FROM payments p WHERE p.order_code=o.code)) END),0)
        FROM orders o WHERE o.customer_id=c.id AND o.status<>'Cancelado') spent,
      (SELECT COALESCE(SUM(o.total_cents-MIN(o.total_cents,(SELECT COALESCE(SUM(amount_cents),0) FROM payments p WHERE p.order_code=o.code))),0)
        FROM orders o WHERE o.customer_id=c.id AND o.status<>'Cancelado' AND o.pay='Fiado' AND o.paid=0) owed
      FROM customers c ORDER BY c.created_at DESC`).all(),
    storage: { ok: STORAGE_OK, dir: DATA_DIR }, backup: backupInfo(), chat_unread: db.prepare('SELECT COUNT(*) n FROM chat_msgs WHERE from_admin=0 AND seen_admin=0').get().n, push: { key: VAPID.publicKey, devices: db.prepare('SELECT COUNT(*) n FROM push_subs WHERE customer_id=0').get().n, clients: db.prepare('SELECT COUNT(DISTINCT customer_id) n FROM push_subs WHERE customer_id>0').get().n, list: db.prepare('SELECT device,created_at,last_at,last_status,substr(endpoint,1,40) host FROM push_subs WHERE customer_id=0 ORDER BY created_at DESC').all() }, today: brToday(), now: Date.now(), now_min: brParts(Date.now()).min, mail: MAIL_ON,
  }),

  'PATCH /api/admin/orders': async req => {
    const b = await readJson(req);
    if (b.status !== undefined && !STATUS.includes(b.status)) bad('Status inválido');
    return tx(() => {
      const o = db.prepare('SELECT * FROM orders WHERE code=?').get(String(b.code));
      if (!o) throw new HttpError(404, 'Pedido não encontrado');
      if (b.status !== undefined) {
        if (b.status === 'Cancelado' && o.status !== 'Cancelado') changeStock(o.code, -1);
        if (o.status === 'Cancelado' && b.status !== 'Cancelado') changeStock(o.code, 1);
        db.prepare('UPDATE orders SET status=? WHERE code=?').run(b.status, o.code);
        // "Pago" marca o pagamento; voltar para "Aguardando pagamento" desmarca.
        if (b.status === 'Pago') addPayment(o, o.total_cents);
        if (b.status === 'Aguardando pagamento') clearPayments(o.code);
      }
      if (b.paid !== undefined) { if (b.paid) addPayment(db.prepare('SELECT * FROM orders WHERE code=?').get(o.code), o.total_cents); else clearPayments(o.code); }
      if (b.tracking !== undefined) db.prepare('UPDATE orders SET tracking=? WHERE code=?').run(str(b.tracking, 40, false).toUpperCase(), o.code);
      return { ok: true };
    });
  },

  // Exclui uma venda de vez. Se ela não estava cancelada, as bolsas voltam para o estoque.
  // Baixa a etiqueta em PDF de um pedido (só o painel).
  'GET /api/admin/etiqueta': (req, res, url) => {
    const o = db.prepare('SELECT code,label_id FROM orders WHERE code=?').get(String(url.searchParams.get('code')));
    if (!o || !/^[a-f0-9]{32}$/.test(o.label_id)) throw new HttpError(404, 'Esse pedido não tem etiqueta');
    let data;
    try { data = fs.readFileSync(path.join(LABELS, `${o.label_id}.pdf`)); } catch { throw new HttpError(404, 'Arquivo da etiqueta não encontrado'); }
    db.prepare('UPDATE orders SET label_printed_at=? WHERE code=? AND label_printed_at=0').run(Date.now(), o.code); // marca como impressa
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="etiqueta-pedido-${o.code}.pdf"`, 'Cache-Control': 'no-store' });
    res.end(data);
  },

  'DELETE /api/admin/orders': async req => {
    const code = String((await readJson(req)).code);
    return tx(() => {
      const o = db.prepare('SELECT * FROM orders WHERE code=?').get(code);
      if (!o) throw new HttpError(404, 'Pedido não encontrado');
      if (o.status !== 'Cancelado') changeStock(o.code, -1);
      db.prepare('DELETE FROM order_items WHERE order_code=?').run(code);
      db.prepare('DELETE FROM payments WHERE order_code=?').run(code);
      if (o.label_id) { fs.rmSync(path.join(LABELS, `${o.label_id}.pdf`), { force: true }); db.prepare('DELETE FROM labels WHERE id=?').run(o.label_id); }
      db.prepare('DELETE FROM orders WHERE code=?').run(code);
      db.prepare("DELETE FROM notifs WHERE kind='venda' AND ref=?").run(code);
      return { ok: true };
    });
  },

  // Cliente criado pela loja (venda de balcão ou WhatsApp). E-mail opcional.
  'POST /api/admin/customers': async req => {
    const b = await readJson(req);
    const name = str(b.name, 120, true, 'nome'), whatsapp = str(b.whatsapp, 30, true, 'WhatsApp');
    if (!/\d{10,}/.test(whatsapp.replace(/\D/g, ''))) bad('WhatsApp inválido: use DDD e número');
    let email = str(b.email, 120, false).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('E-mail inválido');
    if (email && db.prepare('SELECT 1 FROM customers WHERE email=?').get(email)) bad('Já existe um cliente com esse e-mail');
    const same = byPhone(whatsapp);
    if (same) throw new HttpError(409, `Já existe um cliente com esse WhatsApp: ${same.name}`);
    return tx(() => {
      const id = Number(db.prepare('INSERT INTO customers(name,whatsapp,email,pass,created_at,fiado) VALUES(?,?,?,?,?,?)')
        .run(name, whatsapp, email || `tmp-${crypto.randomBytes(6).toString('hex')}${NO_EMAIL}`, hashPass(crypto.randomBytes(16).toString('hex')), Date.now(), b.fiado ? 1 : 0).lastInsertRowid);
      if (!email) db.prepare('UPDATE customers SET email=? WHERE id=?').run(`cliente-${id}${NO_EMAIL}`, id);
      return { id, name, whatsapp, email };
    });
  },

  // Venda manual (balcão ou WhatsApp): baixa o estoque e entra nos pedidos, no fiado e nos números.
  'POST /api/admin/orders/manual': async req => {
    const b = await readJson(req);
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(Math.floor(+b.customer_id));
    if (!c) bad('Escolha o cliente');
    const pay = b.pay === 'Fiado' ? 'Fiado' : 'PIX';
    const status = STATUS.includes(b.status) && b.status !== 'Cancelado' ? b.status : 'Retirado';
    return tx(() => {
      const { code, total } = createOrder(c, Array.isArray(b.items) ? b.items : [], { pay, status, origin: 'painel', admin: true });
      const o = db.prepare('SELECT * FROM orders WHERE code=?').get(code);
      // PIX já recebido: pago por inteiro. Fiado: entrada opcional (pagamento parcial).
      const now = pay === 'PIX' ? (b.received ? total : 0) : Math.max(0, Math.round(+b.paid_now_cents || 0));
      if (now) addPayment(o, now);
      return { code, total_cents: total };
    });
  },

  // Pagamento parcial (ou total) de um pedido.
  'POST /api/admin/orders/payment': async req => {
    const b = await readJson(req), amount = cents(b.amount_cents);
    return tx(() => {
      const o = db.prepare('SELECT * FROM orders WHERE code=?').get(String(b.code));
      if (!o) throw new HttpError(404, 'Pedido não encontrado');
      if (o.status === 'Cancelado') bad('Pedido cancelado');
      const used = addPayment(o, amount);
      if (!used) bad('Esse pedido já está pago');
      return { used, change: amount - used };
    });
  },
  // Desfaz um lançamento de pagamento feito por engano.
  'DELETE /api/admin/payments': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    return tx(() => {
      const p = db.prepare('SELECT * FROM payments WHERE id=?').get(id);
      if (!p) throw new HttpError(404, 'Pagamento não encontrado');
      db.prepare('DELETE FROM payments WHERE id=?').run(id);
      db.prepare('UPDATE orders SET paid=0 WHERE code=?').run(p.order_code);
      return { ok: true };
    });
  },
  // Pagamento de fiado pelo cliente: abate do pedido mais antigo para o mais novo.
  // Cobrança > "Cobrar agora": antecipa a cobrança do fiado ainda não cobrado do revendedor (vence em 5 dias).
  'POST /api/admin/customers/charge-now': async req => {
    const id = Math.floor(+(await readJson(req)).id), today = brToday();
    const os = getOrders("WHERE customer_id=? AND pay='Fiado' AND status<>'Cancelado'", id).filter(o => o.due_cents > 0 && o.fiado && !o.fiado.charged);
    if (!os.length) bad('Esse revendedor não tem fiado para antecipar');
    tx(() => { for (const o of os) db.prepare('UPDATE orders SET charge_now=? WHERE code=?').run(today, o.code); });
    return { ok: true, orders: os.map(o => o.code), cents: os.reduce((a, o) => a + o.due_cents, 0), due: addDays(today, 5) };
  },
  // Cobrança > "Pago": quita de uma vez os pedidos de fiado indicados (os que já foram cobrados).
  'POST /api/admin/customers/pay-orders': async req => {
    const b = await readJson(req), id = Math.floor(+b.id), codes = (Array.isArray(b.codes) ? b.codes : []).map(String).slice(0, 500);
    return tx(() => {
      let used = 0;
      for (const code of codes) {
        const o = db.prepare("SELECT * FROM orders WHERE code=? AND customer_id=? AND pay='Fiado' AND paid=0 AND status<>'Cancelado'").get(code, id);
        if (o) used += addPayment(o, o.total_cents);
      }
      if (!used) bad('Nada para quitar: esses pedidos já estão pagos');
      return { used };
    });
  },
  'POST /api/admin/customers/payment': async req => {
    const b = await readJson(req), id = Math.floor(+b.id), amount = cents(b.amount_cents);
    return tx(() => {
      if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new HttpError(404, 'Cliente não encontrado');
      let left = amount;
      for (const o of db.prepare("SELECT * FROM orders WHERE customer_id=? AND pay='Fiado' AND paid=0 AND status<>'Cancelado' ORDER BY created_at, rowid").all(id)) {
        if (left <= 0) break;
        left -= addPayment(o, left);
      }
      if (left === amount) bad('Esse cliente não tem fiado em aberto');
      return { used: amount - left, change: left };
    });
  },
  // Quita de uma vez todo o fiado em aberto de um cliente.
  'POST /api/admin/customers/settle': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new HttpError(404, 'Cliente não encontrado');
    const open = db.prepare("SELECT * FROM orders WHERE customer_id=? AND pay='Fiado' AND paid=0 AND status<>'Cancelado'").all(id);
    tx(() => open.forEach(o => addPayment(o, o.total_cents)));
    return { ok: true, orders: open.length };
  },

  // Reenvia o extrato do fiado por e-mail para um cliente (botão no painel).
  'POST /api/admin/customers/charge-mail': async req => {
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(Math.floor(+(await readJson(req)).id));
    if (!c) throw new HttpError(404, 'Cliente não encontrado');
    if (!MAIL_ON) bad('E-mail não configurado (RESEND_API_KEY e MAIL_FROM)');
    if (noEmail(c)) bad('Esse cliente não tem e-mail');
    if (!(await sendChargeMail(c, fiadoState(c.id)))) bad('Nada cobrado em aberto para esse cliente');
    return { ok: true };
  },

  // Libera ou bloqueia o fiado de um cliente.

  'PATCH /api/admin/customers': async req => {
    const b = await readJson(req), id = Math.floor(+b.id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new HttpError(404, 'Cliente não encontrado');
    tx(() => {
      if (b.name !== undefined) db.prepare('UPDATE customers SET name=? WHERE id=?').run(str(b.name, 120, true, 'nome'), id);
      if (b.whatsapp !== undefined) {
        const w = str(b.whatsapp, 30, true, 'WhatsApp');
        if (!/\d{10,}/.test(w.replace(/\D/g, ''))) bad('WhatsApp inválido: use DDD e número');
        const same = byPhone(w);
        if (same && same.id !== id) throw new HttpError(409, `Já existe um cliente com esse WhatsApp: ${same.name}`);
        db.prepare('UPDATE customers SET whatsapp=? WHERE id=?').run(w, id);
      }
      if (b.email !== undefined) {
        const e = str(b.email, 120, false).toLowerCase();
        if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) bad('E-mail inválido');
        if (e && db.prepare('SELECT 1 FROM customers WHERE email=? AND id<>?').get(e, id)) bad('Já existe um cliente com esse e-mail');
        db.prepare('UPDATE customers SET email=? WHERE id=?').run(e || `cliente-${id}${NO_EMAIL}`, id);
      }
      if (b.fiado !== undefined) db.prepare('UPDATE customers SET fiado=? WHERE id=?').run(b.fiado ? 1 : 0, id);
      if (b.free_label !== undefined) db.prepare('UPDATE customers SET free_label=? WHERE id=?').run(b.free_label ? 1 : 0, id);
      if (b.cycle !== undefined) db.prepare('UPDATE customers SET cycle=? WHERE id=?').run(b.cycle === 'mensal' ? 'mensal' : 'semanal', id);
    });
    return { ok: true };
  },

  // Gera uma senha provisória para o cliente que esqueceu a dele. Você envia pelo WhatsApp.
  // Gera o link para o cliente criar a nova senha. Um link novo cancela o anterior.
  'POST /api/admin/customers/resetlink': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new HttpError(404, 'Cliente não encontrado');
    return { path: newResetLink(id) };
  },

  'POST /api/admin/customers/reset': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(id)) throw new HttpError(404, 'Cliente não encontrado');
    const a = 'abcdefghjkmnpqrstuvwxyz23456789', temp = Array.from(crypto.randomBytes(8), b => a[b % a.length]).join('');
    db.prepare('UPDATE customers SET pass=?, reset_at=0 WHERE id=?').run(hashPass(temp), id);
    return { password: temp };
  },

  // Foto (até 8 MB), vídeo (até 60 MB) ou miniatura de uma foto (?thumb=<id>, JPEG até 1 MB).
  'POST /api/admin/upload': async (req, res, url) => {
    const thumbFor = url.searchParams.get('thumb') || '';
    const isVideo = (req.headers['content-type'] || '').startsWith('video/');
    const buf = await readBody(req, thumbFor ? THUMB_LIMIT : isVideo ? VIDEO_LIMIT : PHOTO_LIMIT);
    let ext = '';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = 'jpg';
    else if (buf.subarray(0, 4).toString('hex') === '89504e47') ext = 'png';
    else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
    else if (buf.subarray(4, 8).toString() === 'ftyp') ext = buf.subarray(8, 12).toString() === 'qt  ' ? 'mov' : 'mp4';
    else if (buf.subarray(0, 4).toString('hex') === '1a45dfa3') ext = 'webm';
    if (thumbFor) {
      if (!/^[a-f0-9]{32}$/.test(thumbFor) || ext !== 'jpg') bad('Miniatura inválida');
      if (!['jpg', 'png', 'webp'].some(e => fs.existsSync(path.join(UPLOADS, `${thumbFor}.${e}`)))) bad('Foto da miniatura não encontrada');
      fs.writeFileSync(path.join(UPLOADS, `${thumbFor}-t.jpg`), buf);
      return { url: `/img/${thumbFor}-t.jpg` };
    }
    const video = ['mp4', 'mov', 'webm'].includes(ext);
    if (!ext || video !== isVideo) bad(isVideo ? 'Envie um vídeo em MP4, MOV ou WebM' : 'Envie uma foto em JPG, PNG ou WebP');
    const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS, name), buf);
    return { url: `/${video ? 'vid' : 'img'}/${name}` };
  },

  'PUT /api/admin/products': async req => {
    const b = await readJson(req);
    const name = str(b.name, 80);
    const category = b.category_id ? Math.floor(+b.category_id) : null;
    if (category && !db.prepare('SELECT 1 FROM categories WHERE id=?').get(category)) bad('Essa categoria não existe mais. Recarregue a página.');
    const price = Math.round(+b.price_cents); if (!(price >= 0)) bad('Preço inválido');
    const cost = Math.max(0, Math.round(+b.cost_cents || 0));
    const description = str(b.description, 4000, false);
    const media = (Array.isArray(b.images) ? b.images : []).filter(u => MEDIA_RE.test(u));
    if (media.filter(u => u.startsWith('/img/')).length > MAX_PHOTOS) bad(`No máximo ${MAX_PHOTOS} fotos`);
    if (media.filter(u => u.startsWith('/vid/')).length > MAX_VIDEOS) bad(`No máximo ${MAX_VIDEOS} vídeos`);
    const images = JSON.stringify(media);
    const variants = (Array.isArray(b.stock) ? b.stock : []).slice(0, 20).map(s => ({
      size: str(s.size, 40), qty: Math.max(0, Math.floor(+s.qty || 0)), unlimited: s.unlimited ? 1 : 0,
      image: media.includes(s.image) && String(s.image).startsWith('/img/') ? s.image : '',
      sku: str(s.sku, 40, false).toUpperCase().replace(/\s+/g, '-'),
    }));
    if (!variants.length) bad('Cadastre pelo menos uma variação');
    if (new Set(variants.map(v => v.size.toLowerCase())).size !== variants.length) bad('Há variações com o mesmo nome');
    const skus = variants.map(v => v.sku).filter(Boolean);
    if (new Set(skus).size !== skus.length) bad('Há variações com o mesmo SKU');
    const out = tx(() => {
      let id = +b.id;
      if (id) {
        const prev = db.prepare('SELECT active,new_at FROM products WHERE id=?').get(id);
        if (!prev) throw new HttpError(404, 'Produto não encontrado');
        db.prepare('UPDATE products SET name=?,category_id=?,price_cents=?,cost_cents=?,active=?,description=?,images=? WHERE id=?')
          .run(name, category, price, cost, b.active === false ? 0 : 1, description, images, id);
        // Bolsa que estava escondida e aparece na loja pela 1ª vez: começa a contar o "Novo" agora.
        if (b.active !== false && !prev.active && !prev.new_at) db.prepare('UPDATE products SET new_at=? WHERE id=?').run(Date.now(), id);
      } else {
        // Produto novo entra no topo da vitrine.
        const pos = db.prepare('SELECT COALESCE(MIN(position),0)-1 p FROM products').get().p;
        id = Number(db.prepare("INSERT INTO products(name,type,color,category_id,price_cents,cost_cents,position,active,description,images,new_at) VALUES(?,'tote','#888888',?,?,?,?,?,?,?,?)")
          .run(name, category, price, cost, pos, b.active === false ? 0 : 1, description, images, b.active === false ? 0 : Date.now()).lastInsertRowid);
      }
      // O SKU não pode se repetir em outra bolsa.
      for (const v of variants) if (v.sku) {
        const dup = db.prepare('SELECT p.name, s.size FROM stock s JOIN products p ON p.id=s.product_id WHERE s.sku=? AND s.product_id<>?').get(v.sku, id);
        if (dup) bad(`O SKU ${v.sku} já está em ${dup.name}${['U', 'Único'].includes(dup.size) ? '' : ' (' + dup.size + ')'}`);
      }
      const keep = variants.map(v => v.size);
      for (const s of db.prepare('SELECT size FROM stock WHERE product_id=?').all(id))
        if (!keep.includes(s.size)) db.prepare('DELETE FROM stock WHERE product_id=? AND size=?').run(id, s.size);
      for (const v of variants)
        db.prepare('INSERT INTO stock(product_id,size,qty,unlimited,image,sku) VALUES(?,?,?,?,?,?) ON CONFLICT(product_id,size) DO UPDATE SET qty=excluded.qty, unlimited=excluded.unlimited, image=excluded.image, sku=excluded.sku')
          .run(id, v.size, v.qty, v.unlimited, v.image, v.sku);
      return { id };
    });
    cleanUploads();
    return out;
  },

  // Avisa os revendedores (no celular de quem ativou os avisos) que chegou bolsa nova.
  'POST /api/admin/products/announce': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    const p = db.prepare('SELECT id,name,price_cents,active FROM products WHERE id=?').get(id);
    if (!p) throw new HttpError(404, 'Produto não encontrado');
    if (!p.active) bad('A bolsa está escondida da loja. Marque “Mostrar na loja” antes de avisar.');
    db.prepare('UPDATE products SET announced_at=?, new_at=CASE WHEN new_at=0 THEN ? ELSE new_at END WHERE id=?').run(Date.now(), Date.now(), id);
    const subs = db.prepare('SELECT * FROM push_subs WHERE customer_id>0').all();
    const people = new Set(subs.map(s => s.customer_id)).size;
    if (subs.length) pushTo(subs, { title: `Novidade na ${getCfg().name}`, body: `${p.name} · ${brl(p.price_cents)}. Toque para ver.`, url: `/bolsa/${p.id}`, tag: `novo-${p.id}` }).catch(() => {});
    return { ok: true, people };
  },
  // Ordem da vitrine: recebe os ids na ordem desejada.
  'PUT /api/admin/products/order': async req => {
    const ids = (await readJson(req)).ids;
    if (!Array.isArray(ids)) bad('Lista inválida');
    tx(() => ids.forEach((id, i) => db.prepare('UPDATE products SET position=? WHERE id=?').run(i, Math.floor(+id))));
    return { ok: true };
  },

  'DELETE /api/admin/products': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    const out = tx(() => {
      if (!db.prepare('SELECT 1 FROM products WHERE id=?').get(id)) throw new HttpError(404, 'Produto não encontrado');
      // Os pedidos antigos guardam nome, variação e preço, então continuam completos.
      db.prepare('DELETE FROM stock WHERE product_id=?').run(id);
      db.prepare('DELETE FROM products WHERE id=?').run(id);
      return { ok: true };
    });
    cleanUploads();
    return out;
  },

  // Categorias: você cria, renomeia e remove. Remover uma categoria deixa as bolsas dela sem categoria.
  'POST /api/admin/categories': async req => {
    const name = str((await readJson(req)).name, 40);
    return tx(() => {
      if (db.prepare('SELECT 1 FROM categories WHERE name=?').get(name)) bad('Já existe uma categoria com esse nome');
      const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM categories').get().p;
      return { id: Number(db.prepare('INSERT INTO categories(name,position) VALUES(?,?)').run(name, pos).lastInsertRowid), name };
    });
  },
  'PATCH /api/admin/categories': async req => {
    const b = await readJson(req), id = Math.floor(+b.id), name = str(b.name, 40);
    return tx(() => {
      if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(id)) throw new HttpError(404, 'Categoria não encontrada');
      if (db.prepare('SELECT 1 FROM categories WHERE name=? AND id<>?').get(name, id)) bad('Já existe uma categoria com esse nome');
      db.prepare('UPDATE categories SET name=? WHERE id=?').run(name, id);
      return { ok: true };
    });
  },
  'DELETE /api/admin/categories': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    return tx(() => {
      if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(id)) throw new HttpError(404, 'Categoria não encontrada');
      db.prepare('UPDATE products SET category_id=NULL WHERE category_id=?').run(id);
      db.prepare('DELETE FROM categories WHERE id=?').run(id);
      return { ok: true };
    });
  },

  'PUT /api/admin/config': async req => {
    const b = await readJson(req);
    if (b.ship_cutoff !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.ship_cutoff))) bad('Horário de corte inválido (use HH:MM)');
    const v = { name: str(b.name, 40), drop: str(b.drop, 60), date: str(b.date, 30, false), pix: str(b.pix, 120, false), whatsapp: str(b.whatsapp, 30, false), pickup: str(b.pickup, 400, false), label_fee: b.label_fee === undefined ? getCfg().label_fee : String(Math.max(0, Math.round(+b.label_fee || 0))), ship_cutoff: b.ship_cutoff === undefined ? (getCfg().ship_cutoff || '13:15') : String(b.ship_cutoff), pix_name: b.pix_name === undefined ? getCfg().pix_name : str(b.pix_name, 60, false), pix_city: b.pix_city === undefined ? getCfg().pix_city : str(b.pix_city, 40, false) };
    if (v.date && isNaN(new Date(v.date))) bad('Data inválida');
    tx(() => { for (const [k, x] of Object.entries(v)) db.prepare('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, x); });
    return { ok: true };
  },

  // Baixa agora uma cópia do banco (pedidos, clientes, fiado, produtos e configurações). As fotos não vão junto.
  'GET /api/admin/backup': (req, res) => {
    const gz = dbSnapshot();
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="loja-${brToday()}.db.gz"`, 'Cache-Control': 'no-store' });
    res.end(gz);
  },
  'POST /api/admin/backup/send': async () => {
    if (!BACKUP_ON) bad('Backup automático desligado: defina PAINEL_URL e PAINEL_TOKEN no Railway.');
    try { await sendBackup(); } catch (e) { setCfg('backup_err', JSON.stringify({ at: Date.now(), msg: String(e.message).slice(0, 300) })); bad('Não deu: ' + e.message); }
    return { ok: true };
  },

  // Backup: só os dados (cópia do banco feita na hora, consistente mesmo com a loja funcionando).
  'GET /api/admin/backup.db': (req, res) => {
    const tmp = path.join(BACKUPS, `.baixar-${process.pid}-${Date.now()}.db`);
    try { snapshotTo(tmp); const data = fs.readFileSync(tmp);
      res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="novare-dados-${brToday()}.db"`, 'Cache-Control': 'no-store', 'Content-Length': data.length });
      res.end(data);
    } finally { fs.rmSync(tmp, { force: true }); }
  },
  // Backup completo: .zip com o banco, as fotos/vídeos e as etiquetas (enviado aos poucos, sem ocupar memória).
  'GET /api/admin/backup.zip': async (req, res) => {
    const tmp = path.join(BACKUPS, `.baixar-${process.pid}-${Date.now()}.db`);
    try {
      snapshotTo(tmp);
      const list = (dir, pre) => fs.readdirSync(dir).filter(f => fs.statSync(path.join(dir, f)).isFile()).map(f => ({ name: `${pre}/${f}`, file: path.join(dir, f) }));
      const entries = [{ name: 'LEIA-ME.txt', data: Buffer.from(`Backup da loja ${getCfg().name} feito em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.\r\n\r\nPara restaurar: painel > Configurações > Backup > Restaurar backup, e envie este arquivo .zip como está (não precisa descompactar).\r\n\r\nloja.db = pedidos, clientes, produtos, fiado, cupons e configurações.\r\nuploads/ = fotos e vídeos das bolsas.\r\netiquetas/ = PDFs das etiquetas de envio.\r\nchat/ = fotos e PDFs mandados no chat.\r\n`) },
        { name: 'loja.db', file: tmp }, ...list(UPLOADS, 'uploads'), ...list(LABELS, 'etiquetas'), ...list(CHATF, 'chat')];
      res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="novare-backup-${brToday()}.zip"`, 'Cache-Control': 'no-store' });
      await zipTo(res, entries);
      res.end();
    } finally { fs.rmSync(tmp, { force: true }); }
  },
  // Cópias automáticas guardadas no servidor (uma por dia, as 14 últimas).
  'GET /api/admin/backup/copia': (req, res, url) => {
    const f = String(url.searchParams.get('f') || '');
    if (!/^loja-\d{4}-\d{2}-\d{2}\.db$/.test(f) || !fs.existsSync(path.join(BACKUPS, f))) throw new HttpError(404, 'Cópia não encontrada');
    const data = fs.readFileSync(path.join(BACKUPS, f));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="novare-dados-${f.slice(5)}"`, 'Cache-Control': 'no-store', 'Content-Length': data.length });
    res.end(data);
  },
  'PUT /api/admin/backup/email': async req => {
    const e = str((await readJson(req)).email, 120, false).toLowerCase();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) bad('E-mail inválido');
    db.prepare('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('backup_email', e);
    return { ok: true, backup: backupInfo() };
  },
  'POST /api/admin/backup/email-teste': async () => {
    if (!MAIL_ON) bad('O envio de e-mail não está configurado no servidor');
    if (!getCfg().backup_email) bad('Cadastre o e-mail do backup primeiro');
    await sendBackupMail();
    return { ok: true, backup: backupInfo() };
  },
  // Restaurar: recebe o .zip do backup completo ou o .db; confere e reinicia o servidor para trocar o banco.
  'POST /api/admin/backup/restaurar': async (req, res) => {
    const up = path.join(BACKUPS, `.restaurar-${Date.now()}`);
    try {
      await bodyToFile(req, up, 3 * 1024 ** 3);
      const fd = fs.openSync(up, 'r'), head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
      fs.rmSync(RESTORE, { recursive: true, force: true }); fs.mkdirSync(RESTORE, { recursive: true });
      let files = { uploads: 0, etiquetas: 0, chat: 0 };
      if (head[0] === 0x1f && head[1] === 0x8b) { // .db.gz (e-mail ou painel NOVARE)
        await new Promise((ok, fail) => fs.createReadStream(up).pipe(zlib.createGunzip()).on('error', () => fail(new HttpError(400, 'Arquivo .gz corrompido')))
          .pipe(fs.createWriteStream(path.join(RESTORE, 'loja.db'))).on('finish', ok).on('error', fail));
        const h2 = Buffer.alloc(16), f2 = fs.openSync(path.join(RESTORE, 'loja.db'), 'r'); fs.readSync(f2, h2, 0, 16, 0); fs.closeSync(f2);
        if (h2.toString('latin1') !== 'SQLite format 3\0') bad('Esse .gz não tem um banco da loja dentro');
      } else if (head.toString('latin1') === 'SQLite format 3\0') fs.copyFileSync(up, path.join(RESTORE, 'loja.db'));
      else if (head.readUInt32LE(0) === 0x04034b50) files = unzipBackup(up, RESTORE);
      else bad('Arquivo não reconhecido. Envie o .zip do backup completo, ou o .db / .db.gz dos dados.');
      const info = checkBackupDb(path.join(RESTORE, 'loja.db'));
      res.on('finish', () => setTimeout(() => { console.log('Reiniciando para restaurar o backup…'); process.exit(1); }, 300));
      return { ok: true, ...info, ...files };
    } catch (e) { fs.rmSync(RESTORE, { recursive: true, force: true }); throw e; }
    finally { fs.rmSync(up, { force: true }); }
  },

  'GET /api/admin/orders.csv': (req, res) => {
    const q = v => '"' + String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1") + '"';
    const rows = [['codigo', 'data', 'cliente', 'whatsapp', 'email', 'cep', 'endereco', 'itens', 'cupom', 'desconto', 'total', 'pagamento', 'pago', 'falta', 'status']]
      .concat(getOrders().map(o => [o.code, new Date(o.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }), o.name, o.whatsapp, o.email, o.cep, o.address,
        o.items.map(i => `${i.qty}x ${i.name} ${i.size}${i.sku ? ' [' + i.sku + ']' : ''}`).join(' | '), o.coupon, (o.discount_cents / 100).toFixed(2).replace('.', ','), (o.total_cents / 100).toFixed(2).replace('.', ','), o.pay, (o.paid_cents / 100).toFixed(2).replace('.', ','), (o.due_cents / 100).toFixed(2).replace('.', ','), o.status]));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="pedidos.csv"', 'Cache-Control': 'no-store' });
    res.end('\ufeff' + rows.map(r => r.map(q).join(';')).join('\r\n'));
  },
};

/* ---------- arquivos ---------- */
// Arquivos do site: com ETag (o celular não baixa de novo o que não mudou) e compactados com gzip.
const fileCache = new Map();
function loadPublic(file) {
  const st = fs.statSync(file), hit = fileCache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit;
  const data = fs.readFileSync(file);
  const v = { mtime: st.mtimeMs, data, gz: /\.(html|js|css|svg)$/.test(file) ? zlib.gzipSync(data) : null, etag: `"${crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20)}"` };
  fileCache.set(file, v);
  return v;
}
function servePublic(req, res, file) {
  let f;
  try { f = loadPublic(file); } catch { return send(res, 404, 'Não encontrado'); }
  const head = { ...HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: f.etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
  if (f.gz && gzipOk(req)) { res.writeHead(200, { ...head, 'Content-Encoding': 'gzip' }); return res.end(f.gz); }
  res.writeHead(200, head); res.end(f.data);
}
function serveUpload(res, file, cache = 'public, max-age=31536000, immutable') {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Não encontrado');
    res.writeHead(200, { ...HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache });
    res.end(data);
  });
}
// Vídeos são enviados em pedaços (Range), como o Safari do iPhone exige.
function serveVideo(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Não encontrado');
    const head = { ...HEADERS, 'Content-Type': MIME[path.extname(file)], 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=31536000, immutable' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(200, { ...head, 'Content-Length': st.size });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
    }
    const start = m[1] === '' ? Math.max(0, st.size - +m[2]) : +m[1];
    const end = m[1] !== '' && m[2] !== '' ? Math.min(+m[2], st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { res.writeHead(416, { ...head, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  });
}

// Prévia do link (WhatsApp, Instagram etc.): a página já sai do servidor com título, descrição e foto.
const escAttr = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Link de nova senha: guarda só o hash do código; vale 24 h e uma vez só (um novo cancela o anterior).
function newResetLink(id) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('UPDATE customers SET reset_hash=?, reset_exp=?, reset_at=0 WHERE id=?').run(crypto.createHash('sha256').update(token).digest('hex'), Date.now() + 864e5, id);
  return `/nova-senha?t=${token}`;
}
const siteUrl = req => CANONICAL_HOST ? `https://${CANONICAL_HOST}` : origin(req);
const brl = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dBR = d => d ? d.split('-').reverse().slice(0, 2).join('/') : '';
// Extrato do fiado (da semana ou do mês) por e-mail, com o PIX copia e cola já com o valor.
async function sendChargeMail(c, st) {
  const cfg = getCfg(), charged = st.orders.filter(o => o.fiado?.charged);
  const total = charged.reduce((a, o) => a + o.due_cents, 0);
  if (!total) return false;
  const per = c.cycle === 'mensal' ? 'do mês' : 'da semana';
  const due = charged.map(o => o.fiado.due).sort().pop(), pix = cfg.pix ? pixCode({ key: cfg.pix, name: cfg.pix_name || cfg.name, city: cfg.pix_city, cents: total, txid: `FIADO${c.id}` }) : '';
  const rows = charged.map(o => `<tr><td style="padding:6px 8px;border-bottom:1px solid #e2d3bb">Pedido #${o.code}<br><span style="color:#6c5e52;font-size:12px">${new Date(o.created_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}${o.fiado.overdue ? ' · <b style="color:#a0473a">vencido</b>' : ''}</span></td>
    <td style="padding:6px 8px;border-bottom:1px solid #e2d3bb;font-size:13px">${o.items.map(i => `${i.qty}x ${escAttr(i.name)}`).join('<br>')}</td>
    <td style="padding:6px 8px;border-bottom:1px solid #e2d3bb;text-align:right;white-space:nowrap">${brl(o.due_cents)}${o.paid_cents ? `<br><span style="color:#6c5e52;font-size:12px">de ${brl(o.total_cents)}</span>` : ''}</td></tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:28px 20px;color:#2a1d16;background:#f7f1e7">
    <div style="font-family:Georgia,serif;letter-spacing:6px;color:#94692c;font-size:14px">${escAttr(cfg.name)}</div>
    <h1 style="font-family:Georgia,serif;font-weight:500;font-size:26px;margin:16px 0 6px">Seu fiado ${per}</h1>
    <p style="font-size:15px;line-height:1.6">Oi, ${escAttr(String(c.name).split(' ')[0])}! Segue o resumo dos seus pedidos no fiado.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px;background:#fffdf9">${rows}</table>
    <p style="font-size:18px;margin:18px 0 4px"><b>Total a pagar: ${brl(total)}</b></p>
    <p style="font-size:14px;margin:0 0 18px">Vencimento: <b>${dBR(due)}</b>. Depois disso, o fiado fica bloqueado até o pagamento.</p>
    ${pix ? `<p style="font-size:14px;margin:0 0 6px"><b>PIX copia e cola</b> (já com o valor):</p><p style="font-family:monospace;font-size:12px;word-break:break-all;background:#fff;border:1px solid #e2d3bb;padding:10px">${pix}</p>` : ''}
    <p style="font-size:13px;color:#6c5e52;line-height:1.6">Depois de pagar, mande o comprovante pelo chat do site${CANONICAL_HOST ? `: <a href="https://${CANONICAL_HOST}/conta" style="color:#94692c">${CANONICAL_HOST}/conta</a>` : ''}.</p></div>`;
  const text = `Oi! Seu fiado na ${cfg.name}: ${brl(total)}, vencimento ${dBR(due)}.\n${charged.map(o => `Pedido #${o.code}: ${brl(o.due_cents)}`).join('\n')}${pix ? `\n\nPIX copia e cola:\n${pix}` : ''}`;
  const r = await fetch(RESEND_API_URL, { method: 'POST', headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to: [c.email], subject: `Seu fiado ${per} · ${brl(total)} · vence ${dBR(due)}`, html, text }) });
  if (!r.ok) throw new Error(`Resend respondeu ${r.status}`);
  return true;
}
/* ---------- backup ---------- */
// Cópia consistente do banco (VACUUM INTO funciona com a loja recebendo pedidos ao mesmo tempo).
function snapshotTo(file) { fs.rmSync(file, { force: true }); db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); }
function bodyToFile(req, file, limit) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file); let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { req.destroy(); out.destroy(); reject(new HttpError(413, 'Arquivo grande demais')); } });
    req.on('error', reject); out.on('error', reject); out.on('finish', () => size ? resolve(size) : reject(new HttpError(400, 'Envie o arquivo do backup')));
    req.pipe(out);
  });
}
// .zip sem compressão (fotos e vídeos já são comprimidos), com descritor de dados: dá para mandar enquanto lê.
async function zipTo(res, entries) {
  const write = b => new Promise(r => { if (res.write(b)) r(); else res.once('drain', r); });
  const dos = t => { const d = new Date(t); return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()]; };
  const central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), [tm, dt] = dos(e.file ? fs.statSync(e.file).mtimeMs : Date.now());
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6); h.writeUInt16LE(0, 8); h.writeUInt16LE(tm, 10); h.writeUInt16LE(dt, 12); h.writeUInt16LE(name.length, 26);
    await write(h); await write(name);
    let crc = 0, size = 0;
    if (e.data) { crc = zlib.crc32(e.data); size = e.data.length; await write(e.data); }
    else for await (const c of fs.createReadStream(e.file)) { crc = zlib.crc32(c, crc); size += c.length; await write(c); }
    const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc >>> 0, 4); dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12); await write(dd);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0808, 8); c.writeUInt16LE(0, 10); c.writeUInt16LE(tm, 12); c.writeUInt16LE(dt, 14);
    c.writeUInt32LE(crc >>> 0, 16); c.writeUInt32LE(size, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    central.push(Buffer.concat([c, name])); off += 30 + name.length + size + 16;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  await write(cd); await write(end);
}
// Lê o .zip do backup (também aceita um zip refeito no computador, com ou sem compressão e com uma pasta por fora).
function unzipBackup(file, dest) {
  const fd = fs.openSync(file, 'r');
  try {
    const len = fs.fstatSync(fd).size, tail = Buffer.alloc(Math.min(len, 65557)); fs.readSync(fd, tail, 0, tail.length, len - tail.length);
    const eo = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])); if (eo < 0) bad('Arquivo .zip incompleto ou corrompido');
    const n = tail.readUInt16LE(eo + 10), cdSize = tail.readUInt32LE(eo + 12), cdOff = tail.readUInt32LE(eo + 16);
    const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
    const ents = [];
    for (let p = 0, i = 0; i < n; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) bad('Arquivo .zip corrompido');
      const method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16), csize = cd.readUInt32LE(p + 20), nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32), lo = cd.readUInt32LE(p + 42);
      ents.push({ name: cd.toString('utf8', p + 46, p + 46 + nl).replace(/\\/g, '/'), method, crc, csize, lo }); p += 46 + nl + xl + cl;
    }
    const useful = ents.filter(e => !e.name.startsWith('__MACOSX/') && !e.name.endsWith('/'));
    const db0 = useful.find(e => e.name === 'loja.db' || /^[^/]+\/loja\.db$/.test(e.name)); if (!db0) bad('Esse .zip não tem o loja.db. Envie o backup completo baixado pelo painel.');
    const pre = db0.name.slice(0, -'loja.db'.length), count = { uploads: 0, etiquetas: 0, chat: 0 };
    for (const e of useful) {
      if (!e.name.startsWith(pre)) continue;
      const rel = e.name.slice(pre.length), m = /^(?:(uploads|etiquetas|chat)\/)?([\w.-]+)$/.exec(rel);
      if (!m || (!m[1] && rel !== 'loja.db')) continue; // ignora o LEIA-ME e qualquer outra coisa
      const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, e.lo);
      const raw = Buffer.alloc(e.csize); fs.readSync(fd, raw, 0, e.csize, e.lo + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28));
      const data = e.method === 0 ? raw : e.method === 8 ? zlib.inflateRawSync(raw) : bad('Compressão do .zip não suportada');
      if ((zlib.crc32(data) >>> 0) !== (e.crc >>> 0)) bad(`Arquivo corrompido dentro do .zip: ${rel}`);
      const dir = m[1] ? path.join(dest, m[1]) : dest; fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, m[2]), data); if (m[1]) count[m[1]]++;
    }
    return count;
  } finally { fs.closeSync(fd); }
}
// Confere se o arquivo é um banco desta loja e está íntegro; devolve um resumo para mostrar no painel.
function checkBackupDb(file) {
  let t;
  try { t = new DatabaseSync(file, { readOnly: true }); } catch { bad('O arquivo do banco não abre. Ele pode estar corrompido.'); }
  try {
    const ok = t.prepare('PRAGMA integrity_check').get(); if (Object.values(ok)[0] !== 'ok') bad('O banco do backup está corrompido');
    const tabs = t.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    if (!['orders', 'customers', 'products', 'config'].every(x => tabs.includes(x))) bad('Esse arquivo não é um backup desta loja');
    const n = q => t.prepare(q).get().n;
    return { orders: n('SELECT COUNT(*) n FROM orders'), customers: n('SELECT COUNT(*) n FROM customers'), products: n('SELECT COUNT(*) n FROM products'),
      last_order: t.prepare('SELECT MAX(created_at) m FROM orders').get().m || 0 };
  } finally { t.close(); }
}
function backupInfo() {
  const c = getCfg(), local = fs.readdirSync(BACKUPS).filter(f => /^loja-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse()
    .map(f => ({ f, size: fs.statSync(path.join(BACKUPS, f)).size }));
  const j = v => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
  return { email: c.backup_email, last_mail: c.last_backup_mail, mail_status: c.backup_mail_status, mail_on: MAIL_ON, local,
    on: BACKUP_ON, ok: j(c.backup_ok), err: j(c.backup_err) }; // on/ok/err: envio automático ao painel NOVARE
}
async function sendBackupMail() {
  const c = getCfg(), tmp = path.join(BACKUPS, `.email-${Date.now()}.db`);
  try {
    snapshotTo(tmp);
    const gz = zlib.gzipSync(fs.readFileSync(tmp)), today = brToday();
    if (gz.length > 30 * 1024 * 1024) throw new Error('backup grande demais para e-mail; baixe pelo painel');
    const info = checkBackupDb(tmp);
    const r = await fetch(RESEND_API_URL, { method: 'POST', headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: MAIL_FROM, to: [c.backup_email], subject: `Backup ${c.name} · ${today.split('-').reverse().join('/')}`,
        text: `Backup automático dos dados da loja (${info.orders} pedidos, ${info.customers} clientes, ${info.products} produtos).\n\nGuarde este e-mail. Para restaurar: baixe o anexo e envie como está (não precisa descompactar) em painel > Configurações > Backup > Restaurar backup.\nAs fotos não vão no e-mail; para ter tudo, use "Baixar backup completo" no painel de vez em quando.`,
        attachments: [{ filename: `novare-dados-${today}.db.gz`, content: gz.toString('base64') }] }) });
    if (!r.ok) throw new Error(`Resend respondeu ${r.status}`);
    db.prepare("INSERT INTO config(k,v) VALUES('backup_mail_status',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(`ok ${Date.now()}`);
  } catch (e) {
    db.prepare("INSERT INTO config(k,v) VALUES('backup_mail_status',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(`erro ${Date.now()} ${e.message}`);
    throw e;
  } finally { fs.rmSync(tmp, { force: true }); }
}
// Todo dia: ao virar o dia, uma cópia no servidor (guarda 14); às 23h o e-mail, se houver e-mail cadastrado.
async function dailyBackup() {
  try {
    const p = brParts(Date.now()), today = brToday(), c = getCfg();
    if (c.last_snapshot !== today) {
      db.prepare("UPDATE config SET v=? WHERE k='last_snapshot'").run(today);
      snapshotTo(path.join(BACKUPS, `loja-${today}.db`));
      const all = fs.readdirSync(BACKUPS).filter(f => /^loja-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
      for (const f of all.slice(0, -14)) fs.rmSync(path.join(BACKUPS, f), { force: true });
    }
    if (c.backup_email && MAIL_ON && p.min >= 23 * 60 && c.last_backup_mail !== today) {
      db.prepare("UPDATE config SET v=? WHERE k='last_backup_mail'").run(today);
      await sendBackupMail(); console.log('Backup por e-mail enviado.');
    }
  } catch (e) { console.error('Backup automático:', e.message); }
}
// Toda quarta às 8h (Brasília) manda os extratos. Roda uma vez por dia de cobrança, mesmo se o servidor reiniciar.
async function weeklyCharge() {
  try {
    const p = brParts(Date.now()), today = brToday();
    if (p.wd !== 3 || p.min < CHARGE_MIN || getCfg().last_charge_run === today) return;
    db.prepare("UPDATE config SET v=? WHERE k='last_charge_run'").run(today);
    if (!MAIL_ON) return console.log('Cobrança semanal: e-mail desligado, só o painel mostra.');
    let n = 0;
    for (const c of db.prepare("SELECT * FROM customers WHERE id IN (SELECT DISTINCT customer_id FROM orders WHERE pay='Fiado' AND paid=0 AND status<>'Cancelado')").all()) {
      if (noEmail(c)) continue;
      const st = fiadoState(c.id); // só quem tem algo cobrado hoje ou vencido (o mensal não recebe toda quarta)
      if (!st.orders.some(o => o.fiado?.overdue || (o.fiado?.charged && o.fiado.charge === today))) continue;
      try { if (await sendChargeMail(c, st)) n++; } catch (e) { console.error('Cobrança de', c.id, e.message); }
    }
    console.log(`Cobrança semanal: ${n} e-mail(s) enviados.`);
  } catch (e) { console.error('Cobrança semanal:', e.message); }
}

/* ---------- backup ---------- */
// Cópia consistente do banco (mesmo com a loja funcionando), compactada.
function dbSnapshot() {
  const tmp = path.join(DATA_DIR, `backup-${process.pid}-${Date.now()}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    return zlib.gzipSync(fs.readFileSync(tmp));
  } finally { fs.rmSync(tmp, { force: true }); }
}
const setCfg = (k, v) => db.prepare('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
async function sendBackup() {
  const gz = dbSnapshot();
  const r = await fetch(`${PAINEL_URL}/api/site/backup`, { method: 'POST', body: gz,
    headers: { Authorization: `Bearer ${PAINEL_TOKEN}`, 'Content-Type': 'application/gzip', 'X-Arquivo': `loja-${brToday()}.db.gz` } });
  if (!r.ok) throw new Error(`painel respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
  setCfg('backup_ok', JSON.stringify({ at: Date.now(), bytes: gz.length }));
  setCfg('backup_err', '');
}
// Envio ao painel NOVARE: uma vez por dia, a partir das 3h (Brasília). Se falhar, tenta de novo a cada hora naquele dia.
let backupTry = 0;
async function panelBackup() {
  if (!BACKUP_ON) return;
  const p = brParts(Date.now()), today = brToday();
  if (p.min < 3 * 60 || getCfg().backup_day === today || Date.now() - backupTry < 3600e3) return;
  backupTry = Date.now();
  try { await sendBackup(); setCfg('backup_day', today); console.log('Backup enviado ao painel.'); }
  catch (e) { setCfg('backup_err', JSON.stringify({ at: Date.now(), msg: String(e.message).slice(0, 300) })); console.error('Backup:', e.message); }
}

async function sendResetMail(c, base) {
  const cfg = getCfg(), link = base + newResetLink(c.id), first = String(c.name).split(' ')[0];
  const html = `<div style="font-family:Georgia,serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#2a1d16;background:#f7f1e7">
    <div style="letter-spacing:6px;color:#94692c;font-size:14px">${escAttr(cfg.name)}</div>
    <h1 style="font-weight:500;font-size:28px;margin:18px 0 8px">Crie sua nova senha</h1>
    <p style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">Oi, ${escAttr(first)}! Recebemos um pedido para criar uma nova senha na sua conta. Clique no botão e escolha a senha:</p>
    <p style="margin:24px 0"><a href="${escAttr(link)}" style="background:#2a1d16;color:#f7f1e7;padding:14px 26px;text-decoration:none;font-family:Arial,sans-serif;font-size:15px;display:inline-block">Criar nova senha</a></p>
    <p style="font-family:Arial,sans-serif;font-size:13px;color:#6c5e52;line-height:1.6">O link vale por 24 horas e só pode ser usado uma vez. Se não foi você que pediu, é só ignorar este e-mail: sua senha continua a mesma.</p></div>`;
  const text = `Oi, ${first}! Para criar uma nova senha na ${cfg.name}, abra este link: ${link}\n\nO link vale por 24 horas e só pode ser usado uma vez. Se não foi você que pediu, ignore este e-mail.`;
  const r = await fetch(RESEND_API_URL, {
    method: 'POST', headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to: [c.email], subject: `Crie sua nova senha · ${cfg.name}`, html, text }),
  });
  if (!r.ok) throw new Error(`Resend respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
}
function origin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || (SECURE_COOKIE ? 'https' : 'http')).split(',')[0].trim();
  return `${proto}://${host}`;
}
function serveShop(req, res, pathname) {
  let tpl;
  try { tpl = loadPublic(path.join(PUBLIC, 'index.html')).data.toString(); } catch { return send(res, 500, 'Erro'); }
  const cfg = getCfg(), o = origin(req);
  const prods = db.prepare('SELECT id,name,description,images FROM products WHERE active=1 ORDER BY position, id').all();
  let title = `${cfg.name} · ${cfg.drop}`, desc = 'Bolsas escolhidas com carinho, para acompanhar o seu dia a dia.', img = '', status = 200;
  const firstPhoto = p => parseImgs(p.images).find(u => u.startsWith('/img/')) || '';
  let m;
  if ((m = /^\/bolsa\/(\d+)$/.exec(pathname))) {
    const p = prods.find(x => x.id === +m[1]);
    if (p) { title = `${p.name} · ${cfg.name}`; desc = p.description.replace(/\s+/g, ' ').slice(0, 180) || desc; img = firstPhoto(p); }
    else status = 404;
  } else if ((m = /^\/categoria\/(\d+)$/.exec(pathname))) {
    const c = db.prepare('SELECT * FROM categories WHERE id=?').get(+m[1]);
    if (c) { title = `${c.name} · ${cfg.name}`; img = firstPhoto(prods.find(p => db.prepare('SELECT 1 FROM products WHERE id=? AND category_id=?').get(p.id, c.id)) || {}); }
  }
  if (!img) img = prods.map(firstPhoto).find(Boolean) || '';
  // A miniatura (JPEG pequeno) é o formato que o WhatsApp mostra melhor.
  const imgUrl = img ? o + (fs.existsSync(path.join(UPLOADS, thumbOf(img).slice(5))) ? thumbOf(img) : img) : '';
  const meta = [
    `<meta name="description" content="${escAttr(desc)}">`,
    `<meta property="og:type" content="website">`, `<meta property="og:site_name" content="${escAttr(cfg.name)}">`,
    `<meta property="og:title" content="${escAttr(title)}">`, `<meta property="og:description" content="${escAttr(desc)}">`,
    `<meta property="og:url" content="${escAttr(o + pathname)}">`,
    ...(imgUrl ? [`<meta property="og:image" content="${escAttr(imgUrl)}">`, `<meta name="twitter:card" content="summary_large_image">`] : []),
  ].join('\n');
  const html = tpl.replace(/<title>[^<]*<\/title>/, `<title>${escAttr(title)}</title>`).replace('<!--META-->', meta);
  let data = Buffer.from(html);
  const head = { ...HEADERS, 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
  if (gzipOk(req)) { data = zlib.gzipSync(data); head['Content-Encoding'] = 'gzip'; }
  res.writeHead(status, head); res.end(data);
}

const SHOP_RE = /^\/(|bolsa\/\d+|categoria\/\d+|entrar|cadastro|conta|nova-senha)$/;
const ADMIN_PAGES = { '/painel': 'painel.html', '/painel/produto': 'editor.html', '/painel/pedido': 'pedido.html', '/painel/fiado': 'fiado.html', '/painel/venda': 'venda.html', '/painel/cliente': 'cliente.html' };
function serveStatic(req, res, pathname) {
  let m;
  if ((m = THUMB_RE.exec(pathname))) { // miniatura; se ainda não existir, vai a foto original
    const t = path.join(UPLOADS, `${m[1]}-t.jpg`);
    if (fs.existsSync(t)) return serveUpload(res, t);
    const orig = ['jpg', 'png', 'webp'].map(e => path.join(UPLOADS, `${m[1]}.${e}`)).find(f => fs.existsSync(f));
    if (orig) res.setHeader('X-Thumb-Fallback', '1');
    return orig ? serveUpload(res, orig, 'no-cache') : send(res, 404, 'Não encontrado');
  }
  if (pathname.startsWith('/img/') || pathname.startsWith('/vid/')) {
    if (!MEDIA_RE.test(pathname)) return send(res, 404, 'Não encontrado');
    const file = path.join(UPLOADS, pathname.slice(5));
    return pathname.startsWith('/vid/') ? serveVideo(req, res, file) : serveUpload(res, file);
  }
  if (SHOP_RE.test(pathname)) return serveShop(req, res, pathname);
  const p = ADMIN_PAGES[pathname] ? '/' + ADMIN_PAGES[pathname] : pathname;
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep) || p === '/index.html') return send(res, 404, 'Não encontrado');
  servePublic(req, res, file);
}

http.createServer(async (req, res) => {
  if (CANONICAL_HOST && (req.method === 'GET' || req.method === 'HEAD')) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
    if (host && host !== CANONICAL_HOST && !host.startsWith('localhost') && !/^[\d.]+$/.test(host)) {
      res.writeHead(301, { Location: `https://${CANONICAL_HOST}${req.url}` });
      return res.end();
    }
  }
  let url;
  try { url = new URL(req.url, 'http://x'); decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Endereço inválido'); }
  const fn = routes[`${req.method} ${url.pathname}`];
  if (!fn) {
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Rota não encontrada' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Método não permitido');
    return serveStatic(req, res, decodeURIComponent(url.pathname));
  }
  try {
    if (url.pathname.startsWith('/api/admin') && !isAdmin(req)) throw new HttpError(401, 'Faça login no painel');
    const out = await fn(req, res, url);
    if (!res.headersSent) send(res, 200, out);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.code, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Erro interno' });
  }
}).listen(PORT, () => {
  console.log(`Loja no ar: http://localhost:${PORT}  ·  painel: http://localhost:${PORT}/painel`);
  console.log(`Banco de dados em: ${path.join(DATA_DIR, 'loja.db')}`);
  console.log(MAIL_ON ? `E-mail de nova senha: ligado (${MAIL_FROM})` : 'E-mail de nova senha: desligado (defina RESEND_API_KEY e MAIL_FROM para ligar)');
  if (!STORAGE_OK) console.warn('ATENÇÃO: rodando no Railway SEM volume. Pedidos, produtos, fotos, clientes e configurações serão apagados no próximo deploy. Anexe um volume ao serviço.');
  cleanUploads();
  cleanLabels();
  // Chat: apaga arquivos enviados que não foram para nenhuma mensagem (mais de 1 dia).
  try { for (const f of fs.readdirSync(CHATF)) { const full = path.join(CHATF, f);
    if (Date.now() - fs.statSync(full).mtimeMs > 864e5 && !db.prepare('SELECT 1 FROM chat_msgs WHERE file=?').get(f)) fs.rmSync(full, { force: true }); } } catch {}
  weeklyCharge(); setInterval(weeklyCharge, 60e3);
  console.log(BACKUP_ON ? `Backup automático: ligado (para ${PAINEL_URL})` : 'Backup automático: desligado (defina PAINEL_URL e PAINEL_TOKEN para ligar)');
  setInterval(panelBackup, 5 * 60e3); setTimeout(panelBackup, 60e3);
  dailyBackup(); setInterval(dailyBackup, 60e3);
});
