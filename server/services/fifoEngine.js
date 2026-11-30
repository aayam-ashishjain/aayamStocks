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

async function previewFifoSale({
  userId,
  dematAccountId,
  isin,
  sellDate,
  quantity,
  sellRate,
  charges = 0,
  excludeSaleId = null
}) {
  let lotsRes;
  if (excludeSaleId) {
    lotsRes = await pool.query(
      `SELECT p.id, p.trade_date, p.quantity,
              (p.remaining_qty + COALESCE(a.released_qty, 0)) AS remaining_qty,
              p.rate, p.charges, p.symbol, p.company_name
       FROM purchases p
       LEFT JOIN (
         SELECT purchase_id, SUM(allocated_qty) AS released_qty
         FROM sale_allocations
         WHERE sale_id = $4 AND user_id = $1
         GROUP BY purchase_id
       ) a ON a.purchase_id = p.id
       WHERE p.user_id = $1
         AND p.demat_account_id = $2
         AND p.isin = $3
         AND (p.remaining_qty + COALESCE(a.released_qty, 0)) > 0
       ORDER BY p.trade_date ASC, p.created_at ASC`,
      [userId, dematAccountId, isin, excludeSaleId]
    );
  } else {
    lotsRes = await pool.query(
      `SELECT id, trade_date, quantity, remaining_qty, rate, charges, symbol, company_name
       FROM purchases
       WHERE user_id = $1 AND demat_account_id = $2 AND isin = $3 AND remaining_qty > 0
       ORDER BY trade_date ASC, created_at ASC`,
      [userId, dematAccountId, isin]
    );
  }
  return buildFifoPlan(lotsRes.rows, quantity, sellRate, charges, sellDate);
}

async function executeFifoSale({
  userId,
  dematAccountId,
  isin,
  sellDate,
  quantity,
  sellRate,
  charges = 0,
  orderRef = null,
  notes = null
}) {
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

async function updateFifoSale({
  userId,
  saleId,
  dematAccountId,
  isin,
  sellDate,
  quantity,
  sellRate,
  charges = 0,
  orderRef = null,
  notes = null
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const saleRes = await client.query(
      'SELECT id, demat_account_id, isin FROM sales WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [saleId, userId]
    );
    if (!saleRes.rows.length) {
      const err = new Error('Sale record not found.');
      err.statusCode = 404;
      throw err;
    }

    const targetDematId = dematAccountId || saleRes.rows[0].demat_account_id;
    const targetIsin = isin || saleRes.rows[0].isin;

    const dematCheck = await client.query(
      'SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2',
      [targetDematId, userId]
    );
    if (!dematCheck.rows.length) {
      const err = new Error('Selected Demat account does not belong to you.');
      err.statusCode = 403;
      throw err;
    }

    // 1. Restore previously allocated quantities back to purchase lots
    const oldAllocs = await client.query(
      'SELECT purchase_id, allocated_qty FROM sale_allocations WHERE sale_id = $1 AND user_id = $2',
      [saleId, userId]
    );
    for (const row of oldAllocs.rows) {
      await client.query(
        'UPDATE purchases SET remaining_qty = remaining_qty + $1 WHERE id = $2 AND user_id = $3',
        [Number(row.allocated_qty), row.purchase_id, userId]
      );
    }
    await client.query(
      'DELETE FROM sale_allocations WHERE sale_id = $1 AND user_id = $2',
      [saleId, userId]
    );

    // 2. Re-allocate strictly in FIFO order for target Demat + ISIN
    const lotsRes = await client.query(
      `SELECT id, trade_date, quantity, remaining_qty, rate, charges, symbol, company_name
       FROM purchases
       WHERE user_id = $1 AND demat_account_id = $2 AND isin = $3 AND remaining_qty > 0
       ORDER BY trade_date ASC, created_at ASC
       FOR UPDATE`,
      [userId, targetDematId, targetIsin]
    );

    if (!lotsRes.rows.length) {
      const err = new Error('No open purchase lots found for this stock in the selected Demat account.');
      err.statusCode = 400;
      throw err;
    }

    const plan = buildFifoPlan(lotsRes.rows, quantity, sellRate, charges, sellDate);
    const firstLot = lotsRes.rows[0];

    await client.query(
      `UPDATE sales
       SET demat_account_id = $1,
           isin = $2,
           symbol = $3,
           company_name = $4,
           sell_date = $5,
           quantity = $6,
           sell_rate = $7,
           charges = $8,
           realized_pnl = $9,
           order_ref = $10,
           notes = $11
       WHERE id = $12 AND user_id = $13`,
      [
        targetDematId, targetIsin, firstLot.symbol, firstLot.company_name,
        sellDate, quantity, sellRate, charges, plan.totalRealizedPnl,
        orderRef, notes, saleId, userId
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

async function updatePurchaseWithFifoSync({
  userId,
  purchaseId,
  dematAccountId,
  isin,
  symbol,
  companyName,
  tradeDate,
  quantity,
  rate,
  charges = 0,
  tradeType = 'DELIVERY',
  orderRef = null,
  notes = null
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const curRes = await client.query(
      'SELECT * FROM purchases WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [purchaseId, userId]
    );
    if (!curRes.rows.length) {
      const err = new Error('Purchase lot not found.');
      err.statusCode = 404;
      throw err;
    }

    const cur = curRes.rows[0];
    const oldQty = Number(cur.quantity);
    const oldRem = Number(cur.remaining_qty);
    const soldQty = round4(Math.max(0, oldQty - oldRem));

    const targetDematId = dematAccountId || cur.demat_account_id;
    const targetIsin = isin || cur.isin;

    if (soldQty > 0 && (targetDematId !== cur.demat_account_id || targetIsin !== cur.isin)) {
      const err = new Error(
        `This lot already has ${soldQty} share(s) matched by FIFO sales. Reverse those sales before changing the Stock or Demat account.`
      );
      err.statusCode = 409;
      throw err;
    }

    if (quantity < soldQty - 0.0001) {
      const err = new Error(
        `Quantity cannot be less than the ${soldQty} share(s) already sold from this lot.`
      );
      err.statusCode = 400;
      throw err;
    }

    const dematCheck = await client.query(
      'SELECT id FROM demat_accounts WHERE id = $1 AND user_id = $2',
      [targetDematId, userId]
    );
    if (!dematCheck.rows.length) {
      const err = new Error('Selected Demat account does not belong to you.');
      err.statusCode = 403;
      throw err;
    }

    const newRemainingQty = round4(Math.max(0, quantity - soldQty));
    const finalSymbol = symbol || cur.symbol;
    const finalCompany = companyName || cur.company_name;

    await client.query(
      `UPDATE purchases
       SET demat_account_id = $1,
           isin = $2,
           symbol = $3,
           company_name = $4,
           trade_date = $5,
           quantity = $6,
           remaining_qty = $7,
           rate = $8,
           charges = $9,
           trade_type = $10,
           order_ref = $11,
           notes = $12
       WHERE id = $13 AND user_id = $14`,
      [
        targetDematId, targetIsin, finalSymbol, finalCompany,
        tradeDate, quantity, newRemainingQty, rate, charges,
        tradeType, orderRef, notes, purchaseId, userId
      ]
    );

    // If FIFO sales already consumed part of this lot, recompute their realized P&L & STCG/LTCG tax bucket
    let recalculatedSales = 0;
    if (soldQty > 0) {
      const effectiveBuyRate = round4(rate + (quantity > 0 ? charges / quantity : 0));
      const allocRes = await client.query(
        'SELECT id, sale_id, allocated_qty, sell_date, sell_rate, allocated_sell_charges FROM sale_allocations WHERE purchase_id = $1 AND user_id = $2 FOR UPDATE',
        [purchaseId, userId]
      );

      const affectedSaleIds = new Set();
      for (const a of allocRes.rows) {
        const sellDateIso = a.sell_date instanceof Date
          ? a.sell_date.toISOString().slice(0, 10)
          : String(a.sell_date).slice(0, 10);
        const allocQty = Number(a.allocated_qty);
        const sellRate = Number(a.sell_rate);
        const sellCharges = Number(a.allocated_sell_charges || 0);
        const realizedPnl = round4(allocQty * sellRate - sellCharges - allocQty * effectiveBuyRate);
        const holdingDays = daysBetween(tradeDate, sellDateIso);
        const taxType = holdingDays > 365 ? 'LTCG' : 'STCG';

        await client.query(
          `UPDATE sale_allocations
           SET buy_date = $1,
               buy_rate = $2,
               effective_buy_rate = $3,
               realized_pnl = $4,
               holding_days = $5,
               tax_type = $6
           WHERE id = $7 AND user_id = $8`,
          [tradeDate, rate, effectiveBuyRate, realizedPnl, holdingDays, taxType, a.id, userId]
        );
        affectedSaleIds.add(a.sale_id);
      }

      for (const sid of affectedSaleIds) {
        const sumRes = await client.query(
          'SELECT COALESCE(SUM(realized_pnl), 0) AS total_pnl FROM sale_allocations WHERE sale_id = $1 AND user_id = $2',
          [sid, userId]
        );
        await client.query(
          'UPDATE sales SET realized_pnl = $1 WHERE id = $2 AND user_id = $3',
          [round4(sumRes.rows[0].total_pnl), sid, userId]
        );
        recalculatedSales++;
      }
    }

    await client.query('COMMIT');
    return { updated: purchaseId, recalculatedSales };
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

module.exports = {
  previewFifoSale,
  executeFifoSale,
  updateFifoSale,
  updatePurchaseWithFifoSync,
  reverseFifoSale
};
