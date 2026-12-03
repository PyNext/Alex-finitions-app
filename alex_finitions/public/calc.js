(function (global) {
  function divRound(num, den) {
    if (den < 0) {
      num = -num;
      den = -den;
    }
    if (num >= 0) return Math.floor((num + Math.floor(den / 2)) / den);
    return -Math.floor((-num + Math.floor(den / 2)) / den);
  }

  function parseDecimal(input, scale) {
    if (input == null) return 0;
    let s = String(input).trim().replace(/\s/g, '').replace(/€/g, '').replace(/%/g, '');
    if (s === '' || s === '+' || s === '-') return 0;
    let neg = false;
    if (s[0] === '+' || s[0] === '-') {
      neg = s[0] === '-';
      s = s.slice(1);
    }
    if (!s) return 0;
    const hasComma = s.includes(',');
    const hasDot = s.includes('.');
    let normalized;
    if (hasComma && hasDot) {
      normalized = s.lastIndexOf(',') > s.lastIndexOf('.')
        ? s.replace(/\./g, '').replace(',', '.')
        : s.replace(/,/g, '');
    } else if (hasComma) {
      const parts = s.split(',');
      if (parts.length !== 2) return null;
      normalized = parts[0] + '.' + parts[1];
    } else {
      normalized = s;
    }
    if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
    const bits = normalized.split('.');
    const whole = bits[0];
    const frac = bits[1] || '';
    const factor = 10 ** scale;
    const digits = (frac + '0'.repeat(scale + 1)).slice(0, scale + 1);
    const main = Number(digits.slice(0, scale) || '0');
    const next = Number(digits[scale] || '0');
    let fracValue = main + (next >= 5 ? 1 : 0);
    let wholeValue = Number(whole);
    if (fracValue >= factor) {
      wholeValue += 1;
      fracValue -= factor;
    }
    const result = wholeValue * factor + fracValue;
    return neg ? -result : result;
  }

  function formatFixed(value, scale, trim) {
    const neg = value < 0;
    const abs = Math.abs(value);
    const factor = 10 ** scale;
    const whole = Math.floor(abs / factor);
    const frac = String(abs % factor).padStart(scale, '0');
    const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
    let out = scale === 0 ? grouped : grouped + ',' + frac;
    if (trim) out = out.replace(/0+$/, '').replace(/,$/, '');
    return (neg ? '-' : '') + out;
  }

  function formatMoney(cents) {
    return formatFixed(cents, 2, false) + '\u00a0€';
  }

  global.AlexCalc = {
    divRound: divRound,
    parseDecimal: parseDecimal,
    formatFixed: formatFixed,
    formatMoney: formatMoney,
    saleFromMargin: function (purchase, marginBps) {
      return divRound(purchase * (10000 + marginBps), 10000);
    },
    marginFromSale: function (purchase, sale) {
      if (purchase <= 0) return 0;
      return divRound((sale - purchase) * 10000, purchase);
    },
    lineTotal: function (qtyMilli, unitCents) {
      return divRound(qtyMilli * unitCents, 1000);
    },
  };
})(window);
