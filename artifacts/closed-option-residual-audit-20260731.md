# 已平仓期权残留持仓只读核查

- 核查时间：2026-07-31（Asia/Shanghai）
- 生产数据库：`data/investment-journal.sqlite`
- 合约：`159922C2608M003200`（中证500ETF购8月3200）
- 核查方式：只读 SQLite 查询、源码静态分析
- 变更范围：无数据库、业务记录、代码、配置或服务变更；未重启服务；无远程动作

## 结论

`quantity=1` 的直接根因是：生产库只保存了买入执行，没有保存卖出执行。

这不是“买卖各 1 张但聚合符号算错”的结果，也不是单纯的行情或快照刷新延迟。当前组合采用逐笔成交生成的新状态/快照，而不是每次 context 都从成交台账重新净额聚合。买入生成了 quantity=1 的最新 execution 快照；因为卖出从未到达服务端、没有生成下一张快照，该 quantity 被如实保留。

另有一个独立但重要的实现缺陷：期权合约乘数 10,000 只写在备注中，执行契约、数据库和组合模型没有结构化 multiplier。系统按 `price × quantity` 计算本金和市值，因此买入本金被记为 0.0675 CNY，而不是 675 CNY。这个缺陷不直接创造 quantity=1，但会阻止用当前模型准确补录卖出：`0.0658 × 1 - 6 < 0`，服务会认为费用高于卖出所得并拒绝。

## 数据证据

### 决策与案例

数据库中存在两份同标的买入决策和两个 active case：

1. `607d1fd6-c4bc-4952-94fa-040987f3fd79`
   - draft
   - action=`buy`
   - plan quantity=1
2. `45f773c2-004f-43aa-a14f-0ae19c7a7ca3`
   - finalized
   - action=`buy`
   - plan quantity=1

两份 buy leg 的 `cancel_conditions` 都明确写着：

> 事后补录：该交易已于2026-07-31 09:59:18全部平仓，当前持仓为0。

这证明创建买入决策时，完整平仓事实已作为文本被知道，但没有转化为卖出业务记录。

目标案例没有 case review 或 legacy review；两个 case 均仍为 active。重复 draft/case 是另一项数据清理问题，不是本次残留 quantity 的直接原因。

### 执行与审计

唯一执行：

| 字段 | 值 |
|---|---|
| execution id | `b43d95cd-65bd-47ea-a962-d0bf3a4bd29f` |
| decision id | `45f773c2-004f-43aa-a14f-0ae19c7a7ca3` |
| leg id | `e336e0e1-9504-4397-a21b-6a523316b6a0` |
| side | `buy` |
| executed at | `2026-07-31T09:30:30+08:00` |
| price | 0.0675 |
| quantity | 1 |
| fees | 6 CNY |
| account | `legacy`（财信证券） |
| settlement amount | 0.0675 CNY |
| before snapshot | `f1846d3d-7260-4123-b41b-aae58c10d4f9` |
| after snapshot | `7f4300df-7352-42ee-9dee-139d697dd07b` |

备注写有“合约单位10,000份”，但没有结构化 multiplier 字段。

对应 `agent_api_requests` 只有：

- draft decision create
- finalized decision create
- buy `execution.create`

与该标的/决策关联的：

- sell execution：0
- sell Agent API audit request：0
- execution correction：0
- review：0

因此无法从数据库证明卖出调用曾到达服务端。当前 Skill 的全局行情前置规则可能导致 Agent 在 context partial 后停止后续写入，但这是基于契约的推断；数据库只能确定“卖出没有到达服务端”，不能确定调用前在哪一层被放弃。

### 持仓状态

买入生成的 snapshot `7f4300df-7352-42ee-9dee-139d697dd07b` 包含：

```text
account=legacy / 财信证券
symbol=159922C2608M003200
quantity=1
price=0.0675
cost_price=6.0675
market_value=0.0675
```

当前 `current_portfolio_states` 仍引用同一 snapshot，source=`execution`，并含相同 quantity=1。

可复现净额：

```sql
SELECT sum(
  CASE side
    WHEN 'buy' THEN quantity
    WHEN 'sell' THEN -quantity
    ELSE 0
  END
)
FROM executions
WHERE decision_id='45f773c2-004f-43aa-a14f-0ae19c7a7ca3';
```

结果为 `1`，与 snapshot 和 context 完全一致。

所以分类是：

- 主要原因：缺失卖出业务记录。
- 后续状态：缺失卖出导致没有生成平仓后的组合快照。
- 非原因：执行 side 符号处理错误；现有唯一执行的 buy side 与 buy leg 一致。
- 非主要原因：持仓聚合算法错误；它正确反映了数据库现有的单笔买入。
- 独立实现缺陷：期权合约乘数没有结构化建模。

## 合约乘数与现金影响

当前执行输入 schema 只有 side、price、quantity、fees、币种及结算字段，没有 instrument type 或 contract multiplier（`packages/contracts/src/index.ts:337`）。

组合计算直接使用：

```text
grossAmount = execution.price × execution.quantity
```

见 `server/index.ts:2139`。买入持仓 quantity 直接加 1，市值直接为 `quantity × price`，见 `server/index.ts:2162-2177`。

按用户确认的 10,000 合约单位：

- 买入本金：0.0675 × 1 × 10,000 = 675 CNY
- 买入现金流：-675 - 6 = -681 CNY
- 卖出本金：0.0658 × 1 × 10,000 = 658 CNY
- 卖出现金流：+658 - 6 = +652 CNY
- 完整往返净现金流：-29 CNY

当前系统只扣除了 `0.0675 + 6 = 6.0675 CNY`。若上述乘数和费用事实无误，从当前状态到正确平仓状态还需要：

- 删除 quantity=1 的期权持仓；
- 财信证券现金减少 22.9325 CNY；
- 保存买入和卖出的结构化乘数/本金证据。

这些数字是修复预览，不是本任务授权的数据写入。

## 为什么进入 quote freshness

`currentPortfolio()` 直接读取 `current_portfolio_states`，见 `server/index.ts:2196-2205`。

`refreshAgentPortfolioQuotes()` 从当前组合的全部 position symbols 建立行情请求列表，见 `server/index.ts:2314-2319`。因为残留 position 仍为 quantity=1，该合约进入报价请求。行情方不能提供它时，item 被标记 `unavailable`；只要不是全部 fresh，整体状态就是 partial/unavailable，见 `server/index.ts:2323-2337`。

MCP 只对 `investrace_context` 把非 fresh/not_applicable 转为：

```text
isError=true
error.code=quote_freshness_required
```

见 `plugins/investrace/scripts/investrace-mcp.mjs:77-88`。

## 纪律保存为何被阻止

当前安装 Skill 明确规定：

> 在任何写入前调用 `investrace_context`；只有 fresh 或 not_applicable 才继续。

见 `plugins/investrace/skills/investrace/SKILL.md:14`。因此 Agent 阻止纪律草稿保存符合当前声明的 Skill 工作流契约。

但这不是 discipline API 的服务端硬门禁：

- `POST /api/agent/v1/disciplines` 检查 scope、schema、显式确认和幂等；
- 它没有检查 quote freshness；
- 见 `server/index.ts:627-632`。

所以当前行为“符合现有契约”，但契约范围过宽：纪律草稿是非价格依赖的元数据写入，某个无关持仓的不可用报价不应天然取消用户对准确纪律内容的独立确认。不能通过绕过 Skill 或直接调用 API 来临时规避；应通过正式代码/Skill 契约修复。

## 安全修复方案

### 方案 A：先修代码，再修真实业务数据（推荐）

代码修复：

1. 为 execution 和 position 增加结构化 `instrumentType`、`contractMultiplier`（默认 1；option 必须明确）。
2. 保持 quantity 表示“合约张数”，本金、市值和成本使用 `price × quantity × contractMultiplier`。
3. 在执行、纠错、快照、当前组合、导出、Agent API、MCP schema 和审计响应中保留 multiplier。
4. 增加期权买入、卖出、完整平仓、费用、现金和 quote freshness 回归测试。
5. 对单 leg 决策补强 side/leg 一致性校验，避免没有选择兼容 leg 时静默落到 parent decision。
6. 将 freshness 前置规则限定为价格依赖的建议和写操作；纪律 draft/save 等不依赖报价的元数据写入，在保留明确确认、幂等和“不引用 fallback 价格”约束后允许继续。

授权要求：

- 本地代码开发和测试：需要用户明确授权一个新的开发任务。
- 生产服务和 investor workspace 插件升级：开发验收后需要再次明确授权本机部署/重启。
- 代码修复本身不得写真实纪律或交易数据。

业务数据修复（代码部署后）：

1. 以追加式 correction 为买入执行补充 multiplier=10,000，并重算买入后的快照/现金。
2. 以新的、独立 idempotency key 记录 exact sell execution：
   - account=`legacy` / 财信证券
   - side=`sell`
   - executedAt=`2026-07-31T09:59:18+08:00`
   - price=`0.0658`
   - quantity=`1`
   - contractMultiplier=`10000`
   - fees=`6 CNY`
3. 验证新快照无该持仓、现金净变化为 -29 CNY，context 不再请求该合约行情。
4. 单独处理重复 draft/case，以及是否关闭/合并 case 和追加 exit review；不要把它们隐式并入成交修复。

授权要求：

- 买入 execution correction 需要用户确认更正理由、原值、新 multiplier/结算值及重算后的现金。
- 卖出 execution 需要用户再次确认 exact decision/case、账户、side、时间、价格、quantity、multiplier、费用和结算字段。
- draft cleanup、case merge/close、review 各需独立确认。

即使用户此前确认过交易事实，本次只读任务也没有授权执行上述写入。

### 方案 B：人工校正当前组合快照（仅紧急解除残留，不推荐作为最终修复）

在 Web 产品中创建一张完整、可审计的 manual correction snapshot：

- 移除该 quantity=1 position；
- 按确认后的合约乘数和实际交割单修正财信证券现金；
- 保留原 execution 和错误快照作为历史。

优点：一次组合状态写入即可消除残留和 quote 请求。

缺点：卖出 execution 仍缺失，买入 multiplier 仍未结构化，执行审计链不完整；后续仍需方案 A。

授权要求：

- 用户必须确认完整新组合快照，尤其是财信证券修正后现金和移除的持仓。
- 不应只把 quantity 改为 0 而忽略现金、费用和卖出审计。

### 不安全方案

- 直接删数据库行或手工 UPDATE current state。
- 把费用临时改为 0，以便当前错误模型接受卖出。
- 把 quantity 从 1 张悄悄改成 10,000“股”而不建模 multiplier。
- 跳过 quote freshness 契约，直接调用纪律 API。
- 仅从 quote 请求中过滤该 symbol，却保留错误持仓。

这些做法都会损害业务事实、现金一致性或审计边界。

## 复现摘要

```bash
sqlite3 -readonly data/investment-journal.sqlite \
  "SELECT side,executed_at,price,quantity,fees,settlement_amount
   FROM executions
   WHERE decision_id='45f773c2-004f-43aa-a14f-0ae19c7a7ca3';"

sqlite3 -readonly data/investment-journal.sqlite \
  "SELECT quantity,price,cost_price
   FROM snapshot_positions
   WHERE snapshot_id='7f4300df-7352-42ee-9dee-139d697dd07b'
     AND symbol='159922C2608M003200';"
```

预期分别得到：

```text
buy | 2026-07-31T09:30:30+08:00 | 0.0675 | 1 | 6 | 0.0675
1 | 0.0675 | 6.0675
```
