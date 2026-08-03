# Investrace 新用户端到端安装指南

0.4.0 插件提供 22 个工具。行情新鲜度阻止依赖当前价格的建议与决策，不阻止另行确认的纪律草稿等非价格元数据；期权成交必须填写 `instrumentType: option` 和正整数 `contractMultiplier`。同一 Decision 可记录多次建仓、部分/全部平仓、套保、调整和展期成交；`side`、`lifecycleRole` 与服务端派生的 `positionEffect` 分别表达券商事实、生命周期目的和持仓影响。

这是服务启动、workspace-scoped MCP 安装、首次授权和验证的唯一权威流程。根 README 和插件 README 中的摘要均以本文为准。

## 1. 先选择入口

有两种入口：

### 源码入口：安装服务并安装 MCP

```bash
git clone https://github.com/cluba8/Investrace.git
cd Investrace
```

后续命令中：

- `<repo-root>` 是当前 Investrace 源码根目录；
- 插件根目录是 `<repo-root>/plugins/investrace`。

### 发行包入口：只安装 MCP

如果本机已有可访问的 Investrace 服务，可以使用项目维护者提供的版本化插件包：

```bash
tar -xzf investrace-mcp-plugin-<version>.tar.gz
cd investrace
```

此时当前目录就是插件根目录。插件包不包含 Investrace 服务；服务必须另行运行。

## 2. 前置条件

- Node.js 22 或更高版本，并包含 npm。
- 使用推荐的 MarketCow 行情服务时需要 Python 3.11 或更高版本及网络访问；纯手工数据模式不需要 Python。
- 一个已经存在、当前用户可写的 Codex workspace 绝对路径。
- Codex 必须信任该 workspace，才会加载其中的 `.codex/config.toml`。首次从该目录启动 Codex 时接受信任提示；受管环境请让管理员确认项目配置策略。
- Investrace 与 Codex 运行在同一台电脑时，推荐保持默认 loopback 地址，不要把无登录服务暴露到公网。

检查版本和目标 workspace：

```bash
node --version
npm --version
test -d /absolute/path/to/codex/workspace
test -w /absolute/path/to/codex/workspace
```

## 3. 安装服务依赖并创建配置

以下命令只适用于源码入口，并从 `<repo-root>` 运行。

推荐安装（包含 MarketCow）：

```bash
./scripts/install.sh
```

只使用手工数据：

```bash
./scripts/install.sh --without-marketcow
```

安装脚本会检查 Node/Python、执行 `npm ci`、创建或保留 `.env.local`，并配置所选行情模式。手工安装等价于：

```bash
npm ci
cp .env.example .env.local
```

生产配置使用 `.env.local`；开发环境的可选覆盖放在 `.env.development.local`，可参考 `.env.development.example`。不要把生产数据库路径写入开发配置。

## 4. 启动并验证 Investrace 服务

开发与生产是两套隔离环境：

| 环境 | Web | API | SQLite | MCP 安装参数 |
| --- | --- | --- | --- | --- |
| 开发 | `http://127.0.0.1:4175` | `http://127.0.0.1:8799` | `data-development/investrace.sqlite` | `--service-url http://127.0.0.1:8799` |
| 生产 | `http://127.0.0.1:4174` | `http://127.0.0.1:8798` | `data/investrace.sqlite`（或 `.env.local` 指定路径） | 可省略，默认 `http://127.0.0.1:8798` |

### 开发模式

如果安装了 MarketCow，先在一个终端运行：

```bash
./scripts/marketcow.sh start
```

再在另一个终端运行：

```bash
npm run dev
```

验证 API：

```bash
curl --fail http://127.0.0.1:8799/api/health
```

预期返回包含 `"status":"ok"` 的 JSON。浏览器入口是 <http://127.0.0.1:4175>。

### 生产模式

```bash
npm run build
npm start
```

只启动生产 API 可使用 `npm run start:api`。验证：

```bash
curl --fail http://127.0.0.1:8798/api/health
```

预期返回包含 `"status":"ok"` 的 JSON。浏览器入口是 <http://127.0.0.1:4174>。

## 5. 选择目标 Codex workspace

设定一个绝对路径，且不要把 Investrace 源码目录误当成所有 Agent 共用的全局安装位置：

```bash
export INVESTRACE_WORKSPACE=/absolute/path/to/codex/workspace
test -d "$INVESTRACE_WORKSPACE"
test -w "$INVESTRACE_WORKSPACE"
```

安装器只会管理该 workspace 中的：

- `.codex/plugins/investrace`
- `.agents/skills/investrace`
- `.codex/config.toml` 内带明确起止标记的 Investrace MCP 区块

它不会写入用户级或共享 Codex Skill/MCP 目录，因此只对以该受信任 workspace 为项目根的新会话生效。

## 6. 安装 MCP 插件

### 从源码根目录运行

连接生产服务（默认 8798）：

```bash
node plugins/investrace/scripts/install-workspace.mjs \
  --workspace "$INVESTRACE_WORKSPACE"
```

连接开发服务（8799）：

```bash
node plugins/investrace/scripts/install-workspace.mjs \
  --workspace "$INVESTRACE_WORKSPACE" \
  --service-url http://127.0.0.1:8799
```

### 从已解压的插件根目录运行

连接生产服务：

```bash
node scripts/install-workspace.mjs \
  --workspace "$INVESTRACE_WORKSPACE"
```

连接开发服务：

```bash
node scripts/install-workspace.mjs \
  --workspace "$INVESTRACE_WORKSPACE" \
  --service-url http://127.0.0.1:8799
```

`--service-url` 会把 `INVESTRACE_URL` 写入该 workspace 的 `[mcp_servers.investrace.env]`，与 Codex stdio MCP 宿主配置兼容，不依赖启动 Codex 时的临时 shell 环境。成功结果会显示版本、安装落点、服务地址和 `scope: "project-only"`。

升级时先获得并解压新版本发行包，然后从新版本插件根目录重新运行相同安装命令。安装器会原子替换自己管理的 workspace 插件和 Skill，并更新带标记的 MCP 区块；不会扩展到其他 workspace。升级完成后同样需要新开会话。

## 7. 新开会话并完成首次授权

已打开的 Codex 会话不会热加载新 MCP。安装后关闭旧会话或在 `"$INVESTRACE_WORKSPACE"` 中新开一个 Codex 会话。

在新会话中要求：

```text
调用 investrace_context，读取我的 Investrace context，并报告 quoteFreshness.status。
```

第一次调用会打开本机 Investrace “Agent 访问”页面。核对访问请求后批准一次服务访问；不要手工创建、复制或粘贴 Token。凭据优先进入 macOS Keychain，其他环境使用权限受限的凭据文件。

授权成功后，`investrace_context` 应返回：

- `ok: true`；
- `quoteFreshness.status` 为 `fresh`，或空仓时为 `not_applicable`；
- 当前 portfolio、investment cases、reviews 和 recent decisions。
- `disciplines` 中最多 12 条有效纪律的紧凑摘要；完整规则、理由、来源和版本历史通过 `investrace_disciplines` 按场景或工具类型查询。

若状态不是 `fresh`/`not_applicable`，MCP 会返回机器可读的 `quote_freshness_required` 错误。不要把保存价格描述为当前行情。

读取 context 不授权任何写操作。决策、提醒、成交、入金和案例生命周期操作仍分别需要工具批准、精确确认字段和幂等键。

纪律也遵守相同边界：验证和筛选是只读操作；保存版本、激活、废止/替代、关联来源及记录遵守/违反/不适用，各自需要明确确认和新幂等键。升级服务后迁移只新增纪律表，不会把现有 case review lessons 自动转换成真实纪律。

## 8. 常见故障

### `investrace_unreachable`

先运行对应环境的健康检查。确认 MCP 安装时的 `--service-url` 与实际 API 端口一致：开发是 8799，生产是 8798。修正后重新运行安装命令并新开会话。

### 新会话中没有 `investrace_*` 工具

确认会话项目根是目标 workspace、workspace 已受信任、`.codex/config.toml` 存在，并确认使用的是安装后的新会话而非旧会话。

### 首次授权页面未打开

从错误信息中的本机 URL 手工打开页面；确认 Web 与 API 属于同一环境。不要使用 `INVESTRACE_TOKEN` 绕过交互式授权。

### `quote_freshness_required`

检查 MarketCow/行情 Provider 是否运行及网络是否可用，然后重新调用 `investrace_context`。错误明细中的每个 item 会说明过期或不可用原因。

### 已有未托管的 `[mcp_servers.investrace]`

为避免破坏用户配置，安装器会拒绝覆盖不带 Investrace 管理标记的同名 MCP section。不要直接删除该配置：

1. 备份目标 workspace 的 `.codex/config.toml`；
2. 检查现有 section 的 command、args、env 和用途；
3. 如果它是需要保留的独立服务，停止安装并请 workspace 所有者决定命名/迁移方案；
4. 如果确认它是旧 Investrace 配置，由 workspace 所有者先安全迁移或移除重复 section，再重新运行安装器。

安装器创建的带标记区块可由后续安装安全升级。

## 9. 卸载

从安装后的插件路径运行，确保即使源码或发行包已删除仍可卸载：

```bash
node "$INVESTRACE_WORKSPACE/.codex/plugins/investrace/scripts/install-workspace.mjs" \
  --workspace "$INVESTRACE_WORKSPACE" \
  --uninstall
```

卸载只移除安装的插件、workspace Skill 和带标记的项目 MCP 区块；不会删除凭据、投资数据或停止 Investrace 服务。卸载后新开会话使工具集合刷新。
