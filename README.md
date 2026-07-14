# 投资决策簿

一个独立于 AI Berkshire 的私人投资决策与复盘工具。它在交易发生前保存原始判断和组合快照，在交易发生后只允许追加成交与复盘记录。

## 本地开发

需要 Node.js 22+。

```bash
npm install
npm run dev
```

- Web：`http://127.0.0.1:4174`
- API：`http://127.0.0.1:8798`
- 本地 D1：`.wrangler/state`

## 验证

```bash
npm run typecheck
npm test
npm run build
```

## 结构

- `src/`：React、TanStack Router/Query 前端
- `server/`：Hono API 与 D1 数据访问
- `packages/contracts/`：前后端共享 Zod 契约
- `packages/domain/`：仓位计算、决策完整度、Markdown 固化逻辑
- `db/schema.ts`：Drizzle 数据模型

生产环境按 `oai-authenticated-user-email` 隔离数据；本地开发使用 `local-owner`。组合采用不可变快照，正式决策生成 SHA-256 内容指纹，固化后只能追加成交和复盘。
