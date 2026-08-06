# Investrace 本机生产服务与 investor 工作区 0.3.0 升级记录

- 执行时间：2026-07-31 20:23–20:28（Asia/Shanghai）
- 目标工作区：`/Volumes/T9/hermes-data/investor`
- 安装范围：project-only
- 源码基线：本地未提交工作树，HEAD `5a4867a940c0ab843be0d1d73db1b9fa58f12235`
- 远程动作：无 push、PR、发布、上传或互联网部署
- 真实业务写入：未创建 correction、卖出 execution、纪律、case/decision 清理或任何其他业务记录

## 结果

升级成功，无需回滚。

- 生产 Web：`http://127.0.0.1:4174`，HTTP 200
- 生产 API：`http://127.0.0.1:8798`
- 健康检查：`GET /api/health` 返回 `{"status":"ok","database":"sqlite"}`
- launchd：`com.investrace.app`，升级后 PID `24821`；Web/API 子进程 `24837`/`24838`
- 数据库：`/Volumes/T9/projects/llmay-suite/investrace/data/investment-journal.sqlite`
- 应用 package 版本：仍为 `0.1.0`；生产 bundle 已从验收通过的本地 0.3.0 功能工作树重建
- workspace MCP/Skill：`0.2.0` → `0.3.0`
- Drizzle：28 → 29 条迁移，最新为 `0028_uneven_masked_marvel`

## 验收交付与升级前状态

只使用本地包：

`/Volumes/T9/projects/llmay-suite/investrace/artifacts/investrace-mcp-plugin-0.3.0.tar.gz`

SHA-256：

`eba0a9d3176be697c20f0f2fc8af3a1174c560c26135ce8537a2f5fa70c24517`

未从远程下载替代物。配套报告 `option-contracts-freshness-20260731.md` SHA-256 为 `0eab006108ee2426cbf232a3718367eee465fbf156992ad89daf0e44a48e8f55`。

升级前：launchd PID `57007`（启动于 16:05:55），Web/API 监听 `127.0.0.1:4174` / `127.0.0.1:8798`；数据库 integrity `ok`，迁移数 28，最后时间戳 `1785476140271`（0027）；workspace 插件为 0.2.0。

配置指纹：

- `.env.local`：`8f02edffc83e9e24217fe18006eb26b1713c0b0a76482f7926c2e1dc174e94c0`
- launchd plist：`32202d5de8289c212dde803c6111e137513be84965474e62e11b9a388594782e`
- investor `.codex/config.toml`：`88c3fc851aae67cf3bbbdc68ec6ed3bc30e16866372270ecec20fa3e37400bc4`
- 用户级 `~/.codex/config.toml`：`6208f7cdc8b92fa6a0a0a768fe4e1608d2ef4b300aa09e6169e99fb6e8c370d1`

以上四项升级后完全不变；数据库路径、MarketCow `http://127.0.0.1:8790`、生产端口、配对配置和 launchd 运行方式均保持。

## 备份与回滚

备份目录：

`/Volumes/T9/projects/llmay-suite/investrace/backups/upgrade-20260731T202350+0800`

| 文件 | SHA-256 |
| --- | --- |
| `investment-journal.sqlite` | `17bd7977ad7143284bcb56b3969b6ab3e07c65c1709100a95ed0b9d9317b274b` |
| `investment-journal.sqlite-wal` | `a99fedecd883d62fe63f3da2fd697228427dc61cd0447462f3639d3a23975756` |
| `investment-journal.sqlite-shm` | `bdb9351b873b256664a2a163fc966837532e77af4c01b86733a5971ab8728ea0` |
| `investor-investrace-workspace.tar.gz` | `9558382994017b9f7c0d07721085e6918ff06c151e2e251f22b2e125f5417d0d` |
| `.env.local` | `8f02edffc83e9e24217fe18006eb26b1713c0b0a76482f7926c2e1dc174e94c0` |
| `com.investrace.app.plist` | `32202d5de8289c212dde803c6111e137513be84965474e62e11b9a388594782e` |
| accepted 0.3.0 package copy | `eba0a9d3176be697c20f0f2fc8af3a1174c560c26135ce8537a2f5fa70c24517` |

数据库使用在线 SQLite `.backup` 创建，独立 `PRAGMA integrity_check` 为 `ok`，迁移数 28。workspace 归档包含 `.codex/config.toml`、`.codex/plugins/investrace` 和 `.agents/skills/investrace`；已在临时目录实际解压，版本为 0.2.0，config 哈希与升级前一致。

回滚步骤（仅在发现关键问题时）：

1. `./scripts/service.sh stop`。
2. 将当前数据库及 `-wal`/`-shm` 移入单独的失败升级留档目录，不硬删除。
3. 把备份 `investment-journal.sqlite` 复制回 `data/investment-journal.sqlite`。
4. 将 investor 当前三个受管落点移入失败升级留档目录，再从 workspace tar 包恢复。
5. 核对 `.env.local`、launchd plist 和用户级 Codex 配置指纹；如发生意外变化，用备份恢复前两者。
6. `./scripts/service.sh start`，验证 integrity、28 条迁移、4174/8798、0.2.0 MCP 及真实 context。

## 构建和 0028 迁移

执行 `npm run build` 后，通过 `./scripts/service.sh restart` 维持原 launchd 方式重启。Next.js 与 Vite server production build 均通过。

迁移文件 SHA-256：

`2ae8981df3380af5b32054ab833b48b5f77a3c85df298cea95fc0800cd7db094`

0028 只执行四条 `ALTER TABLE ... ADD`：

- `executions.instrument_type TEXT NOT NULL DEFAULT 'equity'`
- `executions.contract_multiplier INTEGER NOT NULL DEFAULT 1`
- `snapshot_positions.instrument_type TEXT NOT NULL DEFAULT 'equity'`
- `snapshot_positions.contract_multiplier INTEGER NOT NULL DEFAULT 1`

升级后迁移数 29，最后时间戳 `1785490997655`；10 条旧 execution 和 343 条旧 snapshot position 均为 `equity/1`。没有推断历史期权乘数。

## 数据完整性

升级前后计数完全一致：

| 数据 | 前 | 后 |
| --- | ---: | ---: |
| portfolio snapshots | 18 | 18 |
| snapshot accounts | 54 | 54 |
| snapshot positions | 343 | 343 |
| asset accounts | 4 | 4 |
| investment cases | 11 | 11 |
| case instruments | 11 | 11 |
| decisions | 14 | 14 |
| decision legs | 14 | 14 |
| case reviews | 1 | 1 |
| reviews | 1 | 1 |
| executions | 10 | 10 |
| cash ledger entries | 1 | 1 |
| corrections | 0 | 0 |
| disciplines / evidence / assessments | 0 / 0 / 0 | 0 / 0 / 0 |
| agent access tokens | 3 | 3 |

排除 0028 默认列后，全部确定性业务指纹升级前后相同。主要指纹包括：

- portfolio snapshots `48322781807f2c9df39927ed04999ae8abe2a5eeedddd0f7050508fc9a77868b`
- snapshot positions business fields `487bdbee0aa784c255fb46ee77c42c460a77094fa69a90c6b7ce8e69538f8239`
- investment cases `74be750f02d2e870461c0a2de2fb4f3fa7060459f974c4e4d6d4108ae804d0f0`
- decisions `024db8d7674f84fe1020e767b112eb83ca1d2f6ad8ace5e0b2384bb7ccfc39ac`
- case reviews `353765f6d60d5ea1007c4df1cdb702b422b0642471d352bd13876ec453c657bc`
- reviews `2606743905e928ea95acb18d68357d7086ec4a76c28515be408b4a70f46a4983`
- executions business fields `e09ef7783c42c716415b877d3e8ed2bbc4553aa70e754232f7a2ebc211260280`
- cash ledger `a2c493f32f8badf39b12a66c62304452603d72705509a79bea2105e2b54f6318`
- agent access identity/scopes excluding operational `last_used_at` `bf1821fa6b0de44159200ca85d998f10c417eb21f052258d70d3cf6748f482aa`

升级后数据库 integrity 仍为 `ok`。

## 已知期权残留保持不变

真实标的 `159922C2608M003200` 仍只有原买入：

- execution `b43d95cd-65bd-47ea-a962-d0bf3a4bd29f`
- side `buy`，quantity `1`，price `0.0675`，fee `6`
- 迁移默认字段 `instrument_type=equity`、`contract_multiplier=1`
- 卖出 execution：0；execution correction：0
- 最新快照仍为 quantity `1`、market value `0.0675`

本次未补录卖出、未调用 correction、未重算真实派生状态。

## workspace 安装与隔离

从已验收 tar 包解压后运行正式安装器：

```bash
node <temporary-extract>/investrace/scripts/install-workspace.mjs \
  --workspace /Volumes/T9/hermes-data/investor \
  --service-url http://127.0.0.1:8798
```

安装结果：version `0.3.0`、scope `project-only`。落点仅为：

- `/Volumes/T9/hermes-data/investor/.codex/plugins/investrace`
- `/Volumes/T9/hermes-data/investor/.agents/skills/investrace`
- `/Volumes/T9/hermes-data/investor/.codex/config.toml`

配置继续持久化 `INVESTRACE_URL = "http://127.0.0.1:8798"`。受管 config 哈希没有改变；安装内容与包一致，仅按安装器设计省略开发测试目录。已安装文件源码仓库绝对路径匹配数为 0。用户级 config 哈希不变，`~/.codex/plugins/investrace` 和 `~/.agents/skills/investrace` 均不存在。

## MCP、授权与 freshness 验证

- 直接 MCP initialize：server version `0.3.0`
- `tools/list`：21；`investrace_correct_execution` schema 可见，标记非只读、幂等，并说明必须精确确认
- 只读 `investrace_disciplines`：`total=0`、`items=[]`
- 新启动的临时 Codex app-server 从 investor workspace 发现并调用原生 `investrace_context`
- 既有配对凭据有效，无需重新授权；授权 token identity/scopes 指纹保持
- context：22 行持仓、20 个 quote items、`quoteFreshness.status=partial`、MCP `contextOk=false` / `quote_freshness_required`

安装 Skill/tool-contract 明确：价格相关建议和依赖实时价格的决策需要 `fresh/not_applicable`；纪律等非价格元数据以及精确历史记录不受无关 partial 全局阻塞，但仍需各自确认、幂等和审计。本次只核对 schema、文档和隔离测试，没有调用任何真实 mutation 工具。

原生插件回归 `node --test plugins/investrace/tests/*.node-test.mjs` 为 3/3 通过，覆盖任意 cwd/project-only 安装、partial-context 下纪律保存的隔离夹具、21 工具及 correction 预检、未托管同名配置保护和新用户文档一致性。

## 已知限制和后续边界

- 期权报价仍不可用，因此 context 正确保持 `partial`；没有把旧价冒充实时。
- 已打开的旧 Codex/MCP 会话不会热加载 0.3.0。恢复同一聊天或新开宿主会话即可加载；本次没有强杀用户会话。
- 真实期权 correction、缺失卖出补录、重复 decision/case 清理、纪律保存或激活都需要后续独立任务和精确用户确认，均不属于本次升级且未执行。
