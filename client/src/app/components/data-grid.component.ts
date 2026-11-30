import { Component, EventEmitter, Input, Output, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { GridAction, GridColumn } from '../models/stock.models';

@Component({
  selector: 'app-data-grid',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="grid-card">
      <div class="grid-toolbar">
        <div class="toolbar-left">
          <input
            type="search"
            class="search-input"
            [ngModel]="searchTerm()"
            (ngModelChange)="onSearch($event)"
            [placeholder]="searchPlaceholder" />
          <span class="row-count">
            {{ filteredAndSorted().length }} of {{ rowsSignal().length }} rows
          </span>
        </div>

        <div class="toolbar-right">
          @if (pageSizeOptions.length) {
            <select
              class="page-select"
              [ngModel]="pageSize()"
              (ngModelChange)="onPageSizeChange($event)">
              @for (sz of pageSizeOptions; track sz) {
                <option [ngValue]="sz">{{ sz }} / page</option>
              }
            </select>
          }
          <button
            type="button"
            class="export-btn"
            [disabled]="!filteredAndSorted().length"
            (click)="exportCsv(false)">
            ↓ Export View CSV
          </button>
          @if (searchTerm().trim()) {
            <button
              type="button"
              class="export-btn subtle"
              (click)="exportCsv(true)">
              ↓ Export All CSV
            </button>
          }
        </div>
      </div>

      <div class="table-wrap">
        <table class="smart-table">
          <thead>
            <tr>
              @for (col of visibleColumns(); track col.key) {
                <th
                  [class.num]="isNumericCol(col)"
                  [class.sticky-col]="col.sticky"
                  (click)="toggleSort(col.key)">
                  <div class="th-inner">
                    <span>{{ col.label }}</span>
                    <span class="sort-indicator">
                      @if (sortKey() === col.key) {
                        {{ sortDir() === 'asc' ? '▲' : '▼' }}
                      } @else {
                        ⇅
                      }
                    </span>
                  </div>
                </th>
              }
              @if (actions.length) {
                <th class="actions-head">Actions</th>
              }
            </tr>
          </thead>

          <tbody>
            @for (row of pagedRows(); track $index) {
              <tr>
                @for (col of visibleColumns(); track col.key) {
                  <td
                    [class.num]="isNumericCol(col)"
                    [class.sticky-col]="col.sticky"
                    [class.pos]="isPositivePnl(col, row[col.key])"
                    [class.neg]="isNegativePnl(col, row[col.key])">
                    @if (col.type === 'link') {
                      <div class="link-cell">
                        <span>{{ formatCell(col, row[col.key]) }}</span>
                        @if (col.linkUrlKey && row[col.linkUrlKey]) {
                          <a
                            [href]="row[col.linkUrlKey]"
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open external link"
                            class="ext-link">↗</a>
                        }
                      </div>
                    } @else if (col.type === 'badge') {
                      @if (row[col.key]) {
                        <span class="pill" [class]="badgeClass(row[col.key])">{{ row[col.key] }}</span>
                      } @else {
                        <span class="dash">—</span>
                      }
                    } @else {
                      {{ formatCell(col, row[col.key]) }}
                    }
                  </td>
                }

                @if (actions.length) {
                  <td class="actions-cell">
                    @for (act of actions; track act.id) {
                      <button
                        type="button"
                        class="row-act-btn"
                        [class]="act.tone || 'neutral'"
                        (click)="rowAction.emit({ action: act.id, row })">
                        {{ act.label }}
                      </button>
                    }
                  </td>
                }
              </tr>
            } @empty {
              <tr>
                <td [attr.colspan]="visibleColumns().length + (actions.length ? 1 : 0)" class="empty-cell">
                  {{ emptyMessage }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      @if (totalPages() > 1) {
        <div class="pager">
          <button type="button" [disabled]="page() <= 1" (click)="page.set(page() - 1)">← Prev</button>
          <span>Page {{ page() }} of {{ totalPages() }}</span>
          <button type="button" [disabled]="page() >= totalPages()" (click)="page.set(page() + 1)">Next →</button>
        </div>
      }
    </div>
  `,
  styles: [`
    .grid-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      overflow: hidden;
    }
    .grid-toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.65rem;
      padding: 0.75rem 0.9rem;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
    }
    .toolbar-left, .toolbar-right {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .search-input {
      width: 280px;
      max-width: 100%;
      padding: 0.48rem 0.75rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.86rem;
      background: #ffffff;
    }
    .row-count { font-size: 0.8rem; color: #64748b; font-weight: 600; }
    .page-select {
      padding: 0.42rem 0.55rem;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      font-size: 0.82rem;
      background: #ffffff;
    }
    .export-btn {
      background: #0f172a;
      color: #ffffff;
      border: none;
      border-radius: 7px;
      padding: 0.46rem 0.8rem;
      font-size: 0.8rem;
      font-weight: 700;
    }
    .export-btn.subtle { background: #334155; }
    .export-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      max-height: 62vh;
      overflow-y: auto;
    }
    .smart-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }
    .smart-table thead th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: #0f172a;
      color: #f8fafc;
      text-align: left;
      padding: 0.62rem 0.7rem;
      white-space: nowrap;
      user-select: none;
      cursor: pointer;
      font-size: 0.78rem;
      font-weight: 700;
    }
    .smart-table thead th:hover { background: #1e293b; }
    .smart-table thead th.sticky-col { left: 0; z-index: 4; }
    .smart-table tbody td.sticky-col {
      position: sticky;
      left: 0;
      z-index: 1;
      background: #ffffff;
      box-shadow: 2px 0 4px rgba(15, 23, 42, 0.06);
      font-weight: 700;
    }
    .th-inner { display: inline-flex; align-items: center; gap: 0.35rem; }
    .sort-indicator { opacity: 0.65; font-size: 0.7rem; }
    .smart-table tbody td {
      padding: 0.56rem 0.7rem;
      border-bottom: 1px solid #f1f5f9;
      white-space: nowrap;
      color: #1e293b;
    }
    .smart-table tbody tr:hover td { background: #f8fafc; }
    .smart-table th.num, .smart-table td.num { text-align: right; font-variant-numeric: tabular-nums; }
    .smart-table td.pos { color: #047857; font-weight: 700; }
    .smart-table td.neg { color: #b91c1c; font-weight: 700; }
    .link-cell { display: inline-flex; align-items: center; gap: 0.35rem; }
    .ext-link {
      text-decoration: none;
      font-size: 0.78rem;
      padding: 0.05rem 0.3rem;
      border-radius: 4px;
      background: #e0f2fe;
      color: #0369a1;
      font-weight: 700;
    }
    .pill {
      display: inline-block;
      padding: 0.14rem 0.5rem;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 700;
      background: #e2e8f0;
      color: #334155;
    }
    .pill.green { background: #d1fae5; color: #065f46; }
    .pill.amber { background: #fef3c7; color: #92400e; }
    .pill.red { background: #fee2e2; color: #991b1b; }
    .pill.blue { background: #e0f2fe; color: #0369a1; }
    .dash { color: #94a3b8; }
    .actions-head { cursor: default !important; }
    .actions-cell { display: flex; gap: 0.35rem; align-items: center; }
    .row-act-btn {
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #0f172a;
      border-radius: 6px;
      padding: 0.25rem 0.55rem;
      font-size: 0.76rem;
      font-weight: 700;
    }
    .row-act-btn.primary { background: #0284c7; border-color: #0284c7; color: #ffffff; }
    .row-act-btn.success { background: #059669; border-color: #059669; color: #ffffff; }
    .row-act-btn.danger { background: #fef2f2; border-color: #fca5a5; color: #b91c1c; }
    .empty-cell { text-align: center; padding: 2rem !important; color: #64748b; }
    .pager {
      display: flex;
      justify-content: flex-end;
      align-items: center;
      gap: 0.75rem;
      padding: 0.65rem 0.9rem;
      background: #f8fafc;
      border-top: 1px solid #e2e8f0;
      font-size: 0.82rem;
      font-weight: 600;
      color: #334155;
    }
    .pager button {
      padding: 0.32rem 0.7rem;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      border-radius: 6px;
      font-weight: 600;
    }
    .pager button:disabled { opacity: 0.45; cursor: not-allowed; }
  `]
})
export class DataGridComponent {
  rowsSignal = signal<Record<string, any>[]>([]);
  columnsSignal = signal<GridColumn[]>([]);

  @Input() set rows(val: any[]) {
    this.rowsSignal.set(Array.isArray(val) ? val : []);
    this.page.set(1);
  }
  @Input() set columns(val: GridColumn[]) {
    this.columnsSignal.set(Array.isArray(val) ? val : []);
  }
  @Input() actions: GridAction[] = [];
  @Input() searchPlaceholder = 'Search any column...';
  @Input() exportFilename = 'aayamstocks-export.csv';
  @Input() emptyMessage = 'No records match your search.';
  @Input() pageSizeOptions: number[] = [25, 50, 100, 250];

  @Output() rowAction = new EventEmitter<{ action: string; row: any }>();

  searchTerm = signal('');
  sortKey = signal<string | null>(null);
  sortDir = signal<'asc' | 'desc'>('asc');
  page = signal(1);
  pageSize = signal(50);

  visibleColumns = computed(() => this.columnsSignal().filter((c) => !c.hidden));

  filteredAndSorted = computed(() => {
    const q = this.searchTerm().trim().toLowerCase();
    const cols = this.columnsSignal();
    let list = this.rowsSignal();

    if (q) {
      list = list.filter((row) =>
        cols.some((c) => {
          const val = row[c.key];
          if (val === null || val === undefined) return false;
          return String(val).toLowerCase().includes(q);
        })
      );
    }

    const key = this.sortKey();
    if (key) {
      const dir = this.sortDir() === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        if (av === null || av === undefined || av === '') return 1;
        if (bv === null || bv === undefined || bv === '') return -1;

        const an = Number(av);
        const bn = Number(bv);
        if (typeof av === 'number' && typeof bv === 'number') {
          return (av - bv) * dir;
        }
        if (!Number.isNaN(an) && !Number.isNaN(bn) && String(av).trim() !== '' && String(bv).trim() !== '') {
          return (an - bn) * dir;
        }
        return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
      });
    }

    return list;
  });

  totalPages = computed(() =>
    Math.max(1, Math.ceil(this.filteredAndSorted().length / this.pageSize()))
  );

  pagedRows = computed(() => {
    const start = (this.page() - 1) * this.pageSize();
    return this.filteredAndSorted().slice(start, start + this.pageSize());
  });

  onSearch(val: string): void {
    this.searchTerm.set(val);
    this.page.set(1);
  }

  onPageSizeChange(val: number): void {
    this.pageSize.set(Number(val) || 50);
    this.page.set(1);
  }

  toggleSort(key: string): void {
    if (this.sortKey() === key) {
      this.sortDir.set(this.sortDir() === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortKey.set(key);
      this.sortDir.set('asc');
    }
    this.page.set(1);
  }

  isNumericCol(col: GridColumn): boolean {
    return col.align === 'right' || ['number', 'currency', 'percent', 'pnl'].includes(col.type || '');
  }

  isPositivePnl(col: GridColumn, val: unknown): boolean {
    if (col.type !== 'pnl' && col.type !== 'percent') return false;
    const n = Number(val);
    return val !== null && val !== undefined && !Number.isNaN(n) && n > 0;
  }

  isNegativePnl(col: GridColumn, val: unknown): boolean {
    if (col.type !== 'pnl' && col.type !== 'percent') return false;
    const n = Number(val);
    return val !== null && val !== undefined && !Number.isNaN(n) && n < 0;
  }

  badgeClass(val: unknown): string {
    const s = String(val || '').toLowerCase();
    if (['bull stack', 'above 200sma', 'ltcg', 'open', 'on target', 'yes', 'green', 'broker_withdrawal', 'dividend_credit'].some((k) => s.includes(k))) {
      return 'pill green';
    }
    if (['below 200sma', 'overweight', 'stcg', 'closed', 'charges'].some((k) => s.includes(k))) {
      return 'pill red';
    }
    if (['underweight', 'partial', 'broker_deposit'].some((k) => s.includes(k))) {
      return 'pill amber';
    }
    return 'pill blue';
  }

  formatCell(col: GridColumn, val: unknown): string {
    if (val === null || val === undefined || val === '') return '—';
    const num = Number(val);

    if (col.type === 'currency') {
      if (Number.isNaN(num)) return String(val);
      return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (col.type === 'pnl') {
      if (Number.isNaN(num)) return String(val);
      const sign = num > 0 ? '+' : num < 0 ? '-' : '';
      return `${sign}₹${Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (col.type === 'percent') {
      if (Number.isNaN(num)) return String(val);
      const sign = num > 0 ? '+' : '';
      return `${sign}${num.toFixed(2)}%`;
    }
    if (col.type === 'number') {
      if (Number.isNaN(num)) return String(val);
      return num.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    }
    return String(val);
  }

  exportCsv(exportAll: boolean): void {
    const sourceRows = exportAll ? this.rowsSignal() : this.filteredAndSorted();
    const cols = this.columnsSignal();
    if (!sourceRows.length || !cols.length) return;

    const sanitize = (v: unknown): string => {
      if (v === null || v === undefined) return '""';
      let s = String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };

    const header = cols.map((c) => sanitize(c.label)).join(',');
    const body = sourceRows.map((r) => cols.map((c) => sanitize(r[c.key])).join(','));
    const csv = '\uFEFF' + [header, ...body].join('\r\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = this.exportFilename.endsWith('.csv') ? this.exportFilename : `${this.exportFilename}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
