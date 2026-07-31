"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  type DisciplineCategory,
  type DisciplineDetail,
  type InvestmentDiscipline,
} from "./lib/api";

const categories: Array<{value:DisciplineCategory;label:string}> = [
  {value:"entry",label:"入场"},
  {value:"exit",label:"退出"},
  {value:"position_sizing",label:"仓位"},
  {value:"risk",label:"风险"},
  {value:"options",label:"期权"},
  {value:"process",label:"流程"},
  {value:"psychology",label:"心理"},
  {value:"other",label:"其他"},
];
const statusLabels:Record<string,string>={draft:"草稿",active:"有效",deprecated:"已废止",superseded:"已替代"};
const outcomeLabels:Record<string,string>={compliant:"遵守",violated:"违反",not_applicable:"不适用"};

type DisciplineForm={
  name:string;category:DisciplineCategory;normalizedRule:string;rationale:string;
  scenarios:string;instrumentTypes:string;symbols:string;caseTypes:string;
  triggerConditions:string;prohibitedActions:string;exceptions:string;confidence:string;
};
const emptyForm:DisciplineForm={
  name:"",category:"process",normalizedRule:"",rationale:"",scenarios:"",
  instrumentTypes:"",symbols:"",caseTypes:"",triggerConditions:"",
  prohibitedActions:"",exceptions:"",confidence:"0.7",
};

export function DisciplinesPage(){
  const queryClient=useQueryClient();
  const [selectedId,setSelectedId]=useState("");
  const [status,setStatus]=useState("");
  const [category,setCategory]=useState("");
  const [editing,setEditing]=useState(false);
  const [creating,setCreating]=useState(false);
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get("id");
    if(id)setSelectedId(id);
  },[]);
  const list=useQuery({
    queryKey:["disciplines",status,category],
    queryFn:()=>api.disciplines(Object.fromEntries(Object.entries({status,category}).filter(([,value])=>value))),
  });
  const detail=useQuery({
    queryKey:["discipline",selectedId],
    queryFn:()=>api.discipline(selectedId),
    enabled:Boolean(selectedId),
  });
  const select=(id:string)=>{
    setSelectedId(id);setEditing(false);setCreating(false);
    window.history.replaceState(null,"",`/disciplines?id=${encodeURIComponent(id)}`);
  };
  const refresh=(id?:string)=>{
    queryClient.invalidateQueries({queryKey:["disciplines"]});
    if(id)queryClient.invalidateQueries({queryKey:["discipline",id]});
  };
  return <main className="page disciplines-page">
    <header className="disciplines-title">
      <div>
        <p className="eyebrow">INVESTMENT DISCIPLINES</p>
        <h1>投资纪律</h1>
        <p>把跨案例可复用的规则独立版本化；复盘 lessons 仍保留为原始经验和来源证据。</p>
      </div>
      <button type="button" onClick={()=>{setCreating(true);setEditing(false);}}>＋ 新建纪律</button>
    </header>
    <section className="discipline-safety-note">
      <b>确认边界</b>
      <span>建议不会自动成为有效纪律。创建、激活、废止、替代、关联来源和合规结论均需单独确认，并保留审计记录。</span>
    </section>
    <div className="discipline-layout">
      <aside className="sheet discipline-list-panel">
        <div className="discipline-filters">
          <select aria-label="状态筛选" value={status} onChange={event=>setStatus(event.target.value)}>
            <option value="">全部状态</option>
            {Object.entries(statusLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}
          </select>
          <select aria-label="类别筛选" value={category} onChange={event=>setCategory(event.target.value)}>
            <option value="">全部类别</option>
            {categories.map(item=><option value={item.value} key={item.value}>{item.label}</option>)}
          </select>
        </div>
        {list.isLoading?<p>正在读取纪律…</p>:list.error?<p className="error-text">{list.error.message}</p>:
          <div className="discipline-list">
            {list.data?.items.map(item=><button type="button" className={selectedId===item.id?"active":""} onClick={()=>select(item.id)} key={item.id}>
              <span><b>{item.name}</b><small>v{item.version} · {categoryLabel(item.category)}</small></span>
              <em data-status={item.status}>{statusLabels[item.status]}</em>
            </button>)}
            {!list.data?.items.length&&<p className="muted">还没有符合筛选条件的纪律。</p>}
          </div>}
      </aside>
      <section className="discipline-content">
        {creating?<DisciplineEditor onCancel={()=>setCreating(false)} onSaved={result=>{setCreating(false);select(String(result.id));refresh();}}/>:
          editing&&detail.data?<DisciplineEditor existing={detail.data.discipline} onCancel={()=>setEditing(false)} onSaved={result=>{setEditing(false);select(String(result.id));refresh();}}/>:
            selectedId?<DisciplineDetailView data={detail.data} loading={detail.isLoading} error={detail.error?.message} onEdit={()=>setEditing(true)} onChanged={()=>refresh(selectedId)} onSelectVersion={select}/>:
              <section className="sheet discipline-empty"><h2>选择一条纪律</h2><p>查看规范化规则、来源、版本历史和后续决策中的遵守情况。</p></section>}
      </section>
    </div>
  </main>;
}

function DisciplineDetailView({data,loading,error,onEdit,onChanged,onSelectVersion}:{data?:DisciplineDetail;loading:boolean;error?:string;onEdit:()=>void;onChanged:()=>void;onSelectVersion:(id:string)=>void}){
  if(loading)return <section className="sheet">正在读取纪律详情…</section>;
  if(error||!data)return <section className="sheet error-state"><h2>纪律无法读取</h2><p>{error||"请稍后重试。"}</p></section>;
  const item=data.discipline;
  return <div className="discipline-detail-stack">
    <section className="sheet discipline-hero">
      <div className="discipline-hero-head">
        <div><p className="eyebrow">{categoryLabel(item.category)} · VERSION {item.version}</p><h2>{item.name}</h2></div>
        <em data-status={item.status}>{statusLabels[item.status]}</em>
      </div>
      <blockquote>{item.normalizedRule}</blockquote>
      <dl className="discipline-metrics">
        <div><dt>置信度</dt><dd>{Math.round(item.confidence*100)}%</dd></div>
        <div><dt>验证次数</dt><dd>{item.validationCount}</dd></div>
        <div><dt>最近验证</dt><dd>{formatDate(item.lastValidatedAt)}</dd></div>
      </dl>
      <div className="discipline-actions">
        {!["superseded"].includes(item.status)&&<button type="button" className="secondary" onClick={onEdit}>创建替代版本</button>}
        {item.status==="draft"&&<TransitionButton item={item} action="activate" onChanged={onChanged}/>}
        {["draft","active"].includes(item.status)&&<TransitionButton item={item} action="deprecate" onChanged={onChanged}/>}
      </div>
    </section>
    <section className="sheet discipline-rule-grid">
      <RuleBlock title="理由" text={item.rationale}/>
      <RuleBlock title="触发条件" text={item.triggerConditions}/>
      <RuleBlock title="禁止事项" text={item.prohibitedActions}/>
      <RuleBlock title="例外" text={item.exceptions||"无"}/>
      <div className="discipline-scope"><h3>适用范围</h3>
        <p>{[
          ...item.applicability.scenarios.map(value=>`场景：${value}`),
          ...item.applicability.instrumentTypes.map(value=>`品类：${value}`),
          ...item.applicability.symbols.map(value=>`标的：${value}`),
          ...item.applicability.caseTypes.map(value=>`案例：${value}`),
        ].join(" · ")||"全局（仍需在具体决策中判断是否适用）"}</p>
      </div>
    </section>
    <section className="sheet">
      <div className="sheet-head"><div><span>01</span><h2>来源证据</h2></div></div>
      <div className="discipline-record-list">{data.evidence.map(record=><article key={record.id}><b>{evidenceLabel(record.evidenceType)} · {record.relation}</b><code>{record.evidenceId}</code><p>{record.note||"无补充说明"}</p>{record.evidenceType==="case"&&<Link href={`/decisions/cases/${record.evidenceId}`}>打开来源案例</Link>}{record.evidenceType==="decision"&&<Link href={`/decisions/${record.evidenceId}`}>打开来源决策</Link>}</article>)}</div>
      {!data.evidence.length&&<p className="muted">尚未关联来源。纪律可以存在，但激活前应补充可追溯证据。</p>}
      <EvidenceForm disciplineId={item.id} onSaved={onChanged}/>
    </section>
    <section className="sheet">
      <div className="sheet-head"><div><span>02</span><h2>决策与复盘验证</h2></div></div>
      <div className="discipline-record-list">{data.assessments.map(record=><article key={record.id}><b>{outcomeLabels[record.outcome]} · {record.assessmentSource==="human_confirmed"?"人工确认":"自动建议"}</b><time>{formatDate(record.assessedAt)}</time><p>{record.note}</p><small>{record.decisionId?`决策 ${record.decisionId}`:`复盘 ${record.reviewId}`}</small></article>)}</div>
      {!data.assessments.length&&<p className="muted">尚未在后续决策或复盘中验证。</p>}
      {item.status==="active"&&<AssessmentForm disciplineId={item.id} onSaved={onChanged}/>}
    </section>
    <section className="sheet">
      <div className="sheet-head"><div><span>03</span><h2>版本历史</h2></div></div>
      <div className="discipline-version-list">{data.versions.map(version=><button type="button" key={version.id} className={version.id===item.id?"active":""} onClick={()=>onSelectVersion(version.id)}><b>v{version.version} · {version.name}</b><span>{statusLabels[version.status]} · {formatDate(version.updatedAt)}</span></button>)}</div>
    </section>
  </div>;
}

function DisciplineEditor({existing,onCancel,onSaved}:{existing?:InvestmentDiscipline;onCancel:()=>void;onSaved:(result:Record<string,unknown>)=>void}){
  const [form,setForm]=useState<DisciplineForm>(existing?{
    name:existing.name,category:existing.category,normalizedRule:existing.normalizedRule,rationale:existing.rationale,
    scenarios:existing.applicability.scenarios.join(", "),instrumentTypes:existing.applicability.instrumentTypes.join(", "),
    symbols:existing.applicability.symbols.join(", "),caseTypes:existing.applicability.caseTypes.join(", "),
    triggerConditions:existing.triggerConditions,prohibitedActions:existing.prohibitedActions,exceptions:existing.exceptions,
    confidence:String(existing.confidence),
  }:emptyForm);
  const mutation=useMutation({
    mutationFn:async()=>{
      const discipline=disciplinePayload(form);
      await api.validateDiscipline(discipline);
      if(!window.confirm(`确认保存这条纪律${existing?"的新版本":""}？\\n\\n${discipline.normalizedRule}`))throw new Error("用户取消保存");
      const body={idempotencyKey:crypto.randomUUID(),confirmation:{saveDiscipline:true},discipline};
      return existing?api.updateDiscipline(existing.id,body):api.createDiscipline(body);
    },
    onSuccess:onSaved,
  });
  const submit=(event:FormEvent)=>{event.preventDefault();mutation.mutate();};
  return <form className="sheet discipline-editor" onSubmit={submit}>
    <div className="sheet-head"><div><span>{existing?"NEW VERSION":"NEW"}</span><h2>{existing?"创建纪律新版本":"新建纪律草稿"}</h2></div></div>
    <label>名称<input required value={form.name} onChange={event=>setForm({...form,name:event.target.value})}/></label>
    <label>类别<select value={form.category} onChange={event=>setForm({...form,category:event.target.value as DisciplineCategory})}>{categories.map(item=><option value={item.value} key={item.value}>{item.label}</option>)}</select></label>
    <label>规范化规则<textarea required rows={4} value={form.normalizedRule} onChange={event=>setForm({...form,normalizedRule:event.target.value})}/></label>
    <label>理由<textarea required rows={3} value={form.rationale} onChange={event=>setForm({...form,rationale:event.target.value})}/></label>
    <div className="discipline-form-grid">
      <label>适用场景（逗号分隔）<input value={form.scenarios} onChange={event=>setForm({...form,scenarios:event.target.value})}/></label>
      <label>工具类型（如 option）<input value={form.instrumentTypes} onChange={event=>setForm({...form,instrumentTypes:event.target.value})}/></label>
      <label>标的（可空）<input value={form.symbols} onChange={event=>setForm({...form,symbols:event.target.value})}/></label>
      <label>案例类型（如 event）<input value={form.caseTypes} onChange={event=>setForm({...form,caseTypes:event.target.value})}/></label>
    </div>
    <label>触发条件<textarea required rows={3} value={form.triggerConditions} onChange={event=>setForm({...form,triggerConditions:event.target.value})}/></label>
    <label>禁止事项<textarea required rows={3} value={form.prohibitedActions} onChange={event=>setForm({...form,prohibitedActions:event.target.value})}/></label>
    <label>例外<textarea rows={2} value={form.exceptions} onChange={event=>setForm({...form,exceptions:event.target.value})}/></label>
    <label>置信度（0–1）<input required type="number" min="0" max="1" step="0.05" value={form.confidence} onChange={event=>setForm({...form,confidence:event.target.value})}/></label>
    {mutation.error&&<p className="error-text">{mutation.error.message}</p>}
    <div className="form-actions"><button type="button" className="secondary" onClick={onCancel}>取消</button><button disabled={mutation.isPending}>{mutation.isPending?"正在保存…":"确认并保存草稿"}</button></div>
  </form>;
}

function TransitionButton({item,action,onChanged}:{item:InvestmentDiscipline;action:"activate"|"deprecate";onChanged:()=>void}){
  const labels={activate:"激活",deprecate:"废止"};
  const mutation=useMutation({mutationFn:async()=>{
    const reason=window.prompt(`请输入${labels[action]}原因`);
    if(!reason)throw new Error("必须填写原因");
    if(!window.confirm(`确认${labels[action]}纪律“${item.name}”？此操作会保留历史记录。`))throw new Error("用户取消状态变更");
    return api.transitionDiscipline(item.id,{idempotencyKey:crypto.randomUUID(),confirmation:{[action]:true},action,reason});
  },onSuccess:onChanged});
  return <span><button type="button" className={action==="deprecate"?"danger secondary":""} onClick={()=>mutation.mutate()}>{labels[action]}</button>{mutation.error&&<small className="error-text">{mutation.error.message}</small>}</span>;
}

function EvidenceForm({disciplineId,onSaved}:{disciplineId:string;onSaved:()=>void}){
  const [type,setType]=useState<"case"|"decision"|"review">("case");
  const [id,setId]=useState("");const [note,setNote]=useState("");
  const mutation=useMutation({mutationFn:()=>{
    if(!window.confirm(`确认把 ${type} ${id} 关联为这条纪律的来源？`))throw new Error("用户取消关联");
    return api.linkDisciplineEvidence(disciplineId,{idempotencyKey:crypto.randomUUID(),confirmation:{linkEvidence:true},evidence:{evidenceType:type,evidenceId:id,relation:"source",note}});
  },onSuccess:()=>{setId("");setNote("");onSaved();}});
  return <form className="discipline-inline-form" onSubmit={event=>{event.preventDefault();mutation.mutate();}}>
    <h3>关联来源</h3><select value={type} onChange={event=>setType(event.target.value as typeof type)}><option value="case">案例</option><option value="decision">决策</option><option value="review">复盘</option></select>
    <input required placeholder="准确 UUID" value={id} onChange={event=>setId(event.target.value)}/><input placeholder="说明" value={note} onChange={event=>setNote(event.target.value)}/><button>确认关联</button>
    {mutation.error&&<small className="error-text">{mutation.error.message}</small>}
  </form>;
}

function AssessmentForm({disciplineId,onSaved}:{disciplineId:string;onSaved:()=>void}){
  const [outcome,setOutcome]=useState<"compliant"|"violated"|"not_applicable">("compliant");
  const [decisionId,setDecisionId]=useState("");const [reviewId,setReviewId]=useState("");const [note,setNote]=useState("");
  const mutation=useMutation({mutationFn:()=>{
    if(!window.confirm(`确认记录本次纪律结论为“${outcomeLabels[outcome]}”？`))throw new Error("用户取消记录");
    return api.assessDiscipline(disciplineId,{idempotencyKey:crypto.randomUUID(),confirmation:{assessment:true},assessment:{decisionId:decisionId||null,reviewId:reviewId||null,outcome,note,assessedAt:new Date().toISOString()}});
  },onSuccess:()=>{setDecisionId("");setReviewId("");setNote("");onSaved();}});
  return <form className="discipline-inline-form" onSubmit={event=>{event.preventDefault();mutation.mutate();}}>
    <h3>记录人工确认结论</h3><select value={outcome} onChange={event=>setOutcome(event.target.value as typeof outcome)}>{Object.entries(outcomeLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select>
    <input placeholder="决策 UUID（与复盘至少一项）" value={decisionId} onChange={event=>setDecisionId(event.target.value)}/><input placeholder="复盘 UUID（与决策至少一项）" value={reviewId} onChange={event=>setReviewId(event.target.value)}/><input required placeholder="结论依据" value={note} onChange={event=>setNote(event.target.value)}/><button>确认记录</button>
    {mutation.error&&<small className="error-text">{mutation.error.message}</small>}
  </form>;
}

function disciplinePayload(form:DisciplineForm){
  return {
    name:form.name,category:form.category,normalizedRule:form.normalizedRule,rationale:form.rationale,
    applicability:{scenarios:split(form.scenarios),instrumentTypes:split(form.instrumentTypes),symbols:split(form.symbols),caseTypes:split(form.caseTypes)},
    triggerConditions:form.triggerConditions,prohibitedActions:form.prohibitedActions,exceptions:form.exceptions,confidence:Number(form.confidence),
  };
}
function split(value:string){return value.split(/[,，]/).map(item=>item.trim()).filter(Boolean);}
function categoryLabel(value:string){return categories.find(item=>item.value===value)?.label||value;}
function evidenceLabel(value:string){return value==="case"?"案例":value==="decision"?"决策":"复盘";}
function formatDate(value:string|null){return value?new Date(value).toLocaleString("zh-CN"):"尚未验证";}
function RuleBlock({title,text}:{title:string;text:string}){return <div><h3>{title}</h3><p>{text}</p></div>;}
