/* Web Push sem dependências (RFC 8291 + RFC 8188 aes128gcm + VAPID RFC 8292).
   Manda avisos para o celular/computador onde o painel foi instalado e os avisos foram ativados.
   As mensagens vão criptografadas: o serviço de push do aparelho (Apple, Google, Mozilla) não lê o conteúdo. */
'use strict';
const crypto = require('node:crypto');

const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(String(s), 'base64url');

// Par de chaves VAPID novo (a loja guarda no banco, para ir junto no backup).
function newVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

// Chave privada P-256 (32 bytes crus) + pública (65 bytes) → KeyObject para assinar.
function privKeyObject(pub65, priv32) {
  return crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
    x: b64u(pub65.subarray(1, 33)), y: b64u(pub65.subarray(33, 65)), d: b64u(priv32) } });
}

// Cabeçalho Authorization VAPID (JWT ES256) para o endereço do serviço de push.
// A Apple pede para não trocar o token mais de uma vez por hora: cada serviço reaproveita o seu por 1 h (vale 12 h).
const jwtCache = new Map();
function vapidAuth(endpoint, vapid, subject) {
  const aud = new URL(endpoint).origin, ck = `${aud}|${vapid.publicKey}|${subject}`, hit = jwtCache.get(ck);
  if (hit && Date.now() - hit.at < 3600e3) return hit.v;
  const v = makeAuth(aud, vapid, subject); jwtCache.set(ck, { at: Date.now(), v }); return v;
}
function makeAuth(aud, vapid, subject) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const pub = fromB64u(vapid.publicKey), key = privKeyObject(pub, fromB64u(vapid.privateKey));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// Criptografa a mensagem para a inscrição (p256dh e auth do aparelho). opts.salt/opts.ecdh só para testes.
function encrypt(payload, keys, opts = {}) {
  const uaPublic = fromB64u(keys.p256dh), authSecret = fromB64u(keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('inscrição de push inválida');
  const ecdh = opts.ecdh || crypto.createECDH('prime256v1'); if (!opts.ecdh) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(), shared = ecdh.computeSecret(uaPublic);
  const salt = opts.salt || crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, ct]);
}

// Manda uma mensagem. Devolve { status, reason }: 201 = entregue; 404/410 = inscrição acabou (pode apagar);
// outros = recusado, com o motivo que o serviço deu (a Apple manda {"reason": "..."}).
async function sendPush(sub, payload, vapid, subject, ttl = 86400) {
  const body = encrypt(JSON.stringify(payload), sub);
  const r = await fetch(sub.endpoint, { method: 'POST', body, signal: AbortSignal.timeout(15000), headers: {
    Authorization: vapidAuth(sub.endpoint, vapid, subject), TTL: String(ttl), Urgency: 'high',
    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' } });
  let reason = '';
  if (!r.ok) { const t = await r.text().catch(() => ''); try { reason = JSON.parse(t).reason || t; } catch { reason = t; } }
  return { status: r.status, reason: String(reason).slice(0, 200) };
}

module.exports = { newVapidKeys, vapidAuth, encrypt, sendPush };
