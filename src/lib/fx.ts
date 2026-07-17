export const supportedCurrencies = ["CNY", "HKD", "USD"] as const;

export type CurrencyCode = typeof supportedCurrencies[number];
export type FxRatesPerUsd = Record<CurrencyCode, number>;

export function isCurrencyCode(value: string): value is CurrencyCode {
  return supportedCurrencies.includes(value as CurrencyCode);
}

export function convertCurrencyAmount(
  amount: number,
  from: string,
  to: CurrencyCode,
  rates?: FxRatesPerUsd,
) {
  if (from === to) return Number.isFinite(amount) ? amount : null;
  if (!isCurrencyCode(from) || !rates) return null;
  const sourceRate = rates[from];
  const targetRate = rates[to];
  if (!(sourceRate > 0) || !(targetRate > 0) || !Number.isFinite(amount)) return null;
  return amount / sourceRate * targetRate;
}
