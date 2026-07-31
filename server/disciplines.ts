import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import * as schema from "../db/schema";
import type {
  DisciplineAssessmentInput,
  DisciplineContent,
  DisciplineEvidenceInput,
} from "../packages/contracts/src";
import type { AppDatabase } from "./db";

export type DisciplineFilters = {
  status?: string;
  category?: string;
  scenario?: string;
  instrumentType?: string;
  symbol?: string;
  limit?: number;
};

export class DisciplineError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode = 400,
  ) {
    super(message);
  }
}

export async function listDisciplines(
  db: AppDatabase,
  owner: string,
  filters: DisciplineFilters = {},
) {
  const rows = await db
    .select()
    .from(schema.investmentDisciplines)
    .where(eq(schema.investmentDisciplines.userId, owner))
    .orderBy(desc(schema.investmentDisciplines.updatedAt))
    .all();
  const supersededBy = new Map(
    rows.filter((row) => row.supersedesId).map((row) => [row.supersedesId!, row.id]),
  );
  const normalizedSymbol = filters.symbol?.trim().toUpperCase();
  const items = rows
    .map((row) => serializeDiscipline(row, supersededBy.get(row.id) || null))
    .filter((item) => !filters.status || item.status === filters.status)
    .filter((item) => !filters.category || item.category === filters.category)
    .filter((item) => !filters.scenario || item.applicability.scenarios.includes(filters.scenario))
    .filter((item) => !filters.instrumentType || item.applicability.instrumentTypes.includes(filters.instrumentType))
    .filter((item) => !normalizedSymbol || item.applicability.symbols.some((symbol) => symbol.toUpperCase() === normalizedSymbol));
  return {
    items: items.slice(0, Math.max(1, Math.min(filters.limit || 100, 200))),
    total: items.length,
  };
}

export async function disciplineContext(
  db: AppDatabase,
  owner: string,
  filters: Omit<DisciplineFilters, "status"> = {},
) {
  const result = await listDisciplines(db, owner, { ...filters, status: "active", limit: filters.limit || 12 });
  return {
    totalActive: result.total,
    truncated: result.total > result.items.length,
    filters: {
      scenario: filters.scenario || null,
      instrumentType: filters.instrumentType || null,
      symbol: filters.symbol || null,
      category: filters.category || null,
    },
    items: result.items.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      normalizedRule: compactText(item.normalizedRule,280),
      applicability: item.applicability,
      triggerConditions: compactText(item.triggerConditions,180),
      prohibitedActions: compactText(item.prohibitedActions,180),
      summaryTruncated: item.normalizedRule.length>280||item.triggerConditions.length>180||item.prohibitedActions.length>180,
      confidence: item.confidence,
      version: item.version,
      validationCount: item.validationCount,
      lastValidatedAt: item.lastValidatedAt,
    })),
  };
}

export async function getDisciplineDetail(db: AppDatabase, owner: string, id: string) {
  const discipline = await ownedDiscipline(db, owner, id);
  if (!discipline) throw new DisciplineError("discipline_not_found", "投资纪律不存在", 404);
  const allVersions = await db.select().from(schema.investmentDisciplines)
    .where(and(
      eq(schema.investmentDisciplines.userId, owner),
      eq(schema.investmentDisciplines.lineageRootId, discipline.lineageRootId),
    ))
    .orderBy(schema.investmentDisciplines.version).all();
  const versionIds=allVersions.map(row=>row.id);
  const [evidence, assessments] = await Promise.all([
    db.select().from(schema.disciplineEvidence)
      .where(inArray(schema.disciplineEvidence.disciplineId, versionIds))
      .orderBy(desc(schema.disciplineEvidence.createdAt)).all(),
    db.select().from(schema.disciplineAssessments)
      .where(inArray(schema.disciplineAssessments.disciplineId, versionIds))
      .orderBy(desc(schema.disciplineAssessments.assessedAt)).all(),
  ]);
  const supersededBy = allVersions.find((row) => row.supersedesId === discipline.id)?.id || null;
  return {
    discipline: serializeDiscipline(discipline, supersededBy),
    versions: allVersions.map((row) => serializeDiscipline(
      row,
      allVersions.find((candidate) => candidate.supersedesId === row.id)?.id || null,
    )),
    evidence: evidence.map((item) => ({
      id: item.id,
      disciplineId: item.disciplineId,
      evidenceType: item.evidenceType,
      evidenceId: item.evidenceId,
      relation: item.relation,
      note: item.note,
      createdAt: item.createdAt,
    })),
    assessments: assessments.map((item) => ({
      id: item.id,
      disciplineId: item.disciplineId,
      caseId: item.caseId,
      decisionId: item.decisionId,
      reviewId: item.reviewId,
      outcome: item.outcome,
      assessmentSource: item.assessmentSource,
      note: item.note,
      assessedAt: item.assessedAt,
      createdAt: item.createdAt,
    })),
  };
}

export async function saveDiscipline(
  db: AppDatabase,
  owner: string,
  content: DisciplineContent,
  audit: DisciplineAudit,
  existingId?: string,
) {
  const mutationPayload={content,existingId:existingId||null};
  const replay=await priorMutation(db,owner,audit,mutationPayload);
  if(replay)return replay;
  const existing = existingId ? await ownedDiscipline(db, owner, existingId) : null;
  if (existingId && !existing) throw new DisciplineError("discipline_not_found", "投资纪律不存在", 404);
  if (existing?.status === "superseded") {
    throw new DisciplineError("discipline_status_conflict", "已被替代的历史版本不能继续编辑", 409);
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  const lineageRootId = existing?.lineageRootId || id;
  const version = existing ? existing.version + 1 : 1;
  return auditedMutation(db, owner, audit, mutationPayload, null, (tx, auditRequestId) => {
    if (existing) {
      tx.update(schema.investmentDisciplines)
        .set(existing.status === "draft"
          ? { status: "superseded", updatedAt: now, deprecatedAt: now }
          : { updatedAt: now })
        .where(eq(schema.investmentDisciplines.id, existing.id)).run();
    }
    tx.insert(schema.investmentDisciplines).values({
      id,
      userId: owner,
      lineageRootId,
      ...disciplineValues(content),
      status: "draft",
      version,
      supersedesId: existing?.id || null,
      validationCount: 0,
      lastValidatedAt: null,
      activatedAt: null,
      deprecatedAt: null,
      createdAt: now,
      updatedAt: now,
    }).run();
    return {
      id,
      lineageRootId,
      version,
      status: "draft",
      supersedesId: existing?.id || null,
      disciplineUrl: `/disciplines?id=${id}`,
      auditRequestId,
      replayed: false,
    };
  });
}

export async function transitionDiscipline(
  db: AppDatabase,
  owner: string,
  id: string,
  input: {
    action: "activate" | "deprecate" | "supersede";
    reason: string;
    replacement?: DisciplineContent;
  },
  audit: DisciplineAudit,
) {
  const mutationPayload={disciplineId:id,...input};
  const replay=await priorMutation(db,owner,audit,mutationPayload);
  if(replay)return replay;
  const existing = await ownedDiscipline(db, owner, id);
  if (!existing) throw new DisciplineError("discipline_not_found", "投资纪律不存在", 404);
  if (["deprecated", "superseded"].includes(existing.status)) {
    throw new DisciplineError("discipline_status_conflict", "历史纪律不能再次变更状态", 409);
  }
  if (input.action === "activate" && existing.status !== "draft") {
    throw new DisciplineError("discipline_status_conflict", "只有草稿纪律可以激活", 409);
  }
  const now = new Date().toISOString();
  const replacementId = input.action === "supersede" ? randomUUID() : null;
  return auditedMutation(db, owner, audit, mutationPayload, null, (tx, auditRequestId) => {
    if (input.action === "activate") {
      if (existing.supersedesId) {
        tx.update(schema.investmentDisciplines)
          .set({ status: "superseded", deprecatedAt: now, updatedAt: now })
          .where(and(
            eq(schema.investmentDisciplines.id, existing.supersedesId),
            eq(schema.investmentDisciplines.userId, owner),
          )).run();
      }
      tx.update(schema.investmentDisciplines)
        .set({ status: "active", activatedAt: now, updatedAt: now })
        .where(eq(schema.investmentDisciplines.id, existing.id)).run();
      return { id, status: "active", reason: input.reason, auditRequestId, replayed: false };
    }
    if (input.action === "deprecate") {
      tx.update(schema.investmentDisciplines)
        .set({ status: "deprecated", deprecatedAt: now, updatedAt: now })
        .where(eq(schema.investmentDisciplines.id, existing.id)).run();
      return { id, status: "deprecated", reason: input.reason, auditRequestId, replayed: false };
    }
    tx.update(schema.investmentDisciplines)
      .set({ status: "superseded", deprecatedAt: now, updatedAt: now })
      .where(eq(schema.investmentDisciplines.id, existing.id)).run();
    tx.insert(schema.investmentDisciplines).values({
      id: replacementId!,
      userId: owner,
      lineageRootId: existing.lineageRootId,
      ...disciplineValues(input.replacement!),
      status: "active",
      version: existing.version + 1,
      supersedesId: existing.id,
      validationCount: 0,
      lastValidatedAt: null,
      activatedAt: now,
      deprecatedAt: null,
      createdAt: now,
      updatedAt: now,
    }).run();
    return {
      id,
      status: "superseded",
      supersededBy: replacementId,
      replacementStatus: "active",
      reason: input.reason,
      auditRequestId,
      replayed: false,
    };
  });
}

export async function linkDisciplineEvidence(
  db: AppDatabase,
  owner: string,
  id: string,
  evidence: DisciplineEvidenceInput,
  audit: DisciplineAudit,
) {
  const mutationPayload={disciplineId:id,evidence};
  const replay=await priorMutation(db,owner,audit,mutationPayload);
  if(replay)return replay;
  const discipline = await ownedDiscipline(db, owner, id);
  if (!discipline) throw new DisciplineError("discipline_not_found", "投资纪律不存在", 404);
  await assertEvidenceOwned(db, owner, evidence);
  const duplicate=await db.select({id:schema.disciplineEvidence.id}).from(schema.disciplineEvidence)
    .where(and(
      eq(schema.disciplineEvidence.disciplineId,discipline.id),
      eq(schema.disciplineEvidence.evidenceType,evidence.evidenceType),
      eq(schema.disciplineEvidence.evidenceId,evidence.evidenceId),
      eq(schema.disciplineEvidence.relation,evidence.relation),
    )).limit(1).get();
  if(duplicate)throw new DisciplineError("discipline_evidence_conflict","该来源关系已经存在",409);
  const evidenceId = randomUUID();
  const now = new Date().toISOString();
  return auditedMutation(db, owner, audit, mutationPayload, null, (tx, auditRequestId) => {
    tx.insert(schema.disciplineEvidence).values({
      id: evidenceId,
      disciplineId: discipline.id,
      ...evidence,
      createdAt: now,
    }).run();
    return { id: evidenceId, disciplineId: discipline.id, evidence, auditRequestId, replayed: false };
  });
}

export async function assessDiscipline(
  db: AppDatabase,
  owner: string,
  id: string,
  assessment: DisciplineAssessmentInput,
  audit: DisciplineAudit,
) {
  const mutationPayload={disciplineId:id,assessment};
  const replay=await priorMutation(db,owner,audit,mutationPayload);
  if(replay)return replay;
  const discipline = await ownedDiscipline(db, owner, id);
  if (!discipline) throw new DisciplineError("discipline_not_found", "投资纪律不存在", 404);
  if (discipline.status !== "active") {
    throw new DisciplineError("discipline_status_conflict", "只能检查当前有效纪律", 409);
  }
  await assertAssessmentOwned(db, owner, assessment);
  const assessmentId = randomUUID();
  const now = new Date().toISOString();
  return auditedMutation(
    db,
    owner,
    audit,
    mutationPayload,
    assessment.decisionId || null,
    (tx, auditRequestId) => {
      tx.insert(schema.disciplineAssessments).values({
        id: assessmentId,
        disciplineId: discipline.id,
        caseId: assessment.caseId || null,
        decisionId: assessment.decisionId || null,
        reviewId: assessment.reviewId || null,
        outcome: assessment.outcome,
        assessmentSource: "human_confirmed",
        note: assessment.note,
        assessedAt: assessment.assessedAt,
        createdAt: now,
      }).run();
      tx.update(schema.investmentDisciplines).set({
        validationCount: discipline.validationCount + 1,
        lastValidatedAt: assessment.assessedAt,
        updatedAt: now,
      }).where(eq(schema.investmentDisciplines.id, discipline.id)).run();
      return {
        id: assessmentId,
        disciplineId: discipline.id,
        outcome: assessment.outcome,
        assessmentSource: "human_confirmed",
        validationCount: discipline.validationCount + 1,
        lastValidatedAt: assessment.assessedAt,
        auditRequestId,
        replayed: false,
      };
    },
  );
}

type DisciplineAudit = {
  clientId: string;
  idempotencyKey: string;
  operation: string;
};

async function priorMutation(
  db:AppDatabase,
  owner:string,
  audit:DisciplineAudit,
  payload:unknown,
){
  const requestHash=stableHash({operation:audit.operation,payload});
  const prior=await db.select().from(schema.agentApiRequests)
    .where(and(
      eq(schema.agentApiRequests.userId,owner),
      eq(schema.agentApiRequests.idempotencyKey,audit.idempotencyKey),
    )).limit(1).get();
  if(!prior)return null;
  if(prior.requestHash!==requestHash)throw new DisciplineError("idempotency_conflict","该幂等键已经用于另一份请求",409);
  return {...JSON.parse(prior.responseJson),replayed:true};
}

async function auditedMutation<T>(
  db: AppDatabase,
  owner: string,
  audit: DisciplineAudit,
  payload: unknown,
  decisionId: string | null,
  build: (tx: any, auditRequestId: string) => T,
): Promise<T & { replayed: boolean }> {
  const requestHash = stableHash({ operation: audit.operation, payload });
  const prior = await db.select().from(schema.agentApiRequests)
    .where(and(
      eq(schema.agentApiRequests.userId, owner),
      eq(schema.agentApiRequests.idempotencyKey, audit.idempotencyKey),
    )).limit(1).get();
  if (prior) {
    if (prior.requestHash !== requestHash) {
      throw new DisciplineError("idempotency_conflict", "该幂等键已经用于另一份请求", 409);
    }
    return { ...JSON.parse(prior.responseJson), replayed: true };
  }
  const auditRequestId = randomUUID();
  const createdAt = new Date().toISOString();
  let response!: T;
  try {
    db.transaction((tx) => {
      response = build(tx, auditRequestId);
      tx.insert(schema.agentApiRequests).values({
        id: auditRequestId,
        userId: owner,
        clientId: audit.clientId,
        operation: audit.operation,
        idempotencyKey: audit.idempotencyKey,
        requestHash,
        decisionId,
        responseJson: JSON.stringify(response),
        createdAt,
      }).run();
    });
  } catch (error) {
    const concurrent = await db.select().from(schema.agentApiRequests)
      .where(and(
        eq(schema.agentApiRequests.userId, owner),
        eq(schema.agentApiRequests.idempotencyKey, audit.idempotencyKey),
      )).limit(1).get();
    if (concurrent?.requestHash === requestHash) {
      return { ...JSON.parse(concurrent.responseJson), replayed: true };
    }
    throw error;
  }
  return response as T & { replayed: boolean };
}

async function ownedDiscipline(db: AppDatabase, owner: string, id: string) {
  return db.select().from(schema.investmentDisciplines)
    .where(and(
      eq(schema.investmentDisciplines.id, id),
      eq(schema.investmentDisciplines.userId, owner),
    )).limit(1).get();
}

async function assertEvidenceOwned(
  db: AppDatabase,
  owner: string,
  evidence: DisciplineEvidenceInput,
) {
  if (evidence.evidenceType === "case") {
    const item = await db.select({ id: schema.investmentCases.id }).from(schema.investmentCases)
      .where(and(eq(schema.investmentCases.id, evidence.evidenceId), eq(schema.investmentCases.userId, owner)))
      .limit(1).get();
    if (!item) throw new DisciplineError("discipline_evidence_not_found", "来源案例不存在", 404);
    return;
  }
  if (evidence.evidenceType === "decision") {
    const item = await db.select({ id: schema.decisions.id }).from(schema.decisions)
      .where(and(eq(schema.decisions.id, evidence.evidenceId), eq(schema.decisions.userId, owner)))
      .limit(1).get();
    if (!item) throw new DisciplineError("discipline_evidence_not_found", "来源决策不存在", 404);
    return;
  }
  const review = await db.select().from(schema.caseReviews)
    .where(eq(schema.caseReviews.id, evidence.evidenceId)).limit(1).get();
  const investmentCase = review
    ? await db.select({ id: schema.investmentCases.id }).from(schema.investmentCases)
      .where(and(eq(schema.investmentCases.id, review.caseId), eq(schema.investmentCases.userId, owner)))
      .limit(1).get()
    : null;
  if (!review || !investmentCase) throw new DisciplineError("discipline_evidence_not_found", "来源复盘不存在", 404);
}

async function assertAssessmentOwned(
  db: AppDatabase,
  owner: string,
  assessment: DisciplineAssessmentInput,
) {
  const decision = assessment.decisionId
    ? await db.select().from(schema.decisions)
      .where(and(eq(schema.decisions.id, assessment.decisionId), eq(schema.decisions.userId, owner)))
      .limit(1).get()
    : null;
  if (assessment.decisionId && !decision) {
    throw new DisciplineError("discipline_assessment_target_not_found", "关联决策不存在", 404);
  }
  const review = assessment.reviewId
    ? await db.select().from(schema.caseReviews)
      .where(eq(schema.caseReviews.id, assessment.reviewId)).limit(1).get()
    : null;
  if (assessment.reviewId && !review) {
    throw new DisciplineError("discipline_assessment_target_not_found", "关联复盘不存在", 404);
  }
  const derivedCaseId = assessment.caseId || decision?.caseId || review?.caseId || null;
  if (derivedCaseId) {
    const investmentCase = await db.select({ id: schema.investmentCases.id }).from(schema.investmentCases)
      .where(and(eq(schema.investmentCases.id, derivedCaseId), eq(schema.investmentCases.userId, owner)))
      .limit(1).get();
    if (!investmentCase) throw new DisciplineError("discipline_assessment_target_not_found", "关联案例不存在", 404);
  }
  if (assessment.caseId && decision?.caseId && assessment.caseId !== decision.caseId) {
    throw new DisciplineError("discipline_assessment_target_conflict", "关联决策不属于指定案例", 409);
  }
  if (assessment.caseId && review?.caseId && assessment.caseId !== review.caseId) {
    throw new DisciplineError("discipline_assessment_target_conflict", "关联复盘不属于指定案例", 409);
  }
}

function disciplineValues(content: DisciplineContent) {
  return {
    name: content.name,
    category: content.category,
    normalizedRule: content.normalizedRule,
    rationale: content.rationale,
    applicabilityJson: JSON.stringify(content.applicability),
    triggerConditions: content.triggerConditions,
    prohibitedActions: content.prohibitedActions,
    exceptions: content.exceptions,
    confidence: content.confidence,
  };
}

function serializeDiscipline(
  row: typeof schema.investmentDisciplines.$inferSelect,
  supersededBy: string | null,
) {
  return {
    id: row.id,
    lineageRootId: row.lineageRootId,
    name: row.name,
    category: row.category,
    normalizedRule: row.normalizedRule,
    rationale: row.rationale,
    applicability: JSON.parse(row.applicabilityJson) as {
      scenarios: string[];
      instrumentTypes: string[];
      symbols: string[];
      caseTypes: string[];
    },
    triggerConditions: row.triggerConditions,
    prohibitedActions: row.prohibitedActions,
    exceptions: row.exceptions,
    status: row.status,
    confidence: row.confidence,
    version: row.version,
    supersedes: row.supersedesId,
    supersededBy,
    validationCount: row.validationCount,
    lastValidatedAt: row.lastValidatedAt,
    activatedAt: row.activatedAt,
    deprecatedAt: row.deprecatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function stableHash(value: unknown) {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function compactText(value:string,limit:number){
  return value.length<=limit?value:`${value.slice(0,limit-1)}…`;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
