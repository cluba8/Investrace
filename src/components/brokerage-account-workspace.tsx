"use client";

import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  use,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  api,
  type BrokerAccount,
  type MarketQuote,
  type MarketSearchResult,
  type Position,
} from "../lib/api";
import { NumericInput } from "./numeric-input";

const currencies = ["CNY", "HKD", "USD"] as const;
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

export type BrokeragePositionDraft = {
  id: string;
  symbol: string;
  name: string;
  quantity: number;
  costPrice: number | null;
  price: number;
  quoteMode: "automatic" | "manual";
  currency: string;
  sector: string;
};

export type BrokerageAccountDraft = {
  assetAccountId: string | null;
  accountKey: string;
  name: string;
  cashValue: number;
  cashCurrency: string;
  positions: BrokeragePositionDraft[];
};

type WorkspaceState = {
  account: BrokerageAccountDraft;
  editingPosition: { index: number; isNew: boolean } | null;
  editingAccount: boolean;
};

type WorkspaceActions = {
  openPosition: (index: number) => void;
  addPosition: () => void;
  closePosition: () => void;
  savePosition: (position: BrokeragePositionDraft) => void;
  deletePosition: () => void;
  openAccount: () => void;
  closeAccount: () => void;
  saveAccount: (value: Pick<BrokerageAccountDraft, "name" | "cashValue" | "cashCurrency">) => void;
};

type WorkspaceMeta = {
  quotes: Record<string, MarketQuote>;
  saving: boolean;
  message: string;
  error: string;
};

type WorkspaceContextValue = {
  state: WorkspaceState;
  actions: WorkspaceActions;
  meta: WorkspaceMeta;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function useWorkspace() {
  const value = use(WorkspaceContext);
  if (!value)
    throw new Error("BrokerageAccountWorkspace components require a provider");
  return value;
}

export function brokerageAccountDraft(account: BrokerAccount): BrokerageAccountDraft {
  return {
    assetAccountId: account.asset_account_id || null,
    accountKey: account.account_key,
    name: account.name,
    cashValue: Number(account.cash_value || 0),
    cashCurrency: account.cash_currency || "CNY",
    positions: account.positions.map((position, index) =>
      brokeragePositionDraft(position, index),
    ),
  };
}

export function brokeragePositionDraft(
  position: Position,
  index = 0,
): BrokeragePositionDraft {
  return {
    id:
      position.id ||
      `${accountSafeId(position.symbol || position.name || "position")}-${index}`,
    symbol: String(position.symbol || "").trim().toUpperCase(),
    name: String(position.name || position.symbol || ""),
    quantity: Number(position.quantity || 0),
    costPrice:
      position.cost_price == null && position.costPrice == null
        ? null
        : Number(position.cost_price ?? position.costPrice),
    price: Number(position.price || 0),
    quoteMode: position.quote_mode ?? position.quoteMode ?? "automatic",
    currency: position.currency || "CNY",
    sector: position.sector || "",
  };
}

export function brokerageAccountPayload(account: BrokerageAccountDraft) {
  return {
    accountKey: account.accountKey,
    name: account.name.trim(),
    cashValue: account.cashValue,
    cashCurrency: account.cashCurrency,
    positions: account.positions.map(({ id: _id, ...position }) => position),
  };
}

export function BrokerageAccountWorkspace({
  account,
  quotes,
  onCommit,
}: {
  account: BrokerageAccountDraft;
  quotes?: Record<string, MarketQuote>;
  onCommit: (account: BrokerageAccountDraft) => Promise<void>;
}) {
  return (
    <BrokerageAccountWorkspaceProvider
      account={account}
      quotes={quotes}
      onCommit={onCommit}
    >
      <BrokerageWorkspaceFrame />
      <BrokerageWorkspaceDialogs />
    </BrokerageAccountWorkspaceProvider>
  );
}

function BrokerageAccountWorkspaceProvider({
  account: initialAccount,
  quotes: providedQuotes,
  onCommit,
  children,
}: {
  account: BrokerageAccountDraft;
  quotes?: Record<string, MarketQuote>;
  onCommit: (account: BrokerageAccountDraft) => Promise<void>;
  children: ReactNode;
}) {
  const [account, setAccount] = useState(initialAccount);
  const [editingPosition, setEditingPosition] = useState<{
    index: number;
    isNew: boolean;
  } | null>(null);
  const [editingAccount, setEditingAccount] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const symbols = useMemo(
    () =>
      [...new Set(account.positions
        .filter((position) => position.quoteMode !== "manual")
        .map((position) => position.symbol.trim())
        .filter(Boolean))].sort(),
    [account.positions],
  );
  const capabilities = useQuery({
    queryKey: ["market-capabilities"],
    queryFn: api.marketCapabilities,
    staleTime: 30_000,
    enabled: providedQuotes == null,
  });
  const quoteQuery = useQuery({
    queryKey: ["market-quotes", symbols.join(",")],
    queryFn: () => api.marketQuotes(symbols),
    enabled:
      providedQuotes == null &&
      symbols.length > 0 &&
      capabilities.data?.capabilities.quotes === true,
    refetchInterval: 30_000,
  });
  const fetchedQuotes = useMemo(
    () =>
      Object.fromEntries(
        (quoteQuery.data?.quotes || []).map((quote) => [
          quote.symbol.trim().toUpperCase(),
          quote,
        ]),
      ),
    [quoteQuery.data],
  );
  const quotes = providedQuotes ?? fetchedQuotes;

  const commit = (next: BrokerageAccountDraft, successMessage: string) => {
    setAccount(next);
    setSaving(true);
    setMessage("");
    setError("");
    void onCommit(next)
      .then(() => setMessage(successMessage))
      .catch((reason) =>
        setError(
          reason instanceof Error
            ? `${reason.message}。请检查后重试。`
            : "账户保存失败，请检查后重试。",
        ),
      )
      .finally(() => setSaving(false));
  };

  const actions: WorkspaceActions = {
    openPosition: (index) => setEditingPosition({ index, isNew: false }),
    addPosition: () =>
      setEditingPosition({ index: account.positions.length, isNew: true }),
    closePosition: () => setEditingPosition(null),
    savePosition: (position) => {
      const nextPositions = editingPosition?.isNew
        ? [...account.positions, position]
        : account.positions.map((item, index) =>
            index === editingPosition?.index ? position : item,
          );
      setEditingPosition(null);
      commit({ ...account, positions: nextPositions }, "持仓已保存");
    },
    deletePosition: () => {
      if (!editingPosition || editingPosition.isNew) return;
      const position = account.positions[editingPosition.index];
      if (!window.confirm(`删除“${position.name || position.symbol}”持仓？保存后会生成新的组合快照。`))
        return;
      setEditingPosition(null);
      commit(
        {
          ...account,
          positions: account.positions.filter(
            (_, index) => index !== editingPosition.index,
          ),
        },
        "持仓已删除",
      );
    },
    openAccount: () => setEditingAccount(true),
    closeAccount: () => setEditingAccount(false),
    saveAccount: (value) => {
      setEditingAccount(false);
      commit({ ...account, ...value }, "账户信息已保存");
    },
  };

  return (
    <WorkspaceContext
      value={{
        state: { account, editingPosition, editingAccount },
        actions,
        meta: { quotes, saving, message, error },
      }}
    >
      {children}
    </WorkspaceContext>
  );
}

function BrokerageWorkspaceFrame() {
  const { state, actions, meta } = useWorkspace();
  const automaticCount = state.account.positions.filter(
    (position) => position.quoteMode !== "manual",
  ).length;
  const manualCount = state.account.positions.length - automaticCount;
  return (
    <section className="broker-card brokerage-account-workspace">
      <header className="broker-card-header brokerage-workspace-header">
        <div className="brokerage-workspace-identity">
          <span className="eyebrow">BROKERAGE ACCOUNT</span>
          <h3>{state.account.name || "未命名券商"}</h3>
          <small>
            {state.account.positions.length} 项持仓 · 自动行情 {automaticCount}
            {manualCount ? ` · 手动价格 ${manualCount}` : ""}
          </small>
        </div>
        <div className="brokerage-workspace-actions">
          <button
            type="button"
            className="ui-button ui-button-secondary"
            disabled={meta.saving}
            onClick={actions.openAccount}
          >
            编辑账户
          </button>
          <button
            type="button"
            className="ui-button ui-button-primary"
            disabled={meta.saving}
            onClick={actions.addPosition}
          >
            ＋ 添加持仓
          </button>
        </div>
      </header>
      <div className="holdings-editor">
        <div className="holding-list-head" aria-hidden="true">
          <span>标的</span>
          <span>数量</span>
          <span>成本价</span>
          <span>最新价</span>
          <span>最新市值</span>
          <span>浮动盈亏</span>
        </div>
        {state.account.positions.map((position, index) => (
          <BrokerageHoldingRow
            key={position.id}
            position={position}
            quote={meta.quotes[position.symbol.trim().toUpperCase()]}
            onEdit={() => actions.openPosition(index)}
          />
        ))}
        {!state.account.positions.length ? (
          <div className="brokerage-workspace-empty">
            <b>这个账户还没有持仓</b>
            <span>添加第一项证券后，行情和估值会在这里统一展示。</span>
          </div>
        ) : null}
        <button
          type="button"
          className="holding-item holding-row-button cash-item"
          onClick={actions.openAccount}
          aria-label={`编辑 ${state.account.name} 的现金余额`}
        >
          <div className="cash-identity">
            <strong>现金</strong>
            <small>CASH</small>
          </div>
          <HoldingValue label="币种" value={state.account.cashCurrency} />
          <HoldingValue
            label="金额"
            value={money(state.account.cashValue, state.account.cashCurrency)}
            className="cash-value-cell"
          />
        </button>
      </div>
      <div className="brokerage-workspace-status" aria-live="polite">
        {meta.saving ? <span>正在保存并生成组合快照…</span> : null}
        {!meta.saving && meta.message ? (
          <span className="success">{meta.message}</span>
        ) : null}
        {meta.error ? <span className="error">{meta.error}</span> : null}
      </div>
    </section>
  );
}

function BrokerageHoldingRow({
  position,
  quote,
  onEdit,
}: {
  position: BrokeragePositionDraft;
  quote?: MarketQuote;
  onEdit: () => void;
}) {
  const valuation = positionValuation(position, quote);
  return (
    <button
      type="button"
      className="holding-item holding-row-button"
      onClick={onEdit}
      aria-label={`编辑 ${position.name || position.symbol}`}
    >
      <div className="holding-asset">
        <div className="asset-identity">
          <strong>{position.name || "未命名标的"}</strong>
          <small>{position.symbol || "未填写代码"}</small>
        </div>
        <div className="asset-meta">
          <span>{inferMarket(position.symbol)}</span>
          <b>{position.currency}</b>
        </div>
      </div>
      <HoldingValue label="数量" value={numberLabel(position.quantity)} />
      <HoldingValue
        label="成本"
        value={position.costPrice == null ? "—" : numberLabel(position.costPrice)}
      />
      <HoldingValue
        label="最新"
        value={valuation.latest > 0 ? numberLabel(valuation.latest) : "—"}
        note={valuation.automatic ? undefined : "手工"}
      />
      <HoldingValue
        label="市值"
        value={money(valuation.marketValue, position.currency)}
        className="holding-market-value"
      />
      <HoldingValue
        label="盈亏"
        value={
          valuation.pnl == null
            ? "—"
            : `${valuation.pnl > 0 ? "+" : ""}${money(valuation.pnl, position.currency)}`
        }
        className={`holding-pnl ${valuation.pnl == null ? "" : valuation.pnl >= 0 ? "positive" : "negative"}`}
      />
    </button>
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
      {note ? <em>{note}</em> : null}
    </div>
  );
}

function BrokerageWorkspaceDialogs() {
  const { state, actions, meta } = useWorkspace();
  const editing = state.editingPosition;
  return (
    <>
      {editing ? (
        <HoldingDialog
          key={`${editing.index}-${editing.isNew ? "new" : "edit"}`}
          position={
            editing.isNew
              ? emptyPosition(state.account.cashCurrency)
              : state.account.positions[editing.index]
          }
          quotes={meta.quotes}
          isNew={editing.isNew}
          onClose={actions.closePosition}
          onDelete={actions.deletePosition}
          onSave={actions.savePosition}
        />
      ) : null}
      {state.editingAccount ? (
        <AccountDialog
          account={state.account}
          onClose={actions.closeAccount}
          onSave={actions.saveAccount}
        />
      ) : null}
    </>
  );
}

function HoldingDialog({
  position,
  quotes,
  isNew,
  onClose,
  onDelete,
  onSave,
}: {
  position: BrokeragePositionDraft;
  quotes: Record<string, MarketQuote>;
  isNew: boolean;
  onClose: () => void;
  onDelete: () => void;
  onSave: (position: BrokeragePositionDraft) => void;
}) {
  const [draft, setDraft] = useState({
    ...position,
    quantity: String(position.quantity || ""),
    costPrice: position.costPrice == null ? "" : String(position.costPrice),
    price: String(position.price || ""),
  });
  const quote = quotes[draft.symbol.trim().toUpperCase()];
  const valuation = positionValuation(
    {
      ...draft,
      quantity: numberFromInput(draft.quantity),
      costPrice: optionalNumberFromInput(draft.costPrice),
      price: numberFromInput(draft.price),
    },
    quote,
  );
  const save = () => {
    const symbol = draft.symbol.trim().toUpperCase();
    if (!symbol) return;
    onSave({
      id: draft.id,
      symbol,
      name: draft.name.trim() || symbol,
      quantity: numberFromInput(draft.quantity),
      costPrice: optionalNumberFromInput(draft.costPrice),
      price: valuation.automatic
        ? valuation.latest
        : numberFromInput(draft.price),
      quoteMode: draft.quoteMode,
      currency: draft.currency,
      sector: draft.sector,
    });
  };
  return (
    <Modal
      title={isNew ? "添加持仓" : "编辑持仓"}
      eyebrow={isNew ? "NEW HOLDING" : "EDIT HOLDING"}
      onClose={onClose}
    >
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
          <small>开启后停止自动行情；价格只在你保存持仓时变化。</small>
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
      <div className="form-grid brokerage-security-fields">
        <Field label="标的代码" required>
          <input
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            value={draft.symbol}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                symbol: event.target.value.toUpperCase(),
              }))
            }
          />
        </Field>
        <Field label="标的名称" required>
          <input
            autoComplete="off"
            value={draft.name}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                name: event.target.value,
              }))
            }
          />
        </Field>
      </div>
      <div className="form-grid holding-edit-fields">
        <Field label="行业板块">
          <select
            value={draft.sector}
            onChange={(event) =>
              setDraft((current) => ({ ...current, sector: event.target.value }))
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
            <span>{quoteNote(quote)}</span>
          </div>
        ) : (
          <Field
            label={
              draft.quoteMode === "manual"
                ? "手动价格"
                : "最新价（行情不可用）"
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
        {!isNew ? (
          <button
            type="button"
            className="button-ghost danger"
            onClick={onDelete}
          >
            删除持仓
          </button>
        ) : null}
        <button type="button" className="secondary" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={!draft.symbol.trim() || !draft.name.trim()}
          onClick={save}
        >
          保存持仓
        </button>
      </div>
    </Modal>
  );
}

function AccountDialog({
  account,
  onClose,
  onSave,
}: {
  account: BrokerageAccountDraft;
  onClose: () => void;
  onSave: (value: Pick<BrokerageAccountDraft, "name" | "cashValue" | "cashCurrency">) => void;
}) {
  const [name, setName] = useState(account.name);
  const [cashValue, setCashValue] = useState(String(account.cashValue));
  const [cashCurrency, setCashCurrency] = useState(account.cashCurrency);
  return (
    <Modal eyebrow="ACCOUNT" title="编辑券商账户" onClose={onClose}>
      <div className="form-grid">
        <Field label="账户名称" required>
          <input
            value={name}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="现金币种">
          <select
            value={cashCurrency}
            onChange={(event) => setCashCurrency(event.target.value)}
          >
            {currencies.map((currency) => (
              <option key={currency}>{currency}</option>
            ))}
          </select>
        </Field>
        <Field label="现金余额" required>
          <NumericInput
            value={cashValue}
            onChange={(event) => setCashValue(event.target.value)}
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
          disabled={!name.trim()}
          onClick={() =>
            onSave({
              name: name.trim(),
              cashValue: numberFromInput(cashValue),
              cashCurrency,
            })
          }
        >
          保存账户
        </button>
      </div>
    </Modal>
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
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedQuery(query.trim()),
      180,
    );
    return () => window.clearTimeout(timer);
  }, [query]);
  const search = useQuery({
    queryKey: ["market-search", debouncedQuery],
    queryFn: () => api.marketSearch(debouncedQuery),
    enabled: debouncedQuery.length > 0,
    staleTime: 60_000,
  });
  return (
    <div className="holding-security-search">
      {position.symbol ? (
        <div className="selected-security">
          <span>
            <strong>{position.name || position.symbol}</strong>
            <small>{position.symbol}</small>
          </span>
          <b>当前标的</b>
        </div>
      ) : null}
      <div className="position-picker">
        <input
          aria-label="搜索证券"
          autoComplete="off"
          spellCheck={false}
          placeholder="搜索公开市场标的（也可在下方直接填写）"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query.trim() ? (
          <div className="picker-results">
            {search.isLoading ? <p>正在搜索…</p> : null}
            {search.error ? <p>搜索失败，请稍后重试。</p> : null}
            {(search.data?.items || []).map((item) => (
              <button
                type="button"
                key={`${item.symbol}-${item.market}`}
                onClick={() => {
                  onChoose(item);
                  setQuery("");
                  setDebouncedQuery("");
                }}
              >
                <span>
                  <strong>{item.name}</strong>
                  <small>
                    {item.symbol} · {item.market}
                  </small>
                </span>
                <b>
                  {item.price > 0 ? numberLabel(item.price) : "—"} {item.currency}
                </b>
              </button>
            ))}
            {!search.isLoading && search.data && !search.data.items.length ? (
              <p>没有找到匹配标的，请检查代码或名称。</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Modal({
  eyebrow,
  title,
  onClose,
  children,
}: {
  eyebrow: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal holding-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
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
        <p className="eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
        {children}
      </section>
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
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required ? <em>必填</em> : null}
      </span>
      {children}
    </label>
  );
}

function emptyPosition(currency: string): BrokeragePositionDraft {
  return {
    id: globalThis.crypto?.randomUUID?.() || `position-${Date.now()}`,
    symbol: "",
    name: "",
    quantity: 0,
    costPrice: null,
    price: 0,
    quoteMode: "automatic",
    currency,
    sector: "",
  };
}

function accountSafeId(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "position";
}

function positionValuation(position: BrokeragePositionDraft, quote?: MarketQuote) {
  const automatic =
    position.quoteMode !== "manual" &&
    quote?.status === "available" &&
    Number.isFinite(Number(quote.price));
  const latest = automatic ? Number(quote?.price) : Number(position.price || 0);
  const quantity = Number(position.quantity || 0);
  const cost =
    Number(position.costPrice) > 0 ? Number(position.costPrice) : null;
  const pnl = cost == null ? null : (latest - cost) * quantity;
  return { automatic, latest, marketValue: latest * quantity, pnl };
}

function quoteNote(quote?: MarketQuote) {
  if (!quote || quote.status !== "available") return "行情暂不可用";
  if (quote.priceMode === "cached") return "缓存行情";
  if (quote.priceMode === "realtime") return "实时行情";
  return "最新行情";
}

function inferMarket(symbol: string) {
  const value = symbol.trim().toUpperCase();
  if (/\.HK$/.test(value) || /^\d{4,5}$/.test(value)) return "港股";
  if (/\.(SH|SS|SZ|BJ)$/.test(value) || /^\d{6}$/.test(value)) return "A股";
  if (/^[A-Z][A-Z0-9.-]{0,9}(?:\.(?:US|NYSE|NASDAQ))?$/.test(value))
    return "美股";
  return "未分类";
}

function numberFromInput(value: unknown) {
  const parsed = Number(String(value ?? "").replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function optionalNumberFromInput(value: unknown) {
  const normalized = String(value ?? "").replace(/,/g, "").trim();
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function numberLabel(value: number) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 }).format(
    value || 0,
  );
}

function money(value: number, currency: string) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(value || 0);
}
