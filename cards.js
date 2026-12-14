/* Korsé · lógica de tarjetas de crédito (cierre, vencimiento y cuotas).
   Sin dependencias: sirve en el navegador y en Node para las pruebas. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KorseCards = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const pad = (n) => String(n).padStart(2, '0');
  const dim = (y, m0) => new Date(y, m0 + 1, 0).getDate();            // días del mes (m0: 0-11)
  const clampDay = (v) => Math.min(31, Math.max(1, Math.round(Number(v) || 1)));

  // Fecha ISO para el mes m0 (puede ser mayor a 11 o menor a 0) y el día pedido, ajustando meses cortos.
  function iso(y, m0, day) {
    const base = new Date(y, m0, 1), yy = base.getFullYear(), mm = base.getMonth();
    return yy + '-' + pad(mm + 1) + '-' + pad(Math.min(day, dim(yy, mm)));
  }

  // Resúmenes en los que cae una compra y sus cuotas. Una compra hecha hasta el día de cierre (inclusive)
  // entra en el resumen de ese mes; después del cierre, en el del mes siguiente.
  function installments(card, isoDate, n) {
    const [y, m, d] = String(isoDate).split('-').map(Number);
    const closeDay = clampDay(card.closeDay), dueDay = clampDay(card.dueDay);
    const total = Math.max(1, Math.round(Number(n) || 1));
    const firstClose = (m - 1) + (d > Math.min(closeDay, dim(y, m - 1)) ? 1 : 0);
    const dueShift = dueDay > closeDay ? 0 : 1;                       // si vence después del cierre, es el mismo mes; si no, el siguiente
    const out = [];
    for (let k = 0; k < total; k++) {
      out.push({ k: k + 1, n: total, closeDate: iso(y, firstClose + k, closeDay), dueDate: iso(y, firstClose + k + dueShift, dueDay) });
    }
    return out;
  }

  // Reparte un monto en cuotas con centavos exactos (la última absorbe la diferencia).
  function split(amount, n) {
    const total = Math.round((Number(amount) || 0) * 100), cnt = Math.max(1, Math.round(Number(n) || 1));
    const base = Math.floor(total / cnt), out = Array(cnt).fill(base / 100);
    out[cnt - 1] = (total - base * (cnt - 1)) / 100;
    return out;
  }

  return { installments, split, iso };
});
