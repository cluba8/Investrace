import { describe, expect, it } from "vitest";
import { calculatePortfolioDailyPerformance } from "./portfolio-daily-performance";

const rates = { USD: 1, CNY: 7.2, HKD: 7.8 };

describe("portfolio daily performance", () => {
  it("keeps the available contribution when one automatic quote is unavailable", () => {
    const result = calculatePortfolioDailyPerformance(
      [
        {
          cashCurrency: "USD",
          positions: [
            { symbol: "AAPL", quantity: 2, currency: "USD" },
            { symbol: "BYTE", quantity: 1, currency: "USD" },
          ],
        },
      ],
      {
        AAPL: { status: "available", price: 110, changePct: 10 },
        BYTE: { status: "unavailable" },
      },
      "USD",
      rates,
      1_000,
    );

    expect(result).toMatchObject({
      calculatedCount: 1,
      eligibleCount: 2,
      missingSymbols: ["BYTE"],
    });
    expect(result?.amount).toBeCloseTo(20);
  });

  it("does not require a quote for a manual-price position", () => {
    const result = calculatePortfolioDailyPerformance(
      [
        {
          cashCurrency: "USD",
          positions: [
            { symbol: "AAPL", quantity: 1, currency: "USD" },
            {
              symbol: "BYTE",
              quantity: 1,
              currency: "USD",
              quoteMode: "manual",
            },
          ],
        },
      ],
      { AAPL: { status: "available", price: 110, changePct: 10 } },
      "USD",
      rates,
      1_000,
    );

    expect(result).toMatchObject({
      calculatedCount: 1,
      eligibleCount: 1,
      missingSymbols: [],
    });
    expect(result?.amount).toBeCloseTo(10);
  });

  it("waits when no eligible automatic position can be calculated", () => {
    expect(
      calculatePortfolioDailyPerformance(
        [{ positions: [{ symbol: "BYTE", quantity: 1 }] }],
        { BYTE: { status: "unavailable" } },
        "CNY",
        rates,
        1_000,
      ),
    ).toBeNull();
  });
});
