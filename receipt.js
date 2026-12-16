/* Korsé · lectura de recibos.
 * - parseReceiptText: interpreta el texto leído (se prueba sin navegador).
 * - recognize: lee la foto con Tesseract.js dentro del propio dispositivo (no se sube nada).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KorseReceipt = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

  /* ---------- Montos ---------- */
  // Convierte "1.234,56", "1234,56", "1,234.56", "12.50" o "1.250" en número.
  function parseAmountToken(tok) {
    let s = String(tok).replace(/[^\d.,]/g, '').replace(/^[.,]+|[.,]+$/g, '');
    if (!s || !/\d/.test(s)) return NaN;
    const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
    if (lc >= 0 && ld >= 0) {
      const dec = lc > ld ? ',' : '.';
      const th = dec === ',' ? '.' : ',';
      s = s.split(th).join('').replace(dec, '.');
    } else if (lc >= 0) {
      const parts = s.split(',');
      if (parts.length === 2 && parts[1].length <= 2) s = parts[0] + '.' + parts[1];
      else s = parts.join('');
    } else if (ld >= 0) {
      const parts = s.split('.');
      const last = parts[parts.length - 1];
      if (parts.length > 2 || last.length === 3) s = parts.join('');
      else if (last.length <= 2) s = parts[0] + '.' + last;
      else s = parts.join('');
    }
    const n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  // El lector a veces confunde letras con números ("12.34S,OO"). Se corrige solo dentro de números.
  function fixDigits(line) {
    return line.replace(/[\dOoSsIl][\dOoSsIl.,]*[\dOoSsIl]/g, function (tok) {
      return (tok.match(/\d/g) || []).length >= 2 ? tok.replace(/[Oo]/g, '0').replace(/[Ss]/g, '5').replace(/[Il]/g, '1') : tok;
    });
  }

  function amountsInLine(line) {
    const out = [];
    const re = /\d[\d.,]*\d|\d/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const raw = m[0];
      const v = parseAmountToken(raw);
      if (!isFinite(v) || v <= 0) continue;
      const hasDecimals = /[.,]\d{1,2}$/.test(raw);
      const prev = line.slice(Math.max(0, m.index - 1), m.index);
      const next = line.slice(m.index + raw.length, m.index + raw.length + 1);
      if (/[\/\-:]/.test(prev) || /[\/:]/.test(next)) continue; // fechas, horas
      out.push({ value: v, raw, hasDecimals, index: m.index });
    }
    return out;
  }

  /* ---------- Fecha ---------- */
  function pad(n) { return String(n).padStart(2, '0'); }
  function isoToday(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  function findDate(lines, today) {
    const re = /(?<!\d)(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?!\d)/g;
    const found = [];
    lines.forEach((line, li) => {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(line)) !== null) {
        let dd = +m[1], mm = +m[2], yy = +m[3];
        if (m[3].length === 2) yy += 2000;
        if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yy < 2015 || yy > today.getFullYear() + 1) continue;
        const dt = new Date(yy, mm - 1, dd);
        if (dt.getMonth() !== mm - 1) continue;
        if (dt.getTime() > today.getTime() + 2 * 86400000) continue; // futuro: error de lectura
        found.push({ iso: yy + '-' + pad(mm) + '-' + pad(dd), pref: /fecha|emisi|f\.?\s?emi/i.test(line) ? 1 : 0, li });
      }
    });
    if (!found.length) return null;
    found.sort((a, b) => b.pref - a.pref || a.li - b.li);
    return found[0].iso;
  }

  /* ---------- Comercio ---------- */
  function titleCase(s) {
    return s.toLowerCase().replace(/(^|[\s.\-&])([a-záéíóúñü])/g, (m, a, b) => a + b.toUpperCase());
  }

  function findMerchant(lines) {
    const skip = /^(factura|ticket|comprobante|original|duplicado|cuit|c\.?u\.?i\.?t|iva|responsable|fecha|hora|cliente|doc|documento|nro|n°|punto de venta|p\.?v\.?|cod)/i;
    for (const raw of lines.slice(0, 8)) {
      const line = raw.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñü0-9&.\- ]/g, ' ').replace(/\s+/g, ' ').trim();
      const letters = (line.match(/[A-Za-zÁÉÍÓÚÑáéíóúñü]/g) || []).length;
      const digits = (line.match(/\d/g) || []).length;
      if (letters < 3 || digits > letters) continue;
      if (skip.test(line)) continue;
      if (/^(www\.|http)/i.test(line)) continue;
      return titleCase(line.slice(0, 40).trim());
    }
    return '';
  }

  /* ---------- Medio de pago ---------- */
  function findPayment(text) {
    if (/mercado\s?pago|transferencia|\bmodo\b|\bqr\b|cvu/i.test(text)) return 'Transferencia';
    if (/tarjeta\s+de\s+cr[eé]dito|cr[eé]dito|\bvisa\b|master\s?card|american express|\bamex\b/i.test(text)) return 'Tarjeta de crédito';
    if (/d[eé]bito|maestro|cabal d/i.test(text)) return 'Débito';
    if (/efectivo|contado/i.test(text)) return 'Efectivo';
    return '';
  }

  /* ---------- Rubro ---------- */
  const KEYWORDS = [
    ['super', /coto|carrefour|jumbo|disco\b|\bvea\b|chango\s?m[aá]s|walmart|supermercad|hipermercad|la an[oó]nima|\bdia\b|d[ií]a\s?%|makro|maxiconsumo|diarco|toledo|mayorista/i],
    ['verdu', /verduler|fruter|verdura|frutas/i],
    ['farmacia', /farmac|farmacity|selma|drogu[eé]r|perfumer|[oó]ptica/i],
    ['transporte', /\bypf\b|shell|axion|\bpuma\b|petrol|combustible|nafta|\bsube\b|peaje|autopista|estacionamiento|\buber\b|cabify|taxi|subte|emova|colectivo|tren/i],
    ['comida', /rappi|pedidos\s?ya|mcdonald|burger|restaur|resto\b|caf[eé]\b|cafeter|panader|confiter|pizzer|helader|sushi|cervecer|parrilla|delivery|starbucks|havanna|grido|freddo|kiosco|market\s?24|bar\b/i],
    ['servicios', /edesur|edenor|metrogas|aysa|camuzzi|litoral gas|aguas|gas natural|energ[ií]a/i],
    ['internet', /telecentro|fibertel|movistar|\bclaro\b|telecom|\bflow\b|internet|iplan|tuenti|personal\s?pay/i],
    ['obrasocial', /osde|swiss\s?medical|galeno|medif[eé]|prepaga|omint|obra social|hospital/i],
    ['escuela', /colegio|escuela|cuota escolar|instituto/i],
    ['ropa', /zara|h&m|adidas|nike|rapsodia|kosiuk|cheeky|grisino|indumentaria|calzado|ropa|mimo|cuesta blanca|lencer/i],
    ['hogar', /easy\b|sodimac|ferreter|pintur|bazar|blanquer|limpieza|jard[ií]n/i],
    ['ocio', /cine\b|hoyts|village|teatro|netflix|spotify|disney|entradas|steam/i],
    ['libros', /librer|libros|c[uú]spide|yenny|ateneo/i]
  ];

  function detectKey(text) {
    for (const [key, re] of KEYWORDS) if (re.test(text)) return key;
    return null;
  }

  /* ---------- Total ---------- */
  function findTotal(lines) {
    const cands = [];
    lines.forEach((line, i) => {
      const isTotal = /\btotal\b/i.test(line) || /a\s+pagar|importe\s+final|monto\s+final/i.test(line);
      if (!isTotal) return;
      if (/sub\s*-?\s*total/i.test(line)) return;
      if (/\biva\b/i.test(line) && !/total\s*a\s*pagar|importe\s*total|total\s*general/i.test(line)) return;
      if (/descuento|ahorro|vuelto|cambio|recibido|su\s*pago/i.test(line)) return;
      let amts = amountsInLine(fixDigits(line));
      if (!amts.length && lines[i + 1]) amts = amountsInLine(fixDigits(lines[i + 1]));
      if (!amts.length) return;
      const score = /total\s*a\s*pagar|importe\s*total|total\s*general|monto\s*total|a\s*pagar/i.test(line) ? 3 : 2;
      const a = amts[amts.length - 1];
      cands.push({ value: a.value, score, i });
    });
    if (cands.length) {
      cands.sort((a, b) => b.score - a.score || b.value - a.value);
      return { value: cands[0].value, confidence: 'high' };
    }
    return null;
  }

  function allAmounts(lines) {
    const bad = /cuit|c\.u\.i\.t|\bcae\b|\bcai\b|tel[eé]?f|\btel\b|ingresos brutos|inicio de act|punto de venta|comprobante|factura|fecha|hora|c[oó]d|nro|n°|\biva\b|cliente|documento|dni/i;
    const out = [];
    lines.forEach(line => {
      if (bad.test(line)) return;
      amountsInLine(line).forEach(a => {
        if (a.value >= 50 && a.value <= 50000000 && (a.hasDecimals || a.value >= 100) && (a.hasDecimals || /[.,]/.test(a.raw) || /\$/.test(line) || line.trim() === a.raw)) out.push(a.value);
      });
    });
    return Array.from(new Set(out)).sort((a, b) => b - a);
  }

  /* ---------- API ---------- */
  function parseReceiptText(text, opts) {
    opts = opts || {};
    const today = opts.today || new Date();
    const clean = String(text || '').replace(/\r/g, '');
    const lines = clean.split('\n').map(l => l.trim()).filter(Boolean);
    const total = findTotal(lines);
    const candidates = allAmounts(lines).slice(0, 6);
    let amount = null, confidence = 'none';
    if (total) { amount = total.value; confidence = 'high'; }
    else if (candidates.length) { amount = candidates[0]; confidence = 'low'; }
    const merchant = findMerchant(lines);
    return {
      amount,
      confidence,
      candidates,
      date: findDate(lines, today),
      merchant,
      payment: findPayment(clean),
      key: detectKey((merchant + ' ' + clean).slice(0, 4000)),
      installments: findInstallments(clean),
      lines: lines.length
    };
  }

  // "3 CUOTAS", "CUOTAS: 6", "12 x $5.000": cantidad de cuotas si el recibo la menciona.
  function findInstallments(text) {
    const m = text.match(/\b(\d{1,2})\s*cuotas?\b/i) || text.match(/\bcuotas?\s*[:x]?\s*(\d{1,2})\b/i) || text.match(/\b(\d{1,2})\s*x\s*\$/i);
    const n = m ? Number(m[1]) : 1;
    return n >= 2 && n <= 36 ? n : 1;
  }

  // Relaciona el rubro detectado con una categoría existente del ámbito elegido.
  const KEY_TO_CAT = {
    family: { super: 'f_super', verdu: 'f_verdu', farmacia: 'f_salud', transporte: 'f_hogar', comida: 'f_salidas', servicios: 'f_servicios', internet: 'f_internet', obrasocial: 'f_obrasocial', escuela: 'f_escuela', ropa: 'f_regalos', hogar: 'f_hogar', ocio: 'f_salidas', libros: 'f_hogar' },
    personal: { super: 'p_guardia', verdu: 'p_guardia', farmacia: 'p_otros', transporte: 'p_transporte', comida: 'p_guardia', internet: 'p_celular', obrasocial: 'p_medica', ropa: 'p_otros', ocio: 'p_otros', libros: 'p_otros' }
  };
  function suggestCategoryId(key, scope, categories) {
    const id = (KEY_TO_CAT[scope] || {})[key];
    if (!id) return null;
    const c = categories.find(x => x.id === id && !x.hidden);
    return c ? c.id : null;
  }

  /* ---------- Imagen (solo navegador) ---------- */
  function preprocessToCanvas(img) {
    const W = Math.min(2000, Math.max(1400, img.width));
    const scale = W / img.width;
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const im = ctx.getImageData(0, 0, c.width, c.height);
    const d = im.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
      const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
      d[i] = d[i + 1] = d[i + 2] = g;
      hist[g]++;
    }
    const total = c.width * c.height;
    let lo = 0, hi = 255, acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > total * 0.02) { lo = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > total * 0.02) { hi = i; break; } }
    const span = Math.max(30, hi - lo);
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(im, 0, 0);
    return c;
  }

  let tessPromise = null;
  function loadTesseract() {
    if (typeof window !== 'undefined' && window.Tesseract) return Promise.resolve();
    if (tessPromise) return tessPromise;
    tessPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = TESSERACT_URL;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { tessPromise = null; reject(new Error('offline')); };
      document.head.appendChild(s);
    });
    return tessPromise;
  }

  async function ocrOnce(canvas, psm, onProgress) {
    const worker = await window.Tesseract.createWorker('spa', 1, {
      logger: m => {
        if (!onProgress) return;
        if (m.status === 'recognizing text') onProgress(0.35 + 0.6 * m.progress, 'Leyendo el texto…');
        else if (/loading|initializ/i.test(m.status)) onProgress(Math.min(0.33, 0.05 + 0.28 * (m.progress || 0)), 'Preparando el lector…');
      }
    });
    try {
      await worker.setParameters({ tessedit_pageseg_mode: String(psm), preserve_interword_spaces: '1' });
      const res = await worker.recognize(canvas);
      return res.data.text || '';
    } finally {
      try { await worker.terminate(); } catch (_) {}
    }
  }

  // Lee el recibo. Si no encuentra monto con el primer modo, prueba un segundo modo de lectura.
  async function recognize(img, onProgress) {
    onProgress && onProgress(0.02, 'Preparando la imagen…');
    const canvas = preprocessToCanvas(img);
    await loadTesseract();
    let text = await ocrOnce(canvas, 4, onProgress);
    let parsed = parseReceiptText(text);
    if (!parsed.amount) {
      onProgress && onProgress(0.5, 'Probando otro modo de lectura…');
      const text2 = await ocrOnce(canvas, 6, onProgress);
      const parsed2 = parseReceiptText(text2);
      if (parsed2.amount) { text = text2; parsed = parsed2; }
    }
    onProgress && onProgress(1, 'Listo');
    return { text, parsed };
  }

  return { parseReceiptText, parseAmountToken, suggestCategoryId, detectKey, recognize, loadTesseract, isoToday };
});
