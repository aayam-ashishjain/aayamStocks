const { pool } = require('../db/postgres');
const {
  parseCsvMatrix,
  normalizeHeader,
  parseIndianNumber,
  parseFlexibleDate
} = require('../utils/csv');

const CACHE_TTL_MS = Math.max(1, Number(process.env.SHEET_CACHE_MINUTES || 20)) * 60 * 1000;
const MANUAL_THROTTLE_MS = 20 * 1000;

let memoryCache = {
  stocks: [],
  industries: [],
  syncedAt: null,
  lastManualRefreshAt: 0,
  status: 'idle',
  message: null
};

let inFlightSync = null;

function extractSheetId(urlOrId) {
  const raw = String(urlOrId || '').trim();
  if (!raw) return null;
  const match = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9-_]{20,}$/.test(raw)) return raw;
  return null;
}

function normalizeIndustryId(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return String(num);
  }
  return trimmed;
}

function buildSheetCsvUrl(sheetId, { gid, tabName }) {
  if (gid !== undefined && gid !== null && String(gid).trim() !== '') {
    return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${encodeURIComponent(String(gid).trim())}`;
  }
  if (tabName && String(tabName).trim() !== '') {
    return `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(String(tabName).trim())}`;
  }
  return `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv`;
}

async function fetchCsvText(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'aayamStocks-Sync/1.0' }
    });
    if (!res.ok) {
      throw new Error(`Google Sheet HTTP ${res.status}`);
    }
    const text = await res.text();
    if (text.trim().startsWith('<!DOCTYPE html') || text.trim().startsWith('<html')) {
      throw new Error('Google Sheet returned HTML instead of CSV. Ensure sharing is set to "Anyone with the link can view".');
    }
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

function parseIndustriesCsv(csvText) {
  const matrix = parseCsvMatrix(csvText);
  const nonEmpty = matrix.filter((r) => r.some((c) => String(c || '').trim().length > 0));
  if (nonEmpty.length < 2) return [];

  const idAliases = ['industryid', 'indid', 'id', 'sectorid', 'industrycode', 'code'];
  const nameAliases = ['industryname', 'industry', 'indname', 'sectorname', 'sector', 'name', 'description', 'title'];
  const weightAliases = [
    'investmentweightage',
    'investmentweight',
    'weightage',
    'weight',
    'targetweightage',
    'targetweight',
    'allocation',
    'allocationpct',
    'weightagepct'
  ];

  // Scan the first few rows in case the sheet has a title/blank banner row above headers
  let headerRowIdx = -1;
  let idIdx = -1;
  let nameIdx = -1;
  let weightIdx = -1;

  const maxScan = Math.min(5, nonEmpty.length - 1);
  for (let i = 0; i < maxScan; i++) {
    const headers = nonEmpty[i].map(normalizeHeader);

    // Reject the Stocks tab if Google gviz/tq silently fell back to tab 0
    const looksLikeStocksTab =
      headers.includes('isin') &&
      (headers.includes('companyname') || headers.includes('nsesymbol') || headers.includes('liverate'));
    if (looksLikeStocksTab) return [];

    const foundId = headers.findIndex((h) => idAliases.includes(h));
    let foundName = headers.findIndex((h) => nameAliases.includes(h));
    const foundWeight = headers.findIndex((h) => weightAliases.includes(h));

    // Safe fallback for compact 2-4 column lookup sheets where the name column has a custom title
    if (foundId >= 0 && foundName === -1 && headers.length >= 2 && headers.length <= 5) {
      const nextCol = foundId + 1;
      if (nextCol < headers.length && nextCol !== foundWeight) {
        foundName = nextCol;
      }
    }

    if (foundId >= 0 && foundName >= 0 && foundId !== foundName) {
      headerRowIdx = i;
      idIdx = foundId;
      nameIdx = foundName;
      weightIdx = foundWeight;
      break;
    }
  }

  if (headerRowIdx === -1) return [];

  const out = [];
  const seen = new Set();
  for (let i = headerRowIdx + 1; i < nonEmpty.length; i++) {
    const row = nonEmpty[i];
    const industryId = normalizeIndustryId(row[idIdx]);
    const name = String(row[nameIdx] ?? '').trim();
    if (!industryId || !name || seen.has(industryId)) continue;
    seen.add(industryId);
    const weight = weightIdx >= 0 ? (parseIndianNumber(row[weightIdx]) ?? 0) : 0;
    out.push({
      industryId,
      industryName: name,
      investmentWeightage: weight
    });
  }
  return out;
}

async function fetchIndustriesFromSheet(sheetId) {
  const configuredGid = String(process.env.INDUSTRIES_SHEET_GID || '').trim();
  if (configuredGid) {
    try {
      const csv = await fetchCsvText(buildSheetCsvUrl(sheetId, { gid: configuredGid }));
      const parsed = parseIndustriesCsv(csv);
      if (parsed.length > 0) {
        return { industries: parsed, source: `gid=${configuredGid}` };
      }
    } catch (err) {
      console.warn(`Industries GID ${configuredGid} fetch warning:`, err.message);
    }
  }

  const configuredTab = String(process.env.INDUSTRIES_SHEET_TAB || '').trim();
  const candidateTabs = Array.from(
    new Set(
      [
        configuredTab,
        'Industry',
        'Industries',
        'IndustryMaster',
        'Industry Master',
        'Sectors',
        'Sector'
      ].filter(Boolean)
    )
  );

  for (const tabName of candidateTabs) {
    try {
      const csv = await fetchCsvText(buildSheetCsvUrl(sheetId, { tabName }));
      const parsed = parseIndustriesCsv(csv);
      if (parsed.length > 0) {
        return { industries: parsed, source: `tab="${tabName}"` };
      }
    } catch (err) {
      console.warn(`Industries tab "${tabName}" fetch warning:`, err.message);
    }
  }

  return { industries: [], source: null };
}

function parseStocksCsv(csvText) {
  const matrix = parseCsvMatrix(csvText);
  const nonEmpty = matrix.filter((r) => r.some((c) => String(c || '').trim().length > 0));
  if (nonEmpty.length < 2) return [];

  const headers = nonEmpty[0].map(normalizeHeader);
  const col = (...aliases) => headers.findIndex((h) => aliases.includes(h));

  const idx = {
    isin: col('isin'),
    companyName: col('companyname', 'company', 'name', 'stockname'),
    nseSymbol: col('nsesymbol', 'nse', 'symbol'),
    bseSymbol: col('bsesymbol', 'bse'),
    symbolToQuery: col('symboltoquery', 'query', 'ticker'),
    industryId: col('industryid', 'indid', 'sectorid'),
    url: col('url', 'link'),
    liveRate: col('liverate', 'cmp', 'price', 'ltp'),
    bseRate: col('bserate'),
    lastClosing: col('lastclosing', 'prevclose', 'previousclose', 'close'),
    week52Low: col('52weeklow', '52wlow'),
    week52High: col('52whigh', '52weekhigh'),
    pe: col('pe', 'peratio'),
    capitalization: col('capitalization', 'marketcap', 'mcap'),
    investmentCap: col('investmentcap', 'maxinvestment', 'cap'),
    sma5: col('5sma', 'sma5'),
    sma20: col('20sma', 'sma20'),
    sma50: col('50sma', 'sma50'),
    sma100: col('100sma', 'sma100'),
    sma200: col('200sma', 'sma200'),
    eps: col('eps'),
    srtvEtf: col('srtvetf', 'type', 'category', 'assettype'),
    buyPrice: col('buyprice', 'targetbuy', 'entryprice'),
    maxRateDate: col('maxratedate'),
    minRateDate: col('minratedate'),
    bohGreenZone: col('bohgreenzone', 'greenzone'),
    week52HighDate: col('52weekhighdate', '52whighdate'),
    week52LowDate: col('52weeklowdate', '52wlowdate')
  };

  if (idx.isin === -1 && idx.nseSymbol === -1 && idx.companyName === -1) {
    throw new Error('Stocks tab missing expected headers (ISIN, CompanyName, NSESymbol, liverate, etc.).');
  }

  const getCell = (row, i) => (i >= 0 ? String(row[i] ?? '').trim() : '');
  const out = [];
  const seenIsin = new Set();

  for (let r = 1; r < nonEmpty.length; r++) {
    const row = nonEmpty[r];
    const nseSymbol = getCell(row, idx.nseSymbol);
    const bseSymbol = getCell(row, idx.bseSymbol);
    const companyName = getCell(row, idx.companyName) || nseSymbol || bseSymbol;
    const isin = (getCell(row, idx.isin) || nseSymbol || bseSymbol).toUpperCase();
    if (!isin || !companyName || seenIsin.has(isin)) continue;
    seenIsin.add(isin);

    const liveRate = parseIndianNumber(getCell(row, idx.liveRate));
    const bseRate = parseIndianNumber(getCell(row, idx.bseRate));
    const lastClosing = parseIndianNumber(getCell(row, idx.lastClosing));
    const capRaw = getCell(row, idx.capitalization);

    out.push({
      isin,
      companyName,
      nseSymbol,
      bseSymbol,
      symbolToQuery: getCell(row, idx.symbolToQuery),
      industryId: normalizeIndustryId(getCell(row, idx.industryId)),
      url: getCell(row, idx.url),
      liveRate,
      bseRate,
      lastClosing,
      week52Low: parseIndianNumber(getCell(row, idx.week52Low)),
      week52High: parseIndianNumber(getCell(row, idx.week52High)),
      pe: parseIndianNumber(getCell(row, idx.pe)),
      capitalization: parseIndianNumber(capRaw),
      capitalizationRaw: capRaw,
      investmentCap: parseIndianNumber(getCell(row, idx.investmentCap)),
      sma5: parseIndianNumber(getCell(row, idx.sma5)),
      sma20: parseIndianNumber(getCell(row, idx.sma20)),
      sma50: parseIndianNumber(getCell(row, idx.sma50)),
      sma100: parseIndianNumber(getCell(row, idx.sma100)),
      sma200: parseIndianNumber(getCell(row, idx.sma200)),
      eps: parseIndianNumber(getCell(row, idx.eps)),
      srtvEtf: getCell(row, idx.srtvEtf),
      buyPrice: parseIndianNumber(getCell(row, idx.buyPrice)),
      maxRateDate: parseFlexibleDate(getCell(row, idx.maxRateDate)),
      minRateDate: parseFlexibleDate(getCell(row, idx.minRateDate)),
      bohGreenZone: getCell(row, idx.bohGreenZone),
      week52HighDate: parseFlexibleDate(getCell(row, idx.week52HighDate)),
      week52LowDate: parseFlexibleDate(getCell(row, idx.week52LowDate))
    });
  }

  return out;
}

function enrichStockRow(row, industryMap) {
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const dateStr = (v) => {
    if (!v) return null;
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v).slice(0, 10);
  };

  const liveRate = num(row.live_rate ?? row.liveRate);
  const bseRate = num(row.bse_rate ?? row.bseRate);
  const lastClosing = num(row.last_closing ?? row.lastClosing);
  const effectiveRate = num(row.effective_rate ?? row.effectiveRate)
    ?? (liveRate && liveRate > 0 ? liveRate : bseRate && bseRate > 0 ? bseRate : lastClosing);

  const week52High = num(row.week52_high ?? row.week52High);
  const week52Low = num(row.week52_low ?? row.week52Low);
  const buyPrice = num(row.buy_price ?? row.buyPrice);
  const sma5 = num(row.sma_5 ?? row.sma5);
  const sma20 = num(row.sma_20 ?? row.sma20);
  const sma50 = num(row.sma_50 ?? row.sma50);
  const sma100 = num(row.sma_100 ?? row.sma100);
  const sma200 = num(row.sma_200 ?? row.sma200);

  const dayChange = effectiveRate !== null && lastClosing !== null && lastClosing > 0
    ? Number((effectiveRate - lastClosing).toFixed(2))
    : null;
  const dayChangePct = dayChange !== null && lastClosing > 0
    ? Number(((dayChange / lastClosing) * 100).toFixed(2))
    : null;

  const pctFrom52wHigh = effectiveRate !== null && week52High !== null && week52High > 0
    ? Number((((effectiveRate - week52High) / week52High) * 100).toFixed(2))
    : null;

  const pctAbove52wLow = effectiveRate !== null && week52Low !== null && week52Low > 0
    ? Number((((effectiveRate - week52Low) / week52Low) * 100).toFixed(2))
    : null;

  const pctToBuyPrice = effectiveRate !== null && buyPrice !== null && buyPrice > 0
    ? Number((((effectiveRate - buyPrice) / buyPrice) * 100).toFixed(2))
    : null;

  const inBuyZone = effectiveRate !== null && buyPrice !== null && buyPrice > 0 && effectiveRate <= buyPrice;

  let trendSignal = 'Neutral';
  if (effectiveRate !== null && sma200 !== null && sma200 > 0) {
    if (sma5 && sma20 && sma50 && effectiveRate > sma5 && sma5 > sma20 && sma20 > sma50 && sma50 > sma200) {
      trendSignal = 'Bull Stack';
    } else if (effectiveRate >= sma200) {
      trendSignal = 'Above 200SMA';
    } else {
      trendSignal = 'Below 200SMA';
    }
  }

  const industryId = normalizeIndustryId(row.industry_id ?? row.industryId);
  const ind = industryMap.get(industryId) || null;

  return {
    isin: row.isin,
    companyName: row.company_name ?? row.companyName,
    nseSymbol: row.nse_symbol ?? row.nseSymbol ?? '',
    bseSymbol: row.bse_symbol ?? row.bseSymbol ?? '',
    symbolToQuery: row.symbol_to_query ?? row.symbolToQuery ?? '',
    industryId,
    industryName: ind ? ind.industryName : (industryId ? `Industry #${industryId}` : 'Unassigned'),
    industryWeightage: ind ? ind.investmentWeightage : 0,
    url: row.url ?? '',
    liveRate,
    bseRate,
    lastClosing,
    effectiveRate,
    dayChange,
    dayChangePct,
    week52Low,
    week52High,
    pctFrom52wHigh,
    pctAbove52wLow,
    pe: num(row.pe),
    capitalization: num(row.capitalization),
    capitalizationRaw: row.capitalization_raw ?? row.capitalizationRaw ?? '',
    investmentCap: num(row.investment_cap ?? row.investmentCap),
    sma5,
    sma20,
    sma50,
    sma100,
    sma200,
    eps: num(row.eps),
    srtvEtf: row.srtv_etf ?? row.srtvEtf ?? '',
    buyPrice,
    pctToBuyPrice,
    inBuyZone,
    trendSignal,
    maxRateDate: dateStr(row.max_rate_date ?? row.maxRateDate),
    minRateDate: dateStr(row.min_rate_date ?? row.minRateDate),
    bohGreenZone: row.boh_green_zone ?? row.bohGreenZone ?? '',
    week52HighDate: dateStr(row.week52_high_date ?? row.week52HighDate),
    week52LowDate: dateStr(row.week52_low_date ?? row.week52LowDate),
    rateStale: Boolean(row.rate_stale ?? row.rateStale)
  };
}

async function loadSnapshotFromDb() {
  const [indRes, stockRes, metaRes] = await Promise.all([
    pool.query('SELECT industry_id, industry_name, investment_weightage FROM industries_snapshot ORDER BY industry_name ASC'),
    pool.query('SELECT * FROM stocks_snapshot ORDER BY company_name ASC'),
    pool.query("SELECT synced_at, status, message FROM sync_metadata WHERE key = 'google_sheet'")
  ]);

  const industries = indRes.rows.map((r) => ({
    industryId: normalizeIndustryId(r.industry_id),
    industryName: r.industry_name,
    investmentWeightage: Number(r.investment_weightage || 0)
  }));
  const industryMap = new Map(industries.map((i) => [i.industryId, i]));
  const stocks = stockRes.rows.map((r) => enrichStockRow(r, industryMap));
  const meta = metaRes.rows[0] || null;

  memoryCache = {
    ...memoryCache,
    stocks,
    industries,
    syncedAt: meta?.synced_at ? new Date(meta.synced_at).toISOString() : null,
    status: meta?.status || 'idle',
    message: meta?.message || null
  };

  return memoryCache;
}

async function syncFromGoogleSheet(force = false) {
  const sheetId = extractSheetId(process.env.GOOGLE_SHEET_URL || process.env.GOOGLE_SHEET_ID);
  if (!sheetId) {
    if (!memoryCache.stocks.length) {
      await loadSnapshotFromDb();
    }
    return {
      ...memoryCache,
      status: 'unconfigured',
      message: 'Set GOOGLE_SHEET_URL (or GOOGLE_SHEET_ID) in server environment variables to sync live market rates.'
    };
  }

  if (force && Date.now() - memoryCache.lastManualRefreshAt < MANUAL_THROTTLE_MS && memoryCache.stocks.length > 0) {
    return {
      ...memoryCache,
      throttled: true,
      message: 'Recently refreshed. Wait a few seconds before forcing another sync.'
    };
  }

  if (inFlightSync) return inFlightSync;

  inFlightSync = (async () => {
    const stocksUrl = buildSheetCsvUrl(sheetId, {
      gid: process.env.STOCKS_SHEET_GID,
      tabName: process.env.STOCKS_SHEET_TAB || 'Stocks'
    });

    try {
      const [stocksCsv, industryResult] = await Promise.all([
        fetchCsvText(stocksUrl),
        fetchIndustriesFromSheet(sheetId)
      ]);

      const parsedStocks = parseStocksCsv(stocksCsv);
      const parsedIndustries = industryResult.industries;

      if (!parsedStocks.length) {
        throw new Error('Stocks tab returned 0 valid rows.');
      }

      const syncStatus = parsedIndustries.length > 0 ? 'ok' : 'warning';
      const syncMessage = parsedIndustries.length > 0
        ? null
        : 'Stocks synced, but 0 rows matched the Industry tab. Set INDUSTRIES_SHEET_GID (from #gid= in the browser URL) or exact INDUSTRIES_SHEET_TAB on Render and click Refresh Rates.';

      if (parsedIndustries.length > 0) {
        console.log(`Synced ${parsedStocks.length} stocks and ${parsedIndustries.length} industries (${industryResult.source}).`);
      } else {
        console.warn(syncMessage);
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const prevRes = await client.query(
          'SELECT isin, live_rate, bse_rate, last_closing, effective_rate FROM stocks_snapshot'
        );
        const prevMap = new Map(prevRes.rows.map((r) => [r.isin, r]));

        if (parsedIndustries.length > 0) {
          await client.query('DELETE FROM industries_snapshot');
          for (const ind of parsedIndustries) {
            await client.query(
              `INSERT INTO industries_snapshot (industry_id, industry_name, investment_weightage, synced_at)
               VALUES ($1, $2, $3, NOW())
               ON CONFLICT (industry_id) DO UPDATE SET
                 industry_name = EXCLUDED.industry_name,
                 investment_weightage = EXCLUDED.investment_weightage,
                 synced_at = NOW()`,
              [ind.industryId, ind.industryName, ind.investmentWeightage]
            );
          }
        }

        for (const s of parsedStocks) {
          const prev = prevMap.get(s.isin);
          let liveRate = s.liveRate;
          let bseRate = s.bseRate;
          let lastClosing = s.lastClosing;
          let rateStale = false;

          if ((liveRate === null || liveRate <= 0) && prev?.live_rate !== null && prev?.live_rate !== undefined) {
            liveRate = Number(prev.live_rate);
            rateStale = true;
          }
          if ((bseRate === null || bseRate <= 0) && prev?.bse_rate !== null && prev?.bse_rate !== undefined) {
            bseRate = Number(prev.bse_rate);
          }
          if ((lastClosing === null || lastClosing <= 0) && prev?.last_closing !== null && prev?.last_closing !== undefined) {
            lastClosing = Number(prev.last_closing);
          }

          const effectiveRate = (liveRate && liveRate > 0)
            ? liveRate
            : (bseRate && bseRate > 0)
              ? bseRate
              : (lastClosing && lastClosing > 0)
                ? lastClosing
                : (prev?.effective_rate ? Number(prev.effective_rate) : null);

          await client.query(
            `INSERT INTO stocks_snapshot (
              isin, company_name, nse_symbol, bse_symbol, symbol_to_query, industry_id, url,
              live_rate, bse_rate, last_closing, effective_rate, week52_low, week52_high,
              pe, capitalization, capitalization_raw, investment_cap,
              sma_5, sma_20, sma_50, sma_100, sma_200, eps, srtv_etf, buy_price,
              max_rate_date, min_rate_date, boh_green_zone, week52_high_date, week52_low_date,
              rate_stale, synced_at
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,
              $8,$9,$10,$11,$12,$13,
              $14,$15,$16,$17,
              $18,$19,$20,$21,$22,$23,$24,$25,
              $26,$27,$28,$29,$30,
              $31,NOW()
            )
            ON CONFLICT (isin) DO UPDATE SET
              company_name = EXCLUDED.company_name,
              nse_symbol = EXCLUDED.nse_symbol,
              bse_symbol = EXCLUDED.bse_symbol,
              symbol_to_query = EXCLUDED.symbol_to_query,
              industry_id = EXCLUDED.industry_id,
              url = EXCLUDED.url,
              live_rate = EXCLUDED.live_rate,
              bse_rate = EXCLUDED.bse_rate,
              last_closing = EXCLUDED.last_closing,
              effective_rate = EXCLUDED.effective_rate,
              week52_low = EXCLUDED.week52_low,
              week52_high = EXCLUDED.week52_high,
              pe = EXCLUDED.pe,
              capitalization = EXCLUDED.capitalization,
              capitalization_raw = EXCLUDED.capitalization_raw,
              investment_cap = EXCLUDED.investment_cap,
              sma_5 = EXCLUDED.sma_5,
              sma_20 = EXCLUDED.sma_20,
              sma_50 = EXCLUDED.sma_50,
              sma_100 = EXCLUDED.sma_100,
              sma_200 = EXCLUDED.sma_200,
              eps = EXCLUDED.eps,
              srtv_etf = EXCLUDED.srtv_etf,
              buy_price = EXCLUDED.buy_price,
              max_rate_date = EXCLUDED.max_rate_date,
              min_rate_date = EXCLUDED.min_rate_date,
              boh_green_zone = EXCLUDED.boh_green_zone,
              week52_high_date = EXCLUDED.week52_high_date,
              week52_low_date = EXCLUDED.week52_low_date,
              rate_stale = EXCLUDED.rate_stale,
              synced_at = NOW()`,
            [
              s.isin, s.companyName, s.nseSymbol, s.bseSymbol, s.symbolToQuery, s.industryId, s.url,
              liveRate, bseRate, lastClosing, effectiveRate, s.week52Low, s.week52High,
              s.pe, s.capitalization, s.capitalizationRaw, s.investmentCap,
              s.sma5, s.sma20, s.sma50, s.sma100, s.sma200, s.eps, s.srtvEtf, s.buyPrice,
              s.maxRateDate, s.minRateDate, s.bohGreenZone, s.week52HighDate, s.week52LowDate,
              rateStale
            ]
          );
        }

        await client.query(
          `INSERT INTO sync_metadata (key, synced_at, stock_count, industry_count, status, message)
           VALUES ('google_sheet', NOW(), $1, $2, $3, $4)
           ON CONFLICT (key) DO UPDATE SET
             synced_at = NOW(),
             stock_count = EXCLUDED.stock_count,
             industry_count = EXCLUDED.industry_count,
             status = EXCLUDED.status,
             message = EXCLUDED.message`,
          [parsedStocks.length, parsedIndustries.length, syncStatus, syncMessage]
        );

        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK');
        throw dbErr;
      } finally {
        client.release();
      }

      const fresh = await loadSnapshotFromDb();
      if (force) {
        memoryCache.lastManualRefreshAt = Date.now();
      }
      return fresh;
    } catch (err) {
      console.error('Google Sheet sync failed:', err.message);
      if (!memoryCache.stocks.length) {
        await loadSnapshotFromDb().catch(() => {});
      }
      memoryCache.status = 'error';
      memoryCache.message = err.message;
      return memoryCache;
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

async function getStocksData() {
  if (!memoryCache.stocks.length && !memoryCache.syncedAt) {
    await loadSnapshotFromDb().catch(() => {});
  }

  const ageMs = memoryCache.syncedAt
    ? Date.now() - new Date(memoryCache.syncedAt).getTime()
    : Number.POSITIVE_INFINITY;

  if (ageMs >= CACHE_TTL_MS || !memoryCache.stocks.length) {
    await syncFromGoogleSheet(false);
  }

  return {
    stocks: memoryCache.stocks,
    industries: memoryCache.industries,
    syncedAt: memoryCache.syncedAt,
    cacheMinutes: Math.round(CACHE_TTL_MS / 60000),
    status: memoryCache.status,
    message: memoryCache.message
  };
}

module.exports = { getStocksData, syncFromGoogleSheet, loadSnapshotFromDb };
