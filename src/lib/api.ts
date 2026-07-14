export type Position = { id?: string; symbol: string; name: string; quantity: number; price: number; market_value?: number; marketValue?: number; weight: number; currency: string; sector?: string };
export type Portfolio = { id: string; total_value: number; cash_value: number; currency: string; source: string; created_at: string; positions: Position[] };
export type Decision = {
  id: string; status: "draft" | "finalized"; company: string; symbol: string; action: string; decision_date: string;
  target_weight: number | null; next_review_at: string | null; finalized_at?: string | null; updated_at: string;
  answers: Record<string, string>; execution_count?: number; review_count?: number;
};
export type Bootstrap = { portfolio: Portfolio | null; decisions: Decision[] };
export type DecisionDetail = Decision & { portfolioSummary: string; executions: Array<Record<string, string | number>>; reviews: Array<Record<string, string>> };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: "请求失败" })) as { error?: string; missing?: string[] };
    throw new Error(body.missing?.length ? `${body.error}：${body.missing.join("、")}` : body.error || `请求失败 (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  bootstrap: () => request<Bootstrap>("/api/bootstrap"),
  savePortfolio: (body: unknown) => request<Portfolio>("/api/portfolio/snapshots", { method: "POST", body: JSON.stringify(body) }),
  createDecision: (body: unknown) => request<{id:string;status:string}>("/api/decisions", { method: "POST", body: JSON.stringify(body) }),
  updateDecision: (id: string, body: unknown) => request<{id:string;status:string}>(`/api/decisions/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  finalizeDecision: (id: string) => request<{id:string;status:string;markdown:string}>(`/api/decisions/${id}/finalize`, { method: "POST" }),
  decision: (id: string) => request<DecisionDetail>(`/api/decisions/${id}`),
  addExecution: (id: string, body: unknown) => request<{id:string}>(`/api/decisions/${id}/executions`, { method: "POST", body: JSON.stringify(body) }),
  addReview: (id: string, body: unknown) => request<{id:string}>(`/api/decisions/${id}/reviews`, { method: "POST", body: JSON.stringify(body) }),
};
