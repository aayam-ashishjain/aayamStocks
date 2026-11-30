const crypto = require('crypto');

function parseCsvMatrix(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.trim().length === 0) {
      field = '';
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function normalizeHeader(header) {
  return String(header || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function toCsv(headers, rows) {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const bodyLines = rows.map((r) => r.map((cell) => sanitizeCsvCell(cell)).join(','));
  return '\uFEFF' + [headerLine, ...bodyLines].join('\r\n');
}

function createFingerprint(parts) {
  const payload = parts.map((p) => String(p ?? '').trim().toLowerCase()).join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function parseIndianNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const upper = str.toUpperCase();
  if (
    upper === '#N/A' ||
    upper === '#VALUE!' ||
    upper === '#REF!' ||
    upper === '#DIV/0!' ||
    upper === '#NAME?' ||
    upper === 'LOADING...' ||
    upper === 'N/A' ||
    upper === 'NA' ||
    upper === '-' ||
    upper === '--'
  ) {
    return null;
  }

  let cleaned = str.replace(/[₹$,\s]/g, '');
  let multiplier = 1;
  if (/cr$/i.test(cleaned)) {
    cleaned = cleaned.replace(/cr$/i, '');
  } else if (/%$/.test(cleaned)) {
    cleaned = cleaned.replace(/%$/, '');
  }

  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return num * multiplier;
}

function parseFlexibleDate(raw) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const upper = str.toUpperCase();
  if (upper.startsWith('#') || upper === 'LOADING...' || upper === 'N/A' || upper === '-') {
    return null;
  }

  // ISO YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return formatIsoDate(Number(y), Number(m), Number(d));
  }

  // DD-MMM-YYYY or DD MMM YYYY (e.g., 14-Aug-2025)
  const monMap = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  };
  const dMonY = str.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{2,4})$/);
  if (dMonY) {
    const day = Number(dMonY[1]);
    const monKey = dMonY[2].slice(0, 3).toLowerCase();
    let year = Number(dMonY[3]);
    if (year < 100) year += 2000;
    if (monMap[monKey]) {
      return formatIsoDate(year, monMap[monKey], day);
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY (Indian default)
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    if (second <= 12 && first <= 31) {
      return formatIsoDate(year, second, first);
    }
    if (first <= 12 && second <= 31) {
      return formatIsoDate(year, first, second);
    }
  }

  // Fallback JS Date parse
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return formatIsoDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
  }

  return null;
}

function formatIsoDate(year, month, day) {
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

function getIndianFinancialYear(isoDate) {
  if (!isoDate || isoDate.length < 7) return 'Unknown';
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  if (!year || !month) return 'Unknown';
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `FY ${startYear}-${endShort}`;
}

module.exports = {
  parseCsvMatrix,
  normalizeHeader,
  sanitizeCsvCell,
  toCsv,
  createFingerprint,
  parseIndianNumber,
  parseFlexibleDate,
  getIndianFinancialYear
};
