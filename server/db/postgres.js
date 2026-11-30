const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.warn('WARNING: DATABASE_URL is not set. Configure Neon Postgres DATABASE_URL in .env');
}

const pool = new Pool({
  connectionString,
  ssl: connectionString && !connectionString.includes('localhost') && !connectionString.includes('127.0.0.1')
    ? { rejectUnauthorized: false }
    : false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT,
      google_sub TEXT UNIQUE,
      avatar_url TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS demat_accounts (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      nickname TEXT NOT NULL,
      broker_name TEXT NOT NULL,
      depository TEXT NOT NULL DEFAULT 'CDSL',
      dp_id TEXT,
      account_id TEXT NOT NULL,
      holder_name TEXT,
      linked_bank TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_demat_user ON demat_accounts(user_id);

    CREATE TABLE IF NOT EXISTS industries_snapshot (
      industry_id TEXT PRIMARY KEY,
      industry_name TEXT NOT NULL,
      investment_weightage NUMERIC(10, 4) NOT NULL DEFAULT 0,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS stocks_snapshot (
      isin TEXT PRIMARY KEY,
      company_name TEXT NOT NULL,
      nse_symbol TEXT,
      bse_symbol TEXT,
      symbol_to_query TEXT,
      industry_id TEXT,
      url TEXT,
      live_rate NUMERIC(14, 4),
      bse_rate NUMERIC(14, 4),
      last_closing NUMERIC(14, 4),
      effective_rate NUMERIC(14, 4),
      week52_low NUMERIC(14, 4),
      week52_high NUMERIC(14, 4),
      pe NUMERIC(14, 4),
      capitalization NUMERIC(18, 4),
      capitalization_raw TEXT,
      investment_cap NUMERIC(18, 4),
      sma_5 NUMERIC(14, 4),
      sma_20 NUMERIC(14, 4),
      sma_50 NUMERIC(14, 4),
      sma_100 NUMERIC(14, 4),
      sma_200 NUMERIC(14, 4),
      eps NUMERIC(14, 4),
      srtv_etf TEXT,
      buy_price NUMERIC(14, 4),
      max_rate_date DATE,
      min_rate_date DATE,
      boh_green_zone TEXT,
      week52_high_date DATE,
      week52_low_date DATE,
      rate_stale BOOLEAN NOT NULL DEFAULT FALSE,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_stocks_nse ON stocks_snapshot(nse_symbol);
    CREATE INDEX IF NOT EXISTS idx_stocks_industry ON stocks_snapshot(industry_id);

    CREATE TABLE IF NOT EXISTS sync_metadata (
      key TEXT PRIMARY KEY,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      stock_count INTEGER NOT NULL DEFAULT 0,
      industry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      message TEXT
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      demat_account_id UUID NOT NULL REFERENCES demat_accounts(id) ON DELETE RESTRICT,
      isin TEXT NOT NULL,
      symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      trade_date DATE NOT NULL,
      quantity NUMERIC(18, 4) NOT NULL CHECK (quantity > 0),
      remaining_qty NUMERIC(18, 4) NOT NULL CHECK (remaining_qty >= 0),
      rate NUMERIC(14, 4) NOT NULL CHECK (rate > 0),
      charges NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (charges >= 0),
      trade_type TEXT NOT NULL DEFAULT 'DELIVERY',
      order_ref TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_purchases_user_fifo
      ON purchases(user_id, demat_account_id, isin, trade_date ASC, created_at ASC);

    CREATE TABLE IF NOT EXISTS sales (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      demat_account_id UUID NOT NULL REFERENCES demat_accounts(id) ON DELETE RESTRICT,
      isin TEXT NOT NULL,
      symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      sell_date DATE NOT NULL,
      quantity NUMERIC(18, 4) NOT NULL CHECK (quantity > 0),
      sell_rate NUMERIC(14, 4) NOT NULL CHECK (sell_rate > 0),
      charges NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (charges >= 0),
      realized_pnl NUMERIC(18, 4) NOT NULL DEFAULT 0,
      order_ref TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_sales_user_date ON sales(user_id, sell_date DESC);

    CREATE TABLE IF NOT EXISTS sale_allocations (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sale_id UUID NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      purchase_id UUID NOT NULL REFERENCES purchases(id) ON DELETE RESTRICT,
      allocated_qty NUMERIC(18, 4) NOT NULL CHECK (allocated_qty > 0),
      buy_date DATE NOT NULL,
      sell_date DATE NOT NULL,
      buy_rate NUMERIC(14, 4) NOT NULL,
      effective_buy_rate NUMERIC(14, 4) NOT NULL,
      sell_rate NUMERIC(14, 4) NOT NULL,
      allocated_sell_charges NUMERIC(14, 4) NOT NULL DEFAULT 0,
      realized_pnl NUMERIC(18, 4) NOT NULL,
      holding_days INTEGER NOT NULL DEFAULT 0,
      tax_type TEXT NOT NULL DEFAULT 'STCG',
      financial_year TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_allocations_user ON sale_allocations(user_id, sell_date DESC);
    CREATE INDEX IF NOT EXISTS idx_allocations_sale ON sale_allocations(sale_id);

    CREATE TABLE IF NOT EXISTS dividends (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      demat_account_id UUID REFERENCES demat_accounts(id) ON DELETE SET NULL,
      credit_date DATE NOT NULL,
      isin TEXT,
      symbol TEXT NOT NULL,
      company_name TEXT NOT NULL,
      quantity NUMERIC(18, 4) NOT NULL DEFAULT 0,
      dividend_per_share NUMERIC(14, 4) NOT NULL DEFAULT 0,
      gross_amount NUMERIC(18, 4) NOT NULL DEFAULT 0,
      tds_amount NUMERIC(18, 4) NOT NULL DEFAULT 0,
      net_amount NUMERIC(18, 4) NOT NULL DEFAULT 0,
      financial_year TEXT NOT NULL,
      remarks TEXT,
      row_fingerprint TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, row_fingerprint)
    );

    CREATE INDEX IF NOT EXISTS idx_dividends_user_date ON dividends(user_id, credit_date DESC);

    CREATE TABLE IF NOT EXISTS bank_transactions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      demat_account_id UUID REFERENCES demat_accounts(id) ON DELETE SET NULL,
      txn_date DATE NOT NULL,
      value_date DATE,
      bank_name TEXT,
      account_last4 TEXT,
      narration TEXT NOT NULL,
      reference_no TEXT,
      debit NUMERIC(18, 4) NOT NULL DEFAULT 0,
      credit NUMERIC(18, 4) NOT NULL DEFAULT 0,
      closing_balance NUMERIC(18, 4),
      category TEXT NOT NULL DEFAULT 'OTHER',
      financial_year TEXT NOT NULL,
      row_fingerprint TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, row_fingerprint)
    );

    CREATE INDEX IF NOT EXISTS idx_bank_user_date ON bank_transactions(user_id, txn_date DESC);
  `);
}

module.exports = { pool, initDb };
