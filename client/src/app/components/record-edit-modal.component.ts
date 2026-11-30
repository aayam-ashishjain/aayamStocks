import { Component, EventEmitter, Input, OnChanges, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  BankTransactionItem,
  DematAccount,
  DividendItem,
  FifoPreviewPlan,
  PurchaseLot,
  SaleItem,
  StockItem
} from '../models/stock.models';
import { PortfolioService } from '../services/portfolio.service';

export type EditRecordTarget =
  | { type: 'purchase'; record: PurchaseLot }
  | { type: 'sale'; record: SaleItem }
  | { type: 'dividend'; record: DividendItem }
  | { type: 'bank'; record: BankTransactionItem }
  | { type: 'demat'; record: DematAccount }
  | null;

@Component({
  selector: 'app-record-edit-modal',
  standalone: true,
  imports: [FormsModule],
  template: `
    @if (target) {
      <div class="modal-backdrop" (click)="close.emit()">
        <div class="modal-card" (click)="$event.stopPropagation()">
          <div class="modal-head">
            <h3>{{ modalTitle() }}</h3>
            <button type="button" class="close-btn" (click)="close.emit()">×</button>
          </div>

          @if (error()) {
            <div class="inline-err">{{ error() }}</div>
          }

          <!-- EDIT PURCHASE -->
          @if (target.type === 'purchase') {
            <form (ngSubmit)="savePurchase()" class="edit-form">
              @if (purchaseSoldQty > 0) {
                <div class="inline-info">
                  {{ purchaseSoldQty }} share(s) from this lot are already matched by FIFO sales. Stock and Demat are locked, and Quantity must be at least {{ purchaseSoldQty }}. Saving rate, charges, or buy date automatically recalculates linked realized P&amp;L and STCG/LTCG tax buckets.
                </div>
              }

              <div class="two-col">
                <label>
                  <span>Demat Account</span>
                  <select [(ngModel)]="pForm.dematAccountId" name="epDemat" [disabled]="purchaseSoldQty > 0" required>
                    @for (d of dematAccounts; track d.id) {
                      <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
                    }
                  </select>
                </label>
                <label>
                  <span>Stock</span>
                  <select
                    [(ngModel)]="pForm.isin"
                    (ngModelChange)="onPurchaseStockPicked($event)"
                    name="epIsin"
                    [disabled]="purchaseSoldQty > 0"
                    required>
                    @if (!stockExistsInSheet(pForm.isin)) {
                      <option [value]="pForm.isin">{{ pForm.symbol }} — {{ pForm.companyName }}</option>
                    }
                    @for (s of stocks; track s.isin) {
                      <option [value]="s.isin">{{ s.nseSymbol || s.bseSymbol || s.isin }} — {{ s.companyName }}</option>
                    }
                  </select>
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Purchase Date</span>
                  <input type="date" [(ngModel)]="pForm.tradeDate" name="epDate" required />
                </label>
                <label>
                  <span>Quantity @if (purchaseSoldQty > 0) { (Min {{ purchaseSoldQty }}) }</span>
                  <input type="number" step="0.0001" [min]="purchaseSoldQty || 0.0001" [(ngModel)]="pForm.quantity" name="epQty" required />
                </label>
                <label>
                  <span>Buy Rate (₹)</span>
                  <input type="number" step="0.01" min="0.01" [(ngModel)]="pForm.rate" name="epRate" required />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Brokerage + Charges (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="pForm.charges" name="epCharges" />
                </label>
                <label>
                  <span>Trade Type</span>
                  <select [(ngModel)]="pForm.tradeType" name="epType">
                    <option value="DELIVERY">DELIVERY</option>
                    <option value="BASELINE">BASELINE</option>
                    <option value="BONUS">BONUS</option>
                    <option value="SPLIT">SPLIT</option>
                    <option value="INTRADAY">INTRADAY</option>
                  </select>
                </label>
                <label>
                  <span>Order Ref</span>
                  <input [(ngModel)]="pForm.orderRef" name="epRef" />
                </label>
              </div>

              <label>
                <span>Notes</span>
                <input [(ngModel)]="pForm.notes" name="epNotes" />
              </label>

              <div class="summary-strip">
                <span>Updated Total Cost:</span>
                <strong>₹{{ purchaseTotalCost().toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</strong>
              </div>

              <div class="modal-actions">
                <button type="button" class="cancel-btn" (click)="close.emit()">Cancel</button>
                <button type="submit" class="primary-btn" [disabled]="saving()">
                  {{ saving() ? 'Saving...' : 'Save Purchase Changes' }}
                </button>
              </div>
            </form>
          }

          <!-- EDIT FIFO SALE -->
          @if (target.type === 'sale') {
            <form (ngSubmit)="saveSale()" class="edit-form">
              <div class="inline-info">
                Editing a sale atomically releases its previous FIFO lot allocations and re-matches oldest open lots in Postgres inside one transaction.
              </div>

              <div class="two-col">
                <label>
                  <span>Demat Account</span>
                  <select [(ngModel)]="sForm.dematAccountId" (ngModelChange)="fifoPreview.set(null)" name="esDemat" required>
                    @for (d of dematAccounts; track d.id) {
                      <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
                    }
                  </select>
                </label>
                <label>
                  <span>Stock (ISIN)</span>
                  <input [value]="sForm.symbol + ' — ' + sForm.companyName + ' (' + sForm.isin + ')'" disabled />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Sell Date</span>
                  <input type="date" [(ngModel)]="sForm.sellDate" (ngModelChange)="fifoPreview.set(null)" name="esDate" required />
                </label>
                <label>
                  <span>Quantity</span>
                  <input type="number" step="0.0001" min="0.0001" [(ngModel)]="sForm.quantity" (ngModelChange)="fifoPreview.set(null)" name="esQty" required />
                </label>
                <label>
                  <span>Sell Rate (₹)</span>
                  <input type="number" step="0.01" min="0.01" [(ngModel)]="sForm.sellRate" (ngModelChange)="fifoPreview.set(null)" name="esRate" required />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Charges (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="sForm.charges" (ngModelChange)="fifoPreview.set(null)" name="esCharges" />
                </label>
                <label>
                  <span>Order Ref</span>
                  <input [(ngModel)]="sForm.orderRef" name="esRef" />
                </label>
                <label>
                  <span>Notes</span>
                  <input [(ngModel)]="sForm.notes" name="esNotes" />
                </label>
              </div>

              <div>
                <button type="button" class="preview-btn" [disabled]="previewing()" (click)="previewEditedSale()">
                  {{ previewing() ? 'Recalculating FIFO...' : 'Preview Re-matched FIFO Lots' }}
                </button>
              </div>

              @if (fifoPreview(); as plan) {
                <div class="fifo-preview">
                  <div class="fifo-head">
                    <strong>Re-matched FIFO Allocation (Available: {{ plan.availableQty }})</strong>
                    <span [class.pos]="plan.totalRealizedPnl >= 0" [class.neg]="plan.totalRealizedPnl < 0">
                      Net P&amp;L: {{ plan.totalRealizedPnl >= 0 ? '+' : '-' }}₹{{ absVal(plan.totalRealizedPnl).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}
                    </span>
                  </div>
                  <table class="mini-table">
                    <thead>
                      <tr>
                        <th>Buy Date</th>
                        <th>Qty</th>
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
                <button type="submit" class="primary-btn" [disabled]="saving()">
                  {{ saving() ? 'Updating FIFO Sale...' : 'Save Sale Changes' }}
                </button>
              </div>
            </form>
          }

          <!-- EDIT DIVIDEND -->
          @if (target.type === 'dividend') {
            <form (ngSubmit)="saveDividend()" class="edit-form">
              <div class="three-col">
                <label>
                  <span>Credit Date</span>
                  <input type="date" [(ngModel)]="dvForm.creditDate" name="edvDate" required />
                </label>
                <label>
                  <span>Symbol</span>
                  <input [(ngModel)]="dvForm.symbol" name="edvSym" required />
                </label>
                <label>
                  <span>ISIN</span>
                  <input [(ngModel)]="dvForm.isin" name="edvIsin" />
                </label>
              </div>

              <div class="two-col">
                <label>
                  <span>Company Name</span>
                  <input [(ngModel)]="dvForm.companyName" name="edvComp" required />
                </label>
                <label>
                  <span>Demat Account</span>
                  <select [(ngModel)]="dvForm.dematAccountId" name="edvDemat">
                    <option value="">Unassigned</option>
                    @for (d of dematAccounts; track d.id) {
                      <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
                    }
                  </select>
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Quantity Held</span>
                  <input type="number" step="0.0001" min="0" [(ngModel)]="dvForm.quantity" name="edvQty" />
                </label>
                <label>
                  <span>Dividend / Share (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="dvForm.dividendPerShare" name="edvDps" />
                </label>
                <label>
                  <span>Gross Amount (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="dvForm.grossAmount" (ngModelChange)="syncDividendNet()" name="edvGross" required />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>TDS Deducted (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="dvForm.tdsAmount" (ngModelChange)="syncDividendNet()" name="edvTds" />
                </label>
                <label>
                  <span>Net Received (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="dvForm.netAmount" name="edvNet" required />
                </label>
                <label>
                  <span>Remarks</span>
                  <input [(ngModel)]="dvForm.remarks" name="edvRem" />
                </label>
              </div>

              <div class="modal-actions">
                <button type="button" class="cancel-btn" (click)="close.emit()">Cancel</button>
                <button type="submit" class="primary-btn" [disabled]="saving()">
                  {{ saving() ? 'Saving...' : 'Save Dividend Changes' }}
                </button>
              </div>
            </form>
          }

          <!-- EDIT BANK STATEMENT RECORD -->
          @if (target.type === 'bank') {
            <form (ngSubmit)="saveBank()" class="edit-form">
              <div class="three-col">
                <label>
                  <span>Transaction Date</span>
                  <input type="date" [(ngModel)]="bForm.txnDate" name="ebDate" required />
                </label>
                <label>
                  <span>Value Date (optional)</span>
                  <input type="date" [(ngModel)]="bForm.valueDate" name="ebValDate" />
                </label>
                <label>
                  <span>Category</span>
                  <select [(ngModel)]="bForm.category" name="ebCat">
                    <option value="BROKER_DEPOSIT">BROKER_DEPOSIT</option>
                    <option value="BROKER_WITHDRAWAL">BROKER_WITHDRAWAL</option>
                    <option value="DIVIDEND_CREDIT">DIVIDEND_CREDIT</option>
                    <option value="CHARGES">CHARGES</option>
                    <option value="OTHER">OTHER</option>
                  </select>
                </label>
              </div>

              <label>
                <span>Narration / Description</span>
                <input [(ngModel)]="bForm.narration" name="ebNarr" required />
              </label>

              <div class="three-col">
                <label>
                  <span>Bank Name</span>
                  <input [(ngModel)]="bForm.bankName" name="ebBank" />
                </label>
                <label>
                  <span>Account Last 4</span>
                  <input [(ngModel)]="bForm.accountLast4" maxlength="4" name="ebLast4" />
                </label>
                <label>
                  <span>Ref / UTR No</span>
                  <input [(ngModel)]="bForm.referenceNo" name="ebRef" />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Debit (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="bForm.debit" name="ebDebit" />
                </label>
                <label>
                  <span>Credit (₹)</span>
                  <input type="number" step="0.01" min="0" [(ngModel)]="bForm.credit" name="ebCredit" />
                </label>
                <label>
                  <span>Closing Balance (₹)</span>
                  <input type="number" step="0.01" [(ngModel)]="bForm.closingBalance" name="ebBal" />
                </label>
              </div>

              <label>
                <span>Linked Demat Account (optional)</span>
                <select [(ngModel)]="bForm.dematAccountId" name="ebDemat">
                  <option value="">None</option>
                  @for (d of dematAccounts; track d.id) {
                    <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
                  }
                </select>
              </label>

              <div class="modal-actions">
                <button type="button" class="cancel-btn" (click)="close.emit()">Cancel</button>
                <button type="submit" class="primary-btn" [disabled]="saving()">
                  {{ saving() ? 'Saving...' : 'Save Bank Transaction' }}
                </button>
              </div>
            </form>
          }

          <!-- EDIT DEMAT ACCOUNT -->
          @if (target.type === 'demat') {
            <form (ngSubmit)="saveDemat()" class="edit-form">
              <div class="two-col">
                <label>
                  <span>Account Nickname *</span>
                  <input [(ngModel)]="dmForm.nickname" name="edmNick" required />
                </label>
                <label>
                  <span>Broker Name *</span>
                  <input [(ngModel)]="dmForm.brokerName" name="edmBroker" required />
                </label>
              </div>

              <div class="three-col">
                <label>
                  <span>Depository</span>
                  <select [(ngModel)]="dmForm.depository" name="edmDep">
                    <option value="CDSL">CDSL</option>
                    <option value="NSDL">NSDL</option>
                  </select>
                </label>
                <label>
                  <span>DP ID</span>
                  <input [(ngModel)]="dmForm.dpId" name="edmDp" />
                </label>
                <label>
                  <span>Status</span>
                  <select [(ngModel)]="dmForm.isActive" name="edmActive">
                    <option [ngValue]="true">Active</option>
                    <option [ngValue]="false">Inactive / Archived</option>
                  </select>
                </label>
              </div>

              <label>
                <span>New Account / BO ID (leave blank to keep {{ target.record.accountIdMasked }})</span>
                <input [(ngModel)]="dmForm.accountId" name="edmAcc" placeholder="Leave blank to keep existing BO ID" />
              </label>

              <div class="two-col">
                <label>
                  <span>Account Holder Tag</span>
                  <input [(ngModel)]="dmForm.holderName" name="edmHolder" />
                </label>
                <label>
                  <span>Linked Bank</span>
                  <input [(ngModel)]="dmForm.linkedBank" name="edmBank" />
                </label>
              </div>

              <div class="modal-actions">
                <button type="button" class="cancel-btn" (click)="close.emit()">Cancel</button>
                <button type="submit" class="primary-btn" [disabled]="saving()">
                  {{ saving() ? 'Saving...' : 'Save Demat Account' }}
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
      background: rgba(15, 23, 42, 0.58);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      z-index: 1100;
    }
    .modal-card {
      width: 100%;
      max-width: 680px;
      max-height: 92vh;
      overflow-y: auto;
      background: #ffffff;
      border-radius: 14px;
      padding: 1.35rem;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
    }
    .modal-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.9rem;
    }
    .modal-head h3 { margin: 0; font-size: 1.12rem; color: #0f172a; }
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
    .inline-info {
      background: #f0f9ff;
      color: #0369a1;
      border: 1px solid #bae6fd;
      padding: 0.58rem 0.8rem;
      border-radius: 8px;
      font-size: 0.8rem;
      line-height: 1.4;
      font-weight: 600;
    }
    .edit-form { display: flex; flex-direction: column; gap: 0.78rem; }
    .edit-form label {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      font-size: 0.79rem;
      font-weight: 700;
      color: #334155;
    }
    .edit-form input, .edit-form select {
      padding: 0.54rem 0.68rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.87rem;
      background: #ffffff;
    }
    .edit-form input:disabled, .edit-form select:disabled {
      background: #f1f5f9;
      color: #64748b;
    }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 0.65rem; }
    .three-col { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.65rem; }
    @media (max-width: 620px) {
      .two-col, .three-col { grid-template-columns: 1fr; }
    }
    .summary-strip {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.65rem 0.85rem;
      border-radius: 9px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      font-size: 0.88rem;
    }
    .preview-btn {
      background: #f8fafc;
      border: 1px solid #0284c7;
      color: #0369a1;
      border-radius: 7px;
      padding: 0.44rem 0.85rem;
      font-size: 0.82rem;
      font-weight: 700;
    }
    .fifo-preview {
      border: 1px solid #cbd5e1;
      border-radius: 9px;
      padding: 0.72rem;
      background: #f8fafc;
    }
    .fifo-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.45rem;
      font-size: 0.82rem;
    }
    .mini-table { width: 100%; border-collapse: collapse; font-size: 0.77rem; }
    .mini-table th, .mini-table td {
      padding: 0.34rem 0.4rem;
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
      margin-top: 0.35rem;
    }
    .cancel-btn {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 0.52rem 1rem;
      font-weight: 600;
    }
    .primary-btn {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.52rem 1.15rem;
      font-weight: 700;
    }
    .primary-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  `]
})
export class RecordEditModalComponent implements OnChanges {
  private portfolio = inject(PortfolioService);

  @Input() target: EditRecordTarget = null;
  @Input() stocks: StockItem[] = [];
  @Input() dematAccounts: DematAccount[] = [];

  @Output() close = new EventEmitter<void>();
  @Output() saved = new EventEmitter<string>();

  saving = signal(false);
  previewing = signal(false);
  error = signal<string | null>(null);
  fifoPreview = signal<FifoPreviewPlan | null>(null);

  purchaseSoldQty = 0;

  pForm = {
    id: '',
    dematAccountId: '',
    isin: '',
    symbol: '',
    companyName: '',
    tradeDate: '',
    quantity: 1,
    rate: 0,
    charges: 0,
    tradeType: 'DELIVERY',
    orderRef: '',
    notes: ''
  };

  sForm = {
    id: '',
    dematAccountId: '',
    isin: '',
    symbol: '',
    companyName: '',
    sellDate: '',
    quantity: 1,
    sellRate: 0,
    charges: 0,
    orderRef: '',
    notes: ''
  };

  dvForm = {
    id: '',
    dematAccountId: '',
    creditDate: '',
    isin: '',
    symbol: '',
    companyName: '',
    quantity: 0,
    dividendPerShare: 0,
    grossAmount: 0,
    tdsAmount: 0,
    netAmount: 0,
    remarks: ''
  };

  bForm: {
    id: string;
    dematAccountId: string;
    txnDate: string;
    valueDate: string;
    bankName: string;
    accountLast4: string;
    narration: string;
    referenceNo: string;
    debit: number;
    credit: number;
    closingBalance: number | null;
    category: string;
  } = {
    id: '',
    dematAccountId: '',
    txnDate: '',
    valueDate: '',
    bankName: '',
    accountLast4: '',
    narration: '',
    referenceNo: '',
    debit: 0,
    credit: 0,
    closingBalance: null,
    category: 'OTHER'
  };

  dmForm: {
    id: string;
    nickname: string;
    brokerName: string;
    depository: 'CDSL' | 'NSDL';
    dpId: string;
    accountId: string;
    holderName: string;
    linkedBank: string;
    isActive: boolean;
  } = {
    id: '',
    nickname: '',
    brokerName: '',
    depository: 'CDSL',
    dpId: '',
    accountId: '',
    holderName: '',
    linkedBank: '',
    isActive: true
  };

  ngOnChanges(): void {
    this.error.set(null);
    this.fifoPreview.set(null);
    if (!this.target) return;

    if (this.target.type === 'purchase') {
      const r = this.target.record;
      this.purchaseSoldQty = Math.max(0, Number(r.soldQty || 0));
      this.pForm = {
        id: r.id,
        dematAccountId: r.dematAccountId,
        isin: r.isin,
        symbol: r.symbol,
        companyName: r.companyName,
        tradeDate: r.tradeDate,
        quantity: r.quantity,
        rate: r.rate,
        charges: r.charges,
        tradeType: r.tradeType || 'DELIVERY',
        orderRef: r.orderRef || '',
        notes: r.notes || ''
      };
    } else if (this.target.type === 'sale') {
      const r = this.target.record;
      this.sForm = {
        id: r.id,
        dematAccountId: r.dematAccountId,
        isin: r.isin,
        symbol: r.symbol,
        companyName: r.companyName,
        sellDate: r.sellDate,
        quantity: r.quantity,
        sellRate: r.sellRate,
        charges: r.charges,
        orderRef: r.orderRef || '',
        notes: r.notes || ''
      };
    } else if (this.target.type === 'dividend') {
      const r = this.target.record;
      this.dvForm = {
        id: r.id,
        dematAccountId: r.dematAccountId || '',
        creditDate: r.creditDate,
        isin: r.isin || '',
        symbol: r.symbol,
        companyName: r.companyName,
        quantity: r.quantity,
        dividendPerShare: r.dividendPerShare,
        grossAmount: r.grossAmount,
        tdsAmount: r.tdsAmount,
        netAmount: r.netAmount,
        remarks: r.remarks || ''
      };
    } else if (this.target.type === 'bank') {
      const r = this.target.record;
      this.bForm = {
        id: r.id,
        dematAccountId: r.dematAccountId || '',
        txnDate: r.txnDate,
        valueDate: r.valueDate || '',
        bankName: r.bankName || '',
        accountLast4: r.accountLast4 || '',
        narration: r.narration,
        referenceNo: r.referenceNo || '',
        debit: r.debit,
        credit: r.credit,
        closingBalance: r.closingBalance,
        category: r.category
      };
    } else if (this.target.type === 'demat') {
      const r = this.target.record;
      this.dmForm = {
        id: r.id,
        nickname: r.nickname,
        brokerName: r.brokerName,
        depository: r.depository,
        dpId: r.dpId || '',
        accountId: '',
        holderName: r.holderName || '',
        linkedBank: r.linkedBank || '',
        isActive: r.isActive
      };
    }
  }

  modalTitle(): string {
    if (!this.target) return '';
    switch (this.target.type) {
      case 'purchase': return `Edit Purchase Lot · ${this.target.record.symbol}`;
      case 'sale': return `Edit FIFO Sale · ${this.target.record.symbol}`;
      case 'dividend': return `Edit Dividend · ${this.target.record.symbol}`;
      case 'bank': return 'Edit Bank Statement Record';
      case 'demat': return `Edit Demat Account · ${this.target.record.nickname}`;
    }
  }

  stockExistsInSheet(isin: string): boolean {
    return this.stocks.some((s) => s.isin === isin);
  }

  onPurchaseStockPicked(isin: string): void {
    const s = this.stocks.find((x) => x.isin === isin);
    if (s) {
      this.pForm.symbol = s.nseSymbol || s.bseSymbol || s.isin;
      this.pForm.companyName = s.companyName;
    }
  }

  purchaseTotalCost(): number {
    return (Number(this.pForm.quantity) || 0) * (Number(this.pForm.rate) || 0) + (Number(this.pForm.charges) || 0);
  }

  syncDividendNet(): void {
    const gross = Number(this.dvForm.grossAmount) || 0;
    const tds = Number(this.dvForm.tdsAmount) || 0;
    this.dvForm.netAmount = Math.max(0, Math.round((gross - tds) * 100) / 100);
  }

  absVal(n: number): number {
    return Math.abs(n);
  }

  async previewEditedSale(): Promise<void> {
    this.error.set(null);
    this.previewing.set(true);
    try {
      const plan = await this.portfolio.previewFifoSale({
        dematAccountId: this.sForm.dematAccountId,
        isin: this.sForm.isin,
        sellDate: this.sForm.sellDate,
        quantity: Number(this.sForm.quantity),
        sellRate: Number(this.sForm.sellRate),
        charges: Number(this.sForm.charges || 0),
        excludeSaleId: this.sForm.id
      });
      this.fifoPreview.set(plan);
    } catch (err: any) {
      this.fifoPreview.set(null);
      this.error.set(err?.error?.error || 'Could not preview FIFO re-matching.');
    } finally {
      this.previewing.set(false);
    }
  }

  async savePurchase(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      const res = await this.portfolio.updatePurchase(this.pForm.id, {
        dematAccountId: this.pForm.dematAccountId,
        isin: this.pForm.isin,
        symbol: this.pForm.symbol,
        companyName: this.pForm.companyName,
        tradeDate: this.pForm.tradeDate,
        quantity: Number(this.pForm.quantity),
        rate: Number(this.pForm.rate),
        charges: Number(this.pForm.charges || 0),
        tradeType: this.pForm.tradeType,
        orderRef: this.pForm.orderRef.trim() || undefined,
        notes: this.pForm.notes.trim() || undefined
      });
      const extra = res.recalculatedSales > 0 ? ` (${res.recalculatedSales} linked FIFO sale recalculated)` : '';
      this.saved.emit(`Purchase updated${extra}.`);
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not update purchase.');
    } finally {
      this.saving.set(false);
    }
  }

  async saveSale(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.portfolio.updateSale(this.sForm.id, {
        dematAccountId: this.sForm.dematAccountId,
        isin: this.sForm.isin,
        sellDate: this.sForm.sellDate,
        quantity: Number(this.sForm.quantity),
        sellRate: Number(this.sForm.sellRate),
        charges: Number(this.sForm.charges || 0),
        orderRef: this.sForm.orderRef.trim() || undefined,
        notes: this.sForm.notes.trim() || undefined
      });
      this.saved.emit('FIFO sale updated and lot allocations recalculated.');
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not update FIFO sale.');
    } finally {
      this.saving.set(false);
    }
  }

  async saveDividend(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.portfolio.updateDividend(this.dvForm.id, {
        dematAccountId: this.dvForm.dematAccountId || null,
        creditDate: this.dvForm.creditDate,
        isin: this.dvForm.isin.trim(),
        symbol: this.dvForm.symbol.trim(),
        companyName: this.dvForm.companyName.trim(),
        quantity: Number(this.dvForm.quantity || 0),
        dividendPerShare: Number(this.dvForm.dividendPerShare || 0),
        grossAmount: Number(this.dvForm.grossAmount || 0),
        tdsAmount: Number(this.dvForm.tdsAmount || 0),
        netAmount: Number(this.dvForm.netAmount || 0),
        remarks: this.dvForm.remarks.trim() || undefined
      });
      this.saved.emit('Dividend record updated.');
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not update dividend record.');
    } finally {
      this.saving.set(false);
    }
  }

  async saveBank(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.portfolio.updateBankTransaction(this.bForm.id, {
        dematAccountId: this.bForm.dematAccountId || null,
        txnDate: this.bForm.txnDate,
        valueDate: this.bForm.valueDate || null,
        bankName: this.bForm.bankName.trim(),
        accountLast4: this.bForm.accountLast4.trim(),
        narration: this.bForm.narration.trim(),
        referenceNo: this.bForm.referenceNo.trim(),
        debit: Number(this.bForm.debit || 0),
        credit: Number(this.bForm.credit || 0),
        closingBalance: this.bForm.closingBalance === null || this.bForm.closingBalance === ('' as any)
          ? null
          : Number(this.bForm.closingBalance),
        category: this.bForm.category
      });
      this.saved.emit('Bank transaction updated.');
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not update bank transaction.');
    } finally {
      this.saving.set(false);
    }
  }

  async saveDemat(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.portfolio.updateDematAccount(this.dmForm.id, {
        nickname: this.dmForm.nickname.trim(),
        brokerName: this.dmForm.brokerName.trim(),
        depository: this.dmForm.depository,
        dpId: this.dmForm.dpId.trim(),
        accountId: this.dmForm.accountId.trim(),
        holderName: this.dmForm.holderName.trim(),
        linkedBank: this.dmForm.linkedBank.trim(),
        isActive: Boolean(this.dmForm.isActive)
      });
      this.saved.emit('Demat account updated.');
      this.close.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Could not update Demat account.');
    } finally {
      this.saving.set(false);
    }
  }
}
