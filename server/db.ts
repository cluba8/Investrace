import type { Context } from "hono";

export type Bindings = { DB: D1Database; ASSETS?: Fetcher };
export type AppContext = Context<{ Bindings: Bindings }>;

export async function ensureSchema(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS portfolio_snapshots (
      id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, total_value REAL NOT NULL,
      cash_value REAL NOT NULL, currency TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS snapshot_positions (
      id TEXT PRIMARY KEY NOT NULL, snapshot_id TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT NOT NULL,
      quantity REAL NOT NULL, price REAL NOT NULL, market_value REAL NOT NULL, weight REAL NOT NULL,
      currency TEXT NOT NULL, sector TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, snapshot_id TEXT, status TEXT NOT NULL,
      company TEXT NOT NULL, symbol TEXT NOT NULL, action TEXT NOT NULL, decision_date TEXT NOT NULL,
      target_weight REAL, questionnaire_version INTEGER NOT NULL, answers_json TEXT NOT NULL,
      content_hash TEXT, next_review_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finalized_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS executions (
      id TEXT PRIMARY KEY NOT NULL, decision_id TEXT NOT NULL, side TEXT NOT NULL, executed_at TEXT NOT NULL,
      price REAL NOT NULL, quantity REAL NOT NULL, fees REAL NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY NOT NULL, decision_id TEXT NOT NULL, review_type TEXT NOT NULL, reviewed_at TEXT NOT NULL,
      thesis_status TEXT NOT NULL, outcome TEXT NOT NULL, lessons TEXT NOT NULL, next_review_at TEXT, created_at TEXT NOT NULL
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS decisions_user_updated_idx ON decisions(user_id, updated_at DESC)"),
    db.prepare("CREATE INDEX IF NOT EXISTS snapshots_user_created_idx ON portfolio_snapshots(user_id, created_at DESC)"),
    db.prepare("CREATE INDEX IF NOT EXISTS executions_decision_idx ON executions(decision_id, executed_at)"),
    db.prepare("CREATE INDEX IF NOT EXISTS reviews_decision_idx ON reviews(decision_id, reviewed_at)"),
  ]);
}

export function userId(c: AppContext) {
  return c.req.header("oai-authenticated-user-email") || "local-owner";
}

export async function latestSnapshot(db: D1Database, owner: string) {
  const snapshot = await db.prepare(
    "SELECT * FROM portfolio_snapshots WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
  ).bind(owner).first<Record<string, unknown>>();
  if (!snapshot) return null;
  const positions = await db.prepare(
    "SELECT * FROM snapshot_positions WHERE snapshot_id = ? ORDER BY weight DESC",
  ).bind(snapshot.id).all<Record<string, unknown>>();
  return { ...snapshot, id: String(snapshot.id), positions: positions.results };
}

export async function snapshotSummary(db: D1Database, snapshotId: string | null) {
  if (!snapshotId) return "尚未建立组合快照。";
  const snapshot = await db.prepare("SELECT * FROM portfolio_snapshots WHERE id = ?").bind(snapshotId).first<Record<string, unknown>>();
  if (!snapshot) return "组合快照不存在。";
  const positions = await db.prepare("SELECT * FROM snapshot_positions WHERE snapshot_id = ? ORDER BY weight DESC").bind(snapshotId).all<Record<string, unknown>>();
  const lines = positions.results.map((item) => `- ${item.name}（${item.symbol}）：${Number(item.weight).toFixed(1)}%`).join("\n");
  const cashWeight = Number(snapshot.total_value) > 0 ? Number(snapshot.cash_value) / Number(snapshot.total_value) * 100 : 0;
  return `${lines || "- 无证券持仓"}\n- 现金：${cashWeight.toFixed(1)}%\n- 组合总值：${Number(snapshot.total_value).toLocaleString()} ${snapshot.currency}`;
}
