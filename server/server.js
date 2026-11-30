require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { OAuth2Client } = require('google-auth-library');
const { pool, initDb } = require('./db/postgres');
const { signUserToken, requireAuth } = require('./middleware/auth');
const { getStocksData, syncFromGoogleSheet } = require('./services/sheetsSync');
const { previewFifoSale, executeFifoSale, updateFifoSale, updatePurchaseWithFifoSync, reverseFifoSale } = require('./services/fifoEngine');
const {
  createFingerprint,
  parseIndianNumber,
  parseFlexibleDate,
  getIndianFinancialYear
} = require('./utils/csv');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ crossOriginOpenerPolicy: false }));

const allowedOrigins = String(process.env.CLIENT_URL || 'http://localhost:4200')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
      return cb(null, true);
    }
    return cb(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true
}));

app.use(express.json({ limit: '5mb' }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again in 15 minutes.' }
});

const googleClientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
const googleOAuthClient = googleClientId ? new OAuth2Client(googleClientId) : null;

function maskAccountId(raw) {
  const clean = String(raw || '').trim();
  if (clean.length <= 4) return clean;
  return `${'*'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

function isoDateOnly(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

// ============================================================================
// Health & Public Auth Config
// ============================================================================

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'aayamStocks', timestamp: new Date().toISOString() });
});

app.get('/api/auth/config', (_req, res) => {
  res.json({ googleClientId });
});

// ============================================================================
// Authentication (Email/Password + Gmail Sign-In)
// ============================================================================

app.post('/api/auth/register', authLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const name = String(req.body?.name || '').trim();
  const password = String(req.body?.password || '');

  if (!name) return res.status(400).json({ error: 'Full Name is required.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
  }

  try {
    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(
      'INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)',
      [id, email, name, passwordHash]
    );
    const user = { id, email, name };
    res.status(201).json({ token: signUserToken(user), user });
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'Email is already registered. Sign in instead.' });
    }
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  try {
    const { rows } = await pool.query(
      'SELECT id, email, name, password_hash, avatar_url FROM users WHERE email = $1',
      [email]
    );
    const row = rows[0];
    if (!row) return res.status(401).json({ error: 'Invalid email or password.' });
    if (!row.password_hash) {
      return res.status(400).json({ error: 'This account uses Google Sign-In. Continue with Google.' });
    }

    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid email or password.' });

    const user = { id: row.id, email: row.email, name: row.name, avatarUrl: row.avatar_url || null };
    res.json({ token: signUserToken(user), user });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed.' });
  }
});

app.post('/api/auth/google', authLimiter, async (req, res) => {
  if (!googleOAuthClient) {
    return res.status(501).json({ error: 'Google Sign-In is not configured on the server yet (missing GOOGLE_CLIENT_ID).' });
  }
  const credential = String(req.body?.credential || '').trim();
  if (!credential) {
    return res.status(400).json({ error: 'Missing Google ID token.' });
  }

  try {
    const ticket = await googleOAuthClient.verifyIdToken({
      idToken: credential,
      audience: googleClientId
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.email || !payload.email_verified) {
      return res.status(401).json({ error: 'Google account email is not verified.' });
    }

    const email = String(payload.email).toLowerCase();
    const googleSub = String(payload.sub);
    const name = String(payload.name || email.split('@')[0]);
    const avatarUrl = payload.picture || null;

    let { rows } = await pool.query(
      'SELECT id, email, name, google_sub, avatar_url FROM users WHERE google_sub = $1 OR email = $2 LIMIT 1',
      [googleSub, email]
    );

    let user;
    if (rows[0]) {
      const existing = rows[0];
      await pool.query(
        'UPDATE users SET google_sub = COALESCE(google_sub, $1), avatar_url = COALESCE($2, avatar_url) WHERE id = $3',
        [googleSub, avatarUrl, existing.id]
      );
      user = { id: existing.id, email: existing.email, name: existing.name, avatarUrl: avatarUrl || existing.avatar_url };
    } else {
      const id = crypto.randomUUID();
      await pool.query(
        'INSERT INTO users (id, email, name, google_sub, avatar_url) VALUES ($1, $2, $3, $4, $5)',
        [id, email, name, googleSub, avatarUrl]
      );
      user = { id, email, name, avatarUrl };
    }

    res.json({ token: signUserToken(user), user });
  } catch (err) {
    console.error('Google auth error:', err.message);
    res.status(401).json({ error: 'Google Sign-In verification failed.' });
  }
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, email, name, avatar_url, created_at FROM users WHERE id = $1',
      [req.user.sub]
    );
    if (!rows[0]) return res.status(401).json({ error: 'User not found.' });
    res.json({
      user: {
        id: rows[0].id,
        email: rows[0].email,
        name: rows[0].name,
        avatarUrl: rows[0].avatar_url || null
      }
    });
  } catch (err) {
    console.error('Auth me error:', err);
    res.status(500).json({ error: 'Could not load session.' });
  }
});

// ============================================================================
// Google Sheet Master Stocks + Industries (20-min cache + On-Demand Refresh)
// ============================================================================

app.get('/api/stocks', requireAuth, async (_req, res) => {
  try {
    const data = await getStocksData();
    res.json(data);
  } catch (err) {
    console.error('GET /api/stocks error:', err);
    res.status(500).json({ error: 'Failed to load master stock sheet.' });
  }
});

app.post('/api/stocks/refresh', requireAuth, async (_req, res) => {
  try {
    const data = await syncFromGoogleSheet(true);
    res.json(data);
  } catch (err) {
    console.error('POST /api/stocks/refresh error:', err);
    res.status(500).json({ error: 'Failed to refresh Google Sheet.' });
  }
});

// ============================================================================
// Demat Accounts
// ============================================================================

app.get('/api/demat-accounts', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, nickname, broker_name, depository, dp_id, account_id, holder_name, linked_bank, is_active, created_at
       FROM demat_accounts
       WHERE user_id = $1
       ORDER BY is_active DESC, created_at ASC`,
      [req.user.sub]
    );
    res.json(rows.map((r) => ({
      id: r.id,
      nickname: r.nickname,
      brokerName: r.broker_name,
      depository: r.depository,
      dpId: r.dp_id || '',
      accountIdMasked: maskAccountId(r.account_id),
      accountLast4: String(r.account_id || '').slice(-4),
      holderName: r.holder_name || '',
      linkedBank: r.linked_bank || '',
      isActive: Boolean(r.is_active),
      createdAt: r.created_at
    })));
  } catch (err) {
    console.error('GET demat error:', err);
    res.status(500).json({ error: 'Could not fetch Demat accounts.' });
  }
});

app.post('/api/demat-accounts', requireAuth, async (req, res) => {
  const nickname = String(req.body?.nickname || '').trim();
  const brokerName = String(req.body?.brokerName || '').trim();
  const depository = String(req.body?.depository || 'CDSL').trim().toUpperCase();
  const dpId = String(req.body?.dpId || '').trim();
  const accountId = String(req.body?.accountId || '').trim();
  const holderName = String(req.body?.holderName || '').trim();
  const linkedBank = String(req.body?.linkedBank || '').trim();

  if (!nickname || !brokerName || !accountId) {
    return res.status(400).json({ error: 'Account Nickname, Broker Name, and Account/BO ID are required.' });
  }

  try {
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO demat_accounts (id, user_id, nickname, broker_name, depository, dp_id, account_id, holder_name, linked_bank)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, req.user.sub, nickname, brokerName, depository === 'NSDL' ? 'NSDL' : 'CDSL', dpId || null, accountId, holderName || null, linkedBank || null]
    );
    res.status(201).json({
      id,
      nickname,
      brokerName,
      depository: depository === 'NSDL' ? 'NSDL' : 'CDSL',
      dpId,
      accountIdMasked: maskAccountId(accountId),
      accountLast4: accountId.slice(-4),
      holderName,
      linkedBank,
      isActive: true
    });
  } catch (err) {
    console.error('POST demat error:', err);
    res.status(500).json({ error: 'Could not save Demat account.' });
  }
});

app.patch('/api/demat-accounts/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const nickname = req.body?.nickname !== undefined ? String(req.body.nickname).trim() : null;
  const brokerName = req.body?.brokerName !== undefined ? String(req.body.brokerName).trim() : null;
  const linkedBank = req.body?.linkedBank !== undefined ? String(req.body.linkedBank).trim() : null;
  const holderName = req.body?.holderName !== undefined ? String(req.body.holderName).trim() : null;
  const isActive = typeof req.body?.isActive === 'boolean' ? req.body.isActive : null;

  try {
    const { rowCount } = await pool.query(
      `UPDATE demat_accounts
       SET nickname = COALESCE($1, nickname),
           broker_name = COALESCE($2, broker_name),
           linked_bank = COALESCE($3, linked_bank),
           holder_name = COALESCE($4, holder_name),
           is_active = COALESCE($5, is_active)
       WHERE id = $6 AND user_id = $7`,
      [nickname, brokerName, linkedBank, holderName, isActive, id, req.user.sub]
    );
    if (!rowCount) return res.status(404).json({ error: 'Demat account not found.' });
    res.json({ updated: id });
  } catch (err) {
    console.error('PATCH demat error:', err);
    res.status(500).json({ error: 'Could not update Demat account.' });
  }
});

app.put('/api/demat-accounts/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const nickname = String(req.body?.nickname || '').trim();
  const brokerName = String(req.body?.brokerName || '').trim();
  const depository = String(req.body?.depository || 'CDSL').trim().toUpperCase() === 'NSDL' ? 'NSDL' : 'CDSL';
  const dpId = String(req.body?.dpId || '').trim() || null;
  const accountIdRaw = String(req.body?.accountId || '').trim();
  const holderName = String(req.body?.holderName || '').trim() || null;
  const linkedBank = String(req.body?.linkedBank || '').trim() || null;
  const isActive = typeof req.body?.isActive === 'boolean' ? req.body.isActive : true;

  if (!nickname || !brokerName) {
    return res.status(400).json({ error: 'Account Nickname and Broker Name are required.' });
  }

  try {
    const { rowCount } = await pool.query(
      `UPDATE demat_accounts
       SET nickname = $1,
           broker_name = $2,
           depository = $3,
           dp_id = $4,
           account_id = CASE WHEN $5 <> '' THEN $5 ELSE account_id END,
           holder_name = $6,
           linked_bank = $7,
           is_active = $8
       WHERE id = $9 AND user_id = $10`,
      [nickname, brokerName, depository, dpId, accountIdRaw, holderName, linkedBank, isActive, id, req.user.sub]
    );
    if (!rowCount) return res.status(404).json({ error: 'Demat account not found.' });
    res.json({ updated: id });
  } catch (err) {
    console.error('PUT demat error:', err);
    res.status(500).json({ error: 'Could not update Demat account.' });
  }
});

app.delete('/api/demat-accounts/:id', requireAuth, async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM demat_accounts WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.sub]
    );
    if (!rowCount) return res.status(404).json({ error: 'Demat account not found.' });
    res.json({ deleted: req.params.id });
  } catch (err) {
    if (err?.code === '23503') {
      return res.status(409).json({ error: 'This Demat account has linked trades. Archive (deactivate) it instead of deleting.' });
    }
    console.error('DELETE demat error:', err);
    res.status(500).json({ error: 'Could not delete Demat account.' });
  }
});

// ============================================================================
// Purchases
// ============================================================================

app.get('/api/purchases', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.*, d.nickname AS demat_nickname, d.broker_name
       FROM purchases p
       INNER JOIN demat_accounts d ON d.id = p.demat_account_id
       WHERE p.user_id = $1
       ORDER BY p.trade_date DESC, p.created_at DESC`,
      [req.user.sub]
    );
    res.json(rows.map((r) => {
      const qty = Number(r.quantity);
      const rem = Number(r.remaining_qty);
      const rate = Number(r.rate);
      const charges = Number(r.charges || 0);
      const totalCost = round2(qty * rate + charges);
      const effectiveRate = qty > 0 ? round2(totalCost / qty) : rate;
      return {
        id: r.id,
        dematAccountId: r.demat_account_id,
        dematNickname: r.demat_nickname,
        brokerName: r.broker_name,
        isin: r.isin,
        symbol: r.symbol,
        companyName: r.company_name,
        tradeDate: isoDateOnly(r.trade_date),
        quantity: qty,
        remainingQty: rem,
        soldQty: round2(qty - rem),
        rate,
        charges,
        effectiveRate,
        totalCost,
        status: rem <= 0 ? 'CLOSED' : rem < qty ? 'PARTIAL' : 'OPEN',
        tradeType: r.trade_type,
        orderRef: r.order_ref || '',
        notes: r.notes || ''
      };
    }));
  } catch (err) {
    console.error('GET purchases error:', err);
    res.status(500).json({ error: 'Could not load purchases.' });
  }
});

app.post('/api/purchases', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim();
  const isin = String(req.body?.isin || '').trim().toUpperCase();
  let symbol = String(req.body?.symbol || '').trim().toUpperCase();
  let companyName = String(req.body?.companyName || '').trim();
  const tradeDate = parseFlexibleDate(req.body?.tradeDate);
  const quantity = Number(req.body?.quantity);
  const rate = Number(req.body?.rate);
  const charges = Math.max(0, Number(req.body?.charges || 0));
  const tradeType = String(req.body?.tradeType || 'DELIVERY').trim().toUpperCase();
  const orderRef = String(req.body?.orderRef || '').trim() || null;
  const notes = String(req.body?.notes || '').trim() || null;

  if (!dematAccountId) return res.status(400).json({ error: 'Select a Demat account.' });
  if (!isin) return res.status(400).json({ error: 'Select a valid stock (ISIN required).' });
  if (!tradeDate) return res.status(400).json({ error: 'Enter a valid purchase date.' });
  if (!Number.isFinite(quantity) || quantity <= 0) return res.status(400).json({ error: 'Quantity must be greater than 0.' });
  if (!Number.isFinite(rate) || rate <= 0) return res.status(400).json({ error: 'Rate must be greater than 0.' });

  try {
    const dematCheck = await pool.query(
      'SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2',
      [dematAccountId, req.user.sub]
    );
    if (!dematCheck.rows.length) {
      return res.status(403).json({ error: 'Selected Demat account does not belong to you.' });
    }

    if (!symbol || !companyName) {
      const stockRes = await pool.query(
        'SELECT nse_symbol, bse_symbol, company_name FROM stocks_snapshot WHERE isin = $1',
        [isin]
      );
      if (stockRes.rows[0]) {
        symbol = symbol || stockRes.rows[0].nse_symbol || stockRes.rows[0].bse_symbol || isin;
        companyName = companyName || stockRes.rows[0].company_name;
      }
    }

    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO purchases (
        id, user_id, demat_account_id, isin, symbol, company_name,
        trade_date, quantity, remaining_qty, rate, charges, trade_type, order_ref, notes
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        id, req.user.sub, dematAccountId, isin, symbol || isin, companyName || symbol || isin,
        tradeDate, quantity, quantity, rate, charges, tradeType, orderRef, notes
      ]
    );
    res.status(201).json({ id });
  } catch (err) {
    console.error('POST purchase error:', err);
    res.status(500).json({ error: 'Could not save purchase.' });
  }
});

function normalizeSymbolKey(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^(NSE|BSE|BOM):/, '')
    .replace(/\.(NS|BO)$/, '')
    .replace(/-EQ$/, '')
    .trim();
}

app.post('/api/purchases/import-baseline', requireAuth, async (req, res) => {
  const defaultDematId = String(req.body?.dematAccountId || '').trim();
  const defaultDateRaw = String(req.body?.defaultDate || '').trim();
  const fallbackDate = defaultDateRaw ? parseFlexibleDate(defaultDateRaw) : null;
  const skipDuplicates = req.body?.skipDuplicates !== false;
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];

  if (!defaultDematId) {
    return res.status(400).json({ error: 'Select a Demat account for the baseline holdings import.' });
  }
  if (!rows.length) {
    return res.status(400).json({ error: 'No baseline holding rows provided.' });
  }

  try {
    const [dematRes, stocksRes, existingRes] = await Promise.all([
      pool.query(
        'SELECT id, nickname, broker_name FROM demat_accounts WHERE user_id = $1',
        [req.user.sub]
      ),
      pool.query(
        'SELECT isin, company_name, nse_symbol, bse_symbol, symbol_to_query FROM stocks_snapshot'
      ),
      skipDuplicates
        ? pool.query(
            'SELECT demat_account_id, isin, trade_date, quantity, rate FROM purchases WHERE user_id = $1',
            [req.user.sub]
          )
        : Promise.resolve({ rows: [] })
    ]);

    const userDemats = dematRes.rows;
    if (!userDemats.some((d) => d.id === defaultDematId)) {
      return res.status(403).json({ error: 'Selected Demat account does not belong to you.' });
    }

    const dematByAlias = new Map();
    for (const d of userDemats) {
      if (d.nickname) dematByAlias.set(String(d.nickname).trim().toLowerCase(), d.id);
      if (d.broker_name && !dematByAlias.has(String(d.broker_name).trim().toLowerCase())) {
        dematByAlias.set(String(d.broker_name).trim().toLowerCase(), d.id);
      }
    }

    const byIsin = new Map();
    const bySymbol = new Map();
    for (const st of stocksRes.rows) {
      const isinKey = String(st.isin || '').trim().toUpperCase();
      if (isinKey) byIsin.set(isinKey, st);

      const nseKey = normalizeSymbolKey(st.nse_symbol);
      const bseKey = normalizeSymbolKey(st.bse_symbol);
      const qKey = normalizeSymbolKey(st.symbol_to_query);
      if (nseKey && !bySymbol.has(nseKey)) bySymbol.set(nseKey, st);
      if (bseKey && !bySymbol.has(bseKey)) bySymbol.set(bseKey, st);
      if (qKey && !bySymbol.has(qKey)) bySymbol.set(qKey, st);
    }

    const makeDupKey = (dematId, isin, tradeDate, qty, rate) =>
      `${dematId}|${isin}|${tradeDate}|${Number(qty).toFixed(4)}|${Number(rate).toFixed(4)}`;

    const existingKeys = new Set();
    for (const ex of existingRes.rows) {
      existingKeys.add(
        makeDupKey(ex.demat_account_id, String(ex.isin).toUpperCase(), isoDateOnly(ex.trade_date), ex.quantity, ex.rate)
      );
    }

    let inserted = 0;
    let skippedDuplicates = 0;
    let invalid = 0;
    let matchedSheet = 0;
    let unmatchedSheet = 0;
    const errors = [];

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      for (let i = 0; i < rows.length; i++) {
        const item = rows[i] || {};
        const rowNum = i + 2;

        const rawIsin = String(item.isin || '').trim().toUpperCase();
        const rawSymbol = String(item.symbol || '').trim().toUpperCase();
        const normSym = normalizeSymbolKey(rawSymbol);

        if (!rawIsin && !normSym) {
          invalid++;
          if (errors.length < 10) errors.push(`Row ${rowNum}: Missing both ISIN and Symbol.`);
          continue;
        }

        const tradeDate = parseFlexibleDate(item.date || item.tradeDate) || fallbackDate;
        const quantity = parseIndianNumber(item.quantity);
        const rate = parseIndianNumber(item.rate);
        const charges = Math.max(0, parseIndianNumber(item.charges) ?? 0);

        if (!tradeDate) {
          invalid++;
          if (errors.length < 10) errors.push(`Row ${rowNum} (${rawSymbol || rawIsin}): Invalid or missing Date.`);
          continue;
        }
        if (quantity === null || quantity <= 0) {
          invalid++;
          if (errors.length < 10) errors.push(`Row ${rowNum} (${rawSymbol || rawIsin}): Quantity must be > 0.`);
          continue;
        }
        if (rate === null || rate <= 0) {
          invalid++;
          if (errors.length < 10) errors.push(`Row ${rowNum} (${rawSymbol || rawIsin}): Rate must be > 0.`);
          continue;
        }

        // Resolve against Google Sheet snapshot via ISIN first, then Symbol
        let matched = null;
        if (rawIsin) {
          matched = byIsin.get(rawIsin) || bySymbol.get(normalizeSymbolKey(rawIsin)) || null;
        }
        if (!matched && normSym) {
          matched = bySymbol.get(normSym) || byIsin.get(rawSymbol) || null;
        }

        if (matched) matchedSheet++;
        else unmatchedSheet++;

        const resolvedIsin = matched?.isin || rawIsin || normSym;
        const resolvedSymbol = matched?.nse_symbol || matched?.bse_symbol || normSym || rawIsin;
        const resolvedCompany = matched?.company_name || String(item.companyName || '').trim() || resolvedSymbol;

        const rowDematRaw = String(item.demat || '').trim().toLowerCase();
        const targetDematId = (rowDematRaw && dematByAlias.get(rowDematRaw)) || defaultDematId;

        const dupKey = makeDupKey(targetDematId, resolvedIsin, tradeDate, quantity, rate);
        if (skipDuplicates && existingKeys.has(dupKey)) {
          skippedDuplicates++;
          continue;
        }

        const notes = String(item.notes || '').trim() || 'Baseline holding import';
        await client.query(
          `INSERT INTO purchases (
            id, user_id, demat_account_id, isin, symbol, company_name,
            trade_date, quantity, remaining_qty, rate, charges, trade_type, order_ref, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            crypto.randomUUID(),
            req.user.sub,
            targetDematId,
            resolvedIsin,
            resolvedSymbol,
            resolvedCompany,
            tradeDate,
            quantity,
            quantity,
            rate,
            charges,
            'BASELINE',
            'BASELINE-CSV',
            notes
          ]
        );
        existingKeys.add(dupKey);
        inserted++;
      }

      await client.query('COMMIT');
    } catch (dbErr) {
      await client.query('ROLLBACK');
      throw dbErr;
    } finally {
      client.release();
    }

    res.json({
      inserted,
      skippedDuplicates,
      invalid,
      matchedSheet,
      unmatchedSheet,
      errors
    });
  } catch (err) {
    console.error('POST baseline holdings import error:', err);
    res.status(500).json({ error: 'Baseline holdings CSV import failed.' });
  }
});

app.put('/api/purchases/:id', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim();
  const isin = String(req.body?.isin || '').trim().toUpperCase();
  let symbol = String(req.body?.symbol || '').trim().toUpperCase();
  let companyName = String(req.body?.companyName || '').trim();
  const tradeDate = parseFlexibleDate(req.body?.tradeDate);
  const quantity = Number(req.body?.quantity);
  const rate = Number(req.body?.rate);
  const charges = Math.max(0, Number(req.body?.charges || 0));
  const tradeType = String(req.body?.tradeType || 'DELIVERY').trim().toUpperCase();
  const orderRef = String(req.body?.orderRef || '').trim() || null;
  const notes = String(req.body?.notes || '').trim() || null;

  if (!tradeDate) return res.status(400).json({ error: 'Enter a valid purchase date.' });
  if (!Number.isFinite(quantity) || quantity <= 0) return res.status(400).json({ error: 'Quantity must be greater than 0.' });
  if (!Number.isFinite(rate) || rate <= 0) return res.status(400).json({ error: 'Rate must be greater than 0.' });

  try {
    if (isin && (!symbol || !companyName)) {
      const stockRes = await pool.query(
        'SELECT nse_symbol, bse_symbol, company_name FROM stocks_snapshot WHERE isin = $1',
        [isin]
      );
      if (stockRes.rows[0]) {
        symbol = symbol || stockRes.rows[0].nse_symbol || stockRes.rows[0].bse_symbol || isin;
        companyName = companyName || stockRes.rows[0].company_name;
      }
    }

    const result = await updatePurchaseWithFifoSync({
      userId: req.user.sub,
      purchaseId: req.params.id,
      dematAccountId,
      isin,
      symbol,
      companyName,
      tradeDate,
      quantity,
      rate,
      charges,
      tradeType,
      orderRef,
      notes
    });
    res.json(result);
  } catch (err) {
    console.error('PUT purchase error:', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Could not update purchase lot.' });
  }
});

app.delete('/api/purchases/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT quantity, remaining_qty FROM purchases WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.sub]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Purchase lot not found.' });
    if (Number(rows[0].remaining_qty) < Number(rows[0].quantity)) {
      return res.status(409).json({
        error: 'Part or all of this purchase lot has already been matched by a FIFO sale. Reverse that sale first.'
      });
    }
    await pool.query('DELETE FROM purchases WHERE id = $1 AND user_id = $2', [req.params.id, req.user.sub]);
    res.json({ deleted: req.params.id });
  } catch (err) {
    console.error('DELETE purchase error:', err);
    res.status(500).json({ error: 'Could not delete purchase.' });
  }
});

// ============================================================================
// FIFO Sales
// ============================================================================

app.get('/api/sales', requireAuth, async (req, res) => {
  try {
    const [salesRes, allocRes] = await Promise.all([
      pool.query(
        `SELECT s.*, d.nickname AS demat_nickname, d.broker_name
         FROM sales s
         INNER JOIN demat_accounts d ON d.id = s.demat_account_id
         WHERE s.user_id = $1
         ORDER BY s.sell_date DESC, s.created_at DESC`,
        [req.user.sub]
      ),
      pool.query(
        `SELECT a.*, s.isin, s.symbol, s.company_name, d.nickname AS demat_nickname
         FROM sale_allocations a
         INNER JOIN sales s ON s.id = a.sale_id
         INNER JOIN demat_accounts d ON d.id = s.demat_account_id
         WHERE a.user_id = $1
         ORDER BY a.sell_date DESC, a.buy_date ASC`,
        [req.user.sub]
      )
    ]);

    const sales = salesRes.rows.map((r) => ({
      id: r.id,
      dematAccountId: r.demat_account_id,
      dematNickname: r.demat_nickname,
      brokerName: r.broker_name,
      isin: r.isin,
      symbol: r.symbol,
      companyName: r.company_name,
      sellDate: isoDateOnly(r.sell_date),
      quantity: Number(r.quantity),
      sellRate: Number(r.sell_rate),
      charges: Number(r.charges || 0),
      grossProceeds: round2(Number(r.quantity) * Number(r.sell_rate)),
      netProceeds: round2(Number(r.quantity) * Number(r.sell_rate) - Number(r.charges || 0)),
      realizedPnl: round2(Number(r.realized_pnl)),
      financialYear: getIndianFinancialYear(isoDateOnly(r.sell_date)),
      orderRef: r.order_ref || '',
      notes: r.notes || ''
    }));

    const allocations = allocRes.rows.map((a) => ({
      id: a.id,
      saleId: a.sale_id,
      purchaseId: a.purchase_id,
      dematNickname: a.demat_nickname,
      isin: a.isin,
      symbol: a.symbol,
      companyName: a.company_name,
      buyDate: isoDateOnly(a.buy_date),
      sellDate: isoDateOnly(a.sell_date),
      allocatedQty: Number(a.allocated_qty),
      buyRate: Number(a.buy_rate),
      effectiveBuyRate: Number(a.effective_buy_rate),
      sellRate: Number(a.sell_rate),
      allocatedSellCharges: Number(a.allocated_sell_charges || 0),
      realizedPnl: round2(Number(a.realized_pnl)),
      holdingDays: Number(a.holding_days),
      taxType: a.tax_type,
      financialYear: a.financial_year
    }));

    res.json({ sales, allocations });
  } catch (err) {
    console.error('GET sales error:', err);
    res.status(500).json({ error: 'Could not load sales history.' });
  }
});

app.post('/api/sales/preview', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim();
  const isin = String(req.body?.isin || '').trim().toUpperCase();
  const sellDate = parseFlexibleDate(req.body?.sellDate) || new Date().toISOString().slice(0, 10);
  const quantity = Number(req.body?.quantity);
  const sellRate = Number(req.body?.sellRate);
  const charges = Math.max(0, Number(req.body?.charges || 0));
  const excludeSaleId = String(req.body?.excludeSaleId || '').trim() || null;

  if (!dematAccountId || !isin || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(sellRate) || sellRate <= 0) {
    return res.status(400).json({ error: 'Provide Demat account, stock, positive quantity, and positive sell rate.' });
  }

  try {
    const plan = await previewFifoSale({
      userId: req.user.sub,
      dematAccountId,
      isin,
      sellDate,
      quantity,
      sellRate,
      charges,
      excludeSaleId
    });
    res.json(plan);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Could not preview FIFO sale.' });
  }
});

app.post('/api/sales', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim();
  const isin = String(req.body?.isin || '').trim().toUpperCase();
  const sellDate = parseFlexibleDate(req.body?.sellDate);
  const quantity = Number(req.body?.quantity);
  const sellRate = Number(req.body?.sellRate);
  const charges = Math.max(0, Number(req.body?.charges || 0));
  const orderRef = String(req.body?.orderRef || '').trim() || null;
  const notes = String(req.body?.notes || '').trim() || null;

  if (!dematAccountId || !isin || !sellDate || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(sellRate) || sellRate <= 0) {
    return res.status(400).json({ error: 'Provide Demat account, stock, sell date, positive quantity, and positive sell rate.' });
  }

  try {
    const result = await executeFifoSale({
      userId: req.user.sub,
      dematAccountId,
      isin,
      sellDate,
      quantity,
      sellRate,
      charges,
      orderRef,
      notes
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Could not book FIFO sale.' });
  }
});

app.put('/api/sales/:id', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim();
  const isin = String(req.body?.isin || '').trim().toUpperCase();
  const sellDate = parseFlexibleDate(req.body?.sellDate);
  const quantity = Number(req.body?.quantity);
  const sellRate = Number(req.body?.sellRate);
  const charges = Math.max(0, Number(req.body?.charges || 0));
  const orderRef = String(req.body?.orderRef || '').trim() || null;
  const notes = String(req.body?.notes || '').trim() || null;

  if (!sellDate || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(sellRate) || sellRate <= 0) {
    return res.status(400).json({ error: 'Provide valid sell date, positive quantity, and positive sell rate.' });
  }

  try {
    const result = await updateFifoSale({
      userId: req.user.sub,
      saleId: req.params.id,
      dematAccountId,
      isin,
      sellDate,
      quantity,
      sellRate,
      charges,
      orderRef,
      notes
    });
    res.json(result);
  } catch (err) {
    console.error('PUT sale error:', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Could not update FIFO sale.' });
  }
});

app.delete('/api/sales/:id', requireAuth, async (req, res) => {
  try {
    const result = await reverseFifoSale(req.user.sub, req.params.id);
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Could not reverse sale.' });
  }
});

// ============================================================================
// Portfolio Summary, Open Holdings & Sector Weightage Analytics
// ============================================================================

app.get('/api/portfolio/summary', requireAuth, async (req, res) => {
  const fyFilter = String(req.query?.fy || 'ALL').trim();

  try {
    const [sheetData, openLotsRes, allocRes, divRes, bankRes] = await Promise.all([
      getStocksData(),
      pool.query(
        `SELECT p.*, d.nickname AS demat_nickname, d.broker_name
         FROM purchases p
         INNER JOIN demat_accounts d ON d.id = p.demat_account_id
         WHERE p.user_id = $1 AND p.remaining_qty > 0
         ORDER BY p.trade_date ASC`,
        [req.user.sub]
      ),
      pool.query(
        `SELECT realized_pnl, tax_type, financial_year
         FROM sale_allocations
         WHERE user_id = $1`,
        [req.user.sub]
      ),
      pool.query(
        `SELECT gross_amount, tds_amount, net_amount, financial_year
         FROM dividends
         WHERE user_id = $1`,
        [req.user.sub]
      ),
      pool.query(
        `SELECT debit, credit, category, financial_year
         FROM bank_transactions
         WHERE user_id = $1`,
        [req.user.sub]
      )
    ]);

    const stockByIsin = new Map(sheetData.stocks.map((s) => [s.isin, s]));
    const industryMap = new Map(sheetData.industries.map((i) => [i.industryId, i]));

    // Build holdings aggregated by ISIN and by (ISIN + Demat Account)
    const byStockMap = new Map();
    const byDematMap = new Map();

    for (const lot of openLotsRes.rows) {
      const remQty = Number(lot.remaining_qty);
      const origQty = Number(lot.quantity);
      const lotCharges = Number(lot.charges || 0);
      const effBuyRate = Number(lot.rate) + (origQty > 0 ? lotCharges / origQty : 0);
      const lotInvested = remQty * effBuyRate;

      const stock = stockByIsin.get(lot.isin) || null;
      const liveRate = stock?.effectiveRate ?? Number(lot.rate);
      const lastClosing = stock?.lastClosing ?? liveRate;
      const currentVal = remQty * liveRate;
      const dayPnl = remQty * (liveRate - lastClosing);

      const accumulate = (map, key, extra) => {
        const cur = map.get(key) || {
          ...extra,
          isin: lot.isin,
          symbol: stock?.nseSymbol || lot.symbol,
          companyName: stock?.companyName || lot.company_name,
          industryId: stock?.industryId || '',
          industryName: stock?.industryName || 'Unassigned',
          industryWeightage: stock?.industryWeightage ?? 0,
          liveRate: round2(liveRate),
          lastClosing: round2(lastClosing),
          dayChangePct: stock?.dayChangePct ?? 0,
          investmentCap: stock?.investmentCap ?? null,
          buyPrice: stock?.buyPrice ?? null,
          bohGreenZone: stock?.bohGreenZone || '',
          pe: stock?.pe ?? null,
          rateStale: Boolean(stock?.rateStale),
          quantity: 0,
          investedValue: 0,
          currentValue: 0,
          dayPnl: 0,
          lotCount: 0
        };
        cur.quantity += remQty;
        cur.investedValue += lotInvested;
        cur.currentValue += currentVal;
        cur.dayPnl += dayPnl;
        cur.lotCount += 1;
        map.set(key, cur);
      };

      accumulate(byStockMap, lot.isin, { dematAccounts: new Set() });
      byStockMap.get(lot.isin).dematAccounts.add(lot.demat_nickname);

      const dematKey = `${lot.isin}__${lot.demat_account_id}`;
      accumulate(byDematMap, dematKey, {
        dematAccountId: lot.demat_account_id,
        dematNickname: lot.demat_nickname,
        brokerName: lot.broker_name
      });
    }

    let totalInvested = 0;
    let totalCurrentValue = 0;
    let totalDayPnl = 0;

    for (const h of byStockMap.values()) {
      totalInvested += h.investedValue;
      totalCurrentValue += h.currentValue;
      totalDayPnl += h.dayPnl;
    }

    const finalizeHolding = (h, isGrouped) => {
      const avgBuyPrice = h.quantity > 0 ? h.investedValue / h.quantity : 0;
      const unrealizedPnl = h.currentValue - h.investedValue;
      const unrealizedPnlPct = h.investedValue > 0 ? (unrealizedPnl / h.investedValue) * 100 : 0;
      const allocationPct = totalCurrentValue > 0 ? (h.currentValue / totalCurrentValue) * 100 : 0;
      const capUsedPct = h.investmentCap && h.investmentCap > 0 ? (h.investedValue / h.investmentCap) * 100 : null;
      const remainingCap = h.investmentCap && h.investmentCap > 0 ? Math.max(0, h.investmentCap - h.investedValue) : null;

      return {
        isin: h.isin,
        symbol: h.symbol,
        companyName: h.companyName,
        dematAccountId: isGrouped ? null : h.dematAccountId,
        dematNickname: isGrouped ? Array.from(h.dematAccounts).join(', ') : h.dematNickname,
        brokerName: isGrouped ? '' : h.brokerName,
        industryId: h.industryId,
        industryName: h.industryName,
        industryWeightage: h.industryWeightage,
        quantity: round2(h.quantity),
        lotCount: h.lotCount,
        avgBuyPrice: round2(avgBuyPrice),
        liveRate: h.liveRate,
        investedValue: round2(h.investedValue),
        currentValue: round2(h.currentValue),
        unrealizedPnl: round2(unrealizedPnl),
        unrealizedPnlPct: round2(unrealizedPnlPct),
        dayPnl: round2(h.dayPnl),
        dayChangePct: h.dayChangePct,
        allocationPct: round2(allocationPct),
        investmentCap: h.investmentCap,
        capUsedPct: capUsedPct !== null ? round2(capUsedPct) : null,
        remainingCap: remainingCap !== null ? round2(remainingCap) : null,
        buyPrice: h.buyPrice,
        bohGreenZone: h.bohGreenZone,
        pe: h.pe,
        rateStale: h.rateStale
      };
    };

    const holdingsByStock = Array.from(byStockMap.values())
      .map((h) => finalizeHolding(h, true))
      .sort((a, b) => b.currentValue - a.currentValue);

    const holdingsByDemat = Array.from(byDematMap.values())
      .map((h) => finalizeHolding(h, false))
      .sort((a, b) => b.currentValue - a.currentValue);

    // Sector Allocation vs Target Investmentweightage from Google Sheet
    const sectorMap = new Map();
    for (const ind of sheetData.industries) {
      sectorMap.set(ind.industryId, {
        industryId: ind.industryId,
        industryName: ind.industryName,
        targetWeightagePct: Number(ind.investmentWeightage || 0),
        stockCount: 0,
        investedValue: 0,
        currentValue: 0,
        unrealizedPnl: 0
      });
    }
    for (const h of holdingsByStock) {
      const key = h.industryId || 'UNASSIGNED';
      const ind = industryMap.get(key);
      const sec = sectorMap.get(key) || {
        industryId: key,
        industryName: ind?.industryName || h.industryName || 'Unassigned',
        targetWeightagePct: ind?.investmentWeightage ?? 0,
        stockCount: 0,
        investedValue: 0,
        currentValue: 0,
        unrealizedPnl: 0
      };
      sec.stockCount += 1;
      sec.investedValue += h.investedValue;
      sec.currentValue += h.currentValue;
      sec.unrealizedPnl += h.unrealizedPnl;
      sectorMap.set(key, sec);
    }

    const sectorAllocation = Array.from(sectorMap.values())
      .filter((s) => s.stockCount > 0 || s.targetWeightagePct > 0)
      .map((s) => {
        const actualWeightagePct = totalCurrentValue > 0 ? (s.currentValue / totalCurrentValue) * 100 : 0;
        const variancePct = actualWeightagePct - s.targetWeightagePct;
        const targetValue = totalCurrentValue > 0 ? (s.targetWeightagePct / 100) * totalCurrentValue : 0;
        const rebalanceDelta = targetValue - s.currentValue;
        return {
          industryId: s.industryId,
          industryName: s.industryName,
          stockCount: s.stockCount,
          investedValue: round2(s.investedValue),
          currentValue: round2(s.currentValue),
          unrealizedPnl: round2(s.unrealizedPnl),
          actualWeightagePct: round2(actualWeightagePct),
          targetWeightagePct: round2(s.targetWeightagePct),
          variancePct: round2(variancePct),
          rebalanceDelta: round2(rebalanceDelta),
          status: Math.abs(variancePct) <= 1 ? 'On Target' : variancePct > 1 ? 'Overweight' : 'Underweight'
        };
      })
      .sort((a, b) => b.currentValue - a.currentValue || b.targetWeightagePct - a.targetWeightagePct);

    // Collect available Financial Years
    const fySet = new Set();
    allocRes.rows.forEach((r) => r.financial_year && fySet.add(r.financial_year));
    divRes.rows.forEach((r) => r.financial_year && fySet.add(r.financial_year));
    bankRes.rows.forEach((r) => r.financial_year && fySet.add(r.financial_year));
    const availableFYs = Array.from(fySet).sort().reverse();

    const matchesFy = (fy) => fyFilter === 'ALL' || fy === fyFilter;

    let realizedStcg = 0;
    let realizedLtcg = 0;
    for (const a of allocRes.rows) {
      if (!matchesFy(a.financial_year)) continue;
      const pnl = Number(a.realized_pnl || 0);
      if (a.tax_type === 'LTCG') realizedLtcg += pnl;
      else realizedStcg += pnl;
    }
    const realizedPnlTotal = realizedStcg + realizedLtcg;

    let dividendsGross = 0;
    let dividendsTds = 0;
    let dividendsNet = 0;
    for (const d of divRes.rows) {
      if (!matchesFy(d.financial_year)) continue;
      dividendsGross += Number(d.gross_amount || 0);
      dividendsTds += Number(d.tds_amount || 0);
      dividendsNet += Number(d.net_amount || 0);
    }

    let bankBrokerDeposits = 0;
    let bankBrokerWithdrawals = 0;
    for (const b of bankRes.rows) {
      if (!matchesFy(b.financial_year)) continue;
      if (b.category === 'BROKER_DEPOSIT') bankBrokerDeposits += Number(b.debit || 0);
      if (b.category === 'BROKER_WITHDRAWAL') bankBrokerWithdrawals += Number(b.credit || 0);
    }

    const unrealizedPnl = totalCurrentValue - totalInvested;
    const unrealizedPnlPct = totalInvested > 0 ? (unrealizedPnl / totalInvested) * 100 : 0;
    const netTotalReturn = unrealizedPnl + realizedPnlTotal + dividendsNet;

    res.json({
      selectedFY: fyFilter,
      availableFYs,
      syncedAt: sheetData.syncedAt,
      kpis: {
        totalInvested: round2(totalInvested),
        currentValue: round2(totalCurrentValue),
        unrealizedPnl: round2(unrealizedPnl),
        unrealizedPnlPct: round2(unrealizedPnlPct),
        todayPnl: round2(totalDayPnl),
        realizedPnlTotal: round2(realizedPnlTotal),
        realizedStcg: round2(realizedStcg),
        realizedLtcg: round2(realizedLtcg),
        dividendsGross: round2(dividendsGross),
        dividendsTds: round2(dividendsTds),
        dividendsNet: round2(dividendsNet),
        netTotalReturn: round2(netTotalReturn),
        bankBrokerDeposits: round2(bankBrokerDeposits),
        bankBrokerWithdrawals: round2(bankBrokerWithdrawals),
        netBankCashDeployed: round2(bankBrokerDeposits - bankBrokerWithdrawals),
        holdingCount: holdingsByStock.length
      },
      holdingsByStock,
      holdingsByDemat,
      sectorAllocation
    });
  } catch (err) {
    console.error('GET portfolio summary error:', err);
    res.status(500).json({ error: 'Could not compute portfolio summary.' });
  }
});

// ============================================================================
// Dividends (List, Bulk CSV Import with SHA-256 Deduplication, Delete)
// ============================================================================

app.get('/api/dividends', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT dv.*, d.nickname AS demat_nickname
       FROM dividends dv
       LEFT JOIN demat_accounts d ON d.id = dv.demat_account_id
       WHERE dv.user_id = $1
       ORDER BY dv.credit_date DESC, dv.created_at DESC`,
      [req.user.sub]
    );
    res.json(rows.map((r) => ({
      id: r.id,
      dematAccountId: r.demat_account_id,
      dematNickname: r.demat_nickname || 'Unassigned',
      creditDate: isoDateOnly(r.credit_date),
      isin: r.isin || '',
      symbol: r.symbol,
      companyName: r.company_name,
      quantity: Number(r.quantity || 0),
      dividendPerShare: Number(r.dividend_per_share || 0),
      grossAmount: Number(r.gross_amount || 0),
      tdsAmount: Number(r.tds_amount || 0),
      netAmount: Number(r.net_amount || 0),
      financialYear: r.financial_year,
      remarks: r.remarks || ''
    })));
  } catch (err) {
    console.error('GET dividends error:', err);
    res.status(500).json({ error: 'Could not fetch dividends.' });
  }
});

app.post('/api/dividends/import', requireAuth, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const defaultDematAccountId = String(req.body?.defaultDematAccountId || '').trim() || null;

  if (!rows.length) {
    return res.status(400).json({ error: 'No dividend rows provided.' });
  }

  try {
    // Verify default demat account belongs to user if provided
    let validDefaultDemat = null;
    if (defaultDematAccountId) {
      const check = await pool.query(
        'SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2',
        [defaultDematAccountId, req.user.sub]
      );
      if (check.rows[0]) validDefaultDemat = defaultDematAccountId;
    }

    let inserted = 0;
    let skippedDuplicates = 0;
    let invalid = 0;

    for (const item of rows) {
      const creditDate = parseFlexibleDate(item.creditDate);
      const isin = String(item.isin || '').trim().toUpperCase() || null;
      const symbol = String(item.symbol || isin || '').trim().toUpperCase();
      const companyName = String(item.companyName || symbol || '').trim();
      const quantity = parseIndianNumber(item.quantity) ?? 0;
      const dividendPerShare = parseIndianNumber(item.dividendPerShare) ?? 0;
      let grossAmount = parseIndianNumber(item.grossAmount);
      const tdsAmount = parseIndianNumber(item.tdsAmount) ?? 0;
      let netAmount = parseIndianNumber(item.netAmount);
      const remarks = String(item.remarks || '').trim() || null;

      if (grossAmount === null && netAmount !== null) {
        grossAmount = round2(netAmount + tdsAmount);
      } else if (grossAmount === null && quantity > 0 && dividendPerShare > 0) {
        grossAmount = round2(quantity * dividendPerShare);
      }
      if (netAmount === null && grossAmount !== null) {
        netAmount = round2(grossAmount - tdsAmount);
      }

      if (!creditDate || (!symbol && !companyName) || (grossAmount === null && netAmount === null)) {
        invalid++;
        continue;
      }

      const fy = getIndianFinancialYear(creditDate);
      const fingerprint = createFingerprint([
        req.user.sub,
        creditDate,
        isin || symbol || companyName,
        quantity,
        grossAmount ?? 0,
        tdsAmount,
        netAmount ?? 0,
        validDefaultDemat || ''
      ]);

      const result = await pool.query(
        `INSERT INTO dividends (
          id, user_id, demat_account_id, credit_date, isin, symbol, company_name,
          quantity, dividend_per_share, gross_amount, tds_amount, net_amount,
          financial_year, remarks, row_fingerprint
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (user_id, row_fingerprint) DO NOTHING`,
        [
          crypto.randomUUID(), req.user.sub, validDefaultDemat, creditDate, isin,
          symbol || companyName.slice(0, 20).toUpperCase(), companyName || symbol,
          quantity, dividendPerShare, grossAmount ?? 0, tdsAmount, netAmount ?? 0,
          fy, remarks, fingerprint
        ]
      );
      if (result.rowCount > 0) inserted++;
      else skippedDuplicates++;
    }

    res.json({ inserted, skippedDuplicates, invalid });
  } catch (err) {
    console.error('POST dividends import error:', err);
    res.status(500).json({ error: 'Dividend CSV import failed.' });
  }
});

app.put('/api/dividends/:id', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim() || null;
  const creditDate = parseFlexibleDate(req.body?.creditDate);
  const isin = String(req.body?.isin || '').trim().toUpperCase() || null;
  const symbol = String(req.body?.symbol || isin || '').trim().toUpperCase();
  const companyName = String(req.body?.companyName || symbol || '').trim();
  const quantity = Math.max(0, parseIndianNumber(req.body?.quantity) ?? 0);
  const dividendPerShare = Math.max(0, parseIndianNumber(req.body?.dividendPerShare) ?? 0);
  let grossAmount = parseIndianNumber(req.body?.grossAmount);
  const tdsAmount = Math.max(0, parseIndianNumber(req.body?.tdsAmount) ?? 0);
  let netAmount = parseIndianNumber(req.body?.netAmount);
  const remarks = String(req.body?.remarks || '').trim() || null;

  if (grossAmount === null && netAmount !== null) grossAmount = round2(netAmount + tdsAmount);
  if (netAmount === null && grossAmount !== null) netAmount = round2(grossAmount - tdsAmount);

  if (!creditDate || (!symbol && !companyName) || grossAmount === null || netAmount === null) {
    return res.status(400).json({ error: 'Provide credit date, stock symbol/company, and dividend amount.' });
  }

  try {
    let validDemat = null;
    if (dematAccountId) {
      const check = await pool.query('SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2', [dematAccountId, req.user.sub]);
      if (!check.rows[0]) return res.status(403).json({ error: 'Invalid Demat account.' });
      validDemat = dematAccountId;
    }

    const fy = getIndianFinancialYear(creditDate);
    const fingerprint = createFingerprint([
      req.user.sub,
      creditDate,
      isin || symbol || companyName,
      quantity,
      grossAmount,
      tdsAmount,
      netAmount,
      validDemat || '',
      req.params.id
    ]);

    const { rowCount } = await pool.query(
      `UPDATE dividends
       SET demat_account_id = $1,
           credit_date = $2,
           isin = $3,
           symbol = $4,
           company_name = $5,
           quantity = $6,
           dividend_per_share = $7,
           gross_amount = $8,
           tds_amount = $9,
           net_amount = $10,
           financial_year = $11,
           remarks = $12,
           row_fingerprint = $13
       WHERE id = $14 AND user_id = $15`,
      [
        validDemat, creditDate, isin, symbol || companyName.slice(0, 20).toUpperCase(), companyName || symbol,
        quantity, dividendPerShare, grossAmount, tdsAmount, netAmount,
        fy, remarks, fingerprint, req.params.id, req.user.sub
      ]
    );
    if (!rowCount) return res.status(404).json({ error: 'Dividend record not found.' });
    res.json({ updated: req.params.id });
  } catch (err) {
    console.error('PUT dividend error:', err);
    res.status(500).json({ error: 'Could not update dividend record.' });
  }
});

app.delete('/api/dividends/:id', requireAuth, async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM dividends WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.sub]
    );
    if (!rowCount) return res.status(404).json({ error: 'Dividend record not found.' });
    res.json({ deleted: req.params.id });
  } catch (err) {
    console.error('DELETE dividend error:', err);
    res.status(500).json({ error: 'Could not delete dividend record.' });
  }
});

// ============================================================================
// Bank Transactions (List, Bulk CSV Import with Auto-Category + Dedup, Delete)
// ============================================================================

function autoCategorizeBankRow(narration, debit, credit, rawCategory) {
  const explicit = String(rawCategory || '').trim().toUpperCase().replace(/\s+/g, '_');
  if (['BROKER_DEPOSIT', 'BROKER_WITHDRAWAL', 'DIVIDEND_CREDIT', 'CHARGES', 'OTHER'].includes(explicit)) {
    return explicit;
  }
  const text = String(narration || '').toLowerCase();
  const brokerKeywords = ['zerodha', 'dhan', 'groww', 'upstox', 'angel', 'icici sec', 'hdfc sec', 'kotak sec', 'motilal', 'fyers', 'sharekhan', '5paisa', 'indian clearing', 'iccl', 'nsccl', 'broker'];
  const isBroker = brokerKeywords.some((k) => text.includes(k));
  if (text.includes('dividend') || text.includes('div ') || text.includes('ach cr-div')) {
    return 'DIVIDEND_CREDIT';
  }
  if (isBroker && debit > 0) return 'BROKER_DEPOSIT';
  if (isBroker && credit > 0) return 'BROKER_WITHDRAWAL';
  if (text.includes('amc') || text.includes('charge') || text.includes('fee') || text.includes('gst')) {
    return 'CHARGES';
  }
  return 'OTHER';
}

app.get('/api/bank-transactions', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT bt.*, d.nickname AS demat_nickname
       FROM bank_transactions bt
       LEFT JOIN demat_accounts d ON d.id = bt.demat_account_id
       WHERE bt.user_id = $1
       ORDER BY bt.txn_date DESC, bt.created_at DESC`,
      [req.user.sub]
    );
    res.json(rows.map((r) => ({
      id: r.id,
      dematAccountId: r.demat_account_id,
      dematNickname: r.demat_nickname || '',
      txnDate: isoDateOnly(r.txn_date),
      valueDate: isoDateOnly(r.value_date),
      bankName: r.bank_name || '',
      accountLast4: r.account_last4 || '',
      narration: r.narration,
      referenceNo: r.reference_no || '',
      debit: Number(r.debit || 0),
      credit: Number(r.credit || 0),
      closingBalance: r.closing_balance !== null ? Number(r.closing_balance) : null,
      category: r.category,
      financialYear: r.financial_year
    })));
  } catch (err) {
    console.error('GET bank txns error:', err);
    res.status(500).json({ error: 'Could not load bank transactions.' });
  }
});

app.post('/api/bank-transactions/import', requireAuth, async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  const defaultDematAccountId = String(req.body?.defaultDematAccountId || '').trim() || null;
  const defaultBankName = String(req.body?.defaultBankName || '').trim() || null;
  const defaultAccountLast4 = String(req.body?.defaultAccountLast4 || '').trim().slice(-4) || null;

  if (!rows.length) {
    return res.status(400).json({ error: 'No bank transaction rows provided.' });
  }

  try {
    let validDefaultDemat = null;
    if (defaultDematAccountId) {
      const check = await pool.query(
        'SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2',
        [defaultDematAccountId, req.user.sub]
      );
      if (check.rows[0]) validDefaultDemat = defaultDematAccountId;
    }

    let inserted = 0;
    let skippedDuplicates = 0;
    let invalid = 0;

    for (const item of rows) {
      const txnDate = parseFlexibleDate(item.txnDate);
      const valueDate = parseFlexibleDate(item.valueDate);
      const narration = String(item.narration || '').trim();
      const referenceNo = String(item.referenceNo || '').trim() || null;
      const debit = Math.max(0, parseIndianNumber(item.debit) ?? 0);
      const credit = Math.max(0, parseIndianNumber(item.credit) ?? 0);
      const closingBalance = parseIndianNumber(item.closingBalance);
      const bankName = String(item.bankName || defaultBankName || '').trim() || null;
      const accountLast4 = String(item.accountLast4 || defaultAccountLast4 || '').trim().slice(-4) || null;

      if (!txnDate || !narration || (debit === 0 && credit === 0)) {
        invalid++;
        continue;
      }

      const category = autoCategorizeBankRow(narration, debit, credit, item.category);
      const fy = getIndianFinancialYear(txnDate);
      const fingerprint = createFingerprint([
        req.user.sub,
        txnDate,
        narration,
        referenceNo || '',
        debit,
        credit,
        closingBalance ?? ''
      ]);

      const result = await pool.query(
        `INSERT INTO bank_transactions (
          id, user_id, demat_account_id, txn_date, value_date, bank_name, account_last4,
          narration, reference_no, debit, credit, closing_balance, category, financial_year, row_fingerprint
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (user_id, row_fingerprint) DO NOTHING`,
        [
          crypto.randomUUID(), req.user.sub, validDefaultDemat, txnDate, valueDate,
          bankName, accountLast4, narration.slice(0, 400), referenceNo,
          debit, credit, closingBalance, category, fy, fingerprint
        ]
      );
      if (result.rowCount > 0) inserted++;
      else skippedDuplicates++;
    }

    res.json({ inserted, skippedDuplicates, invalid });
  } catch (err) {
    console.error('POST bank import error:', err);
    res.status(500).json({ error: 'Bank statement CSV import failed.' });
  }
});

app.put('/api/bank-transactions/:id', requireAuth, async (req, res) => {
  const dematAccountId = String(req.body?.dematAccountId || '').trim() || null;
  const txnDate = parseFlexibleDate(req.body?.txnDate);
  const valueDate = parseFlexibleDate(req.body?.valueDate);
  const bankName = String(req.body?.bankName || '').trim() || null;
  const accountLast4 = String(req.body?.accountLast4 || '').trim().slice(-4) || null;
  const narration = String(req.body?.narration || '').trim();
  const referenceNo = String(req.body?.referenceNo || '').trim() || null;
  const debit = Math.max(0, parseIndianNumber(req.body?.debit) ?? 0);
  const credit = Math.max(0, parseIndianNumber(req.body?.credit) ?? 0);
  const closingBalance = parseIndianNumber(req.body?.closingBalance);
  const category = autoCategorizeBankRow(narration, debit, credit, req.body?.category);

  if (!txnDate || !narration || (debit === 0 && credit === 0)) {
    return res.status(400).json({ error: 'Provide transaction date, narration, and a debit or credit amount.' });
  }

  try {
    let validDemat = null;
    if (dematAccountId) {
      const check = await pool.query('SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2', [dematAccountId, req.user.sub]);
      if (!check.rows[0]) return res.status(403).json({ error: 'Invalid Demat account.' });
      validDemat = dematAccountId;
    }

    const fy = getIndianFinancialYear(txnDate);
    const fingerprint = createFingerprint([
      req.user.sub,
      txnDate,
      narration,
      referenceNo || '',
      debit,
      credit,
      closingBalance ?? '',
      req.params.id
    ]);

    const { rowCount } = await pool.query(
      `UPDATE bank_transactions
       SET demat_account_id = $1,
           txn_date = $2,
           value_date = $3,
           bank_name = $4,
           account_last4 = $5,
           narration = $6,
           reference_no = $7,
           debit = $8,
           credit = $9,
           closing_balance = $10,
           category = $11,
           financial_year = $12,
           row_fingerprint = $13
       WHERE id = $14 AND user_id = $15`,
      [
        validDemat, txnDate, valueDate, bankName, accountLast4,
        narration.slice(0, 400), referenceNo, debit, credit, closingBalance,
        category, fy, fingerprint, req.params.id, req.user.sub
      ]
    );
    if (!rowCount) return res.status(404).json({ error: 'Bank transaction not found.' });
    res.json({ updated: req.params.id });
  } catch (err) {
    console.error('PUT bank txn error:', err);
    res.status(500).json({ error: 'Could not update bank transaction.' });
  }
});

app.patch('/api/bank-transactions/:id', requireAuth, async (req, res) => {
  const category = String(req.body?.category || '').trim().toUpperCase();
  if (!['BROKER_DEPOSIT', 'BROKER_WITHDRAWAL', 'DIVIDEND_CREDIT', 'CHARGES', 'OTHER'].includes(category)) {
    return res.status(400).json({ error: 'Invalid transaction category.' });
  }
  try {
    const { rowCount } = await pool.query(
      'UPDATE bank_transactions SET category = $1 WHERE id = $2 AND user_id = $3',
      [category, req.params.id, req.user.sub]
    );
    if (!rowCount) return res.status(404).json({ error: 'Bank transaction not found.' });
    res.json({ updated: req.params.id, category });
  } catch (err) {
    console.error('PATCH bank txn error:', err);
    res.status(500).json({ error: 'Could not update category.' });
  }
});

app.delete('/api/bank-transactions/:id', requireAuth, async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM bank_transactions WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.sub]
    );
    if (!rowCount) return res.status(404).json({ error: 'Bank transaction not found.' });
    res.json({ deleted: req.params.id });
  } catch (err) {
    console.error('DELETE bank txn error:', err);
    res.status(500).json({ error: 'Could not delete bank transaction.' });
  }
});

// ============================================================================
// Boot Server + Initial Sheet Warm-Up
// ============================================================================

initDb()
  .then(() => {
    const port = process.env.PORT || 3000;
    app.listen(port, () => {
      console.log(`aayamStocks API listening on :${port}`);
      syncFromGoogleSheet(false).catch((err) => console.warn('Initial sheet warm-up skipped:', err.message));
    });
  })
  .catch((err) => {
    console.error('Postgres initialization failed:', err);
    process.exit(1);
  });
