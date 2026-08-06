import {
  convertCurrencyAmount,
  isCurrencyCode,
  type CurrencyCode,
  type FxRatesPerUsd,
} from "./fx";

type DailyQuote = {
  status?: string;
  price?: number | null;
  changePct?: number | null;
};

type DailyPosition = {
  symbol?: string;
  quantity?: number | string;
  currency?: string;
  quoteMode?: string;
  quote_mode?: string;
};

type DailyAccount = {
  cashCurrency?: string;
  positions?: DailyPosition[];
};

export type PortfolioDailyPerformance = {
  amount: number;
  percent: number | null;
  calculatedCount: number;
  eligibleCount: number;
  missingSymbols: string[];
};

export function calculatePortfolioDailyPerformance(
  accounts: DailyAccount[],
  quotes: Record<string, DailyQuote>,
  currency: CurrencyCode,
  rates: FxRatesPerUsd | undefined,
  currentTotal: number,
): PortfolioDailyPerformance | null {
  let amount = 0;
  let calculatedCount = 0;
  let eligibleCount = 0;
  const missingSymbols = new Set<string>();

  for (const account of accounts) {
    for (const position of account.positions || []) {
      if (
        position.quoteMode === "manual" ||
        position.quote_mode === "manual"
      )
        continue;

      const quantity = Number(position.quantity || 0);
      if (quantity <= 0) continue;
      eligibleCount += 1;

      const symbol = String(position.symbol || "")
        .trim()
        .toUpperCase();
      const quote = quotes[symbol];
      const price = Number(quote?.price);
      const changePct =
        quote?.changePct == null ? NaN : Number(quote.changePct);
      if (
        quote?.status !== "available" ||
        !Number.isFinite(price) ||
        !Number.isFinite(changePct) ||
        1 + changePct / 100 <= 0
      ) {
        missingSymbols.add(symbol || "未命名标的");
        continue;
      }

      const localAmount = (price - price / (1 + changePct / 100)) * quantity;
      const converted = convertCurrencyAmount(
        localAmount,
        positionCurrency(position.symbol, position.currency, account.cashCurrency),
        currency,
        rates,
      );
      if (converted == null) {
        missingSymbols.add(symbol || "未命名标的");
        continue;
      }

      amount += converted;
      calculatedCount += 1;
    }
  }

  if (eligibleCount > 0 && calculatedCount === 0) return null;
  const previousTotal = currentTotal - amount;
  return {
    amount,
    percent: previousTotal ? (amount / previousTotal) * 100 : null,
    calculatedCount,
    eligibleCount,
    missingSymbols: [...missingSymbols],
  };
}

function positionCurrency(
  symbol: string | undefined,
  positionCurrency: string | undefined,
  accountCurrency: string | undefined,
): string {
  if (positionCurrency && isCurrencyCode(positionCurrency))
    return positionCurrency;
  if (accountCurrency && isCurrencyCode(accountCurrency)) return accountCurrency;
  const value = String(symbol || "")
    .trim()
    .toUpperCase();
  if (/\.HK$/.test(value) || /^\d{4,5}$/.test(value)) return "HKD";
  if (/\.(SS|SH|SZ|BJ)$/.test(value) || /^\d{6}$/.test(value)) return "CNY";
  if (/\.(US|NYSE|NASDAQ)$/.test(value) || /^[A-Z][A-Z0-9.-]{0,9}$/.test(value))
    return "USD";
  return accountCurrency || "CNY";
}
