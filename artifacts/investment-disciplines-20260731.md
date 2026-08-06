# Investrace 投资纪律与经验管理 Artifact

日期：2026-07-31  
插件版本：`0.2.0`  
Git 基线：`5a4867a940c0ab843be0d1d73db1b9fa58f12235` 加现有本地未提交工作树  
交付范围：本地代码、迁移、文档、测试和插件压缩包；未 push、未创建 PR、未发布、未部署

## 设计结论

- Investment Discipline 是独立的跨案例规则聚合，不复用证券、持仓或投资案例。
- `case_reviews.lessons` 保持一次复盘的原始经验，只能在用户确认后作为纪律来源；不会自动迁移或激活。
- 每个版本不可硬删除。新内容创建 draft 版本；旧 active 版本持续生效，直到用户独立确认激活新版本后才变为 `superseded`。
- 生命周期为 `draft → active → deprecated/superseded`。原子替代也需要单独确认。
- 来源证据独立关联 case、decision 或 review；合规记录独立关联 decision/review，并使用 `compliant | violated | not_applicable`。
- Agent/API 接受的合规结论固定标记为 `human_confirmed`。自动建议不会增加验证次数、更新最近验证时间或变成有效纪律。
- `investrace_context` 只返回最多 12 条 active 纪律的截断紧凑摘要；完整规则、理由、来源和历史通过显式筛选查询。

完整领域与交互说明：`INVESTMENT_DISCIPLINES.md`

## 持久化与迁移

迁移：`drizzle/0027_great_wendell_vaughn.sql`

新增表：

- `investment_disciplines`
  - 名称、类别、规范化规则、理由、适用范围、触发条件、禁止事项、例外；
  - 状态、置信度、版本、lineage、supersedes/反向 supersededBy；
  - 创建/更新/激活/废止时间、验证次数、最近验证时间。
- `discipline_evidence`
  - case/decision/review 来源及 source/supports/contradicts/validation 关系。
- `discipline_assessments`
  - decision/review/case 引用、compliant/violated/not_applicable、人工确认来源和时间。

迁移仅新增表和索引，不改写现有 lessons、案例、决策、成交或复盘。迁移测试从 0026 状态升级并验证旧 lesson 原样保留、新纪律表为空。

## Agent API

OpenAPI 版本更新为 `1.3.0`。

只读：

- `GET /api/agent/v1/disciplines`
- `GET /api/agent/v1/disciplines/{id}`
- `POST /api/agent/v1/disciplines/validate`
- `GET /api/agent/v1/context` 的紧凑 `disciplines`

受控写入：

- `POST /api/agent/v1/disciplines`：创建草稿，`confirmation.saveDiscipline`
- `PUT /api/agent/v1/disciplines/{id}`：创建替代 draft 版本，`confirmation.saveDiscipline`
- `POST /api/agent/v1/disciplines/{id}/transition`：激活/废止/替代，使用 action 对应确认字段
- `POST /api/agent/v1/disciplines/{id}/evidence`：关联来源，`confirmation.linkEvidence`
- `POST /api/agent/v1/disciplines/{id}/assessments`：记录合规，`confirmation.assessment`

所有写入要求至少 8 字符幂等键，写入 `agent_api_requests`。相同键和相同操作/载荷安全重放；相同键不同操作或载荷返回冲突。一次 Agent 配对或工具调用不构成操作确认。

## 原生 MCP

插件新增 6 个工具，总数由 14 增至 20：

- `investrace_disciplines`
- `investrace_validate_discipline`
- `investrace_save_discipline`
- `investrace_transition_discipline`
- `investrace_link_discipline_evidence`
- `investrace_assess_discipline`

前两个只读工具可由 workspace 安装配置自动批准；四个 mutation 工具继续使用宿主 prompt，并在 MCP 预检及服务端双重校验确认字段和幂等键。

插件包：`artifacts/investrace-mcp-plugin-0.2.0.tar.gz`  
SHA-256：`07e42f6d87885e73791043cfdf7b3b0d37638b3f4752354c9b4223a045087d9b`

## Web 管理界面

新增 `/disciplines`：

- 状态/类别筛选；
- 纪律详情、适用范围和验证统计；
- 创建草稿、创建替代版本、激活和废止；
- case/decision/review 来源追溯；
- compliant/violated/not_applicable 人工确认表单；
- 版本历史及 superseded 链。

界面不提供硬删除。写入前显示独立确认，并明确区分人工确认与自动建议。

## 主要修改文件

- `INVESTMENT_DISCIPLINES.md`
- `db/schema.ts`
- `drizzle/0027_great_wendell_vaughn.sql`
- `drizzle/meta/0027_snapshot.json`
- `drizzle/meta/_journal.json`
- `packages/contracts/src/index.ts`
- `server/disciplines.ts`
- `server/index.ts`
- `server/disciplines.test.ts`
- `server/discipline-mcp.test.ts`
- `server/index.test.ts`
- `app/disciplines/page.tsx`
- `app/app-shell.tsx`
- `src/disciplines-ui.tsx`
- `src/disciplines-ui.test.ts`
- `src/lib/api.ts`
- `src/styles.css`
- `openapi/agent-api.yaml`
- `plugins/investrace/tool-schemas.json`
- `plugins/investrace/scripts/investrace-api.mjs`
- `plugins/investrace/scripts/investrace-mcp.mjs`
- `plugins/investrace/scripts/investrace-client.mjs`
- `plugins/investrace/scripts/install-workspace.mjs`
- `plugins/investrace/skills/investrace/SKILL.md`
- `plugins/investrace/skills/investrace/references/tool-contract.md`
- `.agents/skills/investrace/SKILL.md`
- `.agents/skills/investrace/references/api.md`
- `README.md`
- `plugins/investrace/README.md`
- `plugins/investrace/GETTING_STARTED.md`

## 测试与验证

- `npm test`
  - 12 test files、106 tests passed。
  - 包含领域/API 完整夹具流程、迁移兼容、界面控制、审计和版本切换。
- `node --test plugins/investrace/tests/*.node-test.mjs`
  - 3/3 passed。
  - 包含任意 cwd、workspace 隔离、20 个工具、写操作 MCP 预检和卸载。
- `npm run lint`
  - passed。
- `npm run typecheck`
  - passed。
- `npm run build`
  - Next.js 生产构建和服务端 Vite 构建 passed；`/disciplines` 路由生成成功。
- 插件/Skill 校验
  - Plugin validation passed。
  - repo Skill 与插件 Skill 均 valid。
- OpenAPI/工具 schema
  - YAML 与 JSON 解析通过。
- 原生 MCP 真实服务 E2E
  - 在临时 workspace 安装插件，从任意 cwd 启动 MCP；
  - 通过真实 loopback Fastify Agent API 完成验证、确认创建、激活、筛选和 context 读取。

示例“隔夜利好高开/裸多期权”纪律只用于 `:memory:` 和临时数据库测试夹具，没有写入 `data/`、`data-development/` 或用户当前真实数据库。

## 已知限制

- 纪律相关性目前由显式 scenario、instrumentType、symbol、category 匹配；没有未经确认的语义自动分类。
- 来源表采用受服务端所有权校验的多态引用；数据库层无法对三种来源同时建立单一外键。
- 验证统计按具体版本累计；版本历史详情可查看整个 lineage 的证据与评估，但新版本不会继承旧版本计数。
- Web 来源关联当前要求准确 UUID；可从案例/决策页面复制，后续可增加选择器。
- 原子 supersede 在 Agent API/MCP 中可用；Web 使用“创建替代 draft → 独立激活”的更保守两步流程。

## 后续真实纪律录入步骤

本任务未授权创建真实纪律。功能验收后，如用户希望正式录入：

1. 调用 `investrace_disciplines` 确认没有重复规则。
2. 把用户提供的规则整理为候选内容并调用 `investrace_validate_discipline`。
3. 展示完整规则、理由、范围、触发、禁止事项、例外和置信度。
4. 只有用户确认保存后调用 `investrace_save_discipline` 创建 draft。
5. 单独确认并关联准确来源案例/决策/复盘。
6. 再次取得独立激活确认后调用 `investrace_transition_discipline`。
7. 后续每次 compliant/violated/not_applicable 结论仍需逐次确认。
