import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const portfolioSnapshots = sqliteTable("portfolio_snapshots", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  totalValue: real("total_value").notNull(),
  cashValue: real("cash_value").notNull(),
  currency: text("currency").notNull(),
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
});

export const snapshotPositions = sqliteTable("snapshot_positions", {
  id: text("id").primaryKey(),
  snapshotId: text("snapshot_id").notNull(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  quantity: real("quantity").notNull(),
  price: real("price").notNull(),
  marketValue: real("market_value").notNull(),
  weight: real("weight").notNull(),
  currency: text("currency").notNull(),
  sector: text("sector"),
});

export const decisions = sqliteTable("decisions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  snapshotId: text("snapshot_id"),
  status: text("status").notNull(),
  company: text("company").notNull(),
  symbol: text("symbol").notNull(),
  action: text("action").notNull(),
  decisionDate: text("decision_date").notNull(),
  targetWeight: real("target_weight"),
  questionnaireVersion: integer("questionnaire_version").notNull(),
  answersJson: text("answers_json").notNull(),
  contentHash: text("content_hash"),
  nextReviewAt: text("next_review_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  finalizedAt: text("finalized_at"),
});

export const executions = sqliteTable("executions", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull(),
  side: text("side").notNull(),
  executedAt: text("executed_at").notNull(),
  price: real("price").notNull(),
  quantity: real("quantity").notNull(),
  fees: real("fees").notNull(),
  note: text("note").notNull(),
  createdAt: text("created_at").notNull(),
});

export const reviews = sqliteTable("reviews", {
  id: text("id").primaryKey(),
  decisionId: text("decision_id").notNull(),
  reviewType: text("review_type").notNull(),
  reviewedAt: text("reviewed_at").notNull(),
  thesisStatus: text("thesis_status").notNull(),
  outcome: text("outcome").notNull(),
  lessons: text("lessons").notNull(),
  nextReviewAt: text("next_review_at"),
  createdAt: text("created_at").notNull(),
});
