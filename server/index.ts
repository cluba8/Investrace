import { Hono } from "hono";
import { cors } from "hono/cors";
import { decisionInputSchema, executionInputSchema, portfolioInputSchema, reviewInputSchema } from "../packages/contracts/src";
import { decisionMarkdown, decisionReadiness, portfolioTotals, QUESTIONNAIRE_VERSION, sha256 } from "../packages/domain/src";
import { ensureSchema, latestSnapshot, snapshotSummary, type Bindings, userId } from "./db";

const app = new Hono<{ Bindings: Bindings }>();

app.use("/api/*", cors({ origin: ["http://127.0.0.1:4174", "http://localhost:4174"], credentials: true }));
app.use("/api/*", async (c, next) => { await ensureSchema(c.env.DB); await next(); });

app.get("/api/bootstrap", async (c) => {
  const owner = userId(c);
  const [portfolio, decisions] = await Promise.all([
    latestSnapshot(c.env.DB, owner),
    c.env.DB.prepare(`SELECT d.*,
      (SELECT COUNT(*) FROM executions e WHERE e.decision_id = d.id) AS execution_count,
      (SELECT COUNT(*) FROM reviews r WHERE r.decision_id = d.id) AS review_count
      FROM decisions d WHERE d.user_id = ? ORDER BY d.updated_at DESC LIMIT 100`).bind(owner).all<Record<string, unknown>>(),
  ]);
  return c.json({ portfolio, decisions: decisions.results.map(parseDecision) });
});

app.post("/api/portfolio/snapshots", async (c) => {
  const parsed = portfolioInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "组合数据不完整", issues: parsed.error.issues }, 400);
  const owner = userId(c);
  const totals = portfolioTotals(parsed.data);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const statements = [c.env.DB.prepare(
    "INSERT INTO portfolio_snapshots (id,user_id,total_value,cash_value,currency,source,created_at) VALUES (?,?,?,?,?,?,?)",
  ).bind(id, owner, totals.totalValue, parsed.data.cashValue, parsed.data.currency, parsed.data.source, now)];
  for (const item of totals.positions) {
    statements.push(c.env.DB.prepare(
      "INSERT INTO snapshot_positions (id,snapshot_id,symbol,name,quantity,price,market_value,weight,currency,sector) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).bind(crypto.randomUUID(), id, item.symbol, item.name, item.quantity, item.price, item.marketValue, item.weight, item.currency, item.sector || null));
  }
  await c.env.DB.batch(statements);
  return c.json(await latestSnapshot(c.env.DB, owner), 201);
});

app.post("/api/decisions", async (c) => {
  const parsed = decisionInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "决策数据不完整", issues: parsed.error.issues }, 400);
  const owner = userId(c);
  const snapshot = await latestSnapshot(c.env.DB, owner);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`INSERT INTO decisions
    (id,user_id,snapshot_id,status,company,symbol,action,decision_date,target_weight,questionnaire_version,answers_json,next_review_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, owner, snapshot?.id || null, "draft", parsed.data.company, parsed.data.symbol, parsed.data.action,
      parsed.data.decisionDate, parsed.data.targetWeight ?? null, QUESTIONNAIRE_VERSION, JSON.stringify(parsed.data.answers),
      parsed.data.nextReviewAt || null, now, now,
    ).run();
  return c.json({ id, status: "draft", readiness: decisionReadiness(parsed.data) }, 201);
});

app.put("/api/decisions/:id", async (c) => {
  const owner = userId(c);
  const existing = await c.env.DB.prepare("SELECT status FROM decisions WHERE id = ? AND user_id = ?").bind(c.req.param("id"), owner).first<{status:string}>();
  if (!existing) return c.json({ error: "决策不存在" }, 404);
  if (existing.status !== "draft") return c.json({ error: "已固化决策不可修改" }, 409);
  const parsed = decisionInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "决策数据不完整", issues: parsed.error.issues }, 400);
  const now = new Date().toISOString();
  await c.env.DB.prepare(`UPDATE decisions SET company=?,symbol=?,action=?,decision_date=?,target_weight=?,answers_json=?,next_review_at=?,updated_at=? WHERE id=? AND user_id=?`).bind(
    parsed.data.company, parsed.data.symbol, parsed.data.action, parsed.data.decisionDate, parsed.data.targetWeight ?? null,
    JSON.stringify(parsed.data.answers), parsed.data.nextReviewAt || null, now, c.req.param("id"), owner,
  ).run();
  return c.json({ id: c.req.param("id"), status: "draft", readiness: decisionReadiness(parsed.data) });
});

app.post("/api/decisions/:id/finalize", async (c) => {
  const owner = userId(c);
  const row = await c.env.DB.prepare("SELECT * FROM decisions WHERE id = ? AND user_id = ?").bind(c.req.param("id"), owner).first<Record<string, unknown>>();
  if (!row) return c.json({ error: "决策不存在" }, 404);
  if (row.status !== "draft") return c.json({ error: "决策已经固化" }, 409);
  const input = rowToDecisionInput(row);
  const readiness = decisionReadiness(input);
  if (!readiness.ready) return c.json({ error: "核心思考尚未完成", ...readiness }, 422);
  const now = new Date().toISOString();
  const summary = await snapshotSummary(c.env.DB, String(row.snapshot_id || "") || null);
  const markdown = decisionMarkdown(input, summary, now);
  const contentHash = await sha256(markdown);
  await c.env.DB.prepare("UPDATE decisions SET status='finalized',content_hash=?,finalized_at=?,updated_at=? WHERE id=? AND user_id=?").bind(contentHash, now, now, c.req.param("id"), owner).run();
  return c.json({ id: c.req.param("id"), status: "finalized", contentHash, markdown });
});

app.get("/api/decisions/:id", async (c) => {
  const owner = userId(c);
  const row = await c.env.DB.prepare("SELECT * FROM decisions WHERE id = ? AND user_id = ?").bind(c.req.param("id"), owner).first<Record<string, unknown>>();
  if (!row) return c.json({ error: "决策不存在" }, 404);
  const [executions, reviews, portfolio] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM executions WHERE decision_id = ? ORDER BY executed_at").bind(c.req.param("id")).all(),
    c.env.DB.prepare("SELECT * FROM reviews WHERE decision_id = ? ORDER BY reviewed_at").bind(c.req.param("id")).all(),
    snapshotSummary(c.env.DB, String(row.snapshot_id || "") || null),
  ]);
  return c.json({ ...parseDecision(row), portfolioSummary: portfolio, executions: executions.results, reviews: reviews.results });
});

app.post("/api/decisions/:id/executions", async (c) => {
  const owner = userId(c);
  const decision = await c.env.DB.prepare("SELECT id FROM decisions WHERE id=? AND user_id=?").bind(c.req.param("id"), owner).first();
  if (!decision) return c.json({ error: "决策不存在" }, 404);
  const parsed = executionInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "成交数据不完整", issues: parsed.error.issues }, 400);
  const id = crypto.randomUUID(); const now = new Date().toISOString();
  await c.env.DB.prepare("INSERT INTO executions (id,decision_id,side,executed_at,price,quantity,fees,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)").bind(
    id, c.req.param("id"), parsed.data.side, parsed.data.executedAt, parsed.data.price, parsed.data.quantity, parsed.data.fees, parsed.data.note, now,
  ).run();
  return c.json({ id }, 201);
});

app.post("/api/decisions/:id/reviews", async (c) => {
  const owner = userId(c);
  const decision = await c.env.DB.prepare("SELECT id FROM decisions WHERE id=? AND user_id=?").bind(c.req.param("id"), owner).first();
  if (!decision) return c.json({ error: "决策不存在" }, 404);
  const parsed = reviewInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "复盘数据不完整", issues: parsed.error.issues }, 400);
  const id = crypto.randomUUID(); const now = new Date().toISOString();
  await c.env.DB.prepare("INSERT INTO reviews (id,decision_id,review_type,reviewed_at,thesis_status,outcome,lessons,next_review_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)").bind(
    id, c.req.param("id"), parsed.data.reviewType, parsed.data.reviewedAt, parsed.data.thesisStatus, parsed.data.outcome, parsed.data.lessons, parsed.data.nextReviewAt || null, now,
  ).run();
  return c.json({ id }, 201);
});

app.get("/api/decisions/:id/export", async (c) => {
  const owner = userId(c);
  const row = await c.env.DB.prepare("SELECT * FROM decisions WHERE id=? AND user_id=?").bind(c.req.param("id"), owner).first<Record<string, unknown>>();
  if (!row) return c.json({ error: "决策不存在" }, 404);
  if (row.status !== "finalized") return c.json({ error: "草稿不能作为正式记录导出" }, 409);
  const input = rowToDecisionInput(row);
  const markdown = decisionMarkdown(input, await snapshotSummary(c.env.DB, String(row.snapshot_id || "") || null), String(row.finalized_at));
  return c.body(markdown, 200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="decision-${c.req.param("id")}.md"` });
});

app.get("*", async (c) => {
  if (!c.env.ASSETS) return c.text("Investment Journal API", 200);
  const response = await c.env.ASSETS.fetch(c.req.raw);
  if (!response.headers.get("content-type")?.includes("text/html")) return response;
  const html = (await response.text()).replaceAll(
    "__OG_IMAGE__",
    `${new URL(c.req.url).origin}/og-investment-ledger.png`,
  );
  return new Response(html, { status: response.status, headers: response.headers });
});

function parseDecision(row: Record<string, unknown>) {
  return { ...row, answers: JSON.parse(String(row.answers_json || "{}")), answers_json: undefined };
}

function rowToDecisionInput(row: Record<string, unknown>) {
  return decisionInputSchema.parse({
    id: row.id, company: row.company, symbol: row.symbol, action: row.action, decisionDate: row.decision_date,
    targetWeight: row.target_weight, nextReviewAt: row.next_review_at, answers: JSON.parse(String(row.answers_json || "{}")),
  });
}

export default app;
