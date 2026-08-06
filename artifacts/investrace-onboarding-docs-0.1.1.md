# Investrace 服务启动与 MCP 新用户流程修复 Artifact

版本：`0.1.1`  
基线：本地 `5a4867a` 及其后未提交工作树  
范围：仅本地代码、文档、测试和打包；未 push、未发布、未部署、未写入任何用户或全局 MCP 配置

## 交付物

- 自包含插件包：`artifacts/investrace-mcp-plugin-0.1.1.tar.gz`
- SHA-256：`1e715ef542259b1aa51cd16cb4b2537be9245fe8bfd1364cea5489697f471b7d`
- 权威流程：`plugins/investrace/GETTING_STARTED.md`

## 修改文件与关键差异

- `README.md`
  - 将 `npm run dev` 的地址修正为 Web 4175、API 8799、开发数据库。
  - 保留生产 4174/8798，并将完整流程集中链接到权威指南。
  - MCP 段落不再分散复制安装、授权和验证步骤。
- `scripts/install.sh`
  - 两种安装模式结束提示均改为开发 Web 4175。
  - 新增 `curl --fail http://127.0.0.1:8799/api/health` 验证提示。
- `scripts/install-codex-skill.sh`
  - 支持可选服务 URL，默认 8798；将其传给 workspace 安装器。
  - 用法提示指向权威指南。
- `plugins/investrace/GETTING_STARTED.md`
  - 新增可独立执行的源码/发行包入口、前置条件、依赖和环境配置、开发/生产启动、健康检查、workspace 选择、MCP 安装、新会话、首次浏览器授权、context/行情新鲜度验证、升级、故障排查和卸载流程。
  - 明确开发为 4175/8799/开发库，生产为 4174/8798/生产库。
  - 明确 workspace 必须存在、可写且受 Codex 信任，安装范围仅为 project-only。
  - 记录未托管 `[mcp_servers.investrace]` 的拒绝行为与保守处理建议。
- `plugins/investrace/README.md`
  - 改为边界摘要，并链接唯一权威流程。
- `plugins/investrace/scripts/install-workspace.mjs`
  - 新增 `--service-url`，默认 `http://127.0.0.1:8798`。
  - 将稳定的 `INVESTRACE_URL` 写入 workspace 的 `[mcp_servers.investrace.env]`。
  - 保留 project-only、逐工具 approval、未托管配置拒绝和标记区块卸载行为。
- `plugins/investrace/.codex-plugin/plugin.json`
- `plugins/investrace/VERSION`
- `plugins/investrace/scripts/investrace-mcp.mjs`
  - 插件与 MCP serverInfo 版本更新为 `0.1.1`。
- `plugins/investrace/tests/mcp-server.node-test.mjs`
  - 覆盖 service URL 持久化、任意 cwd、自包含路径、context/quoteFreshness、写操作预检、卸载，以及未托管配置不被改写。
- `plugins/investrace/tests/onboarding-docs.node-test.mjs`
  - 自动核对 package scripts、默认端口、数据库路径、health 路由、文档命令、README 链接和安装器契约。

## 验证结果

1. `node --test plugins/investrace/tests/*.node-test.mjs`
   - 3/3 passed。
   - 覆盖任意 cwd 安装/调用、19 个 freshness items、未托管配置拒绝和文档一致性。
2. `node --check plugins/investrace/scripts/install-workspace.mjs`
   - passed。
3. `bash -n scripts/install.sh scripts/install-codex-skill.sh`
   - passed。
4. `validate_plugin.py plugins/investrace`
   - Plugin validation passed。
5. `quick_validate.py plugins/investrace/skills/investrace`
   - Skill is valid。
6. `npm test`
   - 9 files passed，102 tests passed。
7. 发行包隔离验证
   - 从临时目录解压，在另一个任意 cwd 运行安装器成功。
   - `--service-url http://127.0.0.1:8799` 正确写入目标 workspace。
   - 安装内容中未发现 `/Volumes/T9/projects/llmay-suite/investrace`。
   - 从安装后路径卸载成功。

## 未改变的安全与隔离边界

- MCP 默认仍连接生产 API 8798；开发 8799 必须明确选择。
- 只读 context/assets context/validate 的宿主 approval 不变；变更类工具仍默认 prompt，并由服务端继续校验逐操作确认、精确确认字段和幂等键。
- 没有安装到用户级或全局 Skill/MCP 目录，也没有改变任何现有 Agent 的工具集合。
- 没有改变开发/生产端口和数据库隔离设计，只修正与实际脚本冲突的提示和配置入口。

## 仍存在的限制

- 发行包只包含消费端插件，不包含 Investrace 服务；使用者必须另行启动可访问的本地服务。
- 当前已打开的 Codex 会话不会热加载新增 MCP，安装或升级后必须在目标受信任 workspace 新开会话。
- workspace 信任和项目配置加载可能受宿主或组织策略限制。
- 本任务未发布发行包；新用户须从项目维护者实际提供的位置取得压缩包，或使用源码入口。
