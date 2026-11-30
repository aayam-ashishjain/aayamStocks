const crypto = require('crypto');
const { pool } = require('../db/postgres');
const { getIndianFinancialYear } = require('../utils/csv');

function round4(n) {
  return Math.round(Number(n) * 10000) / 10000;
}

function daysBetween(buyDateIso, sellDateIso) {
  const buyMs = new Date(`${String(buyDateIso).slice(0, 10)}T00:00:00Z`).getTime();
  const sellMs = new Date(`${String(sellDateIso).slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(buyMs) || Number.isNaN(sellMs)) return 0;
  return Math.max(0, Math.round((sellMs - buyMs) / (24 * 60 * 60 * 1000)));
}

function buildFifoPlan(openLots, sellQty, sellRate, sellCharges, sellDate) {
  const totalAvailable = round4(openLots.reduce((sum, lot) => sum + Number(lot.remaining_qty), 0));
  if (sellQty > totalAvailable + 0.0001) {
    const err = new Error(`Insufficient FIFO quantity in selected Demat account. Available: ${totalAvailable}, requested: ${sellQty}.`);
    err.statusCode = 400;
    throw err;
  }

  let left = Number(sellQty);
  const allocations = [];
  let totalRealizedPnl = 0;

  for (const lot of openLots) {
    if (left <= 0.00001) break;
    const lotRem = Number(lot.remaining_qty);
    if (lotRem <= 0) continue;

    const takeQty = round4(Math.min(lotRem, left));
    const lotOrigQty = Number(lot.quantity);
    const lotBuyRate = Number(lot.rate);
    const lotCharges = Number(lot.charges || 0);
    const effectiveBuyRate = round4(lotBuyRate + (lotOrigQty > 0 ? lotCharges / lotOrigQty : 0));
    const allocatedSellCharges = round4((takeQty / sellQty) * sellCharges);

    const buyCost = takeQty * effectiveBuyRate;
    const sellProceeds = takeQty * sellRate - allocatedSellCharges;
    const realizedPnl = round4(sellProceeds - buyCost);

    const buyDateIso = lot.trade_date instanceof Date
      ? lot.trade_date.toISOString().slice(0, 10)
      : String(lot.trade_date).slice(0, 10);
    const holdingDays = daysBetween(buyDateIso, sellDate);
    const taxType = holdingDays > 365 ? 'LTCG' : 'STCG';

    allocations.push({
      purchaseId: lot.id,
      buyDate: buyDateIso,
      sellDate,
      allocatedQty: takeQty,
      newRemainingQty: round4(Math.max(0, lotRem - takeQty)),
      buyRate: lotBuyRate,
      effectiveBuyRate,
      sellRate,
      allocatedSellCharges,
      realizedPnl,
      holdingDays,
      taxType,
      financialYear: getIndianFinancialYear(sellDate)
    });

    totalRealizedPnl = round4(totalRealizedPnl + realizedPnl);
    left = round4(left - takeQty);
  }

  return {
    availableQty: totalAvailable,
    totalRealizedPnl,
    allocations
  };
}

async function previewFifoSale({ userId, dematAccountId, isin, sellDate, quantity, sellRate, charges = 0 }) {
  const lotsRes = await pool.query(
    `SELECT id, trade_date, quantity, remaining_qty, rate, charges, symbol, company_name
     FROM purchases
     WHERE user_id = $1 AND demat_account_id = $2 AND isin = $3 AND remaining_qty > 0
     ORDER BY trade_date ASC, created_at ASC`,
    [userId, dematAccountId, isin]
  );
  return buildFifoPlan(lotsRes.rows, quantity, sellRate, charges, sellDate);
}

async function executeFifoSale({ userId, dematAccountId, isin, sellDate, quantity, sellRate, charges = 0, orderRef = null, notes = null }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const lotsRes = await client.query(
      `SELECT id, trade_date, quantity, remaining_qty, rate, charges, symbol, company_name
       FROM purchases
       WHERE user_id = $1 AND demat_account_id = $2 AND isin = $3 AND remaining_qty > 0
       ORDER BY trade_date ASC, created_at ASC
       FOR UPDATE`,
      [userId, dematAccountId, isin]
    );

    if (!lotsRes.rows.length) {
      const err = new Error('No open purchase lots found for this stock in the selected Demat account.');
      err.statusCode = 400;
      throw err;
    }

    const plan = buildFifoPlan(lotsRes.rows, quantity, sellRate, charges, sellDate);
    const firstLot = lotsRes.rows[0];
    const saleId = crypto.randomUUID();

    await client.query(
      `INSERT INTO sales (
        id, user_id, demat_account_id, isin, symbol, company_name,
        sell_date, quantity, sell_rate, charges, realized_pnl, order_ref, notes
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        saleId, userId, dematAccountId, isin, firstLot.symbol, firstLot.company_name,
        sellDate, quantity, sellRate, charges, plan.totalRealizedPnl, orderRef, notes
      ]
    );

    for (const alloc of plan.allocations) {
      await client.query(
        'UPDATE purchases SET remaining_qty = $1 WHERE id = $2 AND user_id = $3',
        [alloc.newRemainingQty, alloc.purchaseId, userId]
      );

      await client.query(
        `INSERT INTO sale_allocations (
          id, user_id, sale_id, purchase_id, allocated_qty,
          buy_date, sell_date, buy_rate, effective_buy_rate,
          sell_rate, allocated_sell_charges, realized_pnl,
          holding_days, tax_type, financial_year
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          crypto.randomUUID(), userId, saleId, alloc.purchaseId, alloc.allocatedQty,
          alloc.buyDate, alloc.sellDate, alloc.buyRate, alloc.effectiveBuyRate,
          alloc.sellRate, alloc.allocatedSellCharges, alloc.realizedPnl,
          alloc.holdingDays, alloc.taxType, alloc.financialYear
        ]
      );
    }

    await client.query('COMMIT');
    return { saleId, totalRealizedPnl: plan.totalRealizedPnl, allocations: plan.allocations };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function reverseFifoSale(userId, saleId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const saleCheck = await client.query(
      'SELECT id FROM sales WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [saleId, userId]
    );
    if (!saleCheck.rows.length) {
      const err = new Error('Sale record not found.');
      err.statusCode = 404;
      throw err;
    }

    const allocRes = await client.query(
      'SELECT purchase_id, allocated_qty FROM sale_allocations WHERE sale_id = $1 AND user_id = $2',
      [saleId, userId]
    );

    for (const row of allocRes.rows) {
      await client.query(
        'UPDATE purchases SET remaining_qty = remaining_qty + $1 WHERE id = $2 AND user_id = $3',
        [Number(row.allocated_qty), row.purchase_id, userId]
      );
    }

    await client.query('DELETE FROM sales WHERE id = $1 AND user_id = $2', [saleId, userId]);
    await client.query('COMMIT');
    return { deleted: saleId };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { previewFifoSale, executeFifoSale, reverseFifoSale };
