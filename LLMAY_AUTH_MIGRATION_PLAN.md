# Investrace 接入 LLMAY 统一身份鉴权迁移方案

- 状态：Investrace 本地阶段 1–5 已实施，Portal 登记、真实 Subject 迁移与上线验收待执行
- 文档日期：2026-08-06
- Investrace 基线：`7f0d6c1df72f8029271094f9d59a27cfece243e7`
- LLMAY Portal 基线：`82f6643b666c24d22739da5c89b1ed9b8d031333`
- Option Engine 参考实现基线：`469560feff8b56e2a988e3067960b6a6187e3980`

## 1. 目的与范围

本方案将 Investrace 从“仅限本机、固定 `local-owner` 的单用户应用”改造成 LLMAY Portal 下的独立工具服务，使浏览器用户复用 Portal 的 Better Auth Session，并由 Portal 通过短期、Audience 绑定的 OAuth JWT 向 Investrace 传递身份和权限。

迁移后仍保留 Investrace 自有服务、独立部署和回滚能力。每个 Portal 用户使用一份独立 SQLite 业务数据库；另设一份最小控制数据库保存 Subject 到数据库实例的映射、Agent 配对凭据和迁移状态。Investrace 不读取 Portal Session Cookie，不复制 Portal 登录系统，也不把 OAuth Token 保存进任何数据库。

本方案同时保留现有 local-first 使用方式，但把它定义为受约束的 `local` 模式；任何非回环地址部署必须使用 `gateway` 模式。

当前代码已落实本文件中 Investrace 侧的本地改造，但不自动执行真实数据库迁移、生产重启、Portal 配置变更或发布；这些外部或生产动作仍需分别确认。

## 2. 上游规范

实施时以下文件是规范性输入：

- LLMAY `docs/tool-service-onboarding.md`：外部工具服务接入标准。
- LLMAY `docs/auth-compliance.md`：Resource Server 认证合规契约。
- LLMAY `docs/platform-architecture.md`：平台、网关和跨服务身份边界。
- Option Engine `src/auth.ts` 与 `test/auth.test.ts`：TypeScript/Jose 参考实现及拒绝矩阵。

若本文与 LLMAY 的正式认证合规契约冲突，以合规契约为准，并先更新本文再实施。

## 3. 当前状态与主要缺口

### 3.1 身份边界

- Web 和普通 `/api/*` 没有身份鉴权，安全边界是仅监听 `127.0.0.1`。
- Fastify 在启动时固定 `const owner = LOCAL_OWNER`，所有请求和后台任务共用 `local-owner`。
- Agent API 使用 Investrace 自有配对 Token；它与 Portal OAuth 是两套不同的授权平面。
- `AGENT_API_ALLOW_REMOTE` 只保护 Agent API，不能保护普通 Web API。

### 3.2 数据模型

大多数租户根表已经有 `user_id`，包括组合、资产账户、案例、决策、通知、股息、暴露、纪律和 Agent 审计表。这为迁移提供了纵深防御基础，但目前请求处理始终传入同一个固定 Owner。

若干子表没有 `user_id`，而是通过父记录归属用户，例如 `snapshot_positions`、`executions`、`reviews`、`manual_assets` 和 `discipline_assessments`。目标架构首先通过“一个请求只能打开当前 Subject 的数据库文件”建立物理租户边界，再继续用数据库内的 `user_id=sub` 和父子关系过滤作为纵深防御。

当前全量导出的部分子表先执行无条件 `.all()` 再在内存中过滤。独立数据库可以阻止读取其他用户文件，但该实现仍可能导出错误归属或孤立记录；迁移前必须改成数据库侧的 Owner/父子关系过滤，并为导出建立专门的完整性测试。

### 3.3 Web 路径与网关

- 前端默认请求根路径 `/api/*`。
- Next.js 当前只在根路径运行，并把 `/api/*` 重写到 Fastify `127.0.0.1:8798`。
- LLMAY 新工具入口要求 `/tools/investrace`；页面、静态资源、导航、导出链接和 API 请求都需要适配该前缀。
- Portal 清单只有一个上游地址，因此 Portal 应代理到 Next.js，由 Next.js 继续把 API 请求转发给 Fastify。必须用集成测试证明 `Authorization` 和 `x-llmay-request-id` 在 Next rewrite 后仍完整到达 Fastify。

### 3.4 后台任务与运行时配置

- 通知扫描、每日组合收盘和总资产快照目前只处理 `local-owner`。
- SMTP、LLM Provider 和 VAPID 是服务级运行配置，不是用户级配置。
- `/api/smtp-settings` 和 `/api/llm-settings` 会改写本机 `.env.local`。在 Gateway 模式中，仅靠“请求来自回环地址”不构成授权，因为所有 Portal 代理流量都可能来自回环地址。

## 4. 目标架构

```text
Browser
  │ Better Auth Session Cookie（只交给 Portal）
  ▼
LLMAY Portal /tools/investrace/*
  │ 丢弃浏览器身份头和 Cookie
  │ 签发 5 分钟以内、aud=investrace 的 OAuth JWT
  ▼
Investrace Next.js :4174
  │ 页面与静态资源
  │ /tools/investrace/api/* rewrite，保留 Authorization / request id
  ▼
Investrace Fastify :8798
  │ 校验 iss / aud / EdDSA / typ / exp / iat / sid / scope
  │ request.identity.subjectId → owner
  ▼
Database Manager
  │ subjectId → opaque databaseId
  │ 有上限的活跃连接缓存
  ▼
data/users/<databaseId>/investrace.sqlite
  （每用户独立文件，文件内继续校验 user_id=sub）
```

Agent 仍可从本机直接访问 `/api/agent/v1/*`，但其 Token 必须绑定到完成配对审批的 Portal 用户。Agent Token 不替代 Portal OAuth Token，Portal OAuth Scope 也不直接替代 Agent 的 `journal:*` Scope。

## 5. 建议冻结的接入合同

首次实现建议采用以下值；评审后再写入 Portal 清单：

```yaml
toolId: investrace
name: Investrace
owner: investrace
repository: investrace
deploymentMode: local-managed
publicPath: /tools/investrace
upstreamPath: /tools/investrace
healthPath: /healthz
upstreamUrlEnv: INVESTRACE_UPSTREAM_URL
audienceEnv: INVESTRACE_OAUTH_RESOURCE
audience: https://llmay.local/resources/investrace
scopePrefix: investrace
requiredScopes:
  - investrace:use
roles:
  viewer: [investrace:use]
  member: [investrace:use, investrace:write, investrace:export]
  admin: [investrace:use, investrace:write, investrace:export, investrace:admin]
defaultRole: null
allowedMethods: [GET, POST, PUT, PATCH, DELETE]
methodScopes:
  POST: [investrace:write]
  PUT: [investrace:write]
  PATCH: [investrace:write]
  DELETE: [investrace:write]
requestTimeoutMs: 120000
maxRequestBytes: 20971520
dataClassification: restricted
```

`defaultRole: null` 是刻意选择：投资组合、交易决策和资产信息不应默认开放给所有 Portal 用户。

Portal 的方法级 Scope 只是第一层粗粒度限制。Investrace 服务仍必须执行路径级授权：

| 操作类型 | 服务端最低 Scope |
| --- | --- |
| 查看组合、案例、行情、通知状态 | `investrace:use` |
| 创建或修改组合、决策、成交、纪律、提醒 | `investrace:write` |
| 导出全部数据或单项正式记录 | `investrace:export` |
| 修改/测试 SMTP、LLM、VAPID 等服务级配置 | `investrace:admin` |

由于 Portal 的 `methodScopes` 会让所有 POST 至少需要 `investrace:write`，纯读取但使用 POST 的接口应尽量改为 GET；不能改动的接口由服务端继续执行更精确的 Scope 判断。

## 6. 身份与授权改造

### 6.1 明确运行模式

新增以下配置：

```dotenv
AUTH_MODE=local
LOCAL_USER_ID=local-owner

# AUTH_MODE=gateway 时必填
OAUTH_ISSUER=
OAUTH_AUDIENCE=
OAUTH_JWKS_URL=
INVESTRACE_PUBLIC_ORIGIN=
INVESTRACE_BASE_PATH=/tools/investrace
```

规则：

- `local`：保留当前单用户体验，但 Web 和 API 必须只监听回环地址；`LOCAL_USER_ID` 默认为 `local-owner`。
- `gateway`：所有普通业务 API 都要求 LLMAY 用户 Token；配置不完整时启动失败。
- 生产环境中，`gateway` 可监听 LLMAY 内部可达地址；`local` 若绑定非回环地址则启动失败。
- 测试不依赖隐式开发身份，使用注入的 Identity Provider 或固定本地 JWKS。

### 6.2 Resource Server 中间件

参考 Option Engine 使用 `jose` 实现独立模块，例如 `server/auth.ts`：

- 固定配置 `issuer`、`audience` 和 JWKS URL，不能从 Token 推断。
- 只允许 `alg=EdDSA`、`typ=at+jwt`。
- 要求 `sub`、`aud`、`scope`、`iat`、`exp`、`jti`、`client_id` 和用户接口的 `sid`。
- 当前签发时长为 300 秒，拒绝超过 600 秒的 Token；最多允许 30 秒时钟偏差。
- JWKS 正常缓存，未知 `kid` 只允许受控刷新。
- 认证失败返回 401，权限不足返回 403，并设置 `Cache-Control: no-store`。
- 日志不得记录完整 Token、Cookie、OTP、Client Secret 或私钥。

Fastify 为每个请求建立不可变身份上下文：

```ts
type RequestIdentity = {
  ownerId: string;
  subjectType: "local" | "user" | "agent";
  clientId: string;
  sessionId: string | null;
  scopes: readonly string[];
  requestId: string;
};
```

普通 Web API 的 `ownerId` 只能来自已验证 JWT 的 `sub`；local 模式来自启动配置；Agent API 来自服务端找到的已配对 Token 记录。不得接受浏览器传入的 `user_id`、用户角色或内部身份 Header。

### 6.3 移除进程级固定 Owner

删除 `buildApp()` 内的请求共享 `const owner = LOCAL_OWNER`。路由处理函数、领域服务和数据库查询改为显式接收 `request.identity.ownerId`。

建议新增统一守卫：

- `requireIdentity(request)`
- `requireScope(request, scope)`
- `requireUserIdentity(request)`
- `ownerFromRequest(request)`

找不到归属自己的资源统一返回 404，避免通过 403 泄露其他用户对象是否存在。

## 7. 数据隔离改造

### 7.1 物理布局

采用一份控制数据库和每用户一份业务数据库：

```text
data/
  control/investrace-control.sqlite
  users/
    <opaque-database-id>/investrace.sqlite
```

`opaque-database-id` 使用服务端生成的 UUID，不直接使用、截断或编码 `sub`，从根源上避免路径穿越、Subject 泄露和重命名问题。目录和文件权限必须限制为当前服务账户可读写。

控制数据库只保存路由和认证所需的最小元数据：

```text
service_users
  subject_id TEXT PRIMARY KEY
  database_id TEXT UNIQUE NOT NULL
  status TEXT NOT NULL
  created_at TEXT NOT NULL
  last_seen_at TEXT NOT NULL

agent_pairing_sessions
  ...
  approved_by_subject_id TEXT NULL

agent_access_tokens
  token_hash TEXT UNIQUE NOT NULL
  subject_id TEXT NOT NULL
  ...

database_migration_runs
  database_id TEXT NOT NULL
  target_version TEXT NOT NULL
  status TEXT NOT NULL
  ...
```

控制数据库不是 Portal 用户目录的副本，不保存邮箱、姓名、密码、投资数据或 Portal 角色。首次验证合法且包含 `investrace:use` 的用户 Token 后，以唯一约束和 `provisioning → active` 状态机幂等创建 `service_users` 映射及最新版空业务数据库。文件系统创建与控制数据库提交不能组成同一个事务，因此启动恢复流程必须能识别并清理未发布的孤立目录，或继续完成仍处于 `provisioning` 的记录。

### 7.2 Database Manager 与连接上限

新增 `DatabaseManager`，请求必须先完成身份验证，再通过 `subjectId` 获取对应业务数据库。禁止客户端传入数据库路径或 `databaseId`。

建议初始配置：

```dotenv
INVESTRACE_CONTROL_DATABASE_PATH=data/control/investrace-control.sqlite
INVESTRACE_USER_DATABASE_ROOT=data/users
INVESTRACE_MAX_OPEN_USER_DATABASES=32
INVESTRACE_USER_DATABASE_IDLE_MS=300000
INVESTRACE_BACKGROUND_DB_CONCURRENCY=2
```

连接管理要求：

- 不得每个请求重新打开数据库；按 `databaseId` 缓存活跃连接。
- 缓存采用有上限的 LRU，并使用引用计数，不能关闭仍被请求或事务使用的连接。
- 空闲达到阈值后关闭连接；进程退出时有序关闭全部连接。
- 每个业务数据库启用 WAL、`foreign_keys=ON` 和合理的 busy timeout。
- 达到连接上限且没有可淘汰连接时应排队或返回明确的暂时不可用错误，不能突破上限直到耗尽文件描述符。
- `better-sqlite3` 的查询仍在 Node.js 线程同步执行；OCR、批量导出和重计算不能因为分库而留在请求主线程执行重活。

每用户分库减少了用户之间的 SQLite 写锁竞争，但不等于无限并发。首版容量验收至少覆盖 500 个已配置用户、50 个并发活跃用户和连接频繁淘汰场景，证明连接数有界、没有 `EMFILE`、没有跨库复用、事件循环延迟和核心 API 延迟没有不可接受退化。若未来进入数百高并发写用户或需要跨用户分析，应重新评估 PostgreSQL + RLS，而不是继续无限扩大 SQLite 连接缓存。

### 7.3 数据库内纵深防御

物理分库是主要租户边界，但数据库内部仍使用稳定 Portal `sub` 作为 `user_id`：

- 所有含 `user_id` 的根表查询继续带 Owner 条件。
- 子表从已限定 Owner 的父 ID 集合或带父表 JOIN 的查询进入。
- 更新、删除在同一 SQL 条件中包含租户约束，不能先按裸 ID 查询再无条件写入。
- 打开数据库后校验该文件登记的 Subject 与请求 Subject 一致；发现混合 Subject 时立即隔离该数据库并拒绝业务请求。
- Export、Bootstrap、案例合并、成交重放和纪律证据仍要做 Owner/关系过滤，避免导出孤立或错误归属数据。

建议把直接 Drizzle 查询收敛到绑定 `{db, ownerId}` 的 Repository。即使某个查询遗漏 Owner 条件，它也只能触及当前用户的物理数据库；内部 `user_id` 校验提供第二道防线。

`fx_rate_cache` 等不含用户数据的市场缓存不应复制进每个用户数据库，可保留为进程内有界缓存或单独的 operational cache；不得与控制数据库中的认证记录混成无边界的通用数据仓库。

### 7.4 数据库迁移与后台任务

- 新用户数据库从当前最新 schema 模板创建。
- 版本发布时先用只读预览列出所有目标数据库，再以有界并发逐库备份、迁移和验证；不能在一次大事务中同时修改多个文件。
- 已存在数据库不得在普通请求中静默执行不可逆迁移。若允许首次访问补迁移，只能用于明确标记为向后兼容的迁移，并使用每库锁和状态表防止并发执行。
- 单库迁移失败不污染其他用户数据库，但会把该用户状态标记为 `migration_failed` 并阻止写入。

后台任务从控制数据库分页枚举活跃用户，以 `INVESTRACE_BACKGROUND_DB_CONCURRENCY` 为上限打开业务数据库：

- 通知任务只打开有活动规则/任务标记的用户数据库。
- 每日组合收盘逐库处理存在当前组合状态的用户。
- 总资产快照按用户独立生成；单个用户失败不阻断其他用户。
- 手动触发任务只处理当前请求用户，除非调用方具有明确的机器/管理 Scope。
- 日志记录 `databaseId` 的不可逆短指纹或 request ID，不记录业务正文；是否记录原始 Subject 需遵循身份日志规范。

## 8. `local-owner` 历史数据迁移

### 8.1 原则

历史数据迁移不能根据邮箱、当前登录状态或“唯一用户”猜测目标。执行者必须显式提供 Portal 的稳定 `sub`：

```bash
npm run identity:migrate-local-owner -- --to-sub <portal-subject-id>
```

命令默认只读预览；只有增加 `--apply` 才执行写入。若控制数据库已为目标 Subject 登记业务数据库，命令必须拒绝自动合并。

### 8.2 文件归属与行内身份

迁移分为一个受控切换流程：

1. 停止旧服务写入并对当前 `data/investrace.sqlite` 执行在线备份和完整性检查。
2. 在控制数据库中为目标 `sub` 生成随机 `databaseId`，状态先设为 `migrating`。
3. 把源数据库复制到同一文件系统上的临时目标目录，不移动或覆盖唯一原件。
4. 在临时副本的一个 SQLite 事务内，把所有直接包含 `user_id='local-owner'` 的业务表更新为目标 `sub`；提取 Agent Token 的非敏感控制信息后，清空或移除用户库中的 `agent_access_tokens`、`agent_pairing_sessions` 控制表。
5. 校验外键、Owner 计数、业务指纹和数据库完整性。
6. 原子重命名临时目录为 `data/users/<databaseId>`，再把控制映射状态改为 `active`。
7. 原始数据库保留为只读回滚点，直到验收窗口结束。

需要更新的业务表包括：

- `portfolio_snapshots`、`current_portfolio_states`、`portfolio_value_closes`
- `asset_accounts`、`total_asset_snapshots`
- `investment_cases`、`decisions`、`investment_disciplines`
- `notification_settings`、`web_push_subscriptions`、`notification_rules`
- `cash_ledger_entries`、`dividend_records`、`dividend_forecast_inputs`
- `dividend_market_snapshots`、`exposure_profiles`
- `agent_api_requests`
- `execution_replay_runs`

`agent_access_tokens` 和 `agent_pairing_sessions` 不保留在目标用户业务数据库；它们迁移到控制数据库或按下一节撤销，后续业务库 schema 也不再定义这两张表。子表通过父键保持归属，不批量改写。迁移后必须检查每个子记录都能追溯到且只能追溯到目标 Owner 的父记录。

### 8.3 Agent 凭据处理

默认采用更安全的切换策略：

- 未完成的 `agent_pairing_sessions` 不复制到新控制数据库，原库中的记录在迁移 Artifact 中只保留非敏感计数。
- 已有 `agent_access_tokens` 只把 Token Hash、标签和审计时间迁移到控制数据库，并设置 `revoked_at`，要求用户通过 Portal 身份重新配对。
- `AGENT_API_TOKEN` 只允许 local 模式；gateway 模式检测到该配置时启动失败。

如果评审决定无缝保留已有 Agent Token，必须在控制数据库中把每个 Token Hash 明确绑定到目标 `sub` 和 `databaseId`，并增加“Token 不能跨数据库使用”的自动化证明；不得保留不带用户归属的静态万能 Token。

### 8.4 完整性证明

迁移工具在 apply 前后输出并保存到本地 Artifact：

- 源数据库、目标临时副本和最终用户数据库的路径、SHA-256 与 `PRAGMA integrity_check`。
- 控制数据库映射状态、`databaseId` 和目标目录权限；Artifact 不记录 Token 或私人投资正文。
- 每张根表按 Owner 的行数。
- 不含敏感正文的关系完整性计数与业务指纹。
- `local-owner` 剩余行数必须为 0。
- 目标 Subject 的迁移后行数必须等于迁移前 `local-owner` 行数。
- 最终用户数据库只能出现目标 Subject，所有外键检查通过。
- Database Manager 使用该 Subject 只能解析到新 `databaseId`，其他 Subject 无法打开该文件。

迁移失败时删除未发布的临时副本并回滚控制数据库事务；源数据库不得改变。控制映射和目标目录发布必须设计成可恢复的两阶段状态，不能出现一个 Subject 同时指向两份活动数据库。

## 9. Agent 配对改造

现有 Agent 配对流程可以保留，但必须改成真正的多用户设备授权流：

1. Agent 直接向 Investrace 创建 pending pairing；此时没有用户归属。
2. `verificationUri` 指向 `${INVESTRACE_PUBLIC_ORIGIN}/tools/investrace/agent-access?code=...`。
3. 已登录 Portal 用户打开页面；Portal 给该请求注入用户 JWT。
4. 用户批准时，服务把 pairing 绑定到 JWT `sub`，并记录批准时间。
5. Agent 用 device code 换取 Investrace Token；控制数据库中的 `agent_access_tokens.subject_id` 和 `database_id` 使用 pairing 已绑定的映射。
6. 后续 Agent 请求先在控制数据库按 Token Hash 查找有效 Token，再从该记录取得 Subject 和业务数据库；不能再用预设 Owner 反向查 Token。
7. Web 端列出、撤销 Agent Token 时必须按当前 Portal Subject 过滤。

控制数据库的 `agent_pairing_sessions` 使用可空的 `approved_by_subject_id` 和对应索引。批准操作必须是从 `pending` 到 `approved` 的原子条件更新，防止两个用户竞争认领同一 code。

Agent 的既有 `journal:read`、`journal:write`、`journal:full_access` 等 Scope 继续由 Investrace 管理，不与 `investrace:*` OAuth Scope 混用。

## 10. 子路径和代理适配

### 10.1 构建配置

引入构建时 `INVESTRACE_BASE_PATH`，Gateway 构建值为 `/tools/investrace`，local 构建默认为空。Next.js 的 `basePath`、前端 `apiUrl()`、原生 `<a href>`、导出地址、Web Push 跳转和配对验证地址统一从同一个规范化配置派生。

Portal 清单的 `upstreamPath` 也使用 `/tools/investrace`，使 Portal 转发后的请求路径符合该 Next.js 构建。禁止在各组件散落硬编码前缀。

### 10.2 Next → Fastify

Next rewrite 将：

```text
/tools/investrace/api/:path* → http://127.0.0.1:8798/api/:path*
```

Portal 探测会直接请求上游根路径 `/healthz`，因此 Next.js 还需把 `/healthz` 转发到 Fastify 的同名端点，或提供语义完全一致的轻量 Route Handler；不能把健康检查放在 base path 后面。

至少增加以下集成测试：

- `Authorization` 原样到达 Fastify。
- `x-llmay-request-id` 原样到达且由响应回传。
- 浏览器伪造的身份 Header 被忽略。
- 页面、`_next` 静态资源、导航、导出和 Web Push URL 均留在 `/tools/investrace`。
- 上游重定向不会跳出公共路径。

`GET /healthz` 无需 Token，5 秒内返回：

```json
{
  "status": "ok",
  "service": "investrace",
  "version": "<immutable-release-id>"
}
```

健康检查不返回数据库路径、密钥、用户数据或内部堆栈。

## 11. 服务级配置边界

Gateway 模式下必须重新定义设置页面权限：

- 用户接收邮箱和通知开关仍是用户级数据。
- SMTP 凭据、LLM Provider Key、VAPID 私钥和 Market Data Token 是服务级机密。
- 服务级设置的查看、修改和测试要求 `investrace:admin`；响应只能返回“是否已配置”等脱敏状态。
- 回环来源只作为纵深防御，不能替代已验证身份与 Scope。
- 如暂时没有可靠的管理员授权流程，Gateway 首版应把服务级配置改为只读环境配置，禁用 Web 写入。

## 12. 分阶段实施计划

### 阶段 0：冻结合同与威胁模型

- 评审第 5 节清单、Scope、默认授权和数据等级。
- 确认目标 Portal Subject、Agent Token 处理策略和管理员名单。
- 把当前未认证本机模式及目标 Gateway 模式写入 SECURITY 文档。

完成门槛：所有开放问题有明确决定，Portal 与 Investrace Owner 对合同达成一致。

### 阶段 1：请求级身份重构，行为保持不变

- 引入 Request Identity 和授权守卫。
- local 模式继续产生 `local-owner`，但每个路由从 request 读取 Owner。
- 修复 Export 及所有父子表查询的租户过滤。
- 使用注入式数据库解析器为后续分库切出边界，local 模式仍指向现有单库。

完成门槛：local 模式现有测试全部通过，请求处理不再捕获进程级 Owner 或数据库单例。

### 阶段 2：控制数据库与每用户 Database Manager

- 建立控制数据库 schema、Subject 映射和安全的随机 `databaseId`。
- 实现用户数据库创建、迁移、LRU、引用计数、空闲关闭和进程退出清理。
- 重构后台任务，以有界并发逐个打开用户数据库。
- 加入双用户、跨数据库、连接淘汰和容量测试。

完成门槛：两个用户始终解析到不同物理文件；连接数不超过配置上限；跨库数据、Agent Token 和后台任务测试全部通过。

### 阶段 3：Gateway JWT Resource Server

- 增加 `jose` 和 `server/auth.ts`。
- 实现 LLMAY 合规契约的接受/拒绝矩阵。
- 增加路径级 Scope。
- 增加 `/healthz` 和不可变版本字段。

完成门槛：与 Option Engine 同等级的 JWT 拒绝矩阵通过；生产错误配置启动失败。

### 阶段 4：Agent 配对与数据迁移工具

- 把 pairing 和 Agent Token 凭据放入控制数据库，增加用户/数据库绑定和并发安全状态迁移。
- Agent Token 由控制记录解析 Subject 与业务数据库。
- 实现 local-owner 文件归属、行内 Subject 更新、预览、apply、验证和回滚说明。
- 默认撤销旧 Agent Token并验证重新配对。

完成门槛：两个 Portal 用户不能查看、批准、交换或撤销对方 Agent 凭据。

### 阶段 5：`/tools/investrace` 子路径适配

- 改造 Next base path、API URL、链接、Push 和配对 URI。
- 验证 Next rewrite 保留身份头。
- 同时构建并测试 local 根路径版本与 Gateway 子路径版本。

完成门槛：从模拟 Portal 前缀完成全部核心页面和读写流程，无路径逃逸。

### 阶段 6：Portal 本地接入

在 LLMAY 仓库中：

- 以 `planned` 状态增加 `investrace` manifest。
- 执行 `tools:validate`、类型检查、测试和构建。
- 配置本机上游地址与 Audience。
- 只读预览 OAuth Resource 和 first-party client 同步结果。
- 配置一个明确授权的试点用户。

涉及 `--apply`、Portal 重启或生产配置变更时，必须单独获得执行授权。

完成门槛：未登录、无权限、错误 Audience、缺 Scope、正常读写和上游失败路径均符合标准。

### 阶段 7：受控切换

- 停止写流量并备份旧业务库、控制数据库（若已存在）及配置。
- 部署 Gateway 兼容版本，但 Portal 入口保持 `migrating`。
- 执行 local-owner 到独立用户数据库的受控迁移并验证。
- 注册/同步 OAuth Resource 和用户权限。
- 从真实 Portal Origin 完成端到端验收。
- 将 manifest 改为 `available`。

完成门槛：Definition of Done 全部满足，并保留可执行回滚点。

## 13. 测试与验收矩阵

### 13.1 认证合规

- 合法用户 Token 成功。
- 缺 Token、错误格式、错误签名、未知 `kid` 返回 401。
- 错误 `alg`、`typ`、Issuer、Audience、时间或超长生命周期返回 401。
- 缺 Scope、用户接口收到机器 Token返回 403。
- 生产 gateway 配置不完整或不安全 JWKS URL时启动失败。

### 13.2 租户隔离

使用 User A、User B 创建完整数据图，逐项验证：

- 两个 Subject 映射到不同随机 `databaseId` 和不同物理文件；请求不能指定或替换数据库路径。
- 列表、详情、更新、删除、合并、成交、纠正和重放均不能越权。
- 使用对方资源 ID 返回 404，且不产生写入。
- Export 只包含当前用户根记录及其子图。
- Idempotency Key 按用户隔离。
- 通知、Push、每日快照和 Agent 审计不串用户。
- 服务级配置不因普通 member 请求而改变。
- 人为制造文件内错误 Subject 时，Database Manager 隔离该数据库并拒绝服务。

### 13.3 连接与容量

- 打开用户数超过 LRU 上限时，空闲连接按预期关闭，活跃连接不会被错误淘汰。
- 500 个已配置用户、50 个并发活跃用户下，打开连接和文件描述符保持在配置上限内。
- 后台任务按有界并发分页处理，不同时打开全部数据库。
- 单用户长事务不持有其他用户数据库的写锁。
- 迁移失败只标记目标数据库，不影响其他用户。
- 压测没有 `EMFILE`、跨库连接复用或不可接受的事件循环阻塞。

### 13.4 Agent

- Pairing 只能由当前 Portal 用户批准。
- 同一个 user code 只能被一个用户原子认领。
- 换取的 Token Owner 与批准者 `sub` 一致。
- Token Hash 全局唯一，撤销后不可使用。
- 用户不能列出或撤销其他用户 Token。

### 13.5 子路径与网关

- `/tools/investrace` 首页、嵌套路由、静态资源和 API 正常。
- 未登录 GET 由 Portal 跳转登录，非 GET 返回 401。
- 无工具权限返回 403。
- 请求过大返回 413，不允许的方法返回 405，超时符合清单。
- 日志只有工具 ID、request ID、状态和耗时，不含 Token 或业务正文。

## 14. 发布、回滚与观测

### 14.1 发布前备份

- 分别备份控制数据库和本次涉及的每个用户数据库，逐份执行 SQLite 在线 `.backup` 与 `PRAGMA integrity_check`。
- 备份 `.env.local`、launchd plist、构建产物和当前工作区插件配置。
- 记录版本、每个文件的 SHA-256、schema 版本、Subject/`databaseId` 映射状态及非敏感计数。

### 14.2 回滚顺序

1. 将 Portal manifest 状态改为 `migrating` 或撤销试点用户访问，停止新流量。
2. 回滚 Investrace 到上一不可变版本。
3. 若已迁移 `local-owner`，停止服务后恢复旧业务库和迁移前控制数据库；不尝试把新用户库逐表反向更新。
4. 恢复构建和运行配置并启动 local 模式。
5. 验证健康、旧数据库完整性、计数和本机流程；未确认前不删除新用户数据库，只将其移出活动映射。

不要删除 Portal OAuth Resource、用户授权历史或审计表。

### 14.3 最低观测项

- 按工具、状态码统计 401/403/404/5xx。
- JWKS 获取失败与未知 `kid` 受控刷新。
- Gateway Token 校验耗时和上游总耗时。
- 活跃/空闲用户数据库连接数、LRU 淘汰、等待和文件描述符使用量。
- 后台任务按用户的成功/失败计数。
- 控制数据库与各用户数据库的迁移状态和版本，不记录个人资料或业务正文。

## 15. 预计文件改动

Investrace：

- `server/auth.ts`：JWT/JWKS 验证和 Identity 类型。
- `server/index.ts`：请求身份、Scope、Owner 和路由保护。
- `server/database-manager.ts`：Subject 映射、用户数据库生命周期、有界 LRU 和后台遍历。
- `server/db.ts`、`server/assets.ts`、`server/disciplines.ts`、`server/notifications.ts`：请求绑定数据库、显式租户参数和查询隔离。
- `db/control-schema.ts` 与独立 migration：`service_users`、Agent 凭据和数据库迁移状态。
- `db/schema.ts` 与业务库 migration：数据库内 Subject 纵深防御。
- `scripts/migrate-local-owner.*`：旧数据库归属、复制、Subject 更新、发布和验证工具。
- `scripts/migrate-user-databases.*`：有界并发的分库 schema 升级工具。
- `next.config.ts`、`src/lib/api.ts`、页面链接：base path 与代理适配。
- `.env.example`、`README.md`、`SECURITY.md`、安装与服务脚本：双运行模式和部署边界。
- `server/*.test.ts`：认证拒绝矩阵、双用户隔离、Agent 和导出测试。

LLMAY Portal（独立变更集）：

- `lib/tool-manifest.ts`：Investrace 清单。
- 清单、网关、OAuth Resource、权限和探测测试。
- 对应运行时环境配置；机密不进入 Git。

## 16. 开放决策

实施前必须确认：

1. `local-owner` 数据对应的 Portal `sub` 是什么。
2. 是否接受默认撤销旧 Agent Token并重新配对。
3. Gateway 首版是否允许 Web 修改服务级 SMTP/LLM/VAPID 配置；建议首版只读。
4. `viewer` 是否允许导出；本方案默认不允许。
5. 是否长期维护 local 与 gateway 两种构建产物及其兼容测试。
6. 初始连接上限、空闲回收时间和正式容量验收环境；本文建议从 32 个连接、5 分钟空闲回收开始，以压测结果调整。

## 17. Definition of Done

只有以下条件全部满足，迁移才可视为完成：

- 接入合同、Owner、Scope、目标 Subject、数据等级和回滚责任已确认。
- Resource Server 完整通过 LLMAY 认证接受/拒绝矩阵。
- 所有普通业务请求的 Owner 来自 request identity，不再来自进程级常量。
- 每个 Subject 只映射到一个随机命名的独立 SQLite，且请求无法选择其他数据库路径。
- Database Manager 的连接数、空闲关闭、引用计数和后台并发有明确上限并通过容量测试。
- 双用户测试覆盖物理文件、数据库内 Subject、主要数据图、Export、后台任务和 Agent 授权，未发现横向访问。
- `/healthz` 返回服务名和不可变版本，不泄露内部信息。
- `/tools/investrace` 下页面、静态资源、API、导航、导出、Push 和 pairing 全部工作。
- local-owner 到独立用户数据库的迁移可预览、可备份、可验证；失败不修改源库，控制映射可恢复。
- Portal manifest、OAuth Resource、first-party client 和用户权限已登记并通过探测。
- 未登录、无权限、正常访问、上游故障与完整回滚均完成真实环境验收。
- 文档、日志和 Artifact 不含 Token、Cookie、Client Secret、SMTP/LLM/VAPID 密钥或私人投资正文。
