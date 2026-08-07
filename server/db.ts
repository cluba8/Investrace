import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import * as schema from "../db/schema";

export type AppDatabase = BetterSQLite3Database<typeof schema>;

const defaultDatabasePath=existsSync("data/investment-journal.sqlite")&&!existsSync("data/investrace.sqlite")?"data/investment-journal.sqlite":"data/investrace.sqlite";

export function assertSafeDatabaseForProfile(filename:string,profile=process.env.INVESTRACE_PROFILE){
  if(profile!=="development"||filename===":memory:")return;
  const resolved=resolve(filename);
  const productionPaths=[resolve("data/investrace.sqlite"),resolve("data/investment-journal.sqlite")];
  if(productionPaths.includes(resolved))throw new Error(`开发环境拒绝连接正式数据库：${resolved}`);
}

const migrationsFolder=resolve("drizzle");

export function requiredBusinessSchemaVersion(){
  return readMigrationFiles({migrationsFolder}).at(-1)?.folderMillis??0;
}

export function currentBusinessSchemaVersion(sqlite:BetterSqlite3.Database){
  const table=sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get();
  if(!table)return 0;
  return Number(sqlite.prepare("SELECT COALESCE(MAX(created_at), 0) FROM __drizzle_migrations").pluck().get());
}

export function openDatabase(filename = process.env.DATABASE_PATH || defaultDatabasePath,options:{migrate?:boolean}={}) {
  assertSafeDatabaseForProfile(filename);
  const resolved = filename === ":memory:" ? filename : resolve(filename);
  if (resolved !== ":memory:") mkdirSync(dirname(resolved), { recursive: true });

  const sqlite = new BetterSqlite3(resolved);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");

  const db = drizzle(sqlite, { schema });
  if(options.migrate!==false)migrate(db,{migrationsFolder});
  return { db, sqlite, filename: resolved };
}

export const LOCAL_OWNER = "local-owner";

export async function latestSnapshot(db: AppDatabase, owner: string) {
  const snapshot = await db.select().from(schema.portfolioSnapshots)
    .where(eq(schema.portfolioSnapshots.userId, owner))
    .orderBy(desc(schema.portfolioSnapshots.createdAt))
    .limit(1)
    .get();
  if (!snapshot) return null;

  return hydrateSnapshot(db, snapshot);
}

export async function snapshotById(db: AppDatabase, snapshotId: string, owner: string) {
  const snapshot = await db.select().from(schema.portfolioSnapshots)
    .where(and(eq(schema.portfolioSnapshots.id, snapshotId), eq(schema.portfolioSnapshots.userId, owner)))
    .limit(1)
    .get();
  if (!snapshot) return null;
  return hydrateSnapshot(db, snapshot);
}

export async function snapshotHistory(db:AppDatabase,owner:string){
  const [snapshots,closes]=await Promise.all([
    db.select().from(schema.portfolioSnapshots).where(eq(schema.portfolioSnapshots.userId,owner)).orderBy(asc(schema.portfolioSnapshots.createdAt),asc(schema.portfolioSnapshots.id)).all(),
    db.select().from(schema.portfolioValueCloses).where(eq(schema.portfolioValueCloses.userId,owner)).orderBy(asc(schema.portfolioValueCloses.recordedAt)).all(),
  ]);
  if(!snapshots.length)return closes.map(close=>({id:close.id,createdAt:close.recordedAt,source:"daily_close",totalsByCurrency:JSON.parse(close.totalsJson) as Record<string,number>}));
  const snapshotIds=snapshots.map(snapshot=>snapshot.id);
  const [accounts,positions]=await Promise.all([
    db.select().from(schema.snapshotAccounts).where(inArray(schema.snapshotAccounts.snapshotId,snapshotIds)).all(),
    db.select().from(schema.snapshotPositions).where(inArray(schema.snapshotPositions.snapshotId,snapshotIds)).all(),
  ]);
  const snapshotItems=snapshots.map(snapshot=>{
    const totalsByCurrency:Record<string,number>={};
    const snapshotAccounts=accounts.filter(account=>account.snapshotId===snapshot.id);
    if(snapshotAccounts.length)for(const account of snapshotAccounts)totalsByCurrency[account.cashCurrency]=(totalsByCurrency[account.cashCurrency]||0)+account.cashValue;
    else totalsByCurrency[snapshot.currency]=(totalsByCurrency[snapshot.currency]||0)+snapshot.cashValue;
    for(const position of positions.filter(item=>item.snapshotId===snapshot.id))totalsByCurrency[position.currency]=(totalsByCurrency[position.currency]||0)+position.quantity*position.price*position.contractMultiplier;
    return {id:snapshot.id,createdAt:snapshot.createdAt,source:snapshot.source,totalsByCurrency};
  });
  return [...snapshotItems,...closes.map(close=>({id:close.id,createdAt:close.recordedAt,source:"daily_close",totalsByCurrency:JSON.parse(close.totalsJson) as Record<string,number>}))].sort((left,right)=>left.createdAt.localeCompare(right.createdAt)||left.id.localeCompare(right.id));
}

async function hydrateSnapshot(db: AppDatabase, snapshot: typeof schema.portfolioSnapshots.$inferSelect) {
  const [positions, storedAccounts] = await Promise.all([
    db.select().from(schema.snapshotPositions).where(eq(schema.snapshotPositions.snapshotId, snapshot.id)).orderBy(desc(schema.snapshotPositions.weight)).all(),
    db.select().from(schema.snapshotAccounts).where(eq(schema.snapshotAccounts.snapshotId, snapshot.id)).orderBy(schema.snapshotAccounts.name).all(),
  ]);
  const accounts = storedAccounts.length ? storedAccounts : [{ id: `legacy-${snapshot.id}`, snapshotId: snapshot.id, assetAccountId:null,accountKey: "legacy",accountType:"brokerage",institution:"", name: "原有账户", cashValue: snapshot.cashValue, cashCurrency: snapshot.currency }];
  const totalsByCurrency = accounts.reduce<Record<string, number>>((totals, account) => {
    totals[account.cashCurrency] = (totals[account.cashCurrency] || 0) + account.cashValue;
    return totals;
  }, {});
  positions.forEach((position) => {
    totalsByCurrency[position.currency] = (totalsByCurrency[position.currency] || 0) + position.quantity * position.price * position.contractMultiplier;
  });
  const serializedPositions = positions.map((position) => {
    const account = accounts.find((item) => item.id === position.accountId) || accounts[0];
    return {
      id: position.id, snapshot_id: position.snapshotId, account_id: position.accountId, account_name: account.name,
      symbol: position.symbol, name: position.name, quantity: position.quantity, price: position.price,
      cost_price: position.costPrice,
      quote_mode:position.quoteMode,
      instrument_type:position.instrumentType,contract_multiplier:position.contractMultiplier,
      market_value: position.quantity * position.price * position.contractMultiplier, weight: position.weight, currency: position.currency, sector: position.sector,
    };
  });

  return {
    id: snapshot.id,
    user_id: snapshot.userId,
    total_value: snapshot.totalValue,
    cash_value: snapshot.cashValue,
    currency: snapshot.currency,
    source: snapshot.source,
    created_at: snapshot.createdAt,
    totals_by_currency: totalsByCurrency,
    accounts: accounts.map((account) => ({ id: account.id, asset_account_id:account.assetAccountId,account_key: account.accountKey,account_type:account.accountType,institution:account.institution,name: account.name, cash_value: account.cashValue, cash_currency: account.cashCurrency, positions: serializedPositions.filter((position) => position.account_id === account.id || (!position.account_id && account.id === accounts[0].id)) })),
    positions: serializedPositions,
  };
}

export async function snapshotSummary(db: AppDatabase, snapshotId: string | null) {
  if (!snapshotId) return "尚未建立组合快照。";

  const snapshot = await db.select().from(schema.portfolioSnapshots)
    .where(eq(schema.portfolioSnapshots.id, snapshotId))
    .limit(1)
    .get();
  if (!snapshot) return "组合快照不存在。";

  const [positions, storedAccounts] = await Promise.all([
    db.select().from(schema.snapshotPositions).where(eq(schema.snapshotPositions.snapshotId, snapshotId)).orderBy(desc(schema.snapshotPositions.weight)).all(),
    db.select().from(schema.snapshotAccounts).where(eq(schema.snapshotAccounts.snapshotId, snapshotId)).orderBy(schema.snapshotAccounts.name).all(),
  ]);
  const accounts = storedAccounts.length ? storedAccounts : [{ id: `legacy-${snapshot.id}`, snapshotId: snapshot.id, accountKey: "legacy", name: "原有账户", cashValue: snapshot.cashValue, cashCurrency: snapshot.currency }];
  const accountSections = accounts.map((account) => {
    const accountPositions = positions.filter((item) => item.accountId === account.id || (!item.accountId && account.id === accounts[0].id));
    const lines = accountPositions.map((item) => {
      const marketValue=item.quantity*item.price*item.contractMultiplier;
      const cost=item.costPrice==null?"":` · 成本 ${item.costPrice.toLocaleString()} ${item.currency}`;
      const unit=item.instrumentType==="option"?"张":"单位";
      return `- ${item.name}（${item.symbol}）：${item.quantity.toLocaleString()} ${unit}${cost} · 当时价格 ${item.price.toLocaleString()} ${item.currency} · 市值 ${marketValue.toLocaleString()} ${item.currency}`;
    }).join("\n");
    return `### ${account.name}\n${lines || "- 无证券持仓"}\n- 现金：${account.cashValue.toLocaleString()} ${account.cashCurrency}`;
  }).join("\n\n");
  const totals = positions.reduce<Record<string, number>>((result, item) => {
    result[item.currency] = (result[item.currency] || 0) + item.quantity * item.price * item.contractMultiplier;
    return result;
  }, {});
  for (const account of accounts) totals[account.cashCurrency] = (totals[account.cashCurrency] || 0) + account.cashValue;
  const totalLines = Object.entries(totals).map(([currency, value]) => `- ${currency} 合计：${value.toLocaleString()} ${currency}`).join("\n");
  return `${accountSections}\n\n### 全部账户合计\n${totalLines}`;
}

export async function ownsDecision(db: AppDatabase, decisionId: string, owner: string) {
  return db.select({ id: schema.decisions.id }).from(schema.decisions)
    .where(and(eq(schema.decisions.id, decisionId), eq(schema.decisions.userId, owner)))
    .limit(1)
    .get();
}
