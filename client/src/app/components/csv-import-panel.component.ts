import { Component, EventEmitter, Input, Output, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DematAccount } from '../models/stock.models';

export interface CsvFieldSpec {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
}

function parseBrowserCsv(rawText: string): string[][] {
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

function normKey(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

@Component({
  selector: 'app-csv-import-panel',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="import-box">
      <div class="import-head">
        <div>
          <h4>{{ title }}</h4>
          <p>{{ subtitle }}</p>
        </div>
        <button type="button" class="sample-btn" (click)="downloadSample()">↓ Sample CSV</button>
      </div>

      @if (error()) {
        <div class="msg-err">{{ error() }}</div>
      }
      @if (success()) {
        <div class="msg-ok">{{ success() }}</div>
      }

      <div class="import-controls">
        <input #fileInput type="file" accept=".csv,text/csv" class="hidden-file" (change)="onFilePicked($event)" />
        <button type="button" class="browse-btn" (click)="fileInput.click()">
          {{ fileName() ? 'File: ' + fileName() + ' (' + rawDataRows().length + ' rows)' : 'Choose CSV File' }}
        </button>

        @if (dematAccounts.length) {
          <select [(ngModel)]="selectedDematId" name="importDemat" class="meta-select">
            <option value="">Default Demat Account (optional)</option>
            @for (d of dematAccounts; track d.id) {
              <option [value]="d.id">{{ d.nickname }} ({{ d.brokerName }})</option>
            }
          </select>
        }

        @if (showBankMeta) {
          <input [(ngModel)]="bankName" name="impBank" placeholder="Bank name (e.g. HDFC)" class="meta-input" />
          <input [(ngModel)]="accountLast4" name="impLast4" maxlength="4" placeholder="Last 4 digits" class="meta-input short" />
        }
      </div>

      @if (headers().length) {
        <div class="mapper-section">
          <div class="mapper-title">Map CSV Columns (auto-detected — adjust if needed)</div>
          <div class="mapper-grid">
            @for (field of fields; track field.key) {
              <label class="map-item">
                <span>{{ field.label }} @if (field.required) { <em>*</em> }</span>
                <select
                  [ngModel]="columnMap()[field.key] ?? -1"
                  (ngModelChange)="updateMapping(field.key, $event)"
                  [name]="'map_' + field.key">
                  <option [ngValue]="-1">— Not mapped —</option>
                  @for (h of headers(); track $index) {
                    <option [ngValue]="$index">{{ h }}</option>
                  }
                </select>
              </label>
            }
          </div>

          <div class="mapper-actions">
            <span class="preview-note">Duplicate rows are automatically skipped via SHA-256 fingerprint.</span>
            <div class="btn-group">
              <button type="button" class="clear-btn" [disabled]="importing()" (click)="reset()">Clear</button>
              <button
                type="button"
                class="primary-btn"
                [disabled]="importing() || !canImport()"
                (click)="runImport()">
                {{ importing() ? 'Importing...' : 'Import ' + rawDataRows().length + ' Rows' }}
              </button>
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styles: [`
    .import-box {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      padding: 1rem;
      margin-bottom: 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    .import-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .import-head h4 { margin: 0; font-size: 1rem; }
    .import-head p { margin: 0.2rem 0 0; font-size: 0.82rem; color: #64748b; }
    .sample-btn {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      padding: 0.38rem 0.72rem;
      font-size: 0.8rem;
      font-weight: 700;
      color: #0f172a;
    }
    .hidden-file { display: none; }
    .import-controls {
      display: flex;
      flex-wrap: wrap;
      gap: 0.55rem;
      align-items: center;
    }
    .browse-btn {
      background: #e0f2fe;
      border: 1px dashed #0284c7;
      color: #0369a1;
      border-radius: 8px;
      padding: 0.52rem 0.9rem;
      font-size: 0.84rem;
      font-weight: 700;
    }
    .meta-select, .meta-input {
      padding: 0.48rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.84rem;
      background: #ffffff;
    }
    .meta-input.short { width: 125px; }
    .mapper-section {
      border-top: 1px solid #e2e8f0;
      padding-top: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
    }
    .mapper-title { font-size: 0.82rem; font-weight: 700; color: #334155; }
    .mapper-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));
      gap: 0.55rem;
    }
    .map-item {
      display: flex;
      flex-direction: column;
      gap: 0.22rem;
      font-size: 0.78rem;
      font-weight: 600;
      color: #475569;
    }
    .map-item em { color: #dc2626; font-style: normal; }
    .map-item select {
      padding: 0.4rem 0.5rem;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      font-size: 0.8rem;
      background: #ffffff;
    }
    .mapper-actions {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.6rem;
    }
    .preview-note { font-size: 0.78rem; color: #64748b; }
    .btn-group { display: flex; gap: 0.45rem; }
    .clear-btn {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      padding: 0.48rem 0.85rem;
      font-size: 0.84rem;
      font-weight: 600;
    }
    .primary-btn {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 7px;
      padding: 0.48rem 1rem;
      font-size: 0.84rem;
      font-weight: 700;
    }
    .primary-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .msg-err {
      background: #fee2e2;
      color: #991b1b;
      padding: 0.55rem 0.8rem;
      border-radius: 8px;
      font-size: 0.84rem;
      font-weight: 600;
    }
    .msg-ok {
      background: #d1fae5;
      color: #065f46;
      padding: 0.55rem 0.8rem;
      border-radius: 8px;
      font-size: 0.84rem;
      font-weight: 600;
    }
  `]
})
export class CsvImportPanelComponent {
  @Input() title = 'Import CSV';
  @Input() subtitle = '';
  @Input() fields: CsvFieldSpec[] = [];
  @Input() dematAccounts: DematAccount[] = [];
  @Input() showBankMeta = false;
  @Input() sampleCsvContent = '';
  @Input() sampleFilename = 'sample.csv';
  @Input() submitHandler!: (
    rows: Record<string, unknown>[],
    meta: { defaultDematAccountId: string | null; defaultBankName: string; defaultAccountLast4: string }
  ) => Promise<{ inserted: number; skippedDuplicates: number; invalid: number }>;

  @Output() imported = new EventEmitter<void>();

  fileName = signal<string | null>(null);
  headers = signal<string[]>([]);
  rawDataRows = signal<string[][]>([]);
  columnMap = signal<Record<string, number>>({});
  importing = signal(false);
  error = signal<string | null>(null);
  success = signal<string | null>(null);

  selectedDematId = '';
  bankName = '';
  accountLast4 = '';

  canImport = computed(() => {
    if (!this.rawDataRows().length) return false;
    const map = this.columnMap();
    return this.fields.every((f) => !f.required || (map[f.key] !== undefined && map[f.key] >= 0));
  });

  async onFilePicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) return;

    this.error.set(null);
    this.success.set(null);

    try {
      const text = await file.text();
      const matrix = parseBrowserCsv(text);
      if (matrix.length < 2) {
        this.error.set('CSV must contain a header row and at least one data row.');
        return;
      }

      const headerRow = matrix[0].map((h) => h.trim());
      const normHeaders = headerRow.map(normKey);
      const autoMap: Record<string, number> = {};

      for (const field of this.fields) {
        const idx = normHeaders.findIndex((h) => field.aliases.includes(h));
        autoMap[field.key] = idx;
      }

      this.fileName.set(file.name);
      this.headers.set(headerRow);
      this.rawDataRows.set(matrix.slice(1));
      this.columnMap.set(autoMap);
    } catch {
      this.error.set('Could not parse the selected CSV file.');
    } finally {
      if (input) input.value = '';
    }
  }

  updateMapping(fieldKey: string, colIdx: number): void {
    this.columnMap.update((cur) => ({ ...cur, [fieldKey]: Number(colIdx) }));
  }

  reset(): void {
    this.fileName.set(null);
    this.headers.set([]);
    this.rawDataRows.set([]);
    this.columnMap.set({});
    this.error.set(null);
  }

  downloadSample(): void {
    if (!this.sampleCsvContent) return;
    const blob = new Blob([this.sampleCsvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = this.sampleFilename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async runImport(): Promise<void> {
    if (!this.submitHandler || !this.canImport()) return;
    this.importing.set(true);
    this.error.set(null);
    this.success.set(null);

    try {
      const map = this.columnMap();
      const payloadRows = this.rawDataRows().map((cells) => {
        const obj: Record<string, unknown> = {};
        for (const field of this.fields) {
          const idx = map[field.key];
          obj[field.key] = idx !== undefined && idx >= 0 ? (cells[idx] ?? '').trim() : '';
        }
        return obj;
      });

      const res = await this.submitHandler(payloadRows, {
        defaultDematAccountId: this.selectedDematId || null,
        defaultBankName: this.bankName.trim(),
        defaultAccountLast4: this.accountLast4.trim()
      });

      this.success.set(
        `Imported ${res.inserted} row(s). Skipped ${res.skippedDuplicates} duplicate(s)${res.invalid ? `, ${res.invalid} invalid` : ''}.`
      );
      this.reset();
      this.imported.emit();
    } catch (err: any) {
      this.error.set(err?.error?.error || 'CSV import failed.');
    } finally {
      this.importing.set(false);
    }
  }
}
