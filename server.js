// Loja de drop: servidor próprio, sem dependências externas.
// Requer Node 22.13+ (usa o SQLite embutido do Node).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
// No Railway, o volume anexado ao serviço é usado automaticamente, seja qual for o caminho dele.
const RAILWAY_VOLUME = process.env.RAILWAY_VOLUME_MOUNT_PATH || '';
const ON_RAILWAY = !!(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_ENVIRONMENT_NAME);
const DATA_DIR = RAILWAY_VOLUME || process.env.DATA_DIR || path.join(__dirname, 'data');
const STORAGE_OK = !ON_RAILWAY || !!RAILWAY_VOLUME;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECURE_COOKIE = process.env.SECURE_COOKIE === '1';
const PUBLIC = path.join(__dirname, 'public');
const STATUS = ['Aguardando pagamento', 'Pago', 'Enviado', 'Entregue', 'Cancelado'];
const TYPES = ['tee', 'hoodie', 'cap', 'shorts'];

if (!ADMIN_PASSWORD) {
  console.error('Defina a senha do painel: ADMIN_PASSWORD=suasenha node server.js');
  process.exit(1);
}
fs.mkdirSync(DATA_DIR, { recursive: true });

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
CREATE TABLE IF NOT EXISTS orders(
  code TEXT PRIMARY KEY, created_at INTEGER NOT NULL, name TEXT NOT NULL, whatsapp TEXT NOT NULL,
  email TEXT, cep TEXT NOT NULL, address TEXT NOT NULL, pay TEXT NOT NULL,
  ship_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS order_items(
  order_code TEXT NOT NULL REFERENCES orders(code), product_id INTEGER NOT NULL,
  name TEXT NOT NULL, size TEXT NOT NULL, qty INTEGER NOT NULL, price_cents INTEGER NOT NULL);
`);

const DEFAULT_CFG = { name: 'NOVARE COLLECTION', drop: 'Drop Verão 26', date: '', pix: '', whatsapp: '', ship_cents: '1990' };
for (const [k, v] of Object.entries(DEFAULT_CFG)) db.prepare('INSERT OR IGNORE INTO config(k,v) VALUES(?,?)').run(k, v);

// Produtos iniciais só na primeira execução (banco vazio). Edite pelo painel.
if (db.prepare('SELECT COUNT(*) n FROM products').get().n === 0) {
  const seed = [
    ['Camiseta Box Logo', 'tee', '#111111', 14990, { P: 10, M: 15, G: 12, GG: 5 }],
    ['Moletom Heavy', 'hoodie', '#ff3b1f', 32990, { P: 5, M: 8, G: 7, GG: 3 }],
    ['Boné Six Panel', 'cap', '#f3f1ee', 11990, { U: 20 }],
    ['Bermuda Nylon', 'shorts', '#2f3a2f', 18990, { P: 4, M: 6, G: 5, GG: 2 }],
  ];
  seed.forEach(([name, type, color, price, st], i) => {
    const { lastInsertRowid: id } = db.prepare('INSERT INTO products(name,type,color,price_cents,position) VALUES(?,?,?,?,?)').run(name, type, color, price, i);
    for (const [s, q] of Object.entries(st)) db.prepare('INSERT INTO stock(product_id,size,qty) VALUES(?,?,?)').run(id, s, q);
  });
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const getCfg = () => Object.fromEntries(db.prepare('SELECT k,v FROM config').all().map(r => [r.k, r.v]));
function getProducts(all) {
  const ps = db.prepare(`SELECT * FROM products ${all ? '' : 'WHERE active=1'} ORDER BY position, id`).all();
  const st = db.prepare('SELECT * FROM stock WHERE product_id=? ORDER BY rowid');
  return ps.map(p => ({
    id: p.id, name: p.name, type: p.type, color: p.color, price_cents: p.price_cents, active: !!p.active,
    stock: st.all(p.id).map(s => ({ size: s.size, qty: s.qty, sold: s.sold })),
  }));
}
function getOrders() {
  const os = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all();
  const it = db.prepare('SELECT product_id,name,size,qty,price_cents FROM order_items WHERE order_code=?');
  return os.map(o => ({ ...o, items: it.all(o.code) }));
}
const dropOpen = cfg => !cfg.date || new Date(cfg.date) <= new Date();

/* ---------- sessão do painel ---------- */
const SECRET = (() => {
  const f = path.join(DATA_DIR, '.secret');
  try { return fs.readFileSync(f, 'utf8'); } catch { const s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, s, { mode: 0o600 }); return s; }
})();
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
function makeToken() { const exp = Date.now() + 7 * 864e5; return `${exp}.${sign(String(exp))}`; }
function isAdmin(req) {
  const m = /(?:^|;\s*)adm=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  const [exp, sig] = decodeURIComponent(m[1]).split('.');
  if (!exp || !sig || +exp < Date.now()) return false;
  const good = sign(exp);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
const loginTries = new Map();
function passOk(p) {
  const a = crypto.createHash('sha256').update(String(p)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

/* ---------- http ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
function send(res, code, body, extra = {}) {
  const json = typeof body !== 'string';
  res.writeHead(code, { ...HEADERS, 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(json ? JSON.stringify(body) : body);
}
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = msg => { throw new HttpError(400, msg); };
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 64e3) { reject(new HttpError(413, 'Requisição grande demais')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(new HttpError(400, 'JSON inválido')); } });
    req.on('error', reject);
  });
}
const str = (v, max, req = true) => { const s = String(v ?? '').trim(); if (req && !s) bad('Preencha todos os campos obrigatórios'); return s.slice(0, max); };
function newCode() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c;
  do { c = 'DRP-' + Array.from(crypto.randomBytes(5), b => a[b % a.length]).join(''); }
  while (db.prepare('SELECT 1 FROM orders WHERE code=?').get(c));
  return c;
}
function changeStock(code, dir) { // dir -1 devolve, +1 retira
  for (const i of db.prepare('SELECT * FROM order_items WHERE order_code=?').all(code))
    db.prepare('UPDATE stock SET qty=MAX(0,qty-?), sold=MAX(0,sold+?) WHERE product_id=? AND size=?').run(dir * i.qty, dir * i.qty, i.product_id, i.size);
}

const routes = {
  'GET /api/store': () => {
    const c = getCfg();
    return { cfg: { name: c.name, drop: c.drop, date: c.date, whatsapp: c.whatsapp, ship_cents: +c.ship_cents, open: dropOpen(c) }, products: getProducts(false) };
  },

  'POST /api/orders': async req => {
    const b = await readJson(req);
    const cfg = getCfg();
    if (!dropOpen(cfg)) bad('O drop ainda não abriu');
    const pay = b.pay === 'WhatsApp' ? 'WhatsApp' : 'PIX';
    const o = { name: str(b.name, 120), whatsapp: str(b.whatsapp, 30), email: str(b.email, 120, false), cep: str(b.cep, 12), address: str(b.address, 300) };
    if (!/\d{8,}/.test(o.whatsapp.replace(/\D/g, ''))) bad('WhatsApp inválido');
    if (!/^\d{8}$/.test(o.cep.replace(/\D/g, ''))) bad('CEP inválido');
    const items = Array.isArray(b.items) ? b.items.slice(0, 30) : [];
    if (!items.length) bad('Carrinho vazio');
    return tx(() => {
      const lines = [];
      for (const it of items) {
        const qty = Math.floor(+it.qty);
        if (!(qty >= 1 && qty <= 20)) bad('Quantidade inválida');
        const p = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(+it.id);
        const s = p && db.prepare('SELECT * FROM stock WHERE product_id=? AND size=?').get(p.id, String(it.size));
        if (!p || !s) bad('Produto indisponível');
        if (s.qty < qty) throw new HttpError(409, `Estoque acabou: ${p.name} (${s.size}). Restam ${s.qty}.`);
        db.prepare('UPDATE stock SET qty=qty-?, sold=sold+? WHERE product_id=? AND size=?').run(qty, qty, p.id, s.size);
        lines.push({ product_id: p.id, name: p.name, size: s.size, qty, price_cents: p.price_cents });
      }
      const ship = +cfg.ship_cents || 0;
      const total = lines.reduce((a, l) => a + l.qty * l.price_cents, 0) + ship;
      const code = newCode();
      db.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(code, Date.now(), o.name, o.whatsapp, o.email, o.cep.replace(/\D/g, ''), o.address, pay, ship, total, STATUS[0]);
      for (const l of lines) db.prepare('INSERT INTO order_items VALUES(?,?,?,?,?,?)').run(code, l.product_id, l.name, l.size, l.qty, l.price_cents);
      return { code, total_cents: total, pay, pix: cfg.pix, whatsapp: cfg.whatsapp };
    });
  },

  'POST /api/login': async (req, res) => {
    const ip = req.socket.remoteAddress;
    const t = loginTries.get(ip) || { n: 0, at: 0 };
    if (t.n >= 5 && Date.now() - t.at < 15 * 60e3) throw new HttpError(429, 'Muitas tentativas. Espere 15 minutos.');
    const b = await readJson(req);
    if (!passOk(b.password || '')) { loginTries.set(ip, { n: t.n + 1, at: Date.now() }); throw new HttpError(401, 'Senha incorreta'); }
    loginTries.delete(ip);
    res.setHeader('Set-Cookie', `adm=${encodeURIComponent(makeToken())}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${SECURE_COOKIE ? '; Secure' : ''}`);
    return { ok: true };
  },
  'POST /api/logout': (req, res) => { res.setHeader('Set-Cookie', 'adm=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); return { ok: true }; },

  'GET /api/admin': () => ({ cfg: getCfg(), products: getProducts(true), orders: getOrders(), status: STATUS, storage: { ok: STORAGE_OK, dir: DATA_DIR } }),

  'PATCH /api/admin/orders': async req => {
    const b = await readJson(req);
    if (!STATUS.includes(b.status)) bad('Status inválido');
    return tx(() => {
      const o = db.prepare('SELECT * FROM orders WHERE code=?').get(String(b.code));
      if (!o) throw new HttpError(404, 'Pedido não encontrado');
      if (b.status === 'Cancelado' && o.status !== 'Cancelado') changeStock(o.code, -1);
      if (o.status === 'Cancelado' && b.status !== 'Cancelado') changeStock(o.code, 1);
      db.prepare('UPDATE orders SET status=? WHERE code=?').run(b.status, o.code);
      return { ok: true };
    });
  },

  'PUT /api/admin/products': async req => {
    const b = await readJson(req);
    const name = str(b.name, 80), type = TYPES.includes(b.type) ? b.type : 'tee';
    const color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#888888';
    const price = Math.round(+b.price_cents); if (!(price >= 0)) bad('Preço inválido');
    const stock = Array.isArray(b.stock) ? b.stock.slice(0, 12) : [];
    return tx(() => {
      let id = +b.id;
      if (id) {
        if (!db.prepare('SELECT 1 FROM products WHERE id=?').get(id)) throw new HttpError(404, 'Produto não encontrado');
        db.prepare('UPDATE products SET name=?,type=?,color=?,price_cents=?,active=? WHERE id=?').run(name, type, color, price, b.active === false ? 0 : 1, id);
      } else {
        const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM products').get().p;
        id = Number(db.prepare('INSERT INTO products(name,type,color,price_cents,position) VALUES(?,?,?,?,?)').run(name, type, color, price, pos).lastInsertRowid);
      }
      for (const s of stock) {
        const size = str(s.size, 6), qty = Math.max(0, Math.floor(+s.qty || 0));
        db.prepare('INSERT INTO stock(product_id,size,qty) VALUES(?,?,?) ON CONFLICT(product_id,size) DO UPDATE SET qty=excluded.qty').run(id, size, qty);
      }
      return { id };
    });
  },

  'DELETE /api/admin/products': async req => {
    const id = Math.floor(+(await readJson(req)).id);
    return tx(() => {
      if (!db.prepare('SELECT 1 FROM products WHERE id=?').get(id)) throw new HttpError(404, 'Produto não encontrado');
      // Os pedidos antigos guardam nome, tamanho e preço da peça, então continuam completos.
      db.prepare('DELETE FROM stock WHERE product_id=?').run(id);
      db.prepare('DELETE FROM products WHERE id=?').run(id);
      return { ok: true };
    });
  },

  'PUT /api/admin/config': async req => {
    const b = await readJson(req);
    const v = {
      name: str(b.name, 40), drop: str(b.drop, 60), date: str(b.date, 30, false), pix: str(b.pix, 120, false),
      whatsapp: str(b.whatsapp, 30, false), ship_cents: String(Math.max(0, Math.round(+b.ship_cents || 0))),
    };
    if (v.date && isNaN(new Date(v.date))) bad('Data inválida');
    tx(() => { for (const [k, x] of Object.entries(v)) db.prepare('INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, x); });
    return { ok: true };
  },

  'GET /api/admin/orders.csv': (req, res) => {
    const q = v => '"' + String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1") + '"';
    const rows = [['codigo', 'data', 'cliente', 'whatsapp', 'email', 'cep', 'endereco', 'itens', 'total', 'pagamento', 'status']]
      .concat(getOrders().map(o => [o.code, new Date(o.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }), o.name, o.whatsapp, o.email, o.cep, o.address,
        o.items.map(i => `${i.qty}x ${i.name} ${i.size}`).join(' | '), (o.total_cents / 100).toFixed(2).replace('.', ','), o.pay, o.status]));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="pedidos.csv"', 'Cache-Control': 'no-store' });
    res.end('﻿' + rows.map(r => r.map(q).join(';')).join('\r\n'));
  },
};

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/' || p === '/painel') p = p === '/' ? '/index.html' : '/painel.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Não encontrado');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Não encontrado');
    res.writeHead(200, { ...HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const key = `${req.method} ${url.pathname}`;
  const fn = routes[key];
  if (!fn) {
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Rota não encontrada' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Método não permitido');
    return serveStatic(req, res);
  }
  try {
    if (url.pathname.startsWith('/api/admin') && !isAdmin(req)) throw new HttpError(401, 'Faça login no painel');
    if (req.method !== 'GET' && req.headers['content-type'] && !req.headers['content-type'].startsWith('application/json')) throw new HttpError(415, 'Use JSON');
    const out = await fn(req, res);
    if (!res.headersSent) send(res, 200, out);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.code, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Erro interno' });
  }
}).listen(PORT, () => {
  console.log(`Loja no ar: http://localhost:${PORT}  ·  painel: http://localhost:${PORT}/painel`);
  console.log(`Banco de dados em: ${path.join(DATA_DIR, 'loja.db')}`);
  if (!STORAGE_OK) console.warn('ATENÇÃO: rodando no Railway SEM volume. Pedidos e configurações serão apagados no próximo deploy. Anexe um volume ao serviço.');
});
