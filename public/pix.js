// PIX "copia e cola" (BR Code estático) com valor, gerado sem integração com banco.
// Usado no navegador (window.pixCode) e no servidor (require). Segue o padrão EMV do Banco Central.
(function (root) {
  const clean = (s, max) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .\-]/g, '').trim().toUpperCase().slice(0, max);
  // Chave PIX: e-mail, chave aleatória, CPF/CNPJ (só números) ou celular (+55...).
  function normKey(k) {
    k = String(k || '').trim();
    if (!k) return '';
    if (k.includes('@')) return k.toLowerCase();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return k.toLowerCase();
    const d = k.replace(/\D/g, '');
    if (k.startsWith('+')) return '+' + d;
    if (/[()\s]/.test(k) && (d.length === 10 || d.length === 11)) return '+55' + d; // (11) 99999-0000
    if (/^55\d{10,11}$/.test(d) && !/[.\/]/.test(k) && d.length > 11) return '+' + d;
    return d.length === 11 || d.length === 14 ? d : k; // CPF ou CNPJ
  }
  function crc16(s) {
    let c = 0xFFFF;
    for (let i = 0; i < s.length; i++) {
      c ^= s.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
    }
    return c.toString(16).toUpperCase().padStart(4, '0');
  }
  function pixCode({ key, name, city, cents, txid }) {
    const k = normKey(key);
    if (!k) return '';
    const f = (id, v) => id + String(v.length).padStart(2, '0') + v;
    const tx = String(txid || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***';
    const p = f('00', '01') + f('26', f('00', 'br.gov.bcb.pix') + f('01', k)) + f('52', '0000') + f('53', '986')
      + (cents > 0 ? f('54', (cents / 100).toFixed(2)) : '') + f('58', 'BR')
      + f('59', clean(name, 25) || 'LOJA') + f('60', clean(city, 15) || 'BRASIL') + f('62', f('05', tx)) + '6304';
    return p + crc16(p);
  }
  pixCode.normKey = normKey;
  if (typeof module !== 'undefined' && module.exports) module.exports = pixCode; else root.pixCode = pixCode;
})(this);
