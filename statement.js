/* Korsé · Importador universal de resúmenes de tarjeta (PDF con texto + OCR opcional).
 * Nivel 1: Lector universal (coordenadas X/Y, fechas múltiples, montos locales e internacionales, cuotas).
 * Nivel 2: Adaptadores por banco y tarjeta (Etapa 1: Ciudad, Provincia, BBVA, Galicia, Santander, Nación · Visa y Mastercard; extensible a Amex y otros).
 * Nivel 3: Validación contable y detección de ítems dudosos antes de guardar. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KorseStatement = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MONTHS = {
    ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6,
    jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12
  };

  // Formatos numéricos argentinos (1.234,56 / -1.234,56 / 1.234,56-) e internacionales (1,234.56 / -1,234.56)
  const AMT_AR = /^\(?-?\s*\d{1,3}(?:\.\d{3})*,\d{2}\s*-?\)?$/;
  const AMT_US = /^\(?-?\s*\d{1,3}(?:,\d{3})*\.\d{2}\s*-?\)?$/;
  const AMT_PLAIN = /^\(?-?\s*\d+[.,]\d{2}\s*-?\)?$/;
  const DATE_NUM = /^(\d{1,2})[.\-\/](\d{1,2})(?:[.\-\/](\d{2,4}))?$/;
  const DATE_TXT = /^(\d{1,2})[\s.\-\/]([A-Za-zñÑ]{3,4})\.?(?:[\s.\-\/](\d{2,4}))?$/i;
  const CUOTA_RE = /(?:^|\b)(?:C\.?\s*|CUOTA\s*|CTAS?\.?\s*)?(\d{1,2})\s*(?:\/|DE)\s*(\d{1,2})(?:\b|$)/i;
  const FEE_RE = /\b(IVA|COM\.?\s?ADM|COMISI|INTERES|IMPUEST|SELLADO|IIBB|PERCEP|DB\.?\s?RG|RG\s?\d{3,}|CARGO|MANTENIMIENTO|SEGURO|SALDO\s+ANT)/i;
  const PAY_RE = /^(SU\s+PAGO|PAGO\s+EN\s+PESOS|PAGO\s+MINIMO|PAGO\s+DEBITO|DEBITO\s+AUTOMATICO\s+PAGO)/i;
  const SKIP_LINE_RE = /^(FECHA|DESCRIPCI[OÓ]N|COMERCIO|DETALLE|SUBTOTAL|TOTAL\s+CONSUMOS|TOTAL\s+A\s+PAGAR|SALDO\s+ACTUAL|SALDO\s+ANTERIOR|TASA\s+NOMINAL|LIMITE\s+DE\s+COMPRA|PAGO\s+MINIMO)/i;

  const pad = (n) => String(n).padStart(2, '0');

  function normText(v) {
    return String(v || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // "PEDIDOSYA*HELADOS DANIE" -> "Pedidosya*Helados Danie"
  function prettify(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/(^|[\s*\-\/.])([a-záéíóúñ])/g, (m, a, b) => a + b.toUpperCase())
      .replace(/ (De|Del|La|Las|Los|El|Y|En|Con|Por|Sa|Srl) /g, (m) => m.toLowerCase())
      .trim();
  }

  // Parseo estricto de importes. Nunca adivina si el separador es ambiguo; lo marca para revisión.
  function parseMoney(raw) {
    if (raw === null || raw === undefined) return null;
    let s = String(raw).trim();
    if (!s) return null;
    const parenNeg = /^\(.*\)$/.test(s);
    if (parenNeg) s = s.slice(1, -1).trim();
    const neg = parenNeg || /^-\s*/.test(s) || /\s*-$/.test(s) || /\bCR\b/i.test(s);
    s = s.replace(/^(?:US\$|U\$S|USD|ARS|\$)\s*/i, '')
         .replace(/\s*(?:USD|ARS|CR|DB)$/i, '')
         .replace(/^[-+]\s*/, '')
         .replace(/\s*[-+]$/, '')
         .trim();
    if (!/^\d[\d.,]*$/.test(s)) return null;

    let normalized = s;
    let ambiguous = false;

    if (AMT_AR.test(s)) {
      normalized = s.replace(/\./g, '').replace(',', '.');
    } else if (AMT_US.test(s)) {
      normalized = s.replace(/,/g, '');
    } else if (AMT_PLAIN.test(s)) {
      normalized = s.replace(',', '.');
    } else {
      // Formato atípico o sin decimales claros: se convierte pero se marca dudoso
      ambiguous = true;
      const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
      if (lc > ld) normalized = s.replace(/\./g, '').replace(',', '.');
      else if (ld > lc) normalized = s.replace(/,/g, '');
      else normalized = s;
    }

    const n = Number(normalized);
    if (!Number.isFinite(n)) return null;
    const signed = neg ? -Math.abs(n) : Math.abs(n);
    return { amount: Math.round(signed * 100) / 100, ambiguous };
  }

  function parseAR(s) {
    const p = parseMoney(s);
    return p ? p.amount : 0;
  }

  function isValidYMD(y, m, d) {
    if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function parseDateAny(raw, refCloseDate, fallbackYear) {
    const s = String(raw || '').trim();
    let m = DATE_NUM.exec(s);
    if (m) {
      const d = Number(m[1]), mo = Number(m[2]);
      let y = m[3] ? Number(m[3]) : null;
      let ambiguous = false;
      if (y !== null) {
        if (y < 100) y += 2000;
      } else {
        // Fecha DD/MM sin año (típica de Galicia, BBVA, Santander, Mastercard): inferir año respecto al cierre
        ambiguous = true;
        if (refCloseDate) {
          const cy = Number(refCloseDate.slice(0, 4));
          const cm = Number(refCloseDate.slice(5, 7));
          y = mo > cm + 1 ? cy - 1 : cy;
          ambiguous = false; // Resuelto con ventana de cierre del mismo resumen
        } else {
          y = fallbackYear || new Date().getFullYear();
        }
      }
      if (!isValidYMD(y, mo, d)) return { iso: null, ambiguous: true };
      return { iso: `${y}-${pad(mo)}-${pad(d)}`, ambiguous };
    }

    m = DATE_TXT.exec(s);
    if (m) {
      const d = Number(m[1]);
      const mo = MONTHS[m[2].toLowerCase().slice(0, 3)];
      if (!mo) return { iso: null, ambiguous: true };
      let y = m[3] ? Number(m[3]) : null;
      let ambiguous = false;
      if (y !== null) {
        if (y < 100) y += 2000;
      } else {
        ambiguous = true;
        if (refCloseDate) {
          const cy = Number(refCloseDate.slice(0, 4));
          const cm = Number(refCloseDate.slice(5, 7));
          y = mo > cm + 1 ? cy - 1 : cy;
          ambiguous = false;
        } else {
          y = fallbackYear || new Date().getFullYear();
        }
      }
      if (!isValidYMD(y, mo, d)) return { iso: null, ambiguous: true };
      return { iso: `${y}-${pad(mo)}-${pad(d)}`, ambiguous };
    }

    return null;
  }

  function dotToISO(s) {
    const r = parseDateAny(s, null, new Date().getFullYear());
    return r ? r.iso : null;
  }

  function textToISO(s) {
    const r = parseDateAny(s, null, new Date().getFullYear());
    return r ? r.iso : null;
  }

  function parseCuota(s) {
    const m = CUOTA_RE.exec(String(s || '').trim());
    if (!m) return null;
    const k = Number(m[1]), n = Number(m[2]);
    if (n >= 2 && k >= 1 && k <= n && n <= 60) return { cuota: { k, n }, ambiguous: false };
    if (n === 1 && k === 1) return { cuota: null, ambiguous: false };
    return { cuota: null, ambiguous: true };
  }

  /* =====================================================================
     NIVEL 1 · LECTOR UNIVERSAL (reconstrucción de filas y columnas)
     ===================================================================== */
  function itemsFromPdfjs(textContent) {
    return (textContent && textContent.items || [])
      .filter(i => typeof i.str === 'string' && i.str.trim() !== '')
      .map(i => ({
        str: i.str,
        x: i.transform[4],
        r: i.transform[4] + (i.width || 0),
        y: i.transform[5]
      }));
  }

  function groupLines(items) {
    const list = (items || [])
      .filter(i => i.str && i.str.trim())
      .slice()
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of list) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) <= 2.8) last.items.push(it);
      else lines.push({ y: it.y, items: [it] });
    }
    lines.forEach(l => {
      l.items.sort((a, b) => a.x - b.x);
      l.text = l.items.map(i => i.str.trim()).join(' ').replace(/\s+/g, ' ').trim();
    });
    return lines;
  }

  /* =====================================================================
     NIVEL 2 · ADAPTADORES POR BANCO Y TARJETA
     ===================================================================== */
  const BANK_ADAPTERS = [
    {
      id: 'ciudad',
      bank: 'Banco Ciudad',
      match: (t) => /BANCO\s+CIUDAD|BANCOCIUDAD|CIUDAD\s+DE\s+BUENOS\s+AIRES/i.test(t),
      closeLabels: ['CIERRE ACTUAL', 'FECHA DE CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'FECHA DE VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR']
    },
    {
      id: 'provincia',
      bank: 'Banco Provincia',
      match: (t) => /BANCO\s+PROVINCIA|BAPRO|PROVINCIA\s+DE\s+BUENOS\s+AIRES/i.test(t),
      closeLabels: ['CIERRE ACTUAL', 'FECHA DE CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'FECHA DE VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR']
    },
    {
      id: 'bbva',
      bank: 'BBVA',
      match: (t) => /\bBBVA\b|BANCO\s+FRANC[EÉ]S/i.test(t),
      closeLabels: ['CIERRE ACTUAL', 'CIERRE DEL RESUMEN', 'FECHA DE CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'VENCIMIENTO DEL RESUMEN', 'FECHA DE VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR', 'SALDO PESOS']
    },
    {
      id: 'galicia',
      bank: 'Galicia',
      match: (t) => /BANCO\s+GALICIA|\bGALICIA\b/i.test(t),
      closeLabels: ['CIERRE ACTUAL', 'FECHA DE CIERRE', 'CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'FECHA DE VENCIMIENTO', 'VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR', 'SALDO EN PESOS']
    },
    {
      id: 'santander',
      bank: 'Santander',
      match: (t) => /SANTANDER/i.test(t),
      closeLabels: ['CIERRE ACTUAL', 'FECHA DE CIERRE', 'CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'FECHA DE VENCIMIENTO', 'VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR', 'SALDO PESOS']
    },
    {
      id: 'nacion',
      bank: 'Banco Nación',
      match: (t) => /BANCO\s+(?:DE\s+LA\s+)?NACI[OÓ]N|\bBNA\b/i.test(t),
      closeLabels: ['CIERRE ACTUAL', 'FECHA DE CIERRE', 'CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'FECHA DE VENCIMIENTO', 'VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR']
    },
    // Etapa 2: Amex y otros emisores
    {
      id: 'amex',
      bank: 'American Express',
      match: (t) => /AMERICAN\s+EXPRESS|\bAMEX\b/i.test(t),
      closeLabels: ['FECHA DE CIERRE', 'CIERRE ACTUAL', 'CIERRE'],
      dueLabels: ['FECHA DE VENCIMIENTO', 'VENCIMIENTO ACTUAL', 'VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR', 'NUEVO SALDO']
    },
    {
      id: 'generic',
      bank: '',
      match: () => true,
      closeLabels: ['CIERRE ACTUAL', 'FECHA DE CIERRE', 'CIERRE'],
      dueLabels: ['VENCIMIENTO ACTUAL', 'FECHA DE VENCIMIENTO', 'VENCIMIENTO'],
      balanceLabels: ['SALDO ACTUAL', 'TOTAL A PAGAR', 'SALDO DEL RESUMEN', 'NUEVO SALDO']
    }
  ];

  function detectBrand(allText) {
    if (/\bVISA\b/i.test(allText)) return 'Visa';
    if (/\bMASTERCARD\b|\bMASTER\s?CARD\b/i.test(allText)) return 'Mastercard';
    if (/AMERICAN\s+EXPRESS|\bAMEX\b/i.test(allText)) return 'Amex';
    return 'Tarjeta';
  }

  function extractHeaderDate(lines, flat, labels, fallbackYear) {
    for (const label of labels) {
      const wanted = normText(label);
      // 1) Buscar en la misma línea de texto
      for (const l of lines) {
        const nLine = normText(l.text);
        const idx = nLine.indexOf(wanted);
        if (idx === -1) continue;
        const tail = l.text.slice(Math.max(0, idx));
        const mNum = /(\d{1,2}[.\-\/]\d{1,2}[.\-\/]\d{2,4})/.exec(tail);
        if (mNum) {
          const p = parseDateAny(mNum[1], null, fallbackYear);
          if (p && p.iso) return p.iso;
        }
        const mTxt = /(\d{1,2}[\s.\-\/][A-Za-zñÑ]{3,4}\.?[\s.\-\/]\d{2,4})/i.exec(tail);
        if (mTxt) {
          const p = parseDateAny(mTxt[1], null, fallbackYear);
          if (p && p.iso) return p.iso;
        }
      }
      // 2) Fallback por coordenadas (cuando rótulo y valor están en columnas o filas cercanas)
      const labItem = flat.find(i => normText(i.str).includes(wanted));
      if (labItem) {
        const cand = flat.find(i => {
          if (i === labItem) return false;
          const sameRow = Math.abs(i.y - labItem.y) <= 6 && i.x >= labItem.x - 5;
          const belowCol = (labItem.y - i.y) > 0 && (labItem.y - i.y) <= 22 && Math.abs(i.x - labItem.x) <= 45;
          if (!sameRow && !belowCol) return false;
          const p = parseDateAny(i.str, null, fallbackYear);
          return Boolean(p && p.iso);
        });
        if (cand) return parseDateAny(cand.str, null, fallbackYear).iso;
      }
    }
    return null;
  }

  function extractHeaderBalance(lines, labels, pesosR) {
    for (const label of labels) {
      const wanted = normText(label);
      for (const l of lines) {
        if (!normText(l.text).includes(wanted)) continue;
        const amts = l.items.filter(i => isAmountToken(i.str.trim()));
        if (!amts.length) continue;
        const chosen = (pesosR !== null && amts.find(i => Math.abs(i.r - pesosR) <= 24)) || amts[0];
        const parsed = parseMoney(chosen.str.trim());
        if (parsed && !parsed.ambiguous) return parsed.amount;
      }
    }
    return null;
  }

  function isAmountToken(s) {
    const clean = String(s || '').trim().replace(/^(?:US\$|U\$S|USD|ARS|\$)\s*/i, '').replace(/\s*(?:USD|ARS|CR|DB)$/i, '');
    return AMT_AR.test(clean) || AMT_US.test(clean) || AMT_PLAIN.test(clean);
  }

  function extractLeadingDate(line) {
    if (!line.items || !line.items.length) return null;
    const first = line.items[0];
    if (first.x > 165) return null;
    const s0 = first.str.trim();
    if (DATE_NUM.test(s0) || DATE_TXT.test(s0)) {
      return { raw: s0, consumed: 1 };
    }
    // Caso fecha partida en items consecutivos: "12" "DIC" o "12" "DIC" "26"
    if (/^\d{1,2}$/.test(s0) && line.items[1] && /^[A-Za-zñÑ]{3,4}\.?$/.test(line.items[1].str.trim())) {
      const s1 = line.items[1].str.trim();
      if (line.items[2] && /^\d{2,4}$/.test(line.items[2].str.trim())) {
        return { raw: `${s0} ${s1} ${line.items[2].str.trim()}`, consumed: 3 };
      }
      return { raw: `${s0} ${s1}`, consumed: 2 };
    }
    return null;
  }

  /* =====================================================================
     ORQUESTADOR PRINCIPAL (parseStatement)
     ===================================================================== */
  function parseStatement(pages) {
    const lines = [];
    (pages || []).forEach((items, pi) => {
      groupLines(items).forEach(l => { l.page = pi; lines.push(l); });
    });
    const flat = [].concat.apply([], pages || []);
    const allText = lines.map(l => l.text).join('\n');

    const adapter = BANK_ADAPTERS.find(a => a.match(allText)) || BANK_ADAPTERS[BANK_ADAPTERS.length - 1];
    const brand = detectBrand(allText);
    const yearMatch = allText.match(/\b(202\d|203\d)\b/);
    const fallbackYear = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();

    // Detectar columnas PESOS y DOLARES si el resumen tiene encabezado tabular
    let pesosR = null, dolR = null;
    for (const l of lines) {
      const p = l.items.find(i => /^PESOS$/i.test(i.str.trim()));
      const d = l.items.find(i => /^D[OÓ]LARES$/i.test(i.str.trim()));
      if (p && d) { pesosR = p.r; dolR = d.r; break; }
    }

    const txCandidates = lines.filter(l => extractLeadingDate(l) !== null);
    if (pesosR === null && txCandidates.length) {
      const rs = [];
      txCandidates.forEach(l => l.items.forEach(i => { if (isAmountToken(i.str.trim())) rs.push(i.r); }));
      if (rs.length) {
        rs.sort((a, b) => a - b);
        pesosR = rs[Math.floor(rs.length / 2)];
        dolR = pesosR + 75;
      }
    }

    const closeDate = extractHeaderDate(lines, flat, adapter.closeLabels, fallbackYear);
    const dueDate = extractHeaderDate(lines, flat, adapter.dueLabels, fallbackYear);
    const nextClose = extractHeaderDate(lines, flat, ['PROXIMO CIERRE', 'PRÓXIMO CIERRE'], fallbackYear);
    const nextDue = extractHeaderDate(lines, flat, ['PROXIMO VTO', 'PRÓXIMO VTO', 'PROXIMO VENCIMIENTO'], fallbackYear);
    const balance = extractHeaderBalance(lines, adapter.balanceLabels, pesosR);

    const rows = [], payments = [], usdLines = [];
    let pending = [];

    for (const l of lines) {
      const tot = /^Tarjeta\s+(\d{4})\s+Total/i.exec(l.text);
      if (tot) {
        pending.forEach(r => { r.last4 = tot[1]; });
        pending = [];
        continue;
      }

      if (SKIP_LINE_RE.test(l.text)) continue;

      const leadDate = extractLeadingDate(l);
      if (!leadDate) continue;

      const dateParsed = parseDateAny(leadDate.raw, closeDate, fallbackYear);
      const rest = l.items.slice(leadDate.consumed);
      if (!rest.length) continue;

      // Comprobante / cupón opcional
      let voucher = '';
      if (rest[0] && rest[0].x < 175 && /\d/.test(rest[0].str) && /^[0-9A-Z]{5,9}[*K]?$/i.test(rest[0].str.trim())) {
        voucher = rest.shift().str.trim();
      }

      const amts = rest.filter(i => isAmountToken(i.str.trim()));
      if (!amts.length) continue;

      let pesoItem = null, dolItem = null;
      if (pesosR !== null && dolR !== null && Math.abs(dolR - pesosR) > 25) {
        pesoItem = amts.find(i => Math.abs(i.r - pesosR) <= 22) || null;
        dolItem = amts.find(i => Math.abs(i.r - dolR) <= 24) || null;
        // Si no cayó en ninguna columna exacta pero hay un único importe sin marca USD, tomarlo como ARS y marcar revisión si está lejos
        if (!pesoItem && !dolItem && amts.length === 1) {
          if (/\b(?:USD|US\$|U\$S)\b/i.test(amts[0].str)) dolItem = amts[0];
          else pesoItem = amts[0];
        }
      } else {
        const lastAmt = amts[amts.length - 1];
        if (/\b(?:USD|US\$|U\$S)\b/i.test(lastAmt.str) || /\b(?:USD|US\$|U\$S)\b/i.test(l.text)) dolItem = lastAmt;
        else pesoItem = lastAmt;
      }

      const body = rest.filter(i => !amts.includes(i) && i.str.trim() !== '_');

      // Detección de cuotas
      let cuota = null;
      let cuotaAmbiguous = false;
      for (let j = 0; j < body.length; j++) {
        const s = body[j].str.trim();
        if (/^cuota$/i.test(s) && body[j + 1]) {
          const cp = parseCuota(body[j + 1].str.trim());
          if (cp) { cuota = cp.cuota; cuotaAmbiguous = cp.ambiguous; body.splice(j, 2); break; }
        }
        const cp = parseCuota(s);
        if (cp && (body[j].x > 210 || /^C\.?\s*\d/i.test(s))) {
          cuota = cp.cuota;
          cuotaAmbiguous = cp.ambiguous;
          body.splice(j, 1);
          break;
        }
      }

      const desc = body.map(i => i.str.trim()).join(' ').replace(/\b\d{9,}\b/g, '').replace(/\s+/g, ' ').trim();
      const pesoParsed = pesoItem ? parseMoney(pesoItem.str.trim()) : null;
      const dolParsed = dolItem ? parseMoney(dolItem.str.trim()) : null;

      if (PAY_RE.test(desc)) {
        payments.push({ date: dateParsed?.iso || closeDate || `${fallbackYear}-01-01`, amount: Math.abs(pesoParsed ? pesoParsed.amount : 0) });
        continue;
      }

      if (!pesoParsed) {
        if (dolParsed) usdLines.push({ date: dateParsed?.iso || closeDate || '', desc, usd: dolParsed.amount, raw: l.text });
        continue;
      }

      const reviewReasons = [];
      if (!dateParsed || !dateParsed.iso || dateParsed.ambiguous) reviewReasons.push('date');
      if (pesoParsed.ambiguous || pesoParsed.amount === 0) reviewReasons.push('amount');
      if (cuotaAmbiguous) reviewReasons.push('installment');
      if (!desc || desc.length < 2) reviewReasons.push('desc');

      const kind = /^BONIF/i.test(desc) ? 'discount' : (!voucher && FEE_RE.test(desc)) ? 'fee' : 'consumo';
      const safeDate = (dateParsed && dateParsed.iso) ? dateParsed.iso : (closeDate || `${fallbackYear}-01-01`);

      const row = {
        date: safeDate,
        voucher,
        desc: desc || l.text,
        name: prettify(desc || l.text),
        amount: pesoParsed.amount,
        cuota,
        kind,
        last4: '',
        page: l.page,
        needsReview: reviewReasons.length > 0,
        reviewReasons,
        raw: l.text
      };
      rows.push(row);
      if (kind === 'consumo') pending.push(row);
    }

    // Restar bonificaciones del consumo correspondiente
    const out = [];
    for (const r of rows) {
      if (r.kind === 'discount') {
        const key = r.desc.replace(/^BONIF\.?\s*(CONSUMO)?\s*/i, '').trim().toUpperCase().slice(0, 14);
        const target = key.length >= 6 ? out.slice().reverse().find(x => x.kind === 'consumo' && x.desc.toUpperCase().startsWith(key)) : null;
        if (target) {
          target.bonif = (target.bonif || 0) + Math.abs(r.amount);
          target.gross = target.gross || target.amount;
          target.amount = Math.round((target.amount + r.amount) * 100) / 100;
          continue;
        }
      }
      out.push(r);
    }

    const sum = Math.round(out.reduce((a, r) => a + r.amount, 0) * 100) / 100;
    const diff = balance === null ? null : Math.round((balance - sum) * 100) / 100;
    const verified = balance !== null && Math.abs(diff) < 0.5;
    const last4s = Array.from(new Set(out.map(r => r.last4).filter(Boolean)));
    const needsReviewCount = out.filter(r => r.needsReview).length;

    return {
      adapterId: adapter.id,
      bank: adapter.bank,
      brand,
      cardName: (brand + ' ' + adapter.bank).trim(),
      last4: last4s[0] || '',
      last4s,
      closeDate,
      dueDate,
      nextClose,
      nextDue,
      balance,
      sum,
      diff,
      verified,
      needsReviewCount,
      lines: out,
      payments,
      usdLines
    };
  }

  return { parseStatement, groupLines, itemsFromPdfjs, parseAR, parseMoney, textToISO, dotToISO, prettify };
});
