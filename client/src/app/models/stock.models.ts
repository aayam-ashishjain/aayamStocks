export interface UserProfile {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
}

export interface IndustryItem {
  industryId: string;
  industryName: string;
  investmentWeightage: number;
}

export interface StockItem {
  isin: string;
  companyName: string;
  nseSymbol: string;
  bseSymbol: string;
  symbolToQuery: string;
  industryId: string;
  industryName: string;
  industryWeightage: number;
  url: string;
  liveRate: number | null;
  bseRate: number | null;
  lastClosing: number | null;
  effectiveRate: number | null;
  dayChange: number | null;
  dayChangePct: number | null;
  week52Low: number | null;
  week52High: number | null;
  pctFrom52wHigh: number | null;
  pctAbove52wLow: number | null;
  pe: number | null;
  capitalization: number | null;
  capitalizationRaw: string;
  investmentCap: number | null;
  sma5: number | null;
  sma20: number | null;
  sma50: number | null;
  sma100: number | null;
  sma200: number | null;
  eps: number | null;
  srtvEtf: string;
  buyPrice: number | null;
  pctToBuyPrice: number | null;
  inBuyZone: boolean;
  trendSignal: string;
  maxRateDate: string | null;
  minRateDate: string | null;
  bohGreenZone: string;
  week52HighDate: string | null;
  week52LowDate: string | null;
  rateStale: boolean;
}

export interface StocksResponse {
  stocks: StockItem[];
  industries: IndustryItem[];
  syncedAt: string | null;
  cacheMinutes?: number;
  status: string;
  message: string | null;
  throttled?: boolean;
}

export interface DematAccount {
  id: string;
  nickname: string;
  brokerName: string;
  depository: 'CDSL' | 'NSDL';
  dpId: string;
  accountIdMasked: string;
  accountLast4: string;
  holderName: string;
  linkedBank: string;
  isActive: boolean;
}

export interface HoldingItem {
  isin: string;
  symbol: string;
  companyName: string;
  dematAccountId: string | null;
  dematNickname: string;
  brokerName: string;
  industryId: string;
  industryName: string;
  industryWeightage: number;
  quantity: number;
  lotCount: number;
  avgBuyPrice: number;
  liveRate: number;
  investedValue: number;
  currentValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  dayPnl: number;
  dayChangePct: number;
  allocationPct: number;
  investmentCap: number | null;
  capUsedPct: number | null;
  remainingCap: number | null;
  buyPrice: number | null;
  bohGreenZone: string;
  pe: number | null;
  rateStale: boolean;
}

export interface SectorAllocationItem {
  industryId: string;
  industryName: string;
  stockCount: number;
  investedValue: number;
  currentValue: number;
  unrealizedPnl: number;
  actualWeightagePct: number;
  targetWeightagePct: number;
  variancePct: number;
  rebalanceDelta: number;
  status: 'On Target' | 'Overweight' | 'Underweight';
}

export interface PortfolioKpis {
  totalInvested: number;
  currentValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  todayPnl: number;
  realizedPnlTotal: number;
  realizedStcg: number;
  realizedLtcg: number;
  dividendsGross: number;
  dividendsTds: number;
  dividendsNet: number;
  netTotalReturn: number;
  bankBrokerDeposits: number;
  bankBrokerWithdrawals: number;
  netBankCashDeployed: number;
  holdingCount: number;
}

export interface PortfolioSummaryResponse {
  selectedFY: string;
  availableFYs: string[];
  syncedAt: string | null;
  kpis: PortfolioKpis;
  holdingsByStock: HoldingItem[];
  holdingsByDemat: HoldingItem[];
  sectorAllocation: SectorAllocationItem[];
}

export interface PurchaseLot {
  id: string;
  dematAccountId: string;
  dematNickname: string;
  brokerName: string;
  isin: string;
  symbol: string;
  companyName: string;
  tradeDate: string;
  quantity: number;
  remainingQty: number;
  soldQty: number;
  rate: number;
  charges: number;
  effectiveRate: number;
  totalCost: number;
  status: 'OPEN' | 'PARTIAL' | 'CLOSED';
  tradeType: string;
  orderRef: string;
  notes: string;
}

export interface SaleItem {
  id: string;
  dematAccountId: string;
  dematNickname: string;
  brokerName: string;
  isin: string;
  symbol: string;
  companyName: string;
  sellDate: string;
  quantity: number;
  sellRate: number;
  charges: number;
  grossProceeds: number;
  netProceeds: number;
  realizedPnl: number;
  financialYear: string;
  orderRef: string;
  notes: string;
}

export interface SaleAllocationItem {
  id: string;
  saleId: string;
  purchaseId: string;
  dematNickname: string;
  isin: string;
  symbol: string;
  companyName: string;
  buyDate: string;
  sellDate: string;
  allocatedQty: number;
  buyRate: number;
  effectiveBuyRate: number;
  sellRate: number;
  allocatedSellCharges: number;
  realizedPnl: number;
  holdingDays: number;
  taxType: 'STCG' | 'LTCG';
  financialYear: string;
}

export interface FifoPreviewPlan {
  availableQty: number;
  totalRealizedPnl: number;
  allocations: {
    purchaseId: string;
    buyDate: string;
    sellDate: string;
    allocatedQty: number;
    newRemainingQty: number;
    buyRate: number;
    effectiveBuyRate: number;
    sellRate: number;
    allocatedSellCharges: number;
    realizedPnl: number;
    holdingDays: number;
    taxType: 'STCG' | 'LTCG';
    financialYear: string;
  }[];
}

export interface DividendItem {
  id: string;
  dematAccountId: string | null;
  dematNickname: string;
  creditDate: string;
  isin: string;
  symbol: string;
  companyName: string;
  quantity: number;
  dividendPerShare: number;
  grossAmount: number;
  tdsAmount: number;
  netAmount: number;
  financialYear: string;
  remarks: string;
}

export interface BankTransactionItem {
  id: string;
  dematAccountId: string | null;
  dematNickname: string;
  txnDate: string;
  valueDate: string | null;
  bankName: string;
  accountLast4: string;
  narration: string;
  referenceNo: string;
  debit: number;
  credit: number;
  closingBalance: number | null;
  category: 'BROKER_DEPOSIT' | 'BROKER_WITHDRAWAL' | 'DIVIDEND_CREDIT' | 'CHARGES' | 'OTHER';
  financialYear: string;
}

export interface GridColumn {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'currency' | 'percent' | 'pnl' | 'date' | 'badge' | 'link';
  align?: 'left' | 'right' | 'center';
  sticky?: boolean;
  hidden?: boolean;
  linkUrlKey?: string;
}

export interface GridAction {
  id: string;
  label: string;
  tone?: 'primary' | 'danger' | 'neutral' | 'success';
}
