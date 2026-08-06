# Investrace 本机生产服务与 investor 工作区 0.2.0 升级记录

- 执行时间：2026-07-31 16:03–16:09（Asia/Shanghai）
- 目标工作区：`/Volumes/T9/hermes-data/investor`
- 安装范围：project-only
- 源码基线：本地 `main`，HEAD `5a4867a940c0ab843be0d1d73db1b9fa58f12235`
- 远程动作：无 push、PR、发布、上传或互联网部署
- 真实业务写入：未创建/激活纪律，未修改交易、案例、决策、复盘或现金流水

## 结果

升级成功，无需回滚。

- 生产 Web：`http://127.0.0.1:4174`，HTTP 200
- 生产 API：`http://127.0.0.1:8798`
- 健康检查：`GET /api/health` 返回 `{"status":"ok","database":"sqlite"}`
- launchd 服务：`com.investrace.app`，重启后为 running
- 生产数据库：`/Volumes/T9/projects/llmay-suite/investrace/data/investment-journal.sqlite`
- 应用 package 版本：升级前后均为 `0.1.0`；本次部署的是已验收的 Investment Discipline 本地实现和重新构建的生产 bundle
- 工作区 MCP/Skill：`0.1.0` → `0.2.0`
- Drizzle：27 → 28 条迁移，最后一条为 0027

升级前运行中的 bundle 不返回 `disciplines` context 字段；升级后真实 context 返回：

```json
{
  "disciplines": {
    "totalActive": 0,
    "truncated": false,
    "items": []
  }
}
```

## 升级前盘点

- launchd label：`com.investrace.app`
- 启动命令：`npm run start`
- 工作目录：`/Volumes/T9/projects/llmay-suite/investrace`
- 原 API PID：`61800`
- 原 Web PID：`61799`
- 监听：`127.0.0.1:4174`、`127.0.0.1:8798`
- 数据库：`data/investment-journal.sqlite`（由 API 进程打开）
- 原工作区插件：`0.1.0`
- 原工作区配置 SHA-256：`d45af0fa58debbb9dc8b27bcda12470cc8ddfa077f2f49bb7dbbef04f1941f8a`
- `.env.local` SHA-256：`8f02edffc83e9e24217fe18006eb26b1713c0b0a76482f7926c2e1dc174e94c0`
- 已验收安装包：
  `/Volumes/T9/projects/llmay-suite/investrace/artifacts/investrace-mcp-plugin-0.2.0.tar.gz`
- 安装包 SHA-256：
  `07e42f6d87885e73791043cfdf7b3b0d37638b3f4752354c9b4223a045087d9b`

没有远程下载替代物。

## 备份与回滚点

备份目录：

`/Volumes/T9/projects/llmay-suite/investrace/backups/upgrade-20260731T160340+0800`

### 数据库备份

- 文件：`investment-journal.sqlite`
- SHA-256：`297eb3e537dbd0cdd23613fbaae6b7a4f54b818a7ceb3158b5abba68a1c46707`
- SQLite `PRAGMA integrity_check`：`ok`
- 备份方式：在线 SQLite `.backup`，可独立打开和查询

### investor 工作区备份

- 文件：`investor-investrace-workspace.tar.gz`
- SHA-256：`99c42cb5f20f330e9e79f18ef9ac431b91fd950a681165af423b9f647bd7dba1`
- 内容：
  - `.codex/config.toml`
  - `.codex/plugins/investrace`
  - `.agents/skills/investrace`

### 回滚步骤

仅在后续发现关键问题时执行：

1. `./scripts/service.sh stop`
2. 将当前 `data/investment-journal.sqlite`、同名 `-wal`、`-shm` 文件移动到单独的失败升级留档目录。
3. 将上述数据库备份复制回 `data/investment-journal.sqlite`。
4. 将 investor 工作区当前 `.codex/config.toml`、`.codex/plugins/investrace`、`.agents/skills/investrace` 移到单独留档目录。
5. 在 `/Volumes/T9/hermes-data/investor` 解压工作区备份包。
6. `./scripts/service.sh start`，然后重新执行健康、授权与 context 检查。

该流程保留失败升级现场，不使用硬删除。

## 构建、迁移和配置保持

执行：

```bash
npm run build
./scripts/service.sh restart
```

构建通过 typecheck、Next.js production build 和 server Vite build；生成的 Web 路由包含 `/disciplines`。

0027 文件：

`drizzle/0027_great_wendell_vaughn.sql`

迁移只创建：

- `investment_disciplines`
- `discipline_evidence`
- `discipline_assessments`
- 对应索引

没有 UPDATE、DELETE 或旧 lessons 重写。应用后：

- `__drizzle_migrations`：28
- 最后迁移 hash：
  `2bec6f196ebdd7371382f5fced16fc308bf05ba11af9567fef7d05c1baa21522`
- 三张纪律表：均为 0 行
- `case_reviews.lessons` 指纹升级前后均为：
  `616a5cd5e6d2f91ec5df42eb4a19a6e332c4b083ac2c4b3f9b98fd3a88abf66a`
- `.env.local` 指纹升级前后不变，因此既有数据库选择、配对相关配置和 MarketCow 配置未被安装过程覆盖

## 工作区 MCP/Skill 安装

从校验后的压缩包解压，并运行包内正式安装器：

```bash
node <解压目录>/investrace/scripts/install-workspace.mjs \
  --workspace /Volumes/T9/hermes-data/investor \
  --service-url http://127.0.0.1:8798
```

实际落点：

- `/Volumes/T9/hermes-data/investor/.codex/plugins/investrace`
- `/Volumes/T9/hermes-data/investor/.agents/skills/investrace`
- `/Volumes/T9/hermes-data/investor/.codex/config.toml`

安装结果：

- version：`0.2.0`
- service URL：`http://127.0.0.1:8798`
- scope：`project-only`
- 安装内容与包内插件一致（忽略仅供开发验证的 tests 目录）
- 安装产物源码仓库绝对路径匹配数：0
- 用户级 `/Users/androidjk/.codex/config.toml` SHA-256 前后均为：
  `6208f7cdc8b92fa6a0a0a768fe4e1608d2ef4b300aa09e6169e99fb6e8c370d1`
- 用户级 `/Users/androidjk/.agents/skills/investrace` 前后均不存在

安装后的 workspace 配置显式持久化：

```toml
[mcp_servers.investrace.env]
INVESTRACE_URL = "http://127.0.0.1:8798"
```

既有配置是受管 marker 区块，因此安装器只替换该区块；没有未托管同名 MCP 配置被覆盖。

## 数据完整性

升级后 `PRAGMA integrity_check` 返回 `ok`。

| 数据 | 升级前 | 升级后 |
|---|---:|---:|
| portfolio snapshots | 18 | 18 |
| snapshot accounts | 54 | 54 |
| snapshot positions | 343 | 343 |
| asset accounts | 4 | 4 |
| investment cases | 11 | 11 |
| decisions | 14 | 14 |
| case reviews | 1 | 1 |
| reviews | 1 | 1 |
| executions | 10 | 10 |
| cash ledger entries | 1 | 1 |
| active agent access tokens | 3 | 3 |
| investment disciplines | 不存在 | 0 |
| discipline evidence | 不存在 | 0 |
| discipline assessments | 不存在 | 0 |

对 `portfolio_snapshots`、`snapshot_accounts`、`snapshot_positions`、`asset_accounts`、`investment_cases`、`case_instruments`、`decisions`、`decision_legs`、`case_reviews`、`reviews`、`executions`、`cash_ledger_entries`、`corrections` 的确定性 dump 指纹逐项升级前后相同。

真实授权 context 升级前后关键摘要相同：

- 账户：3
- 当前持仓行：22
- 案例：11
- 最近决策：14
- 案例复盘：1
- 现金流水：1

## MCP 与授权验证

从任意 cwd 直接启动已安装 MCP：

- server：`investrace`
- server version：`0.2.0`
- `tools/list`：20
- `investrace_disciplines`：成功，`total=0`、`items=[]`
- `investrace_context`：成功连接并返回真实数据及紧凑 disciplines 字段
- context 当前持仓：22
- quote freshness：`partial`
- quote items：20
- MCP 机器错误：`quote_freshness_required`

行情部分新鲜时，MCP 按契约将 context 标为机器可读错误，但仍提供服务返回的数据供诊断；本次没有把旧价格冒充实时。

新启动的 `codex app-server` 在 investor workspace 中发现 `investrace` 并原生调用 context，返回 22 行持仓、20 个 quote items 和 `partial`。另外直接对已安装 MCP 执行 `tools/list` 确认 20 个工具全部可见，并成功调用只读纪律查询。

原 investor 会话中仍有一个 2026-07-29 启动的旧 MCP 进程（PID 21122）。Codex 不热加载已运行的 stdio MCP；该旧会话必须关闭并新开会话，新的 investor 会话会加载 0.2.0。这是宿主生命周期行为，不是升级失败。本次未强杀用户正在使用的旧会话。

## 测试

```bash
npm run build
node --test plugins/investrace/tests/*.node-test.mjs
npm test
node /tmp/investrace-production-mcp-e2e.mjs
node plugins/investrace/tests/codex-host-e2e.mjs /Volumes/T9/hermes-data/investor
```

结果：

- production build：通过
- plugin native tests：3/3 通过
- repository tests：12 files、106 tests 通过
- 真实已安装 MCP：0.2.0、20 tools、只读纪律查询通过、context 可读
- fresh Codex host：发现 workspace MCP 并完成真实 context 调用

## 已知限制

- 当前期权/行情提供方未使全部 20 项报价达到 fresh，因此 quote freshness 为 `partial`；安全边界正常生效。
- 已打开的旧 Codex 会话不会热加载 0.2.0，需新开会话。
- 应用自身 package 版本仍为 `0.1.0`；`0.2.0` 是本次 MCP/Skill 安装包版本和 MCP server 自报版本。
