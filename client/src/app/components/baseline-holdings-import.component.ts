import { Component, EventEmitter, Input, OnChanges, Output, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DematAccount, StockItem } from '../models/stock.models';
import { PortfolioService } from '../services/portfolio.service';

interface BaselineField {
  key: 'isin' | 'symbol' | 'date' | 'rate' | 'quantity' | 'charges' | 'demat' | 'notes';
  label: string;
  requiredHint?: string;
  aliases: string[];
}

interface PreviewRow {
  rowId: number;
  sourceRow: number;
  rawIsin: string;
  rawSymbol: string;
  resolvedIsin: string;
  resolvedSymbol: string;
  resolvedCompany: string;
  matchStatus: 'isin' | 'symbol' | 'unmatched';
  date: string;
  rate: number | null;
  quantity: number | null;
  charges: number;
  demat: string;
  notes: string;
  totalCost: number | null;
  error: string | null;
}

const BASELINE_FIELDS: BaselineField[] = [
  { key: 'isin', label: 'ISIN', requiredHint: 'ISIN or Symbol *', aliases: ['isin', 'isincode', 'isinno', 'isinnumber'] },
  { key: 'symbol', label: 'Symbol', requiredHint: 'ISIN or Symbol *', aliases: ['symbol', 'nsesymbol', 'bsesymbol', 'scrip', 'ticker', 'tradingsymbol', 'instrument', 'stock', 'stocksymbol'] },
  { key: 'date', label: 'Date', requiredHint: 'Required *', aliases: ['date', 'purchasedate', 'tradedate', 'buydate', 'acquisitiondate', 'baselinedate', 'holdingdate'] },
  { key: 'rate', label: 'Rate (₹)', requiredHint: 'Required *', aliases: ['rate', 'avgprice', 'averageprice', 'avgcost', 'buyprice', 'buyrate', 'price', 'purchaseprice', 'costprice', 'purchaseavg'] },
  { key: 'quantity', label: 'Quantity', requiredHint: 'Required *', aliases: ['quantity', 'qty', 'shares', 'units', 'netqty', 'holdingqty', 'balance', 'availableqty'] },
  { key: 'charges', label: 'Charges (optional)', aliases: ['charges', 'brokerage', 'taxes', 'fees'] },
  { key: 'demat', label: 'Demat Account (optional)', aliases: ['demat', 'demataccount', 'broker', 'account'] },
  { key: 'notes', label: 'Notes (optional)', aliases: ['notes', 'remarks', 'comment'] }
];

function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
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
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function normHeader(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normSym(s: string): string {
  return String(s || '')
    .trim()
    .toUpperCase()
    .replace(/^(NSE|BSE|BOM):/, '')
    .replace(/\.(NS|BO)$/, '')
    .replace(/-EQ$/, '')
    .trim();
}

function parseNum(raw: string): number | null {
  const s = String(raw || '').trim().replace(/[₹$,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseDateIso(raw: string): string | null {
  const str = String(raw || '').trim();
  if (!str) return null;

  const iso = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const y = Number(iso[1]), m = Number(iso[2]), d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const months: Record<string, number> = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  };
  const dmyText = str.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/](\d{2,4})$/);
  if (dmyText) {
    const d = Number(dmyText[1]);
    const m = months[dmyText[2].slice(0, 3).toLowerCase()];
    let y = Number(dmyText[3]);
    if (y < 100) y += 2000;
    if (m && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const dmyNum = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmyNum) {
    const p1 = Number(dmyNum[1]), p2 = Number(dmyNum[2]);
    let y = Number(dmyNum[3]);
    if (y < 100) y += 2000;
    if (p2 >= 1 && p2 <= 12 && p1 >= 1 && p1 <= 31) {
      return `${y}-${String(p2).padStart(2, '0')}-${String(p1).padStart(2, '0')}`;
    }
    if (p1 >= 1 && p1 <= 12 && p2 >= 1 && p2 <= 31) {
      return `${y}-${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`;
    }
  }

  const dt = new Date(str);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toISOString().slice(0, 10);
  }
  return null;
}

@Component({
  selector: 'app-baseline-holdings-import',
  standalone: true,
  imports: [FormsModule],
  template: `
    @if (open) {
      <div class="modal-backdrop" (click)="close.emit()">
        <div class="modal-card" (click)="$event.stopPropagation()">
          <div class="modal-head">
            <div>
              <h3>Upload Baseline Holdings (CSV)</h3>
              <p>Import existing holdings as opening FIFO lots. Matches each row via <strong>ISIN</strong> or <strong>Symbol</strong> against your Google Sheet.</p>
            </div>
            <div class="head-right">
              <button type="button" class="sample-btn" (click)="downloadSample()">↓ Sample CSV</button>
              <button type="button" class="close-btn" (click)="close.emit()">×</button>
            </div>
          </div>

          @if (error()) {
            <div class="msg-err">{{ error() }}</div>
          }
          @if (resultSummary()) {
            <div class="msg-ok">{{ resultSummary() }}</div>
          }
          @if (!dematAccountsSignal().length) {
            <div class="msg-err">
              Add at least one Demat account first (open the <strong>Demat Accounts</strong> tab), then upload your baseline holdings.
            </div>
          }

          <div class="setup-row">
            <label>
              <span>Target Demat Account *</span>
              <select [(ngModel)]="dematAccountId" name="baseDemat" required>
                <option value="">— Select Demat Account —</option>
                @for (d of dematAccountsSignal(); track d.id) {
                  <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }} · {{ d.accountLast4 }})</option>
                }
              </select>
            </label>

            <label>
              <span>Fallback Date (only if CSV Date is blank)</span>
              <input
                type="date"
                [ngModel]="defaultDate()"
                (ngModelChange)="defaultDate.set($event)"
                name="baseFallbackDate" />
            </label>

            <label class="check-box">
              <input type="checkbox" [(ngModel)]="skipDuplicates" name="baseSkipDup" />
              <span>Skip already-imported duplicate lots</span>
            </label>
          </div>

          <input #csvInput type="file" accept=".csv,text/csv" class="hidden-file" (change)="onFilePicked($event)" />
          <div
            class="dropzone"
            [class.dragging]="dragging()"
            (dragover)="onDragOver($event)"
            (dragleave)="onDragLeave($event)"
            (drop)="onDrop($event)"
            (click)="csvInput.click()">
            <strong>{{ fileName() ? 'Loaded: ' + fileName() + ' (' + rawRows().length + ' data rows)' : 'Drop your baseline holdings CSV here or click to browse' }}</strong>
            <span>Expected headers: ISIN, Symbol, Date, Rate, Quantity (either ISIN or Symbol per row is enough)</span>
          </div>

          @if (headers().length) {
            <div class="mapper-card">
              <div class="mapper-title">Column Mapping (auto-detected — adjust if your broker uses different headers)</div>
              <div class="mapper-grid">
                @for (f of fields; track f.key) {
                  <label class="map-item">
                    <span>
                      {{ f.label }}
                      @if (f.requiredHint) { <em>{{ f.requiredHint }}</em> }
                    </span>
                    <select
                      [ngModel]="columnMap()[f.key] ?? -1"
                      (ngModelChange)="updateColMap(f.key, $event)"
                      [name]="'bmap_' + f.key">
                      <option [ngValue]="-1">— Not mapped —</option>
                      @for (h of headers(); track $index) {
                        <option [ngValue]="$index">{{ h }}</option>
                      }
                    </select>
                  </label>
                }
              </div>
            </div>

            <div class="preview-summary">
              <div class="pills">
                <span class="pill ok">{{ readyRows().length }} ready to import</span>
                @if (invalidCount() > 0) {
                  <span class="pill err">{{ invalidCount() }} invalid (will skip)</span>
                }
                <span class="pill blue">{{ sheetMatchedCount() }} matched Google Sheet</span>
                @if (unmatchedCount() > 0) {
                  <span class="pill warn">{{ unmatchedCount() }} not in Sheet (imported with CSV code)</span>
                }
              </div>
              <div class="summary-cost">
                Baseline Cost: <strong>₹{{ readyTotalCost().toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</strong>
              </div>
            </div>

            <div class="preview-table-wrap">
              <table class="preview-table">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Resolved Stock</th>
                    <th>Match</th>
                    <th>Date</th>
                    <th class="num">Qty</th>
                    <th class="num">Rate (₹)</th>
                    <th class="num">Cost (₹)</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  @for (r of previewRows(); track r.rowId) {
                    <tr [class.bad-row]="r.error">
                      <td>{{ r.sourceRow }}</td>
                      <td>
                        <div class="stk-cell">
                          <strong>{{ r.resolvedSymbol || '—' }}</strong>
                          <small>{{ r.resolvedIsin }} · {{ r.resolvedCompany }}</small>
                        </div>
                      </td>
                      <td>
                        @if (r.matchStatus === 'isin') {
                          <span class="tag green">ISIN Match</span>
                        } @else if (r.matchStatus === 'symbol') {
                          <span class="tag blue">Symbol → ISIN</span>
                        } @else {
                          <span class="tag amber">Not in Sheet</span>
                        }
                      </td>
                      <td>{{ r.date || '—' }}</td>
                      <td class="num">{{ r.quantity ?? '—' }}</td>
                      <td class="num">{{ r.rate !== null ? r.rate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—' }}</td>
                      <td class="num">{{ r.totalCost !== null ? r.totalCost.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—' }}</td>
                      <td>
                        @if (r.error) {
                          <span class="err-text">{{ r.error }}</span>
                        } @else {
                          <span class="ok-text">Ready</span>
                        }
                      </td>
                      <td>
                        <button type="button" class="drop-row-btn" title="Exclude row" (click)="removeRow(r.rowId)">×</button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }

          <div class="modal-actions">
            <button type="button" class="cancel-btn" [disabled]="importing()" (click)="close.emit()">Close</button>
            @if (headers().length) {
              <button type="button" class="clear-btn" [disabled]="importing()" (click)="resetFile()">Clear File</button>
              <button
                type="button"
                class="primary-btn"
                [disabled]="importing() || !dematAccountId || !readyRows().length"
                (click)="runImport()">
                {{ importing() ? 'Importing Baseline...' : 'Import ' + readyRows().length + ' Baseline Holding' + (readyRows().length === 1 ? '' : 's') }}
              </button>
            }
          </div>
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
      z-index: 1050;
    }
    .modal-card {
      width: 100%;
      max-width: 960px;
      max-height: 92vh;
      overflow-y: auto;
      background: #ffffff;
      border-radius: 14px;
      padding: 1.3rem;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
      display: flex;
      flex-direction: column;
      gap: 0.85rem;
    }
    .modal-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 0.75rem;
    }
    .modal-head h3 { margin: 0; font-size: 1.15rem; color: #0f172a; }
    .modal-head p { margin: 0.2rem 0 0; font-size: 0.82rem; color: #64748b; }
    .head-right { display: flex; align-items: center; gap: 0.5rem; flex-shrink: 0; }
    .sample-btn {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      padding: 0.36rem 0.72rem;
      font-size: 0.8rem;
      font-weight: 700;
      color: #0f172a;
    }
    .close-btn { background: none; border: none; font-size: 1.55rem; color: #64748b; line-height: 1; }
    .msg-err { background: #fee2e2; color: #991b1b; padding: 0.6rem 0.85rem; border-radius: 8px; font-size: 0.84rem; font-weight: 600; }
    .msg-ok { background: #d1fae5; color: #065f46; padding: 0.6rem 0.85rem; border-radius: 8px; font-size: 0.84rem; font-weight: 600; }
    .setup-row {
      display: grid;
      grid-template-columns: 1.3fr 1fr auto;
      gap: 0.7rem;
      align-items: end;
    }
    @media (max-width: 720px) { .setup-row { grid-template-columns: 1fr; } }
    .setup-row label {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      font-size: 0.78rem;
      font-weight: 700;
      color: #334155;
    }
    .setup-row select, .setup-row input[type="date"] {
      padding: 0.5rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.85rem;
      background: #ffffff;
    }
    .check-box {
      flex-direction: row !important;
      align-items: center;
      gap: 0.4rem !important;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 0.52rem 0.7rem;
      cursor: pointer;
    }
    .hidden-file { display: none; }
    .dropzone {
      border: 2px dashed #94a3b8;
      border-radius: 10px;
      padding: 1rem;
      background: #f8fafc;
      text-align: center;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .dropzone:hover, .dropzone.dragging { border-color: #0284c7; background: #f0f9ff; }
    .dropzone strong { font-size: 0.9rem; color: #0f172a; }
    .dropzone span { font-size: 0.78rem; color: #64748b; }
    .mapper-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
    }
    .mapper-title { font-size: 0.8rem; font-weight: 700; color: #334155; }
    .mapper-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 0.5rem;
    }
    .map-item { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.75rem; font-weight: 700; color: #475569; }
    .map-item em { color: #0284c7; font-style: normal; font-weight: 600; margin-left: 0.2rem; }
    .map-item select { padding: 0.36rem 0.45rem; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 0.79rem; background: #ffffff; }
    .preview-summary {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .pills { display: flex; flex-wrap: wrap; gap: 0.35rem; }
    .pill { font-size: 0.75rem; font-weight: 700; padding: 0.18rem 0.55rem; border-radius: 999px; }
    .pill.ok { background: #d1fae5; color: #065f46; }
    .pill.err { background: #fee2e2; color: #991b1b; }
    .pill.blue { background: #e0f2fe; color: #0369a1; }
    .pill.warn { background: #fef3c7; color: #92400e; }
    .summary-cost { font-size: 0.86rem; color: #334155; }
    .preview-table-wrap {
      max-height: 290px;
      overflow: auto;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
    }
    .preview-table { width: 100%; border-collapse: collapse; font-size: 0.8rem; }
    .preview-table thead th {
      position: sticky;
      top: 0;
      background: #0f172a;
      color: #f8fafc;
      text-align: left;
      padding: 0.5rem 0.6rem;
      white-space: nowrap;
      font-size: 0.75rem;
    }
    .preview-table tbody td {
      padding: 0.45rem 0.6rem;
      border-bottom: 1px solid #f1f5f9;
      white-space: nowrap;
    }
    .preview-table th.num, .preview-table td.num { text-align: right; font-variant-numeric: tabular-nums; }
    .preview-table tbody tr.bad-row { background: #fef2f2; }
    .stk-cell { display: flex; flex-direction: column; }
    .stk-cell small { color: #64748b; font-size: 0.72rem; }
    .tag { font-size: 0.7rem; font-weight: 800; padding: 0.12rem 0.42rem; border-radius: 999px; }
    .tag.green { background: #d1fae5; color: #065f46; }
    .tag.blue { background: #e0f2fe; color: #0369a1; }
    .tag.amber { background: #fef3c7; color: #92400e; }
    .ok-text { color: #047857; font-weight: 700; }
    .err-text { color: #b91c1c; font-weight: 700; }
    .drop-row-btn { background: none; border: none; color: #94a3b8; font-size: 1.1rem; padding: 0 0.35rem; }
    .drop-row-btn:hover { color: #dc2626; }
    .modal-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.25rem; }
    .cancel-btn, .clear-btn {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 0.5rem 0.95rem;
      font-weight: 600;
      font-size: 0.85rem;
    }
    .primary-btn {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 0.52rem 1.15rem;
      font-weight: 700;
      font-size: 0.85rem;
    }
    .primary-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  `]
})
export class BaselineHoldingsImportComponent implements OnChanges {
  private portfolio = inject(PortfolioService);

  stocksSignal = signal<StockItem[]>([]);
  dematAccountsSignal = signal<DematAccount[]>([]);

  @Input() open = false;
  @Input() set stocks(v: StockItem[]) { this.stocksSignal.set(v || []); }
  @Input() set dematAccounts(v: DematAccount[]) { this.dematAccountsSignal.set(v || []); }

  @Output() close = new EventEmitter<void>();
  @Output() imported = new EventEmitter<string>();

  readonly fields = BASELINE_FIELDS;

  dematAccountId = '';
  defaultDate = signal('');
  skipDuplicates = true;

  fileName = signal<string | null>(null);
  headers = signal<string[]>([]);
  rawRows = signal<{ rowId: number; sourceRow: number; cells: string[] }[]>([]);
  columnMap = signal<Record<string, number>>({});
  dragging = signal(false);
  importing = signal(false);
  error = signal<string | null>(null);
  resultSummary = signal<string | null>(null);

  private stockLookups = computed(() => {
    const byIsin = new Map<string, StockItem>();
    const bySymbol = new Map<string, StockItem>();
    for (const s of this.stocksSignal()) {
      if (s.isin) byIsin.set(s.isin.toUpperCase(), s);
      const nse = normSym(s.nseSymbol);
      const bse = normSym(s.bseSymbol);
      const qry = normSym(s.symbolToQuery);
      if (nse && !bySymbol.has(nse)) bySymbol.set(nse, s);
      if (bse && !bySymbol.has(bse)) bySymbol.set(bse, s);
      if (qry && !bySymbol.has(qry)) bySymbol.set(qry, s);
    }
    return { byIsin, bySymbol };
  });

  previewRows = computed<PreviewRow[]>(() => {
    const map = this.columnMap();
    const { byIsin, bySymbol } = this.stockLookups();
    const fallbackDate = this.defaultDate().trim();

    const getVal = (cells: string[], key: string): string => {
      const idx = map[key];
      return idx !== undefined && idx >= 0 ? (cells[idx] ?? '').trim() : '';
    };

    return this.rawRows().map((entry) => {
      const rawIsin = getVal(entry.cells, 'isin').toUpperCase();
      const rawSymbol = getVal(entry.cells, 'symbol').toUpperCase();
      const cleanSym = normSym(rawSymbol);
      const rawDate = getVal(entry.cells, 'date');
      const parsedDate = parseDateIso(rawDate) || (fallbackDate ? parseDateIso(fallbackDate) : null) || '';
      const rate = parseNum(getVal(entry.cells, 'rate'));
      const quantity = parseNum(getVal(entry.cells, 'quantity'));
      const charges = Math.max(0, parseNum(getVal(entry.cells, 'charges')) ?? 0);
      const demat = getVal(entry.cells, 'demat');
      const notes = getVal(entry.cells, 'notes');

      let matched: StockItem | null = null;
      let matchStatus: 'isin' | 'symbol' | 'unmatched' = 'unmatched';

      if (rawIsin) {
        const hit = byIsin.get(rawIsin) || bySymbol.get(normSym(rawIsin)) || null;
        if (hit) {
          matched = hit;
          matchStatus = 'isin';
        }
      }
      if (!matched && cleanSym) {
        const hit = bySymbol.get(cleanSym) || byIsin.get(rawSymbol) || null;
        if (hit) {
          matched = hit;
          matchStatus = 'symbol';
        }
      }

      const resolvedIsin = matched?.isin || rawIsin || cleanSym;
      const resolvedSymbol = matched?.nseSymbol || matched?.bseSymbol || cleanSym || rawIsin;
      const resolvedCompany = matched?.companyName || resolvedSymbol || '(Unknown)';

      let error: string | null = null;
      if (!rawIsin && !cleanSym) {
        error = 'Missing ISIN and Symbol';
      } else if (!parsedDate) {
        error = 'Invalid or missing Date';
      } else if (quantity === null || quantity <= 0) {
        error = 'Quantity must be > 0';
      } else if (rate === null || rate <= 0) {
        error = 'Rate must be > 0';
      }

      const totalCost = quantity !== null && rate !== null && quantity > 0 && rate > 0
        ? Math.round((quantity * rate + charges) * 100) / 100
        : null;

      return {
        rowId: entry.rowId,
        sourceRow: entry.sourceRow,
        rawIsin,
        rawSymbol,
        resolvedIsin,
        resolvedSymbol,
        resolvedCompany,
        matchStatus,
        date: parsedDate,
        rate,
        quantity,
        charges,
        demat,
        notes,
        totalCost,
        error
      };
    });
  });

  readyRows = computed(() => this.previewRows().filter((r) => !r.error));
  invalidCount = computed(() => this.previewRows().filter((r) => Boolean(r.error)).length);
  sheetMatchedCount = computed(() => this.readyRows().filter((r) => r.matchStatus !== 'unmatched').length);
  unmatchedCount = computed(() => this.readyRows().filter((r) => r.matchStatus === 'unmatched').length);
  readyTotalCost = computed(() =>
    this.readyRows().reduce((acc, r) => acc + (r.totalCost || 0), 0)
  );

  ngOnChanges(): void {
    if (this.open) {
      this.error.set(null);
      this.resultSummary.set(null);
      if (!this.dematAccountId) {
        const active = this.dematAccountsSignal().find((d) => d.isActive) || this.dematAccountsSignal()[0];
        this.dematAccountId = active?.id || '';
      }
    }
  }

  onDragOver(ev: DragEvent): void {
    ev.preventDefault();
    this.dragging.set(true);
  }

  onDragLeave(ev: DragEvent): void {
    ev.preventDefault();
    this.dragging.set(false);
  }

  async onDrop(ev: DragEvent): Promise<void> {
    ev.preventDefault();
    this.dragging.set(false);
    const file = ev.dataTransfer?.files?.[0];
    if (file) await this.loadFile(file);
  }

  async onFilePicked(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (file) await this.loadFile(file);
    if (input) input.value = '';
  }

  private async loadFile(file: File): Promise<void> {
    this.error.set(null);
    this.resultSummary.set(null);
    try {
      const text = await file.text();
      const matrix = parseCsvText(text);
      if (matrix.length < 2) {
        this.error.set('CSV must contain a header row and at least one holding row.');
        return;
      }
      const hdrs = matrix[0].map((h) => h.trim());
      const normHdrs = hdrs.map(normHeader);
      const autoMap: Record<string, number> = {};
      for (const f of this.fields) {
        autoMap[f.key] = normHdrs.findIndex((h) => f.aliases.includes(h));
      }

      this.fileName.set(file.name);
      this.headers.set(hdrs);
      this.columnMap.set(autoMap);
      this.rawRows.set(
        matrix.slice(1).map((cells, i) => ({
          rowId: i + 1,
          sourceRow: i + 2,
          cells
        }))
      );
    } catch {
      this.error.set('Could not read the selected CSV file.');
    }
  }

  updateColMap(key: string, idx: number): void {
    this.columnMap.update((cur) => ({ ...cur, [key]: Number(idx) }));
  }

  removeRow(rowId: number): void {
    this.rawRows.update((rows) => rows.filter((r) => r.rowId !== rowId));
    if (!this.rawRows().length) {
      this.resetFile();
    }
  }

  resetFile(): void {
    this.fileName.set(null);
    this.headers.set([]);
    this.rawRows.set([]);
    this.columnMap.set({});
    this.error.set(null);
  }

  downloadSample(): void {
    const csv = [
      'ISIN,Symbol,Date,Rate,Quantity',
      'INE002A01018,RELIANCE,2024-06-15,2950.50,10',
      'INE467B01029,,2024-08-20,4120.00,5',
      ',HDFCBANK,2025-01-10,1645.25,25'
    ].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample-baseline-holdings.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async runImport(): Promise<void> {
    if (!this.dematAccountId) {
      this.error.set('Select a target Demat account before importing.');
      return;
    }
    const valid = this.readyRows();
    if (!valid.length) {
      this.error.set('No valid holding rows ready to import.');
      return;
    }

    this.importing.set(true);
    this.error.set(null);
    this.resultSummary.set(null);

    try {
      const payloadRows = valid.map((r) => ({
        isin: r.rawIsin,
        symbol: r.rawSymbol,
        date: r.date,
        rate: r.rate,
        quantity: r.quantity,
        charges: r.charges,
        demat: r.demat,
        notes: r.notes
      }));

      const res = await this.portfolio.importBaselineHoldings({
        dematAccountId: this.dematAccountId,
        defaultDate: this.defaultDate().trim() || undefined,
        skipDuplicates: this.skipDuplicates,
        rows: payloadRows
      });

      const summary = `Imported ${res.inserted} baseline holding(s) (${res.matchedSheet} matched Sheet${res.unmatchedSheet ? `, ${res.unmatchedSheet} imported via CSV code` : ''}). Skipped ${res.skippedDuplicates} duplicate(s)${res.invalid ? `, ${res.invalid} invalid` : ''}.`;
      this.resultSummary.set(summary);
      if (res.errors?.length) {
        this.error.set(res.errors.slice(0, 3).join(' | '));
      }
      if (res.inserted > 0) {
        this.resetFile();
        this.imported.emit(summary);
      }
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Baseline holdings import failed.');
    } finally {
      this.importing.set(false);
    }
  }
}
