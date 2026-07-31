import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "../db/schema";
import type { AppDatabase } from "./db";

export type AssetCurrency = "CNY" | "HKD" | "USD";
export type AssetFx = {
  ratesPerUsd: Record<AssetCurrency, number>;
  asOf: string;
  source: string;
  fetchedAt: string;
  cached: boolean;
  stale: boolean;
};

type PortfolioAccount = {
  account_key: string;
  name: string;
  cash_value: number;
  cash_currency: string;
  positions: Array<{
    id?: string;
    symbol: string;
    name: string;
    market_value?: number;
    marketValue?: number;
    currency: string;
  }>;
};

export type AssetPortfolio = {
  id: string;
  created_at: string;
  quotes_updated_at?: string | null;
  accounts: PortfolioAccount[];
} | null;

type AssetOverviewItem = {
  accountId: string;
  accountKey: string;
  accountName: string;
  accountType: string;
  institution: string;
  assetId: string | null;
  assetName: string;
  assetType: string;
  nativeValue: number;
  nativeCurrency: AssetCurrency;
  convertedValue: number | null;
  displayCurrency: AssetCurrency;
  valuationSource: string;
  asOf: string | null;
  recordedAt: string | null;
  freshnessStatus: string;
};

export async function ensureBrokerageAssetAccounts(
  db: AppDatabase,
  owner: string,
  portfolio: AssetPortfolio,
) {
  if (portfolio) {
    const now = new Date().toISOString();
    for (let index = 0; index < portfolio.accounts.length; index += 1) {
      const account = portfolio.accounts[index];
      const key = account.account_key || `brokerage-${index + 1}`;
      db.insert(schema.assetAccounts)
        .values({
          id: crypto.randomUUID(),
          userId: owner,
          accountKey: key,
          accountType: "brokerage",
          institution: account.name,
          name: account.name,
          baseCurrency: normalizeCurrency(account.cash_currency),
          valuationMode: "market_mixed",
          includeInTotalAssets: true,
          staleAfterDays: null,
          sortOrder: index,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        })
        .onConflictDoNothing({
          target: [schema.assetAccounts.userId, schema.assetAccounts.accountKey],
        })
        .run();
      const stored = await db
        .select()
        .from(schema.assetAccounts)
        .where(
          and(
            eq(schema.assetAccounts.userId, owner),
            eq(schema.assetAccounts.accountKey, key),
          ),
        )
        .limit(1)
        .get();
      if (stored?.accountType === "brokerage" && stored.name !== account.name)
        db.update(schema.assetAccounts)
          .set({
            name: account.name,
            institution:
              !stored.institution || stored.institution === stored.name
                ? account.name
                : stored.institution,
            baseCurrency: normalizeCurrency(account.cash_currency),
            updatedAt: now,
          })
          .where(eq(schema.assetAccounts.id, stored.id))
          .run();
    }
  }
  return db
    .select()
    .from(schema.assetAccounts)
    .where(and(eq(schema.assetAccounts.userId, owner), isNull(schema.assetAccounts.archivedAt)))
    .orderBy(asc(schema.assetAccounts.sortOrder), asc(schema.assetAccounts.name))
    .all();
}

export async function backfillBrokerageSnapshotLinks(
  db: AppDatabase,
  owner: string,
  snapshotId?: string,
) {
  const accounts = await db
    .select()
    .from(schema.assetAccounts)
    .where(
      and(
        eq(schema.assetAccounts.userId, owner),
        eq(schema.assetAccounts.accountType, "brokerage"),
      ),
    )
    .all();
  if (!accounts.length) return 0;
  const snapshots = snapshotId
    ? await db
        .select({ id: schema.portfolioSnapshots.id })
        .from(schema.portfolioSnapshots)
        .where(
          and(
            eq(schema.portfolioSnapshots.userId, owner),
            eq(schema.portfolioSnapshots.id, snapshotId),
          ),
        )
        .all()
    : await db
        .select({ id: schema.portfolioSnapshots.id })
        .from(schema.portfolioSnapshots)
        .where(eq(schema.portfolioSnapshots.userId, owner))
        .all();
  if (!snapshots.length) return 0;
  const rows = await db
    .select()
    .from(schema.snapshotAccounts)
    .where(
      inArray(
        schema.snapshotAccounts.snapshotId,
        snapshots.map((item) => item.id),
      ),
    )
    .all();
  let updated = 0;
  for (const row of rows) {
    const account = accounts.find((item) => item.accountKey === row.accountKey);
    if (!account) continue;
    db.update(schema.snapshotAccounts)
      .set({
        assetAccountId: account.id,
        accountType: "brokerage",
        institution: account.institution,
      })
      .where(eq(schema.snapshotAccounts.id, row.id))
      .run();
    updated += 1;
  }
  return updated;
}

export async function assetAccountsView(
  db: AppDatabase,
  owner: string,
  portfolio: AssetPortfolio,
) {
  const accounts = await ensureBrokerageAssetAccounts(db, owner, portfolio);
  const accountIds = accounts.map((item) => item.id);
  const assets = accountIds.length
    ? await db
        .select()
        .from(schema.manualAssets)
        .where(inArray(schema.manualAssets.accountId, accountIds))
        .orderBy(asc(schema.manualAssets.createdAt))
        .all()
    : [];
  const assetIds = assets.map((item) => item.id);
  const valuations = assetIds.length
    ? await db
        .select()
        .from(schema.manualAssetValuations)
        .where(inArray(schema.manualAssetValuations.manualAssetId, assetIds))
        .orderBy(
          desc(schema.manualAssetValuations.asOf),
          desc(schema.manualAssetValuations.recordedAt),
        )
        .all()
    : [];
  const latestByAsset = new Map<string, (typeof valuations)[number]>();
  for (const valuation of valuations)
    if (!latestByAsset.has(valuation.manualAssetId))
      latestByAsset.set(valuation.manualAssetId, valuation);
  return accounts.map((account) => ({
    id: account.id,
    accountKey: account.accountKey,
    accountType: account.accountType,
    institution: account.institution,
    name: account.name,
    baseCurrency: account.baseCurrency,
    valuationMode: account.valuationMode,
    includeInTotalAssets: account.includeInTotalAssets,
    staleAfterDays: account.staleAfterDays,
    sortOrder: account.sortOrder,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    archivedAt: account.archivedAt,
    manualAssets: assets
      .filter((asset) => asset.accountId === account.id && !asset.archivedAt)
      .map((asset) => {
        const latest = latestByAsset.get(asset.id);
        return {
          id: asset.id,
          accountId: asset.accountId,
          name: asset.name,
          assetType: asset.assetType,
          currency: asset.currency,
          note: asset.note,
          createdAt: asset.createdAt,
          updatedAt: asset.updatedAt,
          archivedAt: asset.archivedAt,
          latestValuation: latest
            ? {
                id: latest.id,
                value: latest.value,
                currency: latest.currency,
                asOf: latest.asOf,
                recordedAt: latest.recordedAt,
                source: latest.source,
                note: latest.note,
              }
            : null,
        };
      }),
  }));
}

export async function totalAssetsOverview(
  db: AppDatabase,
  owner: string,
  portfolio: AssetPortfolio,
  fx: AssetFx | null,
  displayCurrency: AssetCurrency,
  now = new Date(),
) {
  const accountViews = await assetAccountsView(db, owner, portfolio);
  const portfolioByKey = new Map(
    (portfolio?.accounts || []).map((account) => [account.account_key, account]),
  );
  const issues: Array<{
    code: string;
    accountId: string;
    assetId?: string;
    message: string;
  }> = [];
  const items: AssetOverviewItem[] = [];

  for (const account of accountViews.filter(
    (item) => item.includeInTotalAssets && !item.archivedAt,
  )) {
    if (account.accountType === "brokerage") {
      const source = portfolioByKey.get(account.accountKey);
      if (!source) {
        issues.push({
          code: "brokerage_state_missing",
          accountId: account.id,
          message: "券商账户当前组合状态不存在",
        });
        continue;
      }
      for (const position of source.positions || []) {
        const nativeValue = Number(position.market_value ?? position.marketValue ?? 0);
        const nativeCurrency = normalizeCurrency(position.currency);
        items.push(
          overviewItem(
            account,
            position.id || position.symbol,
            position.name || position.symbol,
            "security",
            nativeValue,
            nativeCurrency,
            displayCurrency,
            fx,
            "market",
            portfolio?.quotes_updated_at || portfolio?.created_at || null,
            portfolio?.quotes_updated_at || portfolio?.created_at || null,
            "market_snapshot",
            issues,
          ),
        );
      }
      if (Number(source.cash_value || 0) || !(source.positions || []).length) {
        const nativeCurrency = normalizeCurrency(source.cash_currency);
        items.push(
          overviewItem(
            account,
            null,
            "券商现金",
            "brokerage_cash",
            Number(source.cash_value || 0),
            nativeCurrency,
            displayCurrency,
            fx,
            "portfolio",
            portfolio?.created_at || null,
            portfolio?.created_at || null,
            "portfolio",
            issues,
          ),
        );
      }
      continue;
    }

    if (!account.manualAssets.length) {
      issues.push({
        code: "manual_asset_missing",
        accountId: account.id,
        message: "账户尚未添加资产项目",
      });
    }
    for (const asset of account.manualAssets) {
      const valuation = asset.latestValuation;
      if (!valuation) {
        issues.push({
          code: "manual_valuation_missing",
          accountId: account.id,
          assetId: asset.id,
          message: `${asset.name} 尚未录入估值`,
        });
        continue;
      }
      const staleAfterDays =
        account.staleAfterDays || defaultStaleDays(asset.assetType);
      const ageDays = Math.max(
        0,
        (now.getTime() - Date.parse(valuation.asOf)) / 86_400_000,
      );
      const freshnessStatus =
        ageDays > staleAfterDays ? "manual_stale" : "manual_current";
      if (freshnessStatus === "manual_stale")
        issues.push({
          code: "manual_valuation_stale",
          accountId: account.id,
          assetId: asset.id,
          message: `${asset.name} 已 ${Math.floor(ageDays)} 天未更新`,
        });
      const nativeCurrency = normalizeCurrency(valuation.currency);
      items.push(
        overviewItem(
          account,
          asset.id,
          asset.name,
          asset.assetType,
          Number(valuation.value),
          nativeCurrency,
          displayCurrency,
          fx,
          valuation.source,
          valuation.asOf,
          valuation.recordedAt,
          freshnessStatus,
          issues,
        ),
      );
    }
  }

  const convertedItems = items.filter((item) => item.convertedValue != null);
  const total = convertedItems.length
    ? convertedItems.reduce((sum, item) => sum + Number(item.convertedValue), 0)
    : null;
  const totalsByCurrency = items.reduce<Record<string, number>>((totals, item) => {
    totals[item.nativeCurrency] =
      (totals[item.nativeCurrency] || 0) + item.nativeValue;
    return totals;
  }, {});
  const accountAllocations = aggregate(items, "accountId", (item) => ({
    key: item.accountId,
    name: item.accountName,
    accountType: item.accountType,
    institution: item.institution,
  }));
  const accountTypeAllocations = aggregate(items, "accountType", (item) => ({
    key: item.accountType,
    name: accountTypeLabel(item.accountType),
    accountType: item.accountType,
    institution: "",
  }));
  const status =
    !convertedItems.length && items.length
      ? "unavailable"
      : issues.length
        ? "partial"
        : "complete";
  return {
    status,
    displayCurrency,
    total,
    totalsByCurrency,
    accountTypeAllocation: accountTypeAllocations,
    accountAllocation: accountAllocations,
    accounts: accountViews,
    items,
    issues,
    fxFreshness: fx
      ? {
          ratesPerUsd: fx.ratesPerUsd,
          source: fx.source,
          asOf: fx.asOf,
          fetchedAt: fx.fetchedAt,
          cached: fx.cached,
          stale: fx.stale,
        }
      : null,
    calculatedAt: now.toISOString(),
    portfolioVersion: portfolio?.id || null,
  };
}

export function insertTotalAssetSnapshot(
  tx: AppDatabase,
  owner: string,
  overview: Awaited<ReturnType<typeof totalAssetsOverview>>,
  source: string,
  createdAt = new Date().toISOString(),
) {
  const id = crypto.randomUUID();
  tx.insert(schema.totalAssetSnapshots)
    .values({
      id,
      userId: owner,
      displayCurrency: overview.displayCurrency,
      status: overview.status,
      totalValue: overview.total,
      totalsJson: JSON.stringify(overview.totalsByCurrency),
      issuesJson: JSON.stringify(overview.issues),
      source,
      createdAt,
    })
    .run();
  if (overview.items.length)
    tx.insert(schema.totalAssetSnapshotItems)
      .values(
        overview.items.map((item) => ({
          id: crypto.randomUUID(),
          snapshotId: id,
          accountId: item.accountId,
          accountKey: item.accountKey,
          accountName: item.accountName,
          accountType: item.accountType,
          institution: item.institution,
          assetId: item.assetId,
          assetName: item.assetName,
          assetType: item.assetType,
          nativeValue: item.nativeValue,
          nativeCurrency: item.nativeCurrency,
          convertedValue: item.convertedValue,
          displayCurrency: item.displayCurrency,
          valuationSource: item.valuationSource,
          asOf: item.asOf,
          recordedAt: item.recordedAt,
          freshnessStatus: item.freshnessStatus,
        })),
      )
      .run();
  return id;
}

export async function totalAssetHistory(
  db: AppDatabase,
  owner: string,
  limit = 1000,
) {
  const rows = await db
    .select()
    .from(schema.totalAssetSnapshots)
    .where(eq(schema.totalAssetSnapshots.userId, owner))
    .orderBy(asc(schema.totalAssetSnapshots.createdAt))
    .limit(limit)
    .all();
  return rows.map((row) => ({
    id: row.id,
    displayCurrency: row.displayCurrency,
    status: row.status,
    total: row.totalValue,
    totalsByCurrency: safeJson<Record<string, number>>(row.totalsJson, {}),
    issues: safeJson<unknown[]>(row.issuesJson, []),
    source: row.source,
    createdAt: row.createdAt,
  }));
}

function overviewItem(
  account: Awaited<ReturnType<typeof assetAccountsView>>[number],
  assetId: string | null,
  assetName: string,
  assetType: string,
  nativeValue: number,
  nativeCurrency: AssetCurrency,
  displayCurrency: AssetCurrency,
  fx: AssetFx | null,
  valuationSource: string,
  asOf: string | null,
  recordedAt: string | null,
  freshnessStatus: string,
  issues: Array<{
    code: string;
    accountId: string;
    assetId?: string;
    message: string;
  }>,
) {
  const convertedValue = convertCurrency(
    nativeValue,
    nativeCurrency,
    displayCurrency,
    fx,
  );
  if (convertedValue == null)
    issues.push({
      code: "fx_unavailable",
      accountId: account.id,
      ...(assetId ? { assetId } : {}),
      message: `${nativeCurrency} 无法折算为 ${displayCurrency}`,
    });
  return {
    accountId: account.id,
    accountKey: account.accountKey,
    accountName: account.name,
    accountType: account.accountType,
    institution: account.institution,
    assetId,
    assetName,
    assetType,
    nativeValue,
    nativeCurrency,
    convertedValue,
    displayCurrency,
    valuationSource,
    asOf,
    recordedAt,
    freshnessStatus,
  };
}

function convertCurrency(
  value: number,
  from: AssetCurrency,
  to: AssetCurrency,
  fx: AssetFx | null,
) {
  if (from === to) return value;
  if (!fx) return null;
  const fromRate = Number(fx.ratesPerUsd[from]);
  const toRate = Number(fx.ratesPerUsd[to]);
  return fromRate > 0 && toRate > 0 ? (value / fromRate) * toRate : null;
}

function aggregate(
  items: AssetOverviewItem[],
  key: "accountId" | "accountType",
  meta: (item: (typeof items)[number]) => {
    key: string;
    name: string;
    accountType: string;
    institution: string;
  },
) {
  const result = new Map<
    string,
    ReturnType<typeof meta> & { value: number; missingValue: boolean }
  >();
  for (const item of items) {
    const id = item[key];
    const current = result.get(id) || {
      ...meta(item),
      value: 0,
      missingValue: false,
    };
    if (item.convertedValue == null) current.missingValue = true;
    else current.value += item.convertedValue;
    result.set(id, current);
  }
  return [...result.values()].sort((left, right) => right.value - left.value);
}

function normalizeCurrency(value: string): AssetCurrency {
  const normalized = String(value || "").trim().toUpperCase();
  return normalized === "USD" || normalized === "HKD" ? normalized : "CNY";
}

function defaultStaleDays(assetType: string) {
  return assetType === "term_deposit" || assetType === "wealth_product" ? 90 : 30;
}

function accountTypeLabel(type: string) {
  if (type === "brokerage") return "券商账户";
  if (type === "bank") return "银行账户";
  if (type === "digital_wallet") return "支付账户";
  if (type === "wealth_management") return "理财账户";
  return "其他资金账户";
}

function safeJson<T>(value: string, fallback: T) {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
