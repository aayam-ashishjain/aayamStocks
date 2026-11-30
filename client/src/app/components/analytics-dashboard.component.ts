import { Component, EventEmitter, Input, Output, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  BankTransactionItem,
  DematAccount,
  DividendItem,
  HoldingItem,
  IndustryItem,
  PortfolioSummaryResponse,
  PurchaseLot,
  SaleAllocationItem,
  SaleItem,
  StockItem
} from '../models/stock.models';

interface DonutSlice {
  key: string;
  label: string;
  value: number;
  pct: number;
  color: string;
  dashArray: string;
  dashOffset: number;
  filterType: 'industry' | 'demat' | 'none';
  filterValue: string;
}

interface BarItem {
  key: string;
  label: string;
  sublabel: string;
  value: number;
  secondary: number;
  pct: number;
  widthPct: number;
  positive: boolean;
  meta: string;
  isin?: string;
}

interface ScatterPoint {
  isin: string;
  symbol: string;
  companyName: string;
  industryName: string;
  xRaw: number;
  yRaw: number;
  cx: number;
  cy: number;
  r: number;
  investedValue: number;
  currentValue: number;
  unrealizedPnl: number;
  color: string;
}

interface MonthlyFlowPoint {
  month: string;
  label: string;
  buys: number;
  sells: number;
  dividends: number;
  bankIn: number;
  bankOut: number;
  cumNetInvested: number;
}

interface TaxBucketBar {
  period: string;
  stcg: number;
  ltcg: number;
  total: number;
  tradeCount: number;
}

const PALETTE = [
  '#0284c7', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899',
  '#14b8a6', '#f97316', '#6366f1', '#84cc16', '#ef4444',
  '#06b6d4', '#a855f7'
];

@Component({
  selector: 'app-analytics-dashboard',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="viz-shell">
      <!-- Interactive Global Cross-Filter Bar -->
      <section class="filter-bar">
        <div class="filter-title">
          <h3>Interactive Portfolio Analytics Studio</h3>
          <small>Click any donut slice, industry bar, or treemap tile to cross-filter every chart live.</small>
        </div>

        <div class="filter-controls">
          <label class="ctl">
            <span>Financial Year</span>
            <select [ngModel]="selectedFySignal()" (ngModelChange)="fyChange.emit($event)" name="vizFy">
              <option value="ALL">All FYs</option>
              @for (fy of availableFYs(); track fy) {
                <option [value]="fy">{{ fy }}</option>
              }
            </select>
          </label>

          <label class="ctl">
            <span>Demat Account</span>
            <select [ngModel]="selectedDematId()" (ngModelChange)="selectedDematId.set($event)" name="vizDemat">
              <option value="">All Demat Accounts</option>
              @for (d of dematAccountsSignal(); track d.id) {
                <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
              }
            </select>
          </label>

          <label class="ctl">
            <span>Industry / Sector</span>
            <select [ngModel]="selectedIndustryId()" (ngModelChange)="selectedIndustryId.set($event)" name="vizInd">
              <option value="">All Industries</option>
              @for (ind of industryOptions(); track ind.id) {
                <option [value]="ind.id">{{ ind.name }}</option>
              }
            </select>
          </label>

          @if (hasActiveFilters()) {
            <button type="button" class="reset-btn" (click)="resetFilters()">✕ Reset Filters</button>
          }
        </div>
      </section>

      <!-- Executive KPI Ribbon -->
      <section class="kpi-grid">
        <div class="kpi-card">
          <span>Invested Capital</span>
          <strong>{{ fmtInr(filteredKpis().invested) }}</strong>
          <small>{{ filteredHoldings().length }} active holding(s)</small>
        </div>
        <div class="kpi-card">
          <span>Current Value</span>
          <strong>{{ fmtInr(filteredKpis().current) }}</strong>
          <small>Today: <em [class.pos]="filteredKpis().todayPnl >= 0" [class.neg]="filteredKpis().todayPnl < 0">{{ fmtPnl(filteredKpis().todayPnl) }}</em></small>
        </div>
        <div class="kpi-card">
          <span>Unrealized P&amp;L</span>
          <strong [class.pos]="filteredKpis().unrealized >= 0" [class.neg]="filteredKpis().unrealized < 0">
            {{ fmtPnl(filteredKpis().unrealized) }}
          </strong>
          <small>{{ fmtPct(filteredKpis().unrealizedPct) }} on open cost</small>
        </div>
        <div class="kpi-card">
          <span>Realized P&amp;L ({{ selectedFySignal() }})</span>
          <strong [class.pos]="filteredKpis().realized >= 0" [class.neg]="filteredKpis().realized < 0">
            {{ fmtPnl(filteredKpis().realized) }}
          </strong>
          <small>STCG {{ fmtCompact(filteredKpis().stcg) }} · LTCG {{ fmtCompact(filteredKpis().ltcg) }}</small>
        </div>
        <div class="kpi-card">
          <span>FIFO Win Rate</span>
          <strong>{{ filteredKpis().winRatePct.toFixed(1) }}%</strong>
          <small>{{ filteredKpis().wins }} wins / {{ filteredKpis().totalAllocations }} closed lots · Avg {{ filteredKpis().avgHoldDays }}d</small>
        </div>
        <div class="kpi-card">
          <span>Net Dividends</span>
          <strong class="pos">{{ fmtInr(filteredKpis().dividendsNet) }}</strong>
          <small>TDS {{ fmtCompact(filteredKpis().dividendsTds) }} · {{ filteredDividends().length }} payouts</small>
        </div>
        <div class="kpi-card accent">
          <span>Combined Net Return</span>
          <strong [class.pos]="filteredKpis().totalReturn >= 0" [class.neg]="filteredKpis().totalReturn < 0">
            {{ fmtPnl(filteredKpis().totalReturn) }}
          </strong>
          <small>Unrealized + Realized + Net Dividends</small>
        </div>
      </section>

      <!-- ROW 1: Portfolio Composition Donut + Target vs Actual Industry Weightage -->
      <section class="viz-row two-col">
        <!-- 1. Donut Chart -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Portfolio Composition</h4>
              <small>Hover slice for breakdown · Click to cross-filter</small>
            </div>
            <div class="seg-btns">
              <button type="button" [class.active]="donutMode() === 'industry'" (click)="donutMode.set('industry')">Industry</button>
              <button type="button" [class.active]="donutMode() === 'stock'" (click)="donutMode.set('stock')">Stock</button>
              <button type="button" [class.active]="donutMode() === 'demat'" (click)="donutMode.set('demat')">Demat</button>
            </div>
          </div>

          @if (donutSlices().length) {
            <div class="donut-layout">
              <svg class="donut-svg" [attr.viewBox]="'0 0 220 220'">
                <circle [attr.cx]="110" [attr.cy]="110" [attr.r]="76" fill="none" stroke="#f1f5f9" [attr.stroke-width]="28"></circle>
                @for (sl of donutSlices(); track sl.key) {
                  <circle
                    class="donut-seg"
                    [class.dimmed]="hoveredDonutKey() && hoveredDonutKey() !== sl.key"
                    [attr.cx]="110"
                    [attr.cy]="110"
                    [attr.r]="76"
                    fill="none"
                    [attr.stroke]="sl.color"
                    [attr.stroke-width]="hoveredDonutKey() === sl.key ? 33 : 28"
                    [attr.stroke-dasharray]="sl.dashArray"
                    [attr.stroke-dashoffset]="sl.dashOffset"
                    [attr.transform]="'rotate(-90 110 110)'"
                    (mouseenter)="hoveredDonutKey.set(sl.key)"
                    (mouseleave)="hoveredDonutKey.set(null)"
                    (click)="onDonutClick(sl)">
                  </circle>
                }
                <text [attr.x]="110" [attr.y]="98" text-anchor="middle" class="donut-center-lbl">
                  {{ activeDonutCenter().label }}
                </text>
                <text [attr.x]="110" [attr.y]="118" text-anchor="middle" class="donut-center-val">
                  {{ fmtCompact(activeDonutCenter().value) }}
                </text>
                <text [attr.x]="110" [attr.y]="136" text-anchor="middle" class="donut-center-pct">
                  {{ activeDonutCenter().pct.toFixed(1) }}%
                </text>
              </svg>

              <div class="donut-legend">
                @for (sl of donutSlices(); track sl.key) {
                  <button
                    type="button"
                    class="legend-row"
                    [class.active]="hoveredDonutKey() === sl.key"
                    (mouseenter)="hoveredDonutKey.set(sl.key)"
                    (mouseleave)="hoveredDonutKey.set(null)"
                    (click)="onDonutClick(sl)">
                    <span class="swatch" [style.background]="sl.color"></span>
                    <span class="leg-name">{{ sl.label }}</span>
                    <span class="leg-pct">{{ sl.pct.toFixed(1) }}%</span>
                    <strong class="leg-val">{{ fmtCompact(sl.value) }}</strong>
                  </button>
                }
              </div>
            </div>
          } @else {
            <p class="empty-viz">Log at least one open purchase to visualize portfolio composition.</p>
          }
        </article>

        <!-- 2. Industry Target vs Actual Weightage -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Industry Weightage: Actual vs. Sheet Target</h4>
              <small>Blue = Actual % · Slate outline = Target % from Industry sheet · Click bar to filter</small>
            </div>
          </div>

          @if (sectorComparison().length) {
            <div class="sector-bars">
              @for (s of sectorComparison(); track s.industryId) {
                <div
                  class="sector-row"
                  [class.selected]="selectedIndustryId() === s.industryId"
                  (click)="toggleIndustryFilter(s.industryId)"
                  [title]="'Actual: ' + s.actualWeightagePct + '% | Target: ' + s.targetWeightagePct + '% | Rebalance gap: ' + fmtPnl(s.rebalanceDelta)">
                  <div class="sector-row-top">
                    <span class="sector-name">{{ s.industryName }}</span>
                    <span class="sector-nums">
                      <strong>{{ s.actualWeightagePct.toFixed(1) }}%</strong>
                      <small>/ {{ s.targetWeightagePct.toFixed(1) }}% target</small>
                      <em class="status-tag" [class]="sectorTagClass(s.status)">
                        {{ s.variancePct >= 0 ? '+' : '' }}{{ s.variancePct.toFixed(1) }}%
                      </em>
                    </span>
                  </div>
                  <div class="dual-track">
                    <div class="bar-target" [style.width.%]="clampPct((s.targetWeightagePct / maxSectorPct()) * 100)"></div>
                    <div
                      class="bar-actual"
                      [class.over]="s.status === 'Overweight'"
                      [class.under]="s.status === 'Underweight'"
                      [style.width.%]="clampPct((s.actualWeightagePct / maxSectorPct()) * 100)">
                    </div>
                  </div>
                  <div class="sector-foot">
                    <span>Held: {{ fmtCompact(s.currentValue) }} ({{ s.stockCount }} stocks)</span>
                    <span [class.pos]="s.rebalanceDelta > 0" [class.neg]="s.rebalanceDelta < 0">
                      {{ s.rebalanceDelta >= 0 ? 'Room +' : 'Trim ' }}{{ fmtCompact(abs(s.rebalanceDelta)) }}
                    </span>
                  </div>
                </div>
              }
            </div>
          } @else {
            <p class="empty-viz">Sync your Industry sheet tab and add holdings to compare target weightages.</p>
          }
        </article>
      </section>

      <!-- ROW 2: Portfolio Heatmap Treemap + Diverging Winners/Losers -->
      <section class="viz-row two-col">
        <!-- 3. Interactive Holding Heat-Map Tiles -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Holdings Heat-Map (Size = Weight, Color = Return %)</h4>
              <small>Hover any tile for details · Click to inspect &amp; quick-trade</small>
            </div>
          </div>

          @if (filteredHoldings().length) {
            <div class="treemap-grid">
              @for (h of filteredHoldings(); track h.isin) {
                <button
                  type="button"
                  class="heat-tile"
                  [style.flex-grow]="tileWeight(h.allocationPct)"
                  [style.background]="heatColor(h.unrealizedPnlPct)"
                  [class.active]="selectedTileIsin() === h.isin"
                  (click)="selectedTileIsin.set(selectedTileIsin() === h.isin ? null : h.isin)">
                  <span class="tile-sym">{{ h.symbol }}</span>
                  <strong class="tile-pct">{{ fmtPct(h.unrealizedPnlPct) }}</strong>
                  <small class="tile-val">{{ fmtCompact(h.currentValue) }} · {{ h.allocationPct.toFixed(1) }}%</small>
                </button>
              }
            </div>

            @if (inspectedHolding(); as ih) {
              <div class="inspector-bar">
                <div>
                  <strong>{{ ih.symbol }} — {{ ih.companyName }}</strong>
                  <small>
                    {{ ih.industryName }} · Qty {{ ih.quantity }} · Avg {{ fmtInr(ih.avgBuyPrice) }} · Live {{ fmtInr(ih.liveRate) }} · P&amp;L {{ fmtPnl(ih.unrealizedPnl) }}
                  </small>
                </div>
                <div class="insp-actions">
                  <button type="button" class="mini-buy" (click)="buyStock.emit(ih.isin)">+ Buy</button>
                  <button type="button" class="mini-sell" (click)="sellStock.emit(ih.isin)">Sell FIFO</button>
                </div>
              </div>
            }
          } @else {
            <p class="empty-viz">No open holdings match the current filter.</p>
          }
        </article>

        <!-- 4. Diverging Winners vs Losers Bar Chart -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Winners vs. Losers Breakdown</h4>
              <small>Zero-centered diverging chart across open holdings</small>
            </div>
            <div class="seg-btns">
              <button type="button" [class.active]="perfMetric() === 'pnl'" (click)="perfMetric.set('pnl')">P&amp;L ₹</button>
              <button type="button" [class.active]="perfMetric() === 'pct'" (click)="perfMetric.set('pct')">Return %</button>
              <button type="button" [class.active]="perfMetric() === 'day'" (click)="perfMetric.set('day')">Today ₹</button>
            </div>
          </div>

          @if (divergingBars().length) {
            <div class="diverge-list">
              @for (b of divergingBars(); track b.key) {
                <div class="diverge-row" [title]="b.meta">
                  <span class="div-sym">{{ b.label }}</span>
                  <div class="div-track">
                    <div class="div-half left">
                      @if (!b.positive) {
                        <div class="div-bar neg-bg" [style.width.%]="b.widthPct"></div>
                      }
                    </div>
                    <div class="div-axis"></div>
                    <div class="div-half right">
                      @if (b.positive) {
                        <div class="div-bar pos-bg" [style.width.%]="b.widthPct"></div>
                      }
                    </div>
                  </div>
                  <strong class="div-val" [class.pos]="b.positive" [class.neg]="!b.positive">
                    {{ perfMetric() === 'pct' ? fmtPct(b.value) : fmtPnl(b.value) }}
                  </strong>
                </div>
              }
            </div>
          } @else {
            <p class="empty-viz">No open holdings match the current filter.</p>
          }
        </article>
      </section>

      <!-- ROW 3: Valuation / Risk Bubble Scatter + InvestmentCap Utilization -->
      <section class="viz-row two-col">
        <!-- 5. Interactive Bubble Scatter Plot -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Risk, Valuation &amp; Return Bubble Plot</h4>
              <small>Y-axis = Unrealized Return % · Bubble size = Invested ₹ · Hover any bubble</small>
            </div>
            <div class="seg-btns">
              <button type="button" [class.active]="scatterX() === 'pe'" (click)="scatterX.set('pe')">P/E</button>
              <button type="button" [class.active]="scatterX() === 'drawdown'" (click)="scatterX.set('drawdown')">% vs 52W High</button>
              <button type="button" [class.active]="scatterX() === 'buy'" (click)="scatterX.set('buy')">% vs BuyPrice</button>
            </div>
          </div>

          @if (scatterChart().points.length) {
            <div class="scatter-wrap">
              <svg class="scatter-svg" [attr.viewBox]="'0 0 520 260'">
                <!-- Horizontal grid & zero line -->
                <line [attr.x1]="50" [attr.y1]="25" [attr.x2]="500" [attr.y2]="25" stroke="#e2e8f0" stroke-dasharray="3 3"></line>
                <line [attr.x1]="50" [attr.y1]="scatterChart().zeroY" [attr.x2]="500" [attr.y2]="scatterChart().zeroY" stroke="#94a3b8" stroke-width="1.2"></line>
                <line [attr.x1]="50" [attr.y1]="220" [attr.x2]="500" [attr.y2]="220" stroke="#cbd5e1"></line>
                <line [attr.x1]="50" [attr.y1]="25" [attr.x2]="50" [attr.y2]="220" stroke="#cbd5e1"></line>

                <text [attr.x]="44" [attr.y]="30" text-anchor="end" class="ax-lbl">{{ scatterChart().maxY.toFixed(0) }}%</text>
                <text [attr.x]="44" [attr.y]="scatterChart().zeroY + 4" text-anchor="end" class="ax-lbl">0%</text>
                <text [attr.x]="44" [attr.y]="222" text-anchor="end" class="ax-lbl">{{ scatterChart().minY.toFixed(0) }}%</text>

                <text [attr.x]="55" [attr.y]="240" text-anchor="start" class="ax-lbl">{{ scatterChart().minX.toFixed(1) }}</text>
                <text [attr.x]="275" [attr.y]="244" text-anchor="middle" class="ax-title">{{ scatterXLabel() }}</text>
                <text [attr.x]="498" [attr.y]="240" text-anchor="end" class="ax-lbl">{{ scatterChart().maxX.toFixed(1) }}</text>

                @for (pt of scatterChart().points; track pt.isin) {
                  <g
                    class="bubble-node"
                    (mouseenter)="hoveredBubble.set(pt)"
                    (mouseleave)="hoveredBubble.set(null)"
                    (click)="selectedTileIsin.set(pt.isin)">
                    <circle
                      [attr.cx]="pt.cx"
                      [attr.cy]="pt.cy"
                      [attr.r]="hoveredBubble()?.isin === pt.isin ? pt.r + 3 : pt.r"
                      [attr.fill]="pt.color"
                      fill-opacity="0.78"
                      stroke="#0f172a"
                      [attr.stroke-width]="hoveredBubble()?.isin === pt.isin ? 2 : 0.8">
                    </circle>
                    <text [attr.x]="pt.cx" [attr.y]="pt.cy - pt.r - 4" text-anchor="middle" class="bubble-lbl">
                      {{ pt.symbol }}
                    </text>
                  </g>
                }
              </svg>

              @if (hoveredBubble(); as hb) {
                <div class="hover-strip">
                  <strong>{{ hb.symbol }}</strong> ({{ hb.industryName }}) ·
                  {{ scatterXLabel() }}: <strong>{{ hb.xRaw.toFixed(2) }}</strong> ·
                  Return: <strong [class.pos]="hb.yRaw >= 0" [class.neg]="hb.yRaw < 0">{{ fmtPct(hb.yRaw) }}</strong> ·
                  Invested: <strong>{{ fmtCompact(hb.investedValue) }}</strong> ·
                  P&amp;L: <strong [class.pos]="hb.unrealizedPnl >= 0" [class.neg]="hb.unrealizedPnl < 0">{{ fmtPnl(hb.unrealizedPnl) }}</strong>
                </div>
              } @else {
                <div class="hover-strip muted">Hover a bubble to inspect exact valuation and return numbers.</div>
              }
            </div>
          } @else {
            <p class="empty-viz">Add holdings with P/E, 52W High, or BuyPrice populated in your Google Sheet to view the scatter plot.</p>
          }
        </article>

        <!-- 6. InvestmentCap Utilization Gauges -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>InvestmentCap Utilization Tracker</h4>
              <small>Compares your open invested rupees against each stock's Google Sheet InvestmentCap</small>
            </div>
          </div>

          @if (capGauges().length) {
            <div class="cap-list">
              @for (c of capGauges(); track c.isin) {
                <div class="cap-row">
                  <div class="cap-top">
                    <span><strong>{{ c.symbol }}</strong> <small>{{ c.industryName }}</small></span>
                    <span>
                      {{ fmtCompact(c.investedValue) }} / {{ fmtCompact(c.investmentCap || 0) }}
                      <em class="cap-pct" [class.over]="(c.capUsedPct || 0) > 100" [class.near]="(c.capUsedPct || 0) >= 80 && (c.capUsedPct || 0) <= 100">
                        {{ (c.capUsedPct || 0).toFixed(0) }}%
                      </em>
                    </span>
                  </div>
                  <div class="cap-track">
                    <div
                      class="cap-fill"
                      [class.over]="(c.capUsedPct || 0) > 100"
                      [class.near]="(c.capUsedPct || 0) >= 80 && (c.capUsedPct || 0) <= 100"
                      [style.width.%]="clampPct(c.capUsedPct || 0)">
                    </div>
                  </div>
                  <div class="cap-foot">
                    <span>Remaining Cap: {{ fmtInr(c.remainingCap || 0) }}</span>
                    @if (c.buyPrice && c.liveRate <= c.buyPrice) {
                      <span class="buy-pill">In Buy Zone (≤ ₹{{ c.buyPrice }})</span>
                    }
                  </div>
                </div>
              }
            </div>
          } @else {
            <p class="empty-viz">Populate the InvestmentCap column in your Google Sheet for held stocks to track position-sizing headroom.</p>
          }
        </article>
      </section>

      <!-- ROW 4: Monthly Capital Flow Timeline + Realized P&L (STCG vs LTCG) -->
      <section class="viz-row two-col">
        <!-- 7. Monthly Capital Flow Timeline -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Monthly Capital Deployment &amp; Cashflow</h4>
              <small>Toggle series below · Hover any month for exact rupee totals</small>
            </div>
            <div class="seg-btns">
              <button type="button" [class.active]="showFlowBuys()" (click)="showFlowBuys.set(!showFlowBuys())">Buys</button>
              <button type="button" [class.active]="showFlowSells()" (click)="showFlowSells.set(!showFlowSells())">Sales</button>
              <button type="button" [class.active]="showFlowDivs()" (click)="showFlowDivs.set(!showFlowDivs())">Dividends</button>
              <button type="button" [class.active]="showFlowBank()" (click)="showFlowBank.set(!showFlowBank())">Bank In</button>
            </div>
          </div>

          @if (monthlyFlows().length) {
            <div class="flow-chart-wrap">
              <svg class="flow-svg" [attr.viewBox]="'0 0 560 220'">
                <line [attr.x1]="48" [attr.y1]="20" [attr.x2]="545" [attr.y2]="20" stroke="#e2e8f0" stroke-dasharray="3 3"></line>
                <line [attr.x1]="48" [attr.y1]="105" [attr.x2]="545" [attr.y2]="105" stroke="#e2e8f0" stroke-dasharray="3 3"></line>
                <line [attr.x1]="48" [attr.y1]="190" [attr.x2]="545" [attr.y2]="190" stroke="#94a3b8"></line>
                <text [attr.x]="42" [attr.y]="24" text-anchor="end" class="ax-lbl">{{ fmtCompact(maxFlowValue()) }}</text>
                <text [attr.x]="42" [attr.y]="109" text-anchor="end" class="ax-lbl">{{ fmtCompact(maxFlowValue() / 2) }}</text>
                <text [attr.x]="42" [attr.y]="193" text-anchor="end" class="ax-lbl">0</text>

                @for (m of monthlyFlows(); track m.month; let idx = $index) {
                  <g
                    class="month-col"
                    (mouseenter)="hoveredMonth.set(m)"
                    (mouseleave)="hoveredMonth.set(null)">
                    <rect
                      [attr.x]="monthSlotX(idx)"
                      [attr.y]="15"
                      [attr.width]="monthSlotWidth()"
                      [attr.height]="175"
                      [attr.fill]="hoveredMonth()?.month === m.month ? '#f1f5f9' : 'transparent'">
                    </rect>
                    @if (showFlowBuys() && m.buys > 0) {
                      <rect
                        [attr.x]="monthBarX(idx, 0)"
                        [attr.y]="190 - flowBarH(m.buys)"
                        [attr.width]="flowBarW()"
                        [attr.height]="flowBarH(m.buys)"
                        fill="#0284c7"
                        rx="2">
                      </rect>
                    }
                    @if (showFlowSells() && m.sells > 0) {
                      <rect
                        [attr.x]="monthBarX(idx, 1)"
                        [attr.y]="190 - flowBarH(m.sells)"
                        [attr.width]="flowBarW()"
                        [attr.height]="flowBarH(m.sells)"
                        fill="#ef4444"
                        rx="2">
                      </rect>
                    }
                    @if (showFlowDivs() && m.dividends > 0) {
                      <rect
                        [attr.x]="monthBarX(idx, 2)"
                        [attr.y]="190 - flowBarH(m.dividends)"
                        [attr.width]="flowBarW()"
                        [attr.height]="flowBarH(m.dividends)"
                        fill="#10b981"
                        rx="2">
                      </rect>
                    }
                    @if (showFlowBank() && m.bankIn > 0) {
                      <rect
                        [attr.x]="monthBarX(idx, 3)"
                        [attr.y]="190 - flowBarH(m.bankIn)"
                        [attr.width]="flowBarW()"
                        [attr.height]="flowBarH(m.bankIn)"
                        fill="#f59e0b"
                        rx="2">
                      </rect>
                    }
                    <text [attr.x]="monthSlotX(idx) + monthSlotWidth() / 2" [attr.y]="208" text-anchor="middle" class="ax-lbl">
                      {{ m.label }}
                    </text>
                  </g>
                }
              </svg>

              @if (hoveredMonth(); as hm) {
                <div class="hover-strip">
                  <strong>{{ hm.month }}</strong> ·
                  Buys: <strong>{{ fmtCompact(hm.buys) }}</strong> ·
                  Sales: <strong>{{ fmtCompact(hm.sells) }}</strong> ·
                  Dividends: <strong class="pos">{{ fmtCompact(hm.dividends) }}</strong> ·
                  Bank→Broker: <strong>{{ fmtCompact(hm.bankIn) }}</strong>
                </div>
              } @else {
                <div class="hover-strip muted">Hover any month column to inspect cashflow totals.</div>
              }
            </div>
          } @else {
            <p class="empty-viz">Log purchases, sales, dividends, or bank statements to populate the monthly cashflow timeline.</p>
          }
        </article>

        <!-- 8. Realized P&L STCG vs LTCG Breakdown -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Realized Capital Gains (STCG vs. LTCG)</h4>
              <small>Grouped from atomic FIFO sale lot allocations</small>
            </div>
            <div class="seg-btns">
              <button type="button" [class.active]="taxPeriodMode() === 'fy'" (click)="taxPeriodMode.set('fy')">By FY</button>
              <button type="button" [class.active]="taxPeriodMode() === 'month'" (click)="taxPeriodMode.set('month')">By Month</button>
            </div>
          </div>

          @if (taxBucketSeries().length) {
            <div class="tax-list">
              @for (t of taxBucketSeries(); track t.period) {
                <div class="tax-row">
                  <div class="tax-head">
                    <strong>{{ t.period }}</strong>
                    <small>{{ t.tradeCount }} matched lot(s)</small>
                    <strong [class.pos]="t.total >= 0" [class.neg]="t.total < 0">{{ fmtPnl(t.total) }}</strong>
                  </div>
                  <div class="tax-split">
                    <div class="tax-pill stcg">
                      <span>STCG (≤ 365d)</span>
                      <strong [class.pos]="t.stcg >= 0" [class.neg]="t.stcg < 0">{{ fmtPnl(t.stcg) }}</strong>
                    </div>
                    <div class="tax-pill ltcg">
                      <span>LTCG (&gt; 365d)</span>
                      <strong [class.pos]="t.ltcg >= 0" [class.neg]="t.ltcg < 0">{{ fmtPnl(t.ltcg) }}</strong>
                    </div>
                  </div>
                </div>
              }
            </div>
          } @else {
            <p class="empty-viz">Book FIFO sales to inspect STCG vs. LTCG capital gains breakdown.</p>
          }
        </article>
      </section>

      <!-- ROW 5: Dividend Breakdown + Master Sheet Signal & Buy-Zone Radar -->
      <section class="viz-row two-col">
        <!-- 9. Dividend Income by Stock -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Top Dividend Payers (Net vs. TDS)</h4>
              <small>Aggregated from your imported &amp; edited dividend ledger</small>
            </div>
          </div>

          @if (dividendBars().length) {
            <div class="div-payer-list">
              @for (d of dividendBars(); track d.key) {
                <div class="payer-row">
                  <div class="payer-top">
                    <span><strong>{{ d.label }}</strong> <small>{{ d.sublabel }}</small></span>
                    <strong class="pos">{{ fmtInr(d.value) }} <small class="tds-note">(TDS {{ fmtCompact(d.secondary) }})</small></strong>
                  </div>
                  <div class="payer-track">
                    <div class="payer-fill" [style.width.%]="d.widthPct"></div>
                  </div>
                </div>
              }
            </div>
          } @else {
            <p class="empty-viz">Import your dividend CSV report to visualize passive dividend income by stock.</p>
          }
        </article>

        <!-- 10. Master Google Sheet Opportunity & Trend Radar -->
        <article class="viz-card">
          <div class="card-head">
            <div>
              <h4>Master Sheet Technical &amp; Buy-Zone Radar</h4>
              <small>Live scan across all {{ stocksSignal().length }} Google Sheet stocks (200SMA trend + BuyPrice alerts)</small>
            </div>
          </div>

          <div class="trend-chips">
            @for (tr of sheetTrendSummary(); track tr.label) {
              <div class="trend-chip" [class]="tr.tone">
                <span>{{ tr.label }}</span>
                <strong>{{ tr.count }}</strong>
                <small>{{ tr.pct.toFixed(0) }}%</small>
              </div>
            }
          </div>

          <h5 class="mini-sub">Top Buy-Zone Candidates (Live Rate ≤ BuyPrice)</h5>
          @if (buyZoneCandidates().length) {
            <div class="opp-list">
              @for (st of buyZoneCandidates(); track st.isin) {
                <div class="opp-row">
                  <div>
                    <strong>{{ st.nseSymbol || st.bseSymbol || st.isin }}</strong>
                    <small>{{ st.companyName }} · {{ st.industryName }}</small>
                  </div>
                  <div class="opp-right">
                    <span class="opp-price">
                      ₹{{ st.effectiveRate }} <small>/ Buy ₹{{ st.buyPrice }}</small>
                    </span>
                    <span class="opp-disc">{{ fmtPct(st.pctToBuyPrice || 0) }}</span>
                    <button type="button" class="mini-buy" (click)="buyStock.emit(st.isin)">+ Buy</button>
                  </div>
                </div>
              }
            </div>
          } @else {
            <p class="empty-viz">No stocks in your sheet are currently at or below their BuyPrice.</p>
          }
        </article>
      </section>
    </div>
  `,
  styles: [`
    .viz-shell { display: flex; flex-direction: column; gap: 1rem; }
    .filter-bar {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      padding: 0.9rem 1rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    .filter-title h3 { margin: 0; font-size: 1.08rem; color: #0f172a; }
    .filter-title small { color: #64748b; font-size: 0.78rem; }
    .filter-controls { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 0.6rem; }
    .ctl { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.74rem; font-weight: 700; color: #475569; }
    .ctl select {
      padding: 0.42rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.82rem;
      background: #ffffff;
    }
    .reset-btn {
      background: #fee2e2;
      color: #991b1b;
      border: 1px solid #fca5a5;
      border-radius: 8px;
      padding: 0.44rem 0.75rem;
      font-size: 0.8rem;
      font-weight: 700;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
      gap: 0.7rem;
    }
    .kpi-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 0.85rem 0.95rem;
      display: flex;
      flex-direction: column;
      gap: 0.2rem;
    }
    .kpi-card.accent { border-color: #0284c7; background: #f0f9ff; }
    .kpi-card span { font-size: 0.72rem; font-weight: 700; color: #64748b; text-transform: uppercase; }
    .kpi-card strong { font-size: 1.18rem; color: #0f172a; font-variant-numeric: tabular-nums; }
    .kpi-card small { font-size: 0.74rem; color: #475569; }
    .kpi-card em { font-style: normal; font-weight: 700; }
    .pos { color: #047857 !important; }
    .neg { color: #b91c1c !important; }
    .viz-row.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
    @media (max-width: 1020px) { .viz-row.two-col { grid-template-columns: 1fr; } }
    .viz-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    .card-head { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.5rem; }
    .card-head h4 { margin: 0; font-size: 0.96rem; color: #0f172a; }
    .card-head small { color: #64748b; font-size: 0.75rem; }
    .seg-btns { display: flex; gap: 0.25rem; flex-wrap: wrap; }
    .seg-btns button {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 0.28rem 0.58rem;
      font-size: 0.75rem;
      font-weight: 700;
      color: #475569;
    }
    .seg-btns button.active { background: #0f172a; border-color: #0f172a; color: #ffffff; }
    .empty-viz { color: #64748b; font-size: 0.85rem; text-align: center; padding: 1.5rem 0.5rem; margin: 0; }
    /* Donut */
    .donut-layout { display: grid; grid-template-columns: 215px 1fr; gap: 0.85rem; align-items: center; }
    @media (max-width: 580px) { .donut-layout { grid-template-columns: 1fr; justify-items: center; } }
    .donut-svg { width: 210px; height: 210px; }
    .donut-seg { cursor: pointer; transition: stroke-width 0.15s ease, opacity 0.15s ease; }
    .donut-seg.dimmed { opacity: 0.35; }
    .donut-center-lbl { font-size: 10.5px; font-weight: 700; fill: #64748b; }
    .donut-center-val { font-size: 15px; font-weight: 800; fill: #0f172a; }
    .donut-center-pct { font-size: 11px; font-weight: 700; fill: #0284c7; }
    .donut-legend { display: flex; flex-direction: column; gap: 0.32rem; max-height: 225px; overflow-y: auto; width: 100%; }
    .legend-row {
      display: grid;
      grid-template-columns: 12px 1fr auto auto;
      gap: 0.45rem;
      align-items: center;
      padding: 0.32rem 0.45rem;
      border-radius: 6px;
      border: 1px solid transparent;
      background: #f8fafc;
      text-align: left;
      font-size: 0.79rem;
    }
    .legend-row.active, .legend-row:hover { border-color: #0284c7; background: #f0f9ff; }
    .swatch { width: 10px; height: 10px; border-radius: 3px; }
    .leg-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: #1e293b; }
    .leg-pct { color: #64748b; font-weight: 600; }
    .leg-val { color: #0f172a; font-variant-numeric: tabular-nums; }
    /* Sector bars */
    .sector-bars { display: flex; flex-direction: column; gap: 0.55rem; max-height: 265px; overflow-y: auto; padding-right: 0.2rem; }
    .sector-row {
      padding: 0.45rem 0.55rem;
      border-radius: 8px;
      border: 1px solid #f1f5f9;
      background: #f8fafc;
      cursor: pointer;
    }
    .sector-row.selected, .sector-row:hover { border-color: #0284c7; background: #f0f9ff; }
    .sector-row-top { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; font-size: 0.8rem; margin-bottom: 0.28rem; }
    .sector-name { font-weight: 700; color: #0f172a; }
    .sector-nums { display: inline-flex; align-items: center; gap: 0.35rem; }
    .sector-nums small { color: #64748b; }
    .status-tag { font-style: normal; font-size: 0.7rem; font-weight: 800; padding: 0.08rem 0.4rem; border-radius: 999px; }
    .status-tag.over { background: #fee2e2; color: #991b1b; }
    .status-tag.under { background: #fef3c7; color: #92400e; }
    .status-tag.ok { background: #d1fae5; color: #065f46; }
    .dual-track { position: relative; height: 12px; background: #e2e8f0; border-radius: 999px; overflow: hidden; }
    .bar-target { position: absolute; inset: 0 auto 0 0; border-right: 3px solid #0f172a; background: rgba(15, 23, 42, 0.12); z-index: 2; }
    .bar-actual { position: absolute; inset: 0 auto 0 0; background: #0284c7; border-radius: 999px; z-index: 1; }
    .bar-actual.over { background: #ef4444; }
    .bar-actual.under { background: #10b981; }
    .sector-foot { display: flex; justify-content: space-between; font-size: 0.72rem; color: #64748b; margin-top: 0.22rem; font-weight: 600; }
    /* Treemap heatmap */
    .treemap-grid { display: flex; flex-wrap: wrap; gap: 0.45rem; }
    .heat-tile {
      min-width: 105px;
      flex-basis: 115px;
      border: 2px solid transparent;
      border-radius: 10px;
      padding: 0.65rem 0.7rem;
      color: #ffffff;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 0.12rem;
      text-align: left;
      transition: transform 0.12s ease;
    }
    .heat-tile:hover { transform: translateY(-2px); }
    .heat-tile.active { border-color: #0f172a; box-shadow: 0 0 0 2px #38bdf8; }
    .tile-sym { font-size: 0.8rem; font-weight: 800; letter-spacing: 0.02em; }
    .tile-pct { font-size: 1rem; font-weight: 800; }
    .tile-val { font-size: 0.7rem; opacity: 0.92; }
    .inspector-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.6rem;
      padding: 0.65rem 0.8rem;
      border-radius: 9px;
      background: #0f172a;
      color: #f8fafc;
    }
    .inspector-bar strong { display: block; font-size: 0.86rem; }
    .inspector-bar small { color: #cbd5e1; font-size: 0.76rem; }
    .insp-actions { display: flex; gap: 0.4rem; }
    .mini-buy { background: #10b981; color: #052e16; border: none; border-radius: 6px; padding: 0.3rem 0.65rem; font-size: 0.76rem; font-weight: 800; }
    .mini-sell { background: #ef4444; color: #ffffff; border: none; border-radius: 6px; padding: 0.3rem 0.65rem; font-size: 0.76rem; font-weight: 700; }
    /* Diverging bars */
    .diverge-list { display: flex; flex-direction: column; gap: 0.42rem; max-height: 280px; overflow-y: auto; }
    .diverge-row { display: grid; grid-template-columns: 88px 1fr 94px; gap: 0.5rem; align-items: center; font-size: 0.8rem; }
    .div-sym { font-weight: 700; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .div-track { display: grid; grid-template-columns: 1fr 2px 1fr; align-items: center; height: 14px; background: #f8fafc; border-radius: 4px; }
    .div-half { display: flex; height: 100%; align-items: center; }
    .div-half.left { justify-content: flex-end; }
    .div-half.right { justify-content: flex-start; }
    .div-axis { height: 100%; background: #64748b; }
    .div-bar { height: 10px; border-radius: 3px; min-width: 3px; }
    .pos-bg { background: #10b981; }
    .neg-bg { background: #ef4444; }
    .div-val { text-align: right; font-variant-numeric: tabular-nums; font-size: 0.78rem; }
    /* Scatter & Flow SVGs */
    .scatter-svg, .flow-svg { width: 100%; height: auto; display: block; }
    .ax-lbl { font-size: 10px; fill: #64748b; font-weight: 600; }
    .ax-title { font-size: 11px; fill: #334155; font-weight: 700; }
    .bubble-node { cursor: pointer; }
    .bubble-lbl { font-size: 9.5px; fill: #0f172a; font-weight: 700; pointer-events: none; }
    .hover-strip {
      margin-top: 0.35rem;
      padding: 0.45rem 0.65rem;
      border-radius: 7px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      font-size: 0.78rem;
      color: #0f172a;
    }
    .hover-strip.muted { color: #64748b; }
    /* InvestmentCap gauges */
    .cap-list { display: flex; flex-direction: column; gap: 0.55rem; max-height: 270px; overflow-y: auto; }
    .cap-row { padding: 0.45rem 0.55rem; background: #f8fafc; border-radius: 8px; border: 1px solid #f1f5f9; }
    .cap-top, .cap-foot { display: flex; justify-content: space-between; align-items: center; font-size: 0.78rem; }
    .cap-top small { color: #64748b; margin-left: 0.25rem; }
    .cap-pct { font-style: normal; font-weight: 800; color: #0284c7; margin-left: 0.35rem; }
    .cap-pct.near { color: #d97706; }
    .cap-pct.over { color: #dc2626; }
    .cap-track { height: 9px; background: #e2e8f0; border-radius: 999px; overflow: hidden; margin: 0.28rem 0; }
    .cap-fill { height: 100%; background: #0284c7; border-radius: 999px; }
    .cap-fill.near { background: #f59e0b; }
    .cap-fill.over { background: #ef4444; }
    .cap-foot { font-size: 0.72rem; color: #64748b; }
    .buy-pill { background: #d1fae5; color: #065f46; padding: 0.08rem 0.42rem; border-radius: 999px; font-weight: 700; }
    /* Tax STCG / LTCG */
    .tax-list { display: flex; flex-direction: column; gap: 0.55rem; max-height: 255px; overflow-y: auto; }
    .tax-row { border: 1px solid #e2e8f0; border-radius: 9px; padding: 0.6rem 0.75rem; background: #f8fafc; }
    .tax-head { display: flex; justify-content: space-between; align-items: center; font-size: 0.84rem; margin-bottom: 0.4rem; }
    .tax-head small { color: #64748b; }
    .tax-split { display: grid; grid-template-columns: 1fr 1fr; gap: 0.45rem; }
    .tax-pill { display: flex; justify-content: space-between; padding: 0.35rem 0.55rem; border-radius: 7px; background: #ffffff; border: 1px solid #e2e8f0; font-size: 0.77rem; }
    /* Dividends & Radar */
    .div-payer-list { display: flex; flex-direction: column; gap: 0.5rem; max-height: 255px; overflow-y: auto; }
    .payer-top { display: flex; justify-content: space-between; font-size: 0.8rem; margin-bottom: 0.2rem; }
    .payer-top small { color: #64748b; }
    .tds-note { font-weight: 600; color: #64748b; }
    .payer-track { height: 8px; background: #e2e8f0; border-radius: 999px; overflow: hidden; }
    .payer-fill { height: 100%; background: #10b981; border-radius: 999px; }
    .trend-chips { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.45rem; }
    @media (max-width: 560px) { .trend-chips { grid-template-columns: repeat(2, 1fr); } }
    .trend-chip { padding: 0.5rem; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; display: flex; flex-direction: column; gap: 0.1rem; }
    .trend-chip.green { background: #ecfdf5; border-color: #a7f3d0; }
    .trend-chip.blue { background: #f0f9ff; border-color: #bae6fd; }
    .trend-chip.red { background: #fef2f2; border-color: #fecaca; }
    .trend-chip span { font-size: 0.7rem; font-weight: 700; color: #475569; }
    .trend-chip strong { font-size: 1.15rem; color: #0f172a; }
    .trend-chip small { font-size: 0.7rem; color: #64748b; }
    .mini-sub { margin: 0.2rem 0 0; font-size: 0.8rem; color: #334155; }
    .opp-list { display: flex; flex-direction: column; gap: 0.4rem; max-height: 175px; overflow-y: auto; }
    .opp-row { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; padding: 0.42rem 0.55rem; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 0.79rem; }
    .opp-row small { display: block; color: #64748b; font-size: 0.72rem; }
    .opp-right { display: flex; align-items: center; gap: 0.45rem; flex-shrink: 0; }
    .opp-price { font-weight: 700; color: #0f172a; }
    .opp-price small { display: inline; font-weight: 500; }
    .opp-disc { background: #d1fae5; color: #065f46; font-weight: 800; padding: 0.1rem 0.38rem; border-radius: 999px; font-size: 0.72rem; }
  `]
})
export class AnalyticsDashboardComponent {
  stocksSignal = signal<StockItem[]>([]);
  industriesSignal = signal<IndustryItem[]>([]);
  summarySignal = signal<PortfolioSummaryResponse | null>(null);
  dematAccountsSignal = signal<DematAccount[]>([]);
  purchasesSignal = signal<PurchaseLot[]>([]);
  salesSignal = signal<SaleItem[]>([]);
  allocationsSignal = signal<SaleAllocationItem[]>([]);
  dividendsSignal = signal<DividendItem[]>([]);
  bankTxnsSignal = signal<BankTransactionItem[]>([]);

  selectedFySignal = signal('ALL');
  @Input() set selectedFY(v: string) { this.selectedFySignal.set(v || 'ALL'); }
  @Input() set stocks(v: StockItem[]) { this.stocksSignal.set(v || []); }
  @Input() set industries(v: IndustryItem[]) { this.industriesSignal.set(v || []); }
  @Input() set summary(v: PortfolioSummaryResponse | null) { this.summarySignal.set(v); }
  @Input() set dematAccounts(v: DematAccount[]) { this.dematAccountsSignal.set(v || []); }
  @Input() set purchases(v: PurchaseLot[]) { this.purchasesSignal.set(v || []); }
  @Input() set sales(v: SaleItem[]) { this.salesSignal.set(v || []); }
  @Input() set allocations(v: SaleAllocationItem[]) { this.allocationsSignal.set(v || []); }
  @Input() set dividends(v: DividendItem[]) { this.dividendsSignal.set(v || []); }
  @Input() set bankTxns(v: BankTransactionItem[]) { this.bankTxnsSignal.set(v || []); }

  @Output() fyChange = new EventEmitter<string>();
  @Output() buyStock = new EventEmitter<string>();
  @Output() sellStock = new EventEmitter<string>();

  // Cross-filter & UI state
  selectedDematId = signal('');
  selectedIndustryId = signal('');
  donutMode = signal<'industry' | 'stock' | 'demat'>('industry');
  hoveredDonutKey = signal<string | null>(null);
  selectedTileIsin = signal<string | null>(null);
  perfMetric = signal<'pnl' | 'pct' | 'day'>('pnl');
  scatterX = signal<'pe' | 'drawdown' | 'buy'>('pe');
  hoveredBubble = signal<ScatterPoint | null>(null);
  taxPeriodMode = signal<'fy' | 'month'>('fy');
  hoveredMonth = signal<MonthlyFlowPoint | null>(null);

  showFlowBuys = signal(true);
  showFlowSells = signal(true);
  showFlowDivs = signal(true);
  showFlowBank = signal(false);

  availableFYs = computed(() => this.summarySignal()?.availableFYs || []);

  hasActiveFilters = computed(
    () => Boolean(this.selectedDematId() || this.selectedIndustryId() || this.selectedFySignal() !== 'ALL')
  );

  industryOptions = computed(() => {
    const map = new Map<string, string>();
    for (const ind of this.industriesSignal()) {
      map.set(ind.industryId, ind.industryName);
    }
    for (const h of this.summarySignal()?.holdingsByStock || []) {
      if (h.industryId && !map.has(h.industryId)) {
        map.set(h.industryId, h.industryName);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  // Base holdings respecting Demat + Industry cross-filters
  filteredHoldings = computed<HoldingItem[]>(() => {
    const sum = this.summarySignal();
    if (!sum) return [];
    const dematId = this.selectedDematId();
    const indId = this.selectedIndustryId();

    const base = dematId
      ? sum.holdingsByDemat.filter((h) => h.dematAccountId === dematId)
      : sum.holdingsByStock;

    const filtered = indId ? base.filter((h) => h.industryId === indId) : base;
    const totalCur = filtered.reduce((acc, h) => acc + h.currentValue, 0);

    return filtered
      .map((h) => ({
        ...h,
        allocationPct: totalCur > 0 ? Math.round((h.currentValue / totalCur) * 10000) / 100 : 0
      }))
      .sort((a, b) => b.currentValue - a.currentValue);
  });

  inspectedHolding = computed(() => {
    const isin = this.selectedTileIsin();
    if (!isin) return null;
    return this.filteredHoldings().find((h) => h.isin === isin) || null;
  });

  private stockMap = computed(() => new Map(this.stocksSignal().map((s) => [s.isin, s])));

  filteredAllocations = computed(() => {
    const dematId = this.selectedDematId();
    const dematNick = dematId ? this.dematAccountsSignal().find((d) => d.id === dematId)?.nickname : null;
    const indId = this.selectedIndustryId();
    const sMap = this.stockMap();

    return this.allocationsSignal().filter((a) => {
      if (this.selectedFySignal() !== 'ALL' && a.financialYear !== this.selectedFySignal()) return false;
      if (dematNick && a.dematNickname !== dematNick) return false;
      if (indId) {
        const st = sMap.get(a.isin);
        if (!st || st.industryId !== indId) return false;
      }
      return true;
    });
  });

  filteredDividends = computed(() => {
    const dematId = this.selectedDematId();
    const indId = this.selectedIndustryId();
    const sMap = this.stockMap();

    return this.dividendsSignal().filter((d) => {
      if (this.selectedFySignal() !== 'ALL' && d.financialYear !== this.selectedFySignal()) return false;
      if (dematId && d.dematAccountId !== dematId) return false;
      if (indId) {
        const st = d.isin ? sMap.get(d.isin) : undefined;
        if (!st || st.industryId !== indId) return false;
      }
      return true;
    });
  });

  filteredKpis = computed(() => {
    const holdings = this.filteredHoldings();
    const allocs = this.filteredAllocations();
    const divs = this.filteredDividends();

    const invested = holdings.reduce((s, h) => s + h.investedValue, 0);
    const current = holdings.reduce((s, h) => s + h.currentValue, 0);
    const todayPnl = holdings.reduce((s, h) => s + h.dayPnl, 0);
    const unrealized = current - invested;
    const unrealizedPct = invested > 0 ? (unrealized / invested) * 100 : 0;

    let stcg = 0;
    let ltcg = 0;
    let wins = 0;
    let totalDays = 0;
    for (const a of allocs) {
      if (a.taxType === 'LTCG') ltcg += a.realizedPnl;
      else stcg += a.realizedPnl;
      if (a.realizedPnl > 0) wins++;
      totalDays += a.holdingDays;
    }
    const realized = stcg + ltcg;
    const winRatePct = allocs.length > 0 ? (wins / allocs.length) * 100 : 0;
    const avgHoldDays = allocs.length > 0 ? Math.round(totalDays / allocs.length) : 0;

    const dividendsNet = divs.reduce((s, d) => s + d.netAmount, 0);
    const dividendsTds = divs.reduce((s, d) => s + d.tdsAmount, 0);
    const totalReturn = unrealized + realized + dividendsNet;

    return {
      invested,
      current,
      todayPnl,
      unrealized,
      unrealizedPct,
      realized,
      stcg,
      ltcg,
      wins,
      totalAllocations: allocs.length,
      winRatePct,
      avgHoldDays,
      dividendsNet,
      dividendsTds,
      totalReturn
    };
  });

  // 1. Donut Chart Slices
  donutSlices = computed<DonutSlice[]>(() => {
    const mode = this.donutMode();
    const sum = this.summarySignal();
    const buckets = new Map<string, { label: string; value: number; filterType: 'industry' | 'demat' | 'none'; filterValue: string }>();

    if (mode === 'demat') {
      const list = (sum?.holdingsByDemat || []).filter((h) => !this.selectedIndustryId() || h.industryId === this.selectedIndustryId());
      for (const h of list) {
        const key = h.dematAccountId || h.dematNickname;
        const cur = buckets.get(key) || { label: h.dematNickname, value: 0, filterType: 'demat' as const, filterValue: h.dematAccountId || '' };
        cur.value += h.currentValue;
        buckets.set(key, cur);
      }
    } else if (mode === 'industry') {
      const list = this.selectedDematId()
        ? (sum?.holdingsByDemat || []).filter((h) => h.dematAccountId === this.selectedDematId())
        : (sum?.holdingsByStock || []);
      for (const h of list) {
        const key = h.industryId || 'UNASSIGNED';
        const cur = buckets.get(key) || { label: h.industryName, value: 0, filterType: 'industry' as const, filterValue: h.industryId };
        cur.value += h.currentValue;
        buckets.set(key, cur);
      }
    } else {
      for (const h of this.filteredHoldings()) {
        buckets.set(h.isin, { label: h.symbol, value: h.currentValue, filterType: 'none', filterValue: h.isin });
      }
    }

    const sorted = Array.from(buckets.entries())
      .map(([key, v]) => ({ key, ...v }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value);

    // Group long tail into "Others" beyond top 9 slices
    const grouped = sorted.length > 10
      ? [
          ...sorted.slice(0, 9),
          {
            key: '__others__',
            label: `Others (${sorted.length - 9})`,
            value: sorted.slice(9).reduce((acc, x) => acc + x.value, 0),
            filterType: 'none' as const,
            filterValue: ''
          }
        ]
      : sorted;

    const total = grouped.reduce((acc, x) => acc + x.value, 0);
    if (total <= 0) return [];

    const circumference = 2 * Math.PI * 76;
    let cumulative = 0;

    return grouped.map((item, idx) => {
      const fraction = item.value / total;
      const segLen = fraction * circumference;
      const offset = -cumulative;
      cumulative += segLen;
      return {
        key: item.key,
        label: item.label,
        value: item.value,
        pct: fraction * 100,
        color: PALETTE[idx % PALETTE.length],
        dashArray: `${Math.max(1, segLen - 1)} ${circumference}`,
        dashOffset: offset,
        filterType: item.filterType,
        filterValue: item.filterValue
      };
    });
  });

  activeDonutCenter = computed(() => {
    const slices = this.donutSlices();
    const hovered = this.hoveredDonutKey();
    const match = hovered ? slices.find((s) => s.key === hovered) : null;
    if (match) {
      return {
        label: match.label.length > 16 ? match.label.slice(0, 15) + '…' : match.label,
        value: match.value,
        pct: match.pct
      };
    }
    const total = slices.reduce((acc, s) => acc + s.value, 0);
    return { label: 'Total Value', value: total, pct: 100 };
  });

  // 2. Sector Comparison
  sectorComparison = computed(() => this.summarySignal()?.sectorAllocation || []);

  maxSectorPct = computed(() => {
    const list = this.sectorComparison();
    let mx = 10;
    for (const s of list) {
      if (s.actualWeightagePct > mx) mx = s.actualWeightagePct;
      if (s.targetWeightagePct > mx) mx = s.targetWeightagePct;
    }
    return mx;
  });

  // 4. Diverging Winners/Losers
  divergingBars = computed<BarItem[]>(() => {
    const metric = this.perfMetric();
    const holdings = this.filteredHoldings();
    if (!holdings.length) return [];

    const mapped = holdings.map((h) => {
      const val = metric === 'pct' ? h.unrealizedPnlPct : metric === 'day' ? h.dayPnl : h.unrealizedPnl;
      return {
        key: h.isin,
        label: h.symbol,
        sublabel: h.companyName,
        value: val,
        secondary: h.currentValue,
        pct: h.unrealizedPnlPct,
        widthPct: 0,
        positive: val >= 0,
        meta: `${h.companyName} (${h.industryName}) | Invested ${this.fmtInr(h.investedValue)} | Current ${this.fmtInr(h.currentValue)} | P&L ${this.fmtPnl(h.unrealizedPnl)} (${this.fmtPct(h.unrealizedPnlPct)})`,
        isin: h.isin
      };
    });

    mapped.sort((a, b) => b.value - a.value);
    const maxAbs = Math.max(1, ...mapped.map((m) => Math.abs(m.value)));
    return mapped.map((m) => ({
      ...m,
      widthPct: Math.min(100, (Math.abs(m.value) / maxAbs) * 100)
    }));
  });

  // 5. Bubble Scatter Chart
  scatterXLabel = computed(() => {
    const mode = this.scatterX();
    if (mode === 'drawdown') return '% Distance from 52W High';
    if (mode === 'buy') return '% Distance from BuyPrice';
    return 'P/E Ratio';
  });

  scatterChart = computed(() => {
    const mode = this.scatterX();
    const sMap = this.stockMap();
    const rawPts: { h: HoldingItem; x: number; y: number }[] = [];

    for (const h of this.filteredHoldings()) {
      const st = sMap.get(h.isin);
      let xVal: number | null = null;
      if (mode === 'pe') xVal = st?.pe ?? h.pe;
      else if (mode === 'drawdown') xVal = st?.pctFrom52wHigh ?? null;
      else xVal = st?.pctToBuyPrice ?? null;

      if (xVal === null || !Number.isFinite(xVal)) continue;
      rawPts.push({ h, x: xVal, y: h.unrealizedPnlPct });
    }

    if (!rawPts.length) {
      return { points: [] as ScatterPoint[], minX: 0, maxX: 50, minY: -20, maxY: 20, zeroY: 122 };
    }

    const xs = rawPts.map((p) => p.x);
    const ys = rawPts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) === minX ? minX + 10 : Math.max(...xs);
    const minY = Math.min(-5, ...ys);
    const maxY = Math.max(5, ...ys);
    const maxInv = Math.max(1, ...rawPts.map((p) => p.h.investedValue));

    const mapX = (x: number) => 60 + ((x - minX) / (maxX - minX)) * 425;
    const mapY = (y: number) => 210 - ((y - minY) / (maxY - minY)) * 175;
    const zeroY = mapY(0);

    const points: ScatterPoint[] = rawPts.map((p) => ({
      isin: p.h.isin,
      symbol: p.h.symbol,
      companyName: p.h.companyName,
      industryName: p.h.industryName,
      xRaw: p.x,
      yRaw: p.y,
      cx: mapX(p.x),
      cy: mapY(p.y),
      r: 7 + Math.sqrt(p.h.investedValue / maxInv) * 16,
      investedValue: p.h.investedValue,
      currentValue: p.h.currentValue,
      unrealizedPnl: p.h.unrealizedPnl,
      color: p.y >= 0 ? '#10b981' : '#ef4444'
    }));

    return { points, minX, maxX, minY, maxY, zeroY };
  });

  // 6. InvestmentCap Utilization
  capGauges = computed(() =>
    this.filteredHoldings()
      .filter((h) => h.investmentCap !== null && h.investmentCap > 0)
      .sort((a, b) => (b.capUsedPct || 0) - (a.capUsedPct || 0))
  );

  // 7. Monthly Capital Flow Timeline
  monthlyFlows = computed<MonthlyFlowPoint[]>(() => {
    const dematId = this.selectedDematId();
    const indId = this.selectedIndustryId();
    const sMap = this.stockMap();

    const buckets = new Map<string, MonthlyFlowPoint>();
    const ensure = (ym: string) => {
      let item = buckets.get(ym);
      if (!item) {
        const [yr, mo] = ym.split('-');
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const mLabel = `${months[Math.max(0, Number(mo) - 1)] || mo} ${yr.slice(2)}`;
        item = { month: ym, label: mLabel, buys: 0, sells: 0, dividends: 0, bankIn: 0, bankOut: 0, cumNetInvested: 0 };
        buckets.set(ym, item);
      }
      return item;
    };

    for (const p of this.purchasesSignal()) {
      if (!p.tradeDate) continue;
      if (dematId && p.dematAccountId !== dematId) continue;
      if (indId && sMap.get(p.isin)?.industryId !== indId) continue;
      ensure(p.tradeDate.slice(0, 7)).buys += p.totalCost;
    }

    for (const s of this.salesSignal()) {
      if (!s.sellDate) continue;
      if (this.selectedFySignal() !== 'ALL' && s.financialYear !== this.selectedFySignal()) continue;
      if (dematId && s.dematAccountId !== dematId) continue;
      if (indId && sMap.get(s.isin)?.industryId !== indId) continue;
      ensure(s.sellDate.slice(0, 7)).sells += s.netProceeds;
    }

    for (const d of this.filteredDividends()) {
      if (!d.creditDate) continue;
      ensure(d.creditDate.slice(0, 7)).dividends += d.netAmount;
    }

    for (const b of this.bankTxnsSignal()) {
      if (!b.txnDate) continue;
      if (this.selectedFySignal() !== 'ALL' && b.financialYear !== this.selectedFySignal()) continue;
      if (dematId && b.dematAccountId !== dematId) continue;
      if (b.category === 'BROKER_DEPOSIT') ensure(b.txnDate.slice(0, 7)).bankIn += b.debit;
      if (b.category === 'BROKER_WITHDRAWAL') ensure(b.txnDate.slice(0, 7)).bankOut += b.credit;
    }

    const sorted = Array.from(buckets.values()).sort((a, b) => a.month.localeCompare(b.month));
    const recent = sorted.slice(-12);
    let running = 0;
    for (const m of recent) {
      running += m.buys - m.sells;
      m.cumNetInvested = running;
    }
    return recent;
  });

  maxFlowValue = computed(() => {
    let mx = 1000;
    for (const m of this.monthlyFlows()) {
      if (this.showFlowBuys() && m.buys > mx) mx = m.buys;
      if (this.showFlowSells() && m.sells > mx) mx = m.sells;
      if (this.showFlowDivs() && m.dividends > mx) mx = m.dividends;
      if (this.showFlowBank() && m.bankIn > mx) mx = m.bankIn;
    }
    return mx;
  });

  // 8. Realized Capital Gains by FY / Month
  taxBucketSeries = computed<TaxBucketBar[]>(() => {
    const mode = this.taxPeriodMode();
    const map = new Map<string, TaxBucketBar>();
    for (const a of this.filteredAllocations()) {
      const period = mode === 'fy' ? a.financialYear : a.sellDate.slice(0, 7);
      const cur = map.get(period) || { period, stcg: 0, ltcg: 0, total: 0, tradeCount: 0 };
      if (a.taxType === 'LTCG') cur.ltcg += a.realizedPnl;
      else cur.stcg += a.realizedPnl;
      cur.total += a.realizedPnl;
      cur.tradeCount += 1;
      map.set(period, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.period.localeCompare(a.period));
  });

  // 9. Top Dividend Payers
  dividendBars = computed<BarItem[]>(() => {
    const map = new Map<string, { label: string; sub: string; net: number; tds: number }>();
    for (const d of this.filteredDividends()) {
      const key = d.symbol || d.companyName;
      const cur = map.get(key) || { label: d.symbol, sub: d.companyName, net: 0, tds: 0 };
      cur.net += d.netAmount;
      cur.tds += d.tdsAmount;
      map.set(key, cur);
    }
    const list = Array.from(map.entries())
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.net - a.net)
      .slice(0, 12);
    const mx = Math.max(1, ...list.map((x) => x.net));
    return list.map((x) => ({
      key: x.key,
      label: x.label,
      sublabel: x.sub,
      value: x.net,
      secondary: x.tds,
      pct: (x.net / mx) * 100,
      widthPct: Math.min(100, (x.net / mx) * 100),
      positive: true,
      meta: ''
    }));
  });

  // 10. Master Sheet Trend & Buy-Zone Radar
  sheetTrendSummary = computed(() => {
    const indId = this.selectedIndustryId();
    const list = indId ? this.stocksSignal().filter((s) => s.industryId === indId) : this.stocksSignal();
    const total = Math.max(1, list.length);
    const counts = { bull: 0, above: 0, below: 0, neutral: 0 };
    for (const s of list) {
      if (s.trendSignal === 'Bull Stack') counts.bull++;
      else if (s.trendSignal === 'Above 200SMA') counts.above++;
      else if (s.trendSignal === 'Below 200SMA') counts.below++;
      else counts.neutral++;
    }
    return [
      { label: 'Bull Stack', count: counts.bull, pct: (counts.bull / total) * 100, tone: 'green' },
      { label: 'Above 200SMA', count: counts.above, pct: (counts.above / total) * 100, tone: 'blue' },
      { label: 'Below 200SMA', count: counts.below, pct: (counts.below / total) * 100, tone: 'red' },
      { label: 'Neutral / N/A', count: counts.neutral, pct: (counts.neutral / total) * 100, tone: '' }
    ];
  });

  buyZoneCandidates = computed(() => {
    const indId = this.selectedIndustryId();
    return this.stocksSignal()
      .filter((s) => s.inBuyZone && (!indId || s.industryId === indId))
      .sort((a, b) => (a.pctToBuyPrice ?? 0) - (b.pctToBuyPrice ?? 0))
      .slice(0, 10);
  });

  // --- Interaction helpers ---

  resetFilters(): void {
    this.selectedDematId.set('');
    this.selectedIndustryId.set('');
    this.selectedTileIsin.set(null);
    if (this.selectedFySignal() !== 'ALL') {
      this.fyChange.emit('ALL');
    }
  }

  toggleIndustryFilter(indId: string): void {
    if (!indId || indId === 'UNASSIGNED') return;
    this.selectedIndustryId.set(this.selectedIndustryId() === indId ? '' : indId);
  }

  onDonutClick(sl: DonutSlice): void {
    if (sl.filterType === 'industry' && sl.filterValue) {
      this.toggleIndustryFilter(sl.filterValue);
    } else if (sl.filterType === 'demat' && sl.filterValue) {
      this.selectedDematId.set(this.selectedDematId() === sl.filterValue ? '' : sl.filterValue);
    } else if (sl.filterType === 'none' && sl.filterValue) {
      this.selectedTileIsin.set(sl.filterValue);
    }
  }

  // --- Layout / Math / Format helpers (safe for Angular strict templates) ---

  abs(n: number): number { return Math.abs(n || 0); }
  clampPct(n: number): number { return Math.max(0, Math.min(100, Number(n || 0))); }
  tileWeight(allocPct: number): number { return Math.max(1, Math.round(allocPct * 2)); }

  heatColor(retPct: number): string {
    if (retPct >= 25) return '#047857';
    if (retPct >= 10) return '#059669';
    if (retPct >= 0) return '#10b981';
    if (retPct >= -10) return '#dc2626';
    return '#991b1b';
  }

  sectorTagClass(status: string): string {
    if (status === 'Overweight') return 'status-tag over';
    if (status === 'Underweight') return 'status-tag under';
    return 'status-tag ok';
  }

  monthSlotWidth(): number {
    const n = Math.max(1, this.monthlyFlows().length);
    return 490 / n;
  }

  monthSlotX(idx: number): number {
    return 52 + idx * this.monthSlotWidth();
  }

  flowBarW(): number {
    return Math.max(5, Math.min(14, (this.monthSlotWidth() - 10) / 4));
  }

  monthBarX(idx: number, seriesOffset: number): number {
    const start = this.monthSlotX(idx) + (this.monthSlotWidth() - this.flowBarW() * 4) / 2;
    return start + seriesOffset * this.flowBarW();
  }

  flowBarH(val: number): number {
    const mx = this.maxFlowValue();
    return Math.max(2, (val / mx) * 165);
  }

  fmtInr(n: number): string {
    return '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  fmtPnl(n: number): string {
    const num = Number(n || 0);
    const sign = num > 0 ? '+' : num < 0 ? '-' : '';
    return `${sign}₹${Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  fmtPct(n: number): string {
    const num = Number(n || 0);
    return `${num > 0 ? '+' : ''}${num.toFixed(2)}%`;
  }

  fmtCompact(n: number): string {
    const num = Number(n || 0);
    const absN = Math.abs(num);
    const sign = num < 0 ? '-' : '';
    if (absN >= 10000000) return `${sign}₹${(absN / 10000000).toFixed(2)}Cr`;
    if (absN >= 100000) return `${sign}₹${(absN / 100000).toFixed(2)}L`;
    if (absN >= 1000) return `${sign}₹${(absN / 1000).toFixed(1)}K`;
    return `${sign}₹${absN.toFixed(0)}`;
  }
}
