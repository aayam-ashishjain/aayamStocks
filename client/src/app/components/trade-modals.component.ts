import { Component, EventEmitter, Input, OnChanges, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DematAccount, FifoPreviewPlan, HoldingItem, StockItem } from '../models/stock.models';
import { PortfolioService } from '../services/portfolio.service';

@Component({
  selector: 'app-trade-modals',
  standalone: true,
  imports: [FormsModule],
  template: `
    @if (mode) {
      <div class="modal-backdrop" (click)="close.emit()">
        <div class="modal-card" (click)="$event.stopPropagation()">
          <div class="modal-head">
            <h3>{{ mode === 'buy' ? 'Add New Stock Purchase' : 'Book Sale (FIFO Basis)' }}</h3>
            <button type="button" class="close-btn" (click)="close.emit()">×</button>
          </div>

          @if (error()) {
            <div class="inline-err">{{ error() }}</div>
          }

          @if (!activeDemats().length) {
            <div class="inline-err">
              Add at least one active Demat account first (go to the <strong>Demat Accounts</strong> tab).
            </div>
          }

          @if (mode === 'buy') {
            <form (ngSubmit)="submitBuy()" class="trade-form">
              <label>
                <span>Search &amp; Select Stock (by Name, Symbol, or ISIN)</span>
                <input
                  [(ngModel)]="stockQuery"
                  (ngModelChange)="onStockSearchChange($event)"
                  name="stockSearch"
                  placeholder="Type RELIANCE, TCS, INFY, or ISIN..." />
              </label>

              <label>
                <span>Stock</span>
                <select [(ngModel)]="buyIsin" (ngModelChange)="onBuyStockPicked($event)" name="buyIsin" required>
                  <option value="">— Choose stock —</option>
                  @for (s of filteredStocks(); track s.isin) {
                    <option [value]="s.isin">
                      {{ s.nseSymbol || s.bseSymbol || s.isin }} — {{ s.companyName }}
                      @if (s.effectiveRate !== null) { (₹{{ s.effectiveRate }}) }
                    </option>
                  }
                </select>
              </label>

              <div class="two-col">
                <label>
                  <span>Demat Account</span>
                  <select [(ngModel)]="dematAccountId" name="buyDemat" required>
                    <option value="">— Choose Demat —</option>
                    @for (d of activeDemats(); track d.id) {
                      <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }} · {{ d.accountLast4 }})</option>
                    }
                  </select>
                </label>

                <label>
                  <span>Purchase Date</span>
                  <input type="date" [(ngModel)]="tradeDate" name="buyDate" required />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Quantity</span>
                  <input type="number" step="0.0001" min="0.0001" [(ngModel)]="quantity" name="buyQty" required />
                </label>
                <label>
                  <span>Buy Rate (₹)</span>
                  <input type="number" step="0.01" min="0.01" [(ngModel)]="rate" name="buyRate" required />
                </label>
                <label>
                  <span>Brokerage + Taxes (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="charges" name="buyCharges" />
                </label>
              </div>

              <div class="two-col">
                <label>
                  <span>Order / Contract Ref (optional)</span>
                  <input [(ngModel)]="orderRef" name="buyRef" placeholder="e.g. CN-2026-019" />
                </label>
                <label>
                  <span>Notes (optional)</span>
                  <input [(ngModel)]="notes" name="buyNotes" placeholder="Reason or setup" />
                </label>
              </div>

              <div class="total-strip">
                <span>Total Purchase Outflow:</span>
                <strong>₹{{ totalBuyCost().toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</strong>
              </div>

              <div class="modal-actions">
                <button type="button" class="cancel-btn" (click)="close.emit()">Cancel</button>
                <button type="submit" class="primary-btn" [disabled]="saving() || !activeDemats().length">
                  {{ saving() ? 'Saving...' : 'Save Purchase' }}
                </button>
              </div>
            </form>
          } @else {
            <form (ngSubmit)="submitSell()" class="trade-form">
              <div class="two-col">
                <label>
                  <span>Demat Account</span>
                  <select [(ngModel)]="dematAccountId" (ngModelChange)="onSellSelectionChanged()" name="sellDemat" required>
                    <option value="">— Choose Demat —</option>
                    @for (d of dematAccounts; track d.id) {
                      <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
                    }
                  </select>
                </label>

                <label>
                  <span>Invested Stock in Selected Demat</span>
                  <select [(ngModel)]="sellIsin" (ngModelChange)="onSellStockPicked($event)" name="sellIsin" required>
                    <option value="">— Choose holding —</option>
                    @for (h of sellableHoldings(); track h.isin) {
                      <option [value]="h.isin">
                        {{ h.symbol }} — {{ h.companyName }} (Avail: {{ h.quantity }})
                      </option>
                    }
                  </select>
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Sell Date</span>
                  <input type="date" [(ngModel)]="tradeDate" name="sellDate" required />
                </label>
                <label>
                  <span>Sell Qty @if (availableSellQty() > 0) { (Max {{ availableSellQty() }}) }</span>
                  <input type="number" step="0.0001" min="0.0001" [max]="availableSellQty()" [(ngModel)]="quantity" name="sellQty" required />
                </label>
                <label>
                  <span>Sell Rate (₹)</span>
                  <input type="number" step="0.01" min="0.01" [(ngModel)]="rate" name="sellRate" required />
                </label>
              </div>

              <div class="two-col">
                <label>
                  <span>Brokerage + STT + Charges (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="charges" name="sellCharges" />
                </label>
                <label>
                  <span>Notes (optional)</span>
                  <input [(ngModel)]="notes" name="sellNotes" placeholder="Partial profit booking" />
                </label>
              </div>

              <div class="fifo-bar">
                <button type="button" class="preview-btn" [disabled]="previewing()" (click)="loadFifoPreview()">
                  {{ previewing() ? 'Calculating FIFO...' : 'Preview FIFO Lot Matching' }}
                </button>
              </div>

              @if (fifoPreview(); as plan) {
                <div class="fifo-preview">
                  <div class="fifo-head">
                    <strong>FIFO Allocation Breakdown</strong>
                    <span [class.pos]="plan.totalRealizedPnl >= 0" [class.neg]="plan.totalRealizedPnl < 0">
                      Net Realized P&amp;L: {{ plan.totalRealizedPnl >= 0 ? '+' : '-' }}₹{{ absVal(plan.totalRealizedPnl).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}
                    </span>
                  </div>
                  <table class="mini-table">
                    <thead>
                      <tr>
                        <th>Buy Date</th>
                        <th>Qty Used</th>
                        <th>Eff. Buy</th>
                        <th>Sell Rate</th>
                        <th>Days</th>
                        <th>Tax</th>
                        <th>P&amp;L (₹)</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (a of plan.allocations; track a.purchaseId) {
                        <tr>
                          <td>{{ a.buyDate }}</td>
                          <td>{{ a.allocatedQty }}</td>
                          <td>₹{{ a.effectiveBuyRate }}</td>
                          <td>₹{{ a.sellRate }}</td>
                          <td>{{ a.holdingDays }}</td>
                          <td><strong>{{ a.taxType }}</strong></td>
                          <td [class.pos]="a.realizedPnl >= 0" [class.neg]="a.realizedPnl < 0">
                            {{ a.realizedPnl >= 0 ? '+' : '' }}{{ a.realizedPnl }}
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }

              <div class="modal-actions">
                <button type="button" class="cancel-btn" (click)="close.emit()">Cancel</button>
                <button type="submit" class="sell-btn" [disabled]="saving() || !sellableHoldings().length">
                  {{ saving() ? 'Booking FIFO Sale...' : 'Confirm FIFO Sale' }}
                </button>
              </div>
            </form>
          }
        </div>
      </div>
    }
  `,
  styles: [`
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.55);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      z-index: 1000;
    }
    .modal-card {
      width: 100%;
      max-width: 660px;
      max-height: 92vh;
      overflow-y: auto;
      background: #ffffff;
      border-radius: 14px;
      padding: 1.35rem;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.25);
    }
    .modal-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 1rem;
    }
    .modal-head h3 { margin: 0; font-size: 1.15rem; }
    .close-btn {
      background: none;
      border: none;
      font-size: 1.5rem;
      color: #64748b;
      line-height: 1;
    }
    .inline-err {
      background: #fee2e2;
      color: #991b1b;
      padding: 0.6rem 0.85rem;
      border-radius: 8px;
      font-size: 0.84rem;
      font-weight: 600;
      margin-bottom: 0.85rem;
    }
    .trade-form { display: flex; flex-direction: column; gap: 0.8rem; }
    .trade-form label {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      font-size: 0.8rem;
      font-weight: 700;
      color: #334155;
    }
    .trade-form input, .trade-form select {
      padding: 0.56rem 0.7rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.88rem;
      background: #ffffff;
    }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 0.65rem; }
    .three-col { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.65rem; }
    @media (max-width: 600px) {
      .two-col, .three-col { grid-template-columns: 1fr; }
    }
    .total-strip {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.7rem 0.9rem;
      border-radius: 9px;
      background: #f0f9ff;
      border: 1px solid #bae6fd;
      font-size: 0.9rem;
    }
    .fifo-bar { display: flex; justify-content: flex-start; }
    .preview-btn {
      background: #f8fafc;
      border: 1px solid #0284c7;
      color: #0369a1;
      border-radius: 7px;
      padding: 0.45rem 0.85rem;
      font-size: 0.82rem;
      font-weight: 700;
    }
    .fifo-preview {
      border: 1px solid #cbd5e1;
      border-radius: 9px;
      padding: 0.75rem;
      background: #f8fafc;
    }
    .fifo-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.5rem;
      font-size: 0.84rem;
    }
    .mini-table { width: 100%; border-collapse: collapse; font-size: 0.78rem; }
    .mini-table th, .mini-table td {
      padding: 0.35rem 0.4rem;
      border-bottom: 1px solid #e2e8f0;
      text-align: right;
    }
    .mini-table th:first-child, .mini-table td:first-child { text-align: left; }
    .pos { color: #047857; font-weight: 700; }
    .neg { color: #b91c1c; font-weight: 700; }
    .modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 0.55rem;
      margin-top: 0.4rem;
    }
    .cancel-btn {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 0.55rem 1rem;
      font-weight: 600;
    }
    .primary-btn {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.55rem 1.15rem;
      font-weight: 700;
    }
    .sell-btn {
      background: #dc2626;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.55rem 1.15rem;
      font-weight: 700;
    }
    .primary-btn:disabled, .sell-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  `]
})
export class TradeModalsComponent implements OnChanges {
  private portfolio = inject(PortfolioService);

  @Input() mode: 'buy' | 'sell' | null = null;
  @Input() stocks: StockItem[] = [];
  @Input() dematAccounts: DematAccount[] = [];
  @Input() holdingsByDemat: HoldingItem[] = [];
  @Input() prefillIsin: string | null = null;
  @Input() prefillDematId: string | null = null;

  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();

  stockQuery = '';
  buyIsin = '';
  sellIsin = '';
  dematAccountId = '';
  tradeDate = new Date().toISOString().slice(0, 10);
  quantity = 1;
  rate = 0;
  charges = 0;
  orderRef = '';
  notes = '';

  saving = signal(false);
  previewing = signal(false);
  error = signal<string | null>(null);
  fifoPreview = signal<FifoPreviewPlan | null>(null);

  ngOnChanges(): void {
    if (!this.mode) return;
    this.error.set(null);
    this.fifoPreview.set(null);
    this.tradeDate = new Date().toISOString().slice(0, 10);
    this.charges = 0;
    this.orderRef = '';
    this.notes = '';

    if (this.mode === 'buy') {
      this.stockQuery = '';
      this.dematAccountId = this.prefillDematId || this.activeDemats()[0]?.id || '';
      this.buyIsin = this.prefillIsin || '';
      this.quantity = 1;
      if (this.buyIsin) {
        const s = this.stocks.find((x) => x.isin === this.buyIsin);
        this.rate = s?.effectiveRate ?? 0;
      } else {
        this.rate = 0;
      }
    } else {
      const targetHolding =
        this.holdingsByDemat.find(
          (h) =>
            (!this.prefillIsin || h.isin === this.prefillIsin) &&
            (!this.prefillDematId || h.dematAccountId === this.prefillDematId)
        ) || this.holdingsByDemat[0];

      this.dematAccountId = this.prefillDematId || targetHolding?.dematAccountId || '';
      this.sellIsin = this.prefillIsin || targetHolding?.isin || '';
      this.quantity = targetHolding?.quantity || 1;
      this.rate = targetHolding?.liveRate || 0;
    }
  }

  activeDemats(): DematAccount[] {
    return this.dematAccounts.filter((d) => d.isActive);
  }

  filteredStocks(): StockItem[] {
    const q = this.stockQuery.trim().toLowerCase();
    if (!q) return this.stocks.slice(0, 200);
    return this.stocks
      .filter(
        (s) =>
          s.companyName.toLowerCase().includes(q) ||
          s.nseSymbol.toLowerCase().includes(q) ||
          s.bseSymbol.toLowerCase().includes(q) ||
          s.isin.toLowerCase().includes(q)
      )
      .slice(0, 100);
  }

  sellableHoldings(): HoldingItem[] {
    if (!this.dematAccountId) return [];
    return this.holdingsByDemat.filter((h) => h.dematAccountId === this.dematAccountId && h.quantity > 0);
  }

  availableSellQty(): number {
    const h = this.sellableHoldings().find((x) => x.isin === this.sellIsin);
    return h ? h.quantity : 0;
  }

  totalBuyCost(): number {
    return (Number(this.quantity) || 0) * (Number(this.rate) || 0) + (Number(this.charges) || 0);
  }

  absVal(n: number): number {
    return Math.abs(n);
  }

  onStockSearchChange(val: string): void {
    const matches = this.filteredStocks();
    if (matches.length === 1) {
      this.buyIsin = matches[0].isin;
      this.rate = matches[0].effectiveRate ?? this.rate;
    }
  }

  onBuyStockPicked(isin: string): void {
    const s = this.stocks.find((x) => x.isin === isin);
    if (s && s.effectiveRate !== null) {
      this.rate = s.effectiveRate;
    }
  }

  onSellSelectionChanged(): void {
    this.fifoPreview.set(null);
    const list = this.sellableHoldings();
    if (!list.some((h) => h.isin === this.sellIsin)) {
      this.sellIsin = list[0]?.isin || '';
      this.quantity = list[0]?.quantity || 1;
      this.rate = list[0]?.liveRate || 0;
    }
  }

  onSellStockPicked(isin: string): void {
    this.fifoPreview.set(null);
    const h = this.sellableHoldings().find((x) => x.isin === isin);
    if (h) {
      this.quantity = h.quantity;
      this.rate = h.liveRate;
    }
  }

  async loadFifoPreview(): Promise<void> {
    this.error.set(null);
    this.previewing.set(true);
    try {
      const plan = await this.portfolio.previewFifoSale({
        dematAccountId: this.dematAccountId,
        isin: this.sellIsin,
        sellDate: this.tradeDate,
        quantity: Number(this.quantity),
        sellRate: Number(this.rate),
        charges: Number(this.charges || 0)
      });
      this.fifoPreview.set(plan);
    } catch (err: any) {
      this.fifoPreview.set(null);
      this.error.set(err?.error?.error || 'Could not preview FIFO allocation.');
    } finally {
      this.previewing.set(false);
    }
  }

  async submitBuy(): Promise<void> {
    this.error.set(null);
    const stock = this.stocks.find((s) => s.isin === this.buyIsin);
    if (!stock) {
      this.error.set('Select a valid stock from the dropdown.');
      return;
    }
    this.saving.set(true);
    try {
      await this.portfolio.addPurchase({
        dematAccountId: this.dematAccountId,
        isin: stock.isin,
        symbol: stock.nseSymbol || stock.bseSymbol || stock.isin,
        companyName: stock.companyName,
        tradeDate: this.tradeDate,
        quantity: Number(this.quantity),
        rate: Number(this.rate),
        charges: Number(this.charges || 0),
        tradeType: 'DELIVERY',
        orderRef: this.orderRef.trim() || undefined,
        notes: this.notes.trim() || undefined
      });
      this.saved.emit();
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not save purchase.');
    } finally {
      this.saving.set(false);
    }
  }

  async submitSell(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.portfolio.bookFifoSale({
        dematAccountId: this.dematAccountId,
        isin: this.sellIsin,
        sellDate: this.tradeDate,
        quantity: Number(this.quantity),
        sellRate: Number(this.rate),
        charges: Number(this.charges || 0),
        notes: this.notes.trim() || undefined
      });
      this.saved.emit();
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not book FIFO sale.');
    } finally {
      this.saving.set(false);
    }
  }
}
