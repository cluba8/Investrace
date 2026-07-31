"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { PortfolioDonutChart } from "./components/portfolio-donut-chart";
import { PortfolioValueHistoryChart } from "./components/portfolio-value-history-chart";
import {
  api,
  type AssetAccount,
  type AssetAccountType,
  type BrokerAccount,
  type ManualAsset,
  type ManualAssetImportItem,
  type ManualAssetType,
  type Position,
} from "./lib/api";

const accountTypes: Array<{ value: AssetAccountType; label: string }> = [
  { value: "brokerage", label: "券商账户" },
  { value: "bank", label: "银行账户" },
  { value: "digital_wallet", label: "支付账户" },
  { value: "wealth_management", label: "理财账户" },
  { value: "other", label: "其他资金账户" },
];
const manualAssetTypes: Array<{ value: ManualAssetType; label: string }> = [
  { value: "cash_balance", label: "现金余额" },
  { value: "term_deposit", label: "定期存款" },
  { value: "wealth_product", label: "理财产品" },
  { value: "receivable", label: "应收资金" },
  { value: "other", label: "其他资产" },
];
const currencies = ["CNY", "HKD", "USD"] as const;

export function AssetsPage() {
  const [currency, setCurrency] = useState<(typeof currencies)[number]>("CNY");
  const [dimension, setDimension] = useState<"type" | "account">("type");
  const [creating, setCreating] = useState(false);
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: ["total-assets", currency],
    queryFn: () => api.totalAssets(currency),
  });
  const history = useQuery({
    queryKey: ["total-assets-history"],
    queryFn: api.totalAssetHistory,
  });
  const snapshot = useMutation({
    mutationFn: () => api.saveTotalAssetSnapshot(currency),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["total-assets"] });
      queryClient.invalidateQueries({ queryKey: ["total-assets-history"] });
    },
  });
  const data = overview.data;
  const allocation =
    dimension === "type"
      ? data?.accountTypeAllocation || []
      : data?.accountAllocation || [];
  const chartItems = useMemo(() => {
    const total = allocation.reduce((sum, item) => sum + item.value, 0);
    return allocation
      .filter((item) => item.value > 0)
      .map((item) => ({
        key: item.key,
        name: item.name,
        symbol: dimension === "type" ? accountTypeLabel(item.accountType) : item.institution || accountTypeLabel(item.accountType),
        value: item.value,
        percent: total > 0 ? (item.value / total) * 100 : 0,
      }));
  }, [allocation, dimension]);

  return (
    <main className="page assets-page">
      <header className="assets-page-title">
        <div>
          <p className="eyebrow">TOTAL ASSETS</p>
          <h1>资产管理</h1>
          <p>银行、支付、理财和券商账户统一汇总；证券投资组合保持独立。</p>
        </div>
        <div className="assets-title-actions">
          <Link className="button secondary" href="/portfolio">
            查看投资组合
          </Link>
          <button type="button" onClick={() => setCreating(true)}>
            ＋ 新建账户
          </button>
        </div>
      </header>

      {overview.isLoading ? (
        <section className="sheet">正在计算总资产…</section>
      ) : overview.error || !data ? (
        <section className="sheet error-state">
          <h2>总资产暂时无法读取</h2>
          <p>{overview.error?.message || "请稍后重试。"}</p>
        </section>
      ) : (
        <>
          <section className="sheet total-assets-overview">
            <div className="total-assets-head">
              <div>
                <span>总资产</span>
                <strong>
                  {data.total == null ? "—" : money(data.total, currency)}
                </strong>
                <small>
                  {data.status === "complete"
                    ? "全部账户已纳入"
                    : data.status === "partial"
                      ? `部分汇总 · ${data.issues.length} 项需要关注`
                      : "暂时无法形成统一汇总"}
                </small>
              </div>
              <label>
                展示币种
                <select
                  value={currency}
                  onChange={(event) =>
                    setCurrency(event.target.value as typeof currency)
                  }
                >
                  {currencies.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="total-assets-chart-head">
              <div>
                <p className="eyebrow">ASSET ALLOCATION</p>
                <h2>总资产配置</h2>
              </div>
              <div className="segmented-control" aria-label="总资产配置维度">
                <button
                  type="button"
                  className={dimension === "type" ? "active" : ""}
                  onClick={() => setDimension("type")}
                >
                  按账户类型
                </button>
                <button
                  type="button"
                  className={dimension === "account" ? "active" : ""}
                  onClick={() => setDimension("account")}
                >
                  按账户
                </button>
              </div>
            </div>
            {chartItems.length && data.total != null ? (
              <PortfolioDonutChart
                items={chartItems}
                currency={currency}
                total={data.total}
                fxMeta={assetFxMeta(data)}
                showLegend
              />
            ) : (
              <div className="allocation-empty">
                <h3>还没有可展示的总资产</h3>
                <p>添加账户并录入余额后，这里会按账户维度汇总。</p>
              </div>
            )}
            {data.issues.length > 0 && (
              <details className="asset-issues">
                <summary>{data.issues.length} 项数据需要关注</summary>
                <ul>
                  {data.issues.map((issue, index) => (
                    <li key={`${issue.accountId}-${issue.assetId || ""}-${index}`}>
                      {issue.message}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <PortfolioValueHistoryChart
            variant="assets"
            items={(history.data?.items || []).map((item) => ({
              id: item.id,
              createdAt: item.createdAt,
              source: item.source,
              totalsByCurrency: item.totalsByCurrency,
            }))}
            currency={currency}
            rates={data.fxFreshness?.ratesPerUsd}
            liveValue={data.total ?? undefined}
            liveAt={data.calculatedAt}
            loading={history.isLoading}
            error={history.isError}
          />

          <section className="sheet asset-account-section">
            <div className="sheet-head">
              <div>
                <span>01</span>
                <h2>账户</h2>
              </div>
              <button type="button" onClick={() => snapshot.mutate()}>
                记录当前总资产
              </button>
            </div>
            <div className="asset-account-grid">
              {data.accounts.map((account) => (
                <AssetAccountCard
                  key={account.id}
                  account={account}
                  overview={data}
                  currency={currency}
                />
              ))}
              {!data.accounts.length && (
                <div className="allocation-empty">
                  <h3>尚未建立账户</h3>
                  <p>可以从银行、支付宝、微信、理财或券商账户开始。</p>
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {creating && (
        <CreateAssetAccountModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            queryClient.invalidateQueries({ queryKey: ["total-assets"] });
            queryClient.invalidateQueries({ queryKey: ["asset-accounts"] });
          }}
        />
      )}
    </main>
  );
}

export function AssetAccountPage({ accountId }: { accountId: string }) {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: ["asset-accounts"],
    queryFn: api.assetAccounts,
  });
  const account = accounts.data?.items.find((item) => item.id === accountId);
  const [adding, setAdding] = useState(false);
  const [importing,setImporting]=useState(false);
  if (accounts.isLoading)
    return <main className="page"><section className="sheet">正在读取账户…</section></main>;
  if (accounts.error || !account)
    return (
      <main className="page">
        <section className="sheet error-state">
          <h1>账户不存在</h1>
          <p>{accounts.error?.message || "该账户可能已归档。"}</p>
          <Link href="/assets">返回资产管理</Link>
        </section>
      </main>
    );
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["asset-accounts"] });
    queryClient.invalidateQueries({ queryKey: ["total-assets"] });
  };
  return (
    <main className="page asset-account-page">
      <header className="assets-page-title">
        <div>
          <p className="eyebrow">{accountTypeLabel(account.accountType)}</p>
          <h1>{account.name}</h1>
          <p>{account.institution || "未填写机构"} · {account.baseCurrency}</p>
        </div>
        <div className="assets-title-actions">
          <Link className="button secondary" href="/assets">返回总资产</Link>
          {account.accountType === "brokerage" ? (
            <Link className="button secondary" href="/portfolio">查看完整投资组合</Link>
          ) : (
            <>
              <button type="button" className="secondary" onClick={()=>setImporting(true)}>导入 CSV</button>
              <button type="button" onClick={() => setAdding(true)}>＋ 添加资产项目</button>
            </>
          )}
        </div>
      </header>
      {account.accountType === "brokerage" ? (
        <BrokerageAccountEditor account={account} onUpdated={refresh} />
      ) : (
        <section className="sheet">
          <div className="sheet-head">
            <div><span>01</span><h2>手工资产</h2></div>
          </div>
          <div className="manual-asset-list">
            {account.manualAssets.map((asset) => (
              <ManualAssetRow key={asset.id} asset={asset} onUpdated={refresh} />
            ))}
            {!account.manualAssets.length && (
              <div className="allocation-empty">
                <h3>还没有资产项目</h3>
                <p>添加余额、存款或理财产品，并记录当前价值。</p>
              </div>
            )}
          </div>
        </section>
      )}
      <AccountSettings account={account} onUpdated={refresh}/>
      {adding && (
        <AddManualAssetModal
          account={account}
          onClose={() => setAdding(false)}
          onCreated={() => { setAdding(false); refresh(); }}
        />
      )}
      {importing&&<ManualAssetImportModal account={account} onClose={()=>setImporting(false)} onImported={()=>{setImporting(false);refresh();}}/>}
    </main>
  );
}

function ManualAssetImportModal({account,onClose,onImported}:{account:AssetAccount;onClose:()=>void;onImported:()=>void}){
  const[text,setText]=useState("名称,金额,币种,日期,类型,备注\n");
  const[draft,setDraft]=useState<{items:ManualAssetImportItem[];warnings:string[]}|null>(null);
  const preview=useMutation({
    mutationFn:()=>api.previewManualAssetImport({accountId:account.id,text}),
    onSuccess:result=>setDraft({items:result.items,warnings:result.warnings}),
  });
  const commit=useMutation({
    mutationFn:()=>api.commitManualAssetImport({accountId:account.id,items:draft?.items||[],idempotencyKey:crypto.randomUUID(),confirmation:{import:true}}),
    onSuccess:onImported,
  });
  return <Modal title="本机导入资产草稿" onClose={onClose}>
    <div className="asset-import-form">
      <p className="inline-message">文件只在本机浏览器和 Investrace 服务中解析，不会发送给行情或 AI 服务。列名支持：名称、金额、币种、日期、类型、备注。</p>
      <label className="file-picker">选择 CSV 文件<input type="file" accept=".csv,text/csv,text/plain" onChange={async event=>{const file=event.target.files?.[0];if(file){setText(await file.text());setDraft(null);}}}/></label>
      <label>导入内容<textarea value={text} onChange={event=>{setText(event.target.value);setDraft(null);}}/></label>
      {preview.error&&<p className="form-error">{preview.error.message}</p>}
      {draft&&<div className="asset-import-preview">
        <b>待导入 {draft.items.length} 项</b>
        {draft.items.map((item,index)=><div key={`${item.name}-${index}`}><span>{item.name}</span><strong>{money(item.value,item.currency)}</strong><small>{dateLabel(item.asOf)}</small></div>)}
        {draft.warnings.map((warning,index)=><p className="form-error" key={index}>{warning}</p>)}
      </div>}
      {commit.error&&<p className="form-error">{commit.error.message}</p>}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose}>取消</button>
        {!draft?<button type="button" disabled={preview.isPending} onClick={()=>preview.mutate()}>生成本机草稿</button>:<button type="button" disabled={!draft.items.length||commit.isPending} onClick={()=>commit.mutate()}>确认并导入</button>}
      </div>
    </div>
  </Modal>;
}

type EditableBrokerPosition={
  symbol:string;
  name:string;
  quantity:string;
  costPrice:string;
  price:string;
  currency:string;
  sector:string;
};

function BrokerageAccountEditor({account,onUpdated}:{account:AssetAccount;onUpdated:()=>void}){
  const queryClient=useQueryClient();
  const bootstrap=useQuery({queryKey:["bootstrap"],queryFn:api.bootstrap});
  const broker=bootstrap.data?.portfolio?.accounts.find(item=>item.account_key===account.accountKey);
  if(bootstrap.isLoading)return <section className="sheet">正在读取券商账户…</section>;
  if(!bootstrap.data?.portfolio||!broker)return <section className="sheet error-state"><h2>券商账户状态缺失</h2><p>该稳定账户尚未关联到当前投资组合。</p></section>;
  return <BrokerageAccountForm
    key={bootstrap.data.portfolio.id}
    account={account}
    broker={broker}
    portfolioVersion={bootstrap.data.portfolio.id}
    onSaved={()=>{queryClient.invalidateQueries({queryKey:["bootstrap"]});onUpdated();}}
  />;
}

function BrokerageAccountForm({account,broker,portfolioVersion,onSaved}:{account:AssetAccount;broker:BrokerAccount;portfolioVersion:string;onSaved:()=>void}){
  const[name,setName]=useState(broker.name);
  const[cashValue,setCashValue]=useState(String(broker.cash_value));
  const[cashCurrency,setCashCurrency]=useState(broker.cash_currency);
  const[positions,setPositions]=useState<EditableBrokerPosition[]>(()=>broker.positions.map(editablePosition));
  const mutation=useMutation({
    mutationFn:()=>api.updateBrokerageAccount(account.id,{
      expectedPortfolioVersion:portfolioVersion,
      name,
      cashValue:Number(cashValue),
      cashCurrency,
      positions:positions.map(item=>({
        symbol:item.symbol,
        name:item.name,
        quantity:Number(item.quantity),
        costPrice:item.costPrice===""?null:Number(item.costPrice),
        price:Number(item.price),
        currency:item.currency,
        sector:item.sector,
      })),
    }),
    onSuccess:onSaved,
  });
  const update=(index:number,field:keyof EditableBrokerPosition,value:string)=>setPositions(items=>items.map((item,itemIndex)=>itemIndex===index?{...item,[field]:value}:item));
  return <section className="sheet brokerage-account-editor">
    <div className="sheet-head"><div><span>01</span><h2>现金与持仓</h2></div><small>只保存当前账户；其他券商账户不会被覆盖</small></div>
    <form onSubmit={event=>{event.preventDefault();mutation.mutate();}} className="brokerage-account-form">
      <div className="brokerage-account-basics">
        <label>账户名称<input required value={name} onChange={event=>setName(event.target.value)}/></label>
        <label>现金余额<input required min="0" inputMode="decimal" value={cashValue} onChange={event=>setCashValue(event.target.value)}/></label>
        <label>现金币种<select value={cashCurrency} onChange={event=>setCashCurrency(event.target.value)}>{currencies.map(item=><option key={item}>{item}</option>)}</select></label>
      </div>
      <div className="brokerage-position-list">
        {positions.map((position,index)=><div className="brokerage-position-edit" key={index}>
          <label>代码<input required value={position.symbol} onChange={event=>update(index,"symbol",event.target.value.toUpperCase())}/></label>
          <label>名称<input required value={position.name} onChange={event=>update(index,"name",event.target.value)}/></label>
          <label>数量<input required min="0" inputMode="decimal" value={position.quantity} onChange={event=>update(index,"quantity",event.target.value)}/></label>
          <label>成本价<input min="0" inputMode="decimal" value={position.costPrice} onChange={event=>update(index,"costPrice",event.target.value)}/></label>
          <label>当前价<input required min="0" inputMode="decimal" value={position.price} onChange={event=>update(index,"price",event.target.value)}/></label>
          <label>币种<select value={position.currency} onChange={event=>update(index,"currency",event.target.value)}>{currencies.map(item=><option key={item}>{item}</option>)}</select></label>
          <button type="button" className="danger-text" onClick={()=>setPositions(items=>items.filter((_,itemIndex)=>itemIndex!==index))}>移除</button>
        </div>)}
        <button type="button" className="secondary add-position-button" onClick={()=>setPositions(items=>[...items,{symbol:"",name:"",quantity:"0",costPrice:"",price:"0",currency:cashCurrency,sector:""}])}>＋ 添加证券</button>
      </div>
      {mutation.error&&<p className="form-error">{mutation.error.message}</p>}
      <div className="actions"><span className="inline-message">保存时会新增不可变组合快照，并检查组合版本冲突。</span><button disabled={mutation.isPending}>{mutation.isPending?"保存中…":"保存该账户"}</button></div>
    </form>
  </section>;
}

function editablePosition(position:Position):EditableBrokerPosition{
  return{
    symbol:position.symbol,
    name:position.name,
    quantity:String(position.quantity),
    costPrice:position.cost_price==null&&position.costPrice==null?"":String(position.cost_price??position.costPrice),
    price:String(position.price),
    currency:position.currency,
    sector:position.sector||"",
  };
}

function AssetAccountCard({
  account,
  overview,
  currency,
}: {
  account: AssetAccount;
  overview: Awaited<ReturnType<typeof api.totalAssets>>;
  currency: string;
}) {
  const items = overview.items.filter((item) => item.accountId === account.id);
  const total = items.reduce(
    (sum, item) => sum + Number(item.convertedValue || 0),
    0,
  );
  const issueCount = overview.issues.filter(
    (issue) => issue.accountId === account.id,
  ).length;
  const latest = items
    .map((item) => item.asOf)
    .filter(Boolean)
    .sort()
    .at(-1);
  return (
    <article className="asset-account-card">
      <header>
        <span>{accountTypeLabel(account.accountType)}</span>
        <b>{account.name}</b>
        <small>{account.institution || "未填写机构"}</small>
      </header>
      <strong>{money(total, currency)}</strong>
      <p>
        {latest ? `数据日期 ${dateLabel(latest)}` : "尚无估值"}
        {issueCount ? ` · ${issueCount} 项待更新` : " · 数据完整"}
      </p>
      <Link href={`/assets/accounts/${account.id}`}>管理账户</Link>
    </article>
  );
}

function ManualAssetRow({
  asset,
  onUpdated,
}: {
  asset: ManualAsset;
  onUpdated: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const archive=useMutation({mutationFn:()=>api.archiveManualAsset(asset.id),onSuccess:onUpdated});
  return (
    <article className="manual-asset-row">
      <div>
        <small>{manualAssetTypeLabel(asset.assetType)}</small>
        <h3>{asset.name}</h3>
        <p>
          {asset.latestValuation
            ? `截至 ${dateLabel(asset.latestValuation.asOf)} · ${valuationSourceLabel(asset.latestValuation.source)}`
            : "尚未录入估值"}
        </p>
      </div>
      <strong>
        {asset.latestValuation
          ? money(asset.latestValuation.value, asset.latestValuation.currency)
          : "—"}
      </strong>
      <div className="manual-asset-actions"><button type="button" onClick={() => setEditing(true)}>更新</button><button type="button" className="danger-text" disabled={archive.isPending} onClick={()=>{if(window.confirm(`归档“${asset.name}”？历史估值仍会保留。`))archive.mutate();}}>归档</button></div>
      {editing && (
        <ValuationModal
          asset={asset}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); onUpdated(); }}
        />
      )}
    </article>
  );
}

function AccountSettings({account,onUpdated}:{account:AssetAccount;onUpdated:()=>void}){
  const include=useMutation({mutationFn:(value:boolean)=>api.updateAssetAccount(account.id,{includeInTotalAssets:value}),onSuccess:onUpdated});
  const archive=useMutation({mutationFn:()=>api.archiveAssetAccount(account.id),onSuccess:onUpdated});
  return <section className="sheet account-settings-panel">
    <div><p className="eyebrow">ACCOUNT SETTINGS</p><h2>账户设置</h2><p>稳定账户标识：<code>{account.accountKey}</code></p></div>
    <label className="checkbox-line"><input type="checkbox" checked={account.includeInTotalAssets} disabled={include.isPending} onChange={event=>include.mutate(event.target.checked)}/><span>计入总资产</span></label>
    {account.accountType!=="brokerage"&&<button type="button" className="danger-text" disabled={archive.isPending} onClick={()=>{if(window.confirm(`归档“${account.name}”？当前总资产将不再计入，历史记录会保留。`))archive.mutate();}}>归档账户</button>}
    {(include.error||archive.error)&&<p className="form-error">{(include.error||archive.error)?.message}</p>}
  </section>;
}

function CreateAssetAccountModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const [type, setType] = useState<AssetAccountType>("bank");
  const [institution, setInstitution] = useState("");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const mutation = useMutation({
    mutationFn: () =>
      api.createAssetAccount({
        accountType: type,
        institution,
        name,
        baseCurrency: currency,
      }),
    onSuccess: onCreated,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate();
  };
  return (
    <Modal title="新建资产账户" onClose={onClose}>
      <form onSubmit={submit} className="asset-modal-form">
        <label>账户类型<select value={type} onChange={(event) => setType(event.target.value as AssetAccountType)}>{accountTypes.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}</select></label>
        <label>机构<input value={institution} onChange={(event) => setInstitution(event.target.value)} placeholder="例如：招商银行、支付宝" /></label>
        <label>账户名称<input required value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：工资卡、余额宝" /></label>
        <label>默认币种<select value={currency} onChange={(event) => setCurrency(event.target.value)}>{currencies.map((item) => <option key={item}>{item}</option>)}</select></label>
        {type === "brokerage" && <p className="inline-message">创建后请前往投资组合维护证券持仓和券商现金。</p>}
        {mutation.error && <p className="form-error">{mutation.error.message}</p>}
        <div className="actions"><button type="button" className="secondary" onClick={onClose}>取消</button><button disabled={mutation.isPending}>创建账户</button></div>
      </form>
    </Modal>
  );
}

function AddManualAssetModal({
  account,
  onClose,
  onCreated,
}: {
  account: AssetAccount;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [type, setType] = useState<ManualAssetType>("cash_balance");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [currency, setCurrency] = useState(account.baseCurrency);
  const mutation = useMutation({
    mutationFn: () =>
      api.addManualAsset(account.id, {
        name,
        assetType: type,
        currency,
        initialValue: Number(value || 0),
        asOf: new Date().toISOString(),
      }),
    onSuccess: onCreated,
  });
  return (
    <Modal title="添加手工资产" onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); mutation.mutate(); }} className="asset-modal-form">
        <label>项目类型<select value={type} onChange={(event) => setType(event.target.value as ManualAssetType)}>{manualAssetTypes.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}</select></label>
        <label>名称<input required value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：活期余额、余额宝" /></label>
        <label>当前价值<input required inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} /></label>
        <label>币种<select value={currency} onChange={(event) => setCurrency(event.target.value)}>{currencies.map((item) => <option key={item}>{item}</option>)}</select></label>
        {mutation.error && <p className="form-error">{mutation.error.message}</p>}
        <div className="actions"><button type="button" className="secondary" onClick={onClose}>取消</button><button disabled={mutation.isPending}>保存</button></div>
      </form>
    </Modal>
  );
}

function ValuationModal({
  asset,
  onClose,
  onSaved,
}: {
  asset: ManualAsset;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(String(asset.latestValuation?.value ?? ""));
  const [currency, setCurrency] = useState(asset.currency);
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const mutation = useMutation({
    mutationFn: () =>
      api.addManualAssetValuation(asset.id, {
        value: Number(value),
        currency,
        asOf: new Date(`${asOf}T12:00:00+08:00`).toISOString(),
        note,
      }),
    onSuccess: onSaved,
  });
  return (
    <Modal title={`更新${asset.name}`} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); mutation.mutate(); }} className="asset-modal-form">
        <label>当前价值<input required inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} /></label>
        <label>币种<select value={currency} onChange={(event) => setCurrency(event.target.value)}>{currencies.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>数据日期<input required type="date" value={asOf} onChange={(event) => setAsOf(event.target.value)} /></label>
        <label>备注<textarea value={note} onChange={(event) => setNote(event.target.value)} /></label>
        {mutation.error && <p className="form-error">{mutation.error.message}</p>}
        <div className="actions"><button type="button" className="secondary" onClick={onClose}>取消</button><button disabled={mutation.isPending}>追加估值</button></div>
      </form>
    </Modal>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal asset-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <button type="button" className="modal-close" aria-label="关闭" onClick={onClose}>×</button>
        <p className="eyebrow">ASSET ACCOUNT</p>
        <h2>{title}</h2>
        {children}
      </section>
    </div>
  );
}

function accountTypeLabel(type: AssetAccountType) {
  return accountTypes.find((item) => item.value === type)?.label || "资产账户";
}
function manualAssetTypeLabel(type: ManualAssetType) {
  return manualAssetTypes.find((item) => item.value === type)?.label || "手工资产";
}
function money(value: number, currency: string) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}
function dateLabel(value: string | null | undefined) {
  if (!value) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).format(new Date(value));
}
function valuationSourceLabel(source:string){
  if(source==="local_import")return "本机导入";
  if(source==="agent_api")return "Agent 确认写入";
  return "手工更新";
}
function assetFxMeta(data: Awaited<ReturnType<typeof api.totalAssets>>) {
  if (!data.fxFreshness) return "同币种汇总 · 汇率暂不可用";
  return `${data.fxFreshness.stale ? "过期汇率" : data.fxFreshness.cached ? "缓存汇率" : "最新汇率"} · ${data.fxFreshness.source} · ${dateLabel(data.fxFreshness.asOf)}`;
}
