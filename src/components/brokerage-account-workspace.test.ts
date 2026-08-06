import { describe, expect, it } from "vitest";
import {
  brokerageAccountDraft,
  brokerageAccountPayload,
} from "./brokerage-account-workspace";

describe("brokerage account workspace model", () => {
  it("normalizes API accounts into the shared editor model", () => {
    const draft = brokerageAccountDraft({
      id: "snapshot-account",
      asset_account_id: "asset-account",
      account_key: "broker-key",
      name: "测试券商",
      cash_value: 120,
      cash_currency: "CNY",
      positions: [
        {
          id: "position-1",
          symbol: "private-option",
          name: "非公开期权",
          quantity: 2,
          cost_price: 90,
          price: 110,
          quote_mode: "manual",
          weight: 0,
          currency: "CNY",
        },
      ],
    });

    expect(draft.assetAccountId).toBe("asset-account");
    expect(draft.positions[0]).toMatchObject({
      id: "position-1",
      symbol: "PRIVATE-OPTION",
      costPrice: 90,
      price: 110,
      quoteMode: "manual",
    });
  });

  it("builds the same account-level payload for both page entry points", () => {
    const payload = brokerageAccountPayload({
      assetAccountId: "asset-account",
      accountKey: "broker-key",
      name: "  测试券商  ",
      cashValue: 120,
      cashCurrency: "CNY",
      positions: [
        {
          id: "local-row-key",
          symbol: "PRIVATE-OPTION",
          name: "非公开期权",
          quantity: 2,
          costPrice: 90,
          price: 110,
          quoteMode: "manual",
          currency: "CNY",
          sector: "",
        },
      ],
    });

    expect(payload.name).toBe("测试券商");
    expect(payload.positions[0]).not.toHaveProperty("id");
    expect(payload.positions[0].quoteMode).toBe("manual");
  });
});
