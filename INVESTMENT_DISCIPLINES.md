# Investment Discipline（投资纪律）领域与交互设计

纪律验证、草稿/版本保存、状态变化、证据关联和评估属于非价格元数据操作：仍要求各自的精确确认、幂等键与审计，但不因无关持仓行情不可用而阻塞。完整矩阵见 [OPTION_CONTRACTS_AND_FRESHNESS.md](OPTION_CONTRACTS_AND_FRESHNESS.md)。

## 目标与边界

Investment Discipline 是跨案例复用、可检索、可验证的投资行为规则。它不是证券、虚拟持仓或普通投资案例，也不承载某一标的的完整投资论文。

`case_reviews.lessons` 继续保存一次复盘当时的原始经验和叙述。Lesson 可以作为纪律的来源证据，但不会自动升级为纪律；创建纪律、激活以及后续状态变化必须由用户分别确认。系统或 Agent 可以提出候选规则，但候选只能停留在建议或草稿状态。

## 聚合模型

### `investment_disciplines`

每行是一条不可硬删除的纪律版本：

- 身份：`id`、`user_id`、`lineage_root_id`；
- 内容：名称、类别、规范化规则、理由、适用范围、触发条件、禁止事项、例外；
- 治理：`draft | active | deprecated | superseded`、置信度、版本；
- 版本链：`supersedes_id`，读取时反向解析 `supersededBy`；
- 验证统计：验证次数、最近验证时间；
- 时间：创建、更新、激活和废止时间。

编辑不会覆写旧版本：它创建新的 draft 版本；原 active 版本会继续生效，直到用户另行确认激活新版本时才标为 `superseded`。显式替代也可在一次独立确认中原子创建新的有效版本。历史版本不可恢复编辑，也没有删除端点。

### `discipline_evidence`

来源证据使用多态引用表达：

- `case`：纪律来自或被某投资案例支持；
- `decision`：纪律来自某次具体判断；
- `review`：纪律来自复盘或被复盘验证。

关系可为 `source`、`supports`、`contradicts` 或 `validation`。写入前服务验证引用属于本地单用户。

### `discipline_assessments`

把有效纪律应用到后续决策或案例复盘，并记录：

- `compliant`：遵守；
- `violated`：违反；
- `not_applicable`：经判断不适用。

至少关联一个 decision 或 review，可同时关联 case。受控 API 接受的结论固定标为 `human_confirmed`；自动建议不得增加验证次数、改变状态或更新最近验证时间。

## 生命周期

```text
候选建议 ──用户确认保存──> draft ──独立确认激活──> active
                              │                      │
                              ├──确认废止──────────> deprecated
                              └──创建替代版本──────> superseded ──> 新 draft/active
```

- `draft` 不进入日常 context 的有效纪律摘要。
- `active` 可被决策和复盘检查。
- `deprecated` 保留证据和历史，但不再建议应用。
- `superseded` 指向后续版本；它不会被物理删除。

## 决策合规闭环

1. Agent 或用户按场景、工具类型、标的或类别查询相关有效纪律。
2. 决策形成时逐条判断适用性；不适用也应记录理由。
3. 用户确认 exact decision/review、结论和依据。
4. 服务写入 assessment、幂等审计，并更新该版本的验证统计。
5. 复盘发现规则不足时，保留原结论，另建替代版本；不能回写篡改历史。

`investrace_context` 只返回最多 12 条有效纪律的紧凑字段，不包含长理由、例外、来源和完整历史。需要精确匹配时调用纪律查询工具并传入 `scenario`、`instrumentType`、`symbol` 或 `category`。

## 确认、幂等与审计

所有 Agent/UI 纪律写入都使用 `agent_api_requests`：

- 创建/版本：`confirmation.saveDiscipline`;
- 激活：`confirmation.activate`;
- 废止：`confirmation.deprecate`;
- 原子替代：`confirmation.supersede`;
- 关联来源：`confirmation.linkEvidence`;
- 合规结论：`confirmation.assessment`.

每项写入要求新的幂等键；相同键只能重放完全相同的请求。MCP 工具调用及一次性 Agent 服务授权都不替代上述操作确认。

## Web 交互

`/disciplines` 提供：

- 状态/类别筛选和纪律列表；
- 详情、适用范围、验证统计；
- 新建草稿、创建替代版本、激活和废止；
- case/decision/review 来源追溯；
- compliant/violated/not_applicable 人工结论；
- 完整版本历史。

状态按钮在提交前显示原生确认，来源和合规表单要求准确 UUID。界面明确区分“人工确认”和“自动建议”。

## 迁移兼容性

迁移 `0027_great_wendell_vaughn.sql` 只新增三张表和索引，不改写 `case_reviews.lessons`、现有决策、成交或案例数据。老数据库启动时由 Drizzle 顺序迁移；没有自动回填或真实纪律创建。

测试中的隔夜利好/裸多期权规则仅写入 `:memory:` 数据库，用于演示创建、激活、关联案例、决策检查和复盘验证。正式录入真实纪律必须在功能验收后由用户另行确认。
