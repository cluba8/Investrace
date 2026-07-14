import { z } from "zod";

export const positionSchema = z.object({
  symbol: z.string().trim().min(1),
  name: z.string().trim().min(1),
  quantity: z.coerce.number().min(0),
  price: z.coerce.number().min(0),
  marketValue: z.coerce.number().min(0),
  currency: z.string().trim().min(1).default("CNY"),
  sector: z.string().trim().optional().default(""),
});

export const portfolioInputSchema = z.object({
  cashValue: z.coerce.number().min(0),
  currency: z.string().trim().min(1).default("CNY"),
  source: z.enum(["manual", "csv", "import"]).default("manual"),
  positions: z.array(positionSchema),
});

export const decisionAnswersSchema = z.object({
  thesis: z.string().default(""),
  whyNow: z.string().default(""),
  opportunityCost: z.string().default(""),
  marketContext: z.string().default(""),
  baseCase: z.string().default(""),
  downside: z.string().default(""),
  invalidation: z.string().default(""),
  discipline: z.string().default(""),
  emotion: z.string().default("平静"),
  fundingSource: z.string().default(""),
});

export const decisionInputSchema = z.object({
  id: z.string().optional(),
  company: z.string().trim().min(1),
  symbol: z.string().trim().default(""),
  action: z.enum(["buy", "add", "reduce", "sell", "hold"]),
  decisionDate: z.string().min(1),
  targetWeight: z.coerce.number().min(0).max(100).nullable().optional(),
  nextReviewAt: z.string().nullable().optional(),
  answers: decisionAnswersSchema,
});

export const executionInputSchema = z.object({
  side: z.enum(["buy", "sell"]),
  executedAt: z.string().min(1),
  price: z.coerce.number().positive(),
  quantity: z.coerce.number().positive(),
  fees: z.coerce.number().min(0).default(0),
  note: z.string().default(""),
});

export const reviewInputSchema = z.object({
  reviewType: z.enum(["periodic", "event", "exit"]),
  reviewedAt: z.string().min(1),
  thesisStatus: z.enum(["stronger", "unchanged", "weaker", "broken"]),
  outcome: z.string().trim().min(1),
  lessons: z.string().default(""),
  nextReviewAt: z.string().nullable().optional(),
});

export type PortfolioInput = z.infer<typeof portfolioInputSchema>;
export type DecisionInput = z.infer<typeof decisionInputSchema>;
export type ExecutionInput = z.infer<typeof executionInputSchema>;
export type ReviewInput = z.infer<typeof reviewInputSchema>;
