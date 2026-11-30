import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import {
  BankTransactionItem,
  DematAccount,
  DividendItem,
  FifoPreviewPlan,
  PortfolioSummaryResponse,
  PurchaseLot,
  SaleAllocationItem,
  SaleItem,
  StocksResponse
} from '../models/stock.models';

@Injectable({ providedIn: 'root' })
export class PortfolioService {
  private http = inject(HttpClient);
  private apiUrl = environment.apiUrl;

  getStocks(): Promise<StocksResponse> {
    return firstValueFrom(this.http.get<StocksResponse>(`${this.apiUrl}/api/stocks`));
  }

  refreshStocks(): Promise<StocksResponse> {
    return firstValueFrom(this.http.post<StocksResponse>(`${this.apiUrl}/api/stocks/refresh`, {}));
  }

  getPortfolioSummary(fy = 'ALL'): Promise<PortfolioSummaryResponse> {
    return firstValueFrom(
      this.http.get<PortfolioSummaryResponse>(`${this.apiUrl}/api/portfolio/summary`, {
        params: { fy }
      })
    );
  }

  listDematAccounts(): Promise<DematAccount[]> {
    return firstValueFrom(this.http.get<DematAccount[]>(`${this.apiUrl}/api/demat-accounts`));
  }

  createDematAccount(payload: {
    nickname: string;
    brokerName: string;
    depository: 'CDSL' | 'NSDL';
    dpId: string;
    accountId: string;
    holderName: string;
    linkedBank: string;
  }): Promise<DematAccount> {
    return firstValueFrom(
      this.http.post<DematAccount>(`${this.apiUrl}/api/demat-accounts`, payload)
    );
  }

  updateDematAccount(
    id: string,
    payload: {
      nickname: string;
      brokerName: string;
      depository: 'CDSL' | 'NSDL';
      dpId: string;
      accountId?: string;
      holderName: string;
      linkedBank: string;
      isActive: boolean;
    }
  ): Promise<{ updated: string }> {
    return firstValueFrom(
      this.http.put<{ updated: string }>(`${this.apiUrl}/api/demat-accounts/${id}`, payload)
    );
  }

  toggleDematActive(id: string, isActive: boolean): Promise<{ updated: string }> {
    return firstValueFrom(
      this.http.patch<{ updated: string }>(`${this.apiUrl}/api/demat-accounts/${id}`, { isActive })
    );
  }

  deleteDematAccount(id: string): Promise<{ deleted: string }> {
    return firstValueFrom(
      this.http.delete<{ deleted: string }>(`${this.apiUrl}/api/demat-accounts/${id}`)
    );
  }

  listPurchases(): Promise<PurchaseLot[]> {
    return firstValueFrom(this.http.get<PurchaseLot[]>(`${this.apiUrl}/api/purchases`));
  }

  addPurchase(payload: {
    dematAccountId: string;
    isin: string;
    symbol: string;
    companyName: string;
    tradeDate: string;
    quantity: number;
    rate: number;
    charges: number;
    tradeType: string;
    orderRef?: string;
    notes?: string;
  }): Promise<{ id: string }> {
    return firstValueFrom(
      this.http.post<{ id: string }>(`${this.apiUrl}/api/purchases`, payload)
    );
  }

  updatePurchase(
    id: string,
    payload: {
      dematAccountId: string;
      isin: string;
      symbol: string;
      companyName: string;
      tradeDate: string;
      quantity: number;
      rate: number;
      charges: number;
      tradeType: string;
      orderRef?: string;
      notes?: string;
    }
  ): Promise<{ updated: string; recalculatedSales: number }> {
    return firstValueFrom(
      this.http.put<{ updated: string; recalculatedSales: number }>(
        `${this.apiUrl}/api/purchases/${id}`,
        payload
      )
    );
  }

  importBaselineHoldings(payload: {
    dematAccountId: string;
    defaultDate?: string;
    skipDuplicates?: boolean;
    rows: Record<string, unknown>[];
  }): Promise<{
    inserted: number;
    skippedDuplicates: number;
    invalid: number;
    matchedSheet: number;
    unmatchedSheet: number;
    errors: string[];
  }> {
    return firstValueFrom(
      this.http.post<{
        inserted: number;
        skippedDuplicates: number;
        invalid: number;
        matchedSheet: number;
        unmatchedSheet: number;
        errors: string[];
      }>(`${this.apiUrl}/api/purchases/import-baseline`, payload)
    );
  }

  deletePurchase(id: string): Promise<{ deleted: string }> {
    return firstValueFrom(
      this.http.delete<{ deleted: string }>(`${this.apiUrl}/api/purchases/${id}`)
    );
  }

  listSales(): Promise<{ sales: SaleItem[]; allocations: SaleAllocationItem[] }> {
    return firstValueFrom(
      this.http.get<{ sales: SaleItem[]; allocations: SaleAllocationItem[] }>(`${this.apiUrl}/api/sales`)
    );
  }

  previewFifoSale(payload: {
    dematAccountId: string;
    isin: string;
    sellDate: string;
    quantity: number;
    sellRate: number;
    charges: number;
    excludeSaleId?: string | null;
  }): Promise<FifoPreviewPlan> {
    return firstValueFrom(
      this.http.post<FifoPreviewPlan>(`${this.apiUrl}/api/sales/preview`, payload)
    );
  }

  bookFifoSale(payload: {
    dematAccountId: string;
    isin: string;
    sellDate: string;
    quantity: number;
    sellRate: number;
    charges: number;
    orderRef?: string;
    notes?: string;
  }): Promise<{ saleId: string; totalRealizedPnl: number }> {
    return firstValueFrom(
      this.http.post<{ saleId: string; totalRealizedPnl: number }>(`${this.apiUrl}/api/sales`, payload)
    );
  }

  updateSale(
    id: string,
    payload: {
      dematAccountId: string;
      isin: string;
      sellDate: string;
      quantity: number;
      sellRate: number;
      charges: number;
      orderRef?: string;
      notes?: string;
    }
  ): Promise<{ saleId: string; totalRealizedPnl: number }> {
    return firstValueFrom(
      this.http.put<{ saleId: string; totalRealizedPnl: number }>(
        `${this.apiUrl}/api/sales/${id}`,
        payload
      )
    );
  }

  reverseSale(id: string): Promise<{ deleted: string }> {
    return firstValueFrom(
      this.http.delete<{ deleted: string }>(`${this.apiUrl}/api/sales/${id}`)
    );
  }

  listDividends(): Promise<DividendItem[]> {
    return firstValueFrom(this.http.get<DividendItem[]>(`${this.apiUrl}/api/dividends`));
  }

  importDividends(
    rows: Record<string, unknown>[],
    defaultDematAccountId: string | null
  ): Promise<{ inserted: number; skippedDuplicates: number; invalid: number }> {
    return firstValueFrom(
      this.http.post<{ inserted: number; skippedDuplicates: number; invalid: number }>(
        `${this.apiUrl}/api/dividends/import`,
        { rows, defaultDematAccountId }
      )
    );
  }

  updateDividend(
    id: string,
    payload: {
      dematAccountId: string | null;
      creditDate: string;
      isin: string;
      symbol: string;
      companyName: string;
      quantity: number;
      dividendPerShare: number;
      grossAmount: number;
      tdsAmount: number;
      netAmount: number;
      remarks?: string;
    }
  ): Promise<{ updated: string }> {
    return firstValueFrom(
      this.http.put<{ updated: string }>(`${this.apiUrl}/api/dividends/${id}`, payload)
    );
  }

  deleteDividend(id: string): Promise<{ deleted: string }> {
    return firstValueFrom(
      this.http.delete<{ deleted: string }>(`${this.apiUrl}/api/dividends/${id}`)
    );
  }

  listBankTransactions(): Promise<BankTransactionItem[]> {
    return firstValueFrom(
      this.http.get<BankTransactionItem[]>(`${this.apiUrl}/api/bank-transactions`)
    );
  }

  importBankTransactions(
    rows: Record<string, unknown>[],
    meta: { defaultDematAccountId: string | null; defaultBankName: string; defaultAccountLast4: string }
  ): Promise<{ inserted: number; skippedDuplicates: number; invalid: number }> {
    return firstValueFrom(
      this.http.post<{ inserted: number; skippedDuplicates: number; invalid: number }>(
        `${this.apiUrl}/api/bank-transactions/import`,
        { rows, ...meta }
      )
    );
  }

  updateBankTransaction(
    id: string,
    payload: {
      dematAccountId: string | null;
      txnDate: string;
      valueDate?: string | null;
      bankName: string;
      accountLast4: string;
      narration: string;
      referenceNo: string;
      debit: number;
      credit: number;
      closingBalance: number | null;
      category: string;
    }
  ): Promise<{ updated: string }> {
    return firstValueFrom(
      this.http.put<{ updated: string }>(`${this.apiUrl}/api/bank-transactions/${id}`, payload)
    );
  }

  updateBankCategory(id: string, category: string): Promise<{ updated: string; category: string }> {
    return firstValueFrom(
      this.http.patch<{ updated: string; category: string }>(
        `${this.apiUrl}/api/bank-transactions/${id}`,
        { category }
      )
    );
  }

  deleteBankTransaction(id: string): Promise<{ deleted: string }> {
    return firstValueFrom(
      this.http.delete<{ deleted: string }>(`${this.apiUrl}/api/bank-transactions/${id}`)
    );
  }
}
