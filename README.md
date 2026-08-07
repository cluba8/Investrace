<p align="center">
  <img src="./app/icon.svg" width="88" height="88" alt="投轨图标">
</p>

<h1 align="center">Investrace · 投轨</h1>

<p align="center"><strong>记录判断，连接执行，诚实复盘。</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="Apache-2.0 License" src="https://img.shields.io/badge/license-Apache--2.0-5c6f52?style=flat-square"></a>
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22%2B-43853d?style=flat-square&logo=nodedotjs&logoColor=white">
  <img alt="Local first" src="https://img.shields.io/badge/data-local--first-a8c44a?style=flat-square">
</p>

<p align="center">
  <a href="#-核心能力">核心能力</a> ·
  <a href="#-三分钟启动">快速开始</a> ·
  <a href="#-第一次使用">使用流程</a> ·
  <a href="#-可插拔数据-provider">数据 Provider</a> ·
  <a href="#-codex-与其他-agent">Agent Skill</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>
投轨最核心的能力就是让你能在每一次交易之前，都能完整记录自己的思考过程。通过让你回答问题的形式，让你尽量思考全面并充分地考虑到各方面的信息。此外，投轨能在成交真正发生之前，就协助你制定好止损/止盈的规则，同时通过简单的规则监控，在规则到达时发出通知，以协助你能够更严格的遵守交易纪律. 投轨强制一旦交易成立，则决策内容不可更改，并同时保存交易发生时的持仓快照。这能够使你在复盘时有更充分的历史信息。而投轨提供的skill也能将自身能力完全嵌入到Agent的工作流程中，让你在与Agent讨论交易策略之后，可以直接让它记录到投轨中。反过来也能让Agent通过投轨获取到你完整的持仓信息或者其他角色信息，协助你的决策过程。

#### 投轨非常重视隐私安全,agent参与读取数据需要你的授权.且整个服务完全运行在本地，不会上传任何数据到云端。

## ✨ 核心能力

| | 能力 | 解决的问题 |
| --- | --- | --- |
| 🧩 | **投资案例与决策链** | 把同一标的、同一上下文中的买入、加仓、减仓、持有和退出组织在一起 |
| 🔒 | **不可变决策快照** | 固化决策时保存完整持仓语境和内容指纹，防止事后改写判断 |
| 📊 | **实时风险暴露与持仓快照** | 接入实时盘面数据计算组合风险暴露，并为每次正式决策保存当时的完整持仓快照 |
| 🏦 | **独立总资产管理** | 分账户维护券商、银行、支付宝、微信和理财资产；手工余额保留更新时间与历史，总资产配置图与投资组合配置图分离 |
| 🔄 | **成交与组合联动** | 补录成交后更新持仓、成本和券商现金，并生成新的组合快照 |
| 🔔 | **行动与提醒** | 支持收盘价规则和一次性定时邮件提醒，但绝不自动执行交易 |
| 🛡️ | **投资纪律与经验库** | 把跨案例规则独立版本化，追溯来源，并记录后续决策中的遵守、违反或不适用 |
| 🤖 | **Agent API 与 Skill** | 在与agent讨论决策后让 Agent 直接记录决策、成交和提醒 |

> [!IMPORTANT]
> 当前版本通过源码运行，尚未提供桌面安装包。默认 `local` 模式面向本地单用户且没有网站登录；`gateway` 模式只能作为 LLMAY Portal 后方的受保护资源服务运行。两种模式都不应把 Fastify API 直接暴露到公网。

## 部分界面展示

<p align="center">
  <img src="./public/screenshots/new-decision-trade-action.png" width="760" alt="投轨新建决策的交易动作页面">
</p>

<p align="center"><sub>从交易动作开始，按步骤完整记录一项投资判断</sub></p>

<p align="center">
  <img src="./public/screenshots/decision-risk-discipline.png" width="760" alt="投轨新建决策的风险纪律页面">
</p>

<p align="center"><sub>在成交前明确风险证伪条件、退出纪律和执行计划</sub></p>

## 🚀 三分钟启动

如果目标是从零完成服务启动、MCP 安装、首次授权和验证，请直接按唯一的权威流程执行：[新用户端到端安装指南](plugins/investrace/GETTING_STARTED.md)。

### 环境要求

- Node.js 22 或更高版本
- npm
- Python 3.11 或更高版本（默认安装 MarketCow 时需要）
- 当前主要在 macOS 开发，并通过 Ubuntu CI 验证；券商截图 OCR 仅支持 macOS

进入源码目录后执行一键安装脚本：

```bash
./scripts/install.sh
```

脚本会安装投轨的 Node.js 依赖、创建 `.env.local`，并默认安装和配置配套的 [MarketCow](https://github.com/soapjk/MarketCow) 数据服务。只要 Python 版本满足要求，脚本就会在当前用户的数据目录中创建隔离环境并通过 `pip` 安装 MarketCow，同时尝试在 `~/.local/bin` 创建 `marketcow` 命令；不要求用户安装 uv，也不会修改系统 Python。安装完成后分别启动：

```bash
# 终端 1
./scripts/marketcow.sh start

# 终端 2
npm run dev
```

如果只想使用手工数据或接入其他 Provider，可以跳过 MarketCow：

```bash
./scripts/install.sh --without-marketcow
```

不使用 Bash 的环境也可以手工安装投轨：

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Windows PowerShell 中使用 `Copy-Item .env.example .env.local` 代替 `cp`。Windows 目前尚未进入正式测试矩阵，欢迎反馈兼容性问题。

然后打开：

- 开发 Web：<http://127.0.0.1:4175>
- 开发 API：<http://127.0.0.1:8799>

开发模式首次启动会自动创建与生产隔离的 SQLite 数据库：

```text
data-development/investrace.sqlite
```

生产模式使用 4174/8798 和 `data/investrace.sqlite`；完整启动命令与旧数据库兼容规则见[新用户端到端安装指南](plugins/investrace/GETTING_STARTED.md)。

## 🧭 第一次使用

```mermaid
flowchart LR
    A[录入当前持仓] --> B[写下投资决策]
    B --> C[固化判断与快照]
    C --> D[交易后补录成交]
    D --> E[回到案例持续复盘]
```

### 1. 建立当前持仓

进入“持仓”，添加券商账户，填写现金、证券代码、数量、成本价和最新价，然后保存快照。多个券商持有同一标的时，总览会自动合并计算。

### 2. 写下第一项决策

进入“决策”并新建记录，选择买入、加仓、减仓、卖出或持有。系统会根据动作只询问适用的问题；如果判断包含技术分析，可以启用对应模块。

### 3. 固化决策

确认内容完整后固化决策。投轨会保存当时的完整组合快照和 SHA-256 内容指纹。固化后的原始判断不能修改，但可以继续追加成交、证据和复盘。

### 4. 交易后补录成交

从具体决策中记录实际券商、买卖方向、成交时间、价格、数量、工具类型、合约乘数和费用。同一 Decision 可挂多次建仓、部分/全部平仓、回补、套保、调整和展期成交；券商 `side`、生命周期角色和服务端派生的持仓影响分别保存。期权数量表示张数，本金按 `价格 × 张数 × 合约乘数` 计算；系统会更新对应账户的持仓、加权成本和现金，并保留前后两个组合快照。更正非最新成交时，系统不会覆盖原成交或旧快照，而是要求当前快照头、追加 correction/replay 审计记录，并原子重放可确定的后续成交；遇到过期并发头或未知后续依赖会整体拒绝。

### 5. 回到案例中复盘

同一上下文中的后续决策会进入同一个投资案例。案例页按时间展示完整决策链，可以回看判断如何加强、减弱、失效或最终退出。

### 6. 管理银行、支付与理财账户

“资产管理”与“投资组合”使用两个独立口径：

- 投资组合只管理券商现金和证券持仓，继续使用行情刷新、成交、股息与决策快照；
- 资产管理按稳定账户分别维护券商、银行、支付宝/微信、理财及其他资金账户；
- 银行余额和理财估值由用户手工追加，每条记录保留数据日期和录入时间，不伪装成实时行情；
- 总资产配置饼图按账户类型或具体账户展示，和证券投资组合配置图互不混用；
- 多币种缺少汇率或手工数据过期时，会返回明确的问题明细，不静默形成错误总额。

手工账户详情支持本机 CSV 草稿导入。推荐表头为 `名称,金额,币种,日期,类型,备注`；文件先在本机预览，只有用户确认后才追加资产与估值历史。

### 7. 把复盘经验提升为投资纪律

“投资纪律”是跨案例复用的规则；案例复盘里的 `lessons` 仍是当次复盘的原始经验。进入“投资纪律”创建草稿，关联来源案例、决策或复盘，经独立确认后激活。后续决策和复盘可记录 `compliant`、`violated` 或 `not_applicable`。

纪律不会被硬删除。修改会创建新版本，废止与替代关系、验证次数和最近验证时间都会保留。系统或 Agent 的建议不会未经确认自动升级为有效纪律。

## 🔐 数据与隐私

- 业务数据默认只保存在本机 SQLite 文件中。
- 券商截图 OCR 在本机执行，识别完成后删除临时图片。
- Agent 访问凭证优先保存在 macOS 钥匙串；服务端只保存 Token 哈希。
- SMTP 密码只从运行环境读取，不写入数据库。
- “导出全部数据”会生成包含私人投资信息的文件，请妥善保管。

建议通过页面的导出功能定期备份。直接复制 SQLite 数据库前应先停止服务，避免遗漏尚未合并的 WAL 数据。

详细部署边界和漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 🧰 可选能力

### 📈 可插拔数据 Provider

> [!TIP]
> 一键安装脚本会默认安装开源项目 [MarketCow](https://github.com/soapjk/MarketCow)。它为投轨提供证券搜索、实时行情、汇率和正式收盘历史数据，从而启用实时风险暴露计算、自动估值及价格提醒。

如果采用手工安装流程，可以单独安装并启动 MarketCow：

```bash
uv tool install git+https://github.com/soapjk/MarketCow.git
marketcow start
```

MarketCow 默认仅监听 `127.0.0.1:8790`，详细安装、升级、数据同步和 API 说明见 [MarketCow README](https://github.com/soapjk/MarketCow#readme)。一键安装脚本会自动把 `.env.local` 配置为该地址，无需再次手工修改。

投轨核心仍不强制依赖任何外部行情服务。使用 `--without-marketcow` 或手工安装流程时，保持以下配置即可独立使用手工持仓、决策、成交、复盘和定时提醒：

```dotenv
MARKET_DATA_PROVIDER=disabled
```

需要自动数据时，可以连接配套服务或任意兼容 [Market Data Provider Protocol](openapi/market-data-provider.yaml) 的 HTTP Provider。

#### 安装后的接入步骤

1. 启动 [MarketCow](https://github.com/soapjk/MarketCow) 或其他兼容的数据 Provider，并从启动日志确认它实际监听的 IP 和端口。下面以 MarketCow 默认地址 `127.0.0.1:8790` 为例。
2. 先直接检查数据服务是否可访问：

   ```bash
   curl http://127.0.0.1:8790/v1/health
   ```

   如果这一步失败，应先检查 MarketCow 进程、监听地址和防火墙，而不是重启投轨。其他 Provider 可以按照自身文档检查健康状态或直接访问协议规定的 `GET /v1/capabilities`。
3. 在投轨的 `.env.local` 中填写数据服务的完整基础地址：

   ```dotenv
   MARKET_DATA_PROVIDER=http
   MARKET_DATA_URL=http://127.0.0.1:8790
   # Provider 要求 Bearer Token 时填写；否则留空
   MARKET_DATA_TOKEN=
   MARKET_DATA_TIMEOUT_MS=8000
   ```

4. 重启投轨，使 `.env.local` 生效。
5. 通过投轨 API 检查最终接入状态：

   ```bash
   curl http://127.0.0.1:8798/api/market/capabilities
   ```

   确认返回值中的 `configured` 和 `available` 为 `true`，并检查所需能力是否已经启用。组合页右下角也会显示数据 Provider 的状态。

`MARKET_DATA_URL` 必须是投轨 API 进程能够访问的地址，而不一定是浏览器能够访问的地址：

| 部署方式 | `MARKET_DATA_URL` 示例 | 注意事项 |
| --- | --- | --- |
| 两个服务运行在同一台电脑 | `http://127.0.0.1:8790` | 推荐的本地自用方式 |
| 数据服务运行在局域网另一台设备 | `http://192.168.1.50:8790` | 数据服务需监听局域网地址，并只在可信网络开放端口 |
| Docker Compose | `http://market-data:8790` | 使用 Compose 服务名，不要在投轨容器内写 `127.0.0.1` |
| 容器访问宿主机 | `http://host.docker.internal:8790` | macOS/Windows 可用；Linux 需要配置宿主机网关 |

不要把投轨 Web 端口 `4174` 或投轨 API 端口 `8798` 填成数据服务地址。为兼容已有安装，如果只设置了 `MARKET_DATA_URL` 而没有设置 `MARKET_DATA_PROVIDER`，投轨仍会自动使用 HTTP Provider。

Provider 通过能力声明按需接入，不必一次实现全部接口：

| capability | 用途 | 对应端点 |
| --- | --- | --- |
| `search` | 证券搜索 | `GET /v1/instruments/search` |
| `quotes` | 最新价与涨跌幅 | `GET /v1/quotes/{symbol}` |
| `history` | 正式收盘价提醒 | `GET /v1/quotes/{symbol}/history` |
| `fx` | CNY、HKD、USD 组合换算 | `GET /v1/fx` |
| `fundamentals` | 可选的批量证券目录 | `GET /v1/fundamentals` |

`GET /v1/capabilities` 是唯一始终必需的端点；只要声明某项能力为 `true`，才需要实现对应端点。组合页每 30 秒检查启用了自动行情的标的。每个券商持仓都可以切换为“手动更改价格”；开启后，该持仓不会进入网页或 Agent 的自动行情刷新，保存价格后也不会被同代码的市场行情覆盖。自动行情关闭、临时离线或无法可靠匹配市场时，投轨会保留已保存的现价，不会使用其他市场的同号证券价格。跨币种汇总需要 `fx`，同币种持仓则不依赖汇率服务。

#### 把其他供应商接入投轨

推荐在供应商 API 与投轨之间运行一个小型适配服务，而不是把供应商特有字段、SDK 和密钥写入投轨。适配器负责证券代码映射、字段归一化、限流、缓存和供应商认证，对投轨只暴露上述稳定协议。

也可以让 Agent 完成适配。把供应商官方 API 文档和认证方式交给 Agent，并使用类似指令：

```text
读取 openapi/market-data-provider.yaml，为 <供应商名称> 编写一个本地 HTTP 适配器。
只声明供应商确实支持的 capabilities；把时间转换为 ISO 8601 UTC，
把证券代码、币种和错误响应归一化，并补充协议一致性测试。
不要把供应商密钥写入源码或提交到 Git。
```

验收时至少检查：能力声明与实现一致、未知证券不会串市场、上游超时会快速失败、时间与汇率方向正确、日志不包含 Token。供应商的使用许可、再分发限制、调用费用和数据准确性由适配器使用者自行确认。

### ✉️ 邮件提醒

投轨不绑定特定邮件厂商，只要服务支持标准 SMTP 即可。推荐在前端打开 **待行动 → 监控计划 → 邮件服务配置**，依次填写 SMTP 服务器、端口、发件人、用户名和密码（部分厂商称为“应用专用密码”），保存后立即生效，无需重启。随后在页面顶部填写通知接收邮箱并发送测试邮件。

邮件密码只写入运行投轨的电脑上的 `.env.local`，文件权限会限制为当前系统用户可读写；后端读取接口不会返回密码明文。再次编辑时密码留空会保留原值。出于安全考虑，SMTP 配置只能从运行服务的本机写入。

也可以跳过图形界面，直接在项目根目录的 `.env.local` 中配置：

```dotenv
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_FROM=journal@example.com
SMTP_USER=journal@example.com
SMTP_PASS=replace-with-app-password
```

使用 465 端口的直连 TLS 服务时设置 `SMTP_SECURE=true`；587 端口通常使用 `SMTP_SECURE=false`，由连接升级为 TLS。手动修改 `.env.local` 后需要重启服务。未配置 SMTP 时仍可保存规则，但触发时不会发送邮件。

当前支持：

- `close_below`：正式收盘价低于阈值后发送一次邮件。
- `scheduled_once`：按指定时区展示、以 UTC 存储，到期后只发送一次；服务恢复后会补发错过的提醒。

### 📷 券商截图 OCR

在持仓页上传券商截图后，系统会识别证券代码、数量和成本价，并要求用户预览确认后才能写入。

- 支持 PNG、JPEG、HEIC、HEIF 和 AVIF，单张不超过 15 MB。
- 当前使用 macOS Vision，只在 macOS 后端可用。
- 图片不会发送到外部 OCR 服务。

### 🤖 Codex 与其他 Agent

仓库包含可安装、版本化的 [`Investrace MCP 插件`](plugins/investrace/README.md)。安装后的 Agent 通过原生 `investrace_*` 工具工作，不依赖本源码仓库的位置或调用者当前目录：

```text
使用 Investrace 记录我们刚才讨论的投资决策。
把这笔已经成交的交易补录到对应决策。
明天下午三点提醒我复核这项计划。
查询适用于隔夜利好和期权入场的有效纪律。
```

安装、开发服务 8799 覆盖、项目级安装范围、新会话加载、首次浏览器授权、`quoteFreshness` 验证、配置冲突处理和卸载均集中在[新用户端到端安装指南](plugins/investrace/GETTING_STARTED.md)。写操作仍由服务端强制逐操作确认、精确确认字段和幂等键；MCP 工具注解不会降低授权要求。

插件内 `plugins/investrace/scripts/investrace-client.mjs` 仅作为开发诊断后备，不是消费者的日常入口。

纪律的查询、验证、版本、状态、来源与合规写入同样使用独立确认和幂等审计；`investrace_context` 只返回紧凑的有效纪律摘要，完整内容应按场景或工具类型查询。完整契约见 [Agent API OpenAPI](openapi/agent-api.yaml)。新的客户端变量使用 `INVESTRACE_*` 前缀，旧的 `INVESTMENT_JOURNAL_*` 名称仍作为兼容别名。

## 🏗️ 生产运行

构建并启动：

```bash
npm run build
npm start
```

生产模式默认同样只监听 `127.0.0.1`。如需只启动 API：

```bash
npm run start:api
```

`local` 模式只允许监听 `127.0.0.1`、`::1` 或 `localhost`。需要从其他设备或网络访问时，必须使用下述 `gateway` 模式并由 LLMAY Portal 承担登录、TLS 和入口保护；服务会拒绝以 local 模式监听 `0.0.0.0` 或局域网地址。

所有配置项及默认值见 [`.env.example`](.env.example)。

### 接入 LLMAY Portal

Gateway 构建使用 `/tools/investrace` 公共子路径，并把每个 Portal Subject 路由到独立 SQLite：

```bash
npm run build:gateway
AUTH_MODE=gateway \
OAUTH_ISSUER=https://portal.example.com \
OAUTH_AUDIENCE=https://portal.example.com/resources/investrace \
OAUTH_JWKS_URL=https://portal.example.com/api/auth/better/jwks \
INVESTRACE_PUBLIC_ORIGIN=https://portal.example.com \
npm run start:gateway
```

Gateway 模式还会使用 `data/control/investrace-control.sqlite` 和 `data/users/<databaseId>/investrace.sqlite`；路径及连接上限可通过 `.env.example` 中的 `INVESTRACE_*` 变量调整。`GET /healthz` 保持无认证，其他 Web API 按读、写、导出和管理操作分别要求 `investrace:use`、`investrace:write`、`investrace:export` 或 `investrace:admin`。

迁移历史本地数据前，必须从 Portal 管理界面取得稳定 `sub`，先运行只读预览：

```bash
npm run identity:migrate-local-owner -- --to-sub <portal-subject-id>
```

确认计数、完整性和目标 Subject 后，停掉所有写入，再显式增加 `--apply`。工具不会改写源 SQLite；它会发布新的用户库、默认撤销旧 Agent Token，并在控制库旁保存不含投资正文和 Token Hash 的审计 Artifact。若目标 Subject 已存在映射，工具会拒绝合并。生产 Portal 注册、OAuth 同步、真实数据迁移、服务重启及部署不由构建命令自动执行。

版本升级后，普通 Gateway 请求不会自动修改既有用户库 schema。先停止服务并预览，再显式执行离线升级；`--apply` 会在控制库旁逐库备份并记录迁移结果：

```bash
npm run db:migrate-users
npm run db:migrate-users -- --apply
```

完整设计、威胁边界和验收矩阵见 [LLMAY_AUTH_MIGRATION_PLAN.md](LLMAY_AUTH_MIGRATION_PLAN.md)。

### 开发版与正式版隔离

`npm run dev` 默认启动一套完全独立的开发环境，不会占用正式服务端口或连接正式数据库：

| 资源 | 开发版 | 正式版 |
| --- | --- | --- |
| Web | `127.0.0.1:4175` | `127.0.0.1:4174` |
| API | `127.0.0.1:8799` | `127.0.0.1:8798` |
| SQLite | `data-development/investrace.sqlite` | `data/investrace.sqlite`（或现有 `.env.local` 配置） |
| Next 构建目录 | `.next-development` | `.next-production` |
| 本地配置 | `.env.development.local` | `.env.local` |

开发版和正式版可以同时运行。开发启动命令会强制覆盖隔离所需的端口、数据库和构建目录；`.env.development.local` 只用于填写开发环境的可选 Provider 与凭据。API 还会在启动时拒绝开发模式连接已知正式数据库或占用正式 API 端口，避免配置失误污染正式数据。

可从 [`.env.development.example`](.env.development.example) 复制开发配置模板。不要把正式数据库路径写入开发配置。

### PWA 实时通知

通知页可以为当前设备开启标准 Web Push。Mac 浏览器可以直接授权；iPhone/iPad 需要先把网站添加到主屏幕，再从 Web App 内点击“开启本设备实时通知”。本地模式可在通知页生成 VAPID 密钥并安全写入 `.env.local`；云端部署应通过 `WEB_PUSH_VAPID_PUBLIC_KEY`、`WEB_PUSH_VAPID_PRIVATE_KEY` 和 `WEB_PUSH_VAPID_SUBJECT` 注入密钥。提醒触发时会同时尝试所有有效 Push 订阅和已启用邮件，并分别保留投递记录。

Service Worker 只展示用户可见通知，点击后打开关联决策或通知中心。VAPID 私钥不会返回给浏览器，也不存入 SQLite。

## 🛠️ 开发与验证

提交修改前运行：

```bash
npm run lint
npm test
npm run typecheck
npm run build
```

项目结构：

- `app/`：Next.js App Router、页面入口和应用外壳
- `src/`：主要客户端业务界面、图表和 API 客户端
- `server/`：Fastify API、通知任务、邮件和 OCR
- `server/market-data.ts`：可插拔数据 Provider 接口及内置 `disabled`、`http` 实现
- `packages/contracts/`：前后端共享 Zod 契约
- `packages/domain/`：组合计算、决策完整度和 Markdown 固化逻辑
- `db/schema.ts`：Drizzle 数据模型
- `drizzle/`：SQLite 数据库迁移
- `plugins/investrace/`：自包含 Agent Skill、MCP 插件、workspace 安装器、工具 schema 和安装文档
- `openapi/market-data-provider.yaml`：外部数据 Provider 的公开 HTTP 契约

贡献约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 🧠 为什么建立决策流程

结构化、事前化并可复核的流程，有证据表明能够降低部分投资认知偏差并提高决策一致性，尤其是在使用决策辅助和预先制定约束条件时；但它对长期真实收益的影响仍缺少稳定证据，并可能随市场环境变化。

因此，投轨首先用于减少可避免的决策错误，而不把流程本身视为能够保证超额收益的策略。相关研究参见 [Bhandari、Deaves 与 Hassanein（2008）](https://doi.org/10.1016/j.dss.2008.07.010)、[Ploner（2017）](https://doi.org/10.1017/S1930297500005660)以及 [Huang 与 Guenther（2024）](https://doi.org/10.3389/frbhe.2024.1345875)。

## ⚠️ 免责声明

本项目仅用于个人记录、研究和软件开发，不构成投资、财务、税务或法律建议，也不保证数据、行情、提醒或计算结果准确、完整或及时。任何交易决定及其结果均由使用者自行负责。

## 📄 许可证

本项目采用 [Apache License 2.0](LICENSE)。第三方依赖仍分别适用其各自许可证，清单见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
