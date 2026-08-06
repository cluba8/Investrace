# Investrace Decision / Leg / Execution 生命周期只读审计

- 审计时间：2026-07-31T22:04:12+08:00
- 代码版本：`96c09f6fae9912c0748b1488c83bbadd88074aa9`
- 生产版本边界：本机 Investrace 0.3.0，迁移至 0028
- 范围：只读代码、文档、Git 历史、隔离内存数据库和生产 SQLite 查询
- 明确未执行：代码修改、迁移、真实业务写入、配置修改、服务重启、插件安装、push、PR、发布或部署

## 1. 结论

1. **一个 Decision 原本并且现在仍是 executions 的一对多父记录。** 早期实现和测试明确允许同一 buy Decision 先追加多次 buy，再追加 sell 减仓与 sell 清仓。数据库从未设置一对一限制。
2. 2026-07-22 的 `c9762d8` 在加入多标的 DecisionLeg 时，把 `DecisionLeg.action` 直接映射成每笔 execution 允许的 `side`，引入 `decision_leg_side_mismatch`。它正确阻止“把成交挂到错误的标的/动作腿”，但错误地把“计划动作”当成“成交生命周期角色”，因此对显式指定原 buy leg 的合法 sell exit 构成**过度约束和兼容性回归**。
3. 该回归存在一个单 Leg 兼容漏洞：不传 `decisionLegId` 时，反向 sell 仍会落到 Decision 本身并成功；显式传入同一 buy leg 则返回 409。Web 单 Leg 表单恰好不提交 leg ID，多 Leg 表单必须提交；Agent/MCP 若提交 context 中的准确 leg ID 就会触发拒绝。因此行为依调用路径而异，不是稳定的产品语义。
4. `investrace_execute_post_trade` 不接受 `caseId`。调用者额外携带的顶层或 `trade.caseId` 会被 Zod 对象解析静默剥离。服务只在 active cases 中按 `investment_cases.symbol` 做无排序的 `find()`；重复 case 同 symbol 时会取查询返回的第一条。本次较早创建的 `616d…` 被选中，所以卖出 draft 未进入用户指定的 `a1e6…`。
5. 当前模型具备退出计划字段，却没有“实际 exit execution 与该退出计划/原 entry leg 的可审计归属”。`execution.side`、`DecisionLeg.action`、entry/exit/hedge/adjustment、以及持仓影响被混为一谈；进度又无符号累加所有 execution 数量，反向成交会把进度虚增。

## 2. 模型职责与历史演进

### 2.1 当前职责

| 实体/字段 | 当前职责 | 证据 | 不应承担的职责 |
| --- | --- | --- | --- |
| `InvestmentCase` | 一条投资逻辑的长期容器；串联多次 Decision；可含多标的 | `db/schema.ts:153-170`，README `24-39` | 不应因一次反向成交自动拆成新 case |
| `Decision` | 某时点固化的判断与计划；属于 case；有 prior/relation 链 | `db/schema.ts:185-219` | 不等于一笔订单或单一买卖方向的成交桶 |
| `relationType` | 当前 Decision 相对 case 内上一个正式 Decision 的语义：continuation/stronger/weaker/invalidated/valuation/exit | `packages/contracts/src/index.ts:158`，`server/index.ts:1659-1665` | 不是 execution lifecycle role |
| `recordingMode` | 理由是在成交前记录还是成交后补全（pre_trade/post_trade） | `db/schema.ts:193`，`server/index.ts:2037-2046`，`src/ui.tsx:4366-4369` | 不是 entry/exit 分类 |
| `DecisionLeg` | 同一 Decision 中一项预先规划的标的动作、数量、价格和期限；支持 rotation/hedge 等多标的整体判断 | `db/schema.ts:221-240`，`packages/contracts/src/index.ts:163-176` | 不能仅凭 `action` 同时承担所有后续 execution 的 lifecycle role |
| `Execution` | 不可变的实际券商成交；多对一属于 Decision，可选属于 Leg；驱动现金、持仓和快照 | `db/schema.ts:457-485` | `side` 只能表达买卖方向，不能表达 entry/exit/hedge/adjustment |
| `planQuantity` / `executionDeadline` | 计划成交量和最后执行日期 | `db/schema.ts:201-202,231-232` | 不表示退出成交已经发生 |
| `cancelConditions` | 不再执行原计划的条件 | `db/schema.ts:203,233` | 不是实际 exit 的来源链接 |
| `stopLossPlan` | buy/add/hold 决策的价格触发规则和动作文本；可生成通知 | `packages/contracts/src/index.ts:178-220`，`server/index.ts:1684-1715` | 触发不等于用户授权，也没有自动生成/归属 execution |

### 2.2 Git 时间线

| 提交 | 时间 | 关键演进 |
| --- | --- | --- |
| `e123575` | 2026-07-14 | 初始私有投资日志，建立 Decision 与 Execution 基础实体 |
| `37c79be` | 2026-07-17 | 建立 Agent API、case、计划数量/期限/止损、execution progress；`recordExecution` 允许同一 Decision 多次追加任意合法 side。测试同一 buy Decision 的 buy、sell 减仓、sell 清仓 |
| `c9762d8` | 2026-07-22 | 加入 DecisionLeg、多标的 case、post_trade；同一提交引入 `decision_leg_side_mismatch` 和按 symbol 自动选择 active case |
| `9c9aaf5` | 2026-07-23 | 加强显式 case review/close/merge，但没有补 execution lifecycle attribution |
| `78b35f1` | 2026-07-31 | 加入 option multiplier/correction/freshness；保留了 Leg side 约束，未改变 lifecycle 缺口 |

关键历史证据：

- `37c79be:server/index.test.ts:301-339`：一个 buy Decision 下先 buy 50，再 sell 30，再 sell 120；三笔 execution 全部成功，超卖才被拒绝。
- 当前 `server/index.test.ts:826-864` 仍保留同一回归测试；它没有传 `decisionLegId`，所以绕过了新增的显式 Leg side 校验。
- `37c79be` 引入的 `executionProgress` 至今仍在 `server/index.ts:1982-1989` 无符号累加所有 quantity。
- `git blame server/index.ts:2082-2089` 将 Leg 选择和 mismatch 全部定位到 `c9762d8`。

## 3. 当前表达能力矩阵

| 场景 | 当前是否可表达 | 精确边界 |
| --- | --- | --- |
| 同一 leg 分批同方向成交 | 是 | 同一 `decisionLegId` 可挂多条同方向 executions；数量进度为累计值 |
| 同一 Decision 多 legs | 是 | 必须预先在草稿中定义；finalized 后有 execution 即永久锁定；每笔需准确 leg ID |
| buy 后 sell 完全平仓 | 不稳定 | 单 Leg 且省略 leg ID 时成功；显式原 buy leg 时 409；多 Leg 无可用绕过 |
| 部分平仓/减仓 | 不稳定 | 与完全平仓相同；组合计算本身支持，归属校验不支持显式原 buy leg |
| 卖出后回补 | 无明确模型 | long-only 组合禁止超卖/做空；普通重新买入可改变持仓，但没有 cover 生命周期语义或 lot 归属 |
| 独立 hedge | 部分支持 | 可在 finalized 前定义独立 `role=hedge` 且 action/side 一致的 leg；事后向已锁定 Decision 增加 hedge leg 不支持 |
| adjustment | 仅可伪装 | 可预先写成 add/reduce leg 或另建 Decision；无 adjustment role、无原 entry/exit 链接 |
| 展期/换月 | 部分支持 | 可预先建“卖旧合约 + 买新合约”的多 leg Decision/case；无 roll role、合约配对或 realized P&L 分配；事后不能追加 leg |
| 同一 case 多 Decision | 是 | 这是当前对判断变化、失效、估值和退出的正式链路 |

## 4. `decision_leg_side_mismatch` 精确路径

当前 `server/index.ts:2072-2100`：

1. 读取 Decision，要求 finalized；只有 post_trade draft 是例外。
2. 读取全部 DecisionLeg。
3. `input.side=buy` 只把 `buy/add` leg 视为 compatible；`sell` 只把 `sell/reduce` leg 视为 compatible（2084）。
4. 若显式传入 `decisionLegId`，先按 ID 找 leg；随后若它不在 compatible 集合，返回 `decision_leg_side_mismatch`（2085-2087）。
5. 若未选中 leg 且 legs 多于一条，返回 `decision_leg_required`（2088）。
6. 单 Leg 且省略 ID 时，`selectedLeg=null`，不会进入 mismatch，也不会触发 `legRows.length>1`，所以沿用 Decision 主字段执行（2089）。

它原本防止的真实错误：

- 多标的 rotation 中把 MU buy 成交挂到 DRAM sell leg；
- symbol/planQuantity/price range 使用错误 leg；
- 多 legs 时未说明是哪一项计划的实际成交。

过度约束点：

- “属于哪个标的/计划 leg”与“这笔 execution 对持仓是 entry 还是 exit”是两个维度；同一原 buy leg 后续的 sell 可以是该判断预先规划的 exit，并非挂错 leg。
- 当前 Execution 没有 `lifecycleRole` 或 `positionEffect`，校验只能用 side 猜语义。
- correction 路径 `server/index.ts:2125-2133` 同样强制保留原 leg 并重复 side/action 映射，无法把历史 entry 的后续 exit 正确归属。

判定：**引入多 Leg 时的合理防错意图 + 过度约束实现；对 37c79be 已存在的一 Decision 多方向生命周期构成回归。** 不应简单删除所有校验。

## 5. 退出规划与实际执行的断层

- finalized Decision 保存 `planQuantity`、`executionDeadline`、`cancelConditions`、`stopLossPlanJson`，Leg 也保存数量/期限/取消条件。
- `stopLossPlan` 只创建 notification rule；通知触发不等于成交授权。
- Execution 只有 decision/leg、side、数量、价格、账户等，没有“entry/exit/hedge/adjustment”、触发自哪一版计划、关闭哪批 entry、是否完整关闭等字段。
- `executionProgress` 和 action queue 对 quantity 做无符号加总（`server/index.ts:1982-1989,2583-2592`）。若 buy 10 后 sell 4 同属 Decision，当前执行量会成为 14；buy 10 + sell 10 会成为 20，无法区分 entry 完成度、开放仓位和退出完成度。
- 当前只有持仓页面计算未实现盈亏；没有 execution lot/allocation 或 realized P&L 模型。复盘无法可靠回答收益来自哪些 entry/exit。

正确关系应为：退出条件/止损计划是版本化的 **intent/plan source**；实际 sell execution 仍需独立精确确认，随后通过审计链接指向原 Decision/Leg 和触发计划版本，并记录 derived position effect。触发本身不得自动执行或视为授权。

## 6. post_trade 错误案例选择

### 6.1 schema 丢弃 caseId

`packages/contracts/src/index.ts:381-393` 的 `agentPostTradeExecutionInputSchema` 只允许：

- `idempotencyKey`
- `confirmation.execution`
- `trade.company`
- `trade.symbol`
- `trade.execution`

没有 `caseId` 或 `decisionId`。隔离解析实验证明同时传入顶层 `caseId` 和 `trade.caseId` 后，解析结果两者都消失。OpenAPI `openapi/agent-api.yaml:517-538` 和 MCP `investrace_execute_post_trade` 也没有稳定 case 选择契约。

### 6.2 服务按 symbol 取错误 case

`server/index.ts:2015-2019`：读取全部 active cases 后执行：

```ts
activeCases.find(row => canonicalSymbol(row.symbol) === canonicalSymbol(symbol))
```

问题：

- 没有 orderBy；多个匹配时选择依数据库返回顺序；
- 只查 `investment_cases.symbol`，不查 `case_instruments`；
- 不检测 ambiguity；
- 不允许调用者显式指定原 case；
- `resolveInvestmentCase` 因已被赋予错误 `caseId`，只能忠实复用错误 case。

生产只读证据：

- `616d…` 创建于 `2026-07-31T04:51:02.269Z`，比 `a1e6…` 的 `04:51:36.602Z` 更早；两者均 active、主 symbol 相同。
- 卖出 post_trade draft `4325…` 创建于 `13:45:02.204Z`，case_id 为 `616d…`，relation_type 为 `exit`。
- 卖出 execution `98aa…` 随后归属该 draft/其 sell leg。

因此：用户请求即使携带 `a1e6…` 也在 schema 层被剥离；服务再选择第一条同 symbol duplicate case，形成确定的错误结果。

## 7. 隔离复现（`:memory:`，未接触生产库）

使用 `node --import tsx --input-type=module` 调用 `buildApp({databasePath:":memory:"})`：

| 路径 | 结果 |
| --- | --- |
| 同一 buy leg，显式 leg ID，分两次 buy | `201, 201`；Decision 下 executionCount=2 |
| buy 后对同一显式 buy leg sell 全平 | `409 decision_leg_side_mismatch` |
| 同一单 Leg Decision 省略 leg ID 后 sell 全平 | `201`；证明存在兼容绕过 |
| buy 10 后对显式 buy leg sell 4 | `409`；省略 leg ID 则 `201`，剩余持仓 6 |
| 预先声明 primary buy leg + hedge sell leg | finalized 后两腿分别 `201, 201`；caseType=hedge，roles=primary/hedge |

此外，现有测试：

- `server/index.test.ts:915-929`：同一 Decision 两笔 buy，executionProgress=100%。
- `server/index.test.ts:826-864`：同一 Decision buy、部分 sell、全部 sell；不带 leg ID，仍成功。
- `server/index.test.ts:615-630`：rotation 的 source sell 和 destination buy 使用准确不同 legs。
- `server/index.test.ts:587-590`：显式错误方向触发 mismatch。

## 8. 目标模型

### 8.1 必须分离的字段

1. `Execution.side`: 券商事实，仅 `buy|sell`。
2. `Execution.positionEffect`: 根据成交前后、账户、标的、quantity、instrumentType、contractMultiplier **服务端确定**：`open|increase|reduce|close`。当前 long-only 模型下不得由调用者伪造；超卖继续拒绝。
3. `Execution.lifecycleRole`: 用户在精确确认中声明并由服务校验：`entry|exit|hedge|adjustment`。
4. `decisionLegId`: 标识这笔成交服务于哪一项计划/标的，不再单独决定 side。
5. 可选 `planSourceType/planSourceId/planVersion`: 指向 Decision/Leg/止损计划或后续审计 amendment。

### 8.2 校验规则

- 始终校验 leg 属于 decision、symbol/company 对应、账户存在、instrumentType 和 contractMultiplier 与当前持仓/相关 executions 一致。
- entry 对 long-only 标的通常是 buy/open|increase；exit 通常是 sell/reduce|close；hedge 的方向由 hedge leg 和持仓状态决定；adjustment 允许增减但必须明确原因。
- 允许原 buy leg 的 sell execution，前提是 `lifecycleRole=exit|adjustment`、positionEffect 为 reduce/close、数量不超过该账户/标的有效持仓。
- 多标的仍强制准确 leg ID；不得退回“任意 side 挂任意 leg”。
- 期权 quantity 始终是合约张数，所有 entry/exit 必须保持正整数 multiplier 一致。
- 新 Decision：投资判断、计划或风险边界发生实质变化并需要新的固化快照时。
- 新 Case：新的投资逻辑，或旧 case 已明确关闭后开始新周期时。单纯买卖方向反转、分批、减仓、平仓不自动新建 case。

### 8.3 进度与 P&L

- 分开计算 `entryPlannedQuantity`, `grossEntryQuantity`, `grossExitQuantity`, `openQuantity`, `entryCompletionPercent`, `exitCompletionPercent`。
- realized P&L 需要 `execution_allocations`（exit execution 分配到一个或多个 entry executions，含 quantity 和 multiplier）或等价 lot ledger；费用分别分摊，不能仅按 Decision 无符号汇总。
- UI 同时展示原计划执行进度、当前开放仓位、退出进度和 realized/unrealized P&L；复盘和纪律 assessment 可引用有效 lifecycle executions。

### 8.4 Amendment/version 边界

- finalized 前可编辑 legs；首笔 execution 后原 Decision 与 legs 保持不可变。
- 若退出/套保在原判断中已有明确条件，可在实际成交上链接该 plan version。
- 若成交后新增了原来没有的 hedge/roll/adjustment 计划，创建 append-only `decision_amendment`/`leg_version`，需独立确认、幂等键和 Agent audit；重大判断变化则新建同 case Decision，而不是改写原 Decision。

## 9. 修复方案取舍

### 9.1 最小安全修复

1. post_trade schema 增加可选 `caseId`；显式 case 必须 active 且包含该 symbol（主 symbol 或 case_instruments）。
2. 未传 caseId 时：0 个匹配才新建；1 个匹配复用；多个匹配返回 `case_selection_required`，绝不 `find()` 猜测。
3. Execution 增加必填 `lifecycleRole`；服务端派生并返回 `positionEffect`（可先不持久化或先持久化两列）。
4. 保留 leg membership/symbol/multiplier/oversell 校验；将 side/action 校验改为 role/effect 矩阵。原 buy leg 的 sell 必须明确为 exit/adjustment。
5. 修正 executionProgress：entry 进度只累计 entry executions；另返回 grossExit/open quantity。
6. API/MCP/Web 都要求在确认摘要中显示 Decision、Leg、side、lifecycleRole、positionEffect、数量和 multiplier。

优点：改动较小，直接解除合法退出阻塞并消除错误 case 选择。限制：没有 lot allocation 时 realized P&L 和多次滚动归因仍不完整。

### 9.2 完整方案

- 新增 append-only `execution_attributions` / `execution_allocations`、`decision_amendments` / `leg_versions`、case merge alias/audit event。
- 对所有 execution 建立 lifecycle attribution 与 entry/exit allocation；为 roll/hedge/adjustment 增加正式 role。
- API/MCP 提供 validate/commit 两阶段预览，精确确认、独立幂等与 audit；不把工具调用视为授权。
- UI 提供 lifecycle timeline、退出计划来源、lot/P&L、Decision progress 和 case 聚合视图。
- review/discipline assessment 引用 attribution，不直接猜 side。
- 历史数据以可重跑 migration suggestion + 用户确认的受控归一工具处理，不静默重写。

优点：语义和审计完整。代价：迁移、P&L 和 UI 范围明显更大，应在最小修复后分阶段交付。

## 10. 当前真实记录的迁移预览（未执行）

目标：保留所有原始行和 Agent 审计，不硬删、不静默改写。

1. 将 `a1e641e9-75da-468b-85b3-a1dd27d90806` 设为 canonical case。
2. 为 `616d02fe-6f4a-48a9-8975-ec96802ea100` 创建 append-only merge event/alias，状态记为 `merged`、`merged_into=a1e6…`；其历史 ID 仍可解析。当前 merge API 会删除 source case，不足以满足本次高审计要求，需先改模型。
3. 保留原 buy Decision `45f773c2-004f-43aa-a14f-0ae19c7a7ca3` 与原 buy leg `e336…` 作为生命周期主计划。
4. 保留 sell execution 原始行 `98aaf108-5efd-46ed-9e10-a7aded800ed3`，追加 attribution：effective decision=`45f7…`、leg=`e336…`、lifecycleRole=`exit`、positionEffect=`close`、source post-trade draft=`4325…`。不要直接 UPDATE 原 execution 外键。
5. 将 sell post_trade draft `43256bd8-30b5-48d4-88c2-9cbe9fd704c8` 标记为 `absorbed/superseded`，关联 canonical Decision；保留其“成交后补录”的审计事实，不再作为独立活跃判断。
6. 将重复 buy draft `607d1fd6-c4bc-4952-94fa-040987f3fd79` 标记为 duplicate/superseded，指向 `45f7…`；不硬删除。
7. 两个 draft 的 effective case 归一到 `a1e6…`，但保留原 case attribution event。
8. 原 buy execution 当前仍为 `instrument_type=equity, multiplier=1`；修复为 option/10000 必须走另一次用户明确确认的 execution correction/rebuild，不属于 case/Decision 归一授权。
9. 因 sell 已是后续 execution，现有“只能更正最新一笔”的 correction 路径不足以重建完整期权往返。应在独立确认下按 append-only ledger replay 生成新派生快照，保留旧快照，不在本任务执行。
10. 归一后预期：一个 canonical case、一个 canonical Decision、entry buy + exit sell 两笔有效生命周期 executions、净持仓 0；两个草稿保留为 superseded 审计壳；真实纪律数据不受影响。

## 11. 生产只读证据与不变性

审计前业务表指纹：

`4a8610340e3f0ef256eec7ac422fde72513ef27dafb7e2b09a124faf3e536e40`

计算范围：`investment_cases`, `case_instruments`, `decisions`, `decision_legs`, `executions`, `reviews`, `case_reviews`, `corrections`, `cash_ledger_entries`, `investment_disciplines`, `discipline_evidence`, `discipline_assessments` 的只读 SQLite dump。

审计前计数：cases 11、case instruments 11、decisions 15、legs 15、executions 11、reviews 1、case reviews 1、corrections 1、cash ledger 1、disciplines 1、discipline evidence 0、discipline assessments 0。

服务进程保持：supervisor PID 24836、Web PID 24837、API PID 24838；启动时间均为 2026-07-31 20:25:40 +08:00。生产端口和服务未重启。

完成 Artifact 后再次计算相同业务指纹和计数；结果见提交给协作任务的 evidence。Git 工作树只新增本审计 Artifact；已有本地未跟踪设计文档、artifacts 和 backups 保持原状。

审计后业务表指纹仍为：

`4a8610340e3f0ef256eec7ac422fde72513ef27dafb7e2b09a124faf3e536e40`

审计后全部计数与上述审计前计数逐项一致。服务 PID 与启动时间也逐项一致。隔离回归命令 `npx vitest run server/index.test.ts -t 'applies executions to the selected broker|allows revisions before the first execution|keeps a DRAM to Micron rotation|requires option contract multipliers'` 结果为 1 个测试文件通过、3 项通过、67 项按过滤条件跳过。

## 12. 建议验收测试（后续开发）

- 同一 leg 多次 entry fills；entry progress 只累计 entry。
- 同一 Decision entry 后 partial exit/full exit，显式 leg + lifecycleRole 成功。
- 错 symbol/错 account/错 multiplier/超卖继续拒绝。
- 多 leg rotation/hedge 方向与标的校验不回归。
- roll old contract exit + new contract entry，allocation 和 multiplier 正确。
- post_trade 显式 caseId；0/1/N 匹配分支；case_instruments symbol 匹配。
- 多 duplicate active cases 时返回机器可读 ambiguity，不自动选第一条。
- execution attribution/amendment/case merge 全部精确确认、幂等和 audit。
- progress、open quantity、realized P&L、review/discipline links 回归。
- 当前真实记录只做 migration preview；任何执行必须另行取得用户对 case merge、execution attribution、multiplier correction 和 snapshot rebuild 的逐项确认。
