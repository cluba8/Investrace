"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import NextLink from "next/link";
import { useParams as useNextParams, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFieldArray, useForm, type UseFormRegister } from "react-hook-form";
import {
  api,
  apiUrl,
  type Bootstrap,
  type Decision,
  type DecisionDetail,
  type DecisionRelation,
  type ImportedHolding,
  type InvestmentCase,
  type MarketFx,
  type MarketQuote,
  type MarketSearchResult,
  type Portfolio,
} from "./lib/api";
import {
  convertCurrencyAmount,
  isCurrencyCode,
  type CurrencyCode,
  type FxRatesPerUsd,
} from "./lib/fx";
import {
  calculatePortfolioExposure,
  EXPOSURE_ATTENTION_THRESHOLD,
  EXPOSURE_HIGH_THRESHOLD,
  type ExposureDimension,
} from "./lib/exposure";
import { PortfolioDonutChart } from "./components/portfolio-donut-chart";
import {
  DividendDragScatter,
  type DividendDragItem,
} from "./components/dividend-drag-scatter";
import { PortfolioValueHistoryChart } from "./components/portfolio-value-history-chart";
import { NumericInput } from "./components/numeric-input";
import { NotificationCenter } from "./notifications-ui";
import {
  decisionFieldProfiles,
  decisionReadiness,
} from "../packages/domain/src";

const actionLabel: Record<string, string> = {
  buy: "新建仓",
  add: "加仓",
  reduce: "减仓",
  sell: "清仓",
  hold: "继续持有",
};
const thesisLabel: Record<string, string> = {
  stronger: "增强",
  unchanged: "未变",
  weaker: "弱化",
  broken: "破裂",
};
const relationLabel: Record<DecisionRelation, string> = {
  initial: "首次判断",
  continuation: "延续原判断",
  stronger: "判断增强",
  weaker: "判断减弱",
  invalidated: "原逻辑被证伪",
  valuation: "估值原因调整",
  exit: "完全退出",
};
const relationTypesByAction: Record<
  DecisionForm["action"],
  DecisionRelation[]
> = {
  buy: ["continuation", "stronger", "valuation"],
  add: ["stronger", "continuation", "valuation"],
  reduce: ["weaker", "valuation", "continuation", "invalidated"],
  sell: ["exit", "invalidated", "valuation"],
  hold: ["continuation", "stronger", "weaker", "valuation"],
};
const FX_CLIENT_STALE_TIME = 7 * 24 * 60 * 60 * 1000;
const sectorOptions = [
  "信息技术",
  "通信服务",
  "可选消费",
  "日常消费",
  "金融",
  "医疗健康",
  "工业",
  "能源",
  "原材料",
  "公用事业",
  "房地产",
  "指数/综合型基金",
];

type CompatLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  to?: string;
  href?: string;
  params?: { decisionId?: string };
  children: ReactNode;
};
function Link({ to, href, params, children, ...props }: CompatLinkProps) {
  const destination = (href || to || "/").replace(
    "$decisionId",
    params?.decisionId || "",
  );
  return (
    <NextLink href={destination} {...props}>
      {children}
    </NextLink>
  );
}
function useNavigate() {
  const router = useRouter();
  return ({ to, params }: { to: string; params?: { decisionId?: string } }) =>
    router.push(to.replace("$decisionId", params?.decisionId || ""));
}
function useParams(_route?: unknown) {
  return useNextParams<{ decisionId: string }>();
}

function useBootstrap() {
  return useQuery({ queryKey: ["bootstrap"], queryFn: api.bootstrap });
}

export function Dashboard() {
  const { data, isLoading, error } = useBootstrap();
  const [displayCurrency, setDisplayCurrency] = useState<CurrencyCode>("CNY");
  const fxQuery = useQuery({
    queryKey: ["market-fx"],
    queryFn: api.marketFx,
    staleTime: FX_CLIENT_STALE_TIME,
  });
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState message={error?.message} />;
  const activeCases = data.investmentCases.filter(
    (item) => item.status === "active",
  ).length;
  const closedCases = data.investmentCases.filter(
    (item) => item.status === "closed",
  ).length;
  const due = data.actionQueue.filter((item) => item.type !== "draft").length;
  const overview = data.portfolio
    ? portfolioAllocation(
        data.portfolio.accounts,
        {},
        displayCurrency,
        fxQuery.data?.ratesPerUsd,
      )
    : null;
  const fxMeta = fxQuery.data
    ? `${fxQuery.data.stale ? "过期缓存" : fxQuery.data.cached ? "本周缓存" : "本周更新"} · ${quoteSourceLabel(fxQuery.data.source)} · ${quoteTimeLabel(fxQuery.data.fetchedAt)}`
    : fxQuery.isLoading
      ? "正在获取汇率"
      : "汇率暂不可用";
  return (
    <main className="page dashboard">
      <section className="metrics dashboard-metrics">
        <CountSummary
          items={[
            {
              label: "投资案例",
              value: data.investmentCases.length,
              href: "/decisions",
            },
            {
              label: "进行中",
              value: activeCases,
              href: "/decisions?status=active",
            },
            {
              label: "已结束",
              value: closedCases,
              href: "/decisions?status=closed",
            },
            { label: "待行动", value: due, href: "/actions" },
          ]}
        />
      </section>
      <div className="dashboard-grid">
        <section className="panel portfolio-panel">
          <PanelHead
            title="当前组合"
            meta={
              data.portfolio
                ? `整体资产分布 · 更新于 ${dateLabel(data.portfolio.created_at)}`
                : "整体资产分布"
            }
            action={
              <select
                className="metric-currency-select"
                aria-label="组合总价值显示币种"
                value={displayCurrency}
                onChange={(event) =>
                  setDisplayCurrency(event.target.value as CurrencyCode)
                }
              >
                <option>CNY</option>
                <option>HKD</option>
                <option>USD</option>
              </select>
            }
          />
          {data.portfolio && overview ? (
            overview.missingRate ? (
              <div className="allocation-empty">
                <h3>暂时无法汇总组合</h3>
                <p>正在获取不同币种之间的最新汇率。</p>
              </div>
            ) : overview.items.length ? (
              <div className="allocation-overview dashboard-allocation">
                <PortfolioDonutChart
                  items={overview.items}
                  currency={displayCurrency}
                  total={overview.total}
                  fxMeta={fxMeta}
                  variant="compact"
                />
              </div>
            ) : (
              <div className="allocation-empty">
                <h3>还没有可展示的资产</h3>
              </div>
            )
          ) : (
            <Empty
              title="先建立组合"
              text="记录主要持仓和现金，之后每笔决策都会自动保存当时的组合语境。"
              link="/portfolio"
              linkText="建立组合"
            />
          )}
        </section>
        <section className="panel">
          <PanelHead
            title="最近决策"
            meta="原始判断与后续记录分开保存"
            action={<Link to="/decisions/new">新建</Link>}
          />
          {data.decisions.length ? (
            <DecisionList decisions={data.decisions.slice(0, 7)} />
          ) : (
            <Empty
              title="还没有决策记录"
              text="从下一笔真实交易开始，留下未经事后改写的判断。"
              link="/decisions/new"
              linkText="开始记录"
            />
          )}
        </section>
      </div>
    </main>
  );
}

export function ActionQueuePage() {
  const { data, isLoading, error } = useBootstrap();
  const [section, setSection] = useState<"actions" | "monitoring">("actions");
  useEffect(() => {
    if (window.location.hash === "#monitoring") setSection("monitoring");
  }, []);
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState message={error?.message} />;
  const labels = {
    draft: "完成草稿",
    execution: "记录执行",
    review: "完成复盘",
    exit_review: "完成复盘",
  };
  return (
    <main className="page narrow">
      <PageTitle
        eyebrow="ACTION CENTER"
        title="待行动"
        text="处理现在需要完成的事项，并管理仍在后台等待触发的监控计划。"
      />
      <div
        className="action-center-tabs"
        role="tablist"
        aria-label="待行动分类"
      >
        <button
          type="button"
          role="tab"
          aria-selected={section === "actions"}
          className={section === "actions" ? "active" : ""}
          onClick={() => {
            setSection("actions");
            history.replaceState(null, "", location.pathname);
          }}
        >
          待处理 <span>{data.actionQueue.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "monitoring"}
          className={section === "monitoring" ? "active" : ""}
          onClick={() => {
            setSection("monitoring");
            history.replaceState(null, "", `${location.pathname}#monitoring`);
          }}
        >
          监控计划
        </button>
      </div>
      {section === "actions" ? (
        <section className="panel">
          <PanelHead
            title={`${data.actionQueue.length} 项待处理`}
            meta="按逾期状态和期限排序"
            action={<Link to="/decisions/new">新建决策</Link>}
          />
          {data.actionQueue.length ? (
            <div className="action-list">
              {data.actionQueue.map((item) =>
                item.type === "draft" ? (
                  <Link
                    to="/decisions/$decisionId/edit"
                    params={{ decisionId: item.decisionId }}
                    key={item.id}
                  >
                    <span className="action-kind">
                      {item.recordingMode === "post_trade"
                        ? "补全成交决策"
                        : labels[item.type]}
                    </span>
                    <div>
                      <b>{item.company}</b>
                      <small>
                        {item.recordingMode === "post_trade"
                          ? "成交已入账，等待补全事后决策记录"
                          : "等待完成并固化"}
                      </small>
                    </div>
                    <i>→</i>
                  </Link>
                ) : (
                  <Link
                    to="/decisions/$decisionId"
                    params={{ decisionId: item.decisionId }}
                    key={item.id}
                  >
                    <span
                      className={`action-kind ${item.overdue ? "overdue" : ""}`}
                    >
                      {labels[item.type]}
                    </span>
                    <div>
                      <b>{item.company}</b>
                      <small>
                        {item.type === "execution" && item.progress
                          ? `已执行 ${item.progress.toFixed(0)}% · `
                          : ""}
                        {item.dueAt
                          ? `${item.overdue ? "已逾期" : "截止"} ${item.dueAt}`
                          : item.type === "exit_review"
                            ? "清仓执行完成，等待总结"
                            : "等待处理"}
                      </small>
                    </div>
                    <i>→</i>
                  </Link>
                ),
              )}
            </div>
          ) : (
            <Empty
              title="目前没有待行动事项"
              text="所有正式决策都已按计划执行或安排了下一次复查。"
            />
          )}
        </section>
      ) : (
        <NotificationCenter />
      )}
    </main>
  );
}

export function DecisionRecordsPage({
  initialStatus,
}: {
  initialStatus?: string;
}) {
  const { data, isLoading, error } = useBootstrap();
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorState message={error?.message} />;
  const requestedStatus = initialStatus;
  const status =
    requestedStatus === "active" || requestedStatus === "closed"
      ? requestedStatus
      : "all";
  const active = data.investmentCases.filter(
    (item) => item.status === "active",
  ).length;
  const closed = data.investmentCases.filter(
    (item) => item.status === "closed",
  ).length;
  const filtered =
    status === "all"
      ? data.investmentCases
      : data.investmentCases.filter((item) => item.status === status);
  const panelTitle =
    status === "active"
      ? "进行中的案例"
      : status === "closed"
        ? "已结束的案例"
        : "全部投资案例";
  return (
    <main className="page narrow">
      <PageTitle
        eyebrow="INVESTMENT CASES"
        title="决策记录"
        text="以投资案例为一级目录，把同一上下文中的多次判断、调整与退出串成一条完整决策链。"
      />
      <CountSummary
        className="decision-record-summary"
        items={[
          {
            label: "全部案例",
            value: data.investmentCases.length,
            href: "/decisions",
            active: status === "all",
          },
          {
            label: "进行中",
            value: active,
            href: "/decisions?status=active",
            active: status === "active",
          },
          {
            label: "已结束",
            value: closed,
            href: "/decisions?status=closed",
            active: status === "closed",
          },
        ]}
      />
      <section className="panel case-record-panel">
        <PanelHead
          title={panelTitle}
          meta="每个案例是一条连续的决策上下文；点击链上的节点查看具体决策"
          action={<Link to="/decisions/new">新建决策</Link>}
        />
        {filtered.length ? (
          <InvestmentCaseList
            investmentCases={filtered}
            decisions={data.decisions}
          />
        ) : (
          <Empty
            title={`没有${panelTitle}`}
            text={
              status === "all"
                ? "建立第一笔决策后，系统会自动创建投资案例并持续串联后续判断。"
                : "可以点击上方其他分类查看对应案例。"
            }
            link={status === "all" ? "/decisions/new" : undefined}
            linkText={status === "all" ? "开始记录" : undefined}
          />
        )}
      </section>
    </main>
  );
}

export function InvestmentCaseDetailPage() {
  const { caseId } = useNextParams<{ caseId: string }>();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["investment-case", caseId],
    queryFn: () => api.investmentCase(caseId),
  });
  const bootstrap = useBootstrap();
  const [mode, setMode] = useState<"review" | "merge" | null>(null);
  const closeCase = useMutation({
    mutationFn: () => api.closeInvestmentCase(caseId),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["investment-case", caseId] }),
        client.invalidateQueries({ queryKey: ["bootstrap"] }),
      ]);
    },
  });
  if (query.isLoading) return <Loading />;
  if (query.error || !query.data)
    return <ErrorState message={query.error?.message} />;
  const investmentCase = query.data.investmentCase;
  const decisions = orderCaseDecisions(query.data.decisions);
  const refresh = async () => {
    setMode(null);
    await Promise.all([
      client.invalidateQueries({ queryKey: ["investment-case", caseId] }),
      client.invalidateQueries({ queryKey: ["bootstrap"] }),
    ]);
  };
  const mergeCandidates = (bootstrap.data?.investmentCases || []).filter(
    (item) => item.id !== caseId && item.status === "active",
  );
  return (
    <main className="page narrow case-detail-page">
      <NextLink className="case-back-link" href="/decisions">
        ← 全部投资案例
      </NextLink>
      <div className="case-detail-title">
        <div>
          <p className="eyebrow">INVESTMENT CASE</p>
          <InlineCaseTitle investmentCase={investmentCase} />
          <p>
            {investmentCase.instruments
              .map((item) => item.symbol)
              .join(" · ") || investmentCase.symbol}{" "}
            · 始于 {investmentCase.openedAt}
            {investmentCase.closedAt
              ? ` · 结束于 ${investmentCase.closedAt}`
              : ""}
          </p>
        </div>
        <span className={investmentCase.status}>
          {investmentCase.status === "active" ? "进行中" : "已结束"}
        </span>
      </div>
      <section className="case-tools">
        <button
          className="primary"
          type="button"
          onClick={() => setMode("review")}
        >
          ＋ 添加案例复盘
        </button>
        {investmentCase.status === "active" && mergeCandidates.length > 0 && (
          <button
            className="secondary"
            type="button"
            onClick={() => setMode("merge")}
          >
            合并其他案例
          </button>
        )}
      </section>
      {investmentCase.status === "active" && (
        <section className="panel case-close-panel">
          <div>
            <b>案例仍在进行中</b>
            <p>
              成交和计划日期不会自动结束案例。只有你确认投资逻辑已经结束，才会进入最终复盘。
            </p>
          </div>
          <button
            type="button"
            className="secondary danger"
            disabled={closeCase.isPending}
            onClick={() => {
              if (
                window.confirm(
                  `确认结束投资案例“${investmentCase.title || investmentCase.company}”？确认后将进入待复盘状态。`,
                )
              )
                closeCase.mutate();
            }}
          >
            {closeCase.isPending ? "正在结束" : "结束案例并进入复盘"}
          </button>
          {closeCase.error && <FormError error={closeCase.error} />}
        </section>
      )}
      {investmentCase.instruments.length > 1 && (
        <RecordSection
          title="案例标的"
          text={investmentCase.instruments
            .map(
              (item) =>
                `${item.name}（${item.symbol}）· ${{ primary: "主要标的", source: "资金来源", destination: "资金去向", hedge: "对冲", benchmark: "基准", watch: "观察" }[item.role]}`,
            )
            .join("\n")}
        />
      )}
      <InvestmentCaseTimeline
        currentId=""
        investmentCase={investmentCase}
        decisions={decisions}
      />
      <section className="panel case-decision-panel">
        <PanelHead
          title="决策演进"
          meta="从上到下阅读同一投资案例中的判断、调整与退出；点击任一记录查看完整内容"
        />
        {decisions.length ? (
          <div className="case-decision-list">
            {decisions.map((decision, index) => (
              <CaseDecisionRow
                decision={decision}
                index={index}
                total={decisions.length}
                key={decision.id}
              />
            ))}
          </div>
        ) : (
          <Empty title="这个案例还没有具体决策" text="返回案例列表开始记录。" />
        )}
      </section>
      <section className="panel case-review-panel">
        <PanelHead
          title="案例复盘"
          meta="复盘整个投资案例；需要时可关联某条具体决策"
        />
        {query.data.reviews.length ? (
          <CaseReviewTimeline
            reviews={query.data.reviews}
            decisions={decisions}
          />
        ) : (
          <Empty
            title="还没有案例复盘"
            text="事件复盘不会结束案例；退出复盘只在确认案例结束后使用。"
          />
        )}
      </section>
      {mode === "review" && (
        <CaseReviewModal
          investmentCase={investmentCase}
          decisions={decisions}
          onClose={() => setMode(null)}
          onSaved={refresh}
        />
      )}{" "}
      {mode === "merge" && (
        <MergeCasesModal
          investmentCase={investmentCase}
          candidates={mergeCandidates}
          onClose={() => setMode(null)}
          onSaved={refresh}
        />
      )}
    </main>
  );
}

function InlineCaseTitle({
  investmentCase,
}: {
  investmentCase: InvestmentCase;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(investmentCase.title || "");
  const reserved = [
    investmentCase.company,
    investmentCase.symbol,
    ...investmentCase.instruments.flatMap((item) => [item.name, item.symbol]),
  ].map((value) => value.trim().toLocaleLowerCase());
  const normalized = title.trim().toLocaleLowerCase();
  const invalid = title.trim().length < 2 || reserved.includes(normalized);
  const mutation = useMutation({
    mutationFn: () => api.renameInvestmentCase(investmentCase.id, title.trim()),
    onSuccess: async () => {
      setEditing(false);
      await Promise.all([
        client.invalidateQueries({
          queryKey: ["investment-case", investmentCase.id],
        }),
        client.invalidateQueries({ queryKey: ["bootstrap"] }),
      ]);
    },
  });
  const cancel = () => {
    setTitle(investmentCase.title || "");
    setEditing(false);
  };
  if (!editing)
    return (
      <button
        type="button"
        className="inline-case-title"
        title="点击重命名案例"
        onClick={() => setEditing(true)}
      >
        <span className="case-title-heading">
          {investmentCase.title || investmentCase.company}
        </span>
        <small>点击重命名</small>
      </button>
    );
  return (
    <div className="inline-case-title-editor">
      <input
        autoFocus
        aria-label="案例名称"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !invalid) {
            event.preventDefault();
            mutation.mutate();
          }
          if (event.key === "Escape") cancel();
        }}
      />
      <button
        type="button"
        aria-label="保存案例名称"
        disabled={invalid || mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        ✓
      </button>
      <button type="button" aria-label="取消重命名" onClick={cancel}>
        ×
      </button>
      {reserved.includes(normalized) && (
        <small className="error-text">不能直接使用标的名称或代码</small>
      )}
      {mutation.error && (
        <small className="error-text">{mutation.error.message}</small>
      )}
    </div>
  );
}

function CaseReviewTimeline({
  reviews,
  decisions,
}: {
  reviews: Array<{
    id: string;
    decision_id: string | null;
    review_type: string;
    reviewed_at: string;
    thesis_status: string;
    outcome: string;
    lessons: string;
    judgment_score: number;
    execution_score: number;
    result_score: number;
    luck_score: number;
  }>;
  decisions: Decision[];
}) {
  const decisionMap = new Map(decisions.map((item) => [item.id, item]));
  return (
    <div className="timeline case-review-timeline">
      {reviews.map((review) => {
        const related = review.decision_id
          ? decisionMap.get(review.decision_id)
          : null;
        return (
          <div key={review.id}>
            <i />
            <small>
              {review.reviewed_at} ·{" "}
              {review.review_type === "exit"
                ? "退出复盘"
                : review.review_type === "event"
                  ? "事件复盘"
                  : "定期复盘"}
              {related
                ? ` · 关联 ${related.decision_date} ${related.symbol}`
                : ""}
            </small>
            <b>论文{thesisLabel[review.thesis_status]}</b>
            <p>
              {review.outcome}
              {review.lessons ? `\n${review.lessons}` : ""}
            </p>
            <small>
              判断 {review.judgment_score} / 执行 {review.execution_score} /
              结果 {review.result_score} / 运气 {review.luck_score}
            </small>
          </div>
        );
      })}
    </div>
  );
}

function CaseReviewModal({
  investmentCase,
  decisions,
  onClose,
  onSaved,
}: {
  investmentCase: InvestmentCase;
  decisions: Decision[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const draftKey = `investrace:case-review-draft:${investmentCase.id}`;
  const { register, handleSubmit, watch, reset } = useForm<
    Record<string, unknown>
  >({
    defaultValues: {
      reviewType: "event",
      reviewedAt: today(),
      thesisStatus: "unchanged",
      nextAction: "observe",
      judgmentScore: 3,
      executionScore: 3,
      resultScore: 3,
      luckScore: 3,
    },
  });
  const reviewType = watch("reviewType");
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(draftKey);
      if (saved) {
        const draft = JSON.parse(saved) as Record<string, unknown>;
        for (const key of [
          "judgmentScore",
          "executionScore",
          "resultScore",
          "luckScore",
        ]) {
          const score = Number(draft[key]);
          draft[key] = score >= 1 && score <= 5 ? score : 3;
        }
        reset(draft);
      }
    } catch {
      /* 损坏或不可用的本地暂存不阻塞表单 */
    }
  }, [draftKey, reset]);
  useEffect(() => {
    const subscription = watch((values) => {
      try {
        window.localStorage.setItem(draftKey, JSON.stringify(values));
      } catch {
        /* 浏览器拒绝本地存储时继续允许填写 */
      }
    });
    return () => subscription.unsubscribe();
  }, [draftKey, watch]);
  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.addCaseReview(investmentCase.id, body),
    onSuccess: () => {
      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        /* 保存已成功，清理失败不影响结果 */
      }
      onSaved();
    },
  });
  return (
    <div className="modal-backdrop">
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="添加案例复盘"
        onSubmit={handleSubmit((body) => mutation.mutate(body))}
      >
        <button type="button" className="modal-close" onClick={onClose}>
          ×
        </button>
        <p className="eyebrow">CASE REVIEW</p>
        <h2>添加案例复盘</h2>
        <AdaptivePrompt text="这条记录归属于整个投资案例。填写内容会自动暂存在当前浏览器；关闭或刷新后重新打开仍会恢复，成功保存后才会清除。" />
        <div className="form-grid">
          <Field label="复盘类型">
            <select {...register("reviewType")}>
              <option value="periodic">定期复盘</option>
              <option value="event">事件复盘</option>
              {investmentCase.status === "closed" && (
                <option value="exit">退出复盘</option>
              )}
            </select>
          </Field>
          <Field label="关联决策（可选）">
            <select
              defaultValue=""
              {...register("decisionId", {
                setValueAs: (value) => value || null,
              })}
            >
              <option value="">不关联具体决策</option>
              {decisions
                .filter((item) => item.status !== "draft")
                .map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.decision_date} · {item.symbol} ·{" "}
                    {actionLabel[item.action]}
                    {item.status === "failed"
                      ? "（执行失败）"
                      : item.status === "voided"
                        ? "（已作废）"
                        : ""}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="论文状态">
            <select {...register("thesisStatus")}>
              <option value="stronger">增强</option>
              <option value="unchanged">未变</option>
              <option value="weaker">弱化</option>
              <option value="broken">破裂</option>
            </select>
          </Field>
          <Field label="下一步动作">
            <select {...register("nextAction")}>
              <option value="observe">继续观察</option>
              <option value="hold">继续持有</option>
              <option value="add">考虑加仓</option>
              <option value="reduce">考虑减仓</option>
              <option value="exit">退出</option>
            </select>
          </Field>
          <Field label="复盘日期">
            <input type="date" {...register("reviewedAt")} />
          </Field>
          <Field label="下次复查（退出复盘可不填）">
            <input type="date" {...register("nextReviewAt")} />
          </Field>
        </div>
        <Field label="发生了什么？">
          <textarea rows={5} {...register("outcome")} />
        </Field>
        <Field label="学到了什么？">
          <textarea rows={4} {...register("lessons")} />
        </Field>
        <h3>分项评分（1–5）</h3>
        <div className="score-grid">
          {[
            ["judgmentScore", "判断质量"],
            ["executionScore", "执行质量"],
            ["resultScore", "结果质量"],
            ["luckScore", "运气影响"],
          ].map(([name, label]) => (
            <Field label={label} key={name}>
              <select
                {...register(name, { setValueAs: (value) => Number(value) })}
              >
                {[1, 2, 3, 4, 5].map((score) => (
                  <option value={score} key={score}>
                    {score} 分
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </div>
        {reviewType !== "exit" && (
          <p className="form-note">定期和事件复盘需要安排下一次复查日期。</p>
        )}
        {mutation.error && <FormError error={mutation.error} />}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            稍后继续
          </button>
          <button className="primary" disabled={mutation.isPending}>
            {mutation.isPending ? "正在保存" : "保存案例复盘"}
          </button>
        </div>
      </form>
    </div>
  );
}

function MergeCasesModal({
  investmentCase,
  candidates,
  onClose,
  onSaved,
}: {
  investmentCase: InvestmentCase;
  candidates: InvestmentCase[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState(
    investmentCase.title || investmentCase.company,
  );
  const [caseType, setCaseType] =
    useState<InvestmentCase["caseType"]>("rotation");
  const [roles, setRoles] = useState<Record<string, string>>(
    Object.fromEntries(
      investmentCase.instruments.map((item) => [
        canonicalClientSymbol(item.symbol),
        item.role,
      ]),
    ),
  );
  const selectedCases = candidates.filter((item) => selected.includes(item.id));
  const instruments = [
    ...investmentCase.instruments,
    ...selectedCases.flatMap((item) => item.instruments),
  ].filter(
    (item, index, all) =>
      all.findIndex(
        (other) =>
          canonicalClientSymbol(other.symbol) ===
          canonicalClientSymbol(item.symbol),
      ) === index,
  );
  const mutation = useMutation({
    mutationFn: () =>
      api.mergeInvestmentCases(investmentCase.id, {
        sourceCaseIds: selected,
        title,
        caseType,
        instrumentRoles: roles,
        confirmed: true,
      }),
    onSuccess: onSaved,
  });
  const submit = () => {
    if (!selected.length) return;
    if (
      window.confirm(
        `确认把 ${selectedCases.map((item) => `“${item.title || item.company}”`).join("、")} 合并到“${title}”？所有原始决策和成交记录都会保留。`,
      )
    )
      mutation.mutate();
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="modal-close" onClick={onClose}>
          ×
        </button>
        <p className="eyebrow">MERGE CASES</p>
        <h2>合并投资案例</h2>
        <AdaptivePrompt text="合并只改变案例归属和案例级结构；原决策、成交、复盘内容及其 ID 不会被删除或改写。目前只允许合并进行中的案例。" />
        <Field label="选择要并入的案例">
          {" "}
          <div className="merge-case-list">
            {candidates.map((item) => (
              <label className="checkbox-line" key={item.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(item.id)}
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked
                        ? [...current, item.id]
                        : current.filter((id) => id !== item.id),
                    )
                  }
                />
                <span>
                  <b>{item.title || item.company}</b>
                  <small>
                    {item.instruments
                      .map((entry) => entry.symbol)
                      .join(" · ") || item.symbol}
                  </small>
                </span>
              </label>
            ))}
          </div>
        </Field>
        <div className="form-grid">
          <Field label="合并后案例名称">
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <Field label="案例类型">
            <select
              value={caseType}
              onChange={(event) =>
                setCaseType(event.target.value as InvestmentCase["caseType"])
              }
            >
              <option value="rotation">多标的换仓</option>
              <option value="basket">一篮子配置</option>
              <option value="pair_trade">配对交易</option>
              <option value="hedge">主仓与对冲</option>
              <option value="event">事件组合</option>
              <option value="other">其他多标的案例</option>
            </select>
          </Field>
        </div>
        {selected.length > 0 && (
          <div className="merge-role-list">
            <h3>案例标的角色</h3>
            {instruments.map((item) => (
              <div key={item.symbol}>
                <span>
                  {item.name}（{item.symbol}）
                </span>
                <select
                  value={roles[canonicalClientSymbol(item.symbol)] || item.role}
                  onChange={(event) =>
                    setRoles((current) => ({
                      ...current,
                      [canonicalClientSymbol(item.symbol)]: event.target.value,
                    }))
                  }
                >
                  <option value="primary">主要标的</option>
                  <option value="source">资金来源</option>
                  <option value="destination">资金去向</option>
                  <option value="hedge">对冲</option>
                  <option value="benchmark">基准</option>
                  <option value="watch">观察</option>
                </select>
              </div>
            ))}
          </div>
        )}
        {mutation.error && <FormError error={mutation.error} />}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!selected.length || !title.trim() || mutation.isPending}
            onClick={submit}
          >
            {mutation.isPending ? "正在合并" : "确认合并"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function PortfolioPage() {
  const client = useQueryClient();
  const { data } = useBootstrap();
  const imageInput = useRef<HTMLInputElement>(null);
  const [viewMode, setViewMode] = useState<"chart" | "list">("chart");
  const [overviewCurrency, setOverviewCurrency] = useState<CurrencyCode>("CNY");
  const [importRows, setImportRows] = useState<
    Array<ImportedHolding & { include: boolean }>
  >([]);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importAccount, setImportAccount] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const defaults = useMemo(
    () => ({
      currency: data?.portfolio?.currency || "CNY",
      source: "manual",
      accounts: (data?.portfolio?.accounts?.length
        ? data.portfolio.accounts
        : [
            {
              account_key: "legacy",
              name: "原有账户",
              cash_value: data?.portfolio?.cash_value || 0,
              cash_currency: data?.portfolio?.currency || "CNY",
              positions: data?.portfolio?.positions || [],
            },
          ]
      ).map((account) => ({
        accountKey: account.account_key,
        name: account.name,
        cashValue: account.cash_value,
        cashCurrency: account.cash_currency,
        positions: account.positions.map((p) => ({
          symbol: p.symbol,
          name: p.name,
          quantity: p.quantity,
          costPrice: p.cost_price ?? p.costPrice ?? "",
          price: p.price,
          quoteMode: p.quote_mode ?? p.quoteMode ?? "automatic",
          currency: p.currency,
          sector: p.sector || "",
        })),
      })),
    }),
    [data],
  );
  const {
    register,
    control,
    handleSubmit,
    watch,
    reset,
    setValue,
    formState: { isDirty },
  } = useForm({ defaultValues: defaults });
  const snapshotId = data?.portfolio?.id;
  useEffect(() => {
    reset(defaults);
  }, [snapshotId, reset]);
  const {
    fields: accountFields,
    append: appendAccount,
    remove: removeAccount,
  } = useFieldArray({ control, name: "accounts" });
  const values = watch();
  const portfolioPositions = (values.accounts || []).flatMap(
    (account) => account.positions || [],
  );
  const manualPriceCount = portfolioPositions.filter(
    (position) => position.quoteMode === "manual",
  ).length;
  const symbols = [
    ...new Set(
      portfolioPositions
        .filter((position) => position.quoteMode !== "manual")
        .map((position) => position.symbol.trim())
        .filter(Boolean),
    ),
  ].sort();
  const capabilities = useQuery({
    queryKey: ["market-capabilities"],
    queryFn: api.marketCapabilities,
    staleTime: 30_000,
  });
  const quoteQuery = useQuery({
    queryKey: ["market-quotes", symbols.join(",")],
    queryFn: () => api.marketQuotes(symbols),
    enabled:
      symbols.length > 0 && capabilities.data?.capabilities.quotes === true,
    refetchInterval: 30_000,
  });
  const fxQuery = useQuery({
    queryKey: ["market-fx"],
    queryFn: api.marketFx,
    staleTime: FX_CLIENT_STALE_TIME,
  });
  const historyQuery = useQuery({
    queryKey: ["portfolio-history"],
    queryFn: api.portfolioHistory,
  });
  const exposureQuery = useQuery({
    queryKey: ["exposure-profiles"],
    queryFn: api.exposureProfiles,
  });
  const quoteMap = useMemo(
    () =>
      Object.fromEntries(
        (quoteQuery.data?.quotes || []).map((quote) => [
          quote.symbol.trim().toUpperCase(),
          quote,
        ]),
      ),
    [quoteQuery.data],
  );
  const overviewAllocation = portfolioAllocation(
    values.accounts || [],
    quoteMap,
    overviewCurrency,
    fxQuery.data?.ratesPerUsd,
  );
  const dailyPerformance = portfolioDailyPerformance(
    values.accounts || [],
    quoteMap,
    overviewCurrency,
    fxQuery.data?.ratesPerUsd,
    overviewAllocation.total,
  );
  const quoteStatus = useMemo(() => {
    const quotes = Object.values(quoteMap);
    const successful = quotes.filter((quote) => quote.status === "available");
    return {
      quotes,
      successful,
      failed: quotes.filter((quote) => quote.status !== "available"),
      realtime: successful.filter((quote) => quote.priceMode === "realtime"),
      cached: successful.filter((quote) => quote.priceMode === "cached"),
    };
  }, [quoteMap]);
  const quoteSummary =
    !symbols.length && manualPriceCount
      ? `手动价格 ${manualPriceCount} 项 · 不自动刷新`
      : capabilities.data && !capabilities.data.capabilities.quotes
      ? "自动行情未启用 · 使用手工现价"
      : quoteStatus.quotes.length
        ? `成功 ${quoteStatus.successful.length} 项 · 失败 ${quoteStatus.failed.length} 项`
        : "等待数据提供方";
  const marketUnavailable = Boolean(
    symbols.length > 0 &&
      (capabilities.error ||
        quoteQuery.error ||
        capabilities.data?.available === false ||
        capabilities.data?.capabilities.quotes === false ||
        quoteQuery.data?.quotes.some((quote) => quote.status !== "available")),
  );
  useEffect(() => {
    (values.accounts || []).forEach((account, accountIndex) =>
      (account.positions || []).forEach((position, positionIndex) => {
        if (position.quoteMode === "manual") return;
        const quote = quoteMap[position.symbol.trim().toUpperCase()];
        const latest =
          quote?.status === "available"
            ? Number(quote.price)
            : Number(position.price || 0);
        if (quote?.status === "available" && Number(position.price) !== latest)
          setValue(
            `accounts.${accountIndex}.positions.${positionIndex}.price`,
            latest,
            { shouldDirty: false },
          );
      }),
    );
  }, [quoteMap, setValue, values.accounts]);
  const mutation = useMutation({
    mutationFn: (body: typeof defaults) =>
      api.savePortfolio({
        ...body,
        accounts: body.accounts.map((account) => ({
          ...account,
          positions: account.positions.map((item) => ({
            ...item,
            currency: inferCurrency(
              item.symbol,
              item.currency || account.cashCurrency,
            ),
          })),
        })),
      }),
    onMutate: () => setSaveMessage(""),
    onSuccess: async () => {
      setImportMessage("");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["bootstrap"] }),
        client.invalidateQueries({ queryKey: ["portfolio-history"] }),
      ]);
      setSaveMessage("新组合快照已保存");
    },
  });
  const imageImport = useMutation({
    mutationFn: api.importPortfolioImage,
    onSuccess: (result) => {
      setImportRows(
        result.positions.map((item) => ({ ...item, include: true })),
      );
      setImportWarnings(result.warnings);
      setImportAccount(0);
      setImportOpen(true);
    },
    onError: (error) =>
      setImportMessage(error instanceof Error ? error.message : "截图识别失败"),
  });
  const chooseImage = (file?: File) => {
    if (!file) return;
    setImportMessage("");
    imageImport.mutate(file);
    if (imageInput.current) imageInput.current.value = "";
  };
  const applyImageImport = () => {
    const selected = importRows.filter((item) => item.include && item.symbol);
    const account = values.accounts?.[importAccount];
    if (!account || !selected.length) return;
    const merged = [...(account.positions || [])];
    for (const item of selected) {
      const position = {
        symbol: item.symbol,
        name: item.name || item.symbol,
        quantity: Number(item.quantity || 0),
        costPrice: item.costPrice ?? "",
        price: Number(item.price || 0),
        quoteMode: "automatic" as const,
        currency:
          item.currency || inferCurrency(item.symbol, account.cashCurrency),
        sector: "",
      };
      const existing = merged.findIndex(
        (entry) =>
          canonicalClientSymbol(entry.symbol) ===
          canonicalClientSymbol(item.symbol),
      );
      if (existing >= 0)
        merged[existing] = { ...merged[existing], ...position };
      else merged.push(position);
    }
    setValue(`accounts.${importAccount}.positions`, merged, {
      shouldDirty: true,
    });
    setImportOpen(false);
    setImportMessage(
      `已把 ${selected.length} 项识别结果填入 ${account.name || "所选券商"}，保存前请核对数量和成本价。`,
    );
  };
  useEffect(() => {
    if (isDirty) setSaveMessage("");
  }, [isDirty]);
  const cancelChanges = () => {
    reset(defaults);
    mutation.reset();
    setImportMessage("");
    setSaveMessage("");
    setImportOpen(false);
  };
  const fxMeta = fxQuery.data
    ? `${fxQuery.data.stale ? "过期缓存" : fxQuery.data.cached ? "本周缓存" : "本周更新"} · ${quoteSourceLabel(fxQuery.data.source)} · ${quoteTimeLabel(fxQuery.data.fetchedAt)}`
    : fxQuery.isLoading
      ? "正在获取汇率"
      : "汇率暂不可用";
  return (
    <main className="page narrow">
      <PageTitle
        eyebrow="PORTFOLIO CONTEXT"
        title="持仓"
        text="保存后生成新的组合快照；过去决策引用的旧快照不会改变。"
      />
      <form
        className="portfolio-form"
        suppressHydrationWarning
        onSubmit={handleSubmit((body) => mutation.mutate(body))}
      >
        <input type="hidden" {...register("currency")} />
        <section className="sheet portfolio-overview-card">
          <div className="overview-card-head">
            <div>
              <p className="eyebrow">PORTFOLIO OVERVIEW</p>
              <h2>组合总览</h2>
              <span>所有券商的同一标的已合并计算</span>
            </div>
            <div className="overview-card-total">
              <b>
                {overviewAllocation.missingRate
                  ? "等待汇率"
                  : money(overviewAllocation.total, overviewCurrency)}
              </b>
              <select
                suppressHydrationWarning
                aria-label="组合总览展示币种"
                value={overviewCurrency}
                onChange={(event) =>
                  setOverviewCurrency(event.target.value as CurrencyCode)
                }
              >
                <option>CNY</option>
                <option>HKD</option>
                <option>USD</option>
              </select>
            </div>
          </div>
          {overviewAllocation.missingRate ? (
            <div className="allocation-empty">
              <h3>暂时无法汇总全部账户</h3>
              <p>正在获取不同币种之间的最新汇率。</p>
            </div>
          ) : overviewAllocation.items.length ? (
            <PortfolioDonutChart
              items={overviewAllocation.items}
              currency={overviewCurrency}
              total={overviewAllocation.total}
              fxMeta={fxMeta}
              variant="overview"
            />
          ) : (
            <div className="allocation-empty">
              <h3>还没有可展示的资产</h3>
              <p>进入列表模式添加券商持仓或现金。</p>
            </div>
          )}
        </section>
        <PortfolioValueHistoryChart
          items={historyQuery.data?.items || []}
          currency={overviewCurrency}
          rates={fxQuery.data?.ratesPerUsd}
          liveValue={
            overviewAllocation.missingRate
              ? undefined
              : overviewAllocation.total
          }
          liveAt={
            quoteQuery.data?.fetchedAt ||
            data?.portfolio?.quotes_updated_at ||
            data?.portfolio?.created_at
          }
          dailyAmount={dailyPerformance?.amount}
          dailyPercent={dailyPerformance?.percent}
          loading={historyQuery.isLoading}
          error={Boolean(historyQuery.error)}
        />
        <PortfolioRiskExposure
          accounts={values.accounts || []}
          quotes={quoteMap}
          currency={overviewCurrency}
          rates={fxQuery.data?.ratesPerUsd}
          fxError={Boolean(fxQuery.error)}
          profiles={exposureQuery.data}
        />
        <section className="sheet portfolio-sheet">
          <div className="sheet-head">
            <div>
              <span>01</span>
              <h2>券商账户</h2>
            </div>
            <div className="sheet-tools">
              <input
                ref={imageInput}
                className="visually-hidden"
                type="file"
                accept="image/png,image/jpeg,image/heic,image/heif,image/avif"
                onChange={(event) => chooseImage(event.target.files?.[0])}
              />
              {viewMode === "list" && (
                <>
                  <button
                    className="button-small button-outline"
                    type="button"
                    disabled={imageImport.isPending}
                    onClick={() => imageInput.current?.click()}
                  >
                    {imageImport.isPending ? "正在识别…" : "截图导入"}
                  </button>
                  <button
                    className="button-small"
                    type="button"
                    onClick={() =>
                      appendAccount({
                        accountKey: clientId(),
                        name: "",
                        cashValue: 0,
                        cashCurrency: "CNY",
                        positions: [],
                      })
                    }
                  >
                    ＋ 添加券商
                  </button>
                </>
              )}
              <button
                className="button-small portfolio-global-view"
                type="button"
                onClick={() =>
                  setViewMode((mode) => (mode === "chart" ? "list" : "chart"))
                }
              >
                {viewMode === "chart" ? "查看明细" : "查看饼图"}
              </button>
            </div>
          </div>
          {importMessage && (
            <div className="inline-message portfolio-import-message">
              {importMessage}
            </div>
          )}
          <div
            className={`broker-list ${viewMode === "chart" ? "broker-chart-grid" : "broker-list-stack"}`}
          >
            {accountFields.map((field, index) => (
              <BrokerAccountEditor
                key={field.id}
                mode={viewMode}
                accountIndex={index}
                control={control}
                register={register}
                setValue={setValue}
                values={values.accounts?.[index]}
                quotes={quoteMap}
                fx={fxQuery.data}
                fxError={Boolean(fxQuery.error)}
                removeAccount={() => removeAccount(index)}
                canRemove={accountFields.length > 1}
              />
            ))}
          </div>
          {saveMessage && <div className="inline-message">{saveMessage}</div>}
          {mutation.error && <FormError error={mutation.error} />}{" "}
          {(isDirty || mutation.isPending) && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={mutation.isPending}
                onClick={cancelChanges}
              >
                取消更改
              </button>
              <button className="primary" disabled={mutation.isPending}>
                {mutation.isPending ? "正在保存" : "保存新快照"}
              </button>
            </div>
          )}
        </section>
      </form>
      <DividendPanel
        portfolio={data?.portfolio || null}
        fx={fxQuery.data}
        quotes={quoteMap}
      />
      <CashLedgerPanel
        accounts={data?.portfolio?.accounts || []}
        items={data?.cashLedger || []}
        onSaved={() => client.invalidateQueries({ queryKey: ["bootstrap"] })}
      />
      <div
        className={`market-status-corner ${marketUnavailable ? "unavailable" : ""}`}
        tabIndex={0}
        role="status"
        aria-label={`行情状态：${quoteSummary}`}
      >
        <i />
        <span>
          {!symbols.length && manualPriceCount
            ? quoteSummary
            : capabilities.data && !capabilities.data.capabilities.quotes
            ? "自动行情未启用"
            : quoteQuery.data
              ? `行情 ${quoteSummary}${quoteQuery.isFetching ? " · 刷新中" : ""}`
              : capabilities.data?.available === false
                ? "数据提供方离线"
                : "等待数据提供方"}
        </span>
        {quoteStatus.quotes.length > 0 && (
          <div className="market-status-tooltip" role="tooltip">
            <header>
              <b>行情获取明细</b>
              <small>
                更新于 {readableTimestamp(quoteQuery.data?.fetchedAt)}
              </small>
            </header>
            <MarketStatusGroup title="实时" items={quoteStatus.realtime} />
            <MarketStatusGroup title="缓存" items={quoteStatus.cached} />
            <MarketStatusGroup title="失败" items={quoteStatus.failed} />
          </div>
        )}
      </div>
      {importOpen && (
        <PortfolioImagePreview
          accounts={values.accounts || []}
          rows={importRows}
          warnings={importWarnings}
          accountIndex={importAccount}
          setAccountIndex={setImportAccount}
          setRows={setImportRows}
          onClose={() => setImportOpen(false)}
          onApply={applyImageImport}
        />
      )}
    </main>
  );
}

function DividendPanel({
  portfolio,
  fx,
  quotes,
}: {
  portfolio: Portfolio | null;
  fx?: MarketFx;
  quotes: Record<string, MarketQuote>;
}) {
  const year = new Date().getFullYear();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["dividends", year],
    queryFn: () => api.dividends(year),
    enabled: Boolean(portfolio),
  });
  const [mode, setMode] = useState<"record" | "forecast" | null>(null);
  const marketRefresh = useMutation({
    mutationFn: () => api.refreshDividends({ year }),
    onSuccess: async () =>
      client.invalidateQueries({ queryKey: ["dividends", year] }),
  });
  const refresh = async () => {
    setMode(null);
    await client.invalidateQueries({ queryKey: ["dividends", year] });
  };
  const totals = (values: Record<string, number>) => {
    let total = 0;
    for (const [currency, value] of Object.entries(values)) {
      if (!value) continue;
      const converted = convertCurrencyAmount(
        value,
        currency,
        "CNY",
        fx?.ratesPerUsd,
      );
      if (converted == null) return "等待汇率";
      total += converted;
    }
    return money(total, "CNY");
  };
  if (!portfolio)
    return (
      <section className="sheet dividend-panel">
        <div className="sheet-head">
          <div>
            <span>02</span>
            <h2>股息</h2>
          </div>
        </div>
        <p className="muted">先建立持仓后，才能记录和推算股息。</p>
      </section>
    );
  const data = query.data;
  const projections = [...(data?.projections || [])].sort((left, right) => {
    const leftCny =
      convertCurrencyAmount(
        left.annualEstimatedAmount,
        left.currency,
        "CNY",
        fx?.ratesPerUsd,
      ) ?? left.annualEstimatedAmount;
    const rightCny =
      convertCurrencyAmount(
        right.annualEstimatedAmount,
        right.currency,
        "CNY",
        fx?.ratesPerUsd,
      ) ?? right.annualEstimatedAmount;
    return (
      rightCny - leftCny || left.company.localeCompare(right.company, "zh-CN")
    );
  });
  const annualDividendCny = data
    ? Object.entries(data.annualEstimatedByCurrency).reduce<number | null>(
        (total, [currency, amount]) => {
          if (total == null) return null;
          const converted = convertCurrencyAmount(
            amount,
            currency,
            "CNY",
            fx?.ratesPerUsd,
          );
          return converted == null ? null : total + converted;
        },
        0,
      )
    : null;
  const dividendChartValues = projections.map((item) => ({
    item,
    value: convertCurrencyAmount(
      item.annualEstimatedAmount,
      item.currency,
      "CNY",
      fx?.ratesPerUsd,
    ),
  }));
  const dividendChartReady = dividendChartValues.every(
    (entry) => entry.value != null,
  );
  const dividendChartTotal = dividendChartValues.reduce(
    (total, entry) => total + (entry.value || 0),
    0,
  );
  const dividendChartItems = dividendChartValues
    .filter(
      (entry): entry is typeof entry & { value: number } =>
        entry.value != null && entry.value > 0,
    )
    .map(({ item, value }) => ({
      key: item.symbol,
      name: item.company,
      symbol: item.symbol,
      value,
      percent: dividendChartTotal > 0 ? (value / dividendChartTotal) * 100 : 0,
    }));
  const unavailableEstimateCount = projections.filter(
    (item) => item.annualEstimatedAmount <= 0,
  ).length;
  const positionValueCnyBySymbol = new Map<string, number>();
  let investedValueCny: number | null = 0;
  for (const position of portfolio.accounts.flatMap(
    (account) => account.positions,
  )) {
    if (investedValueCny == null) break;
    const quote = quotes[canonicalClientSymbol(position.symbol)];
    const price =
      position.quote_mode !== "manual" &&
      position.quoteMode !== "manual" &&
      quote?.status === "available" &&
      quote.price != null
        ? quote.price
        : position.price;
    const converted = convertCurrencyAmount(
      position.quantity * price * (position.contract_multiplier ?? position.contractMultiplier ?? 1),
      position.currency,
      "CNY",
      fx?.ratesPerUsd,
    );
    if (converted == null) {
      investedValueCny = null;
      break;
    }
    const symbol = canonicalClientSymbol(position.symbol);
    positionValueCnyBySymbol.set(
      symbol,
      (positionValueCnyBySymbol.get(symbol) || 0) + converted,
    );
    investedValueCny += converted;
  }
  const portfolioDividendYield =
    annualDividendCny != null &&
    investedValueCny != null &&
    investedValueCny > 0
      ? (annualDividendCny / investedValueCny) * 100
      : null;
  const dividendDragItems: DividendDragItem[] =
    portfolioDividendYield == null || investedValueCny == null
      ? []
      : projections.flatMap((item) => {
          const marketValueCny =
            positionValueCnyBySymbol.get(canonicalClientSymbol(item.symbol)) ||
            0;
          const annualCny = convertCurrencyAmount(
            item.annualEstimatedAmount,
            item.currency,
            "CNY",
            fx?.ratesPerUsd,
          );
          if (marketValueCny <= 0 || annualCny == null) return [];
          const weight = (marketValueCny / investedValueCny) * 100;
          const estimateAvailable =
            item.hasBaseline ||
            item.announcements.length > 0 ||
            item.actualStatus === "recorded" ||
            item.actualStatus === "calculated";
          const dividendYield = estimateAvailable
            ? (annualCny / marketValueCny) * 100
            : 0;
          return [
            {
              symbol: item.symbol,
              name: item.company,
              weight,
              dividendYield,
              impact: estimateAvailable
                ? (weight / 100) * (dividendYield - portfolioDividendYield)
                : 0,
              marketValueCny,
              annualDividendCny: annualCny,
              estimateAvailable,
            },
          ];
        });
  return (
    <section className="sheet dividend-panel">
      <div className="sheet-head">
        <div>
          <span>02</span>
          <h2>股息记录与推算</h2>
        </div>
        <div className="sheet-tools">
          <button
            type="button"
            className="button-small button-outline"
            disabled={marketRefresh.isPending || !data?.marketDataConfigured}
            onClick={() => marketRefresh.mutate()}
          >
            {marketRefresh.isPending ? "正在刷新…" : "刷新 MarketCow 数据"}
          </button>
          <button
            type="button"
            className="button-small button-outline"
            onClick={() => setMode("forecast")}
          >
            ＋ 手工补充依据
          </button>
          <button
            type="button"
            className="button-small"
            onClick={() => setMode("record")}
          >
            ＋ 记录到账
          </button>
        </div>
      </div>
      <p className="form-note">
        今年已入账优先使用券商到账记录；没有记录时，按股权登记日的历史持仓与每股股息计算，税费暂按
        0。全年估算覆盖 1 月 1 日至 12 月 30
        日，包含已入账、剩余已公告和未公告推算。整体仓位股息率以当前证券持仓市值为分母，不包含现金。
      </p>
      {marketRefresh.error && <FormError error={marketRefresh.error} />}{" "}
      {query.isLoading ? (
        <Loading />
      ) : query.error ? (
        <FormError error={query.error} />
      ) : (
        data && (
          <>
            <div className="dividend-summary">
              <div>
                <small>{year} 已到账</small>
                <b>{totals(data.actualByCurrency)}</b>
              </div>
              <div>
                <small>剩余已公告</small>
                <b>{totals(data.confirmedByCurrency)}</b>
              </div>
              <div>
                <small>全年估算</small>
                <b>{totals(data.annualEstimatedByCurrency)}</b>
              </div>
              <div>
                <small>整体仓位股息率</small>
                <b>
                  {portfolioDividendYield == null
                    ? "等待完整数据"
                    : `${portfolioDividendYield.toFixed(2)}%`}
                </b>
              </div>
            </div>
            {dividendChartReady && dividendChartItems.length ? (
              <div className="dividend-visual-grid">
                <div className="dividend-chart">
                  <PortfolioDonutChart
                    items={dividendChartItems}
                    currency="CNY"
                    total={dividendChartTotal}
                    fxMeta={`全年估算 · 截至 ${year} 年 12 月 30 日 · 全部折算为人民币`}
                    variant="overview"
                  />
                  {unavailableEstimateCount > 0 && (
                    <p className="muted">
                      另有 {unavailableEstimateCount}{" "}
                      个标的暂无可用全年估算，未进入饼图。
                    </p>
                  )}
                </div>
                {portfolioDividendYield != null &&
                  dividendDragItems.length > 0 && (
                    <DividendDragScatter
                      items={dividendDragItems}
                      portfolioYield={portfolioDividendYield}
                    />
                  )}
              </div>
            ) : projections.length ? (
              <div className="allocation-empty">
                <h3>暂时无法绘制股息饼图</h3>
                <p>
                  {dividendChartReady
                    ? "当前标的尚无大于 0 的全年股息估算。"
                    : "正在等待跨币种汇率。"}
                </p>
              </div>
            ) : (
              <p className="muted">当前没有可推算的持仓。</p>
            )}
            {data.records.length > 0 && (
              <div className="dividend-record-list">
                <h3>实际到账</h3>
                {data.records.map((item) => (
                  <div key={item.id}>
                    <span>
                      <b>{item.company}</b>
                      <small>
                        {new Date(item.paidAt).toLocaleDateString("zh-CN")} ·{" "}
                        {item.shares} 股 ·{" "}
                        {portfolio.accounts.find(
                          (account) => account.account_key === item.accountKey,
                        )?.name || item.accountKey}
                      </small>
                    </span>
                    <span>
                      <b>{money(item.netAmount, item.currency)}</b>
                      <small>
                        税前 {money(item.grossAmount, item.currency)} · 税费{" "}
                        {money(item.taxAmount, item.currency)}
                      </small>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )
      )}
      {mode && (
        <DividendModal
          mode={mode}
          portfolio={portfolio}
          year={year}
          onClose={() => setMode(null)}
          onSaved={refresh}
        />
      )}
    </section>
  );
}

function DividendModal({
  mode,
  portfolio,
  year,
  onClose,
  onSaved,
}: {
  mode: "record" | "forecast";
  portfolio: Portfolio;
  year: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const holdings = portfolio.accounts.flatMap((account) =>
    account.positions
      .filter((position) => position.quantity > 0)
      .map((position) => ({
        accountKey: account.account_key,
        accountName: account.name,
        ...position,
      })),
  );
  const unique = [
    ...new Map(
      holdings.map((item) => [canonicalClientSymbol(item.symbol), item]),
    ).values(),
  ];
  const { register, handleSubmit, watch, setValue } = useForm<
    Record<string, unknown>
  >({
    defaultValues:
      mode === "record"
        ? { paidAt: new Date().toISOString().slice(0, 16), taxAmount: 0 }
        : { year, inputType: "announced" },
  });
  const selected = String(watch("holding") || "");
  const inputType = watch("inputType");
  const mutation = useMutation<unknown, Error, Record<string, unknown>>({
    mutationFn: async (body) => {
      const holding =
        holdings.find(
          (item) =>
            `${item.accountKey}|${canonicalClientSymbol(item.symbol)}` ===
            selected,
        ) ||
        unique.find((item) => canonicalClientSymbol(item.symbol) === selected);
      if (!holding) throw new Error("请选择持仓");
      const common = {
        symbol: holding.symbol,
        company: holding.name,
        currency: holding.currency,
      };
      return mode === "record"
        ? await api.addDividendRecord({
            ...body,
            ...common,
            accountKey: holding.accountKey,
            shares: holding.quantity,
          })
        : await api.addDividendForecast({ ...body, ...common });
    },
    onSuccess: onSaved,
  });
  const choose = (value: string) => {
    setValue("holding", value);
    const holding =
      holdings.find(
        (item) =>
          `${item.accountKey}|${canonicalClientSymbol(item.symbol)}` === value,
      ) || unique.find((item) => canonicalClientSymbol(item.symbol) === value);
    if (holding) setValue("currency", holding.currency);
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal"
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit((body) => mutation.mutate(body))}
      >
        <button type="button" className="modal-close" onClick={onClose}>
          ×
        </button>
        <p className="eyebrow">DIVIDEND</p>
        <h2>{mode === "record" ? "记录股息到账" : "添加股息推算依据"}</h2>
        <Field label={mode === "record" ? "账户与持仓" : "持仓标的"} required>
          <select
            value={selected}
            onChange={(event) => choose(event.target.value)}
          >
            <option value="">请选择</option>
            {(mode === "record" ? holdings : unique).map((item) => (
              <option
                key={
                  mode === "record"
                    ? `${item.accountKey}-${item.symbol}`
                    : item.symbol
                }
                value={
                  mode === "record"
                    ? `${item.accountKey}|${canonicalClientSymbol(item.symbol)}`
                    : canonicalClientSymbol(item.symbol)
                }
              >
                {item.name}（{item.symbol}）
                {mode === "record"
                  ? ` · ${item.accountName} · ${item.quantity} 股`
                  : ""}
              </option>
            ))}
          </select>
        </Field>
        {mode === "record" ? (
          <>
            <div className="form-grid">
              <Field label="到账时间" required>
                <input type="datetime-local" {...register("paidAt")} />
              </Field>
              <Field label="税前金额" required>
                <NumericInput
                  {...register("grossAmount", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="税费">
                <NumericInput
                  {...register("taxAmount", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="实际到账" required>
                <NumericInput
                  {...register("netAmount", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
            </div>
            <Field label="备注">
              <textarea rows={3} {...register("note")} />
            </Field>
          </>
        ) : (
          <>
            <div className="form-grid">
              <Field label="依据类型">
                <select {...register("inputType")}>
                  <option value="announced">公司已公告的本年股息</option>
                  <option value="prior_year_baseline">去年全年股息基准</option>
                </select>
              </Field>
              <Field label="每股金额" required>
                <NumericInput
                  {...register("amountPerShare", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="归属年份">
                <input
                  type="number"
                  {...register("year", {
                    setValueAs: (value) => Number(value),
                  })}
                />
              </Field>
              {inputType === "announced" && (
                <Field label="预计派发日" required>
                  <input type="date" {...register("expectedPayDate")} />
                </Field>
              )}
            </div>
            <Field label="消息来源或说明">
              <textarea
                rows={3}
                placeholder={
                  inputType === "announced"
                    ? "例如：公司公告日期及摘要"
                    : "例如：去年全年合计每股股息"
                }
                {...register("sourceNote")}
              />
            </Field>
          </>
        )}
        <input type="hidden" {...register("currency")} />
        {mutation.error && <FormError error={mutation.error} />}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={!selected || mutation.isPending}
          >
            {mutation.isPending ? "正在保存" : "确认保存"}
          </button>
        </div>
      </form>
    </div>
  );
}

function MarketStatusGroup({
  title,
  items,
}: {
  title: string;
  items: MarketQuote[];
}) {
  if (!items.length) return null;
  return (
    <section className="market-status-group">
      <h4>
        {title} · {items.length} 项
      </h4>
      {items.map((item) => (
        <div className="market-status-row" key={item.symbol}>
          <b>{item.symbol}</b>
          {item.status === "available" ? (
            <div>
              <span>
                <em>来源</em>
                {quoteSourceLabel(item.source)}
              </span>
              <span>
                <em>行情时间</em>
                {readableTimestamp(item.asOf)}
              </span>
              <span>
                <em>获取时间</em>
                {readableTimestamp(item.ingestedAt)}
              </span>
              <span>
                <em>获取延迟</em>
                {latencyLabel(item.latencyMs)}
              </span>
            </div>
          ) : (
            <div>
              <span>
                <em>状态</em>
                {item.error || "获取失败"}
              </span>
              <span>
                <em>获取时间</em>
                {readableTimestamp(item.ingestedAt)}
              </span>
              <span>
                <em>获取延迟</em>
                {latencyLabel(item.latencyMs)}
              </span>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

function CashLedgerPanel({
  accounts,
  items,
  onSaved,
}: {
  accounts: Portfolio["accounts"];
  items: import("./lib/api").CashLedgerEntry[];
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { register, handleSubmit, reset } = useForm<Record<string, unknown>>();
  const mutation = useMutation({
    mutationFn: api.addCashDeposit,
    onSuccess: () => {
      setOpen(false);
      reset();
      onSaved();
    },
  });
  return (
    <section className="sheet cash-ledger-panel">
      <div className="sheet-head">
        <div>
          <span>02</span>
          <h2>现金流水</h2>
        </div>
        <button
          type="button"
          className="button-small"
          onClick={() => setOpen(true)}
        >
          ＋ 记录入金
        </button>
      </div>
      <p className="form-note">
        入金作为不可变流水保存并生成新组合快照。历史流水不会被静默修改；如需纠错，应新增一笔引用原流水的反向流水（当前
        UI 暂不提供反向操作）。
      </p>
      {items.length ? (
        <div className="cash-ledger-list">
          {items.map((item) => (
            <div key={item.id}>
              <span>
                <b>
                  {accounts.find(
                    (account) => account.account_key === item.accountKey,
                  )?.name || item.accountKey}
                </b>
                <small>
                  {new Date(item.occurredAt).toLocaleString("zh-CN")} ·{" "}
                  {item.source}
                  {item.reference ? ` · ${item.reference}` : ""}
                </small>
              </span>
              <span>
                <b>+{money(item.amount, item.currency)}</b>
                <small>{item.note || "现金入金"}</small>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">尚无现金流水。</p>
      )}
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <form
            className="modal"
            onClick={(event) => event.stopPropagation()}
            onSubmit={handleSubmit((body) =>
              mutation.mutate({ ...body, confirmed: true }),
            )}
          >
            <button
              type="button"
              className="modal-close"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
            <p className="eyebrow">CASH LEDGER</p>
            <h2>记录现金入金</h2>
            <div className="form-grid">
              <Field label="券商账户" required>
                <select {...register("accountKey")}>
                  <option value="">请选择准确账户</option>
                  {accounts.map((account) => (
                    <option
                      key={account.account_key}
                      value={account.account_key}
                    >
                      {account.name} · {account.cash_currency}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="入金时间" required>
                <input type="datetime-local" {...register("occurredAt")} />
              </Field>
              <Field label="金额" required>
                <NumericInput
                  {...register("amount", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="币种" required>
                <select {...register("currency")}>
                  <option value="">请选择</option>
                  <option>CNY</option>
                  <option>HKD</option>
                  <option>USD</option>
                </select>
              </Field>
              <Field label="参考编号">
                <input {...register("reference")} />
              </Field>
            </div>
            <Field label="备注">
              <textarea rows={3} {...register("note")} />
            </Field>
            <p className="form-note">
              保存后只增加所选账户现金，不改变任何持仓或其他账户。币种必须与账户现金币种一致。
            </p>
            {mutation.error && <FormError error={mutation.error as Error} />}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setOpen(false)}
              >
                取消
              </button>
              <button className="primary" disabled={mutation.isPending}>
                确认记录入金
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

function PortfolioImagePreview({
  accounts,
  rows,
  warnings,
  accountIndex,
  setAccountIndex,
  setRows,
  onClose,
  onApply,
}: {
  accounts: Array<{ name: string }>;
  rows: Array<ImportedHolding & { include: boolean }>;
  warnings: string[];
  accountIndex: number;
  setAccountIndex: (value: number) => void;
  setRows: (rows: Array<ImportedHolding & { include: boolean }>) => void;
  onClose: () => void;
  onApply: () => void;
}) {
  const update = (
    index: number,
    changes: Partial<ImportedHolding & { include: boolean }>,
  ) =>
    setRows(
      rows.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...changes } : row,
      ),
    );
  const selected = rows.filter((row) => row.include);
  const hasIncompleteSelected = selected.some(
    (row) => !row.symbol || row.quantity == null || row.quantity <= 0,
  );
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal portfolio-import-modal"
        role="dialog"
        aria-modal="true"
        aria-label="核对截图识别结果"
        onClick={(event) => event.stopPropagation()}
      >
        <button type="button" className="modal-close" onClick={onClose}>
          ×
        </button>
        <p className="eyebrow">LOCAL OCR</p>
        <h2>核对识别结果</h2>
        <p className="import-privacy">
          图片只在本机临时处理，识别完成后立即删除。系统不会自动保存或覆盖历史快照。
        </p>
        <Field label="填入券商">
          <select
            value={accountIndex}
            onChange={(event) => setAccountIndex(Number(event.target.value))}
          >
            {accounts.map((account, index) => (
              <option value={index} key={index}>
                {account.name || `券商 ${index + 1}`}
              </option>
            ))}
          </select>
        </Field>
        {warnings.map((warning) => (
          <div className="config-warning" key={warning}>
            <b>需要核对</b>
            <p>{warning}</p>
          </div>
        ))}
        {rows.length ? (
          <div className="import-holding-list">
            {rows.map((row, index) => {
              const incomplete =
                row.include &&
                (!row.symbol || row.quantity == null || row.quantity <= 0);
              return (
                <article
                  className={`${row.confidence < 0.7 ? "uncertain" : ""} ${incomplete ? "incomplete" : ""}`}
                  key={`${row.symbol}-${index}`}
                >
                  <label className="import-include">
                    <input
                      type="checkbox"
                      checked={row.include}
                      onChange={(event) =>
                        update(index, { include: event.target.checked })
                      }
                    />
                  </label>
                  <label>
                    <span>名称</span>
                    <input
                      value={row.name}
                      onChange={(event) =>
                        update(index, { name: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <span>代码</span>
                    <input
                      value={row.symbol}
                      onChange={(event) =>
                        update(index, {
                          symbol: event.target.value.toUpperCase(),
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>数量</span>
                    <NumericInput
                      aria-invalid={incomplete}
                      value={row.quantity ?? ""}
                      onChange={(event) =>
                        update(index, {
                          quantity: optionalNumberFromInput(event.target.value),
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>成本价</span>
                    <NumericInput
                      value={row.costPrice ?? ""}
                      onChange={(event) =>
                        update(index, {
                          costPrice: optionalNumberFromInput(
                            event.target.value,
                          ),
                        })
                      }
                    />
                  </label>
                  <small>
                    {incomplete
                      ? "请补充有效数量，或取消勾选这一项"
                      : row.confidence < 0.7
                        ? "识别可信度较低，请重点核对"
                        : "已匹配市场标的"}
                  </small>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="empty">
            <h3>没有识别出持仓</h3>
            <p>请使用包含证券代码、名称和数量列的清晰截图。</p>
          </div>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!selected.length || hasIncompleteSelected}
            onClick={onApply}
          >
            填入组合，继续核对
          </button>
        </div>
      </section>
    </div>
  );
}

function BrokerAccountEditor({
  mode,
  accountIndex,
  control,
  register,
  setValue,
  values,
  quotes,
  fx,
  fxError,
  removeAccount,
  canRemove,
}: {
  mode: "chart" | "list";
  accountIndex: number;
  control: any;
  register: any;
  setValue: any;
  values: any;
  quotes: Record<string, MarketQuote>;
  fx?: MarketFx;
  fxError: boolean;
  removeAccount: () => void;
  canRemove: boolean;
}) {
  const { fields, append, remove } = useFieldArray({
    control,
    name: `accounts.${accountIndex}.positions`,
  });
  const [requestedEditor, setRequestedEditor] = useState<{
    index: number;
    token: number;
  } | null>(null);
  const initialCurrency = isCurrencyCode(values?.cashCurrency)
    ? values.cashCurrency
    : "CNY";
  const [displayCurrency, setDisplayCurrency] =
    useState<CurrencyCode>(initialCurrency);
  const allocation = brokerAllocation(
    values,
    quotes,
    displayCurrency,
    fx?.ratesPerUsd,
  );
  const addHolding = () => {
    const index = fields.length;
    append({
      symbol: "",
      name: "",
      quantity: 0,
      costPrice: "",
      price: 0,
      quoteMode: "automatic",
      currency: values?.cashCurrency || "CNY",
      sector: "",
    });
    setRequestedEditor({ index, token: Date.now() });
  };
  return (
    <section
      className={`broker-card ${mode === "chart" ? "broker-card-compact" : ""}`}
    >
      <div className="broker-card-header">
        <div className="broker-card-head">
          <BrokerNameEditor
            accountIndex={accountIndex}
            name={values?.name}
            register={register}
            editable={mode === "list"}
          />
          <div className="broker-tools">
            <span>
              {allocation.missingRate
                ? "等待汇率"
                : money(allocation.total, displayCurrency)}
            </span>
            {mode === "list" ? (
              <label className="broker-display-currency">
                <select
                  aria-label={`${values?.name || "券商"}展示币种`}
                  value={displayCurrency}
                  onChange={(event) =>
                    setDisplayCurrency(event.target.value as CurrencyCode)
                  }
                >
                  <option>CNY</option>
                  <option>HKD</option>
                  <option>USD</option>
                </select>
              </label>
            ) : (
              <b className="broker-currency-static">{displayCurrency}</b>
            )}
            {mode === "list" && (
              <>
                <button
                  className="button-small button-outline"
                  type="button"
                  onClick={addHolding}
                >
                  ＋ 添加持仓
                </button>
                {canRemove && (
                  <button
                    className="button-ghost danger"
                    type="button"
                    onClick={removeAccount}
                  >
                    删除券商
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="broker-card-content">
        {mode === "chart" ? (
          <BrokerAllocationChart
            allocation={allocation}
            currency={displayCurrency}
            fx={fx}
            fxError={fxError}
          />
        ) : (
          <HoldingsEditor
            accountIndex={accountIndex}
            fields={fields}
            values={values}
            quotes={quotes}
            setValue={setValue}
            remove={remove}
            requestedEditor={requestedEditor}
            clearRequestedEditor={() => setRequestedEditor(null)}
          />
        )}
      </div>
    </section>
  );
}

function BrokerNameEditor({
  accountIndex,
  name,
  register,
  editable,
}: {
  accountIndex: number;
  name: string;
  register: any;
  editable: boolean;
}) {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editable) setEditing(false);
  }, [editable]);
  return (
    <div className="broker-name">
      {editing && editable ? (
        <input
          autoFocus
          aria-label="券商名称"
          placeholder="券商名称"
          {...register(`accounts.${accountIndex}.name`)}
          onBlur={() => setEditing(false)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      ) : editable ? (
        <button
          type="button"
          className="broker-title"
          onClick={() => setEditing(true)}
        >
          {name || "未命名券商"}
        </button>
      ) : (
        <div className="broker-title broker-title-static">
          {name || "未命名券商"}
        </div>
      )}
      <input
        type="hidden"
        {...register(`accounts.${accountIndex}.accountKey`)}
      />
    </div>
  );
}

function BrokerAllocationChart({
  allocation,
  currency,
  fx,
  fxError,
}: {
  allocation: ReturnType<typeof brokerAllocation>;
  currency: CurrencyCode;
  fx?: MarketFx;
  fxError: boolean;
}) {
  if (allocation.missingRate)
    return (
      <div className="allocation-empty">
        <h3>暂时无法按 {currency} 汇总</h3>
        <p>
          {fxError
            ? "未配置可用的汇率 Provider。"
            : "正在获取最新汇率，不会直接混合不同币种。"}
        </p>
      </div>
    );
  if (!allocation.items.length)
    return (
      <div className="allocation-empty">
        <h3>还没有可展示的资产</h3>
        <p>切换到列表模式添加持仓或现金。</p>
      </div>
    );
  const fxMeta = fx
    ? `${fx.cached ? "缓存" : "最新"}汇率 · ${quoteSourceLabel(fx.source)} · ${quoteTimeLabel(fx.asOf)}`
    : "无需换算";
  return (
    <div className="allocation-overview">
      <section className="allocation-group">
        <PortfolioDonutChart
          items={allocation.items}
          currency={currency}
          total={allocation.total}
          fxMeta={fxMeta}
          variant="compact"
        />
      </section>
    </div>
  );
}

function brokerAllocation(
  values: any,
  quotes: Record<string, MarketQuote>,
  displayCurrency: CurrencyCode,
  rates?: FxRatesPerUsd,
) {
  return portfolioAllocation([values], quotes, displayCurrency, rates);
}

function portfolioAllocation(
  accounts: any[],
  quotes: Record<string, MarketQuote>,
  displayCurrency: CurrencyCode,
  rates?: FxRatesPerUsd,
) {
  const raw: Array<{
    key: string;
    name: string;
    symbol: string;
    value: number;
    currency: string;
  }> = [];
  for (const [accountIndex, account] of accounts.entries()) {
    for (const [positionIndex, position] of (
      account?.positions || []
    ).entries()) {
      const currency = inferCurrency(
        position?.symbol,
        position?.currency || account?.cashCurrency || "CNY",
      );
      const value = positionValuation(position, quotes).marketValue;
      if (!position?.symbol || value <= 0) continue;
      raw.push({
        key:
          canonicalClientSymbol(position.symbol) ||
          `position-${accountIndex}-${positionIndex}`,
        name: position.name || position.symbol,
        symbol: position.symbol,
        value,
        currency,
      });
    }
    const cash = Number(account?.cashValue || 0);
    if (cash > 0)
      raw.push({
        key: "cash",
        name: "现金",
        symbol: "CASH",
        value: cash,
        currency: account?.cashCurrency || "CNY",
      });
  }
  const converted = raw.map((item) => ({
    ...item,
    value: convertCurrencyAmount(
      item.value,
      item.currency,
      displayCurrency,
      rates,
    ),
  }));
  if (converted.some((item) => item.value == null))
    return { total: 0, items: [], missingRate: true };
  const merged = new Map<
    string,
    {
      key: string;
      name: string;
      symbol: string;
      value: number;
      currency: string;
    }
  >();
  for (const item of converted) {
    const current = merged.get(item.key);
    if (current) current.value += item.value as number;
    else merged.set(item.key, { ...item, value: item.value as number });
  }
  const items = [...merged.values()].sort((a, b) => b.value - a.value);
  const total = items.reduce((sum, item) => sum + item.value, 0);
  let offset = 0;
  return {
    total,
    missingRate: false,
    items: items.map((item) => {
      const percent = total ? (item.value / total) * 100 : 0;
      const result = { ...item, percent, offset };
      offset += percent;
      return result;
    }),
  };
}

function PortfolioRiskExposure({
  accounts,
  quotes,
  currency,
  rates,
  fxError,
  profiles,
}: {
  accounts: any[];
  quotes: Record<string, MarketQuote>;
  currency: CurrencyCode;
  rates?: FxRatesPerUsd;
  fxError: boolean;
  profiles?: import("./lib/api").ExposureProfilesResponse;
}) {
  const client = useQueryClient();
  const [dimension, setDimension] = useState<ExposureDimension>("industry");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const profileMap = new Map(
    (profiles?.items || []).map((item) => [
      canonicalClientSymbol(item.symbol),
      item,
    ]),
  );
  const symbols = [
    ...new Set(
      accounts.flatMap((account) =>
        (account.positions || [])
          .map((position: any) => canonicalClientSymbol(position.symbol))
          .filter(Boolean),
      ),
    ),
  ];
  const mutation = useMutation({
    mutationFn: (useLlm: boolean) =>
      api.refreshExposureProfiles({
        symbols,
        useLlm,
        confirmedExternal: useLlm,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: ["exposure-profiles"] });
      setMessage(`已更新 ${result.items.length} 个标的的暴露分类`);
    },
  });
  const assets = accounts.flatMap((account, accountIndex) => [
    ...(account.positions || []).map((position: any, positionIndex: number) => {
      const profile = profileMap.get(canonicalClientSymbol(position.symbol));
      return {
        key:
          canonicalClientSymbol(position.symbol) ||
          `position-${accountIndex}-${positionIndex}`,
        name: position.name || position.symbol,
        symbol: position.symbol,
        value: positionValuation(position, quotes).marketValue,
        currency: inferCurrency(
          position.symbol,
          position.currency || account.cashCurrency,
        ),
        sector: position.sector || "",
        market: exposureMarket(position.symbol),
        exposures:
          profile?.assignments.map((item) => ({
            dimension: item.dimension,
            label: item.label,
            weight: item.weight,
          })) || [],
      };
    }),
    ...(Number(account.cashValue || 0) > 0
      ? [
          {
            key: `cash-${accountIndex}`,
            name: "现金",
            symbol: "CASH",
            value: Number(account.cashValue),
            currency: account.cashCurrency || "CNY",
            sector: "现金",
            market: "现金",
            cash: true,
            exposures: [],
          },
        ]
      : []),
  ]);
  const exposure = calculatePortfolioExposure(
    assets,
    currency,
    rates,
    dimension,
  );
  const selected = exposure.buckets.find((bucket) => bucket.key === expanded);
  const dimensions: Array<[ExposureDimension, string]> = [
    ["industry", "行业"],
    ["theme", "主题"],
    ["factor", "因子"],
    ["asset_class", "资产"],
    ["market", "市场"],
    ["currency", "币种"],
  ];
  const refresh = (useLlm: boolean) => {
    if (
      useLlm &&
      !window.confirm(
        `将把 MarketCow 返回的标的事实资料发送给外部 ${profiles?.capability.llmProvider || "LLM"}（模型 ${profiles?.capability.llmModel || "未配置"}）进行主题与因子分类。不会发送持仓数量、金额、账户或决策内容。确认继续？`,
      )
    )
      return;
    mutation.mutate(useLlm);
  };
  return (
    <section className="sheet portfolio-risk-exposure">
      <div className="risk-exposure-head">
        <div>
          <p className="eyebrow">RISK EXPOSURE</p>
          <h2>风险敞口</h2>
          <span>多维、带权重分类 · 金额按 {currency} 换算</span>
        </div>
        <div className="exposure-refresh-tools">
          <button
            type="button"
            className="button-small button-outline"
            disabled={mutation.isPending || !symbols.length}
            onClick={() => refresh(false)}
          >
            刷新基础事实
          </button>
          <button
            type="button"
            className="button-small"
            disabled={
              mutation.isPending ||
              !profiles?.capability.llmConfigured ||
              !symbols.length
            }
            onClick={() => refresh(true)}
          >
            LLM 识别主题与因子
          </button>
        </div>
      </div>
      <div
        className="risk-dimension-tabs"
        role="tablist"
        aria-label="风险敞口维度"
      >
        {dimensions.map(([key, label]) => (
          <button
            type="button"
            role="tab"
            aria-selected={dimension === key}
            className={dimension === key ? "active" : ""}
            onClick={() => {
              setDimension(key);
              setExpanded(null);
            }}
            key={key}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="risk-threshold-legend">
        <span>
          <i />
          一般
        </span>
        <span className="attention">
          <i />
          关注 ≥ {EXPOSURE_ATTENTION_THRESHOLD}%
        </span>
        <span className="high">
          <i />
          高度集中 ≥ {EXPOSURE_HIGH_THRESHOLD}%
        </span>
      </div>
      {message && <div className="inline-message">{message}</div>}
      {mutation.error && <FormError error={mutation.error} />}{" "}
      {!profiles?.capability.marketFactsConfigured && (
        <div className="config-warning">
          <b>MarketCow 暴露事实尚未配置</b>
          <p>
            系统暂时使用持仓中的人工行业、代码市场和币种；配置 MARKET_DATA_URL
            后可刷新事实。
          </p>
        </div>
      )}
      {profiles?.capability.marketFactsConfigured &&
        !profiles.capability.llmConfigured && (
          <p className="form-note">
            基础事实已可用；未配置 LLM Provider，主题和因子仍需人工维护。
          </p>
        )}
      {exposure.missingRate ? (
        <div className="allocation-empty">
          <h3>暂时无法计算风险敞口</h3>
          <p>
            {fxError
              ? "汇率服务暂不可用，请稍后重试。"
              : "正在获取不同币种之间的汇率。"}
          </p>
        </div>
      ) : exposure.buckets.length ? (
        <div className="risk-exposure-list">
          {exposure.buckets.map((bucket) => (
            <div
              className={`risk-exposure-item ${bucket.level} ${bucket.cash ? "cash" : ""}`}
              key={bucket.key}
            >
              <button
                type="button"
                aria-expanded={expanded === bucket.key}
                onClick={() =>
                  setExpanded((value) =>
                    value === bucket.key ? null : bucket.key,
                  )
                }
              >
                <div className="risk-exposure-label">
                  <span>
                    <b>{bucket.label}</b>
                    <small>
                      {bucket.holdings
                        .slice(0, 3)
                        .map((item) => item.name)
                        .join(" · ")}
                    </small>
                  </span>
                  <span>
                    <strong>{bucket.weight.toFixed(1)}%</strong>
                    <small>{money(bucket.value, currency)}</small>
                  </span>
                </div>
                <div className="risk-exposure-track">
                  <i className="attention-line" />
                  <i className="high-line" />
                  <span style={{ width: `${Math.min(100, bucket.weight)}%` }} />
                </div>
              </button>
              {selected?.key === bucket.key && (
                <div className="risk-exposure-details">
                  {bucket.holdings.map((holding) => (
                    <div key={holding.key}>
                      <span>
                        <b>{holding.name}</b>
                        <small>{holding.symbol}</small>
                      </span>
                      <span>
                        <b>{holding.weight.toFixed(1)}%</b>
                        <small>
                          {money(holding.value, currency)} · 分类内{" "}
                          {(bucket.value
                            ? (holding.value / bucket.value) * 100
                            : 0
                          ).toFixed(1)}
                          %
                        </small>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="allocation-empty">
          <h3>还没有可计算的持仓</h3>
        </div>
      )}
      {exposure.unmappedWeight > 0 && (
        <div className="risk-unmapped-note">
          <b>
            {exposure.unmappedWeight.toFixed(1)}% 的资产在“
            {dimensions.find((item) => item[0] === dimension)?.[1]}”维度尚未分类
          </b>
          <span>
            可以刷新 MarketCow 基础事实；动态主题和因子需要 LLM 或人工覆盖。
          </span>
        </div>
      )}
    </section>
  );
}

function exposureMarket(symbol: string | undefined) {
  const value = String(symbol || "")
    .trim()
    .toUpperCase();
  if (/\.HK$/.test(value) || /^\d{4,5}$/.test(value)) return "港股";
  if (/\.(SH|SS|SZ|BJ)$/.test(value) || /^\d{6}$/.test(value)) return "A股";
  if (/^[A-Z][A-Z0-9.-]{0,9}(?:\.(?:US|NYSE|NASDAQ))?$/.test(value))
    return "美股";
  return "未分类";
}

function HoldingsEditor({
  accountIndex,
  fields,
  values,
  quotes,
  setValue,
  remove,
  requestedEditor,
  clearRequestedEditor,
}: {
  accountIndex: number;
  fields: Array<{ id: string }>;
  values: any;
  quotes: Record<string, MarketQuote>;
  setValue: any;
  remove: (index: number) => void;
  requestedEditor: { index: number; token: number } | null;
  clearRequestedEditor: () => void;
}) {
  const path = `accounts.${accountIndex}`;
  const [editing, setEditing] = useState<{
    index: number;
    isNew: boolean;
  } | null>(null);
  const [cashEditing, setCashEditing] = useState(false);
  useEffect(() => {
    if (requestedEditor && fields[requestedEditor.index]) {
      setEditing({ index: requestedEditor.index, isNew: true });
      clearRequestedEditor();
    }
  }, [requestedEditor, fields, clearRequestedEditor]);
  return (
    <>
      <div className="holdings-editor">
        <div className="holding-list-head">
          <span>标的</span>
          <span>数量</span>
          <span>成本价</span>
          <span>最新价</span>
          <span>最新市值</span>
          <span>浮动盈亏</span>
        </div>
        {fields.map((field, index) => {
          const position = values?.positions?.[index];
          const valuation = positionValuation(position, quotes);
          const currency = inferCurrency(
            position?.symbol,
            position?.currency || values?.cashCurrency,
          );
          return (
            <button
              type="button"
              className="holding-item holding-row-button"
              onClick={() => setEditing({ index, isNew: false })}
              key={field.id}
              aria-label={`编辑 ${position?.name || position?.symbol || "未选择标的"}`}
            >
              <div className="holding-asset">
                <div className="asset-identity">
                  <strong>{position?.name || "未选择标的"}</strong>
                  <small>{position?.symbol || "点击选择证券"}</small>
                </div>
                <div className="asset-meta">
                  <span>{inferMarket(position?.symbol)}</span>
                  <b>{currency}</b>
                </div>
              </div>
              <HoldingValue
                label="数量"
                value={numberLabel(Number(position?.quantity || 0))}
              />
              <HoldingValue
                label="成本"
                value={
                  Number(position?.costPrice) > 0
                    ? numberLabel(Number(position.costPrice))
                    : "—"
                }
              />
              <HoldingValue
                label="最新"
                value={
                  valuation.latest > 0 ? numberLabel(valuation.latest) : "—"
                }
                note={valuation.automatic ? undefined : "手工"}
              />
              <HoldingValue
                label="市值"
                value={money(valuation.marketValue, currency)}
                className="holding-market-value"
              />
              <HoldingValue
                label="盈亏"
                value={pnlLabel(valuation, currency)}
                className={`holding-pnl ${pnlClass(valuation.pnl)}`}
              />
            </button>
          );
        })}
        <button
          type="button"
          className="holding-item holding-row-button cash-item"
          onClick={() => setCashEditing(true)}
          aria-label="编辑现金"
        >
          <div className="cash-identity">
            <strong>现金</strong>
            <small>CASH</small>
          </div>
          <HoldingValue label="币种" value={values?.cashCurrency || "CNY"} />
          <HoldingValue
            label="金额"
            value={money(
              Number(values?.cashValue || 0),
              values?.cashCurrency || "CNY",
            )}
            className="cash-value-cell"
          />
        </button>
      </div>
      {editing && (
        <HoldingEditModal
          position={values?.positions?.[editing.index]}
          quotes={quotes}
          isNew={editing.isNew}
          onClose={() => {
            if (editing.isNew) remove(editing.index);
            setEditing(null);
          }}
          onDelete={() => {
            remove(editing.index);
            setEditing(null);
          }}
          onSave={(draft) => {
            for (const [key, value] of Object.entries(draft))
              setValue(`${path}.positions.${editing.index}.${key}`, value, {
                shouldDirty: true,
              });
            setEditing(null);
          }}
        />
      )}
      {cashEditing && (
        <CashEditModal
          currency={values?.cashCurrency || "CNY"}
          value={Number(values?.cashValue || 0)}
          onClose={() => setCashEditing(false)}
          onSave={(currency, value) => {
            setValue(`${path}.cashCurrency`, currency, { shouldDirty: true });
            setValue(`${path}.cashValue`, value, { shouldDirty: true });
            setCashEditing(false);
          }}
        />
      )}
    </>
  );
}

function HoldingValue({
  label,
  value,
  note,
  className = "",
}: {
  label: string;
  value: string;
  note?: string;
  className?: string;
}) {
  return (
    <div className={`holding-value ${className}`}>
      <small>{label}</small>
      <b>{value}</b>
      {note && <em>{note}</em>}
    </div>
  );
}

function HoldingEditModal({
  position,
  quotes,
  isNew,
  onClose,
  onDelete,
  onSave,
}: {
  position: any;
  quotes: Record<string, MarketQuote>;
  isNew: boolean;
  onClose: () => void;
  onDelete: () => void;
  onSave: (value: {
    symbol: string;
    name: string;
    currency: string;
    sector: string;
    quantity: number;
    costPrice: number | null;
    price: number;
    quoteMode: "automatic" | "manual";
  }) => void;
}) {
  const [draft, setDraft] = useState({
    symbol: String(position?.symbol || ""),
    name: String(position?.name || ""),
    currency: String(position?.currency || "CNY"),
    sector: String(position?.sector || ""),
    quantity: String(position?.quantity ?? ""),
    costPrice: position?.costPrice == null ? "" : String(position.costPrice),
    price: String(position?.price ?? ""),
    quoteMode:
      position?.quoteMode === "manual" || position?.quote_mode === "manual"
        ? ("manual" as const)
        : ("automatic" as const),
  });
  const valuation = positionValuation(
    {
      ...position,
      ...draft,
      quantity: Number(draft.quantity || 0),
      costPrice: optionalNumberFromInput(draft.costPrice),
      price: Number(draft.price || 0),
      quoteMode: draft.quoteMode,
    },
    quotes,
  );
  const save = () => {
    if (!draft.symbol.trim()) return;
    onSave({
      symbol: draft.symbol.trim().toUpperCase(),
      name: draft.name.trim() || draft.symbol.trim().toUpperCase(),
      currency: draft.currency,
      sector: draft.sector,
      quantity: numberFromInput(draft.quantity),
      costPrice: optionalNumberFromInput(draft.costPrice),
      price: valuation.automatic
        ? valuation.latest
        : numberFromInput(draft.price),
      quoteMode: draft.quoteMode,
    });
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal holding-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isNew ? "添加持仓" : "编辑持仓"}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close"
          aria-label="关闭"
          onClick={onClose}
        >
          ×
        </button>
        <p className="eyebrow">{isNew ? "NEW HOLDING" : "EDIT HOLDING"}</p>
        <h2>{isNew ? "添加持仓" : "编辑持仓"}</h2>
        <label className="holding-quote-mode switch-row">
          <input
            type="checkbox"
            checked={draft.quoteMode === "manual"}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                quoteMode: event.target.checked ? "manual" : "automatic",
                price:
                  event.target.checked && valuation.latest > 0
                    ? String(valuation.latest)
                    : current.price,
              }))
            }
          />
          <span>
            <b>手动更改价格</b>
            <small>
              开启后不再自动获取该标的行情，价格只会在这里手工保存时变化。
            </small>
          </span>
        </label>
        <SecuritySearch
          position={draft}
          onChoose={(item) =>
            setDraft((current) => ({
              ...current,
              symbol: item.symbol,
              name: item.name,
              currency: item.currency,
              sector: "",
              price: item.price > 0 ? String(item.price) : current.price,
            }))
          }
        />
        <div className="form-grid holding-edit-fields">
          <Field label="行业板块">
            <select
              value={draft.sector}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  sector: event.target.value,
                }))
              }
            >
              <option value="">未分类</option>
              {sectorOptions.map((sector) => (
                <option value={sector} key={sector}>
                  {sector}
                </option>
              ))}
            </select>
          </Field>
          <Field label="持仓数量" required>
            <NumericInput
              value={draft.quantity}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  quantity: event.target.value,
                }))
              }
            />
          </Field>
          <Field label="成本价">
            <NumericInput
              placeholder="可留空"
              value={draft.costPrice}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  costPrice: event.target.value,
                }))
              }
            />
          </Field>
          {valuation.automatic ? (
            <div className="holding-live-quote">
              <small>最新价</small>
              <b>
                {numberLabel(valuation.latest)} {draft.currency}
              </b>
              <span>{quoteNote(valuation.quote)}</span>
            </div>
          ) : (
            <Field
              label={
                draft.quoteMode === "manual"
                  ? "手动价格"
                  : "最新价（行情获取失败，可暂时填写）"
              }
            >
              <NumericInput
                value={draft.price}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    price: event.target.value,
                  }))
                }
              />
            </Field>
          )}
        </div>
        <div className="holding-edit-preview">
          <span>预估市值</span>
          <b>{money(valuation.marketValue, draft.currency)}</b>
        </div>
        <div className="actions holding-edit-actions">
          {!isNew && (
            <button
              type="button"
              className="button-ghost danger"
              onClick={onDelete}
            >
              删除持仓
            </button>
          )}
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!draft.symbol.trim()}
            onClick={save}
          >
            确定
          </button>
        </div>
      </section>
    </div>
  );
}

function SecuritySearch({
  position,
  onChoose,
}: {
  position: { symbol: string; name: string };
  onChoose: (item: MarketSearchResult) => void;
}) {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 180);
    return () => clearTimeout(timer);
  }, [query]);
  const search = useQuery({
    queryKey: ["market-search", debounced],
    queryFn: () => api.marketSearch(debounced),
    enabled: debounced.length > 0,
    staleTime: 60_000,
  });
  const choose = (item: MarketSearchResult) => {
    onChoose(item);
    setQuery("");
    setDebounced("");
  };
  return (
    <div className="holding-security-search">
      {position.symbol && (
        <div className="selected-security">
          <span>
            <strong>{position.name || position.symbol}</strong>
            <small>{position.symbol}</small>
          </span>
          <b>已选择</b>
        </div>
      )}
      <div className="position-picker">
        <input
          autoFocus={isEmptySecurity(position)}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={
            position.symbol ? "输入名称或代码可更换标的" : "输入代码或名称搜索"
          }
          aria-label="搜索标的"
        />
        {debounced && (
          <div className="picker-results">
            {search.isFetching ? (
              <p>正在搜索…</p>
            ) : search.data?.items.length ? (
              search.data.items.map((item) => (
                <button
                  type="button"
                  key={item.symbol}
                  onClick={() => choose(item)}
                >
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      {item.symbol} · {item.market}
                    </small>
                    <small className="quote-source">
                      {item.price ? quotePriceMeta(item) : "无可用价格"}
                    </small>
                  </span>
                  <b>{item.price ? numberLabel(item.price) : "—"}</b>
                </button>
              ))
            ) : (
              <p>没有找到匹配标的</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function isEmptySecurity(position: { symbol: string }) {
  return !position.symbol;
}

function CashEditModal({
  currency,
  value,
  onClose,
  onSave,
}: {
  currency: string;
  value: number;
  onClose: () => void;
  onSave: (currency: string, value: number) => void;
}) {
  const [nextCurrency, setNextCurrency] = useState(currency);
  const [nextValue, setNextValue] = useState(String(value));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal holding-edit-modal cash-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label="编辑现金"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close"
          aria-label="关闭"
          onClick={onClose}
        >
          ×
        </button>
        <p className="eyebrow">CASH</p>
        <h2>编辑现金</h2>
        <div className="form-grid">
          <Field label="币种">
            <select
              value={nextCurrency}
              onChange={(event) => setNextCurrency(event.target.value)}
            >
              <option>CNY</option>
              <option>HKD</option>
              <option>USD</option>
            </select>
          </Field>
          <Field label="金额">
            <NumericInput
              autoFocus
              value={nextValue}
              onChange={(event) => setNextValue(event.target.value)}
            />
          </Field>
        </div>
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => onSave(nextCurrency, numberFromInput(nextValue))}
          >
            确定
          </button>
        </div>
      </section>
    </div>
  );
}

type PositionValuation = {
  quote?: MarketQuote;
  automatic: boolean;
  latest: number;
  marketValue: number;
  pnl: number | null;
  pnlPct: number | null;
};
function positionValuation(
  position: any,
  quotes: Record<string, MarketQuote>,
): PositionValuation {
  const quote =
    quotes[
      String(position?.symbol || "")
        .trim()
        .toUpperCase()
    ];
  const automatic =
    position?.quoteMode !== "manual" &&
    position?.quote_mode !== "manual" &&
    quote?.status === "available" &&
    Number.isFinite(Number(quote.price));
  const latest = automatic
    ? Number(quote?.price)
    : Number(position?.price || 0);
  const quantity = Number(position?.quantity || 0);
  const cost =
    Number(position?.costPrice) > 0 ? Number(position.costPrice) : null;
  const pnl = cost == null ? null : (latest - cost) * quantity;
  return {
    quote,
    automatic,
    latest,
    marketValue: latest * quantity,
    pnl,
    pnlPct: cost && pnl != null ? ((latest - cost) / cost) * 100 : null,
  };
}
function portfolioDailyPerformance(
  accounts: any[],
  quotes: Record<string, MarketQuote>,
  currency: CurrencyCode,
  rates: FxRatesPerUsd | undefined,
  currentTotal: number,
) {
  let amount = 0;
  for (const account of accounts) {
    for (const position of account.positions || []) {
      if (
        position?.quoteMode === "manual" ||
        position?.quote_mode === "manual"
      )
        continue;
      const quote =
        quotes[
          String(position.symbol || "")
            .trim()
            .toUpperCase()
        ];
      const price = Number(quote?.price);
      const changePct =
        quote?.changePct == null ? NaN : Number(quote.changePct);
      const quantity = Number(position.quantity || 0);
      if (quantity <= 0) continue;
      if (
        quote?.status !== "available" ||
        !Number.isFinite(price) ||
        !Number.isFinite(changePct) ||
        1 + changePct / 100 <= 0
      )
        return null;
      const localAmount = (price - price / (1 + changePct / 100)) * quantity;
      const converted = convertCurrencyAmount(
        localAmount,
        inferCurrency(
          position.symbol,
          position.currency || account.cashCurrency,
        ),
        currency,
        rates,
      );
      if (converted == null) return null;
      amount += converted;
    }
  }
  const previousTotal = currentTotal - amount;
  return {
    amount,
    percent: previousTotal ? (amount / previousTotal) * 100 : null,
  };
}
function numberLabel(value: number) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 }).format(
    value || 0,
  );
}
function pnlClass(value: number | null) {
  return value == null
    ? "muted"
    : value > 0
      ? "positive"
      : value < 0
        ? "negative"
        : "";
}
function pnlLabel(value: PositionValuation, currency: string) {
  if (value.pnl == null) return "未设置成本价";
  return `${value.pnl > 0 ? "+" : ""}${money(value.pnl, currency)}${value.pnlPct == null ? "" : ` (${value.pnlPct > 0 ? "+" : ""}${value.pnlPct.toFixed(2)}%)`}`;
}
function quoteSourceLabel(source?: string) {
  if (source === "sina_finance_hq") return "新浪财经";
  if (source === "eastmoney_quote_center") return "东方财富";
  if (source === "yahoo_chart") return "Yahoo Finance";
  if (source === "longbridge_openapi") return "LongPort OpenAPI";
  if (source === "portfolio") return "组合已保存价格";
  if (source?.includes("eastmoney via akshare")) return "基础行情目录";
  return source || "来源未知";
}
function latencyLabel(value?: number) {
  if (value == null || !Number.isFinite(value)) return "未知";
  return value < 1000
    ? `${Math.round(value)} ms`
    : `${(value / 1000).toFixed(2)} s`;
}
function quoteTimeLabel(asOf?: string) {
  if (!asOf) return "时间未知";
  const date = new Date(asOf);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}
function readableTimestamp(value?: string) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}
function quotePriceMeta(item: {
  source?: string;
  asOf?: string;
  priceMode?: string;
}) {
  const mode =
    item.priceMode === "cached"
      ? "缓存"
      : item.priceMode === "snapshot"
        ? "行情快照"
        : item.priceMode === "saved"
          ? "已保存"
          : "实时";
  return `${mode} · ${quoteSourceLabel(item.source)} · ${quoteTimeLabel(item.asOf)}`;
}
function quoteNote(quote?: MarketQuote) {
  if (quote?.status === "available") {
    const change =
      quote.changePct == null
        ? ""
        : `${quote.changePct > 0 ? "+" : ""}${quote.changePct.toFixed(2)}%`;
    return [change, quotePriceMeta(quote)].filter(Boolean).join(" · ");
  }
  if (quote?.status === "error") return "行情服务暂不可用";
  return "暂无可靠行情，使用手工现价";
}
function numberFromInput(value: unknown) {
  const normalized = String(value ?? "")
    .replace(/,/g, "")
    .trim();
  if (!normalized) return 0;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}
function optionalNumberFromInput(value: unknown) {
  const normalized = String(value ?? "")
    .replace(/,/g, "")
    .trim();
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}
function inferCurrency(symbol: string | undefined, fallback = "CNY") {
  if (isCurrencyCode(fallback)) return fallback;
  const value = String(symbol || "")
    .trim()
    .toUpperCase();
  if (/\.(HK)$/.test(value) || /^\d{4,5}$/.test(value)) return "HKD";
  if (/\.(SS|SH|SZ|BJ)$/.test(value) || /^\d{6}$/.test(value)) return "CNY";
  if (/\.(US|NYSE|NASDAQ)$/.test(value) || /^[A-Z][A-Z0-9.-]{0,9}$/.test(value))
    return "USD";
  return fallback;
}
function clientId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `account-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );
}
function inferMarket(symbol: string | undefined) {
  const currency = inferCurrency(symbol, "");
  return currency === "USD"
    ? "美国"
    : currency === "HKD"
      ? "香港"
      : currency === "CNY"
        ? "中国内地"
        : "待识别";
}
function canonicalClientSymbol(symbol: string | undefined) {
  return String(symbol || "")
    .trim()
    .toUpperCase()
    .replace(/-/g, ".");
}
function DecisionInstrumentPicker({
  company,
  symbol,
  registration,
  setValue,
}: {
  company: string;
  symbol: string;
  registration: any;
  setValue: any;
}) {
  const [open, setOpen] = useState(false);
  const [debounced, setDebounced] = useState(company);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(company.trim()), 250);
    return () => clearTimeout(timer);
  }, [company]);
  const search = useQuery({
    queryKey: ["market-search", debounced],
    queryFn: () => api.marketSearch(debounced),
    enabled: open && debounced.length > 0,
    staleTime: 60_000,
  });
  const choose = (item: MarketSearchResult) => {
    setValue("company", item.name, { shouldDirty: true, shouldValidate: true });
    setValue("symbol", item.symbol, {
      shouldDirty: true,
      shouldValidate: true,
    });
    setOpen(false);
  };
  return (
    <div className="position-picker decision-instrument-picker">
      <input
        {...registration}
        value={company || ""}
        role="combobox"
        aria-label="搜索公司或证券"
        aria-expanded={open && Boolean(debounced)}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder="输入名称或代码搜索"
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(event) => {
          registration.onChange(event);
          if (symbol) setValue("symbol", "", { shouldDirty: true });
          setOpen(true);
        }}
      />
      {open && debounced && (
        <div className="picker-results" role="listbox">
          {search.isFetching ? (
            <p>正在搜索…</p>
          ) : search.data?.items.length ? (
            search.data.items.map((item) => (
              <button
                type="button"
                role="option"
                key={item.symbol}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(item)}
              >
                <span>
                  <strong>{item.name}</strong>
                  <small>
                    {item.symbol} · {item.market}
                  </small>
                  <small className="quote-source">
                    {item.price ? quotePriceMeta(item) : "无可用价格"}
                  </small>
                </span>
                <b>{item.price ? numberLabel(item.price) : "—"}</b>
              </button>
            ))
          ) : (
            <p>没有找到匹配标的</p>
          )}
        </div>
      )}
    </div>
  );
}

type DecisionForm = {
  caseId: string | null;
  relationType: DecisionRelation;
  caseTitle: string;
  caseType:
    | "single_asset"
    | "rotation"
    | "basket"
    | "pair_trade"
    | "hedge"
    | "event"
    | "other";
  company: string;
  symbol: string;
  action: "buy" | "add" | "reduce" | "sell" | "hold";
  decisionDate: string;
  targetWeight: number | null;
  nextReviewAt: string | null;
  planPriceMin: number | null;
  planPriceMax: number | null;
  planQuantity: number | null;
  executionDeadline: string | null;
  cancelConditions: string;
  legs: Array<{
    id?: string;
    company: string;
    symbol: string;
    action: "buy" | "add" | "reduce" | "sell" | "hold";
    targetWeight: number | null;
    planPriceMin: number | null;
    planPriceMax: number | null;
    planQuantity: number | null;
    executionDeadline: string | null;
    cancelConditions: string;
    role?:
      "primary" | "source" | "destination" | "hedge" | "benchmark" | "watch";
  }>;
  stopLossPlan: {
    enabled: boolean;
    threshold: number | null;
    actionText: string;
    startsOn: string;
    expiresOn: string | null;
    emailNotification: boolean;
  };
  answers: {
    thesis: string;
    whyNow: string;
    opportunityCost: string;
    marketContext: string;
    baseCase: string;
    downside: string;
    invalidation: string;
    discipline: string;
    emotion: string;
    fundingSource: string;
    whatChanged: string;
    technicalAnalysis: {
      enabled: boolean;
      timeframe: string;
      marketStructure: string;
      keyLevels: string;
      triggerConditions: string;
      invalidationConditions: string;
      exitPlan: string;
      indicators: string;
    };
  };
};
const technicalAnalysisDefaults = {
  enabled: false,
  timeframe: "",
  marketStructure: "",
  keyLevels: "",
  triggerConditions: "",
  invalidationConditions: "",
  exitPlan: "",
  indicators: "",
};
const decisionDefaults: DecisionForm = {
  caseId: null,
  relationType: "initial",
  caseTitle: "",
  caseType: "single_asset",
  company: "",
  symbol: "",
  action: "buy",
  decisionDate: today(),
  targetWeight: null,
  nextReviewAt: null,
  planPriceMin: null,
  planPriceMax: null,
  planQuantity: null,
  executionDeadline: null,
  cancelConditions: "",
  legs: [],
  stopLossPlan: {
    enabled: false,
    threshold: null,
    actionText: "",
    startsOn: today(),
    expiresOn: null,
    emailNotification: false,
  },
  answers: {
    thesis: "",
    whyNow: "",
    opportunityCost: "",
    marketContext: "",
    baseCase: "",
    downside: "",
    invalidation: "",
    discipline: "",
    emotion: "平静",
    fundingSource: "",
    whatChanged: "",
    technicalAnalysis: technicalAnalysisDefaults,
  },
};
function normalizeDecisionForm(body: DecisionForm): DecisionForm {
  const profile = decisionFieldProfiles[body.action];
  let normalized = body;
  if (!profile.allowsStopLoss || body.caseType !== "single_asset")
    normalized = {
      ...normalized,
      stopLossPlan: {
        ...normalized.stopLossPlan,
        enabled: false,
        emailNotification: false,
      },
    };
  if (body.action === "hold")
    normalized = {
      ...normalized,
      planPriceMin: null,
      planPriceMax: null,
      planQuantity: null,
      executionDeadline: null,
      cancelConditions: "",
      answers: { ...normalized.answers, fundingSource: "" },
    };
  if (!profile.needsNextReview)
    normalized = { ...normalized, nextReviewAt: null };
  const primary = {
    id: body.legs[0]?.id,
    company: normalized.company,
    symbol: normalized.symbol,
    action: normalized.action,
    targetWeight: normalized.targetWeight,
    planPriceMin: normalized.planPriceMin,
    planPriceMax: normalized.planPriceMax,
    planQuantity: normalized.planQuantity,
    executionDeadline: normalized.executionDeadline,
    cancelConditions: normalized.cancelConditions,
    role:
      normalized.caseType === "rotation" &&
      ["sell", "reduce"].includes(normalized.action)
        ? ("source" as const)
        : normalized.caseType === "rotation"
          ? ("destination" as const)
          : ("primary" as const),
  };
  return {
    ...normalized,
    caseTitle: normalized.caseTitle || normalized.company,
    legs:
      normalized.caseType === "single_asset"
        ? [primary]
        : [primary, ...normalized.legs.slice(1)],
  };
}

export function EditDecisionPage() {
  const { decisionId } = useParams({ from: "/decisions/$decisionId/edit" });
  return <DecisionFormPage initialId={decisionId} />;
}

export function DecisionFormPage({
  initialId = null,
}: {
  initialId?: string | null;
}) {
  const [step, setStep] = useState(0);
  const [draftId, setDraftId] = useState<string | null>(initialId);
  const [message, setMessage] = useState("");
  const suggestedSymbol = useRef("");
  const navigate = useNavigate();
  const client = useQueryClient();
  const { data } = useBootstrap();
  const emailSettings = useQuery({
    queryKey: ["notification-settings"],
    queryFn: api.notificationSettings,
  });
  const existing = useQuery({
    queryKey: ["decision", initialId],
    queryFn: () => api.decision(String(initialId)),
    enabled: Boolean(initialId),
  });
  const {
    register,
    handleSubmit,
    watch,
    getValues,
    reset,
    setValue,
    formState: { errors },
  } = useForm<DecisionForm>({ defaultValues: decisionDefaults });
  useEffect(() => {
    if (existing.data) {
      const d = existing.data;
      reset({
        caseId: d.case_id,
        relationType: d.relation_type,
        caseTitle: d.investmentCase?.title || d.company,
        caseType: d.investmentCase?.caseType || "single_asset",
        company: d.company,
        symbol: d.symbol,
        action: d.action as DecisionForm["action"],
        decisionDate: d.decision_date,
        targetWeight: d.target_weight,
        nextReviewAt: d.next_review_at,
        planPriceMin: d.plan_price_min,
        planPriceMax: d.plan_price_max,
        planQuantity: d.plan_quantity,
        executionDeadline: d.execution_deadline,
        cancelConditions: d.cancel_conditions,
        legs: (d.legs || []).map((leg) => ({
          ...leg,
          action: leg.action as DecisionForm["action"],
        })),
        stopLossPlan: d.stop_loss_plan || decisionDefaults.stopLossPlan,
        answers: {
          ...decisionDefaults.answers,
          ...d.answers,
          technicalAnalysis: {
            ...technicalAnalysisDefaults,
            ...d.answers.technicalAnalysis,
          },
        } as DecisionForm["answers"],
      });
    }
  }, [existing.data, reset]);
  const current = watch();
  const profile = decisionFieldProfiles[current.action];
  const readiness = decisionReadiness(
    { ...normalizeDecisionForm(current), id: draftId || undefined },
    { hasSnapshot: Boolean(data?.portfolio) },
  );
  const previousAction = useRef(current.action);
  const activeCase = data?.investmentCases.find(
    (item) =>
      item.status === "active" &&
      (canonicalClientSymbol(item.symbol) ===
        canonicalClientSymbol(current.symbol) ||
        item.instruments?.some(
          (instrument) =>
            canonicalClientSymbol(instrument.symbol) ===
            canonicalClientSymbol(current.symbol),
        )),
  );
  const priorDecision = data?.decisions.find(
    (item) =>
      item.id ===
      (current.caseId
        ? data.investmentCases.find((entry) => entry.id === current.caseId)
            ?.latestDecisionId
        : null),
  );
  useEffect(() => {
    if (
      initialId ||
      !current.symbol ||
      !activeCase ||
      suggestedSymbol.current === canonicalClientSymbol(current.symbol)
    )
      return;
    suggestedSymbol.current = canonicalClientSymbol(current.symbol);
    setValue("caseId", activeCase.id, { shouldDirty: true });
    setValue(
      "relationType",
      current.action === "sell" ? "exit" : "continuation",
      { shouldDirty: true },
    );
  }, [activeCase, current.action, current.symbol, initialId, setValue]);
  useEffect(() => {
    if (!current.caseId) return;
    const allowed = relationTypesByAction[current.action];
    if (!allowed.includes(current.relationType))
      setValue("relationType", allowed[0], { shouldDirty: true });
  }, [current.action, current.caseId, current.relationType, setValue]);
  useEffect(() => {
    if (!profile.allowsStopLoss && current.stopLossPlan.enabled) {
      setValue("stopLossPlan.enabled", false, { shouldDirty: true });
      setValue("stopLossPlan.emailNotification", false, { shouldDirty: true });
    }
  }, [current.stopLossPlan.enabled, profile.allowsStopLoss, setValue]);
  useEffect(() => {
    if (previousAction.current !== current.action && current.action === "sell")
      setValue("targetWeight", 0, { shouldDirty: true });
    previousAction.current = current.action;
  }, [current.action, setValue]);
  const save = useMutation({
    mutationFn: async (body: DecisionForm) => {
      const normalized = normalizeDecisionForm(body);
      return draftId
        ? api.updateDecision(draftId, normalized)
        : api.createDecision(normalized);
    },
    onSuccess: (result) => {
      setDraftId(result.id);
      setMessage("草稿已保存");
      client.invalidateQueries({ queryKey: ["bootstrap"] });
    },
  });
  const finalize = useMutation({
    mutationFn: async () => {
      const body = normalizeDecisionForm(getValues());
      let id = draftId;
      if (id) await api.updateDecision(id, body);
      else {
        const created = await api.createDecision(body);
        id = created.id;
        setDraftId(id);
      }
      return api.finalizeDecision(id);
    },
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: ["bootstrap"] });
      navigate({
        to: "/decisions/$decisionId",
        params: { decisionId: result.id },
      });
    },
  });
  const deleteDraft = useMutation({
    mutationFn: async () => {
      if (!draftId) throw new Error("草稿尚未保存");
      return api.deleteDecisionDraft(draftId);
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["bootstrap"] });
      navigate({ to: "/actions" });
    },
  });
  const steps = ["交易动作", "组合语境", "判断依据", "风险纪律", "确认固化"];
  const revisingFinalized = existing.data?.status === "finalized";
  function next() {
    handleSubmit(async (body) => {
      try {
        await save.mutateAsync(body);
        setStep(Math.min(4, step + 1));
        setMessage("");
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "保存失败");
      }
    })();
  }
  if (initialId && existing.isLoading) return <Loading />;
  if (existing.error) return <ErrorState message={existing.error.message} />;
  if (
    initialId &&
    existing.data &&
    (existing.data.status === "voided" ||
      existing.data.status === "failed" ||
      (existing.data.status === "finalized" &&
        existing.data.executions.length > 0))
  )
    return (
      <ErrorState
        message={
          existing.data.status === "voided"
            ? "已作废决策不可修改"
            : existing.data.status === "failed"
              ? "执行失败的决策不可修改"
              : "已有实际成交，原始决策已经永久锁定"
        }
      />
    );
  return (
    <main className="page decision-page">
      <PageTitle
        eyebrow={`DECISION NOTE · 0${step + 1}`}
        title={steps[step]}
        text={
          existing.data?.recording_mode === "post_trade"
            ? "成交事实已经单独固化。这里补充的判断会保留为成交后的记录，不会被标记成交易前判断。"
            : step === 4
              ? "确认后仍可在首笔成交前修改；一旦记录实际成交，原始决策将永久锁定。"
              : "每页只处理一种思考任务，系统会在风险较高时增加追问。"
        }
      />
      <div className="decision-layout">
        <aside className="stepper">
          <ol>
            {steps.map((title, index) => (
              <li
                className={`${index === step ? "active" : ""} ${index < step ? "done" : ""}`}
                key={title}
              >
                <button onClick={() => setStep(index)}>
                  <span>{index < step ? "✓" : `0${index + 1}`}</span>
                  {title}
                </button>
              </li>
            ))}
          </ol>
        </aside>
        <form
          className="sheet decision-sheet"
          onSubmit={(e) => e.preventDefault()}
        >
          {step === 0 && (
            <>
              <SectionTitle index="01" title="这笔交易会改变什么？" />
              <div className="form-grid">
                <Field label="决策结构">
                  <select {...register("caseType")}>
                    <option value="single_asset">单标的决策</option>
                    <option value="rotation">多标的换仓</option>
                    <option value="basket">一篮子配置</option>
                    <option value="pair_trade">配对交易</option>
                    <option value="hedge">主仓与对冲</option>
                    <option value="event">事件组合</option>
                    <option value="other">其他多标的案例</option>
                  </select>
                </Field>
                <Field label="投资案例名称" required>
                  <input
                    placeholder="例如：存储周期从 DRAM ETF 换仓美光"
                    {...register("caseTitle")}
                  />
                </Field>
              </div>
              <div className="action-cards">
                {Object.entries(actionLabel).map(([value, label]) => (
                  <label
                    className={current.action === value ? "selected" : ""}
                    key={value}
                  >
                    <input type="radio" value={value} {...register("action")} />
                    {label}
                  </label>
                ))}
              </div>
              <div className="form-grid">
                <Field
                  label={
                    current.caseType === "rotation"
                      ? "第一个动作标的"
                      : "公司 / 标的"
                  }
                  required
                >
                  <DecisionInstrumentPicker
                    company={current.company}
                    symbol={current.symbol}
                    registration={register("company", { required: true })}
                    setValue={setValue}
                  />
                  {errors.company && (
                    <small className="error-text">请填写标的</small>
                  )}
                </Field>
                <Field label="证券代码">
                  <input
                    placeholder="选择标的后自动填写"
                    {...register("symbol")}
                  />
                </Field>
                <Field label="决策日期" required>
                  <input type="date" {...register("decisionDate")} />
                </Field>
                <Field label={profile.targetWeightLabel} required>
                  <div className="suffix-input">
                    <NumericInput
                      {...register("targetWeight", {
                        setValueAs: optionalNumberFromInput,
                      })}
                    />
                    <span>%</span>
                  </div>
                </Field>
              </div>
              {current.caseType !== "single_asset" && (
                <section className="case-link-card">
                  <div>
                    <b>第二个决策动作</b>
                    <p>它与第一个动作共享同一套投资理由、风险判断和复盘。</p>
                  </div>
                  <div className="form-grid">
                    <Field label="动作">
                      <select defaultValue="buy" {...register("legs.1.action")}>
                        <option value="buy">新建仓</option>
                        <option value="add">加仓</option>
                        <option value="reduce">减仓</option>
                        <option value="sell">清仓</option>
                        <option value="hold">继续持有</option>
                      </select>
                    </Field>
                    <Field label="公司 / 标的" required>
                      <input {...register("legs.1.company")} />
                    </Field>
                    <Field label="证券代码" required>
                      <input {...register("legs.1.symbol")} />
                    </Field>
                    <Field label="目标仓位">
                      <div className="suffix-input">
                        <NumericInput
                          {...register("legs.1.targetWeight", {
                            setValueAs: optionalNumberFromInput,
                          })}
                        />
                        <span>%</span>
                      </div>
                    </Field>
                  </div>
                </section>
              )}
              {activeCase && (
                <section className="case-link-card">
                  <div>
                    <b>检测到进行中的投资案例</b>
                    <p>
                      {activeCase.title || activeCase.company} · 始于{" "}
                      {activeCase.openedAt}
                    </p>
                  </div>
                  <div className="form-grid">
                    <Field label="案例归属">
                      <select
                        {...register("caseId", {
                          setValueAs: (value) => value || null,
                        })}
                      >
                        <option value={activeCase.id}>继续当前投资案例</option>
                        <option value="">开始新的投资案例</option>
                      </select>
                    </Field>
                    {current.caseId && (
                      <Field label="与上次决策的关系">
                        <select {...register("relationType")}>
                          {relationTypesByAction[current.action].map(
                            (value) => (
                              <option value={value} key={value}>
                                {relationLabel[value]}
                              </option>
                            ),
                          )}
                        </select>
                      </Field>
                    )}
                  </div>
                  {priorDecision && (
                    <p className="case-prior-thesis">
                      上次判断：
                      {priorDecision.answers.thesis || "未填写核心逻辑"}
                    </p>
                  )}
                </section>
              )}
            </>
          )}
          {step === 1 && (
            <>
              <SectionTitle index="02" title={profile.contextTitle} />
              <SnapshotPreview portfolio={data?.portfolio || null} />
              <div className="form-grid">
                {profile.needsFunding && (
                  <Field label={profile.fundingLabel}>
                    <textarea
                      rows={4}
                      placeholder={profile.fundingPlaceholder}
                      {...register("answers.fundingSource")}
                    />
                  </Field>
                )}
                <Field label="机会成本">
                  <textarea
                    rows={4}
                    placeholder={profile.opportunityPlaceholder}
                    {...register("answers.opportunityCost")}
                  />
                </Field>
              </div>
              {(current.targetWeight || 0) >= 20 && (
                <AdaptivePrompt text="目标仓位达到20%以上：为什么这份集中风险是可以承受的？请在机会成本中一并说明。" />
              )}
            </>
          )}
          {step === 2 && (
            <>
              <SectionTitle index="03" title={profile.evidenceTitle} />
              {current.caseId && current.relationType !== "initial" && (
                <Field label="与上一次决策相比，哪些事实发生了变化？" required>
                  <textarea
                    rows={5}
                    placeholder="区分公司事实、估值变化与自己看法的变化。"
                    {...register("answers.whatChanged")}
                  />
                </Field>
              )}
              <Field label={profile.thesisLabel} required>
                <textarea
                  rows={6}
                  placeholder={profile.thesisPlaceholder}
                  {...register("answers.thesis")}
                />
              </Field>
              <div className="form-grid">
                <Field label={profile.whyNowLabel} required>
                  <textarea
                    rows={5}
                    placeholder={profile.whyNowPlaceholder}
                    {...register("answers.whyNow")}
                  />
                </Field>
                <Field label="市场环境">
                  <textarea
                    rows={5}
                    placeholder="只写与这笔决策直接相关的利率、周期、监管或市场情绪。"
                    {...register("answers.marketContext")}
                  />
                </Field>
              </div>
              <TechnicalAnalysisFields
                values={current.answers.technicalAnalysis}
                register={register}
              />
            </>
          )}
          {step === 3 && (
            <>
              <SectionTitle index="04" title="在情绪介入前定义证伪与行动" />
              <div className="form-grid">
                <Field label={profile.baseCaseLabel}>
                  <textarea
                    rows={5}
                    placeholder={profile.baseCasePlaceholder}
                    {...register("answers.baseCase")}
                  />
                </Field>
                <Field label={profile.downsideLabel} required>
                  <textarea
                    rows={5}
                    placeholder={profile.downsidePlaceholder}
                    {...register("answers.downside")}
                  />
                </Field>
              </div>
              <Field label={profile.invalidationLabel} required>
                <textarea
                  rows={5}
                  placeholder={profile.invalidationPlaceholder}
                  {...register("answers.invalidation")}
                />
              </Field>
              <Field label={profile.disciplineLabel} required>
                <textarea
                  rows={5}
                  placeholder={profile.disciplinePlaceholder}
                  {...register("answers.discipline")}
                />
              </Field>
              {profile.allowsStopLoss && (
                <section className="stop-plan-card">
                  <label className="stop-plan-toggle">
                    <input
                      type="checkbox"
                      {...register("stopLossPlan.enabled")}
                    />
                    <span>
                      <b>我有明确的价格止损规则</b>
                      <small>系统可以在每个交易日正式收盘后检查</small>
                    </span>
                  </label>
                  {current.stopLossPlan.enabled && (
                    <div className="stop-plan-fields">
                      <div className="form-grid">
                        <Field label="收盘价低于" required>
                          <NumericInput
                            placeholder="例如 118"
                            {...register("stopLossPlan.threshold", {
                              setValueAs: optionalNumberFromInput,
                            })}
                          />
                        </Field>
                        <Field label="开始检查日期" required>
                          <input
                            type="date"
                            {...register("stopLossPlan.startsOn")}
                          />
                        </Field>
                      </div>
                      <Field label="触发后承诺采取的动作" required>
                        <textarea
                          rows={3}
                          placeholder={profile.stopLossActionPlaceholder}
                          {...register("stopLossPlan.actionText")}
                        />
                      </Field>
                      <Field label="到期日期（留空表示触发前持续有效）">
                        <input
                          type="date"
                          {...register("stopLossPlan.expiresOn", {
                            setValueAs: (value) => value || null,
                          })}
                        />
                      </Field>
                      {current.stopLossPlan.threshold &&
                        current.stopLossPlan.actionText.trim() && (
                          <div className="email-plan-offer">
                            <label>
                              <input
                                type="checkbox"
                                {...register("stopLossPlan.emailNotification")}
                              />
                              <span>
                                <b>条件触发时发送邮件给我</b>
                                <small>只提醒，不会自动下单</small>
                              </span>
                            </label>
                            {current.stopLossPlan.emailNotification &&
                              !emailSettings.data?.email && (
                                <p>
                                  尚未设置接收邮箱。规则仍可保存，请在{" "}
                                  <Link to="/actions#monitoring">
                                    待行动的监控计划
                                  </Link>{" "}
                                  中补充邮箱。
                                </p>
                              )}
                          </div>
                        )}
                    </div>
                  )}
                </section>
              )}
              {current.action !== "hold" && (
                <>
                  <h3>{profile.executionTitle}</h3>
                  <div className="form-grid">
                    <Field label={profile.priceMinLabel} required>
                      <NumericInput
                        {...register("planPriceMin", {
                          setValueAs: optionalNumberFromInput,
                        })}
                      />
                    </Field>
                    <Field label={profile.priceMaxLabel} required>
                      <NumericInput
                        {...register("planPriceMax", {
                          setValueAs: optionalNumberFromInput,
                        })}
                      />
                    </Field>
                    <Field label={profile.quantityLabel} required>
                      <NumericInput
                        {...register("planQuantity", {
                          setValueAs: optionalNumberFromInput,
                        })}
                      />
                    </Field>
                    <Field label="执行期限" required>
                      <input type="date" {...register("executionDeadline")} />
                    </Field>
                  </div>
                  <Field label="取消执行的条件" required>
                    <textarea
                      rows={3}
                      placeholder={profile.cancelPlaceholder}
                      {...register("cancelConditions")}
                    />
                  </Field>
                </>
              )}
              <div className="form-grid">
                {profile.needsNextReview && (
                  <Field label="下次复查日期" required>
                    <input type="date" {...register("nextReviewAt")} />
                  </Field>
                )}
                <Field label="此刻情绪">
                  <select {...register("answers.emotion")}>
                    <option>平静</option>
                    <option>害怕错过</option>
                    <option>急于回本</option>
                    <option>过度自信</option>
                    <option>从众</option>
                    <option>恐慌</option>
                  </select>
                </Field>
              </div>
              {current.answers.emotion !== "平静" && (
                <AdaptivePrompt text="当前情绪可能影响执行：考虑设置24小时冷静期或改为分批执行。" />
              )}
            </>
          )}
          {step === 4 && (
            <DecisionReview values={current} readiness={readiness} />
          )}{" "}
          {message && <div className="inline-message">{message}</div>}
          {(save.error || finalize.error || deleteDraft.error) && (
            <FormError
              error={(save.error || finalize.error || deleteDraft.error)!}
            />
          )}
          <div className="actions decision-form-actions">
            {existing.data?.status === "draft" &&
              !existing.data.executions.length && (
                <button
                  type="button"
                  className="secondary danger"
                  disabled={deleteDraft.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `永久删除“${existing.data?.company || "未命名"}”草稿？此操作无法撤销。`,
                      )
                    )
                      deleteDraft.mutate();
                  }}
                >
                  {deleteDraft.isPending ? "正在删除" : "删除草稿"}
                </button>
              )}
            <button
              type="button"
              className="secondary"
              onClick={() =>
                step ? setStep(step - 1) : save.mutate(getValues())
              }
            >
              {step ? "← 上一步" : "保存草稿"}
            </button>
            {step < 4 ? (
              <button
                type="button"
                className="primary"
                onClick={next}
                disabled={save.isPending}
              >
                保存并继续 →
              </button>
            ) : (
              <button
                type="button"
                className="primary commit"
                onClick={() => finalize.mutate()}
                disabled={!readiness.ready || finalize.isPending}
              >
                {finalize.isPending
                  ? "正在固化"
                  : revisingFinalized
                    ? "重新确认并固化"
                    : "确认并固化决策"}
              </button>
            )}
          </div>
        </form>
      </div>
    </main>
  );
}

export function DecisionDetailPage() {
  const { decisionId } = useParams({ from: "/decisions/$decisionId" });
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["decision", decisionId],
    queryFn: () => api.decision(decisionId),
  });
  const portfolioQuery = useBootstrap();
  const [mode, setMode] = useState<"execution" | "review" | null>(null);
  if (query.isLoading) return <Loading />;
  if (query.error || !query.data)
    return <ErrorState message={query.error?.message} />;
  const d = query.data;
  const refresh = async () => {
    setMode(null);
    await client.invalidateQueries({ queryKey: ["decision", decisionId] });
    await client.invalidateQueries({ queryKey: ["bootstrap"] });
  };
  const progress = d.executionProgress;
  const progressText=progress.comparable
    ?`计划执行 ${progress.executedQuantity ?? "—"} / ${progress.plannedQuantity ?? "—"}（${progress.completionPercent == null ? "—" : percent(progress.completionPercent)}）\n建仓 ${progress.grossEntryQuantity ?? "—"} · 退出 ${progress.grossExitQuantity ?? "—"} · 套保买/卖 ${progress.hedgeBuyQuantity ?? 0}/${progress.hedgeSellQuantity ?? 0} · 调整买/卖 ${progress.adjustmentBuyQuantity ?? 0}/${progress.adjustmentSellQuantity ?? 0} · 当前开放 ${progress.openQuantity ?? "—"}\n建仓完成 ${progress.entryCompletionPercent == null ? "—" : percent(progress.entryCompletionPercent)} · 退出完成 ${progress.exitCompletionPercent == null ? "—" : percent(progress.exitCompletionPercent)}\n平均建仓价 ${progress.averagePrice?.toFixed(2) ?? "—"}；相对计划中点 ${progress.priceDeviationPercent == null ? "—" : `${progress.priceDeviationPercent >= 0 ? "+" : ""}${progress.priceDeviationPercent.toFixed(2)}%`}`
    :`本 Decision 包含不可直接净额化的多个 Leg；以下数量按 Leg/标的分别展示：\n${progress.byLeg.map((leg,index)=>`${index+1}. ${leg.symbol} · ${actionLabel[leg.action as keyof typeof actionLabel]}\n   计划执行 ${leg.executedQuantity} / ${leg.plannedQuantity ?? "—"}（${leg.completionPercent==null?"—":percent(leg.completionPercent)}）\n   建仓 ${leg.grossEntryQuantity} · 退出 ${leg.grossExitQuantity} · 套保买/卖 ${leg.hedgeBuyQuantity}/${leg.hedgeSellQuantity} · 调整买/卖 ${leg.adjustmentBuyQuantity}/${leg.adjustmentSellQuantity} · 当前开放 ${leg.openQuantity}`).join("\n")}`;
  const profile = decisionFieldProfiles[d.action];
  return (
    <main className="page narrow">
      <div className="detail-title">
        <div>
          <p className="eyebrow">DECISION RECORD</p>
          <h1>{d.company}</h1>
          <p>
            {d.symbol} · {actionLabel[d.action]} · {d.decision_date}
          </p>
          {d.status === "draft" ? (
            <Link
              className="text-link"
              to="/decisions/$decisionId/edit"
              params={{ decisionId: d.id }}
            >
              {d.recording_mode === "post_trade"
                ? "补全成交后的决策记录 →"
                : "继续编辑草稿 →"}
            </Link>
          ) : d.status === "finalized" && !d.executions.length ? (
            <Link
              className="text-link"
              to="/decisions/$decisionId/edit"
              params={{ decisionId: d.id }}
            >
              首笔成交前可修改 →
            </Link>
          ) : null}
        </div>
        <div className={`status ${d.status}`}>
          {d.status === "finalized"
            ? d.executions.length
              ? "已锁定"
              : "待成交"
            : d.status === "failed"
              ? "执行失败"
              : d.status === "voided"
                ? "已作废"
                : d.recording_mode === "post_trade"
                  ? "成交后待补全"
                  : "草稿"}
        </div>
      </div>
      {d.status === "voided" && (
        <AdaptivePrompt
          text={`这笔正式决策已作废：${d.void_reason || "未填写原因"}`}
        />
      )}
      {d.status === "failed" && (
        <AdaptivePrompt
          text={`这笔正式决策执行失败：${d.failure_reason || "未填写原因"}。它仍属于案例历史，可以继续复盘或结束案例。`}
        />
      )}
      <div className="detail-grid">
        <section className="panel record">
          <div className="record-meta">
            <div>
              <small>{profile.targetWeightLabel}</small>
              <b>{d.target_weight == null ? "—" : percent(d.target_weight)}</b>
            </div>
            {profile.needsNextReview && (
              <div>
                <small>复查日期</small>
                <b>{d.next_review_at || "—"}</b>
              </div>
            )}
            <div>
              <small>内容指纹</small>
              <b className="hash">
                {String(
                  (d as DecisionDetail & { content_hash?: string })
                    .content_hash || "—",
                ).slice(0, 12)}
              </b>
            </div>
          </div>
          {d.investmentCase && (
            <InvestmentCaseTimeline
              currentId={d.id}
              investmentCase={d.investmentCase}
              decisions={d.caseDecisions}
            />
          )}
          {d.relation_type !== "initial" && (
            <RecordSection
              title={`与上次决策相比 · ${relationLabel[d.relation_type]}`}
              text={d.answers.whatChanged}
            />
          )}
          {d.legs && d.legs.length > 1 && (
            <RecordSection
              title="决策动作"
              text={d.legs
                .map(
                  (leg, index) =>
                    `${index + 1}. ${actionLabel[leg.action]} ${leg.company}（${leg.symbol}）\n   计划数量 ${leg.planQuantity ?? "—"} · 目标仓位 ${leg.targetWeight ?? "—"}% · 价格 ${leg.planPriceMin ?? "—"}–${leg.planPriceMax ?? "—"}`,
                )
                .join("\n")}
            />
          )}
          <RecordSection title={profile.thesisLabel} text={d.answers.thesis} />
          <RecordSection title={profile.whyNowLabel} text={d.answers.whyNow} />
          {d.answers.technicalAnalysis?.enabled && (
            <RecordSection
              title="技术分析判断"
              text={technicalAnalysisText(d.answers.technicalAnalysis)}
            />
          )}
          <RecordSection
            title={profile.downsideLabel}
            text={d.answers.downside}
          />
          <RecordSection
            title={profile.invalidationLabel}
            text={d.answers.invalidation}
          />
          <RecordSection
            title={profile.disciplineLabel}
            text={d.answers.discipline}
          />
          {profile.allowsStopLoss && d.stop_loss_plan?.enabled && (
            <RecordSection
              title="结构化止损计划"
              text={`正式收盘价低于 ${d.stop_loss_plan.threshold ?? "—"}\n触发动作：${d.stop_loss_plan.actionText}\n开始：${d.stop_loss_plan.startsOn}${d.stop_loss_plan.expiresOn ? `；到期：${d.stop_loss_plan.expiresOn}` : "；触发前持续有效"}\n邮件通知：${d.stop_loss_plan.emailNotification ? "已加入" : "未加入"}`}
            />
          )}
          {d.action !== "hold" && (
            <>
              <RecordSection
                title={profile.executionTitle}
                text={`价格 ${d.plan_price_min ?? "—"}–${d.plan_price_max ?? "—"}；数量 ${d.plan_quantity ?? "—"}；期限 ${d.execution_deadline ?? "—"}\n取消条件：${d.cancel_conditions || "—"}`}
              />
              <RecordSection
                title="累计执行"
                text={progressText}
              />
            </>
          )}
          <DecisionPortfolioSnapshot
            portfolio={d.portfolioSnapshot}
            summary={d.portfolioSummary}
          />
        </section>
        <aside className="timeline-panel">
          {d.status === "finalized" ? (
            <div className="timeline-actions">
              <button className="primary" onClick={() => setMode("execution")}>
                ＋ 记录成交
              </button>
              <button className="secondary" onClick={() => setMode("review")}>
                ＋ 添加复盘
              </button>
            </div>
          ) : d.status === "voided" || d.status === "failed" ? (
            <div className="timeline-actions">
              <button className="secondary" onClick={() => setMode("review")}>
                ＋ 添加决策复盘
              </button>
            </div>
          ) : (
            <AdaptivePrompt
              text={
                d.recording_mode === "post_trade"
                  ? "成交事实和组合快照已经保存；请补全决策依据并固化。补充内容会明确保留为成交后记录。"
                  : "这仍是草稿。完成必要信息并固化后，才能追加成交和复盘。"
              }
            />
          )}
          <h3>后续记录</h3>
          {!d.executions.length && !d.reviews.length ? (
            <p className="muted">尚无成交或复盘。原始决策会保持不变。</p>
          ) : (
            <Timeline decision={d} />
          )}
          {d.status !== "draft" && (
            <DecisionMaintenance decision={d} onSaved={refresh} />
          )}{" "}
          {d.status === "finalized" && (
            <a
              className="export-link"
              href={apiUrl(`/api/decisions/${d.id}/export`)}
            >
              导出 Markdown ↓
            </a>
          )}
        </aside>
      </div>
      {mode && (
        <EntryModal
          mode={mode}
          decision={d}
          accounts={portfolioQuery.data?.portfolio?.accounts || []}
          onClose={() => setMode(null)}
          onSaved={refresh}
        />
      )}
    </main>
  );
}

function EntryModal({
  mode,
  decision,
  accounts,
  onClose,
  onSaved,
}: {
  mode: "execution" | "review";
  decision: DecisionDetail;
  accounts: Portfolio["accounts"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { register, handleSubmit, watch } = useForm<Record<string, unknown>>();
  const stockConnect = Boolean(watch("stockConnect"));
  const defaultSide=["reduce","sell"].includes(decision.action)?"sell":"buy";
  const side=String(watch("side")||defaultSide);
  const selectedLegId=String(watch("decisionLegId")||"");
  const selectedLeg=decision.legs?.find(leg=>leg.id===selectedLegId)||decision.legs?.[0];
  const selectedAccountKey=String(watch("accountKey")||(accounts.length===1?accounts[0].account_key:""));
  const selectedAccount=accounts.find(account=>account.account_key===selectedAccountKey);
  const currentQuantity=Number(selectedAccount?.positions.find(position=>position.symbol.toUpperCase()===(selectedLeg?.symbol||decision.symbol).toUpperCase())?.quantity||0);
  const requestedQuantity=Number(watch("quantity")||0);
  const derivedPositionEffect=side==="buy"?(currentQuantity>0?"increase":"open"):(requestedQuantity>0&&requestedQuantity>=currentQuantity?"close":"reduce");
  const mutation = useMutation<{ id: string }, Error, Record<string, unknown>>({
    mutationFn: (body) =>
      mode === "execution"
        ? api.addExecution(decision.id, body)
        : api.addReview(decision.id, body),
    onSuccess: onSaved,
  });
  const isExit =
    decision.action === "sell" &&
    Number(decision.executionProgress.completionPercent || 0) >= 100;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit((body) => mutation.mutate(body))}
      >
        <button type="button" className="modal-close" onClick={onClose}>
          ×
        </button>
        <p className="eyebrow">
          {mode === "execution" ? "ACTUAL EXECUTION" : "FOLLOW-UP REVIEW"}
        </p>
        <h2>{mode === "execution" ? "记录实际成交" : "追加投资复盘"}</h2>
        {mode === "execution" ? (
          <>
            <AdaptivePrompt
              text={`保存后会自动更新所选券商的持仓、现金并生成新组合快照。原计划：价格 ${decision.plan_price_min ?? "—"}–${decision.plan_price_max ?? "—"}，数量 ${decision.plan_quantity ?? "—"}，期限 ${decision.execution_deadline ?? "—"}`}
            />
            <div className="form-grid">
              {decision.legs && decision.legs.length > 1 && (
                <Field label="决策动作" required>
                  <select defaultValue="" {...register("decisionLegId")}>
                    <option value="">请选择具体动作</option>
                    {decision.legs.map((leg) => (
                      <option value={leg.id} key={leg.id}>
                        {actionLabel[leg.action]} · {leg.company}（{leg.symbol}
                        ）
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="券商账户" required>
                <select
                  defaultValue={
                    accounts.length === 1 ? accounts[0].account_key : ""
                  }
                  {...register("accountKey")}
                >
                  <option value="">请选择券商</option>
                  {accounts.map((account) => (
                    <option
                      key={account.account_key}
                      value={account.account_key}
                    >
                      {account.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="方向">
                <select
                  defaultValue={
                    defaultSide
                  }
                  {...register("side")}
                >
                  <option value="buy">买入</option>
                  <option value="sell">卖出</option>
                </select>
              </Field>
              <Field label="生命周期角色" required>
                <select defaultValue={defaultSide==="sell"?"exit":"entry"} {...register("lifecycleRole")}>
                  <option value="entry">Entry · 建仓 / 回补</option>
                  <option value="exit">Exit · 减仓 / 平仓</option>
                  <option value="hedge">Hedge · 套保</option>
                  <option value="adjustment">Adjustment · 调整</option>
                </select>
              </Field>
              <Field label="持仓影响（服务端派生）">
                <input readOnly value={derivedPositionEffect} aria-label="持仓影响" />
              </Field>
              <Field label="成交时间">
                <input
                  type="datetime-local"
                  defaultValue={`${today()}T09:30`}
                  {...register("executedAt")}
                />
              </Field>
              <Field label="成交价格（交割单原币）">
                <NumericInput
                  {...register("price", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="数量">
                <NumericInput
                  {...register("quantity", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="工具类型">
                <select defaultValue="equity" {...register("instrumentType")}>
                  <option value="equity">股票 / ETF（乘数 1）</option>
                  <option value="option">期权（数量为张数）</option>
                  <option value="fund">基金</option>
                  <option value="bond">债券</option>
                  <option value="crypto">加密资产</option>
                  <option value="other">其他</option>
                </select>
              </Field>
              <Field label="合约乘数（期权必填）">
                <NumericInput
                  placeholder="非期权留空，默认 1"
                  {...register("contractMultiplier", {
                    setValueAs: optionalNumberFromInput,
                  })}
                />
              </Field>
              <Field label="交割单费用">
                <NumericInput
                  defaultValue={0}
                  {...register("fees", { setValueAs: numberFromInput })}
                />
              </Field>
              <Field label="费用币种">
                <select defaultValue="" {...register("feesCurrency")}>
                  <option value="">按账户现金币种</option>
                  <option>CNY</option>
                  <option>HKD</option>
                  <option>USD</option>
                </select>
              </Field>
            </div>
            <label className="checkbox-line">
              <input type="checkbox" {...register("stockConnect")} />
              这是港股通成交（HKD 报价、CNY 结算）
            </label>
            {stockConnect && (
              <div className="form-grid">
                <Field label="交割单券商">
                  <input
                    placeholder="例如：示例券商"
                    {...register("contractNote.broker")}
                  />
                </Field>
                <Field label="人民币结算本金（如有）">
                  <NumericInput
                    placeholder="照抄交割单，不含费用"
                    {...register("contractNote.settlementPrincipal.amount", {
                      setValueAs: optionalNumberFromInput,
                    })}
                  />
                  <input
                    type="hidden"
                    value="CNY"
                    {...register("contractNote.settlementPrincipal.currency")}
                  />
                  <input
                    type="hidden"
                    value="人民币结算本金"
                    {...register("contractNote.settlementPrincipal.fieldName")}
                  />
                </Field>
                <Field label="人民币净现金额（如有）">
                  <NumericInput
                    placeholder="照抄交割单实际收付金额"
                    {...register("contractNote.netCashAmount.amount", {
                      setValueAs: optionalNumberFromInput,
                    })}
                  />
                  <input
                    type="hidden"
                    value="CNY"
                    {...register("contractNote.netCashAmount.currency")}
                  />
                  <input
                    type="hidden"
                    value="人民币净现金额"
                    {...register("contractNote.netCashAmount.fieldName")}
                  />
                </Field>
                <Field label="券商结算汇率（交割单有才填）">
                  <NumericInput
                    placeholder="原样抄录；无需自行计算"
                    {...register("contractNote.brokerSettlementRate.rate", {
                      setValueAs: optionalNumberFromInput,
                    })}
                  />
                  <input
                    type="hidden"
                    value="券商结算汇率"
                    {...register("contractNote.brokerSettlementRate.fieldName")}
                  />
                  <input
                    type="hidden"
                    value="HKD"
                    {...register(
                      "contractNote.brokerSettlementRate.quoteCurrency",
                    )}
                  />
                  <input
                    type="hidden"
                    value="CNY"
                    {...register(
                      "contractNote.brokerSettlementRate.settlementCurrency",
                    )}
                  />
                </Field>
              </div>
            )}
            <details>
              <summary>兼容旧版的显式结算字段</summary>
              <div className="form-grid">
                <Field label="报价币种">
                  <select defaultValue="" {...register("quoteCurrency")}>
                    <option value="">按证券代码推断</option>
                    <option>CNY</option>
                    <option>HKD</option>
                    <option>USD</option>
                  </select>
                </Field>
                <Field label="结算币种">
                  <select defaultValue="" {...register("settlementCurrency")}>
                    <option value="">按账户现金币种</option>
                    <option>CNY</option>
                    <option>HKD</option>
                    <option>USD</option>
                  </select>
                </Field>
                <Field label="显式结算本金">
                  <NumericInput
                    {...register("settlementAmount", {
                      setValueAs: optionalNumberFromInput,
                    })}
                  />
                </Field>
                <Field label="显式结算汇率">
                  <NumericInput
                    {...register("settlementFxRate", {
                      setValueAs: optionalNumberFromInput,
                    })}
                  />
                </Field>
              </div>
            </details>
            <Field label="执行偏差说明">
              <textarea
                rows={4}
                placeholder="实际执行与计划是否一致？为什么？"
                {...register("note")}
              />
            </Field>
            <p className="form-note">
              港股通只需照抄交割单。若没有人民币结算金额或券商汇率，系统会使用现有
              HKD/CNY
              行情汇率估算人民币现金；该金额会明确标记为估算值，并非券商最终交收金额。汇率不可用或过期时不会保存成交。
            </p>
          </>
        ) : (
          <>
            <div className="form-grid">
              <Field label="复盘类型">
                <select
                  defaultValue={
                    isExit
                      ? "exit"
                      : decision.status === "voided" ||
                          decision.status === "failed"
                        ? "event"
                        : "periodic"
                  }
                  {...register("reviewType")}
                >
                  <option value="periodic">定期复盘</option>
                  <option value="event">事件复盘</option>
                  <option value="exit">退出复盘</option>
                </select>
              </Field>
              <Field label="论文状态">
                <select {...register("thesisStatus")}>
                  <option value="stronger">增强</option>
                  <option value="unchanged">未变</option>
                  <option value="weaker">弱化</option>
                  <option value="broken">破裂</option>
                </select>
              </Field>
              <Field label="下一步动作">
                <select
                  defaultValue={isExit ? "exit" : "observe"}
                  {...register("nextAction")}
                >
                  <option value="observe">继续观察</option>
                  <option value="hold">继续持有</option>
                  <option value="add">考虑加仓</option>
                  <option value="reduce">考虑减仓</option>
                  <option value="exit">退出</option>
                </select>
              </Field>
              <Field label="复盘日期">
                <input
                  type="date"
                  defaultValue={today()}
                  {...register("reviewedAt")}
                />
              </Field>
              <Field label="下次复查（退出复盘可不填）">
                <input type="date" {...register("nextReviewAt")} />
              </Field>
            </div>
            <Field label="发生了什么？">
              <textarea rows={5} {...register("outcome")} />
            </Field>
            <Field label="学到了什么？">
              <textarea rows={4} {...register("lessons")} />
            </Field>
            <h3>分项评分（1–5）</h3>
            <div className="score-grid">
              {[
                ["judgmentScore", "判断质量"],
                ["executionScore", "执行质量"],
                ["resultScore", "结果质量"],
                ["luckScore", "运气影响"],
              ].map(([name, label]) => (
                <Field label={label} key={name}>
                  <select
                    defaultValue="3"
                    {...register(name, {
                      setValueAs: (value) => Number(value),
                    })}
                  >
                    {[1, 2, 3, 4, 5].map((score) => (
                      <option value={score} key={score}>
                        {score} 分
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
          </>
        )}
        {mutation.error && <FormError error={mutation.error} />}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          <button className="primary">保存记录</button>
        </div>
      </form>
    </div>
  );
}

function DecisionMaintenance({
  decision,
  onSaved,
}: {
  decision: DecisionDetail;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState<"void" | "fail" | "correction" | null>(null);
  const [target, setTarget] = useState("");
  const { register, handleSubmit, reset } = useForm<Record<string, unknown>>();
  const mutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      if (mode === "void")
        return api.voidDecision(decision.id, String(body.reason || ""));
      if (mode === "fail")
        return api.failDecision(decision.id, String(body.reason || ""));
      const [recordType, recordId] = target.split(":");
      const correctedData =
        recordType === "execution"
          ? {
              executed_at: body.correctedAt,
              price: body.price,
              quantity: body.quantity,
              instrument_type: body.instrumentType,
              contract_multiplier: body.contractMultiplier,
              fees: body.fees,
              note: body.summary,
            }
          : {
              reviewed_at: body.correctedAt,
              outcome: body.summary,
              lessons: body.lessons,
              next_review_at: body.nextReviewAt,
            };
      return api.addCorrection(decision.id, {
        recordType,
        recordId,
        reason: body.reason,
        correctedData,
      });
    },
    onSuccess: () => {
      setMode(null);
      reset();
      onSaved();
    },
  });
  const records = [
    ...decision.executions.map((item) => ({
      value: `execution:${item.id}`,
      label: `成交 ${String(item.executed_at).slice(0, 10)} · ${item.quantity}@${item.price}`,
    })),
    ...decision.reviews.map((item) => ({
      value: `review:${item.id}`,
      label: `复盘 ${item.reviewed_at} · ${item.outcome}`,
    })),
  ];
  const targetType = target.split(":")[0];
  return (
    <>
      <div className="maintenance-actions">
        {records.length > 0 && (
          <button className="text-link" onClick={() => setMode("correction")}>
            更正事实
          </button>
        )}
        {decision.status === "finalized" && (
          <>
            <button
              className="text-link danger"
              onClick={() => setMode("fail")}
            >
              标记执行失败
            </button>
            <button
              className="text-link danger"
              onClick={() => setMode("void")}
            >
              作废决策
            </button>
          </>
        )}
        {decision.status === "voided" && (
          <button className="text-link danger" onClick={() => setMode("fail")}>
            改标为执行失败
          </button>
        )}
      </div>
      {mode && (
        <div className="modal-backdrop" onClick={() => setMode(null)}>
          <form
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmit((body) => mutation.mutate(body))}
          >
            <button
              type="button"
              className="modal-close"
              onClick={() => setMode(null)}
            >
              ×
            </button>
            <p className="eyebrow">AUDIT TRAIL</p>
            <h2>
              {mode === "void"
                ? "作废正式决策"
                : mode === "fail"
                  ? "标记决策执行失败"
                  : "追加事实更正"}
            </h2>
            {mode === "correction" && (
              <>
                <Field label="需要更正的记录" required>
                  <select
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="">请选择</option>
                    {records.map((item) => (
                      <option value={item.value} key={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {target && (
                  <>
                    <Field label="更正后的日期/时间">
                      <input {...register("correctedAt")} />
                    </Field>
                    {targetType === "execution" ? (
                      <div className="form-grid">
                        <Field label="正确价格">
                          <NumericInput
                            {...register("price", {
                              setValueAs: optionalNumberFromInput,
                            })}
                          />
                        </Field>
                        <Field label="正确数量">
                          <NumericInput
                            {...register("quantity", {
                              setValueAs: optionalNumberFromInput,
                            })}
                          />
                        </Field>
                        <Field label="正确工具类型">
                          <select defaultValue="" {...register("instrumentType")}>
                            <option value="">保持原值</option>
                            <option value="equity">股票 / ETF</option>
                            <option value="option">期权</option>
                            <option value="fund">基金</option>
                            <option value="bond">债券</option>
                            <option value="crypto">加密资产</option>
                            <option value="other">其他</option>
                          </select>
                        </Field>
                        <Field label="正确合约乘数">
                          <NumericInput
                            placeholder="期权必填"
                            {...register("contractMultiplier", {
                              setValueAs: optionalNumberFromInput,
                            })}
                          />
                        </Field>
                        <Field label="正确费用">
                          <NumericInput
                            {...register("fees", {
                              setValueAs: optionalNumberFromInput,
                            })}
                          />
                        </Field>
                      </div>
                    ) : (
                      <>
                        <Field label="正确的事实结论">
                          <textarea rows={4} {...register("summary")} />
                        </Field>
                        <Field label="正确的经验">
                          <textarea rows={3} {...register("lessons")} />
                        </Field>
                        <Field label="正确的下次复查日期">
                          <input type="date" {...register("nextReviewAt")} />
                        </Field>
                      </>
                    )}
                  </>
                )}
              </>
            )}
            <Field
              label={
                mode === "void"
                  ? "作废原因"
                  : mode === "fail"
                    ? "执行失败原因"
                    : "更正原因"
              }
              required
            >
              <textarea rows={4} {...register("reason")} />
            </Field>
            {mutation.error && <FormError error={mutation.error as Error} />}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setMode(null)}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={mode === "correction" && !target}
              >
                {mode === "void" ? "确认作废" : "保存更正"}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

function CountSummary({
  items,
  className = "",
}: {
  items: Array<{
    label: string;
    value: number;
    href?: string;
    active?: boolean;
  }>;
  className?: string;
}) {
  return (
    <section
      className={`count-summary ${className}`}
      aria-label={items.map((item) => `${item.label} ${item.value}`).join("，")}
    >
      <div className="count-summary-labels">
        {items.map((item, index) => (
          <span className={item.active ? "active" : ""} key={item.label}>
            {index > 0 && <i>/</i>}
            {item.href ? (
              <NextLink href={item.href}>{item.label}</NextLink>
            ) : (
              item.label
            )}
          </span>
        ))}
      </div>
      <div className="count-summary-values">
        {items.map((item, index) => (
          <strong className={item.active ? "active" : ""} key={item.label}>
            {index > 0 && <i>/</i>}
            {item.href ? (
              <NextLink
                href={item.href}
                aria-label={`${item.label} ${item.value}`}
              >
                {item.value}
              </NextLink>
            ) : (
              item.value
            )}
          </strong>
        ))}
      </div>
    </section>
  );
}
function PanelHead({
  title,
  meta,
  action,
}: {
  title: string;
  meta: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="panel-head">
      <div>
        <h2>{title}</h2>
        <p>{meta}</p>
      </div>
      {action}
    </div>
  );
}
function DecisionList({ decisions }: { decisions: Decision[] }) {
  return (
    <div className="decision-list">
      {decisions.map((d) => (
        <Link
          to={
            d.status === "draft"
              ? "/decisions/$decisionId/edit"
              : "/decisions/$decisionId"
          }
          params={{ decisionId: d.id }}
          key={d.id}
        >
          <span className={`decision-state ${d.status}`}>
            {d.status === "finalized"
              ? "已固化"
              : d.status === "failed"
                ? "执行失败"
                : d.status === "voided"
                  ? "已作废"
                  : "草稿"}
          </span>
          <div>
            <b>{d.company}</b>
            <small>
              {d.decision_date} · {actionLabel[d.action]} · 目标{" "}
              {d.target_weight == null ? "—" : percent(d.target_weight)}
            </small>
          </div>
          <div className="counts">
            {Number(d.execution_count || 0) > 0 && (
              <span>{d.execution_count} 成交</span>
            )}
            {Number(d.review_count || 0) > 0 && (
              <span>{d.review_count} 复盘</span>
            )}
          </div>
          <i>→</i>
        </Link>
      ))}
    </div>
  );
}

function InvestmentCaseList({
  investmentCases,
  decisions,
}: {
  investmentCases: InvestmentCase[];
  decisions: Decision[];
}) {
  return (
    <div className="case-record-list">
      {investmentCases.map((investmentCase) => (
        <InvestmentCaseTimeline
          key={investmentCase.id}
          currentId=""
          investmentCase={investmentCase}
          decisions={orderCaseDecisions(
            decisions.filter(
              (decision) => decision.case_id === investmentCase.id,
            ),
          )}
          variant="list"
        />
      ))}
    </div>
  );
}

function orderCaseDecisions(decisions: Decision[]) {
  return [...decisions].sort(
    (left, right) =>
      left.decision_date.localeCompare(right.decision_date) ||
      String(left.created_at || left.updated_at).localeCompare(
        String(right.created_at || right.updated_at),
      ),
  );
}

function CaseDecisionRow({
  decision,
  index,
  total,
}: {
  decision: Decision;
  index: number;
  total: number;
}) {
  const summary =
    decision.relation_type === "initial"
      ? decision.answers.thesis
      : decision.answers.whatChanged || decision.answers.thesis;
  return (
    <Link
      className={`case-decision-row ${decision.status}`}
      to={
        decision.status === "draft"
          ? "/decisions/$decisionId/edit"
          : "/decisions/$decisionId"
      }
      params={{ decisionId: decision.id }}
    >
      <div className="case-sequence">
        <i>{index + 1}</i>
        {index < total - 1 && <span />}
      </div>
      <div className="case-decision-content">
        <header>
          <div>
            <span>
              {relationLabel[decision.relation_type] || relationLabel.initial}
            </span>
            <b>{actionLabel[decision.action]}</b>
          </div>
          <em className={`decision-state ${decision.status}`}>
            {decision.status === "finalized"
              ? "已固化"
              : decision.status === "failed"
                ? "执行失败"
                : decision.status === "voided"
                  ? "已作废"
                  : "草稿"}
          </em>
        </header>
        <h3>{decision.decision_date} 的决策</h3>
        <p>{summary || "未填写决策变化摘要"}</p>
        <footer>
          <span>
            目标仓位{" "}
            {decision.target_weight == null
              ? "—"
              : percent(decision.target_weight)}
          </span>
          {Number(decision.execution_count || 0) > 0 && (
            <span>{decision.execution_count} 笔成交</span>
          )}
          {Number(decision.review_count || 0) > 0 && (
            <span>{decision.review_count} 次复盘</span>
          )}
        </footer>
      </div>
      <strong>→</strong>
    </Link>
  );
}
function Empty({
  title,
  text,
  link,
  linkText,
}: {
  title: string;
  text: string;
  link?: string;
  linkText?: string;
}) {
  return (
    <div className="empty">
      <div>○</div>
      <h3>{title}</h3>
      <p>{text}</p>
      {link && linkText && <Link to={link}>{linkText} →</Link>}
    </div>
  );
}
function PageTitle({
  eyebrow,
  title,
  text,
}: {
  eyebrow: string;
  title: string;
  text: string;
}) {
  return (
    <div className="page-title">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <span>{text}</span>
    </div>
  );
}
function SectionTitle({ index, title }: { index: string; title: string }) {
  return (
    <div className="section-title">
      <span>{index}</span>
      <h2>{title}</h2>
    </div>
  );
}
function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required && <em>必答</em>}
      </span>
      {children}
    </label>
  );
}
function SnapshotPreview({ portfolio }: { portfolio: Portfolio | null }) {
  if (!portfolio)
    return (
      <AdaptivePrompt text="尚未建立组合快照。可以继续保存草稿，但必须先建立组合才能正式固化。" />
    );
  return (
    <div className="snapshot-preview">
      <div>
        <small>分币种合计</small>
        <b>{portfolioTotalsLabel(portfolio)}</b>
      </div>
      <div>
        <small>现金</small>
        <b>{money(portfolio.cash_value, portfolio.currency)}</b>
      </div>
      <div>
        <small>主要持仓</small>
        <b>
          {portfolio.positions
            .slice(0, 3)
            .map((p) => p.name)
            .join("、") || "无"}
        </b>
      </div>
    </div>
  );
}
function AdaptivePrompt({ text }: { text: string }) {
  return (
    <div className="adaptive">
      <span>条件追问</span>
      <p>{text}</p>
    </div>
  );
}
function TechnicalAnalysisFields({
  values,
  register,
}: {
  values: DecisionForm["answers"]["technicalAnalysis"];
  register: UseFormRegister<DecisionForm>;
}) {
  return (
    <section className="technical-analysis-card">
      <label className="technical-analysis-toggle">
        <input
          type="checkbox"
          {...register("answers.technicalAnalysis.enabled")}
        />
        <span>
          <b>这次决策含有技术分析判断</b>
          <small>
            勾选后，补充技术结构、执行触发与失效条件；它不会改变本次决策类型。
          </small>
        </span>
      </label>
      {values.enabled && (
        <div className="technical-analysis-fields">
          <div className="form-grid">
            <Field label="分析周期" required>
              <select {...register("answers.technicalAnalysis.timeframe")}>
                <option value="">选择主要周期</option>
                <option>分钟线</option>
                <option>小时线</option>
                <option>日线</option>
                <option>周线</option>
                <option>月线</option>
                <option>多周期</option>
              </select>
            </Field>
            <Field label="市场结构与趋势" required>
              <textarea
                rows={4}
                placeholder="例如：周线上升趋势，日线回踩前期突破位。"
                {...register("answers.technicalAnalysis.marketStructure")}
              />
            </Field>
          </div>
          <Field label="关键价位" required>
            <textarea
              rows={3}
              placeholder="写明支撑、阻力、突破位及其判断依据。"
              {...register("answers.technicalAnalysis.keyLevels")}
            />
          </Field>
          <div className="form-grid">
            <Field label="执行触发条件" required>
              <textarea
                rows={4}
                placeholder="出现什么价格、成交量或结构信号后才执行？"
                {...register("answers.technicalAnalysis.triggerConditions")}
              />
            </Field>
            <Field label="技术判断失效条件" required>
              <textarea
                rows={4}
                placeholder="出现什么变化说明这次技术判断错误？"
                {...register(
                  "answers.technicalAnalysis.invalidationConditions",
                )}
              />
            </Field>
          </div>
          <Field label="止盈、减仓或退出计划" required>
            <textarea
              rows={4}
              placeholder="达到目标位、跌破结构位或超过时间窗口后如何行动？"
              {...register("answers.technicalAnalysis.exitPlan")}
            />
          </Field>
          <Field label="指标与参数（可选）">
            <textarea
              rows={3}
              placeholder="例如：RSI(14)、20日均线；只记录实际参与判断的指标。"
              {...register("answers.technicalAnalysis.indicators")}
            />
          </Field>
        </div>
      )}
    </section>
  );
}
function technicalAnalysisText(
  value: DecisionForm["answers"]["technicalAnalysis"],
) {
  return `分析周期：${value.timeframe || "—"}\n市场结构与趋势：${value.marketStructure || "—"}\n关键价位：${value.keyLevels || "—"}\n执行触发：${value.triggerConditions || "—"}\n失效条件：${value.invalidationConditions || "—"}\n退出计划：${value.exitPlan || "—"}\n指标与参数：${value.indicators || "未使用或未填写"}`;
}
function DecisionReview({
  values,
  readiness,
}: {
  values: DecisionForm;
  readiness: { ready: boolean; missing: string[]; prompts: string[] };
}) {
  const profile = decisionFieldProfiles[values.action];
  return (
    <div className="review">
      <div className="review-header">
        <div>
          <span>{values.symbol || "未填写代码"}</span>
          <h2>{values.company || "未命名标的"}</h2>
        </div>
        <b>{actionLabel[values.action]}</b>
      </div>
      <div className="review-metrics">
        <div>
          <small>{profile.targetWeightLabel}</small>
          <strong>
            {values.targetWeight == null ? "—" : percent(values.targetWeight)}
          </strong>
        </div>
        <div>
          <small>决策日期</small>
          <strong>{values.decisionDate}</strong>
        </div>
        {profile.needsNextReview && (
          <div>
            <small>复查日期</small>
            <strong>{values.nextReviewAt || "—"}</strong>
          </div>
        )}
      </div>
      {values.caseId && (
        <RecordSection
          title={`案例关系 · ${relationLabel[values.relationType]}`}
          text={values.answers.whatChanged || "首次决策"}
        />
      )}
      <RecordSection title={profile.thesisLabel} text={values.answers.thesis} />
      <RecordSection title={profile.whyNowLabel} text={values.answers.whyNow} />
      {values.answers.technicalAnalysis.enabled && (
        <RecordSection
          title="技术分析判断"
          text={technicalAnalysisText(values.answers.technicalAnalysis)}
        />
      )}{" "}
      {profile.needsFunding && (
        <RecordSection
          title={profile.fundingLabel}
          text={values.answers.fundingSource}
        />
      )}
      <RecordSection title="机会成本" text={values.answers.opportunityCost} />
      <RecordSection
        title={`${profile.downsideLabel}与${profile.invalidationLabel}`}
        text={`${values.answers.downside}\n${values.answers.invalidation}`}
      />
      <RecordSection
        title={profile.disciplineLabel}
        text={values.answers.discipline}
      />
      {values.action !== "hold" && (
        <RecordSection
          title={profile.executionTitle}
          text={`价格 ${values.planPriceMin ?? "—"}–${values.planPriceMax ?? "—"}；数量 ${values.planQuantity ?? "—"}；期限 ${values.executionDeadline ?? "—"}\n取消条件：${values.cancelConditions || "—"}`}
        />
      )}{" "}
      {profile.allowsStopLoss && values.stopLossPlan.enabled && (
        <RecordSection
          title="结构化止损通知"
          text={`每个交易日正式收盘价低于 ${values.stopLossPlan.threshold ?? "—"}\n触发动作：${values.stopLossPlan.actionText}\n开始：${values.stopLossPlan.startsOn}${values.stopLossPlan.expiresOn ? `；到期：${values.stopLossPlan.expiresOn}` : "；触发前持续有效"}\n邮件通知：${values.stopLossPlan.emailNotification ? "已加入" : "未加入"}`}
        />
      )}{" "}
      {!readiness.ready && (
        <div className="readiness">
          <b>固化前还需要完成</b>
          <p>{readiness.missing.join("、")}</p>
        </div>
      )}
      {readiness.prompts.length > 0 && (
        <div className="prompt-summary">
          <b>系统识别出的思考点</b>
          {readiness.prompts.map((p) => (
            <p key={p}>· {p}</p>
          ))}
        </div>
      )}
    </div>
  );
}
function DecisionPortfolioSnapshot({
  portfolio,
  summary,
}: {
  portfolio: Portfolio | null;
  summary: string;
}) {
  const initialCurrency = isCurrencyCode(portfolio?.currency || "")
    ? (portfolio!.currency as CurrencyCode)
    : "CNY";
  const [currency, setCurrency] = useState<CurrencyCode>(initialCurrency);
  const fxQuery = useQuery({
    queryKey: ["market-fx"],
    queryFn: api.marketFx,
    staleTime: FX_CLIENT_STALE_TIME,
  });
  if (!portfolio) return <RecordSection title="决策时组合" text={summary} />;
  const allocation = portfolioAllocation(
    portfolio.accounts,
    {},
    currency,
    fxQuery.data?.ratesPerUsd,
  );
  const fxMeta = `快照价格 · ${dateLabel(portfolio.created_at)}${fxQuery.data ? ` · ${fxQuery.data.stale ? "过期缓存" : fxQuery.data.cached ? "本周缓存" : "本周更新"}汇率 · ${quoteSourceLabel(fxQuery.data.source)}` : fxQuery.isLoading ? " · 正在获取汇率" : " · 汇率暂不可用"}`;
  return (
    <section className="decision-portfolio-snapshot">
      <header>
        <div>
          <h3>决策时组合</h3>
          <p>所有券商合并 · 使用当时冻结的持仓与价格</p>
        </div>
        <select
          aria-label="决策时组合展示币种"
          value={currency}
          onChange={(event) => setCurrency(event.target.value as CurrencyCode)}
        >
          <option>CNY</option>
          <option>HKD</option>
          <option>USD</option>
        </select>
      </header>
      {allocation.missingRate ? (
        <div className="allocation-empty">
          <h3>暂时无法汇总历史组合</h3>
          <p>
            {fxQuery.isLoading
              ? "正在获取不同币种之间的汇率。"
              : "汇率服务暂不可用；可切回快照原币种查看。"}
          </p>
        </div>
      ) : allocation.items.length ? (
        <PortfolioDonutChart
          items={allocation.items}
          currency={currency}
          total={allocation.total}
          fxMeta={fxMeta}
          variant="compact"
          showLegend
        />
      ) : (
        <div className="allocation-empty">
          <h3>该快照没有可展示的资产</h3>
        </div>
      )}
    </section>
  );
}
function RecordSection({ title, text }: { title: string; text: string }) {
  return (
    <section className="record-section">
      <h3>{title}</h3>
      <p>{text || "未填写"}</p>
    </section>
  );
}
function InvestmentCaseTimeline({
  currentId,
  investmentCase,
  decisions,
  variant = "detail",
}: {
  currentId: string;
  investmentCase: NonNullable<DecisionDetail["investmentCase"]>;
  decisions: Decision[];
  variant?: "detail" | "list";
}) {
  const router = useRouter();
  const symbols =
    investmentCase.instruments?.map((item) => item.symbol).join(" · ") ||
    investmentCase.symbol;
  const caseHref = `/decisions/cases/${investmentCase.id}`;
  const openCase = (target: EventTarget | null) => {
    if (
      variant !== "list" ||
      (target instanceof HTMLElement &&
        target.closest("a,button,input,select,textarea"))
    )
      return;
    router.push(caseHref);
  };
  return (
    <section
      className={`case-timeline ${variant}`}
      tabIndex={variant === "list" ? 0 : undefined}
      aria-label={
        variant === "list"
          ? `打开投资案例 ${investmentCase.title || investmentCase.company}`
          : undefined
      }
      onClick={(event) => openCase(event.target)}
      onKeyDown={(event) => {
        if (
          variant === "list" &&
          (event.key === "Enter" || event.key === " ")
        ) {
          event.preventDefault();
          router.push(caseHref);
        }
      }}
    >
      <header>
        <div>
          {variant === "list" ? (
            <small>
              {symbols} · 始于 {investmentCase.openedAt} · {decisions.length}{" "}
              个具体决策
            </small>
          ) : (
            <small>投资案例</small>
          )}{" "}
          {variant === "list" ? (
            <NextLink className="case-title-link" href={caseHref}>
              <b>{investmentCase.title || investmentCase.company}</b>
            </NextLink>
          ) : (
            <b>{investmentCase.title || investmentCase.company}</b>
          )}
        </div>
        <div className="case-timeline-actions">
          <span className={investmentCase.status}>
            {investmentCase.status === "active" ? "进行中" : "已结束"}
          </span>
          {variant === "list" && (
            <NextLink href={caseHref}>查看案例 →</NextLink>
          )}
        </div>
      </header>
      <div>
        {decisions.map((decision, index) => (
          <Link
            className={`${decision.id === currentId ? "current " : ""}${decision.status}`}
            to={
              decision.status === "draft"
                ? "/decisions/$decisionId/edit"
                : "/decisions/$decisionId"
            }
            params={{ decisionId: decision.id }}
            key={decision.id}
          >
            <i>{index + 1}</i>
            <span>
              <b>
                {relationLabel[decision.relation_type] || relationLabel.initial}
              </b>
              <small>
                {decision.decision_date} ·{" "}
                {decision.legs && decision.legs.length > 1
                  ? `${decision.legs.length} 个动作`
                  : actionLabel[decision.action]}
                {decision.status === "draft"
                  ? " · 草稿"
                  : decision.status === "failed"
                    ? " · 执行失败"
                    : decision.status === "voided"
                      ? " · 已作废"
                      : ""}
              </small>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
function Timeline({ decision }: { decision: DecisionDetail }) {
  const items = [
    ...decision.executions.map((e) => ({
      date: String(e.executed_at).slice(0, 10),
      type: "成交",
      title: `${e.side === "buy" ? "买入" : "卖出"} ${e.quantity} @ ${e.price} ${e.quote_currency || ""}${e.corrected ? "（已更正）" : ""}`,
      text: [
        e.lifecycle_role||e.position_effect?`生命周期 ${String(e.lifecycle_role||"legacy")} · 持仓影响 ${String(e.position_effect||"unknown")} · Leg ${String(e.decision_leg_id||"—")} · 乘数 ${String(e.contract_multiplier||1)}`:"历史成交 · 生命周期待归属",
        e.settlement_currency && e.settlement_amount
          ? `结算 ${e.settlement_amount} ${e.settlement_currency}${e.settlement_fx_rate ? ` · 汇率 ${e.settlement_fx_rate}` : ""}`
          : "",
        e.fees
          ? `费用 ${e.fees} ${e.fees_currency || e.settlement_currency || ""}`
          : "",
        String(e.note || ""),
      ]
        .filter(Boolean)
        .join("\n"),
    })),
    ...decision.reviews.map((r) => ({
      date: String(r.reviewed_at),
      type: "复盘",
      title: `论文${thesisLabel[String(r.thesis_status)]}${r.corrected ? "（已更正）" : ""}`,
      text: `${r.outcome}\n评分：判断 ${r.judgment_score ?? "—"} / 执行 ${r.execution_score ?? "—"} / 结果 ${r.result_score ?? "—"} / 运气 ${r.luck_score ?? "—"}`,
    })),
    ...(decision.executionReplayRuns||[]).map((run)=>({
      date:String(run.createdAt||run.created_at||"").slice(0,10),
      type:"成交链重算",
      title:`从成交 ${String(run.correctedExecutionId||run.corrected_execution_id||"").slice(0,8)} 起重放 ${Number(run.executionCount||run.execution_count||0)} 笔`,
      text:`基准快照 ${String(run.baseSnapshotId||run.base_snapshot_id||"—")}\n原组合头 ${String(run.expectedHeadSnapshotId||run.expected_head_snapshot_id||"—")} → 新组合头 ${String(run.finalSnapshotId||run.final_snapshot_id||"—")}\n追加式审计记录；原成交与原快照未改写。`,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <div className="timeline">
      {items.map((item, index) => (
        <div key={`${item.type}-${index}`}>
          <i />
          <small>
            {item.date} · {item.type}
          </small>
          <b>{item.title}</b>
          <p>{item.text}</p>
        </div>
      ))}
    </div>
  );
}
function Loading() {
  return (
    <main className="page">
      <div className="loading">正在整理投资记录…</div>
    </main>
  );
}
function ErrorState({ message }: { message?: string }) {
  return (
    <main className="page">
      <div className="error-state">
        <h2>暂时无法读取数据</h2>
        <p>{message || "请稍后重试"}</p>
      </div>
    </main>
  );
}
function FormError({ error }: { error: Error }) {
  return <div className="form-error">{error.message}</div>;
}
function money(value?: number, currency = "CNY") {
  if (value == null) return "—";
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}
function portfolioTotalsLabel(portfolio: Portfolio | null | undefined) {
  if (!portfolio) return "—";
  return Object.entries(
    portfolio.totals_by_currency || {
      [portfolio.currency]: portfolio.cash_value,
    },
  )
    .map(
      ([currency, value]) =>
        `${currency} ${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value)}`,
    )
    .join(" / ");
}
function percent(value: number) {
  return `${Number(value || 0).toFixed(1)}%`;
}
function dateLabel(value: string) {
  return new Date(value).toLocaleDateString("zh-CN");
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
