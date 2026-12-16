/* Korsé · lector de resúmenes de tarjeta (PDF con texto). Funciona con los resúmenes Visa de Banco Provincia y Banco Ciudad. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KorseStatement = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MONTHS = { ene:1, feb:2, mar:3, abr:4, may:5, jun:6, jul:7, ago:8, sep:9, set:9, oct:10, nov:11, dic:12 };
  const AMT = /^\d{1,3}(?:\.\d{3})*,\d{2}-?$/;
  const DATE_DOT = /^(\d{2})\.(\d{2})\.(\d{2})$/;
  const CUOTA = /^\d{1,2}\/\d{1,2}$/;
  const FEE_RE = /\b(IVA|COM\.?\s?ADM|COMISI|INTERES|IMPUEST|SELLADO|IIBB|PERCEP|DB\.?\s?RG|RG\s?\d{3,}|CARGO|MANTENIMIENTO|SEGURO)/i;
  const pad = (n) => String(n).padStart(2, '0');

  function parseAR(s) { const neg = /-\s*$/.test(s); const n = Number(String(s).replace(/[^\d,]/g, '').replace(',', '.')); return neg ? -n : n; }
  function dotToISO(s) { const m = DATE_DOT.exec(s); return m ? '20' + m[3] + '-' + m[2] + '-' + m[1] : null; }
  function textToISO(s) {
    const m = /(\d{1,2})\s+([A-Za-zñÑ]{3})\w*\s+(\d{2,4})/.exec(String(s)); if (!m) return null;
    const mo = MONTHS[m[2].toLowerCase()]; if (!mo) return null;
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return y + '-' + pad(mo) + '-' + pad(Number(m[1]));
  }
  function parseCuota(s) { const [k, n] = s.split('/').map(Number); return (n >= 1 && k >= 1 && k <= n) ? { k, n } : null; }
  // "PEDIDOSYA*HELADOS DANIE" -> "Pedidosya*Helados Danie"
  function prettify(s) { return String(s).toLowerCase().replace(/(^|[\s*\-\/.])([a-záéíóúñ])/g, (m, a, b) => a + b.toUpperCase()).replace(/ (De|Del|La|Las|Los|El|Y|En|Con|Por|Sa|Srl) /g, (m) => m.toLowerCase()); }

  // Agrupa los textos del PDF en renglones usando su posición vertical.
  function groupLines(items) {
    const list = items.filter(i => i.str && i.str.trim()).slice().sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of list) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) <= 2.5) last.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    lines.forEach(l => { l.items.sort((a, b) => a.x - b.x); l.text = l.items.map(i => i.str.trim()).join(' ').replace(/\s+/g, ' '); });
    return lines;
  }

  // pages: lista de páginas; cada una es una lista de {str, x, r, y} (x = inicio, r = borde derecho, y = altura)
  function parseStatement(pages) {
    const lines = [];
    pages.forEach((items, pi) => groupLines(items).forEach(l => { l.page = pi; lines.push(l); }));
    const flat = [].concat.apply([], pages);
    const allText = lines.map(l => l.text).join('\n');

    // columnas PESOS y DOLARES
    let pesosR = null, dolR = null;
    for (const l of lines) {
      const p = l.items.find(i => i.str.trim() === 'PESOS'), d = l.items.find(i => i.str.trim() === 'DOLARES');
      if (p && d) { pesosR = p.r; dolR = d.r; break; }
    }
    const isTxLine = (l) => l.items.length > 0 && DATE_DOT.test(l.items[0].str.trim()) && l.items[0].x < 140;
    if (pesosR === null) {
      const rs = []; lines.filter(isTxLine).forEach(l => l.items.forEach(i => { if (AMT.test(i.str.trim())) rs.push(i.r); }));
      if (rs.length) { rs.sort((a, b) => a - b); pesosR = rs[Math.floor(rs.length / 2)]; dolR = pesosR + 75; }
    }

    // datos del resumen
    const cierre = /CIERRE ACTUAL:\s*(\d{1,2}\s+[A-Za-z]{3}\w*\s+\d{2,4})/i.exec(allText);
    const closeDate = cierre ? textToISO(cierre[1]) : null;
    const isDateItem = (i) => /^\s*\d{1,2}\s+[A-Za-z]{3}\w*\s+\d{2,4}\s*$/.test(i.str) && textToISO(i.str);
    let dueDate = null;
    const hdr = flat.find(i => i.str.trim() === 'VENCIMIENTO');
    if (hdr) {
      const c = flat.filter(i => isDateItem(i) && i.y < hdr.y && hdr.y - i.y < 40 && Math.abs(i.x - hdr.x) < 80).sort((a, b) => b.y - a.y);
      if (c[0]) dueDate = textToISO(c[0].str);
      if (!dueDate) { const idx = flat.indexOf(hdr); const nx = flat.slice(idx + 1).find(isDateItem); if (nx) dueDate = textToISO(nx.str); }
    }
    const dateOnLine = (label) => {
      const lab = flat.find(i => i.str.trim() === label); if (!lab) return null;
      const d = flat.find(i => isDateItem(i) && Math.abs(i.y - lab.y) <= 4 && i.x > lab.r - 2); return d ? textToISO(d.str) : null;
    };
    const nextClose = dateOnLine('PROXIMO CIERRE'), nextDue = dateOnLine('PROXIMO VTO.');
    let balance = null;
    const sl = lines.find(l => /SALDO ACTUAL/.test(l.text));
    if (sl) { const a = sl.items.filter(i => AMT.test(i.str.trim())); const p = a.find(i => pesosR !== null && Math.abs(i.r - pesosR) <= 14) || a[0]; if (p) balance = parseAR(p.str.trim()); }
    const bank = /bancociudad|banco\s*ciudad/i.test(allText) ? 'Ciudad' : /bbva|franc[eé]s/i.test(allText) ? 'Francés' : /provincia/i.test(allText) ? 'Provincia' : '';
    const brand = /VISA/i.test(allText) ? 'Visa' : /MASTERCARD|MASTER\s?CARD/i.test(allText) ? 'Mastercard' : /AMERICAN EXPRESS|AMEX/i.test(allText) ? 'Amex' : 'Tarjeta';

    // renglones de consumos
    const rows = [], payments = [], usdLines = []; let pending = [];
    for (const l of lines) {
      const tot = /^Tarjeta\s+(\d{4})\s+Total/i.exec(l.text);
      if (tot) { pending.forEach(r => { r.last4 = tot[1]; }); pending = []; continue; }
      if (!isTxLine(l)) continue;
      const it = l.items, date = dotToISO(it[0].str.trim()); if (!date) continue;
      const rest = it.slice(1); let voucher = '';
      if (rest[0] && rest[0].x < 160 && /\d/.test(rest[0].str) && /^[0-9A-Z]{5,8}[*K]?$/.test(rest[0].str.trim())) voucher = rest.shift().str.trim();
      const amts = rest.filter(i => AMT.test(i.str.trim()));
      const peso = amts.find(i => pesosR !== null && Math.abs(i.r - pesosR) <= 14);
      const dol = amts.find(i => dolR !== null && Math.abs(i.r - dolR) <= 22);
      const body = rest.filter(i => !amts.includes(i) && i.str.trim() !== '_');
      let cuota = null;
      for (let j = 0; j < body.length; j++) {
        const s = body[j].str.trim();
        if (/^cuota$/i.test(s) && body[j + 1] && CUOTA.test(body[j + 1].str.trim())) { cuota = parseCuota(body[j + 1].str.trim()); body.splice(j, 2); break; }
        if (CUOTA.test(s) && body[j].x > 230) { cuota = parseCuota(s); body.splice(j, 1); break; }
      }
      const desc = body.map(i => i.str.trim()).join(' ').replace(/\b\d{9,}\b/g, '').replace(/\s+/g, ' ').trim();
      const amount = peso ? parseAR(peso.str.trim()) : null, usd = dol ? parseAR(dol.str.trim()) : null;
      if (/^SU PAGO/i.test(desc)) { payments.push({ date, amount: Math.abs(amount || 0) }); continue; }
      if (!amount) { if (usd) usdLines.push({ date, desc, usd }); continue; }
      const kind = /^BONIF/i.test(desc) ? 'discount' : (!voucher && FEE_RE.test(desc)) ? 'fee' : 'consumo';
      const row = { date, voucher, desc, name: prettify(desc), amount, cuota, kind, last4: '', page: l.page };
      rows.push(row); if (kind === 'consumo') pending.push(row);
    }

    // las bonificaciones se restan del consumo al que pertenecen
    const out = [];
    for (const r of rows) {
      if (r.kind === 'discount') {
        const key = r.desc.replace(/^BONIF\.?\s*(CONSUMO)?\s*/i, '').trim().toUpperCase().slice(0, 14);
        const target = key.length >= 6 ? out.slice().reverse().find(x => x.kind === 'consumo' && x.desc.toUpperCase().startsWith(key)) : null;
        if (target) { target.bonif = (target.bonif || 0) + Math.abs(r.amount); target.gross = target.gross || target.amount; target.amount = Math.round((target.amount + r.amount) * 100) / 100; continue; }
      }
      out.push(r);
    }
    const sum = Math.round(out.reduce((a, r) => a + r.amount, 0) * 100) / 100;
    const last4s = Array.from(new Set(out.map(r => r.last4).filter(Boolean)));
    return {
      bank, brand, cardName: (brand + ' ' + bank).trim(), last4: last4s[0] || '', last4s,
      closeDate, dueDate, nextClose, nextDue, balance, sum,
      diff: balance === null ? null : Math.round((balance - sum) * 100) / 100,
      lines: out, payments, usdLines
    };
  }

  // Convierte lo que devuelve pdf.js en la lista simple que usa el lector.
  function itemsFromPdfjs(textContent) {
    return textContent.items.filter(i => typeof i.str === 'string').map(i => ({ str: i.str, x: i.transform[4], r: i.transform[4] + (i.width || 0), y: i.transform[5] }));
  }

  return { parseStatement, groupLines, itemsFromPdfjs, parseAR, textToISO, dotToISO, prettify };
});
