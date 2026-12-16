// Loja de drop de bolsas: servidor próprio, sem dependências externas.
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
const UPLOADS = path.join(DATA_DIR, 'uploads');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECURE_COOKIE = process.env.SECURE_COOKIE === '1';
const PUBLIC = path.join(__dirname, 'public');
const STATUS = ['Aguardando pagamento', 'Pago', 'Enviado', 'Entregue', 'Cancelado'];
// Fotos ficam em /img/..., vídeos em /vid/... (os dois na pasta uploads do volume).
const MEDIA_RE = /^\/(img\/[a-f0-9]{32}\.(jpg|png|webp)|vid\/[a-f0-9]{32}\.(mp4|webm|mov))$/;
const MAX_PHOTOS = 8, MAX_VIDEOS = 2;
const PHOTO_LIMIT = 8 * 1024 * 1024, VIDEO_LIMIT = 60 * 1024 * 1024;

if (!ADMIN_PASSWORD) {
  console.error('Defina a senha do painel: ADMIN_PASSWORD=suasenha node server.js');
  process.exit(1);
}
fs.mkdirSync(UPLOADS, { recursive: true });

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
CREATE TABLE IF NOT EXISTS orders(
  code TEXT PRIMARY KEY, created_at INTEGER NOT NULL, name TEXT NOT NULL, whatsapp TEXT NOT NULL,
  email TEXT, cep TEXT NOT NULL, address TEXT NOT NULL, pay TEXT NOT NULL,
  ship_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS order_items(
  order_code TEXT NOT NULL REFERENCES orders(code), product_id INTEGER NOT NULL,
  name TEXT NOT NULL, size TEXT NOT NULL, qty INTEGER NOT NULL, price_cents INTEGER NOT NULL);
`);
// Colunas novas (bancos criados antes delas ganham as colunas sem perder nada).
{
  const have = db.prepare('PRAGMA table_info(products)').all().map(c => c.name);
  for (const [col, def] of [['description', "TEXT NOT NULL DEFAULT ''"], ['material', "TEXT NOT NULL DEFAULT ''"], ['dimensions', "TEXT NOT NULL DEFAULT ''"], ['images', "TEXT NOT NULL DEFAULT '[]'"]])
    if (!have.includes(col)) db.exec(`ALTER TABLE products ADD COLUMN ${col} ${def}`);
  if (!have.includes('cost_cents')) db.exec('ALTER TABLE products ADD COLUMN cost_cents INTEGER NOT NULL DEFAULT 0');
  if (!have.includes('category_id')) db.exec('ALTER TABLE products ADD COLUMN category_id INTEGER');
  // Estoque ilimitado por variação.
  if (!db.prepare('PRAGMA table_info(stock)').all().some(c => c.name === 'unlimited')) db.exec('ALTER TABLE stock ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0');
  // Custo de cada item no momento da venda, para calcular o lucro.
  if (!db.prepare('PRAGMA table_info(order_items)').all().some(c => c.name === 'cost_cents')) db.exec('ALTER TABLE order_items ADD COLUMN cost_cents INTEGER NOT NULL DEFAULT 0');
}

const DEFAULT_CFG = { name: 'NOVARE COLLECTION', drop: 'Drop Verão 26', date: '', pix: '', whatsapp: '' };
for (const [k, v] of Object.entries(DEFAULT_CFG)) db.prepare('INSERT OR IGNORE INTO config(k,v) VALUES(?,?)').run(k, v);

// Produtos de exemplo só na primeira execução (banco vazio). Edite ou exclua pelo painel.
if (db.prepare('SELECT COUNT(*) n FROM products').get().n === 0) {
  const seed = [
    ['Bolsa Tote Couro', 'tote', '#8a4b2d', 38990, 'Tote ampla com alças reforçadas, cabe notebook de 14". Forro interno com bolso de zíper.', { Caramelo: 6, Preto: 8 }],
    ['Transversal Mini', 'transversal', '#111111', 22990, 'Compacta, com alça regulável e fecho magnético. Cabe celular, carteira e chaves.', { Único: 12 }],
    ['Mochila Urbana', 'mochila', '#2f3a2f', 34990, 'Mochila com bolso frontal, compartimento acolchoado e alças ajustáveis.', { Único: 7 }],
    ['Clutch Noite', 'clutch', '#ff3b1f', 17990, 'Clutch de mão com alça de corrente removível.', { Único: 10 }],
  ];
  seed.forEach(([name, type, color, price, desc, st], i) => {
    const { lastInsertRowid: id } = db.prepare('INSERT INTO products(name,type,color,price_cents,position,description) VALUES(?,?,?,?,?,?)').run(name, type, color, price, i, desc);
    for (const [s, q] of Object.entries(st)) db.prepare('INSERT INTO stock(product_id,size,qty) VALUES(?,?,?)').run(id, s, q);
  });
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const getCfg = () => Object.fromEntries(db.prepare('SELECT k,v FROM config').all().map(r => [r.k, r.v]));
const parseImgs = s => { try { const a = JSON.parse(s); return Array.isArray(a) ? a.filter(x => MEDIA_RE.test(x)) : []; } catch { return []; } };
function getProducts(all) {
  const ps = db.prepare(`SELECT * FROM products ${all ? '' : 'WHERE active=1'} ORDER BY position, id`).all();
  const st = db.prepare('SELECT * FROM stock WHERE product_id=? ORDER BY rowid');
  return ps.map(p => ({
    id: p.id, name: p.name, category_id: p.category_id ?? null, price_cents: p.price_cents, active: !!p.active,
    description: p.description, images: parseImgs(p.images),
    ...(all ? { cost_cents: p.cost_cents } : {}), // o custo só vai para o painel, nunca para a loja
    stock: st.all(p.id).map(s => ({ size: s.size, qty: s.unlimited ? 0 : s.qty, sold: s.sold, unlimited: !!s.unlimited })),
  }));
}
function getOrders() {
  const os = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all();
  const it = db.prepare('SELECT product_id,name,size,qty,price_cents,cost_cents FROM order_items WHERE order_code=?');
  return os.map(o => ({ ...o, items: it.all(o.code) }));
}
const getCategories = () => db.prepare('SELECT id,name FROM categories ORDER BY position, id').all();
const dropOpen = cfg => !cfg.date || new Date(cfg.date) <= new Date();

// Apaga fotos que nenhum produto usa mais (com mais de 1 hora, para não pegar envios em andamento).
function cleanUploads() {
  try {
    const used = new Set(db.prepare('SELECT images FROM products').all().flatMap(r => parseImgs(r.images)).map(u => u.slice(5)));
    for (const f of fs.readdirSync(UPLOADS)) {
      const full = path.join(UPLOADS, f);
      if (!used.has(f) && Date.now() - fs.statSync(full).mtimeMs > 3600e3) fs.unlinkSync(full);
    }
  } catch (e) { console.error('Limpeza de fotos:', e.message); }
}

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
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.ico': 'image/x-icon' };
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
function send(res, code, body, extra = {}) {
  const json = typeof body !== 'string';
  res.writeHead(code, { ...HEADERS, 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(json ? JSON.stringify(body) : body);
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
const str = (v, max, req = true) => { const s = String(v ?? '').trim(); if (req && !s) bad('Preencha todos os campos obrigatórios'); return s.slice(0, max); };
function newCode() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c;
  do { c = 'NVR-' + Array.from(crypto.randomBytes(5), b => a[b % a.length]).join(''); }
  while (db.prepare('SELECT 1 FROM orders WHERE code=?').get(c));
  return c;
}
function changeStock(code, dir) { // dir -1 devolve, +1 retira
  for (const i of db.prepare('SELECT * FROM order_items WHERE order_code=?').all(code))
    db.prepare('UPDATE stock SET qty=CASE WHEN unlimited THEN qty ELSE MAX(0,qty-?) END, sold=MAX(0,sold+?) WHERE product_id=? AND size=?').run(dir * i.qty, dir * i.qty, i.product_id, i.size);
}

const routes = {
  'GET /api/store': () => {
    const c = getCfg();
    return { cfg: { name: c.name, drop: c.drop, date: c.date, whatsapp: c.whatsapp, open: dropOpen(c) }, categories: getCategories(), products: getProducts(false) };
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
        if (!p || !s) bad('Produto indisponível. Recarregue a página.');
        if (!s.unlimited && s.qty < qty) throw new HttpError(409, `Estoque acabou: ${p.name} (${s.size}). Restam ${s.qty}.`);
        db.prepare('UPDATE stock SET qty=CASE WHEN unlimited THEN qty ELSE qty-? END, sold=sold+? WHERE product_id=? AND size=?').run(qty, qty, p.id, s.size);
        lines.push({ product_id: p.id, name: p.name, size: s.size, qty, price_cents: p.price_cents, cost_cents: p.cost_cents });
      }
      const total = lines.reduce((a, l) => a + l.qty * l.price_cents, 0);
      const code = newCode();
      db.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(code, Date.now(), o.name, o.whatsapp, o.email, o.cep.replace(/\D/g, ''), o.address, pay, 0, total, STATUS[0]);
      for (const l of lines) db.prepare('INSERT INTO order_items(order_code,product_id,name,size,qty,price_cents,cost_cents) VALUES(?,?,?,?,?,?,?)').run(code, l.product_id, l.name, l.size, l.qty, l.price_cents, l.cost_cents);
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

  'GET /api/admin': () => ({ cfg: getCfg(), products: getProducts(true), orders: getOrders(), status: STATUS, categories: getCategories(), storage: { ok: STORAGE_OK, dir: DATA_DIR } }),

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

  // Recebe uma foto (JPEG/PNG/WebP, até 8 MB) ou um vídeo (MP4/WebM/MOV, até 60 MB) e devolve o endereço.
  'POST /api/admin/upload': async req => {
    const isVideo = (req.headers['content-type'] || '').startsWith('video/');
    const buf = await readBody(req, isVideo ? VIDEO_LIMIT : PHOTO_LIMIT);
    let ext = '';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = 'jpg';
    else if (buf.subarray(0, 4).toString('hex') === '89504e47') ext = 'png';
    else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
    else if (buf.subarray(4, 8).toString() === 'ftyp') ext = buf.subarray(8, 12).toString() === 'qt  ' ? 'mov' : 'mp4';
    else if (buf.subarray(0, 4).toString('hex') === '1a45dfa3') ext = 'webm';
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
    const variants = (Array.isArray(b.stock) ? b.stock : []).slice(0, 20).map(s => ({ size: str(s.size, 40), qty: Math.max(0, Math.floor(+s.qty || 0)), unlimited: s.unlimited ? 1 : 0 }));
    if (!variants.length) bad('Cadastre pelo menos uma variação');
    if (new Set(variants.map(v => v.size.toLowerCase())).size !== variants.length) bad('Há variações com o mesmo nome');
    const out = tx(() => {
      let id = +b.id;
      if (id) {
        if (!db.prepare('SELECT 1 FROM products WHERE id=?').get(id)) throw new HttpError(404, 'Produto não encontrado');
        db.prepare('UPDATE products SET name=?,category_id=?,price_cents=?,cost_cents=?,active=?,description=?,images=? WHERE id=?')
          .run(name, category, price, cost, b.active === false ? 0 : 1, description, images, id);
      } else {
        const pos = db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM products').get().p;
        id = Number(db.prepare("INSERT INTO products(name,type,color,category_id,price_cents,cost_cents,position,active,description,images) VALUES(?,'tote','#888888',?,?,?,?,?,?,?)")
          .run(name, category, price, cost, pos, b.active === false ? 0 : 1, description, images).lastInsertRowid);
      }
      const keep = variants.map(v => v.size);
      for (const s of db.prepare('SELECT size FROM stock WHERE product_id=?').all(id))
        if (!keep.includes(s.size)) db.prepare('DELETE FROM stock WHERE product_id=? AND size=?').run(id, s.size);
      for (const v of variants)
        db.prepare('INSERT INTO stock(product_id,size,qty,unlimited) VALUES(?,?,?,?) ON CONFLICT(product_id,size) DO UPDATE SET qty=excluded.qty, unlimited=excluded.unlimited').run(id, v.size, v.qty, v.unlimited);
      return { id };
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

  'PUT /api/admin/config': async req => {
    const b = await readJson(req);
    const v = { name: str(b.name, 40), drop: str(b.drop, 60), date: str(b.date, 30, false), pix: str(b.pix, 120, false), whatsapp: str(b.whatsapp, 30, false) };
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

const PAGES = { '/': 'index.html', '/painel': 'painel.html', '/painel/produto': 'editor.html' };
function serveFile(res, file, cache) {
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
    let start = m[1] === '' ? Math.max(0, st.size - +m[2]) : +m[1];
    let end = m[1] !== '' && m[2] !== '' ? Math.min(+m[2], st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { res.writeHead(416, { ...head, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  });
}
function serveStatic(req, res, pathname) {
  if (pathname.startsWith('/img/') || pathname.startsWith('/vid/')) {
    if (!MEDIA_RE.test(pathname)) return send(res, 404, 'Não encontrado');
    const file = path.join(UPLOADS, pathname.slice(5));
    return pathname.startsWith('/vid/') ? serveVideo(req, res, file) : serveFile(res, file, 'public, max-age=31536000, immutable');
  }
  const p = PAGES[pathname] ? '/' + PAGES[pathname] : pathname;
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Não encontrado');
  serveFile(res, file, 'no-cache');
}

http.createServer(async (req, res) => {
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
  if (!STORAGE_OK) console.warn('ATENÇÃO: rodando no Railway SEM volume. Pedidos, produtos, fotos e configurações serão apagados no próximo deploy. Anexe um volume ao serviço.');
  cleanUploads();
});
