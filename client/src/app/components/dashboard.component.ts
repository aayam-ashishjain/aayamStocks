import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { PortfolioService } from '../services/portfolio.service';
import {
  BankTransactionItem,
  DematAccount,
  DividendItem,
  GridAction,
  GridColumn,
  IndustryItem,
  PortfolioSummaryResponse,
  PurchaseLot,
  SaleAllocationItem,
  SaleItem,
  StockItem
} from '../models/stock.models';
import { DataGridComponent } from './data-grid.component';
import { CsvFieldSpec, CsvImportPanelComponent } from './csv-import-panel.component';
import { TradeModalsComponent } from './trade-modals.component';
import { EditRecordTarget, RecordEditModalComponent } from './record-edit-modal.component';
import { AnalyticsDashboardComponent } from './analytics-dashboard.component';
import { BaselineHoldingsImportComponent } from './baseline-holdings-import.component';

type MainTab = 'stocks' | 'holdings' | 'pnl' | 'trades' | 'dividends' | 'bank' | 'demat';
type StockPreset = 'overview' | 'sma' | 'fundamentals' | 'all';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [FormsModule, DataGridComponent, CsvImportPanelComponent, TradeModalsComponent, RecordEditModalComponent, AnalyticsDashboardComponent, BaselineHoldingsImportComponent],
  template: `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand-area">
          <div class="logo-dot">₹</div>
          <div>
            <h1>aayamStocks</h1>
            <div class="sync-meta">
              @if (syncedAt()) {
                <span>Sheet synced: {{ formatSyncTime(syncedAt()) }}</span>
                <span>· Next auto-refresh in {{ nextRefreshMins() }}m</span>
              } @else {
                <span>Sheet not synced yet</span>
              }
            </div>
          </div>
        </div>

        <div class="topbar-actions">
          <div class="view-switch">
            <button
              type="button"
              [class.active]="dashboardMode() === 'operations'"
              (click)="setDashboardMode('operations')">
              Ledger &amp; Grids
            </button>
            <button
              type="button"
              [class.active]="dashboardMode() === 'analytics'"
              (click)="setDashboardMode('analytics')">
              Visual Analytics
            </button>
          </div>
          <button type="button" class="btn-buy" (click)="openBuyModal()">+ Buy Stock</button>
          <button type="button" class="btn-baseline" (click)="baselineImportOpen.set(true)">↑ Upload Baseline</button>
          <button
            type="button"
            class="btn-sell"
            [disabled]="!(summary()?.holdingsByDemat?.length)"
            (click)="openSellModal()">
            Book Sale (FIFO)
          </button>
          <button
            type="button"
            class="btn-refresh"
            [disabled]="refreshing()"
            (click)="refreshGoogleSheet()">
            {{ refreshing() ? 'Syncing...' : '↻ Refresh Rates' }}
          </button>

          <div class="user-chip" [title]="'Session User ID: ' + auth.userId()">
            <span class="user-name">{{ auth.user()?.name }}</span>
            <small>{{ auth.user()?.email }}</small>
          </div>
          <button type="button" class="btn-logout" (click)="logout()">Sign Out</button>
        </div>
      </header>

      @if (bannerMessage()) {
        <div class="banner-warn">{{ bannerMessage() }}</div>
      }
      @if (actionNotice()) {
        <div class="banner-ok">{{ actionNotice() }}</div>
      }

      @if (dashboardMode() === 'analytics') {
        <main class="content">
          <app-analytics-dashboard
            [selectedFY]="selectedFY()"
            [stocks]="stocks()"
            [industries]="industries()"
            [summary]="summary()"
            [dematAccounts]="dematAccounts()"
            [purchases]="purchases()"
            [sales]="sales()"
            [allocations]="allocations()"
            [dividends]="dividends()"
            [bankTxns]="bankTxns()"
            (fyChange)="onFyChange($event)"
            (buyStock)="openBuyModal($event)"
            (sellStock)="openSellModal($event)">
          </app-analytics-dashboard>
        </main>
      } @else {
      <nav class="nav-tabs">
        <button type="button" [class.active]="activeTab() === 'stocks'" (click)="activeTab.set('stocks')">
          All Stocks ({{ stocks().length }})
        </button>
        <button type="button" [class.active]="activeTab() === 'holdings'" (click)="activeTab.set('holdings')">
          My Holdings ({{ summary()?.holdingsByStock?.length || 0 }})
        </button>
        <button type="button" [class.active]="activeTab() === 'pnl'" (click)="activeTab.set('pnl')">
          P&amp;L &amp; Sector Weightage
        </button>
        <button type="button" [class.active]="activeTab() === 'trades'" (click)="activeTab.set('trades')">
          Purchases &amp; FIFO Sales
        </button>
        <button type="button" [class.active]="activeTab() === 'dividends'" (click)="activeTab.set('dividends')">
          Dividends ({{ dividends().length }})
        </button>
        <button type="button" [class.active]="activeTab() === 'bank'" (click)="activeTab.set('bank')">
          Bank Statement ({{ bankTxns().length }})
        </button>
        <button type="button" [class.active]="activeTab() === 'demat'" (click)="activeTab.set('demat')">
          Demat Accounts ({{ dematAccounts().length }})
        </button>
      </nav>

      <main class="content">
        <!-- TAB 1: ALL STOCKS FROM GOOGLE SHEET -->
        @if (activeTab() === 'stocks') {
          <div class="subbar">
            <div class="preset-pills">
              <button type="button" [class.active]="stockPreset() === 'overview'" (click)="stockPreset.set('overview')">
                Overview &amp; Signals
              </button>
              <button type="button" [class.active]="stockPreset() === 'sma'" (click)="stockPreset.set('sma')">
                Moving Averages (5–200 SMA)
              </button>
              <button type="button" [class.active]="stockPreset() === 'fundamentals'" (click)="stockPreset.set('fundamentals')">
                Fundamentals &amp; 52W Dates
              </button>
              <button type="button" [class.active]="stockPreset() === 'all'" (click)="stockPreset.set('all')">
                All 28+ Sheet Columns
              </button>
            </div>

            <div class="filter-controls">
              <select [ngModel]="industryFilter()" (ngModelChange)="industryFilter.set($event)" name="indFilt">
                <option value="">All Industries ({{ industries().length }})</option>
                @for (ind of industries(); track ind.industryId) {
                  <option [value]="ind.industryId">
                    {{ ind.industryName }} ({{ ind.investmentWeightage }}%)
                  </option>
                }
              </select>

              <select [ngModel]="assetFilter()" (ngModelChange)="assetFilter.set($event)" name="assetFilt">
                <option value="">All Types (SRTV/ETF)</option>
                @for (t of assetTypes(); track t) {
                  <option [value]="t">{{ t }}</option>
                }
              </select>

              <label class="toggle-check">
                <input
                  type="checkbox"
                  [ngModel]="onlyBuyZone()"
                  (ngModelChange)="onlyBuyZone.set($event)"
                  name="onlyBuy" />
                <span>At/Below BuyPrice</span>
              </label>
            </div>
          </div>

          <app-data-grid
            [rows]="filteredMasterStocks()"
            [columns]="activeStockColumns()"
            [actions]="stockRowActions"
            searchPlaceholder="Search symbol, company, ISIN, industry, green zone..."
            exportFilename="aayamstocks-master-sheet.csv"
            emptyMessage="No stocks loaded yet. Configure GOOGLE_SHEET_URL in Render and click Refresh Rates."
            (rowAction)="onStockRowAction($event)">
          </app-data-grid>
        }

        <!-- TAB 2: MY INVESTED HOLDINGS -->
        @if (activeTab() === 'holdings') {
          @if (summary(); as s) {
            <div class="kpi-strip compact">
              <div class="kpi-tile">
                <span>Total Invested</span>
                <strong>{{ fmtInr(s.kpis.totalInvested) }}</strong>
              </div>
              <div class="kpi-tile">
                <span>Current Value</span>
                <strong>{{ fmtInr(s.kpis.currentValue) }}</strong>
              </div>
              <div class="kpi-tile">
                <span>Unrealized P&amp;L</span>
                <strong [class.pos]="s.kpis.unrealizedPnl >= 0" [class.neg]="s.kpis.unrealizedPnl < 0">
                  {{ fmtPnl(s.kpis.unrealizedPnl) }} ({{ fmtPct(s.kpis.unrealizedPnlPct) }})
                </strong>
              </div>
              <div class="kpi-tile">
                <span>Today's P&amp;L</span>
                <strong [class.pos]="s.kpis.todayPnl >= 0" [class.neg]="s.kpis.todayPnl < 0">
                  {{ fmtPnl(s.kpis.todayPnl) }}
                </strong>
              </div>
            </div>
          }

          <div class="subbar">
            <div class="preset-pills">
              <button
                type="button"
                [class.active]="holdingView() === 'stock'"
                (click)="holdingView.set('stock')">
                Grouped by Stock
              </button>
              <button
                type="button"
                [class.active]="holdingView() === 'demat'"
                (click)="holdingView.set('demat')">
                Split by Stock + Demat Account
              </button>
            </div>
            <button type="button" class="btn-baseline-inline" (click)="baselineImportOpen.set(true)">
              ↑ Upload Baseline Holdings (CSV)
            </button>
          </div>

          <app-data-grid
            [rows]="holdingView() === 'stock' ? (summary()?.holdingsByStock || []) : (summary()?.holdingsByDemat || [])"
            [columns]="holdingColumns()"
            [actions]="holdingRowActions"
            searchPlaceholder="Search invested stock, industry, or Demat account..."
            exportFilename="aayamstocks-holdings.csv"
            emptyMessage="No open holdings yet. Click '+ Buy Stock' to log your first purchase."
            (rowAction)="onHoldingRowAction($event)">
          </app-data-grid>
        }

        <!-- TAB 3: PORTFOLIO P&L & SECTOR WEIGHTAGE -->
        @if (activeTab() === 'pnl') {
          @if (summary(); as s) {
            <div class="subbar">
              <h3 class="section-title">Portfolio Performance &amp; Realized / Unrealized P&amp;L</h3>
              <label class="fy-picker">
                <span>Financial Year (Realized / Dividends / Bank):</span>
                <select [ngModel]="selectedFY()" (ngModelChange)="onFyChange($event)" name="fySel">
                  <option value="ALL">All Financial Years</option>
                  @for (fy of s.availableFYs; track fy) {
                    <option [value]="fy">{{ fy }}</option>
                  }
                </select>
              </label>
            </div>

            <div class="kpi-strip">
              <div class="kpi-tile">
                <span>Total Investment (Open FIFO)</span>
                <strong>{{ fmtInr(s.kpis.totalInvested) }}</strong>
                <small>{{ s.kpis.holdingCount }} active stock(s)</small>
              </div>
              <div class="kpi-tile">
                <span>Current Portfolio Value</span>
                <strong>{{ fmtInr(s.kpis.currentValue) }}</strong>
                <small>Today: {{ fmtPnl(s.kpis.todayPnl) }}</small>
              </div>
              <div class="kpi-tile">
                <span>Unrealized Profit / Loss</span>
                <strong [class.pos]="s.kpis.unrealizedPnl >= 0" [class.neg]="s.kpis.unrealizedPnl < 0">
                  {{ fmtPnl(s.kpis.unrealizedPnl) }}
                </strong>
                <small>{{ fmtPct(s.kpis.unrealizedPnlPct) }} on open cost</small>
              </div>
              <div class="kpi-tile">
                <span>Realized Profit / Loss ({{ s.selectedFY }})</span>
                <strong [class.pos]="s.kpis.realizedPnlTotal >= 0" [class.neg]="s.kpis.realizedPnlTotal < 0">
                  {{ fmtPnl(s.kpis.realizedPnlTotal) }}
                </strong>
                <small>STCG: {{ fmtPnl(s.kpis.realizedStcg) }} · LTCG: {{ fmtPnl(s.kpis.realizedLtcg) }}</small>
              </div>
              <div class="kpi-tile">
                <span>Net Dividends Received</span>
                <strong class="pos">{{ fmtInr(s.kpis.dividendsNet) }}</strong>
                <small>Gross: {{ fmtInr(s.kpis.dividendsGross) }} · TDS: {{ fmtInr(s.kpis.dividendsTds) }}</small>
              </div>
              <div class="kpi-tile highlight">
                <span>Total Combined Return</span>
                <strong [class.pos]="s.kpis.netTotalReturn >= 0" [class.neg]="s.kpis.netTotalReturn < 0">
                  {{ fmtPnl(s.kpis.netTotalReturn) }}
                </strong>
                <small>Unrealized + Realized + Net Dividends</small>
              </div>
              <div class="kpi-tile">
                <span>Net Bank Cash to Brokers</span>
                <strong>{{ fmtInr(s.kpis.netBankCashDeployed) }}</strong>
                <small>In: {{ fmtInr(s.kpis.bankBrokerDeposits) }} · Out: {{ fmtInr(s.kpis.bankBrokerWithdrawals) }}</small>
              </div>
            </div>

            <h4 class="sub-heading">Industry Allocation vs. Google Sheet Target Investmentweightage</h4>
            <app-data-grid
              [rows]="s.sectorAllocation"
              [columns]="sectorColumns"
              searchPlaceholder="Search industry or status (Overweight / Underweight)..."
              exportFilename="aayamstocks-sector-allocation.csv"
              emptyMessage="No industry weightages or holdings available yet.">
            </app-data-grid>
          }
        }

        <!-- TAB 4: PURCHASES & FIFO SALES LEDGER -->
        @if (activeTab() === 'trades') {
          <div class="subbar">
            <div class="preset-pills">
              <button type="button" [class.active]="tradeSubTab() === 'purchases'" (click)="tradeSubTab.set('purchases')">
                Purchase Lots ({{ purchases().length }})
              </button>
              <button type="button" [class.active]="tradeSubTab() === 'sales'" (click)="tradeSubTab.set('sales')">
                Booked Sales ({{ sales().length }})
              </button>
              <button type="button" [class.active]="tradeSubTab() === 'allocations'" (click)="tradeSubTab.set('allocations')">
                FIFO Lot Allocations &amp; Tax ({{ allocations().length }})
              </button>
            </div>
            <button type="button" class="btn-baseline-inline" (click)="baselineImportOpen.set(true)">
              ↑ Upload Baseline Holdings (CSV)
            </button>
          </div>

          @if (tradeSubTab() === 'purchases') {
            <app-data-grid
              [rows]="purchases()"
              [columns]="purchaseColumns"
              [actions]="purchaseRowActions"
              searchPlaceholder="Search purchase date, symbol, Demat account, status..."
              exportFilename="aayamstocks-purchases.csv"
              emptyMessage="No purchases logged yet."
              (rowAction)="onPurchaseRowAction($event)">
            </app-data-grid>
          } @else if (tradeSubTab() === 'sales') {
            <app-data-grid
              [rows]="sales()"
              [columns]="saleColumns"
              [actions]="saleRowActions"
              searchPlaceholder="Search sell date, symbol, Demat account, FY..."
              exportFilename="aayamstocks-sales.csv"
              emptyMessage="No FIFO sales booked yet."
              (rowAction)="onSaleRowAction($event)">
            </app-data-grid>
          } @else {
            <app-data-grid
              [rows]="allocations()"
              [columns]="allocationColumns"
              searchPlaceholder="Search STCG, LTCG, FY, symbol, buy/sell date..."
              exportFilename="aayamstocks-fifo-allocations.csv"
              emptyMessage="No FIFO sale allocations yet.">
            </app-data-grid>
          }
        }

        <!-- TAB 5: DIVIDENDS CSV IMPORT & GRID -->
        @if (activeTab() === 'dividends') {
          <app-csv-import-panel
            title="Import Dividend Received Report (CSV)"
            subtitle="Upload broker or RTA dividend CSV. Auto-maps columns, computes FY, and skips duplicates."
            [fields]="dividendCsvFields"
            [dematAccounts]="dematAccounts()"
            [sampleCsvContent]="sampleDividendCsv"
            sampleFilename="sample-dividends.csv"
            [submitHandler]="handleDividendImport"
            (imported)="reloadAllUserData('Dividends imported.')">
          </app-csv-import-panel>

          <app-data-grid
            [rows]="dividends()"
            [columns]="dividendColumns"
            [actions]="deleteOnlyAction"
            searchPlaceholder="Search company, symbol, ISIN, FY, Demat account..."
            exportFilename="aayamstocks-dividends.csv"
            emptyMessage="No dividends recorded yet."
            (rowAction)="onDividendRowAction($event)">
          </app-data-grid>
        }

        <!-- TAB 6: BANK STATEMENT CSV IMPORT & GRID -->
        @if (activeTab() === 'bank') {
          <app-csv-import-panel
            title="Import Bank Transactions Statement (CSV)"
            subtitle="Supports HDFC, ICICI, SBI, Axis, or any CSV bank export. Auto-tags broker transfers & dividends."
            [fields]="bankCsvFields"
            [dematAccounts]="dematAccounts()"
            [showBankMeta]="true"
            [sampleCsvContent]="sampleBankCsv"
            sampleFilename="sample-bank-statement.csv"
            [submitHandler]="handleBankImport"
            (imported)="reloadAllUserData('Bank transactions imported.')">
          </app-csv-import-panel>

          <app-data-grid
            [rows]="bankTxns()"
            [columns]="bankColumns"
            [actions]="bankRowActions"
            searchPlaceholder="Search narration, UTR reference, category, bank name, FY..."
            exportFilename="aayamstocks-bank-transactions.csv"
            emptyMessage="No bank transactions imported yet."
            (rowAction)="onBankRowAction($event)">
          </app-data-grid>
        }

        <!-- TAB 7: DEMAT ACCOUNTS -->
        @if (activeTab() === 'demat') {
          <form (ngSubmit)="saveDemat()" class="demat-form-card">
            <h4>Add Demat Account</h4>
            <div class="demat-grid">
              <label>
                <span>Account Nickname *</span>
                <input [(ngModel)]="dematForm.nickname" name="dNick" placeholder="e.g. Dhan Core" required />
              </label>
              <label>
                <span>Broker Name *</span>
                <input [(ngModel)]="dematForm.brokerName" name="dBroker" placeholder="e.g. Dhan, Zerodha, Groww" required />
              </label>
              <label>
                <span>Depository</span>
                <select [(ngModel)]="dematForm.depository" name="dDep">
                  <option value="CDSL">CDSL</option>
                  <option value="NSDL">NSDL</option>
                </select>
              </label>
              <label>
                <span>DP ID (optional)</span>
                <input [(ngModel)]="dematForm.dpId" name="dDpId" placeholder="e.g. 12083400" />
              </label>
              <label>
                <span>Account / BO ID *</span>
                <input [(ngModel)]="dematForm.accountId" name="dAcc" placeholder="16-digit BO ID (masked in UI)" required />
              </label>
              <label>
                <span>Account Holder Tag</span>
                <input [(ngModel)]="dematForm.holderName" name="dHolder" placeholder="e.g. Self, Spouse" />
              </label>
              <label>
                <span>Linked Bank</span>
                <input [(ngModel)]="dematForm.linkedBank" name="dBank" placeholder="e.g. HDFC ****4821" />
              </label>
            </div>
            <div class="demat-actions">
              <button type="submit" class="btn-buy" [disabled]="savingDemat()">
                {{ savingDemat() ? 'Saving...' : '+ Add Demat Account' }}
              </button>
            </div>
          </form>

          <app-data-grid
            [rows]="dematAccounts()"
            [columns]="dematColumns"
            [actions]="dematRowActions"
            searchPlaceholder="Search nickname, broker, depository, holder..."
            exportFilename="aayamstocks-demat-accounts.csv"
            emptyMessage="No Demat accounts added yet. Add one above before logging purchases."
            (rowAction)="onDematRowAction($event)">
          </app-data-grid>
        }
      </main>
      }

      <app-trade-modals
        [mode]="tradeModalMode()"
        [stocks]="stocks()"
        [dematAccounts]="dematAccounts()"
        [holdingsByDemat]="summary()?.holdingsByDemat || []"
        [prefillIsin]="modalPrefillIsin()"
        [prefillDematId]="modalPrefillDematId()"
        (close)="tradeModalMode.set(null)"
        (saved)="reloadAllUserData('Trade saved and FIFO ledger updated.')">
      </app-trade-modals>

      <app-record-edit-modal
        [target]="editTarget()"
        [stocks]="stocks()"
        [dematAccounts]="dematAccounts()"
        (close)="editTarget.set(null)"
        (saved)="reloadAllUserData($event)">
      </app-record-edit-modal>

      <app-baseline-holdings-import
        [open]="baselineImportOpen()"
        [stocks]="stocks()"
        [dematAccounts]="dematAccounts()"
        (close)="baselineImportOpen.set(false)"
        (imported)="reloadAllUserData($event)">
      </app-baseline-holdings-import>
    </div>
  `,
  styles: [`
    .app-shell { min-height: 100vh; display: flex; flex-direction: column; }
    .topbar {
      background: #0f172a;
      color: #f8fafc;
      padding: 0.8rem 1.25rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.85rem;
    }
    .brand-area { display: flex; align-items: center; gap: 0.7rem; }
    .logo-dot {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      background: #0284c7;
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 1.3rem;
      font-weight: 800;
    }
    .brand-area h1 { margin: 0; font-size: 1.2rem; }
    .sync-meta { font-size: 0.74rem; color: #94a3b8; display: flex; gap: 0.4rem; flex-wrap: wrap; }
    .topbar-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; }
    .view-switch {
      display: inline-flex;
      background: #1e293b;
      padding: 3px;
      border-radius: 8px;
      border: 1px solid #334155;
    }
    .view-switch button {
      border: none;
      background: transparent;
      color: #94a3b8;
      padding: 0.36rem 0.72rem;
      border-radius: 6px;
      font-size: 0.78rem;
      font-weight: 700;
    }
    .view-switch button.active {
      background: #0284c7;
      color: #ffffff;
    }
    .btn-baseline {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.48rem 0.85rem;
      font-size: 0.82rem;
      font-weight: 700;
    }
    .btn-baseline-inline {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.44rem 0.88rem;
      font-size: 0.82rem;
      font-weight: 700;
    }
    .btn-buy {
      background: #10b981;
      color: #052e16;
      border: none;
      border-radius: 8px;
      padding: 0.48rem 0.85rem;
      font-size: 0.82rem;
      font-weight: 800;
    }
    .btn-sell {
      background: #ef4444;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.48rem 0.85rem;
      font-size: 0.82rem;
      font-weight: 700;
    }
    .btn-sell:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-refresh {
      background: #1e293b;
      color: #38bdf8;
      border: 1px solid #38bdf8;
      border-radius: 8px;
      padding: 0.46rem 0.8rem;
      font-size: 0.82rem;
      font-weight: 700;
    }
    .btn-refresh:disabled { opacity: 0.5; cursor: not-allowed; }
    .user-chip {
      display: flex;
      flex-direction: column;
      background: #1e293b;
      padding: 0.3rem 0.65rem;
      border-radius: 8px;
      line-height: 1.2;
    }
    .user-name { font-size: 0.8rem; font-weight: 700; }
    .user-chip small { font-size: 0.7rem; color: #94a3b8; }
    .btn-logout {
      background: transparent;
      color: #cbd5e1;
      border: 1px solid #475569;
      border-radius: 7px;
      padding: 0.42rem 0.7rem;
      font-size: 0.78rem;
      font-weight: 600;
    }
    .banner-warn {
      background: #fef3c7;
      color: #92400e;
      padding: 0.6rem 1.25rem;
      font-size: 0.84rem;
      font-weight: 600;
      border-bottom: 1px solid #fde68a;
    }
    .banner-ok {
      background: #d1fae5;
      color: #065f46;
      padding: 0.55rem 1.25rem;
      font-size: 0.84rem;
      font-weight: 600;
      border-bottom: 1px solid #a7f3d0;
    }
    .nav-tabs {
      display: flex;
      gap: 0.35rem;
      overflow-x: auto;
      padding: 0.65rem 1.25rem 0;
      background: #ffffff;
      border-bottom: 1px solid #e2e8f0;
    }
    .nav-tabs button {
      border: none;
      background: transparent;
      padding: 0.65rem 0.95rem;
      font-size: 0.85rem;
      font-weight: 700;
      color: #64748b;
      border-bottom: 3px solid transparent;
      white-space: nowrap;
    }
    .nav-tabs button.active {
      color: #0284c7;
      border-bottom-color: #0284c7;
    }
    .content {
      padding: 1rem 1.25rem 2rem;
      max-width: 1680px;
      width: 100%;
      margin: 0 auto;
    }
    .subbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.65rem;
      margin-bottom: 0.85rem;
    }
    .preset-pills { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .preset-pills button {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 999px;
      padding: 0.38rem 0.8rem;
      font-size: 0.8rem;
      font-weight: 700;
      color: #334155;
    }
    .preset-pills button.active {
      background: #0f172a;
      color: #ffffff;
      border-color: #0f172a;
    }
    .filter-controls {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .filter-controls select, .fy-picker select {
      padding: 0.4rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.82rem;
      background: #ffffff;
    }
    .toggle-check {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      font-size: 0.82rem;
      font-weight: 600;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 0.36rem 0.65rem;
      cursor: pointer;
    }
    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 0.75rem;
      margin-bottom: 1.15rem;
    }
    .kpi-strip.compact {
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    }
    .kpi-tile {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 0.9rem 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .kpi-tile.highlight {
      border-color: #0284c7;
      background: #f0f9ff;
    }
    .kpi-tile span { font-size: 0.76rem; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.02em; }
    .kpi-tile strong { font-size: 1.25rem; color: #0f172a; }
    .kpi-tile small { font-size: 0.76rem; color: #475569; }
    .pos { color: #047857 !important; }
    .neg { color: #b91c1c !important; }
    .section-title { margin: 0; font-size: 1.05rem; }
    .sub-heading { margin: 0.5rem 0 0.65rem; font-size: 0.98rem; color: #0f172a; }
    .fy-picker { display: flex; align-items: center; gap: 0.5rem; font-size: 0.84rem; font-weight: 600; }
    .demat-form-card {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      padding: 1rem;
      margin-bottom: 1rem;
    }
    .demat-form-card h4 { margin: 0 0 0.75rem; font-size: 1rem; }
    .demat-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
      gap: 0.65rem;
    }
    .demat-grid label {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      font-size: 0.8rem;
      font-weight: 700;
      color: #334155;
    }
    .demat-grid input, .demat-grid select {
      padding: 0.5rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.86rem;
      background: #ffffff;
    }
    .demat-actions { margin-top: 0.85rem; }
  `]
})
export class DashboardComponent implements OnInit, OnDestroy {
  auth = inject(AuthService);
  private portfolio = inject(PortfolioService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  dashboardMode = signal<'operations' | 'analytics'>('operations');
  activeTab = signal<MainTab>('stocks');
  stockPreset = signal<StockPreset>('overview');
  holdingView = signal<'stock' | 'demat'>('stock');
  tradeSubTab = signal<'purchases' | 'sales' | 'allocations'>('purchases');

  stocks = signal<StockItem[]>([]);
  industries = signal<IndustryItem[]>([]);
  syncedAt = signal<string | null>(null);
  refreshing = signal(false);
  bannerMessage = signal<string | null>(null);
  actionNotice = signal<string | null>(null);

  industryFilter = signal('');
  assetFilter = signal('');
  onlyBuyZone = signal(false);
  selectedFY = signal('ALL');

  summary = signal<PortfolioSummaryResponse | null>(null);
  dematAccounts = signal<DematAccount[]>([]);
  purchases = signal<PurchaseLot[]>([]);
  sales = signal<SaleItem[]>([]);
  allocations = signal<SaleAllocationItem[]>([]);
  dividends = signal<DividendItem[]>([]);
  bankTxns = signal<BankTransactionItem[]>([]);

  tradeModalMode = signal<'buy' | 'sell' | null>(null);
  modalPrefillIsin = signal<string | null>(null);
  modalPrefillDematId = signal<string | null>(null);
  editTarget = signal<EditRecordTarget>(null);
  baselineImportOpen = signal(false);

  savingDemat = signal(false);
  dematForm: {
    nickname: string;
    brokerName: string;
    depository: 'CDSL' | 'NSDL';
    dpId: string;
    accountId: string;
    holderName: string;
    linkedBank: string;
  } = {
    nickname: '',
    brokerName: '',
    depository: 'CDSL',
    dpId: '',
    accountId: '',
    holderName: '',
    linkedBank: ''
  };

  nextRefreshMins = signal(20);
  private readonly REFRESH_INTERVAL_MS = 20 * 60 * 1000;
  private lastPollAt = Date.now();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private countdownTimer: ReturnType<typeof setInterval> | null = null;
  private visibilityListener = () => this.onVisibilityChange();

  // ---- Computed lists & columns ----

  assetTypes = computed(() => {
    const set = new Set<string>();
    for (const s of this.stocks()) {
      if (s.srtvEtf) set.add(s.srtvEtf);
    }
    return Array.from(set).sort();
  });

  filteredMasterStocks = computed(() => {
    const ind = this.industryFilter();
    const asset = this.assetFilter();
    const buyOnly = this.onlyBuyZone();
    return this.stocks().filter((s) => {
      if (ind && s.industryId !== ind) return false;
      if (asset && s.srtvEtf !== asset) return false;
      if (buyOnly && !s.inBuyZone) return false;
      return true;
    });
  });

  activeStockColumns = computed<GridColumn[]>(() => {
    const preset = this.stockPreset();
    const all: GridColumn[] = [
      { key: 'companyName', label: 'Company Name', type: 'link', linkUrlKey: 'url', sticky: true },
      { key: 'nseSymbol', label: 'NSE Symbol', type: 'text' },
      { key: 'bseSymbol', label: 'BSE Symbol', type: 'text' },
      { key: 'isin', label: 'ISIN', type: 'text' },
      { key: 'industryName', label: 'Industry', type: 'text' },
      { key: 'industryWeightage', label: 'Target Wt %', type: 'number' },
      { key: 'effectiveRate', label: 'Live Rate', type: 'currency' },
      { key: 'dayChangePct', label: 'Day Chg %', type: 'percent' },
      { key: 'lastClosing', label: 'Last Close', type: 'currency' },
      { key: 'buyPrice', label: 'Buy Price', type: 'currency' },
      { key: 'pctToBuyPrice', label: '% vs BuyPrice', type: 'percent' },
      { key: 'bohGreenZone', label: 'BOH Green Zone', type: 'badge' },
      { key: 'trendSignal', label: 'Trend', type: 'badge' },
      { key: 'investmentCap', label: 'Investment Cap', type: 'currency' },
      { key: 'pe', label: 'P/E', type: 'number' },
      { key: 'eps', label: 'EPS', type: 'number' },
      { key: 'capitalizationRaw', label: 'Market Cap', type: 'text' },
      { key: 'srtvEtf', label: 'SRTV/ETF', type: 'badge' },
      { key: 'week52High', label: '52W High', type: 'currency' },
      { key: 'pctFrom52wHigh', label: '% From 52W High', type: 'percent' },
      { key: 'week52Low', label: '52W Low', type: 'currency' },
      { key: 'pctAbove52wLow', label: '% Above 52W Low', type: 'percent' },
      { key: 'sma5', label: '5 SMA', type: 'currency' },
      { key: 'sma20', label: '20 SMA', type: 'currency' },
      { key: 'sma50', label: '50 SMA', type: 'currency' },
      { key: 'sma100', label: '100 SMA', type: 'currency' },
      { key: 'sma200', label: '200 SMA', type: 'currency' },
      { key: 'liveRate', label: 'NSE Live', type: 'currency' },
      { key: 'bseRate', label: 'BSE Rate', type: 'currency' },
      { key: 'week52HighDate', label: '52W High Date', type: 'date' },
      { key: 'week52LowDate', label: '52W Low Date', type: 'date' },
      { key: 'maxRateDate', label: 'Max Rate Date', type: 'date' },
      { key: 'minRateDate', label: 'Min Rate Date', type: 'date' },
      { key: 'industryId', label: 'Industry ID', type: 'text' },
      { key: 'symbolToQuery', label: 'Query Symbol', type: 'text' }
    ];

    if (preset === 'all') return all;

    const keepKeys: Record<Exclude<StockPreset, 'all'>, string[]> = {
      overview: [
        'companyName', 'nseSymbol', 'industryName', 'industryWeightage', 'effectiveRate',
        'dayChangePct', 'buyPrice', 'pctToBuyPrice', 'bohGreenZone', 'trendSignal',
        'pe', 'week52High', 'pctFrom52wHigh', 'investmentCap', 'srtvEtf'
      ],
      sma: [
        'companyName', 'nseSymbol', 'industryName', 'effectiveRate', 'dayChangePct',
        'sma5', 'sma20', 'sma50', 'sma100', 'sma200', 'trendSignal', 'buyPrice', 'bohGreenZone'
      ],
      fundamentals: [
        'companyName', 'isin', 'nseSymbol', 'bseSymbol', 'industryName', 'industryWeightage',
        'effectiveRate', 'capitalizationRaw', 'pe', 'eps', 'srtvEtf',
        'week52High', 'week52HighDate', 'week52Low', 'week52LowDate', 'maxRateDate', 'minRateDate'
      ]
    };

    const allowed = new Set(keepKeys[preset]);
    return all.map((c) => ({ ...c, hidden: !allowed.has(c.key) }));
  });

  holdingColumns = computed<GridColumn[]>(() => [
    { key: 'companyName', label: 'Company', type: 'text', sticky: true },
    { key: 'symbol', label: 'Symbol', type: 'text' },
    { key: 'dematNickname', label: 'Demat Account', type: 'text' },
    { key: 'industryName', label: 'Industry', type: 'text' },
    { key: 'quantity', label: 'Qty', type: 'number' },
    { key: 'avgBuyPrice', label: 'Avg Buy', type: 'currency' },
    { key: 'liveRate', label: 'Live Rate', type: 'currency' },
    { key: 'investedValue', label: 'Invested', type: 'currency' },
    { key: 'currentValue', label: 'Current Value', type: 'currency' },
    { key: 'unrealizedPnl', label: 'Unrealized P&L', type: 'pnl' },
    { key: 'unrealizedPnlPct', label: 'P&L %', type: 'percent' },
    { key: 'dayPnl', label: 'Today P&L', type: 'pnl' },
    { key: 'allocationPct', label: 'Port. Wt %', type: 'number' },
    { key: 'investmentCap', label: 'Inv. Cap', type: 'currency' },
    { key: 'capUsedPct', label: 'Cap Used %', type: 'number' },
    { key: 'remainingCap', label: 'Cap Left', type: 'currency' },
    { key: 'bohGreenZone', label: 'Green Zone', type: 'badge' }
  ]);

  sectorColumns: GridColumn[] = [
    { key: 'industryName', label: 'Industry', type: 'text', sticky: true },
    { key: 'stockCount', label: 'Stocks Held', type: 'number' },
    { key: 'investedValue', label: 'Invested', type: 'currency' },
    { key: 'currentValue', label: 'Current Value', type: 'currency' },
    { key: 'unrealizedPnl', label: 'Unrealized P&L', type: 'pnl' },
    { key: 'actualWeightagePct', label: 'Actual Wt %', type: 'number' },
    { key: 'targetWeightagePct', label: 'Target Wt %', type: 'number' },
    { key: 'variancePct', label: 'Variance %', type: 'percent' },
    { key: 'rebalanceDelta', label: 'Gap to Target (₹)', type: 'pnl' },
    { key: 'status', label: 'Status', type: 'badge' }
  ];

  purchaseColumns: GridColumn[] = [
    { key: 'tradeDate', label: 'Buy Date', type: 'date', sticky: true },
    { key: 'symbol', label: 'Symbol', type: 'text' },
    { key: 'companyName', label: 'Company', type: 'text' },
    { key: 'dematNickname', label: 'Demat Account', type: 'text' },
    { key: 'quantity', label: 'Buy Qty', type: 'number' },
    { key: 'remainingQty', label: 'Open Qty', type: 'number' },
    { key: 'rate', label: 'Buy Rate', type: 'currency' },
    { key: 'charges', label: 'Charges', type: 'currency' },
    { key: 'effectiveRate', label: 'Eff. Buy Rate', type: 'currency' },
    { key: 'totalCost', label: 'Total Cost', type: 'currency' },
    { key: 'status', label: 'FIFO Status', type: 'badge' },
    { key: 'orderRef', label: 'Order Ref', type: 'text' },
    { key: 'notes', label: 'Notes', type: 'text' }
  ];

  saleColumns: GridColumn[] = [
    { key: 'sellDate', label: 'Sell Date', type: 'date', sticky: true },
    { key: 'symbol', label: 'Symbol', type: 'text' },
    { key: 'companyName', label: 'Company', type: 'text' },
    { key: 'dematNickname', label: 'Demat Account', type: 'text' },
    { key: 'quantity', label: 'Sold Qty', type: 'number' },
    { key: 'sellRate', label: 'Sell Rate', type: 'currency' },
    { key: 'charges', label: 'Charges', type: 'currency' },
    { key: 'netProceeds', label: 'Net Proceeds', type: 'currency' },
    { key: 'realizedPnl', label: 'Realized P&L', type: 'pnl' },
    { key: 'financialYear', label: 'FY', type: 'text' },
    { key: 'notes', label: 'Notes', type: 'text' }
  ];

  allocationColumns: GridColumn[] = [
    { key: 'sellDate', label: 'Sell Date', type: 'date', sticky: true },
    { key: 'buyDate', label: 'Matched Buy Date', type: 'date' },
    { key: 'symbol', label: 'Symbol', type: 'text' },
    { key: 'dematNickname', label: 'Demat Account', type: 'text' },
    { key: 'allocatedQty', label: 'Qty Matched', type: 'number' },
    { key: 'effectiveBuyRate', label: 'Eff. Buy Rate', type: 'currency' },
    { key: 'sellRate', label: 'Sell Rate', type: 'currency' },
    { key: 'holdingDays', label: 'Days Held', type: 'number' },
    { key: 'taxType', label: 'Tax Bucket', type: 'badge' },
    { key: 'realizedPnl', label: 'Realized P&L', type: 'pnl' },
    { key: 'financialYear', label: 'FY', type: 'text' }
  ];

  dividendColumns: GridColumn[] = [
    { key: 'creditDate', label: 'Credit Date', type: 'date', sticky: true },
    { key: 'symbol', label: 'Symbol', type: 'text' },
    { key: 'companyName', label: 'Company', type: 'text' },
    { key: 'isin', label: 'ISIN', type: 'text' },
    { key: 'dematNickname', label: 'Demat', type: 'text' },
    { key: 'quantity', label: 'Qty', type: 'number' },
    { key: 'dividendPerShare', label: 'Div / Share', type: 'currency' },
    { key: 'grossAmount', label: 'Gross', type: 'currency' },
    { key: 'tdsAmount', label: 'TDS', type: 'currency' },
    { key: 'netAmount', label: 'Net Received', type: 'currency' },
    { key: 'financialYear', label: 'FY', type: 'text' },
    { key: 'remarks', label: 'Remarks', type: 'text' }
  ];

  bankColumns: GridColumn[] = [
    { key: 'txnDate', label: 'Txn Date', type: 'date', sticky: true },
    { key: 'bankName', label: 'Bank', type: 'text' },
    { key: 'narration', label: 'Narration', type: 'text' },
    { key: 'referenceNo', label: 'Ref / UTR', type: 'text' },
    { key: 'debit', label: 'Debit (₹)', type: 'currency' },
    { key: 'credit', label: 'Credit (₹)', type: 'currency' },
    { key: 'closingBalance', label: 'Balance (₹)', type: 'currency' },
    { key: 'category', label: 'Category', type: 'badge' },
    { key: 'financialYear', label: 'FY', type: 'text' }
  ];

  dematColumns: GridColumn[] = [
    { key: 'nickname', label: 'Nickname', type: 'text', sticky: true },
    { key: 'brokerName', label: 'Broker', type: 'text' },
    { key: 'depository', label: 'Depository', type: 'badge' },
    { key: 'dpId', label: 'DP ID', type: 'text' },
    { key: 'accountIdMasked', label: 'Account / BO ID', type: 'text' },
    { key: 'holderName', label: 'Holder', type: 'text' },
    { key: 'linkedBank', label: 'Linked Bank', type: 'text' },
    { key: 'isActive', label: 'Active', type: 'text' }
  ];

  // ---- Row Actions ----
  stockRowActions: GridAction[] = [{ id: 'buy', label: '+ Buy', tone: 'success' }];
  holdingRowActions: GridAction[] = [
    { id: 'buy', label: '+ Buy', tone: 'primary' },
    { id: 'sell', label: 'Sell FIFO', tone: 'danger' }
  ];
  purchaseRowActions: GridAction[] = [
    { id: 'edit', label: 'Edit', tone: 'primary' },
    { id: 'delete', label: 'Delete', tone: 'danger' }
  ];
  saleRowActions: GridAction[] = [
    { id: 'edit', label: 'Edit', tone: 'primary' },
    { id: 'reverse', label: 'Reverse FIFO', tone: 'danger' }
  ];
  deleteOnlyAction: GridAction[] = [
    { id: 'edit', label: 'Edit', tone: 'primary' },
    { id: 'delete', label: 'Delete', tone: 'danger' }
  ];
  bankRowActions: GridAction[] = [
    { id: 'edit', label: 'Edit', tone: 'primary' },
    { id: 'tag_deposit', label: 'Broker In', tone: 'neutral' },
    { id: 'tag_withdrawal', label: 'Broker Out', tone: 'neutral' },
    { id: 'delete', label: 'Delete', tone: 'danger' }
  ];
  dematRowActions: GridAction[] = [
    { id: 'edit', label: 'Edit', tone: 'primary' },
    { id: 'toggle', label: 'Toggle Active', tone: 'neutral' },
    { id: 'delete', label: 'Delete', tone: 'danger' }
  ];

  // ---- CSV Mapper Specs ----
  dividendCsvFields: CsvFieldSpec[] = [
    { key: 'creditDate', label: 'Credit / Ex Date', required: true, aliases: ['creditdate', 'date', 'exdate', 'payoutdate', 'paymentdate'] },
    { key: 'symbol', label: 'Stock Symbol', required: false, aliases: ['symbol', 'nsesymbol', 'scrip', 'ticker', 'stock'] },
    { key: 'companyName', label: 'Company Name', required: true, aliases: ['companyname', 'company', 'stockname', 'securityname', 'name', 'symbol'] },
    { key: 'isin', label: 'ISIN', required: false, aliases: ['isin', 'isincode'] },
    { key: 'quantity', label: 'Quantity Held', required: false, aliases: ['quantity', 'qty', 'shares'] },
    { key: 'dividendPerShare', label: 'Dividend / Share', required: false, aliases: ['dividendpershare', 'dps', 'rate', 'perunit'] },
    { key: 'grossAmount', label: 'Gross Amount', required: false, aliases: ['grossamount', 'gross', 'dividendamount', 'amount'] },
    { key: 'tdsAmount', label: 'TDS Deducted', required: false, aliases: ['tdsamount', 'tds', 'taxdeducted', 'tax'] },
    { key: 'netAmount', label: 'Net Amount Received', required: true, aliases: ['netamount', 'net', 'netdividend', 'netcredit', 'amount', 'grossamount'] },
    { key: 'remarks', label: 'Remarks', required: false, aliases: ['remarks', 'notes', 'description', 'type'] }
  ];

  bankCsvFields: CsvFieldSpec[] = [
    { key: 'txnDate', label: 'Transaction Date', required: true, aliases: ['txndate', 'transactiondate', 'date', 'valuedate', 'postingdate'] },
    { key: 'narration', label: 'Narration / Description', required: true, aliases: ['narration', 'description', 'particulars', 'details', 'remarks'] },
    { key: 'referenceNo', label: 'Reference / UTR No', required: false, aliases: ['referenceno', 'refno', 'utr', 'chqrefno', 'chequeno', 'transactionid'] },
    { key: 'debit', label: 'Debit / Withdrawal', required: false, aliases: ['debit', 'withdrawal', 'withdrawalamt', 'dr', 'debitamount'] },
    { key: 'credit', label: 'Credit / Deposit', required: false, aliases: ['credit', 'deposit', 'depositamt', 'cr', 'creditamount'] },
    { key: 'closingBalance', label: 'Closing Balance', required: false, aliases: ['closingbalance', 'balance', 'runningbalance'] },
    { key: 'category', label: 'Category (optional)', required: false, aliases: ['category', 'type', 'tag'] }
  ];

  sampleDividendCsv = [
    'CreditDate,ISIN,Symbol,CompanyName,Quantity,DividendPerShare,GrossAmount,TDS,NetAmount,Remarks',
    '2026-07-18,INE467B01029,TCS,Tata Consultancy Services,25,28,700,70,630,Final Dividend FY26',
    '2026-08-12,INE040A01034,HDFCBANK,HDFC Bank Ltd,40,19.5,780,78,702,Annual Dividend'
  ].join('\r\n');

  sampleBankCsv = [
    'TxnDate,Narration,ReferenceNo,Debit,Credit,ClosingBalance,Category',
    '2026-07-05,UPI/DHAN BROKING/FUND ADD,UTR418723991,50000,0,185000,BROKER_DEPOSIT',
    '2026-07-18,ACH CR-DIV TCS LTD,DIV9928172,0,630,185630,DIVIDEND_CREDIT',
    '2026-08-01,NEFT/DHAN PAYOUT,UTR421009812,0,15000,200630,BROKER_WITHDRAWAL'
  ].join('\r\n');

  handleDividendImport = async (
    rows: Record<string, unknown>[],
    meta: { defaultDematAccountId: string | null }
  ) => this.portfolio.importDividends(rows, meta.defaultDematAccountId);

  handleBankImport = async (
    rows: Record<string, unknown>[],
    meta: { defaultDematAccountId: string | null; defaultBankName: string; defaultAccountLast4: string }
  ) => this.portfolio.importBankTransactions(rows, meta);

  async ngOnInit(): Promise<void> {
    if (this.route.snapshot.data?.['view'] === 'analytics') {
      this.dashboardMode.set('analytics');
    }
    await this.loadEverything();

    // Auto-refresh Google Sheet data every 20 minutes while tab is active
    this.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        this.silentRefreshSheet();
      }
    }, this.REFRESH_INTERVAL_MS);

    this.countdownTimer = setInterval(() => {
      const elapsed = Date.now() - this.lastPollAt;
      const minsLeft = Math.max(1, Math.ceil((this.REFRESH_INTERVAL_MS - elapsed) / 60000));
      this.nextRefreshMins.set(minsLeft);
    }, 30000);

    document.addEventListener('visibilitychange', this.visibilityListener);
  }

  ngOnDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.countdownTimer) clearInterval(this.countdownTimer);
    document.removeEventListener('visibilitychange', this.visibilityListener);
  }

  private onVisibilityChange(): void {
    if (document.visibilityState === 'visible' && Date.now() - this.lastPollAt >= this.REFRESH_INTERVAL_MS) {
      this.silentRefreshSheet();
    }
  }

  private async silentRefreshSheet(): Promise<void> {
    try {
      const res = await this.portfolio.getStocks();
      this.applyStocksResponse(res);
      const sum = await this.portfolio.getPortfolioSummary(this.selectedFY());
      this.summary.set(sum);
    } catch {
      // Keep existing screen intact if background poll fails transiently
    }
  }

  private applyStocksResponse(res: { stocks: StockItem[]; industries: IndustryItem[]; syncedAt: string | null; status: string; message: string | null }): void {
    this.stocks.set(res.stocks || []);
    this.industries.set(res.industries || []);
    this.syncedAt.set(res.syncedAt);
    this.lastPollAt = Date.now();
    this.nextRefreshMins.set(20);
    if (res.status === 'unconfigured' || res.status === 'error' || res.status === 'warning') {
      this.bannerMessage.set(res.message || 'Google Sheet sync warning.');
    } else {
      this.bannerMessage.set(null);
    }
  }

  async loadEverything(): Promise<void> {
    try {
      const [stockRes, sumRes, demats, purch, saleData, divs, banks] = await Promise.all([
        this.portfolio.getStocks(),
        this.portfolio.getPortfolioSummary(this.selectedFY()),
        this.portfolio.listDematAccounts(),
        this.portfolio.listPurchases(),
        this.portfolio.listSales(),
        this.portfolio.listDividends(),
        this.portfolio.listBankTransactions()
      ]);
      this.applyStocksResponse(stockRes);
      this.summary.set(sumRes);
      this.dematAccounts.set(demats);
      this.purchases.set(purch);
      this.sales.set(saleData.sales);
      this.allocations.set(saleData.allocations);
      this.dividends.set(divs);
      this.bankTxns.set(banks);
    } catch (err: any) {
      if (err?.status === 401) {
        this.logout();
        return;
      }
      this.bannerMessage.set(err?.error?.error || 'Could not load portfolio data from server.');
    }
  }

  async reloadAllUserData(notice?: string): Promise<void> {
    await this.loadEverything();
    if (notice) this.flashNotice(notice);
  }

  async refreshGoogleSheet(): Promise<void> {
    this.refreshing.set(true);
    try {
      const res = await this.portfolio.refreshStocks();
      this.applyStocksResponse(res);
      const sum = await this.portfolio.getPortfolioSummary(this.selectedFY());
      this.summary.set(sum);
      this.flashNotice(res.throttled ? (res.message || 'Recently refreshed.') : `Synced ${res.stocks.length} stocks and ${res.industries.length} industries from Google Sheet.`);
    } catch (err: any) {
      this.bannerMessage.set(err?.error?.error || 'Manual sheet refresh failed.');
    } finally {
      this.refreshing.set(false);
    }
  }

  async onFyChange(fy: string): Promise<void> {
    this.selectedFY.set(fy);
    const sum = await this.portfolio.getPortfolioSummary(fy);
    this.summary.set(sum);
  }

  openBuyModal(isin: string | null = null, dematId: string | null = null): void {
    this.modalPrefillIsin.set(isin);
    this.modalPrefillDematId.set(dematId);
    this.tradeModalMode.set('buy');
  }

  openSellModal(isin: string | null = null, dematId: string | null = null): void {
    this.modalPrefillIsin.set(isin);
    this.modalPrefillDematId.set(dematId);
    this.tradeModalMode.set('sell');
  }

  onStockRowAction(ev: { action: string; row: StockItem }): void {
    if (ev.action === 'buy') {
      this.openBuyModal(ev.row.isin);
    }
  }

  onHoldingRowAction(ev: { action: string; row: any }): void {
    if (ev.action === 'buy') {
      this.openBuyModal(ev.row.isin, ev.row.dematAccountId || null);
    } else if (ev.action === 'sell') {
      this.openSellModal(ev.row.isin, ev.row.dematAccountId || null);
    }
  }

  setDashboardMode(mode: 'operations' | 'analytics'): void {
    this.dashboardMode.set(mode);
    const targetPath = mode === 'analytics' ? '/analytics' : '/dashboard';
    if (this.router.url !== targetPath) {
      this.router.navigateByUrl(targetPath, { replaceUrl: true });
    }
  }

  async onPurchaseRowAction(ev: { action: string; row: PurchaseLot }): Promise<void> {
    if (ev.action === 'edit') {
      this.editTarget.set({ type: 'purchase', record: ev.row });
      return;
    }
    if (ev.action !== 'delete') return;
    if (!confirm(`Delete purchase lot for ${ev.row.symbol} (${ev.row.quantity} qty on ${ev.row.tradeDate})?`)) return;
    try {
      await this.portfolio.deletePurchase(ev.row.id);
      await this.reloadAllUserData('Purchase lot deleted.');
    } catch (err: any) {
      this.bannerMessage.set(err?.error?.error || 'Could not delete purchase.');
    }
  }

  async onSaleRowAction(ev: { action: string; row: SaleItem }): Promise<void> {
    if (ev.action === 'edit') {
      this.editTarget.set({ type: 'sale', record: ev.row });
      return;
    }
    if (ev.action !== 'reverse') return;
    if (!confirm(`Reverse FIFO sale of ${ev.row.quantity} ${ev.row.symbol} and restore open purchase lots?`)) return;
    try {
      await this.portfolio.reverseSale(ev.row.id);
      await this.reloadAllUserData('FIFO sale reversed and lots restored.');
    } catch (err: any) {
      this.bannerMessage.set(err?.error?.error || 'Could not reverse FIFO sale.');
    }
  }

  async onDividendRowAction(ev: { action: string; row: DividendItem }): Promise<void> {
    if (ev.action === 'edit') {
      this.editTarget.set({ type: 'dividend', record: ev.row });
      return;
    }
    if (ev.action !== 'delete') return;
    if (!confirm(`Delete dividend record for ${ev.row.companyName} (${ev.row.creditDate})?`)) return;
    await this.portfolio.deleteDividend(ev.row.id);
    await this.reloadAllUserData('Dividend deleted.');
  }

  async onBankRowAction(ev: { action: string; row: BankTransactionItem }): Promise<void> {
    if (ev.action === 'edit') {
      this.editTarget.set({ type: 'bank', record: ev.row });
      return;
    }
    if (ev.action === 'delete') {
      if (!confirm('Delete this bank transaction?')) return;
      await this.portfolio.deleteBankTransaction(ev.row.id);
      await this.reloadAllUserData('Bank transaction deleted.');
    } else if (ev.action === 'tag_deposit') {
      await this.portfolio.updateBankCategory(ev.row.id, 'BROKER_DEPOSIT');
      await this.reloadAllUserData('Marked as BROKER_DEPOSIT.');
    } else if (ev.action === 'tag_withdrawal') {
      await this.portfolio.updateBankCategory(ev.row.id, 'BROKER_WITHDRAWAL');
      await this.reloadAllUserData('Marked as BROKER_WITHDRAWAL.');
    }
  }

  async saveDemat(): Promise<void> {
    this.savingDemat.set(true);
    try {
      await this.portfolio.createDematAccount({
        nickname: this.dematForm.nickname.trim(),
        brokerName: this.dematForm.brokerName.trim(),
        depository: this.dematForm.depository,
        dpId: this.dematForm.dpId.trim(),
        accountId: this.dematForm.accountId.trim(),
        holderName: this.dematForm.holderName.trim(),
        linkedBank: this.dematForm.linkedBank.trim()
      });
      this.dematForm = {
        nickname: '',
        brokerName: '',
        depository: 'CDSL',
        dpId: '',
        accountId: '',
        holderName: '',
        linkedBank: ''
      };
      await this.reloadAllUserData('Demat account saved.');
    } catch (err: any) {
      this.bannerMessage.set(err?.error?.error || 'Could not save Demat account.');
    } finally {
      this.savingDemat.set(false);
    }
  }

  async onDematRowAction(ev: { action: string; row: DematAccount }): Promise<void> {
    if (ev.action === 'edit') {
      this.editTarget.set({ type: 'demat', record: ev.row });
      return;
    }
    try {
      if (ev.action === 'toggle') {
        await this.portfolio.toggleDematActive(ev.row.id, !ev.row.isActive);
        await this.reloadAllUserData('Demat account status updated.');
      } else if (ev.action === 'delete') {
        if (!confirm(`Delete Demat account "${ev.row.nickname}"?`)) return;
        await this.portfolio.deleteDematAccount(ev.row.id);
        await this.reloadAllUserData('Demat account deleted.');
      }
    } catch (err: any) {
      this.bannerMessage.set(err?.error?.error || 'Could not update Demat account.');
    }
  }

  logout(): void {
    this.auth.logout();
    this.router.navigateByUrl('/login');
  }

  private flashNotice(msg: string): void {
    this.actionNotice.set(msg);
    setTimeout(() => {
      if (this.actionNotice() === msg) this.actionNotice.set(null);
    }, 4500);
  }

  formatSyncTime(iso: string | null): string {
    if (!iso) return 'Never';
    try {
      return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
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
}
