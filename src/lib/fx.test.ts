import { describe, expect, it } from "vitest";
import { convertCurrencyAmount, type FxRatesPerUsd } from "./fx";

const rates:FxRatesPerUsd={USD:1,CNY:7.2,HKD:7.8};

describe("convertCurrencyAmount",()=>{
  it("converts through USD rates",()=>{
    expect(convertCurrencyAmount(100,"USD","CNY",rates)).toBeCloseTo(720);
    expect(convertCurrencyAmount(780,"HKD","CNY",rates)).toBeCloseTo(720);
  });

  it("does not require rates for the same currency",()=>{
    expect(convertCurrencyAmount(100,"CNY","CNY")).toBe(100);
  });

  it("refuses to mix currencies when a rate is unavailable",()=>{
    expect(convertCurrencyAmount(100,"HKD","CNY")).toBeNull();
    expect(convertCurrencyAmount(100,"EUR","CNY",rates)).toBeNull();
  });
});
